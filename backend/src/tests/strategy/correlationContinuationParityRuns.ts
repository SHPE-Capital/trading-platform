/**
 * Runs that pin the correlation-continuation harness's results. The golden file
 * next to this was produced by the pre-refactor harness (session.ts with its own
 * entry/exit code); the parity test replays the same runs through the current
 * harness, which drives CorrelationContinuationStrategy, and compares.
 *
 * Regenerate only for an intended behaviour change (with a VERSION bump):
 *   npx ts-node --transpile-only src/tests/strategy/correlationContinuationParityRuns.ts
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { AnalysisConfig } from "../../strategies/correlationContinuation/analysis";
import type { AssessmentRecord, AssessmentRequest } from "../../strategies/correlationContinuation/assessment";
import { fixtureCalendar, syntheticTape } from "../../strategies/correlationContinuation/fixture";
import type { ContinuationConfig } from "../../strategies/correlationContinuation/parameters";
import { runContinuation, type SessionCalendar, type TapeRecord } from "../../strategies/correlationContinuation/session";

export const DATE = "2025-01-03";
export const at = (clock: string) => Date.parse(`${DATE}T${clock}-05:00`);

/** Small candles and short indicator periods so a few dozen prints build a full setup. */
export const smallAnalysis: Partial<AnalysisConfig> = {
  ticksPerBar: 2, rangeStartMinute: 595, overnightMinTrades: 4, emaShort: 2, emaTrend: 3, emaBroad: 6,
  emaSlopeLookback: 1, macdFast: 2, macdSlow: 4, macdSignal: 2, atrPeriod: 3, adxPeriod: 3,
  adxTrending: 0, adxRanging: 0, regimeWeights: { emaOrder: 1, emaSlope: 0, adx: 0, macd: 0, structure: 0, vwap: 0 },
  confirmationThreshold: 2, touchAtr: 0.15, minPriceIncrement: 0.01, correlationEnabled: false,
};
export const smallConfig: Partial<ContinuationConfig> = { analysis: smallAnalysis, aiEnabled: false, volatilityFilter: false, maxMarketAgeMs: 60_000 };
export const smallCalendar: SessionCalendar[] = [{ date: DATE, closeMinute: 960, news: [], newsComplete: true }];

type Status = Extract<TapeRecord, { kind: "status" }>;
export const status = (clock: string, patch: Partial<Status> = {}): TapeRecord =>
  ({ kind: "status", ts: at(clock), halted: false, shortable: true, shortRestricted: false, buyingPower: 100_000, ...patch });

/** Prices mirror around 100 for the bearish variant, so the same path sets up a short. */
export function trade(symbol: string, clock: string, price: number, short = false): TapeRecord {
  const ts = at(clock);
  return { kind: "trade", ts, data: { symbol, ts, isoTs: "", price: short ? 200 - price : price, size: 10 } };
}

export function quote(symbol: string, clock: string, mid: number, short = false, size = 50): TapeRecord {
  const ts = at(clock);
  const center = short ? 200 - mid : mid;
  const bid = Math.round((center - 0.005) * 1000) / 1000;
  const ask = Math.round((center + 0.005) * 1000) / 1000;
  return { kind: "quote", ts, data: {
    symbol, ts, isoTs: "", bidPrice: bid, askPrice: ask, bidSize: size, askSize: size,
    midPrice: (bid + ask) / 2, spread: ask - bid, microPrice: (bid + ask) / 2, imbalance: 0,
  } };
}

/** Trending morning; QQQ then SPY touch the 100.00 range edge, SPY confirms on completed candles (entry at 10:00:40). */
export function setupTape(opts: { short?: boolean; status?: Partial<Status>; quoteSize?: number } = {}): TapeRecord[] {
  const s = opts.short ?? false;
  const tape: TapeRecord[] = [status("09:50:00", opts.status)];
  const both = (clock: string, price: number) => tape.push(trade("QQQ", clock, price, s), trade("SPY", clock, price, s));
  for (let i = 0; i < 24; i++) both(`09:50:${String(i).padStart(2, "0")}`, 92 + i / 3);
  both("09:55:00", 100);
  both("09:56:00", 100.12);
  both("09:57:00", 100.05);
  both("09:59:00", 100.12);
  tape.push(status("10:00:00", opts.status));
  tape.push(trade("QQQ", "10:00:01", 100.005, s), trade("SPY", "10:00:10", 100.007, s), trade("SPY", "10:00:20", 100.10, s),
    trade("SPY", "10:00:30", 100.30, s), quote("QQQ", "10:00:39", 100.005, s, opts.quoteSize), quote("SPY", "10:00:39", 100.345, s),
    trade("SPY", "10:00:40", 100.35, s));
  return tape;
}

const close = (s = false, mid = 100.5): TapeRecord[] => [quote("QQQ", "15:00:00", mid, s), { kind: "clock", ts: at("15:00:00") }];
const move = (mid: number, s = false, clock = "10:01:00", size = 50): TapeRecord[] => [quote("QQQ", clock, mid, s, size), trade("QQQ", clock, mid, s)];

function assessor(kind: "approve" | "reject" | "fail") {
  return async (request: AssessmentRequest): Promise<AssessmentRecord> => {
    if (kind === "fail") throw new Error("assessor down");
    return {
      ts: request.candidate.ts, model: "parity-stub",
      value: {
        regime: request.candidate.direction === "long" ? "bullish" : "bearish", bias: request.candidate.direction,
        confidence: kind === "approve" ? 90 : 10, instrumentsAgree: true, movement: "retracement",
        spyConfirmed: true, approved: kind === "approve", explanation: "parity stub",
      },
    };
  };
}

interface ParityRun {
  name: string;
  tape: () => Iterable<TapeRecord>;
  config: Partial<ContinuationConfig>;
  calendar?: SessionCalendar[];
  sharesPerQuoteSize?: number;
  ai?: "approve" | "reject" | "fail";
}

const rules = { aiEnabled: false };
const relaxed = {
  firstWindowEndMinute: 899,
  analysis: { touchWindowMs: 15 * 60_000, confirmationWindowMs: 15 * 60_000, touchAtr: 0.25, penetrationAtr: 1.0, sustainedBreakoutMs: 3 * 60_000 },
} satisfies Partial<ContinuationConfig>;
const fixture = { tape: syntheticTape, calendar: fixtureCalendar, sharesPerQuoteSize: 1 };

export const parityRuns: ParityRun[] = [
  { name: "long target", tape: () => [...setupTape(), ...move(100.6), ...close()], config: smallConfig },
  { name: "long stop", tape: () => [...setupTape(), ...move(99.3), ...close()], config: smallConfig },
  { name: "long session close", tape: () => [...setupTape(), ...move(100.1), ...close()], config: smallConfig },
  { name: "short target", tape: () => [...setupTape({ short: true }), ...move(100.6, true), ...close(true)], config: smallConfig },
  { name: "short unavailable", tape: () => [...setupTape({ short: true, status: { shortable: false } }), ...move(100.6, true), ...close(true)], config: smallConfig },
  { name: "shorts disabled", tape: () => [...setupTape({ short: true }), ...move(100.6, true), ...close(true)], config: { ...smallConfig, allowShort: false } },
  { name: "halted", tape: () => [...setupTape({ status: { halted: true } }), ...move(100.6), ...close()], config: smallConfig },
  { name: "no buying power", tape: () => [...setupTape({ status: { buyingPower: 0 } }), ...move(100.6), ...close()], config: smallConfig },
  { name: "no status", tape: (): TapeRecord[] => [...setupTape().filter((r) => r.kind !== "status"), ...move(100.6), ...close()], config: smallConfig },
  { name: "news calendar missing", tape: () => [...setupTape(), ...move(100.6), ...close()], config: smallConfig, calendar: [{ ...smallCalendar[0], newsComplete: false }] },
  { name: "news blackout", tape: () => [...setupTape(), ...move(100.6), ...close()], config: smallConfig, calendar: [{ ...smallCalendar[0], news: [at("10:05:00")] }] },
  { name: "news filter off", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, newsFilter: false }, calendar: [{ ...smallCalendar[0], newsComplete: false }] },
  { name: "wide spread", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, maxSpreadBps: 0.5 } },
  { name: "partial entry fill", tape: () => [...setupTape({ quoteSize: 1 }), ...move(100.6), ...close()], config: smallConfig, sharesPerQuoteSize: 7 },
  { name: "partial exit fill", tape: () => [...setupTape(), ...move(100.6, false, "10:01:00", 1), ...move(100.62, false, "10:01:05"), ...close()], config: smallConfig, sharesPerQuoteSize: 20 },
  { name: "emergency shutdown", tape: () => [...setupTape(), ...move(100.1), quote("QQQ", "10:02:00", 100.1), { kind: "shutdown", ts: at("10:02:00") }, ...move(100.1, false, "10:02:01"), ...close()], config: smallConfig },
  { name: "early close blocks entry", tape: () => [...setupTape(), ...move(100.6), ...close()], config: smallConfig, calendar: [{ ...smallCalendar[0], closeMinute: 601 }] },
  { name: "daily trade limit", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, dailyTradeLimit: 1 } },
  { name: "AI approves", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, aiEnabled: true, aiMaxAgeMs: 60_000 }, ai: "approve" },
  { name: "AI rejects", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, aiEnabled: true, aiMaxAgeMs: 60_000 }, ai: "reject" },
  { name: "AI unavailable", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, aiEnabled: true, aiMaxAgeMs: 60_000 }, ai: "fail" },
  { name: "AI without assessor", tape: () => [...setupTape(), ...move(100.6), ...close()], config: { ...smallConfig, aiEnabled: true } },
  { name: "fixture: technical rules", ...fixture, config: rules },
  { name: "fixture: relaxed QQQ-only", ...fixture, config: { ...rules, ...relaxed, analysis: { ...relaxed.analysis, spyConfirmationEnabled: false, correlationEnabled: false } } },
];

/** The comparable part of a harness result (no ids, no wall-clock values). */
export async function runParity(run: ParityRun) {
  const result = await runContinuation(run.name, run.tape(), run.config, {
    sharesPerQuoteSize: run.sharesPerQuoteSize ?? 100, calendar: run.calendar ?? smallCalendar,
    ...(run.ai ? { assess: assessor(run.ai) } : {}),
  });
  return JSON.parse(JSON.stringify({
    name: result.name, pair: result.pair, metrics: result.metrics, days: result.days, trades: result.trades,
    gates: result.diagnostics.gates, orders: result.diagnostics.orders, partialFills: result.diagnostics.partialFills,
    openQuantity: result.diagnostics.openQuantity, inputRecords: result.diagnostics.inputRecords,
    funnel: result.diagnostics.funnel, assessments: result.assessments.size,
    lastAssessment: result.diagnostics.lastAssessment,
  }));
}

export const goldenFile = path.join(__dirname, "fixtures", "correlationContinuationGolden.json");

if (require.main === module) {
  (async () => {
    const out = [];
    for (const run of parityRuns) {
      out.push(await runParity(run));
      const r = out.at(-1);
      console.log(`PARITY ${run.name}: trades=${r.metrics.trades} pnl=${r.metrics.netPnl.toFixed(4)} orders=${r.orders} partial=${r.partialFills} gates=${JSON.stringify(r.gates)} reasons=${r.trades.map((t: { reason: string }) => t.reason).join(",")}`);
    }
    writeFileSync(goldenFile, JSON.stringify(out, null, 2) + "\n");
  })().catch((error) => { console.error(error); process.exitCode = 1; });
}
