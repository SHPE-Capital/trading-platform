/**
 * strategies/jcavallin_tutorial/manifest.ts
 *
 * How the app shows the tutorial strategy. Experimental and hidden: it is a
 * worked example of the four strategy edits, not something to trade.
 */

import { asProblem, type StrategyManifest } from "../../config/strategyManifest";
import { TutorialStrategy, validateTutorialConfig, type TutorialConfig } from "./strategy";

// The default configuration: pre-fills a new saved config, and fills fields a saved config omits.
const DEFAULTS = {
  name: "Tutorial",
  type: "tutorial",
  symbols: ["SPY"],
  rollingWindowMs: 60_000,
  maxPositionSizeUsd: 10_000,
  cooldownMs: 0,
  enabled: true,
  maxPositionQty: 1,
};

const build = (config: Record<string, unknown>) => ({ ...DEFAULTS, ...config }) as TutorialConfig;

export const tutorialManifest: StrategyManifest = {
  type: "tutorial",
  status: "experimental",
  hidden: true,
  label: "Tutorial Strategy",
  description: "Sell one share after a 1-minute bar closes above its open, buy one after it closes below its open.",
  version: TutorialStrategy.VERSION,
  defaultConfig: DEFAULTS,
  create: (config) => new TutorialStrategy(build(config)),
  validate: (config) => asProblem(() => validateTutorialConfig(build(config))),
  // The form fields, in the backend and drawn by the UI.
  params: [
    { key: "symbols", label: "Symbols", kind: "symbols" },
    { key: "maxPositionQty", label: "Max position (shares)", kind: "number", min: 1, step: 1, hint: "Largest absolute share position per symbol" },
  ],
};
