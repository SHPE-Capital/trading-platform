/**
 * context/WebSocketContext.tsx
 *
 * One WebSocket to the backend's /ws/events per browser tab, shared by every
 * component through useWsEvent (hooks/useWsEvent.ts). Each subscriber names the
 * event types it reads and is called only for those, so a message no one
 * reads causes no React update. Reconnects with backoff after a drop.
 *
 * Inputs:  config.enableWebSocket and config.wsBaseUrl.
 * Outputs: WebSocketProvider, the subscription context, and the connection state.
 */

"use client";

import { createContext, useEffect, useMemo, useRef, useState } from "react";
import { config } from "../config";

export type WsReadyState = "connecting" | "open" | "closed" | "error";

/** A message from /ws/events: a backend TradingEvent, or { type: "CONNECTED" }. */
export interface WsMessage {
  type: string;
  [key: string]: unknown;
}

export type WsListener = (message: WsMessage) => void;

export interface WsSubscribe {
  /** Calls `listener` for messages whose type is in `types`; returns the unsubscribe. */
  subscribe(types: readonly string[], listener: WsListener): () => void;
}

const noopSubscribe: WsSubscribe = { subscribe: () => () => {} };

/** Stable for the provider's lifetime, so subscribers never re-render because of it. */
export const WsSubscribeContext = createContext<WsSubscribe>(noopSubscribe);
/** Changes only when the connection opens, drops or fails. */
export const WsReadyStateContext = createContext<WsReadyState>("closed");

export const WS_PATH = "/ws/events";
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** Delay before reconnect attempt `attempt` (0-based): 1 s doubling to 30 s. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** attempt);
}

export function WebSocketProvider({
  children,
  enabled = config.enableWebSocket,
}: {
  readonly children: React.ReactNode;
  readonly enabled?: boolean;
}) {
  const listeners = useRef(new Map<string, Set<WsListener>>());
  const [readyState, setReadyState] = useState<WsReadyState>("closed");

  const subscribe = useMemo<WsSubscribe>(() => ({
    subscribe(types, listener) {
      for (const type of types) {
        const set = listeners.current.get(type) ?? new Set<WsListener>();
        set.add(listener);
        listeners.current.set(type, set);
      }
      return () => {
        for (const type of types) listeners.current.get(type)?.delete(listener);
      };
    },
  }), []);

  useEffect(() => {
    if (!enabled) return;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let attempt = 0;
    let disposed = false;

    const connect = () => {
      setReadyState("connecting");
      const socket = new WebSocket(`${config.wsBaseUrl}${WS_PATH}`);
      ws = socket;
      socket.onopen = () => {
        attempt = 0;
        setReadyState("open");
      };
      socket.onerror = () => setReadyState("error");
      socket.onclose = () => {
        if (disposed) return;
        setReadyState("closed");
        retry = setTimeout(connect, reconnectDelayMs(attempt++));
      };
      socket.onmessage = (event: MessageEvent) => {
        let message: WsMessage;
        try {
          message = JSON.parse(String(event.data)) as WsMessage;
        } catch {
          return; // not JSON
        }
        const set = listeners.current.get(message?.type);
        if (!set) return;
        for (const listener of [...set]) listener(message);
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      ws?.close();
      setReadyState("closed");
    };
  }, [enabled]);

  return (
    <WsSubscribeContext.Provider value={subscribe}>
      <WsReadyStateContext.Provider value={enabled ? readyState : "closed"}>
        {children}
      </WsReadyStateContext.Provider>
    </WsSubscribeContext.Provider>
  );
}
