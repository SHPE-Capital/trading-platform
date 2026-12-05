/**
 * hooks/useWsEvent.ts
 *
 * Reads live backend events from the tab's shared WebSocket
 * (context/WebSocketContext.tsx). The handler runs only for the listed event
 * types; anything else on the socket causes no update in the calling component.
 * The backend forwards only the types the UI reads (backend/src/app/websocket.ts
 * BROADCAST_EVENT_TYPES): add a type there when a component starts reading it.
 */

"use client";

import { useContext, useEffect, useRef } from "react";
import { WsReadyStateContext, WsSubscribeContext, type WsMessage, type WsReadyState } from "../context/WebSocketContext";

/**
 * Calls `handler` with each message whose type is in `types`.
 * @param types - Event types to receive, e.g. ["PORTFOLIO_UPDATED"]
 * @param handler - Called with the parsed message; may change between renders
 */
export function useWsEvent<T extends { type: string } = WsMessage>(
  types: readonly string[],
  handler: (message: T) => void,
): void {
  const { subscribe } = useContext(WsSubscribeContext);
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  const key = types.join(",");
  useEffect(() => {
    return subscribe(key.split(","), (message) => handlerRef.current(message as unknown as T));
  }, [subscribe, key]);
}

/** Whether the shared WebSocket is open (for polling fallbacks). */
export function useWsReadyState(): WsReadyState {
  return useContext(WsReadyStateContext);
}
