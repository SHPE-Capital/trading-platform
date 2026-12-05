/**
 * config/strategyCatalog.ts
 *
 * Every strategy the platform knows about. To add one: write its folder under
 * strategies/, export a StrategyManifest from it, and add that manifest below.
 * Its `status` then decides whether it can be launched (see strategyManifest.ts).
 *
 * Pairs trading and minute reversal are declared inline: their folders are
 * covered by the strategy-version CI check, so a manifest file inside them
 * would force a VERSION bump for no behaviour change.
 */

import { mcarrascoReversalManifest } from "../strategies/mcarrasco_reversal/manifest";
import { DEFAULT_PAIRS_CONFIG, createPairsConfig, validatePairsConfig } from "../strategies/pairs/pairsConfig";
import { PairsStrategy } from "../strategies/pairs/pairsStrategy";
import type { PairsStrategyConfig } from "../strategies/pairs/pairsTypes";
import { MinuteReversalStrategy } from "../strategies/minuteReversal/minuteReversalStrategy";
import {
  createMinuteReversalConfig,
  validateMinuteReversalConfig,
  DEFAULT_MINUTE_REVERSAL_CONFIG,
  DEFAULT_MINUTE_REVERSAL_SYMBOLS,
} from "../strategies/minuteReversal/minuteReversalConfig";
import type { MinuteReversalConfig } from "../strategies/minuteReversal/minuteReversalTypes";
import { beginnerReversalManifest } from "../strategies/beginnerReversal/manifest";
import { breakoutMomentumManifest } from "../strategies/momentum/manifest";
import { team3ReversalManifest } from "../strategies/team3Reversal/manifest";
import { tutorialManifest } from "../strategies/jcavallin_tutorial/manifest";
import { avellanedaStoikovManifest } from "../strategies/marketMaking/manifest";
import { correlationContinuationManifest } from "../strategies/correlationContinuation/manifest";
import { asProblem, type StrategyManifest } from "./strategyManifest";


/**
 * Builds the pairs config a saved config describes. The legs decide what is
 * traded and `symbols` decides what market data is subscribed, so a saved
 * `symbols` that is not exactly [leg1Symbol, leg2Symbol] is rejected instead of
 * silently subscribing to the wrong instruments.
 * @throws Error when `symbols` disagrees with the legs
 */
function pairsConfigFrom(config: Record<string, unknown>): PairsStrategyConfig {
  const symbols = config.symbols as unknown[] | undefined;
  const leg1 = (config.leg1Symbol as string) ?? (symbols?.[0] as string) ?? "SPY";
  const leg2 = (config.leg2Symbol as string) ?? (symbols?.[1] as string) ?? "QQQ";
  if (symbols !== undefined && (!Array.isArray(symbols) || symbols.length !== 2 || symbols[0] !== leg1 || symbols[1] !== leg2)) {
    throw new Error(
      `pairs_trading: symbols must be [leg1Symbol, leg2Symbol] = [${leg1}, ${leg2}] (got ${JSON.stringify(symbols)})`,
    );
  }
  return createPairsConfig(leg1, leg2, config as Partial<PairsStrategyConfig>);
}

const pairsManifest: StrategyManifest = {
  type: "pairs_trading",
  status: "ready",
  label: "Pairs Trading",
  description:
    "Statistical arbitrage between two correlated instruments using z-score mean reversion.",
  version: PairsStrategy.VERSION,
  defaultConfig: {
    ...DEFAULT_PAIRS_CONFIG,
    leg1Symbol: "SPY",
    leg2Symbol: "QQQ",
    symbols: ["SPY", "QQQ"],
    name: "Pairs: SPY/QQQ",
  },
  create: (config) => new PairsStrategy(pairsConfigFrom(config)),
  // The max-hold limit is enforced by the strategy, so a value that would disable it is
  // reported at save time instead of only when the run starts.
  validate: (config) => asProblem(() => validatePairsConfig(pairsConfigFrom(config))),
  // No `params`: pairs trading has its own form in the frontend.
};

const minuteReversalManifest: StrategyManifest = {
  type: "minute_reversal",
  status: "ready",
  label: "Minute Reversal (test)",
  description:
    "Order-path test: sells a symbol after its 1-minute bar closes up and buys after it closes down, " +
    "one fixed share size per bar with a per-symbol position cap.",
  version: MinuteReversalStrategy.VERSION,
  defaultConfig: {
    ...DEFAULT_MINUTE_REVERSAL_CONFIG,
    symbols: [...DEFAULT_MINUTE_REVERSAL_SYMBOLS],
    name: "Minute Reversal: large caps",
  },
  // Saved configs may omit tuning fields; fill them from the defaults.
  create: (config) =>
    new MinuteReversalStrategy(createMinuteReversalConfig(config as Partial<MinuteReversalConfig>)),
  // The strategy's own check, run at save time instead of only at start.
  validate: (config) =>
    asProblem(() => validateMinuteReversalConfig(createMinuteReversalConfig(config as Partial<MinuteReversalConfig>))),
  // No `params`: it is not offered in the frontend picker.
};

export const STRATEGY_CATALOG: readonly StrategyManifest[] = [
  pairsManifest,
  minuteReversalManifest,
  beginnerReversalManifest,
  mcarrascoReversalManifest,
  breakoutMomentumManifest,
  team3ReversalManifest,
  tutorialManifest,
  avellanedaStoikovManifest,
  correlationContinuationManifest,
];

const seen = new Set<string>();
for (const manifest of STRATEGY_CATALOG) {
  if (seen.has(manifest.type)) throw new Error(`strategyCatalog: duplicate strategy type "${manifest.type}"`);
  seen.add(manifest.type);
}
