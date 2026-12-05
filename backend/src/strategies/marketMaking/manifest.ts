/**
 * strategies/marketMaking/manifest.ts
 *
 * How the app shows the Avellaneda-Stoikov market maker. Experimental: it quotes
 * through the orchestrator's maker-quote path (two resting limit orders per signal)
 * and backtests through the common engine on bars, where the configurable fill model
 * fills a leg only when the simulated price crosses it. Each refresh cancels the
 * run's previous resting quotes (cancelWorkingOrders) before placing the new pair;
 * queue position is not modeled (see docs/strategies/avellaneda-stoikov.md).
 *
 * ImbalanceForecastStrategy (type market_making_imbalance) is NOT catalogued: it
 * decides on quote sizes, and the historical engine is bar-driven.
 */

import { asProblem, type StrategyManifest } from "../../config/strategyManifest";
import { AvellanedaStoikovStrategy } from "./avellanedaStoikovStrategy";
import {
  DEFAULT_AVELLANEDA_STOIKOV_CONFIG,
  createAvellanedaStoikovConfig,
  type AvellanedaStoikovPreset,
} from "./avellanedaStoikovConfig";
import type { AvellanedaStoikovConfig } from "./avellanedaStoikovTypes";

const PRESETS: readonly AvellanedaStoikovPreset[] = ["conservative", "balanced", "aggressive"];
const ESTIMATORS = ["stddev_returns", "ewma_returns"];
const DEFAULT_SYMBOL = "SPY";

/**
 * Builds the full config a saved config describes: defaults, then the optional
 * `preset`, then the saved fields. The quoted symbol is `symbol`, else `symbols[0]`.
 * @throws Error when the config cannot be quoted
 */
function asConfigFrom(config: Record<string, unknown>): AvellanedaStoikovConfig {
  const { preset = "balanced", ...rest } = config;
  if (!PRESETS.includes(preset as AvellanedaStoikovPreset)) {
    throw new Error(`market_making: preset must be one of ${PRESETS.join(", ")} (got ${String(preset)})`);
  }
  // `symbols` (what the form edits and what market data is subscribed) decides the quoted symbol.
  const symbols = rest.symbols as unknown;
  if (symbols !== undefined && (!Array.isArray(symbols) || symbols.length !== 1)) {
    throw new Error(`market_making: quotes exactly one symbol (got symbols ${JSON.stringify(symbols)})`);
  }
  const symbol = (Array.isArray(symbols) ? symbols[0] : rest.symbol) ?? DEFAULT_SYMBOL;
  if (typeof symbol !== "string" || symbol.trim() === "") throw new Error("market_making: symbol must be a non-empty ticker");
  for (const key of Object.keys(DEFAULT_AVELLANEDA_STOIKOV_CONFIG) as (keyof typeof DEFAULT_AVELLANEDA_STOIKOV_CONFIG)[]) {
    const value = rest[key];
    if (typeof DEFAULT_AVELLANEDA_STOIKOV_CONFIG[key] === "number" && value !== undefined
      && !(typeof value === "number" && Number.isFinite(value))) {
      throw new Error(`market_making: ${key} must be a number (got ${JSON.stringify(value)})`);
    }
  }
  if (rest.volEstimator !== undefined && !ESTIMATORS.includes(rest.volEstimator as string)) {
    throw new Error(`market_making: volEstimator must be one of ${ESTIMATORS.join(", ")}`);
  }
  // createAvellanedaStoikovConfig layers defaults + preset + overrides and validates the model parameters.
  return createAvellanedaStoikovConfig(symbol, preset as AvellanedaStoikovPreset, {
    ...(rest as Partial<AvellanedaStoikovConfig>),
    symbol,
    symbols: [symbol],
  });
}

export const avellanedaStoikovManifest: StrategyManifest = {
  type: "market_making",
  status: "experimental",
  label: "Avellaneda-Stoikov Market Making",
  description:
    "Inventory-aware market making on one symbol: quotes a bid and an ask around a reservation price skewed " +
    "against inventory, with a volatility-scaled spread and inventory/volatility kill switches.",
  version: AvellanedaStoikovStrategy.VERSION,
  defaultConfig: {
    ...DEFAULT_AVELLANEDA_STOIKOV_CONFIG,
    symbol: DEFAULT_SYMBOL,
    symbols: [DEFAULT_SYMBOL],
    name: `Avellaneda-Stoikov: ${DEFAULT_SYMBOL}`,
  },
  create: (config) => new AvellanedaStoikovStrategy(asConfigFrom(config)),
  validate: (config) => asProblem(() => asConfigFrom(config)),
  params: [
    { key: "symbols", label: "Symbol (exactly one)", kind: "symbols", hint: "The single ticker to quote, e.g. SPY" },
    { key: "gamma", label: "Risk aversion (gamma)", kind: "number", min: 0.01, step: 0.01 },
    { key: "kappa", label: "Order arrival intensity (kappa)", kind: "number", min: 0.01, step: 0.1 },
    { key: "baseOrderQty", label: "Size: shares per quote", kind: "number", min: 1, step: 1 },
    { key: "maxQuoteQty", label: "Size: max shares per quote", kind: "number", min: 1, step: 1 },
    { key: "inventoryLimit", label: "Inventory cap (shares)", kind: "number", min: 0, step: 10 },
    { key: "minHalfSpread", label: "Min half-spread ($)", kind: "number", min: 0, step: 0.01 },
    { key: "maxHalfSpread", label: "Max half-spread ($)", kind: "number", min: 0.01, step: 0.01 },
    { key: "quoteRefreshMs", label: "Min ms between quotes", kind: "number", min: 0, step: 100 },
    { key: "killSwitchSigma", label: "Kill switch: per-bar volatility", kind: "number", min: 0, step: 0.01 },
    { key: "maxPositionSizeUsd", label: "Cap: $ per symbol", kind: "number", min: 1, step: 1000 },
  ],
};
