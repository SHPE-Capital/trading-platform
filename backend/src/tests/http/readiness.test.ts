import request from "supertest";
import { createApp } from "../../app/index";
import { readiness } from "../../app/controllers/readinessController";
import { alwaysOpen, type MarketHours } from "../../core/market/marketHours";
import type { AppContext } from "../../app/context";

const closed: MarketHours = { isOpen: () => false };
const MIN = 60_000;
const NOW = 10_000_000;

/** A trading-runtime context whose stream went down at `since` (null = connected). */
function tradingCtx(since: number | null): AppContext {
  return {
    marketData: {} as never,
    marketDataAdapter: { subscribe: () => {}, disconnectedSince: since } as never,
  };
}

describe("readiness()", () => {
  it("is ready where no engine runs (API-only process)", () => {
    expect(readiness({}, NOW, 5 * MIN, alwaysOpen).ready).toBe(true);
  });

  it("is ready when the runtime has no stream (stub adapter, no data keys)", () => {
    const ctx: AppContext = { marketData: {} as never, marketDataAdapter: { subscribe: () => {} } };
    expect(readiness(ctx, NOW, 5 * MIN, alwaysOpen).ready).toBe(true);
  });

  it("is ready while connected and during a short reconnect", () => {
    expect(readiness(tradingCtx(null), NOW, 5 * MIN, alwaysOpen).ready).toBe(true);
    expect(readiness(tradingCtx(NOW - 5 * MIN), NOW, 5 * MIN, alwaysOpen)).toMatchObject({
      ready: true, marketDataDisconnectedSince: NOW - 5 * MIN,
    });
  });

  it("is not ready once the stream has been down too long in market hours", () => {
    expect(readiness(tradingCtx(NOW - 5 * MIN - 1), NOW, 5 * MIN, alwaysOpen)).toMatchObject({
      ready: false, marketDataDisconnectedSince: NOW - 5 * MIN - 1,
    });
  });

  it("does not fail outside market hours", () => {
    expect(readiness(tradingCtx(NOW - 60 * MIN), NOW, 5 * MIN, closed).ready).toBe(true);
  });
});

describe("GET /ready", () => {
  it("answers 200 on the API-only process", async () => {
    const res = await request(createApp()).get("/ready");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ready", ready: true });
  });

  it("answers 200 while market data is connected", async () => {
    const res = await request(createApp(tradingCtx(null))).get("/ready");
    expect(res.status).toBe(200);
  });

  it("answers 503 after a long outage when the market is open", async () => {
    // A weekday at 11:00 New York time.
    jest.useFakeTimers({ now: new Date("2026-12-07T16:00:00Z"), doNotFake: ["nextTick", "setImmediate"] });
    try {
      const res = await request(createApp(tradingCtx(Date.now() - 30 * MIN))).get("/ready");
      expect(res.status).toBe(503);
      expect(res.body).toMatchObject({ status: "not_ready", ready: false });
    } finally {
      jest.useRealTimers();
    }
  });
});
