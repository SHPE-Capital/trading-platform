/**
 * runtime/momentum/momentumLiveRuntime.ts
 *
 * Runs the live side of every momentum run a trading runtime holds (plan T4-3,
 * T4-4): the weekly artifact, the streamed universe, the session guard, the
 * signal-only shadow policies and the dashboard status. The strategy itself
 * stays pure; everything that touches the database, the broker or the clock is
 * here, on a timer, never inside an event handler.
 *
 * Per run, every poll (and at once on start or adoption):
 *   1. artifact: the newest weekly config active for today's New York session
 *      date (the run's policy, or any). Missing, older than
 *      MOMENTUM_ARTIFACT_MAX_AGE_HOURS past its decision cutoff, invalid or
 *      no_deployment: the strategy gets no artifact and opens no entries. The
 *      reason is logged once per change and shown on /api/momentum/status. A
 *      database error keeps the previous artifact (a blip must not flatten a
 *      week) and is logged once.
 *   2. universe: the artifact's universe, cut to the run's maxSymbols most
 *      liquid names (median daily dollar volume over the liquidity lookback),
 *      plus anything held. New symbols are warmed from history first, then
 *      subscribed and routed to the strategy in one synchronous step, so no live
 *      bar can arrive before their history (in-order dispatch is unchanged).
 *   3. session guard (P2-5): pre-open/restart checks for the run's symbols
 *      (account, broker positions and open orders vs the book, calendar and
 *      early close, data and order streams). Entries stay off until it passes.
 *   4. shadows (P2-8): with a policy set, the other two policies' artifacts
 *      drive signal-only strategies on the same bars; their would-be entries
 *      go to the signals table, never to the orchestrator.
 *
 * Inputs:  held runs (onActivated/onDeactivated), injected artifact, history,
 *          broker, book and stream probes.
 * Outputs: strategy.submitArtifact/setEntryGate/setSessionClose, run symbol
 *          changes, shadow records, status().
 */

import { logger } from "../../utils/logger";
import { BreakoutMomentumStrategy } from "../../strategies/momentum/breakoutMomentumStrategy";
import { createBreakoutMomentumConfig } from "../../strategies/momentum/breakoutMomentumConfig";
import { ShadowPolicyRunner, type ShadowSignalSink } from "../../strategies/momentum/shadowRun";
import { medianDailyDollarVolume } from "../../strategies/momentum/batchAllocator";
import type { WeeklyConfigPolicy } from "../../strategies/momentum/weeklyConfig";
import {
  SessionGuard,
  type GuardReason,
  type OrderSnapshot,
  type PositionSnapshot,
  type SessionInfo,
} from "../../core/live/sessionGuard";
import type { IStrategy } from "../../strategies/base/strategy";
import type { Bar } from "../../types/market";
import type { SeedPosition } from "../../strategies/momentum/momentumBook";
import type { OrderStateManager } from "../../core/state/orderState";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const POLICIES: readonly WeeklyConfigPolicy[] = ["uniform", "recency", "similarity"];
const UNSET = "<unset>";

/** Why the artifact gives no entries; null when it does. */
export type ArtifactCode = "no_artifact" | "stale_artifact" | "invalid_artifact" | "no_deployment" | "artifact_unreadable";

export interface StoredArtifact {
  /** Database row id: a new upload is a new artifact. */
  id: string;
  createdAt: string;
  payload: unknown;
}

export interface MomentumLiveRuntimeDeps {
  /** Newest weekly config active on the session date, for one policy or any (null). */
  findArtifact(sessionDate: string, policy: WeeklyConfigPolicy | null): Promise<StoredArtifact | null>;
  /** LiveRunCoordinator.setRunSymbols. */
  setRunSymbols(runId: string, strategy: IStrategy, symbols: readonly string[]): boolean;
  loadBars(symbols: string[], startIso: string, endIso: string, timeframe: "1Min" | "1Day"): Promise<Bar[]>;
  getSession(sessionDate: string): Promise<SessionInfo | null>;
  brokerAccount: string;
  getBrokerPositions(): Promise<PositionSnapshot[]>;
  getBrokerOpenOrders(): Promise<OrderSnapshot[]>;
  getInternalPositions(): PositionSnapshot[];
  getInternalOpenOrders(): OrderSnapshot[];
  getDataStatus(): { connected: boolean; lastDataAtMs: number | null };
  getOrderConnectionStatus(): { connected: boolean };
  /**
   * The run's positions restored from its own persisted fills (RunBooks), and
   * the order book, so a restarted run keeps managing and streaming what it holds.
   */
  getRunSeed?(runId: string): { positions: SeedPosition[]; orderState: OrderStateManager | null };
  /** Where a run's shadow records go; omitted, shadows are not run. */
  shadowSink?(runId: string): ShadowSignalSink;
  now(): number;
}

export interface MomentumLiveRuntimeOptions {
  pollMs: number;
  maxArtifactAgeHours: number;
  /** Market data older than this, once the session is open, fails the guard. */
  dataMaxAgeMs: number;
  /** History loads give up after this long (the run starts those symbols cold). */
  historyTimeoutMs: number;
}

export interface MomentumRunStatus {
  runId: string;
  policy: WeeklyConfigPolicy | null;
  artifact: { id: string | null; runId: string | null; code: ArtifactCode | null; reason: string | null };
  guard: { checkedAt: string | null; passed: boolean; reasons: GuardReason[] };
  /** Why entries are blocked right now (first of artifact, guard, halt), or null. */
  entriesBlocked: { code: string; reason: string } | null;
  symbols: string[];
  positions: {
    symbol: string; qty: number; entryPrice: number; lastPrice: number; stopPrice: number | null;
    enteredAt: string; exitDueAt: string | null; trailing: boolean; adopted: boolean;
  }[];
  halt: { dayPnl: number; dayPnlPct: number; halted: boolean; haltPct: number | null };
  lastBarAt: string | null;
  shadows: { policy: string; signals: number; errors: number }[];
}

interface RunState {
  runId: string;
  strategy: BreakoutMomentumStrategy;
  guard: SessionGuard;
  artifactId: string | null;
  artifactRunId: string | null;
  code: ArtifactCode | null;
  reason: string | null;
  symbols: string[];
  /** Ranked universe for the artifact it was computed from. */
  ranked: { artifactKey: string; symbols: string[] } | null;
  shadows: ShadowPolicyRunner | null;
  shadowArtifacts: Map<string, string | null>;
  busy: boolean;
  logged: { artifact: string | null; guard: string | null };
}

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
const NY_MINUTE = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "YYYY-MM-DD" of the New York calendar day containing ts. */
export function newYorkDate(ts: number): string {
  return NY_DATE.format(ts);
}

function newYorkMinute(ts: number): number {
  const p = Object.fromEntries(NY_MINUTE.formatToParts(ts).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}

export class MomentumLiveRuntime {
  private readonly runs = new Map<string, RunState>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: MomentumLiveRuntimeDeps, private readonly opts: MomentumLiveRuntimeOptions) {}

  /** Starts polling, with a pass for every run attached before now. Runs attached later get one at once. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.refreshAll(), this.opts.pollMs);
    this.timer.unref?.();
    void this.refreshAll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** LiveRunCoordinator.onActivated: takes over a momentum run; ignores other strategies. */
  attach(runId: string, strategy: IStrategy): void {
    if (!(strategy instanceof BreakoutMomentumStrategy) || this.runs.has(runId)) return;
    const state: RunState = {
      // Sentinel: the first pass always submits, so the database (not a config copy) decides.
      runId, strategy, artifactId: UNSET, artifactRunId: null, code: "no_artifact",
      reason: "The weekly artifact has not been loaded yet", symbols: [...strategy.config.symbols], ranked: null,
      shadows: null, shadowArtifacts: new Map(), busy: false, logged: { artifact: null, guard: null },
      guard: null as unknown as SessionGuard,
    };
    state.guard = this.buildGuard(state);
    state.guard.markRestart();
    if (this.deps.getRunSeed) {
      try {
        const seed = this.deps.getRunSeed(runId);
        strategy.seedBook(seed.positions, seed.orderState);
        if (seed.positions.length > 0) {
          logger.info("momentum: restored the run's own positions", { runId, symbols: seed.positions.map((p) => p.symbol) });
        }
      } catch (err) {
        logger.error("momentum: could not seed the run's positions; held names may not be managed", { runId, err: String(err) });
      }
    }
    // Fail closed: no entry until the guard has passed once for this process.
    strategy.setEntryGate(() => (state.guard.entriesAllowed() ? null : "session_guard"));
    this.runs.set(runId, state);
    logger.info("momentum: run attached to the live runtime", { runId, policy: strategy.momentumConfig.policy });
    if (this.timer) void this.refresh(state);
  }

  /** LiveRunCoordinator.onDeactivated. */
  detach(runId: string): void {
    const state = this.runs.get(runId);
    if (!state) return;
    state.strategy.setEntryGate(null);
    this.runs.delete(runId);
  }

  isMomentumRun(runId: string | null): boolean {
    return runId !== null && this.runs.has(runId);
  }

  /** Whether any momentum run streams this symbol (audit trail filter). */
  tracksSymbol(symbol: string): boolean {
    for (const s of this.runs.values()) if (s.symbols.includes(symbol)) return true;
    return false;
  }

  /** The only momentum run's id, when exactly one is held (audit rows without a run of their own). */
  soleRunId(): string | null {
    return this.runs.size === 1 ? [...this.runs.keys()][0] : null;
  }

  /** BAR_RECEIVED fan-out to the shadow policies. Synchronous, never throws. */
  onBar(bar: Bar): void {
    for (const s of this.runs.values()) {
      if (s.shadows && s.symbols.includes(bar.symbol)) s.shadows.onBar(bar);
    }
  }

  async refreshAll(): Promise<void> {
    await Promise.all([...this.runs.values()].map((s) => this.refresh(s)));
  }

  /** One maintenance pass for a run. Never throws; overlapping passes are skipped. */
  async refresh(state: RunState): Promise<void> {
    if (state.busy) return;
    state.busy = true;
    try {
      const now = this.deps.now();
      const sessionDate = newYorkDate(now);
      await this.applySessionClose(state, sessionDate);
      await this.loadArtifact(state, sessionDate, now);
      await this.syncSymbols(state, now);
      if (!this.runs.has(state.runId)) return;
      await this.checkGuard(state, sessionDate);
      await this.syncShadows(state, sessionDate, now);
    } catch (err) {
      logger.error("momentum: live runtime pass failed", { runId: state.runId, err: String(err) });
    } finally {
      state.busy = false;
    }
  }

  // ------------------------------------------------------------------
  // Artifact
  // ------------------------------------------------------------------

  private async loadArtifact(state: RunState, sessionDate: string, now: number): Promise<void> {
    const policy = state.strategy.momentumConfig.policy;
    let row: StoredArtifact | null;
    try {
      row = await this.deps.findArtifact(sessionDate, policy);
    } catch (err) {
      // Keep what the strategy has; say why the status cannot be refreshed.
      this.logArtifact(state, "artifact_unreadable", `Could not read the weekly artifact: ${String(err)}`, "warn");
      return;
    }
    const verdict = this.judge(row, now);
    // Submit only on change: the strategy fingerprints each submission.
    if (verdict.submit !== state.artifactId) {
      state.strategy.submitArtifact(verdict.submit === null ? null : (row as StoredArtifact).payload);
      state.artifactId = verdict.submit;
    }
    let { code, reason } = verdict;
    const parsed = state.strategy.latestWeeklyConfig;
    state.artifactRunId = parsed?.run_id ?? null;
    if (code === null && parsed === null) {
      code = "invalid_artifact";
      reason = "The weekly artifact failed validation";
    } else if (code === null && parsed?.no_deployment) {
      code = "no_deployment";
      reason = `Research chose not to deploy this week: ${parsed.no_deployment.reason}`;
    }
    state.code = code;
    state.reason = reason;
    this.logArtifact(state, code, reason, code === null ? "info" : "warn");
  }

  /** Decides which row (if any) the strategy should hold. */
  private judge(row: StoredArtifact | null, now: number): { submit: string | null; code: ArtifactCode | null; reason: string | null } {
    if (row === null) return { submit: null, code: "no_artifact", reason: "No weekly artifact is active for today's session" };
    const cutoff = Date.parse(String((row.payload as { decision_cutoff?: unknown } | null)?.decision_cutoff ?? ""));
    if (!Number.isFinite(cutoff)) return { submit: row.id, code: null, reason: null }; // the parser reports it
    const ageHours = (now - cutoff) / HOUR_MS;
    if (ageHours > this.opts.maxArtifactAgeHours) {
      return {
        submit: null, code: "stale_artifact",
        reason: `The weekly artifact is ${Math.floor(ageHours)}h old (limit ${this.opts.maxArtifactAgeHours}h)`,
      };
    }
    return { submit: row.id, code: null, reason: null };
  }

  private logArtifact(state: RunState, code: ArtifactCode | null, reason: string | null, level: "info" | "warn"): void {
    const key = `${code ?? "ok"}|${state.artifactRunId ?? ""}`;
    if (state.logged.artifact === key) return;
    state.logged.artifact = key;
    if (code === "artifact_unreadable") {
      logger.warn("momentum: weekly artifact unreadable; keeping the previous one", { runId: state.runId, reason });
      return;
    }
    const meta = { runId: state.runId, artifactRunId: state.artifactRunId, policy: state.strategy.momentumConfig.policy, code, reason };
    if (level === "warn") logger.warn("momentum: entries disabled by the weekly artifact", meta);
    else logger.info("momentum: weekly artifact in force", meta);
  }

  // ------------------------------------------------------------------
  // Universe
  // ------------------------------------------------------------------

  private async syncSymbols(state: RunState, now: number): Promise<void> {
    const universe = state.strategy.artifactUniverse();
    const max = state.strategy.momentumConfig.maxSymbols;
    let top: string[] = [];
    if (universe !== null && universe.length > 0) {
      const key = `${state.artifactRunId ?? ""}|${universe.length}|${max}`;
      if (state.ranked?.artifactKey !== key) {
        state.ranked = { artifactKey: key, symbols: await this.rankUniverse(universe.map((u) => u.symbol), max, now, state) };
      }
      top = state.ranked.symbols;
    }
    const desired = [...new Set([...top, ...state.strategy.heldSymbols()])].sort();
    const current = [...state.symbols].sort();
    if (desired.length === current.length && desired.every((s, i) => s === current[i])) return;

    const added = desired.filter((s) => !state.symbols.includes(s));
    let bars: Bar[] = [];
    if (added.length > 0) {
      const lookback = state.strategy.warmUpLookbackMs();
      try {
        bars = await this.withTimeout(
          this.deps.loadBars(added, new Date(now - lookback - HOUR_MS).toISOString(), new Date(now).toISOString(), "1Min"),
          "history",
        );
      } catch (err) {
        logger.warn("momentum: history for new symbols unavailable; they start cold", {
          runId: state.runId, symbols: added.length, err: String(err),
        });
      }
    }
    if (!this.runs.has(state.runId)) return;
    // One synchronous step: history in, then routing and subscription.
    const primed = bars.length > 0 ? state.strategy.warmUp(bars) : 0;
    if (bars.length > 0) state.shadows?.warmUp(bars);
    if (this.deps.setRunSymbols(state.runId, state.strategy, desired)) {
      state.symbols = desired;
      logger.info("momentum: streamed universe updated", {
        runId: state.runId, symbols: desired.length, added: added.length, primedBars: primed,
      });
    }
  }

  /**
   * The `max` most liquid symbols by median daily dollar volume (ties by
   * symbol). Small universes are kept whole, in artifact order. If daily bars
   * cannot be loaded, the artifact's first `max` names are used.
   */
  private async rankUniverse(symbols: string[], max: number, now: number, state: RunState): Promise<string[]> {
    if (symbols.length <= max) return symbols;
    const lookback = state.strategy.latestWeeklyConfig?.account.liquidity_lookback ?? 20;
    const start = new Date(now - (Math.ceil((lookback * 7) / 5) + 7) * DAY_MS).toISOString();
    const end = new Date(now).toISOString();
    const dollars = new Map<string, number[]>();
    try {
      for (let i = 0; i < symbols.length; i += 50) {
        const chunk = symbols.slice(i, i + 50);
        const bars = await this.withTimeout(this.deps.loadBars(chunk, start, end, "1Day"), "daily bars");
        for (const b of bars) {
          const list = dollars.get(b.symbol) ?? [];
          list.push(b.close * b.volume);
          dollars.set(b.symbol, list);
        }
      }
    } catch (err) {
      logger.warn("momentum: could not rank the universe by liquidity; using the artifact order", {
        runId: state.runId, err: String(err),
      });
      return symbols.slice(0, max);
    }
    const score = (s: string) => medianDailyDollarVolume(dollars.get(s) ?? [], lookback);
    const ranked = [...symbols].sort((a, b) => score(b) - score(a) || (a < b ? -1 : a > b ? 1 : 0)).slice(0, max);
    logger.info("momentum: universe cut to the most liquid names", { runId: state.runId, universe: symbols.length, kept: ranked.length });
    return ranked;
  }

  private withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${this.opts.historyTimeoutMs}ms`)), this.opts.historyTimeoutMs);
    });
    return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
  }

  // ------------------------------------------------------------------
  // Session guard and calendar
  // ------------------------------------------------------------------

  private buildGuard(state: RunState): SessionGuard {
    const mine = (symbol: string) => state.symbols.includes(symbol) || state.strategy.heldSymbols().includes(symbol);
    return new SessionGuard(
      {
        resolveConfig: (sessionDate) => state.strategy.resolveWeeklyConfig(sessionDate),
        getSession: (d) => this.deps.getSession(d),
        getBrokerAccountNumber: async () => this.deps.brokerAccount,
        getBrokerPositions: async () => (await this.deps.getBrokerPositions()).filter((p) => mine(p.symbol)),
        getBrokerOpenOrders: async () => (await this.deps.getBrokerOpenOrders()).filter((o) => mine(o.symbol)),
        getInternalPositions: () => this.deps.getInternalPositions().filter((p) => mine(p.symbol)),
        getInternalOpenOrders: () => this.deps.getInternalOpenOrders().filter((o) => mine(o.symbol)),
        getDataStatus: () => this.deps.getDataStatus(),
        getOrderConnectionStatus: () => this.deps.getOrderConnectionStatus(),
        nowMs: () => this.deps.now(),
      },
      { allowedAccountNumbers: [this.deps.brokerAccount], dataMaxAgeMs: this.opts.dataMaxAgeMs, positionQtyTolerance: 0 },
    );
  }

  private async checkGuard(state: RunState, sessionDate: string): Promise<void> {
    const d = await state.guard.check(sessionDate);
    const key = d.entriesAllowed ? "pass" : d.reasons.map((r) => r.code).join(",");
    if (state.logged.guard === key) return;
    state.logged.guard = key;
    if (d.entriesAllowed) logger.info("momentum: session guard passed; entries enabled", { runId: state.runId });
    else logger.warn("momentum: session guard blocks entries", { runId: state.runId, reasons: d.reasons });
  }

  /** Tells the strategy about an early close so its entry window and session exit move with it. */
  private async applySessionClose(state: RunState, sessionDate: string): Promise<void> {
    let session: SessionInfo | null = null;
    try {
      session = await this.deps.getSession(sessionDate);
    } catch {
      return; // the guard reports the calendar failure
    }
    if (session?.isTradingDay && session.earlyClose) state.strategy.setSessionClose(sessionDate, newYorkMinute(session.closeMs));
  }

  // ------------------------------------------------------------------
  // Shadows
  // ------------------------------------------------------------------

  private async syncShadows(state: RunState, sessionDate: string, now: number): Promise<void> {
    const live = state.strategy.momentumConfig.policy;
    if (live === null || !this.deps.shadowSink) return;
    const others = POLICIES.filter((p) => p !== live);
    if (state.shadows === null) {
      const base = state.strategy.momentumConfig;
      state.shadows = new ShadowPolicyRunner({
        livePolicyId: live,
        sink: this.deps.shadowSink(state.runId),
        shadows: others.map((policyId) => ({
          policyId,
          strategyConfig: createBreakoutMomentumConfig({
            name: `${base.name} (shadow ${policyId})`, signals: base.signals, session: base.session,
            historyBars: base.historyBars, weeklyConfigArtifact: null, policy: policyId,
          }),
        })),
      });
      logger.info("momentum: shadow policies started (signal-only)", { runId: state.runId, live, shadows: others });
    }
    for (const policy of others) {
      let row: StoredArtifact | null;
      try {
        row = await this.deps.findArtifact(sessionDate, policy);
      } catch {
        continue; // keep the previous one; the live artifact log already reports read failures
      }
      const { submit } = this.judge(row, now);
      if (state.shadowArtifacts.get(policy) === submit) continue;
      state.shadowArtifacts.set(policy, submit);
      state.shadows.submitArtifact(policy, submit === null ? null : (row as StoredArtifact).payload);
    }
  }

  // ------------------------------------------------------------------
  // Status
  // ------------------------------------------------------------------

  /** Live state of the run trading `policy` (any momentum run without one). Null when no such run is held. */
  status(policy?: string): MomentumRunStatus | null {
    const states = [...this.runs.values()];
    const state = policy ? states.find((s) => s.strategy.momentumConfig.policy === policy) : states[0];
    if (!state) return null;
    const s = state.strategy;
    const guard = state.guard.lastDecision;
    const halt = s.haltView();
    let entriesBlocked: MomentumRunStatus["entriesBlocked"] = null;
    if (state.code !== null) entriesBlocked = { code: state.code, reason: state.reason ?? state.code };
    else if (halt.halted) entriesBlocked = { code: "daily_halt", reason: "Daily loss halt is active" };
    else if (!guard?.entriesAllowed) {
      entriesBlocked = {
        code: "session_guard",
        reason: guard ? guard.reasons.map((r) => `${r.code}: ${r.detail}`).join("; ") : "Session guard has not run yet",
      };
    }
    const iso = (ms: number) => new Date(ms).toISOString();
    return {
      runId: state.runId,
      policy: s.momentumConfig.policy,
      artifact: { id: state.artifactId === UNSET ? null : state.artifactId, runId: state.artifactRunId, code: state.code, reason: state.reason },
      guard: { checkedAt: guard ? iso(guard.checkedAtMs) : null, passed: guard?.entriesAllowed ?? false, reasons: guard?.reasons ?? [] },
      entriesBlocked,
      symbols: [...state.symbols],
      positions: s.tradeViews().map((t) => ({
        symbol: t.symbol, qty: t.qty, entryPrice: t.entryPrice, lastPrice: t.lastPrice, stopPrice: t.stopPrice,
        enteredAt: iso(t.enteredAt), exitDueAt: t.exitDueAt !== null ? iso(t.exitDueAt) : null, trailing: t.trailing, adopted: t.adopted,
      })),
      halt: { dayPnl: halt.dayPnl ?? 0, dayPnlPct: halt.dayPnlPct ?? 0, halted: halt.halted, haltPct: halt.haltPct },
      lastBarAt: s.lastBarAt !== null ? iso(s.lastBarAt) : null,
      shadows: (state.shadows?.policyIds ?? []).map((p) => {
        const st = state.shadows?.statsFor(p);
        return { policy: p, signals: st?.signals ?? 0, errors: st?.errors ?? 0 };
      }),
    };
  }
}
