/**
 * runtime/team3Backtest.ts
 *
 * Runs one Team 3 ablation backtest under TEAM3_PROTOCOL (contract/protocol.ts)
 * and prints every column docs/team3/ablation.md requires as one TEAM3_ROW line.
 * Local only: bars come from the process bar cache (BAR_CACHE, file by default,
 * filled from Alpaca on a miss) and nothing is written to the database.
 *
 *   npx ts-node src/runtime/team3Backtest.ts
 *
 * Env:
 *   TEAM3_GROUP            core (default) | momentum   (AGENT_GUIDE.md §2)
 *   TEAM3_WINDOW           in (default) | out (ablation.md header) | YYYY-MM-DD:YYYY-MM-DD (a later forward window;
 *                          must start after the OOS end, so it can never reopen the locked OOS)
 *   TEAM3_CONFIG           JSON overrides vs the research baseline (DEFAULT_TEAM3_REVERSAL_CONFIG, not the L2 form pre-fill), e.g. {"useVwapRegime":true}
 *   TEAM3_STRATEGY         team3_reversal (default) | beginner_reversal (the A00 reference) | any catalog type
 *   TEAM3_EXCLUDE          comma list of the group's symbols to leave out, e.g. SPY,QQQ (Q2.5)
 *   TEAM3_DUMP             directory: write <backtestId>.trades.json (round trips + every symbol's bars) for offline analysis
 *   TEAM3_COST_SCALE       diagnostic: multiply slippage, half spread and commission by this (e.g. 0.5). Never an ablation row.
 *   TEAM3_NO_CACHE         1: bars straight from Alpaca, not written to the bar cache (same bars; Stage 4)
 *   TEAM3_DIAGNOSTIC       zero_cost: no slippage, spread or commission. Measures the GROSS edge.
 *                          Diagnostic only: never report it as an ablation row.
 *
 * Why not runtime/backtest.ts: it passes no riskConfig, so the platform default
 * applies (drawdown stop at -$5,000, .env caps), which the protocol forbids.
 * The research branch version also saved each run to Supabase; this one does not.
 */

import fs from "node:fs";
import path from "node:path";
import { BacktestEngine } from "../core/backtest/backtestEngine";
import { BacktestLoader } from "../core/backtest/backtestLoader";
import { getBarCache } from "../adapters/barCacheFactory";
import { createTickSource } from "../adapters/alpaca/historicalData";
import { buildBacktestStrategies } from "../core/backtest/strategyFactory";
import { TEAM3_GROUPS, TEAM3_WINDOWS, protocolBacktestConfig, universeOf } from "../strategies/team3Reversal/contract/protocol";
import { mechanismMetrics } from "./team3Metrics";
import { pairRoundTrips, type MetricBar } from "./team3Metrics/trades";
import { dailyPnl } from "../strategies/team3Reversal/contract/daily";
import { STRATEGY_DEFINITIONS, configProblem } from "../config/strategyDefaults";
import { DEFAULT_TEAM3_REVERSAL_CONFIG } from "../strategies/team3Reversal/team3ReversalConfig";
import type { BaseStrategyConfig, StrategySignal } from "../types/strategy";
import { logger } from "../utils/logger";

const GROUPS: Record<string, string[]> = TEAM3_GROUPS;
const WINDOWS: Record<string, { startDate: string; endDate: string }> = TEAM3_WINDOWS;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** in | out from the protocol, or a forward window "start:end" that begins after the OOS end. */
function resolveWindow(key: string): { startDate: string; endDate: string } {
  if (WINDOWS[key]) return WINDOWS[key];
  const [startDate, endDate] = key.split(":");
  if (!DATE.test(startDate ?? "") || !DATE.test(endDate ?? "") || startDate > endDate) {
    throw new Error(`TEAM3_WINDOW must be ${Object.keys(WINDOWS).join(" | ")} or YYYY-MM-DD:YYYY-MM-DD`);
  }
  if (startDate <= TEAM3_WINDOWS.out.endDate) {
    throw new Error(`a custom TEAM3_WINDOW must start after the OOS end ${TEAM3_WINDOWS.out.endDate}`);
  }
  // Whole UTC days, like TEAM3_WINDOWS, so the end date's session is included.
  return { startDate: `${startDate}T00:00:00Z`, endDate: `${endDate}T23:59:59Z` };
}


async function main(): Promise<void> {
  // Empty values (e.g. `TEAM3_GROUP=` in .env) mean "use the default".
  const group = (process.env.TEAM3_GROUP?.trim() || "core").toLowerCase();
  const windowKey = (process.env.TEAM3_WINDOW?.trim() || "in").toLowerCase();
  if (!GROUPS[group]) throw new Error(`TEAM3_GROUP must be one of ${Object.keys(GROUPS).join(", ")}`);
  const win = resolveWindow(windowKey);
  const overrides = JSON.parse(process.env.TEAM3_CONFIG?.trim() || "{}") as Record<string, unknown>;

  const type = process.env.TEAM3_STRATEGY?.trim() || "team3_reversal";
  const definition = STRATEGY_DEFINITIONS[type];
  if (!definition) throw new Error(`unknown TEAM3_STRATEGY ${type}`);
  const diagnostic = process.env.TEAM3_DIAGNOSTIC?.trim() || "";
  if (diagnostic && diagnostic !== "zero_cost") throw new Error("TEAM3_DIAGNOSTIC must be zero_cost or empty");

  const exclude = (process.env.TEAM3_EXCLUDE?.trim() || "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const notInGroup = exclude.filter((s) => !GROUPS[group].includes(s));
  if (notInGroup.length) throw new Error(`TEAM3_EXCLUDE: ${notInGroup.join(",")} not in ${group}`);
  const symbols = GROUPS[group].filter((s) => !exclude.includes(s));
  if (!symbols.length) throw new Error("TEAM3_EXCLUDE leaves no symbols");

  // team3_reversal rows are changes vs the research baseline, not the catalog default:
  // the manifest's defaultConfig is the released L2 form pre-fill (useSpyDivergence, 150-bar hold).
  const base = type === "team3_reversal" ? DEFAULT_TEAM3_REVERSAL_CONFIG : definition.defaultConfig;
  const strategyConfig = {
    ...base,
    ...overrides,
    symbols,
    type,
  } as unknown as BaseStrategyConfig;
  const problem = configProblem(type, strategyConfig as unknown as Record<string, unknown>);
  if (problem) throw new Error(`invalid config: ${problem}`);

  const config = protocolBacktestConfig(strategyConfig, win, definition.algorithmVersion);
  if (diagnostic === "zero_cost") config.fillModel = { slippageBps: 0, halfSpreadBps: 0, commissionPerShare: 0 };
  const costScale = process.env.TEAM3_COST_SCALE?.trim() ? Number(process.env.TEAM3_COST_SCALE) : null;
  if (costScale !== null) {
    if (!(costScale >= 0) || diagnostic) throw new Error("TEAM3_COST_SCALE must be >= 0 and not combined with TEAM3_DIAGNOSTIC");
    // Protocol costs: slippage 5 bps, half spread 2 bps (fill model default), $0.005/share.
    config.fillModel = { slippageBps: 5 * costScale, halfSpreadBps: 2 * costScale, commissionPerShare: 0.005 * costScale };
  }

  // Record every signal (meta included) so the row can report exit reasons and hold times.
  const signals: StrategySignal[] = [];
  // Every bar each symbol showed the strategy, for the Stage 2 mechanism metrics (team3Metrics/).
  const barsBySymbol = new Map<string, MetricBar[]>();
  // Stage 4: entries the gross cap blocked (the strategy skips them with "no room"), for the cap-binding report.
  let capBlocked = 0;
  // TEAM3_NO_CACHE=1: read bars straight from Alpaca (same SIP bars) without writing them to the bar cache (Stage 4: keeps the cache small).
  const noCache = process.env.TEAM3_NO_CACHE?.trim() === "1";
  const engine = new BacktestEngine(new BacktestLoader(noCache ? {} : { cache: getBarCache() }), { tickSource: createTickSource });
  const result = await engine.run(config, () => buildBacktestStrategies(config).map((st) => {
    const evaluate = st.evaluate.bind(st);
    const s = st as unknown as { skip?: (msg: string) => null };
    if (typeof s.skip === "function") {
      const skip = s.skip.bind(st);
      s.skip = (msg: string) => { if (msg.includes("no room")) capBlocked += 1; return skip(msg); };
    }
    st.evaluate = (ctx) => {
      const b = ctx.symbolState.get(ctx.symbol)?.latestBar;
      if (b) {
        const list = barsBySymbol.get(ctx.symbol) ?? [];
        if (!list.length || list[list.length - 1].ts < b.ts) list.push({ ts: b.ts, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
        barsBySymbol.set(ctx.symbol, list);
      }
      const sig = evaluate(ctx); if (sig) signals.push(sig); return sig;
    };
    return st;
  }));
  if (result.status !== "completed") throw new Error(`backtest ${result.status}: ${result.error_message ?? ""}`);


  // ---- ablation columns -------------------------------------------------
  const m = result.metrics;
  const curve = result.equity_curve ?? [];
  const start = config.initialCapital;
  const end = curve.length ? curve[curve.length - 1].equity : start;
  const netPnl = end - start;

  // Traded notional: entry side of each round trip = half of all fill notional.
  const fills = result.fills ?? [];
  const tradedNotional = fills.reduce((s, f) => s + Math.abs(f.notional), 0) / 2;
  const costs = fills.reduce((s, f) => s + (f.commission ?? 0), 0);

  // Daily P&L from the last equity point of each ET trading day (contract/daily.ts: the
  // engine's wall-clock final snapshot is folded into the last real day, not counted as a day).
  const dailyRows = dailyPnl(curve, start, win);
  const daily = dailyRows.map((d) => d.pnl);
  const mean = daily.reduce((a, b) => a + b, 0) / (daily.length || 1);
  const sd = Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(daily.length - 1, 1));
  const sharpeDaily = sd > 0 ? (mean / sd) * Math.sqrt(252) : 0;

  let peak = start, maxDd = 0, maxDdPct = 0;
  for (const p of curve) {
    peak = Math.max(peak, p.equity);
    if (peak - p.equity > maxDd) { maxDd = peak - p.equity; maxDdPct = maxDd / peak; }
  }

  // Team 3 only: exit-reason mix, hold times and signal-level gross bps (close vs real entry fill, before exit costs).
  const exits = signals.filter((x) => x.meta?.kind === "exit");
  const byReason: Record<string, { n: number; avgGrossBps: number; avgBars: number }> = {};
  for (const x of exits) {
    const r = String(x.meta?.reason);
    const b = (byReason[r] ??= { n: 0, avgGrossBps: 0, avgBars: 0 });
    b.n += 1;
    b.avgGrossBps += (Number(x.meta?.pnlBpsGross) - b.avgGrossBps) / b.n;
    b.avgBars += (Number(x.meta?.barsHeld) - b.avgBars) / b.n;
  }
  for (const b of Object.values(byReason)) { b.avgGrossBps = +b.avgGrossBps.toFixed(2); b.avgBars = +b.avgBars.toFixed(1); }
  // Per-symbol exit counts: lets two runs' identical totals be told apart (shared-output check).
  const exitsBySymbol: Record<string, Record<string, number>> = {};
  for (const x of exits) {
    const s = (exitsBySymbol[x.symbol] ??= {});
    const r = String(x.meta?.reason);
    s[r] = (s[r] ?? 0) + 1;
  }
  const targetBars = exits.filter((x) => x.meta?.reason === "target").map((x) => Number(x.meta?.barsHeld)).sort((a, b) => a - b);
  const entries = signals.filter((x) => x.meta?.kind === "enter");
  const entryZ = entries.map((x) => Math.abs(Number(x.meta?.vwapZ)));

  const row = {
    strategy: type, version: definition.algorithmVersion, diagnostic: diagnostic || (costScale !== null ? `cost_scale_${costScale}` : null),
    group, universe: universeOf(symbols), excluded: exclude.length ? exclude : null, window: windowKey, config: overrides,
    netPnl: +netPnl.toFixed(2),
    trades: m.totalTrades,
    avgBpsPerTrade: tradedNotional > 0 ? +((netPnl / tradedNotional) * 1e4).toFixed(2) : null,
    winRatePct: +(m.winRate * 100).toFixed(1),
    payoff: m.avgLoss ? +(m.avgWin / Math.abs(m.avgLoss)).toFixed(2) : null,
    profitFactor: m.profitFactor != null ? +m.profitFactor.toFixed(2) : null,
    sharpeDaily: +sharpeDaily.toFixed(2),
    maxDdUsd: +maxDd.toFixed(2),
    maxDdPct: +(maxDdPct * 100).toFixed(2),
    commissions: +costs.toFixed(2),
    tradingDays: daily.length,
    worstDay: daily.length ? +Math.min(...daily).toFixed(2) : null,
    pctDaysProfitable: daily.length ? +((daily.filter((d) => d > 0).length / daily.length) * 100).toFixed(1) : null,
    engineSharpe: m.sharpeRatio ?? null,
    exitReasons: exits.length ? byReason : null,
    exitsBySymbol: exits.length ? exitsBySymbol : null,
    medianTargetBars: targetBars.length ? targetBars[Math.floor(targetBars.length / 2)] : null,
    entriesPastStop: entries.length ? entryZ.filter((z) => z >= Number((strategyConfig as unknown as Record<string, unknown>).stopZ ?? Infinity)).length : null,
    medianEntryZ: entryZ.length ? +[...entryZ].sort((a, b) => a - b)[Math.floor(entryZ.length / 2)].toFixed(2) : null,
    mechanism: type === "team3_reversal"
      ? mechanismMetrics({ signals, roundTrips: pairRoundTrips(signals), barsBySymbol, daily: dailyRows, config: strategyConfig as unknown as Record<string, unknown> })
      : null,
    capBlocked,
    entryAttempts: entries.length + capBlocked,
    backtestId: result.id,
    events: result.event_count,
  };
  console.log("TEAM3_ROW " + JSON.stringify(row));

  const dumpDir = process.env.TEAM3_DUMP?.trim();
  if (dumpDir) {
    fs.mkdirSync(dumpDir, { recursive: true });
    const file = path.join(dumpDir, `${result.id}.trades.json`);
    fs.writeFileSync(file, JSON.stringify({
      backtestId: result.id, row, symbols, config: strategyConfig,
      // For runtime/team3Bootstrap.ts, which pairs two dumps by ET date (local runs are not saved).
      window: win, initialCapital: start, daily: dailyRows,
      roundTrips: pairRoundTrips(signals),
      bars: Object.fromEntries([...barsBySymbol].map(([s, bs]) => [s, bs.map((b) => [b.ts, b.open, b.high, b.low, b.close, b.volume])])),
    }));
    logger.info("runtime/team3Backtest: dump written", { file });
  }

}

main().catch((err) => {
  logger.error("runtime/team3Backtest: fatal error", { err });
  process.exit(1);
});
