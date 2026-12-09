import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { WebSocketProvider, reconnectDelayMs } from "../../context/WebSocketContext";
import { useWsEvent, useWsReadyState } from "../../hooks/useWsEvent";

/** Records every socket the provider opens and lets a test drive it. */
class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  drop() {
    this.onclose?.();
  }
  emit(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <WebSocketProvider enabled>{children}</WebSocketProvider>
);

beforeEach(() => {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("WebSocketProvider", () => {
  it("opens one socket for every subscriber and routes each message only to its types", () => {
    const portfolio = vi.fn();
    const drift = vi.fn();
    renderHook(() => {
      useWsEvent(["PORTFOLIO_UPDATED"], portfolio);
      useWsEvent(["BROKER_DRIFT"], drift);
    }, { wrapper });

    expect(FakeSocket.instances).toHaveLength(1);
    expect(FakeSocket.instances[0].url).toMatch(/\/ws\/events$/);

    const socket = FakeSocket.instances[0];
    act(() => {
      socket.emit({ type: "PORTFOLIO_UPDATED", payload: { equity: 1 } });
      socket.emit({ type: "ORDER_FILLED" });
      socket.emit({ type: "CONNECTED" });
    });
    expect(portfolio).toHaveBeenCalledWith({ type: "PORTFOLIO_UPDATED", payload: { equity: 1 } });
    expect(drift).not.toHaveBeenCalled();
  });

  it("ignores messages that are not JSON", () => {
    const handler = vi.fn();
    renderHook(() => useWsEvent(["PORTFOLIO_UPDATED"], handler), { wrapper });
    act(() => FakeSocket.instances[0].onmessage?.({ data: "not json" }));
    expect(handler).not.toHaveBeenCalled();
  });

  it("reports the connection state and reconnects with backoff after a drop", async () => {
    const { result } = renderHook(() => useWsReadyState(), { wrapper });
    expect(result.current).toBe("connecting");

    act(() => FakeSocket.instances[0].open());
    expect(result.current).toBe("open");

    act(() => FakeSocket.instances[0].drop());
    expect(result.current).toBe("closed");
    await act(() => vi.advanceTimersByTimeAsync(reconnectDelayMs(0) - 1));
    expect(FakeSocket.instances).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(FakeSocket.instances).toHaveLength(2);

    act(() => FakeSocket.instances[1].drop());
    await act(() => vi.advanceTimersByTimeAsync(reconnectDelayMs(1)));
    expect(FakeSocket.instances).toHaveLength(3);
  });

  it("stops receiving after unmount and closes the socket without reconnecting", async () => {
    const handler = vi.fn();
    const { unmount } = renderHook(() => useWsEvent(["STRATEGY_ERROR"], handler), { wrapper });
    const socket = FakeSocket.instances[0];
    unmount();
    expect(socket.closed).toBe(true);
    socket.drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it("opens nothing when the websocket is disabled", () => {
    const disabled = ({ children }: { children: ReactNode }) => (
      <WebSocketProvider enabled={false}>{children}</WebSocketProvider>
    );
    const { result } = renderHook(() => useWsReadyState(), { wrapper: disabled });
    expect(FakeSocket.instances).toHaveLength(0);
    expect(result.current).toBe("closed");
  });

  it("caps the backoff at 30 s", () => {
    expect([0, 1, 2, 5, 10].map(reconnectDelayMs)).toEqual([1_000, 2_000, 4_000, 30_000, 30_000]);
  });
});
