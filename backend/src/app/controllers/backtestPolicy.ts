/**
 * app/controllers/backtestPolicy.ts
 *
 * What this server lets a backtest request do, from the environment:
 *   BACKTESTS_ENABLED=false   lean deploys run no backtest worker; new backtests
 *                             are refused (members run them locally and save
 *                             them to the club database)
 *   BACKTEST_MAX_DAYS         longest date range (0 = no limit)
 *   BACKTEST_ALLOW_QUOTE_FILLS quote-fill backtests allowed here
 * Shared by every route that queues a backtest (run, save, run comparison).
 */

import { env } from "../../config/env";
import type { BacktestConfig } from "../../types/backtest";

export interface BacktestRefusal {
  status: 400 | 503;
  body: { error: string; detail: string };
}

/** Lean mode: no worker runs here, so nothing new may be queued or saved. */
export function backtestsDisabledRefusal(): BacktestRefusal | null {
  if (env.backtestsEnabled !== false) return null;
  return {
    status: 503,
    body: {
      error: "Backtests are disabled on this server",
      detail: "Run the backtest locally against the club database and save it there; approvals accept it.",
    },
  };
}

export function rangeRefusal(startMs: number, endMs: number): BacktestRefusal | null {
  if (!(env.backtestMaxDays > 0) || endMs - startMs <= env.backtestMaxDays * 86_400_000) return null;
  return {
    status: 400,
    body: {
      error: `Backtests on this server can cover at most ${env.backtestMaxDays} days`,
      detail: "Shorten the date range, or run the longer backtest locally.",
    },
  };
}

export function quoteFillRefusal(execution: BacktestConfig["execution"]): BacktestRefusal | null {
  if (execution?.model !== "quote" || env.backtestAllowQuoteFills) return null;
  return {
    status: 400,
    body: {
      error: "Quote-fill backtests are disabled on this server",
      detail: "Use bar fills here, or run quote-fill backtests locally.",
    },
  };
}

/** Every rule at once, for routes that build the whole config themselves. */
export function backtestPolicyRefusal(request: {
  startMs: number;
  endMs: number;
  execution: BacktestConfig["execution"];
}): BacktestRefusal | null {
  return backtestsDisabledRefusal()
    ?? rangeRefusal(request.startMs, request.endMs)
    ?? quoteFillRefusal(request.execution);
}
