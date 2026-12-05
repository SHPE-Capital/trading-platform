/**
 * strategies/correlationContinuation/manifest.ts
 *
 * Platform registration. Backtests run through the common engine's tick replay
 * (core/backtest/tickReplay.ts: historical trades, quotes on demand, IOC fills
 * at the replayed quote); live runs receive both symbols' trades and quotes
 * from the runner's market-data subscription.
 *
 * The AI gate is not offered here: a strategy must not make network calls on
 * the event path, so validate() refuses aiEnabled and the CLI keeps the Ollama
 * experiments (src/runtime/correlationContinuation.ts).
 */

import { asProblem, type StrategyManifest } from "../../config/strategyManifest";
import {
  CorrelationContinuationStrategy,
  DEFAULT_CORRELATION_CONTINUATION_CONFIG,
  createCorrelationContinuationConfig,
  validateCorrelationContinuationConfig,
  type CorrelationContinuationConfig,
} from "./correlationContinuationStrategy";

const fromSaved = (config: Record<string, unknown>) =>
  createCorrelationContinuationConfig(config as Partial<CorrelationContinuationConfig>);

export const correlationContinuationManifest: StrategyManifest = {
  type: "correlation_continuation",
  status: "ready",
  label: "Correlation Continuation",
  description:
    "Trend continuation on one ETF confirmed by a correlated ETF: after both pull back to their 09:30-10:00 " +
    "opening-range edge and the confirming fund turns first, enter with a 1 ATR stop and 1:1 target, " +
    "$25 risk per trade, $75 daily loss limit, news blackouts, flat by 15:00 ET. Replays trades and quotes in backtests.",
  version: CorrelationContinuationStrategy.VERSION,
  defaultConfig: { ...DEFAULT_CORRELATION_CONTINUATION_CONFIG, name: "Correlation Continuation: QQQ/SPY" },
  create: (config) => new CorrelationContinuationStrategy(fromSaved(config)),
  validate: (config) => asProblem(() => validateCorrelationContinuationConfig(fromSaved(config))),
  params: [
    { key: "symbols", label: "Traded, confirming symbol", kind: "symbols", hint: "Exactly two, traded first, e.g. QQQ, SPY" },
    { key: "riskPerTrade", label: "Risk per trade ($)", kind: "number", min: 1, step: 1, hint: "Loss at the stop, costs included" },
    { key: "targetProfit", label: "Target profit ($)", kind: "number", min: 1, step: 1, hint: "Equal to the risk gives a 1:1 target" },
    { key: "stopAtr", label: "Stop distance (ATR)", kind: "number", min: 0.1, step: 0.1 },
    { key: "dailyLossLimit", label: "Daily loss limit ($)", kind: "number", min: 1, step: 1 },
    { key: "dailyTradeLimit", label: "Max trades per day", kind: "number", min: 1, step: 1 },
    { key: "maxPositionUsd", label: "Max position ($)", kind: "number", min: 100, step: 100, hint: "Keep at or below the risk engine's MAX_POSITION_SIZE_USD" },
    { key: "firstWindowEndMinute", label: "First entry by (min after 00:00 ET)", kind: "number", min: 601, max: 959, step: 1, hint: "720 = 12:00; later entries need a closed morning trade" },
    { key: "closeMinute", label: "Flat by (min after 00:00 ET)", kind: "number", min: 602, max: 960, step: 1, hint: "900 = 15:00" },
    { key: "maxSpreadBps", label: "Max spread (bps)", kind: "number", min: 0, step: 0.5 },
    { key: "newsFilter", label: "Block entries around CPI, jobs and FOMC", kind: "boolean" },
    { key: "allowShort", label: "Allow shorts", kind: "boolean" },
  ],
};
