import { asProblem, type StrategyManifest } from "../../config/strategyManifest";
import { McarrascoReversalStrategy, type ReversalConfig } from "./strategy";

const DEFAULTS = {
  name: "Mcarrasco Reversal",
  type: "mcarrasco_reversal",
  symbols: ["SPY"],
  rollingWindowMs: 60_000,
  maxPositionSizeUsd: 10_000,
  cooldownMs: 0,
  enabled: true,
  maxPositionQty: 1,
};

/**
 * Rejects a saved config the strategy cannot trade: the position cap must be a
 * whole number of shares (at least 1) and the symbols a non-empty, unique list.
 * @throws Error naming the problem
 */
export function validateMcarrascoReversalConfig(config: Record<string, unknown>): void {
  const { symbols, maxPositionQty } = { ...DEFAULTS, ...config } as { symbols: unknown; maxPositionQty: unknown };
  if (!Array.isArray(symbols) || symbols.length === 0) {
    throw new Error("mcarrasco_reversal: symbols must be a non-empty list");
  }
  if (symbols.some((s) => typeof s !== "string" || s.trim() === "")) {
    throw new Error("mcarrasco_reversal: every symbol must be a non-empty ticker");
  }
  if (new Set(symbols).size !== symbols.length) throw new Error("mcarrasco_reversal: symbols must be unique");
  if (typeof maxPositionQty !== "number" || !Number.isInteger(maxPositionQty) || maxPositionQty < 1) {
    throw new Error(`mcarrasco_reversal: maxPositionQty must be a whole number >= 1 (got ${String(maxPositionQty)})`);
  }
}

function createStrategy(config: Record<string, unknown>): McarrascoReversalStrategy {
  const mergedConfig = {
    ...DEFAULTS,
    ...config,
  };
  const strategyConfig = mergedConfig as ReversalConfig;
  const strategy = new McarrascoReversalStrategy(strategyConfig);
  return strategy;
}

export const mcarrascoReversalManifest: StrategyManifest = {
  type: "mcarrasco_reversal",
  status: "experimental",
  label: "Mcarrasco Reversal",
  description: "Sell after an up bar, buy after a down bar.",
  version: McarrascoReversalStrategy.VERSION,
  defaultConfig: DEFAULTS,
  create: createStrategy,
  validate: (config) => asProblem(() => validateMcarrascoReversalConfig(config)),
  params: [
    {
      key: "symbols",
      label: "Symbols",
      kind: "symbols",
    },
    {
      key: "maxPositionQty",
      label: "Max position (shares)",
      kind: "number",
      min: 1,
      step: 1,
      hint: "Largest absolute share position per symbol",
    },
  ],
};