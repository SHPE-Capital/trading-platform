import type { AnalysisConfig } from "./analysis";

export interface ContinuationConfig {
  analysis: Partial<AnalysisConfig>;
  initialCapital: number;
  riskPerTrade: number;
  targetProfit: number;
  stopAtr: number;
  dailyLossLimit: number;
  dailyTradeLimit: number;
  firstWindowEndMinute: number;
  closeMinute: number;
  tickSize: number;
  slippageBps: number;
  commissionPerShare: number;
  maxAtrPct: number;
  maxSpreadBps: number;
  /** Largest position notional for this strategy; sizes below it hit the full risk budget. */
  maxPositionUsd: number;
  minQuoteSize: number;
  maxMarketAgeMs: number;
  maxStatusAgeMs: number;
  newsBeforeMs: number;
  newsAfterMs: number;
  newsFilter: boolean;
  spreadFilter: boolean;
  liquidityFilter: boolean;
  volatilityFilter: boolean;
  allowShort: boolean;
  aiEnabled: boolean;
  aiConfidence: number;
  aiTimeoutMs: number;
  aiMaxAgeMs: number;
  aiModel: string;
}

export const continuationDefaults: ContinuationConfig = {
  analysis: {},
  initialCapital: 100_000,
  riskPerTrade: 25,
  targetProfit: 25,
  stopAtr: 1,
  dailyLossLimit: 75,
  dailyTradeLimit: 5,
  firstWindowEndMinute: 720,
  closeMinute: 900,
  tickSize: 0.01,
  slippageBps: 0.5,
  commissionPerShare: 0.005,
  maxAtrPct: 0.01,
  maxSpreadBps: 5,
  maxPositionUsd: 60_000,
  minQuoteSize: 1,
  maxMarketAgeMs: 5_000,
  maxStatusAgeMs: 60_000,
  newsBeforeMs: 600_000,
  newsAfterMs: 900_000,
  newsFilter: true,
  spreadFilter: true,
  liquidityFilter: true,
  volatilityFilter: true,
  allowShort: true,
  // The spec's AI gate stays on by default: the "Ollama required" and "SPY + Ollama"
  // experiments rely on it. Ollama itself is only called when the CLI is given
  // `ollama`; otherwise entries use recorded assessments or fail closed.
  aiEnabled: true,
  aiConfidence: 75,
  aiTimeoutMs: 5_000,
  aiMaxAgeMs: 5_000,
  aiModel: "qwen2.5:7b",
};

export function continuationConfig(input: Partial<ContinuationConfig> = {}): ContinuationConfig {
  const config = { ...continuationDefaults, ...input };
  for (const [key, fallback] of Object.entries(continuationDefaults)) {
    const value = config[key as keyof ContinuationConfig];
    if (typeof value !== typeof fallback || (typeof value === "number" && (!Number.isFinite(value) || value < 0))) {
      throw new Error(`Invalid continuation setting ${key}`);
    }
  }
  if (!config.analysis || Array.isArray(config.analysis) || config.initialCapital <= 0 ||
      config.riskPerTrade <= 0 || config.targetProfit <= 0 || config.stopAtr <= 0 ||
      config.dailyLossLimit <= 0 || config.tickSize <= 0 || !config.aiModel.trim() ||
      !Number.isSafeInteger(config.dailyTradeLimit) || config.dailyTradeLimit < 1 ||
      !Number.isSafeInteger(config.firstWindowEndMinute) || !Number.isSafeInteger(config.closeMinute) ||
      config.firstWindowEndMinute <= (config.analysis.rangeEndMinute ?? 600) ||
      config.closeMinute <= config.firstWindowEndMinute || config.closeMinute > 960 ||
      config.maxMarketAgeMs <= 0 || config.maxStatusAgeMs <= 0 ||
      config.aiConfidence > 100 || config.aiTimeoutMs <= 0 || config.aiMaxAgeMs <= 0 ||
      config.slippageBps >= 10_000 || config.maxPositionUsd <= 0 || config.maxPositionUsd > config.initialCapital) throw new Error("Invalid continuation limits or trading hours");
  return config;
}
