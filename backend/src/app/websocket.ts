/**
 * app/websocket.ts
 *
 * Attaches a WebSocketServer to the HTTP server and subscribes to the
 * EventBus to forward selected trading events to connected browser clients.
 *
 * Only the event types the frontend reads (BROADCAST_EVENT_TYPES) are
 * forwarded. The bus subscriptions exist only while a client is connected, so
 * with no dashboard open EventBus.hasSubscribers is false and publishers skip
 * building those payloads (the orchestrator's post-fill portfolio snapshot).
 *
 * Inputs:  HTTP server instance, EventBus instance.
 * Outputs: Live event stream pushed to all connected WebSocket clients.
 */

import { WebSocketServer, WebSocket } from "ws";
import type { Server } from "http";
import type { EventBus } from "../core/engine/eventBus";
import type { EventType, TradingEvent } from "../types/events";
import { logger } from "../utils/logger";

/**
 * What the frontend consumes (frontend/hooks/useWsEvent.ts callers): the
 * dashboard and portfolio views, broker drift, engine status, and replay
 * progress. Add a type here when a page starts reading it.
 */
export const BROADCAST_EVENT_TYPES: readonly EventType[] = [
  "PORTFOLIO_UPDATED",
  "STRATEGY_ERROR",
  "BROKER_DRIFT",
  "ENGINE_STARTED",
  "ENGINE_STOPPED",
  "REPLAY_TICK",
];

const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Attaches a WebSocketServer to the running HTTP server on the /ws/events
 * path and subscribes to the EventBus to broadcast selected events to
 * all connected clients.
 *
 * @param server  - The http.Server instance (shared with Express)
 * @param eventBus - The application EventBus singleton
 * @returns The WebSocketServer instance for graceful shutdown
 */
export function attachWebSocketServer(
  server: Server,
  eventBus: EventBus,
): WebSocketServer {
  const wss = new WebSocketServer({ server, path: "/ws/events" });

  // Track liveness per client without mutating the WebSocket object
  const aliveMap = new Map<WebSocket, boolean>();

  // ---- EventBus → WebSocket bridge ----

  const broadcastHandler = (event: TradingEvent): void => {
    let payload: string | null = null;
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      payload ??= JSON.stringify(event);
      client.send(payload);
    }
  };

  // Subscribed while at least one client is connected (tracked in aliveMap).
  let subscribed = false;
  const subscribe = (): void => {
    if (subscribed) return;
    for (const type of BROADCAST_EVENT_TYPES) eventBus.on(type, broadcastHandler);
    subscribed = true;
  };
  const unsubscribe = (): void => {
    if (!subscribed) return;
    for (const type of BROADCAST_EVENT_TYPES) eventBus.off(type, broadcastHandler);
    subscribed = false;
  };
  const forget = (ws: WebSocket): void => {
    aliveMap.delete(ws);
    if (aliveMap.size === 0) unsubscribe();
  };

  // ---- Connection handling ----

  wss.on("connection", (ws: WebSocket) => {
    aliveMap.set(ws, true);
    subscribe();

    ws.send(JSON.stringify({ type: "CONNECTED" }));

    ws.on("pong", () => aliveMap.set(ws, true));

    ws.on("close", () => forget(ws));

    ws.on("error", (err) => {
      logger.error("WebSocket client error", { err: String(err) });
    });
  });

  // ---- Ping/pong heartbeat ----
  // Clients that miss two consecutive pings (60 s) are terminated.

  const heartbeatInterval = setInterval(() => {
    for (const [ws, alive] of aliveMap) {
      if (!alive) {
        ws.terminate();
        forget(ws);
        continue;
      }
      aliveMap.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);

  // ---- Cleanup on server close ----

  wss.on("close", () => {
    clearInterval(heartbeatInterval);
    unsubscribe();
    logger.info("WebSocket server closed");
  });

  logger.info("WebSocket server attached at /ws/events");
  return wss;
}
