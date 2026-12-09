/**
 * strategies/momentum/breakoutMomentumStrategy.ts
 *
 * Breakout momentum (guide §2, §3): on every completed regular-session minute
 * bar, update each symbol's indicators once, apply the readiness rules, and
 * evaluate the week's active group (breakout AND the selected confirmations).
 * A symbol that qualifies, is in the artifact's universe, is not held, was not
 * already entered today, and is inside the entry window becomes an entry
 * candidate carrying its indicator values.
 *
 * Everything tunable comes from the weekly artifact (see weeklyConfigLoader.ts):
 * a missing, stale, invalid, unknown-version or no_deployment artifact opens no
 * new entries, open positions keep the config they were opened under, and the
 * config only switches while the strategy is flat.
 *
 * The strategy is deterministic and in order, and calls nothing external. Two
 * surfaces: `decideBar()` is the per-bar decision record that the minute batch
 * and allocator (P1-4) and the golden parity test (P1-6) consume;
 * `evaluate()` is the engine's one-signal-per-context adapter around it, which
 * also sizes entries and manages exits:
 *
 *   - Sizing (P1-4/P1-5): each candidate goes through allocateBatch() as a batch
 *     of one, so the funded-account caps (per stock, risk, cash, exposure,
 *     liquidity, max positions) are research's. Candidates are funded in bar
 *     arrival order; research ranks a minute's candidates by dollar volume first,
 *     which only differs when one minute has more candidates than free slots.
 *   - Exits (§4, artifact `account.exit`): initial stop, trailing stop, max hold,
 *     session exit and the daily halt, evaluated on each completed bar and sent as
 *     a market sell. The stop is not a resting broker order: the exit state
 *     machine for broker stops (exitStateMachine.ts) waits for the Alpaca order
 *     behaviour spike (T4-2), so a gap through the stop fills at the next bar.
 *   - Daily halt (P2-4): once equity is account.daily_halt_pct below the
 *     session's starting equity, no new entries and every position is exited.
 *     Equity is the book's (cash plus marked positions); with a risk budget the
 *     sizing equity and the halt base are its maxCapitalPct share of it.
 *
 * Live-only hooks, never set by backtests or replay: an entry gate (the session
 * guard, P2-5) and the actual session close (early-close days).
 *
 * Inputs:  EvaluationContext (latest bar, positions); the weekly artifact.
 * Outputs: BarDecision per bar; StrategySignal (long limit entry, or close_long exit).
 */

import { BaseStrategy } from "../base/strategy";
import type { EvaluationContext } from "../base/strategy";
import type { StrategySignal, StrategyType } from "../../types/strategy";
import type { Bar } from "../../types/market";
import { nowMs } from "../../utils/time";
import {
  BAR_MS,
  MomentumIndicatorBank,
  type BankBar,
  type BankStep,
} from "./breakoutMomentumIndicators";
import { resolveBreakoutParams, validateBreakoutMomentumConfig } from "./breakoutMomentumConfig";
import type {
  BarDecision,
  BarSkipReason,
  BreakoutMomentumConfig,
  BreakoutParams,
  EntryIntent,
  EntrySizer,
  ExitPlan,
  MomentumExitReason,
  MomentumHaltView,
  MomentumTradeView,
} from "./breakoutMomentumTypes";
import type { UniverseMember, WeeklyConfig } from "./weeklyConfig";
import { WeeklyConfigManager, type ConfigResolution } from "./weeklyConfigLoader";
import { allocateBatch } from "./batchAllocator";
import type { Position } from "../../types/portfolio";
import type { OrderStateManager } from "../../core/state/orderState";
import { MomentumBook, type SeedPosition } from "./momentumBook";

const NEW_YORK_CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const DAY_MS = 86_400_000;

interface LocalTime {
  /** "YYYY-MM-DD" in America/New_York. */
  date: string;
  minuteOfDay: number;
  weekend: boolean;
}

function localTime(ts: number): LocalTime {
  const p = Object.fromEntries(NEW_YORK_CLOCK.formatToParts(ts).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minuteOfDay: Number(p.hour) * 60 + Number(p.minute),
    weekend: p.weekday === "Sat" || p.weekday === "Sun",
  };
}

/** Fixed-capacity history of one symbol's accepted bars, for rebuilding a bank. */
class BarRing {
  private readonly ts: Float64Array;
  private readonly hi: Float64Array;
  private readonly lo: Float64Array;
  private readonly cl: Float64Array;
  private readonly vol: Float64Array;
  private readonly day: Float64Array;
  private readonly minute: Float64Array;
  private head = 0;
  private size = 0;

  constructor(private readonly capacity: number) {
    this.ts = new Float64Array(capacity);
    this.hi = new Float64Array(capacity);
    this.lo = new Float64Array(capacity);
    this.cl = new Float64Array(capacity);
    this.vol = new Float64Array(capacity);
    this.day = new Float64Array(capacity);
    this.minute = new Float64Array(capacity);
  }

  push(b: BankBar): void {
    const i = this.head;
    this.ts[i] = b.ts; this.hi[i] = b.high; this.lo[i] = b.low; this.cl[i] = b.close; this.vol[i] = b.volume;
    this.day[i] = Date.parse(`${b.sessionId}T00:00:00Z`) / DAY_MS;
    this.minute[i] = b.minuteOfDay;
    this.head = (i + 1) % this.capacity;
    if (this.size < this.capacity) this.size += 1;
  }

  /** Oldest first. */
  *bars(): Generator<BankBar> {
    const start = (this.head - this.size + this.capacity) % this.capacity;
    for (let k = 0; k < this.size; k++) {
      const i = (start + k) % this.capacity;
      yield {
        ts: this.ts[i], high: this.hi[i], low: this.lo[i], close: this.cl[i], volume: this.vol[i],
        sessionId: new Date(this.day[i] * DAY_MS).toISOString().slice(0, 10), minuteOfDay: this.minute[i],
      };
    }
  }
}

interface SymbolState {
  ring: BarRing;
  lastTs: number | null;
  bank: MomentumIndicatorBank | null;
  /** Identity of the (artifact, params) the bank was built for. */
  bankKey: string | null;
  enteredSession: string | null;
  pending: { barTs: number } | null;
  /** The last entry this instance sent, so its fill opens a trade with the entry's ATR and exit plan. */
  lastIntent: EntryIntent | null;
  /** Notional of the entry in flight (qty x limit or close), for the exposure cap. */
  pendingNotional: number;
}

/** Exit bookkeeping for one held position. */
interface Trade {
  symbol: string;
  entryPrice: number;
  atr: number;
  plan: ExitPlan;
  enteredAt: number;
  highestClose: number;
  stop: number;
  trailing: boolean;
  qty: number;
  lastPrice: number;
  exitReason: MomentumExitReason | null;
  adopted: boolean;
}

interface HaltState {
  sessionDate: string | null;
  /** Capital allocated to this run at the session's first bar (book equity x risk budget share). */
  startEquity: number | null;
  /** startEquity plus this strategy's own P&L since then. */
  equity: number | null;
  /** This strategy's own realized + unrealized P&L at the session's first bar. */
  startPnl: number;
  halted: boolean;
}

/**
 * Exit for a position of this run found after a restart while no weekly
 * config is in force (so no artifact exit plan): held to this many minutes
 * before the close, the research default session exit.
 */
const FALLBACK_SESSION_EXIT_MINUTES = 5;

export class BreakoutMomentumStrategy extends BaseStrategy {
  readonly type: StrategyType = "momentum";
  // v1: first release (P1-3).
  // v2: funded-account sizing via the allocator, bar-evaluated exits (stops, trail,
  //     max hold, session exit), daily halt, own-position flatness for config
  //     switches, live session-guard gate, policy and maxSymbols settings.
  static readonly VERSION = 2;
  readonly version = BreakoutMomentumStrategy.VERSION;
  readonly triggers = ["bar"] as const;

  private readonly manager = new WeeklyConfigManager();
  private readonly states = new Map<string, SymbolState>();
  private readonly decisions = new Map<string, BarDecision>();
  /** Latest bar timestamp offered to evaluate(), accepted or not. */
  private readonly seenTs = new Map<string, number>();
  private resolvedParams: { key: string; params: BreakoutParams | null } | null = null;
  private readonly trades = new Map<string, Trade>();
  private readonly halt: HaltState = { sessionDate: null, startEquity: null, equity: null, startPnl: 0, halted: false };
  /** This strategy's own positions and P&L (never another strategy's). */
  private readonly book: MomentumBook;
  /** Live-only: returns why entries are blocked (session guard), or null to allow. */
  private entryGate: (() => string | null) | null = null;
  private sessionCloseOverride: { date: string; closeMinute: number } | null = null;
  private lastBarTs: number | null = null;

  /**
   * @param momentumConfig - Full config (use createBreakoutMomentumConfig()).
   * @param sizer - Quantity for an intent. P1-5 replaces the default, which is a
   *   provisional per-stock allocation from the artifact (per_stock_pct x starting_cash).
   */
  /** The symbols the author listed (a live restriction of the artifact universe; empty = none). */
  private readonly requestedSymbols: ReadonlySet<string>;

  constructor(
    readonly momentumConfig: BreakoutMomentumConfig,
    private sizer: EntrySizer | null = null,
  ) {
    super(momentumConfig);
    validateBreakoutMomentumConfig(momentumConfig);
    this.requestedSymbols = new Set(momentumConfig.symbols);
    this.manager.submit(momentumConfig.weeklyConfigArtifact);
    this.book = new MomentumBook(this.id);
  }

  /**
   * Restart hook: the run's positions restored from its own persisted fills
   * (RunBooks), so held names stay managed and streamed. Fills of this
   * strategy's orders already in `orderState` are not counted again.
   */
  seedBook(positions: readonly SeedPosition[], orderState: OrderStateManager | null): void {
    this.book.seed(positions, orderState, nowMs());
  }

  /** Replaces the sizer (P1-5 hook). */
  setSizer(sizer: EntrySizer | null): void {
    this.sizer = sizer;
  }

  /** Records a newer weekly artifact (null: none available). It takes effect only while flat. */
  submitArtifact(raw: unknown): void {
    this.manager.submit(raw);
  }

  /** The config currently in force (what open positions are managed under). */
  get activeWeeklyConfig(): WeeklyConfig | null {
    return this.manager.activeConfig;
  }

  /** The newest valid artifact submitted, adopted or not. */
  get latestWeeklyConfig(): WeeklyConfig | null {
    return this.manager.latestConfig;
  }

  /**
   * The universe the live runtime should stream: the newest valid artifact's,
   * else the one in force, restricted to `config.symbols` when the author listed
   * some at creation. Null when there is no artifact at all.
   */
  artifactUniverse(): UniverseMember[] | null {
    const cfg = this.manager.latestConfig ?? this.manager.activeConfig;
    if (cfg === null) return null;
    if (this.requestedSymbols.size === 0) return cfg.universe;
    return cfg.universe.filter((u) => this.requestedSymbols.has(u.symbol));
  }

  /** Symbols with an own position, working order or unreconciled entry this instance must keep receiving bars for. */
  heldSymbols(): string[] {
    const out = new Set(this.trades.keys());
    for (const p of this.book.positions()) out.add(p.symbol);
    for (const sym of this.book.openOrderSymbols()) out.add(sym);
    for (const [sym, st] of this.states) if (st.pending !== null) out.add(sym);
    return [...out].sort();
  }

  /** Live hook: the session guard's verdict, consulted before every entry. Null removes it. */
  setEntryGate(gate: (() => string | null) | null): void {
    this.entryGate = gate;
  }

  /** Live hook: the session's real close (minute of day, New York) when it is early. */
  setSessionClose(sessionDate: string, closeMinute: number): void {
    this.sessionCloseOverride = { date: sessionDate, closeMinute };
  }

  /**
   * Resolves the weekly config for a session date as the next bar would, with
   * this instance's own flatness. Adopts a pending artifact only while flat.
   */
  resolveWeeklyConfig(sessionDate: string): ConfigResolution {
    return this.manager.resolve(sessionDate, this.isFlat());
  }

  /** Positions this instance manages, for the dashboard. */
  tradeViews(): MomentumTradeView[] {
    return [...this.trades.values()].map((t) => ({
      symbol: t.symbol,
      qty: t.qty,
      entryPrice: t.entryPrice,
      lastPrice: t.lastPrice,
      stopPrice: Number.isFinite(t.stop) ? t.stop : null,
      trailing: t.trailing,
      enteredAt: t.enteredAt,
      exitDueAt: Number.isFinite(t.plan.maxHoldMinutes) ? t.enteredAt + t.plan.maxHoldMinutes * BAR_MS : null,
      exitReason: t.exitReason,
      adopted: t.adopted,
    }));
  }

  /** Daily halt state of the current session. */
  haltView(): MomentumHaltView {
    const h = this.halt;
    const haltPct = this.manager.activeConfig?.account.daily_halt_pct ?? null;
    const dayPnl = h.startEquity !== null && h.equity !== null ? h.equity - h.startEquity : null;
    return {
      sessionDate: h.sessionDate,
      haltPct,
      startEquity: h.startEquity,
      equity: h.equity,
      dayPnl,
      dayPnlPct: dayPnl !== null && h.startEquity ? dayPnl / h.startEquity : null,
      halted: h.halted,
    };
  }

  /** Timestamp of the last bar offered to evaluate(). */
  get lastBarAt(): number | null {
    return this.lastBarTs;
  }

  private isFlat(): boolean {
    if (this.trades.size > 0 || this.book.positions().length > 0 || this.book.openOrderSymbols().length > 0) return false;
    for (const st of this.states.values()) if (st.pending !== null) return false;
    return true;
  }

  private closeMinuteFor(date: string): number {
    const o = this.sessionCloseOverride;
    return o !== null && o.date === date ? Math.min(o.closeMinute, this.momentumConfig.session.closeMinute) : this.momentumConfig.session.closeMinute;
  }

  /** The decision recorded for a symbol's most recent bar. */
  lastDecision(symbol: string): BarDecision | null {
    return this.decisions.get(symbol) ?? null;
  }

  // ------------------------------------------------------------------
  // Per-bar decision
  // ------------------------------------------------------------------

  /**
   * Updates the symbol's indicators with one completed bar and decides whether
   * it is an entry candidate. Call once per bar, in time order.
   *
   * @param positionQty - net shares held in this symbol
   * @param flat - true when the strategy holds no position in any symbol
   *   (the only time the weekly config may switch)
   */
  decideBar(bar: Bar, positionQty: number, flat: boolean): BarDecision {
    const local = localTime(bar.ts);
    const base = (skip: BarSkipReason, res?: ConfigResolution): BarDecision => ({
      symbol: bar.symbol, assetId: null, barTs: bar.ts, sessionDate: local.date,
      runId: res?.protectionConfig?.run_id ?? null,
      configId: res?.protectionConfig?.selected?.config_id ?? null,
      entriesAllowed: false, components: {}, indicators: null, signal: false, intent: null, skipReason: skip,
    });
    const record = (d: BarDecision): BarDecision => {
      this.decisions.set(bar.symbol, d);
      return d;
    };

    if (!this.validBar(bar)) return record(base("bad_bar"));
    const { openMinute, closeMinute } = this.momentumConfig.session;
    if (local.weekend || local.minuteOfDay < openMinute || local.minuteOfDay >= closeMinute) {
      return record(base("outside_session"));
    }
    const st = this.stateOf(bar.symbol);
    if (st.lastTs !== null && bar.ts <= st.lastTs) return record(base("out_of_order"));
    st.lastTs = bar.ts;

    const res = this.manager.resolve(local.date, flat);
    const step = this.advance(st, bar, local, res);
    const d = base("no_signal", res);
    d.signal = step?.signal ?? false;
    d.components = step?.components ?? {};
    d.indicators = step?.indicators ?? null;

    // Open-position and one-entry-per-session bookkeeping.
    if (positionQty > 0) st.enteredSession = local.date;
    if (st.pending !== null && bar.ts > st.pending.barTs) st.pending = null;

    const skip = this.entryBlock(bar, local, positionQty, res, st, step);
    if (skip !== null) {
      d.skipReason = skip;
      return record(d);
    }
    const cfg = res.entryConfig as WeeklyConfig;
    const member = cfg.universe.find((u) => u.symbol === bar.symbol) as { asset_id: string };
    d.entriesAllowed = true;
    d.assetId = member.asset_id;
    d.runId = cfg.run_id;
    d.configId = (cfg.selected as { config_id: string }).config_id;
    d.intent = this.buildIntent(bar, local, cfg, member.asset_id, step as BankStep);
    d.skipReason = null;
    return record(d);
  }

  /** First rule that stops this bar from becoming an entry, or null. Order matters for the log only. */
  private entryBlock(
    bar: Bar, local: LocalTime, positionQty: number, res: ConfigResolution, st: SymbolState, step: BankStep | null,
  ): BarSkipReason | null {
    if (!res.entriesAllowed || res.entryConfig === null) return res.reason ?? "missing";
    const cfg = res.entryConfig;
    if (!cfg.universe.some((u) => u.symbol === bar.symbol)) return "symbol_not_in_universe";
    if (this.halt.halted && this.halt.sessionDate === local.date) return "daily_halt";
    // The platform has no entry score and cannot honour a threshold: fail closed rather than ignore it.
    if (cfg.account.entry_score_threshold !== null || step === null) return "params_unsupported";
    if (positionQty > 0) return "holding";
    if (st.enteredSession === local.date) return "already_entered_today";
    if (st.pending !== null) return "entry_pending";
    // Research: no new entry once m + 1 >= length - session_exit_minutes_before_close.
    const { openMinute } = this.momentumConfig.session;
    const closeMinute = this.closeMinuteFor(local.date);
    const m = local.minuteOfDay - openMinute;
    const exitM = closeMinute - openMinute - cfg.account.exit.session_exit_minutes_before_close;
    if (m + 1 >= exitM) return "entry_window_closed";
    if (!step.signal) {
      return Object.values(step.components).every((c) => c!.ready) ? "no_signal" : "indicators_not_ready";
    }
    const gate = this.entryGate?.() ?? null;
    if (gate !== null) return "session_guard";
    return null;
  }

  private buildIntent(bar: Bar, local: LocalTime, cfg: WeeklyConfig, assetId: string, step: BankStep): EntryIntent {
    const ex = cfg.account.exit;
    const closeMinute = this.closeMinuteFor(local.date);
    const exitPlan: ExitPlan = {
      entryAtr: step.indicators.atr,
      initialStopAtr: ex.initial_stop_atr,
      trailActivationAtr: ex.trail_activation_atr,
      trailDistanceAtr: ex.trail_distance_atr,
      maxHoldMinutes: ex.max_hold_minutes,
      sessionExitMinutesBeforeClose: ex.session_exit_minutes_before_close,
      sessionExitMinuteOfDay: closeMinute - ex.session_exit_minutes_before_close,
    };
    return {
      symbol: bar.symbol,
      assetId,
      runId: cfg.run_id,
      configId: (cfg.selected as { config_id: string }).config_id,
      barTs: bar.ts,
      sessionDate: local.date,
      referenceClose: bar.close,
      limitPrice: cfg.account.fill.kind === "limit_markup" ? bar.close * (1 + cfg.account.fill.limit_markup) : null,
      atr: step.indicators.atr,
      indicators: step.indicators,
      exitPlan,
    };
  }

  /**
   * Tells the strategy an entry for this bar was actually sent, so it will not
   * propose the same symbol again until the next bar resolves it. Not called by
   * decideBar(): a batch allocator may drop candidates it does not fund.
   */
  markEntrySubmitted(symbol: string, barTs: number): void {
    const st = this.states.get(symbol);
    if (st) st.pending = { barTs };
  }

  // ------------------------------------------------------------------
  // Indicators
  // ------------------------------------------------------------------

  private validBar(bar: Bar): boolean {
    const f = Number.isFinite;
    return (
      bar.timeframe === "1m" && typeof bar.symbol === "string" && bar.symbol !== "" &&
      f(bar.ts) && f(bar.open) && f(bar.high) && f(bar.low) && f(bar.close) && f(bar.volume) &&
      bar.high >= bar.low && bar.volume >= 0
    );
  }

  private stateOf(symbol: string): SymbolState {
    let st = this.states.get(symbol);
    if (!st) {
      st = {
        ring: new BarRing(this.momentumConfig.historyBars), lastTs: null, bank: null, bankKey: null,
        enteredSession: null, pending: null, lastIntent: null, pendingNotional: 0,
      };
      this.states.set(symbol, st);
    }
    return st;
  }

  /** Params of the config in force, resolved once per artifact. */
  private paramsFor(cfg: WeeklyConfig | null): BreakoutParams | null {
    if (cfg === null || cfg.selected === null) return null;
    const key = cfg.run_id + "|" + cfg.selected.config_id;
    if (this.resolvedParams?.key !== key) {
      const r = resolveBreakoutParams(cfg.selected);
      this.resolvedParams = { key, params: r.ok ? r.params : null };
    }
    return this.resolvedParams.params;
  }

  /**
   * Records the bar in the history and updates (or, after a week change,
   * rebuilds from history) the symbol's bank. Returns null when no usable
   * parameters are in force.
   */
  private advance(st: SymbolState, bar: Bar, local: LocalTime, res: ConfigResolution): BankStep | null {
    const bb: BankBar = {
      ts: bar.ts, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume,
      sessionId: local.date, minuteOfDay: local.minuteOfDay,
    };
    st.ring.push(bb);
    const cfg = res.protectionConfig;
    const params = this.paramsFor(cfg);
    if (cfg === null || params === null) {
      st.bank = null;
      st.bankKey = null;
      return null;
    }
    const key = (cfg.run_id) + "|" + (cfg.selected as { config_id: string }).config_id;
    if (st.bank !== null && st.bankKey === key) return st.bank.update(bb);

    const bank = new MomentumIndicatorBank(params, this.momentumConfig.signals);
    let step: BankStep | null = null;
    for (const b of st.ring.bars()) step = bank.update(b);
    st.bank = bank;
    st.bankKey = key;
    return step;
  }

  // ------------------------------------------------------------------
  // Engine adapter
  // ------------------------------------------------------------------

  evaluate(context: EvaluationContext): StrategySignal | null {
    if (!this.isActive || !this.momentumConfig.enabled) return null;
    const { symbol } = context;
    const bar = context.symbolState.get(symbol)?.latestBar;
    if (!bar) return null;
    // Quotes and trades re-evaluate between bars; only a new bar is a decision.
    const seen = this.seenTs.get(symbol);
    if (seen !== undefined && bar.ts <= seen) return null;
    this.seenTs.set(symbol, bar.ts);
    this.lastBarTs = bar.ts;

    // Only this strategy's own fills: the shared book nets every strategy per symbol.
    this.book.sync(context.orderState);
    this.book.updatePrice(symbol, bar.close);
    const position = this.book.position(symbol);
    const positionQty = position?.qty ?? 0;
    const local = localTime(bar.ts);
    const inSession = this.inSession(local);
    if (inSession) this.updateHalt(local.date, context.portfolioState.getRiskView().equity);

    // Always decide: it keeps the bar history and indicators current, even while holding.
    const decision = this.decideBar(bar, positionQty, this.isFlat());
    const openOrders = context.orderState.getOpenOrdersByStrategy(this.id).filter((o) => o.symbol === symbol);

    if (positionQty > 0) {
      const exit = inSession ? this.manageTrade(bar, local, position as Position, decision) : null;
      if (exit === null || openOrders.some((o) => o.side === "sell")) return null;
      return exit;
    }
    // Flat in this symbol: any trade it had is closed.
    this.trades.delete(symbol);

    const intent = decision.intent;
    if (intent === null || openOrders.length > 0) return null;
    const qty = Math.floor(this.sizer ? this.sizer(intent) : this.fundedQty(intent, context));
    if (!(qty >= 1)) return null;
    this.markEntrySubmitted(symbol, bar.ts);
    const st = this.stateOf(symbol);
    st.lastIntent = intent;
    st.pendingNotional = qty * (intent.limitPrice ?? intent.referenceClose);
    return this.buildSignal({
      symbol,
      direction: "long",
      qty,
      triggerValue: intent.indicators.breakoutThreshold,
      triggerLabel: "breakout_momentum_entry",
      meta: { ...(intent as unknown as Record<string, unknown>) },
      order: intent.limitPrice !== null
        ? { type: "limit", limitPrice: intent.limitPrice, timeInForce: "ioc" }
        : undefined,
    });
  }

  private inSession(local: LocalTime): boolean {
    const { openMinute } = this.momentumConfig.session;
    return !local.weekend && local.minuteOfDay >= openMinute && local.minuteOfDay < this.closeMinuteFor(local.date);
  }

  /**
   * Daily halt (P2-4): latches for the session once this strategy's own P&L
   * since the session's first bar (realized + unrealized, from its own book)
   * is account.daily_halt_pct of the capital allocated to it at that bar
   * (book equity x risk budget share). Other strategies' P&L never counts.
   */
  private updateHalt(sessionDate: string, bookEquity: number): void {
    const h = this.halt;
    const pnl = this.book.pnl();
    if (h.sessionDate !== sessionDate) {
      h.sessionDate = sessionDate;
      const allocated = bookEquity * this.capitalShare();
      h.startEquity = Number.isFinite(allocated) && allocated > 0 ? allocated : null;
      h.startPnl = pnl;
      h.halted = false;
    }
    if (h.startEquity === null) return;
    h.equity = h.startEquity + (pnl - h.startPnl);
    const haltPct = this.manager.activeConfig?.account.daily_halt_pct;
    if (h.halted || !(haltPct !== undefined && haltPct > 0)) return;
    // The epsilon keeps a loss of exactly the halt line (in decimal) from missing it by float rounding.
    if ((h.startPnl - pnl) / h.startEquity >= haltPct - 1e-12) h.halted = true;
  }

  /**
   * Exit rules for a held position on one completed in-session bar. Levels set
   * from a bar's close govern the next bar, as in research. Returns the close
   * signal, or null to keep holding.
   */
  private manageTrade(bar: Bar, local: LocalTime, position: Position, decision: BarDecision): StrategySignal | null {
    const t = this.tradeFor(bar, local, position, decision);
    t.qty = position.qty;
    t.lastPrice = bar.close;
    const barEnd = bar.ts + BAR_MS;

    let reason: MomentumExitReason | null = null;
    if (bar.ts >= t.enteredAt && bar.low <= t.stop) reason = t.trailing ? "trailing_stop" : "initial_stop";
    if (reason === null && bar.ts >= t.enteredAt) {
      if (bar.close > t.highestClose) t.highestClose = bar.close;
      if (t.highestClose >= t.entryPrice + t.plan.trailActivationAtr * t.atr) {
        const candidate = t.highestClose - t.plan.trailDistanceAtr * t.atr;
        if (candidate > t.stop) {
          t.stop = candidate;
          t.trailing = true;
        }
      }
    }
    const sessionExitMinute = this.closeMinuteFor(local.date) - t.plan.sessionExitMinutesBeforeClose;
    if (reason === null && this.halt.halted && this.halt.sessionDate === local.date) reason = "daily_halt";
    if (reason === null && local.minuteOfDay + 1 >= sessionExitMinute) reason = "session_exit";
    if (reason === null && barEnd >= t.enteredAt + t.plan.maxHoldMinutes * BAR_MS) reason = "time_exit";
    if (reason === null) return null;

    t.exitReason = reason;
    return this.buildSignal({
      symbol: bar.symbol,
      direction: "close_long",
      qty: position.qty,
      triggerValue: reason === "initial_stop" || reason === "trailing_stop" ? t.stop : bar.close,
      triggerLabel: `breakout_momentum_exit_${reason}`,
      meta: { exitReason: reason, entryPrice: t.entryPrice, stop: t.stop, atr: t.atr, enteredAt: t.enteredAt, adopted: t.adopted },
      cancelWorkingOrders: true,
    });
  }

  /**
   * The trade for a position in this strategy's own book: opened from this
   * instance's entry, or this run's position restored after a restart (exit
   * plan from the config in force, ATR from the current indicators, hold clock
   * from now; without an ATR there is no stop and only the time and session
   * exits apply). With no config in force it is held to the session exit only.
   */
  private tradeFor(bar: Bar, local: LocalTime, position: Position, decision: BarDecision): Trade {
    const existing = this.trades.get(bar.symbol);
    if (existing) return existing;
    const st = this.stateOf(bar.symbol);
    const own = st.lastIntent !== null && st.lastIntent.sessionDate === local.date ? st.lastIntent : null;
    let plan: ExitPlan;
    let atr: number;
    let enteredAt: number;
    if (own !== null) {
      plan = own.exitPlan;
      atr = own.atr;
      enteredAt = own.barTs + BAR_MS;
    } else {
      const ex = this.manager.activeConfig?.account.exit;
      const current = decision.indicators?.atr ?? NaN;
      atr = ex && Number.isFinite(current) && current > 0 ? current : NaN;
      const closeMinute = this.closeMinuteFor(local.date);
      const sessionExit = ex?.session_exit_minutes_before_close ?? FALLBACK_SESSION_EXIT_MINUTES;
      plan = {
        entryAtr: atr,
        initialStopAtr: ex?.initial_stop_atr ?? Number.POSITIVE_INFINITY,
        trailActivationAtr: ex?.trail_activation_atr ?? Number.POSITIVE_INFINITY,
        trailDistanceAtr: ex?.trail_distance_atr ?? Number.POSITIVE_INFINITY,
        maxHoldMinutes: ex?.max_hold_minutes ?? Number.POSITIVE_INFINITY,
        sessionExitMinutesBeforeClose: sessionExit,
        sessionExitMinuteOfDay: closeMinute - sessionExit,
      };
      enteredAt = bar.ts;
    }
    const entryPrice = position.avgEntryPrice > 0 ? position.avgEntryPrice : bar.close;
    const trade: Trade = {
      symbol: bar.symbol, entryPrice, atr, plan, enteredAt,
      highestClose: Number.NEGATIVE_INFINITY,
      stop: Number.isFinite(atr) ? entryPrice - plan.initialStopAtr * atr : Number.NEGATIVE_INFINITY,
      trailing: false, qty: position.qty, lastPrice: bar.close, exitReason: null, adopted: own === null,
    };
    st.enteredSession = local.date;
    this.trades.set(bar.symbol, trade);
    return trade;
  }

  /**
   * Funded-account size for one candidate (research C3/C4 through the P1-4
   * allocator, as a batch of one). Equity and cash are the book's; exposure,
   * open positions and pending entries are this instance's own.
   */
  private fundedQty(intent: EntryIntent, context: EvaluationContext): number {
    const account = this.manager.activeConfig?.account;
    if (!account) return 0;
    const view = context.portfolioState.getRiskView();
    const own = this.book.positions();
    let exposure = 0;
    for (const p of own) exposure += Math.abs(p.qty * p.currentPrice);
    let pending = 0;
    for (const [sym, st] of this.states) {
      if (st.pending === null || this.book.position(sym)) continue;
      pending += 1;
      exposure += st.pendingNotional;
    }
    const allocation = allocateBatch(
      [{ intent, dollarVolumeMedian: 0, sameMinuteVolumes: this.sameMinuteVolumes(intent) }],
      {
        equity: view.equity * this.capitalShare(),
        cashFree: view.cash,
        exposureUsed: exposure,
        openPositions: own.length,
        pendingOrders: pending,
        enteredToday: new Set(),
      },
      account,
    );
    return allocation.orders[0]?.qty ?? 0;
  }

  /**
   * Share of the book this run sizes against: its risk budget's maxCapitalPct
   * (a paper sandbox is capped below 1), else all of it, as research's
   * dedicated account. The daily halt is measured on the same base.
   */
  private capitalShare(): number {
    const pct = this.momentumConfig.riskBudget?.maxCapitalPct;
    return typeof pct === "number" && pct > 0 && pct < 1 ? pct : 1;
  }

  /** Volume at the decision bar's minute in earlier sessions, oldest first (liquidity cap input). */
  private sameMinuteVolumes(intent: EntryIntent): number[] {
    const st = this.states.get(intent.symbol);
    if (!st) return [];
    const minute = localTime(intent.barTs).minuteOfDay;
    const out: number[] = [];
    for (const b of st.ring.bars()) {
      if (b.minuteOfDay === minute && b.sessionId < intent.sessionDate) out.push(b.volume);
    }
    return out;
  }

  // ------------------------------------------------------------------
  // Warm-up (core/live/strategyWarmer.ts)
  // ------------------------------------------------------------------

  /** Calendar span of the relative-volume history (the deepest window), with weekend and holiday slack. */
  warmUpLookbackMs(): number {
    const sessions = this.momentumConfig.signals.rvolHistorySessions + 1;
    return (Math.ceil((sessions * 7) / 5) + 4) * DAY_MS;
  }

  /**
   * Rebuilds each symbol's bar history from complete regular-session bars
   * (ascending by ts). Never decides or signals, and does not touch entered or
   * pending state. Indicators are built from this history when the first config
   * is adopted.
   */
  warmUp(bars: Bar[]): number {
    const completeBefore = nowMs() - BAR_MS;
    const { openMinute, closeMinute } = this.momentumConfig.session;
    let primed = 0;
    for (const bar of bars) {
      if (bar.ts > completeBefore || !this.validBar(bar)) continue;
      const local = localTime(bar.ts);
      if (local.weekend || local.minuteOfDay < openMinute || local.minuteOfDay >= closeMinute) continue;
      const st = this.stateOf(bar.symbol);
      if (st.lastTs !== null && bar.ts <= st.lastTs) continue;
      st.lastTs = bar.ts;
      st.ring.push({
        ts: bar.ts, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume,
        sessionId: local.date, minuteOfDay: local.minuteOfDay,
      });
      st.bank = null; // rebuilt from the ring on the next live bar
      st.bankKey = null;
      primed++;
    }
    return primed;
  }
}
