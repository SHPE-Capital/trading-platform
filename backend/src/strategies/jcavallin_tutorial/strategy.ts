/**
 * strategies/jcavallin_tutorial/strategy.ts
 *
 * Tutorial strategy: fade the move INSIDE each 1-minute bar.
 *   - The bar closed above its open (price went up during the minute): sell one share.
 *   - The bar closed below its open (price went down): buy one share.
 *   - Closed where it opened: do nothing.
 * "Price" here is the bar's own open and close, so the very first bar can already trade
 * (unlike beginner_reversal, which compares a close to the previous bar's close).
 * A position cap stops a streak of up (or down) bars from piling up shares.
 *
 * Inputs:  EvaluationContext (latest bar per symbol, current position).
 * Outputs: StrategySignal for one share, or null.
 */

import { BaseStrategy } from "../base/strategy";
import { logger } from "../../utils/logger";
import type { EvaluationContext } from "../base/strategy";
import type { BaseStrategyConfig, SignalDirection, StrategySignal, StrategyType } from "../../types/strategy";
import type { MarketEventKind } from "../../types/market";

export interface TutorialConfig extends BaseStrategyConfig {
  type: "tutorial";
  /** Largest absolute share position per symbol; an order past it is skipped. */
  maxPositionQty: number;
}

/** Throws on a config the strategy cannot trade, so a bad one is reported when saved. */
export function validateTutorialConfig(config: TutorialConfig): void {
  if (!Array.isArray(config.symbols) || config.symbols.length === 0) {
    throw new Error("tutorial: symbols must be a non-empty list");
  }
  if (config.symbols.some((s) => typeof s !== "string" || s.trim() === "")) {
    throw new Error("tutorial: every symbol must be a non-empty ticker");
  }
  if (!Number.isInteger(config.maxPositionQty) || config.maxPositionQty < 1) {
    throw new Error(`tutorial: maxPositionQty must be a whole number >= 1 (got ${String(config.maxPositionQty)})`);
  }
}

// The engine creates one object per saved config, so several copies can run side by side.
export class TutorialStrategy extends BaseStrategy {
  readonly type: StrategyType = "tutorial";
  /** Bump when the signal logic changes (CI enforces it). */
  static readonly VERSION = 2;
  readonly version = TutorialStrategy.VERSION;
  // The market events that wake the strategy up. Could also include "quote" and "trade".
  readonly triggers: readonly MarketEventKind[] = ["bar"];

  /** Start time of the last bar decided on, per symbol: each bar is decided once. */
  private readonly lastBarTs = new Map<string, number>();

  constructor(readonly myConfig: TutorialConfig) {
    super(myConfig);
    validateTutorialConfig(myConfig);
  }

  evaluate(context: EvaluationContext): StrategySignal | null {
    if (!this.isActive || !this.myConfig.enabled) return null;
    const { symbol } = context;
    if (!this.myConfig.symbols.includes(symbol)) return null;

    const bar = context.symbolState.get(symbol)?.latestBar;
    if (!bar) return null;
    if (bar.ts <= (this.lastBarTs.get(symbol) ?? -Infinity)) return null;
    this.lastBarTs.set(symbol, bar.ts);

    if (bar.close === bar.open) return null;
    const side = bar.close > bar.open ? "sell" : "buy";

    const position = context.portfolioState.getPosition(symbol)?.qty ?? 0;
    const after = position + (side === "buy" ? 1 : -1);
    if (Math.abs(after) > this.myConfig.maxPositionQty) {
      logger.info(`tutorial: ${symbol} wanted to ${side} 1 share but position ${position} is at the cap of ${this.myConfig.maxPositionQty}. Skipped.`);
      return null;
    }

    logger.info(`tutorial: ${symbol} bar ${bar.open} -> ${bar.close}, so ${side} 1 share`);
    return this.buildSignal({
      symbol,
      direction: directionFor(side, position),
      qty: 1,
      triggerValue: bar.close - bar.open,
      triggerLabel: side === "sell" ? "bar_up_sell" : "bar_down_buy",
    });
  }
}

/** A buy closes a short first; a sell closes a long first. */
function directionFor(side: "buy" | "sell", position: number): SignalDirection {
  if (side === "buy") return position < 0 ? "close_short" : "long";
  return position > 0 ? "close_long" : "short";
}
