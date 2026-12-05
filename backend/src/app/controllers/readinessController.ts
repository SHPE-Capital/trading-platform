/**
 * app/controllers/readinessController.ts
 *
 * GET /ready — readiness, as opposed to /health's liveness. /health answers
 * 200 whenever the process serves HTTP; /ready answers 503 when a trading
 * runtime's market-data stream has been down for longer than
 * READY_MAX_DISCONNECT_MINUTES during the regular session, i.e. when its
 * strategies are running blind.
 *
 * Meant for an external uptime check, not the container healthcheck: a
 * restart does not fix an Alpaca outage, and it would drop the run leases.
 * No network calls — it reads in-process state only, so it is cheap to poll.
 */

import type { Request, Response } from "express";
import { env } from "../../config/env";
import { regularSessionHours, type MarketHours } from "../../core/market/marketHours";
import type { AppContext } from "../context";

export interface Readiness {
  ready: boolean;
  /** Why not ready, or what was checked. */
  reason: string;
  /** Epoch ms the market-data stream went down, when it is down. */
  marketDataDisconnectedSince: number | null;
}

/** The market-data adapter's outage clock; absent on stub adapters (no data keys, API-only). */
function disconnectedSince(ctx: AppContext): number | null | undefined {
  const adapter = ctx.marketDataAdapter as { disconnectedSince?: unknown } | undefined;
  const value = adapter?.disconnectedSince;
  return typeof value === "number" || value === null ? value : undefined;
}

export function readiness(
  ctx: AppContext,
  now: number,
  maxDisconnectMs: number = env.readyMaxDisconnectMinutes * 60_000,
  hours: MarketHours = regularSessionHours,
): Readiness {
  if (!ctx.marketData) return { ready: true, reason: "no trading engine in this process", marketDataDisconnectedSince: null };
  const since = disconnectedSince(ctx);
  if (since === undefined) return { ready: true, reason: "no market-data stream configured", marketDataDisconnectedSince: null };
  if (since === null) return { ready: true, reason: "market data connected", marketDataDisconnectedSince: null };
  if (now - since <= maxDisconnectMs) {
    return { ready: true, reason: "market data reconnecting", marketDataDisconnectedSince: since };
  }
  if (!hours.isOpen(now)) {
    return { ready: true, reason: "market data disconnected; market closed", marketDataDisconnectedSince: since };
  }
  return {
    ready: false,
    reason: `market data disconnected for more than ${Math.round(maxDisconnectMs / 60_000)} min during market hours`,
    marketDataDisconnectedSince: since,
  };
}

export function readyCheck(req: Request, res: Response): void {
  const result = readiness(req.app.locals.ctx as AppContext, Date.now());
  res.status(result.ready ? 200 : 503).json({ status: result.ready ? "ready" : "not_ready", ...result });
}
