jest.mock("../../utils/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import http from "http";
import type { AddressInfo } from "net";
import WebSocket, { type WebSocketServer } from "ws";
import { attachWebSocketServer, BROADCAST_EVENT_TYPES } from "../../app/websocket";
import { EventBus } from "../../core/engine/eventBus";
import type { TradingEvent } from "../../types/events";

const event = (type: string): TradingEvent => ({ id: "e1", type, ts: 1, mode: "paper" }) as unknown as TradingEvent;

describe("attachWebSocketServer", () => {
  let server: http.Server;
  let wss: WebSocketServer;
  let bus: EventBus;
  let url: string;

  beforeEach(async () => {
    bus = new EventBus();
    server = http.createServer();
    wss = attachWebSocketServer(server, bus);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws/events`;
  });

  afterEach(async () => {
    for (const c of wss.clients) c.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** Opens a client and collects every message after CONNECTED. */
  async function connect(): Promise<{ ws: WebSocket; messages: { type: string }[] }> {
    const ws = new WebSocket(url);
    const messages: { type: string }[] = [];
    await new Promise<void>((resolve, reject) => {
      ws.on("message", (raw) => {
        const msg = JSON.parse(String(raw)) as { type: string };
        if (msg.type === "CONNECTED") resolve();
        else messages.push(msg);
      });
      ws.on("error", reject);
    });
    return { ws, messages };
  }

  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("subscribes to the bus only while a client is connected", async () => {
    expect(bus.hasSubscribers("PORTFOLIO_UPDATED")).toBe(false);

    const a = await connect();
    const b = await connect();
    expect(bus.hasSubscribers("PORTFOLIO_UPDATED")).toBe(true);

    a.ws.close();
    await settle();
    expect(bus.hasSubscribers("PORTFOLIO_UPDATED")).toBe(true); // b is still open

    b.ws.close();
    await settle();
    expect(bus.hasSubscribers("PORTFOLIO_UPDATED")).toBe(false);
  });

  it("forwards only the types the frontend reads", async () => {
    const { messages } = await connect();
    for (const type of ["ORDER_FILLED", "QUOTE_RECEIVED", "STRATEGY_SIGNAL_CREATED", ...BROADCAST_EVENT_TYPES]) {
      bus.publish(event(type));
    }
    await settle();
    expect(messages.map((m) => m.type)).toEqual([...BROADCAST_EVENT_TYPES]);
  });

  it("never subscribes to market data or order events", () => {
    expect(BROADCAST_EVENT_TYPES).not.toContain("QUOTE_RECEIVED");
    expect(BROADCAST_EVENT_TYPES).not.toContain("ORDER_FILLED");
  });
});
