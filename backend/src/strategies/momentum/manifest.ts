/**
 * strategies/momentum/manifest.ts
 *
 * Catalog entry for the breakout momentum strategy. Every signal parameter comes
 * from the weekly artifact the live runtime loads (runtime/momentum/
 * momentumLiveRuntime.ts), so the form only offers the run-level choices: which
 * policy's artifact to trade and how many universe symbols to stream. Without a
 * valid, current artifact the strategy opens no entries.
 */

import type { StrategyManifest } from "../../config/strategyManifest";
import { asProblem } from "../../config/strategyManifest";
import { BreakoutMomentumStrategy } from "./breakoutMomentumStrategy";
import {
  DEFAULT_BREAKOUT_MOMENTUM_CONFIG,
  createBreakoutMomentumConfig,
  validateBreakoutMomentumConfig,
} from "./breakoutMomentumConfig";
import type { BreakoutMomentumConfig } from "./breakoutMomentumTypes";

const build = (config: Record<string, unknown>) =>
  createBreakoutMomentumConfig(config as Partial<BreakoutMomentumConfig>);

export const breakoutMomentumManifest: StrategyManifest = {
  type: "momentum",
  status: "ready",
  label: "Breakout Momentum",
  description:
    "Minute-bar breakout with ADX, EMA trend, relative volume and VWAP confirmations; every parameter " +
    "comes from the weekly configuration artifact, and no artifact means no new entries.",
  version: BreakoutMomentumStrategy.VERSION,
  // Research sizes against a dedicated account; a sandbox's budget caps the share it sizes against.
  defaultConfig: { ...DEFAULT_BREAKOUT_MOMENTUM_CONFIG, symbols: [], name: "Breakout Momentum", riskBudget: { maxCapitalPct: 1 } },
  create: (config) => new BreakoutMomentumStrategy(build(config)),
  params: [
    {
      key: "policy",
      label: "Weekly policy",
      kind: "text",
      hint: "uniform, recency or similarity; empty trades the newest artifact of any policy (no shadows)",
    },
    {
      key: "maxSymbols",
      label: "Max streamed symbols",
      kind: "number",
      min: 1,
      max: 1000,
      step: 1,
      hint: "The most liquid universe names are streamed; the free IEX feed allows about 30",
    },
  ],
  validate: (config) => asProblem(() => validateBreakoutMomentumConfig(build(config))),
};
