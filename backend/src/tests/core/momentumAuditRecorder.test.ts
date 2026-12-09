jest.mock("../../utils/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() } }));

import { EventBus } from "../../core/engine/eventBus";
import {
  MomentumAuditRecorder,
  type AuditBarRow,
  type AuditEventRow,
  type BarCorrectionRow,
  orderChains,
} from "../../core/live/momentumAuditRecorder";
import type { TradingEvent } from "../../types/events";

const T0 = Date.UTC(2026, 10, 13, 15, 0, 0);

function bar(close: number, ts = T0) {
  return { symbol: "AAA", open: 1, high: 2, low: 0.5, close, volume: 100, vwap: 1.1, tradeCount: 7, ts, isoTs: "", timeframe: "1m" };
}

function setup(opts: { failEvents?: boolean; maxBuffered?: number } = {}) {
  const bars: AuditBarRow[] = [];
  const events: AuditEventRow[] = [];
  const corrections: BarCorrectionRow[] = [];
  let fail = opts.failEvents ?? false;
  const recorder = new MomentumAuditRecorder(
    {
      runId: "run-1",
      insertBars: async (r) => { bars.push(...r); },
      insertEvents: async (r) => { if (fail) throw new Error("db down"); events.push(...r); },
      insertCorrections: async (r) => { corrections.push(...r); },
    },
    { flushMs: 1000, maxBuffered: opts.maxBuffered ?? 100, maxTracked: 100 },
  );
  const bus = new EventBus();
  recorder.attach(bus);
  const pub = (e: Record<string, unknown>) => bus.publish({ id: "e", mode: "paper", ts: T0 + 1000, ...e } as unknown as TradingEvent);
  return { recorder, pub, bars, events, corrections, setFail: (v: boolean) => { fail = v; } };
}

describe("MomentumAuditRecorder", () => {
  it("links bar, signal, intent, order, fill and account state in one chain", async () => {
    const { recorder, pub, events, bars } = setup();
    pub({ type: "BAR_RECEIVED", payload: bar(1.5) });
    pub({ type: "STRATEGY_SIGNAL_CREATED", strategyId: "s", signalId: "sig-1", ts: T0 + 1100,
      payload: { id: "sig-1", symbol: "AAA", qty: 10, strategyId: "s" } });
    pub({ type: "ORDER_INTENT_CREATED", ts: T0 + 1200, strategyId: "s",
      payload: { id: "int-1", signalId: "sig-1", symbol: "AAA", qty: 10, limitPrice: 1.6 } });
    pub({ type: "ORDER_SUBMITTED", ts: T0 + 1300,
      payload: { id: "ord-1", intentId: "int-1", signalId: "sig-1", symbol: "AAA", qty: 10, limitPrice: 1.6, brokerOrderId: "b-1" } });
    pub({ type: "ORDER_ACKNOWLEDGED", ts: T0 + 1400, orderId: "ord-1", brokerOrderId: "b-1" });
    pub({ type: "ORDER_FILLED", ts: T0 + 1500, orderId: "ord-1", fill: { symbol: "AAA", qty: 10, price: 1.55 } });
    pub({ type: "PORTFOLIO_UPDATED", ts: T0 + 1600, payload: { equity: 99, cash: 80, positionsValue: 19, totalRealizedPnl: 0, totalUnrealizedPnl: -1, positions: [] } });
    await recorder.flush();

    expect(bars).toHaveLength(1);
    expect(events.map((e) => e.stage)).toEqual(["signal", "order_request", "submitted", "ack", "fill", "account_state"]);
    for (const e of events) {
      expect(e.bar_ts).toBe(new Date(T0).toISOString());
      expect(e.bar_first_seen_at).toBe(new Date(T0 + 1000).toISOString());
      expect(e.signal_id).toBe("sig-1");
    }
    expect(events[5]).toMatchObject({ order_id: "ord-1", broker_order_id: "b-1", intent_id: "int-1" });
    expect(events[5].detail).toMatchObject({ equity: 99 });
  });

  it("records a risk rejection and a partial fill then cancel", async () => {
    const { recorder, pub, events } = setup();
    pub({ type: "RISK_REJECTED", strategyId: "s", reason: "too big", failedCheck: "STRATEGY_BUDGET",
      rejectedIntent: { id: "int-9", symbol: "AAA", qty: 5 } });
    pub({ type: "ORDER_SUBMITTED", payload: { id: "ord-2", intentId: "int-2", symbol: "AAA", qty: 10 } });
    pub({ type: "ORDER_PARTIAL_FILL", orderId: "ord-2", remainingQty: 6, fill: { symbol: "AAA", qty: 4, price: 2 } });
    pub({ type: "ORDER_CANCELED", orderId: "ord-2", reason: "timeout" });
    await recorder.flush();
    expect(events.map((e) => e.stage)).toEqual(["risk_rejected", "submitted", "partial_fill", "cancel"]);
    expect(events[0].detail).toMatchObject({ failedCheck: "STRATEGY_BUDGET" });
    expect(events[2]).toMatchObject({ qty: 4, price: 2, intent_id: "int-2" });
  });

  it("keeps first-seen bars and puts corrections in a separate table", async () => {
    const { recorder, pub, bars, corrections } = setup();
    pub({ type: "BAR_RECEIVED", payload: bar(1.5) });
    pub({ type: "BAR_RECEIVED", payload: bar(9.9) }); // repeat of the same bar: first sighting stands
    pub({ type: "BAR_REVISED", ts: T0 + 90_000, payload: bar(1.7) });
    await recorder.flush();
    expect(bars).toHaveLength(1);
    expect(bars[0].close).toBe(1.5);
    expect(corrections).toHaveLength(1);
    expect(corrections[0]).toMatchObject({ close: 1.7, received_at: new Date(T0 + 90_000).toISOString() });
  });

  it("retries a failed write and drops the oldest rows past the cap", async () => {
    const { recorder, pub, events, setFail } = setup({ failEvents: true, maxBuffered: 2 });
    for (const id of ["a", "b", "c"]) pub({ type: "ORDER_REJECTED", orderId: id, reason: "x" });
    await recorder.flush();
    expect(events).toHaveLength(0);
    setFail(false);
    await recorder.flush();
    expect(events.map((e) => e.order_id)).toEqual(["b", "c"]);
  });

  it("after repeated batch failures writes row by row and drops only the rows the database rejects", async () => {
    const events: AuditEventRow[] = [];
    const insertEvents = jest.fn(async (rows: AuditEventRow[]) => {
      if (rows.some((r) => r.order_id === "bad")) throw new Error("violates check constraint");
      events.push(...rows);
    });
    const recorder = new MomentumAuditRecorder(
      { runId: "run-1", insertBars: async () => {}, insertEvents, insertCorrections: async () => {} },
      { flushMs: 1000, maxBuffered: 100, maxTracked: 100 },
    );
    const bus = new EventBus();
    recorder.attach(bus);
    for (const id of ["a", "bad", "c"]) bus.publish({ id: "e", mode: "paper", ts: T0, type: "ORDER_REJECTED", orderId: id, reason: "x" } as unknown as TradingEvent);
    for (let i = 0; i < 3; i++) await recorder.flush(); // three whole-batch attempts
    expect(events).toHaveLength(0);
    await recorder.flush(); // row by row
    expect(events.map((e) => e.order_id)).toEqual(["a", "c"]);
    insertEvents.mockClear();
    await recorder.flush();
    expect(insertEvents).not.toHaveBeenCalled(); // the bad row is gone, not retried forever
  });

  it("keeps every row when the row-by-row pass fails entirely (database down)", async () => {
    const { recorder, pub, events, setFail } = setup({ failEvents: true });
    for (const id of ["a", "b"]) pub({ type: "ORDER_REJECTED", orderId: id, reason: "x" });
    for (let i = 0; i < 5; i++) await recorder.flush();
    setFail(false);
    await recorder.flush();
    expect(events.map((e) => e.order_id)).toEqual(["a", "b"]);
  });

  it("does not let one handler failure reach the bus caller", async () => {
    const { recorder, pub } = setup();
    expect(() => pub({ type: "BAR_RECEIVED", payload: undefined })).not.toThrow();
    await recorder.flush();
  });
});

describe("MomentumAuditRecorder in a shared runtime (track filter) and the dashboard chains", () => {
  function tracked() {
    const bars: AuditBarRow[] = [];
    const events: AuditEventRow[] = [];
    const recorder = new MomentumAuditRecorder(
      {
        runId: () => "run-m",
        insertBars: async (r) => { bars.push(...r); },
        insertEvents: async (r) => { events.push(...r); },
        insertCorrections: async () => {},
        track: { run: (id) => id === "run-m", symbol: (s) => s === "AAA" },
      },
      { flushMs: 1000, maxBuffered: 100, maxTracked: 100, recentLimit: 3 },
    );
    const bus = new EventBus();
    recorder.attach(bus);
    const pub = (e: Record<string, unknown>) => bus.publish({ id: "e", mode: "paper", ts: T0 + 1000, ...e } as unknown as TradingEvent);
    return { recorder, pub, bars, events };
  }

  it("records only the momentum run's chain and streamed symbols", async () => {
    const { recorder, pub, bars, events } = tracked();
    pub({ type: "BAR_RECEIVED", payload: bar(1.5) });
    pub({ type: "BAR_RECEIVED", payload: { ...bar(3), symbol: "XOM" } });
    // Another strategy's chain on the same bus.
    pub({ type: "STRATEGY_SIGNAL_CREATED", runKey: "run-p", signalId: "sig-p", payload: { id: "sig-p", symbol: "XOM", qty: 1 } });
    pub({ type: "ORDER_INTENT_CREATED", payload: { id: "int-p", signalId: "sig-p", runId: "run-p", symbol: "XOM", qty: 1 } });
    pub({ type: "ORDER_SUBMITTED", payload: { id: "ord-p", intentId: "int-p", runId: "run-p", symbol: "XOM", qty: 1 } });
    pub({ type: "ORDER_FILLED", orderId: "ord-p", fill: { symbol: "XOM", qty: 1, price: 3 } });
    // The momentum chain.
    pub({ type: "STRATEGY_SIGNAL_CREATED", runKey: "run-m", signalId: "sig-m", payload: { id: "sig-m", symbol: "AAA", qty: 10 } });
    pub({ type: "ORDER_INTENT_CREATED", payload: { id: "int-m", signalId: "sig-m", runId: "run-m", symbol: "AAA", qty: 10, side: "buy", orderType: "limit" } });
    pub({ type: "ORDER_SUBMITTED", payload: { id: "ord-m", intentId: "int-m", signalId: "sig-m", runId: "run-m", symbol: "AAA", qty: 10 } });
    pub({ type: "ORDER_FILLED", orderId: "ord-m", fill: { symbol: "AAA", qty: 10, price: 1.55 } });
    await recorder.flush();
    expect(bars.map((b) => b.symbol)).toEqual(["AAA"]);
    expect(bars[0].run_id).toBe("run-m");
    expect(events.map((e) => e.stage)).toEqual(["signal", "order_request", "submitted", "fill"]);
    expect(events.every((e) => e.run_id === "run-m")).toBe(true);
    expect(recorder.recentEvents().map((e) => e.stage)).toEqual(["order_request", "submitted", "fill"]); // recentLimit 3
  });

  it("orderChains groups rows per intent, newest first, with status", async () => {
    const { pub, recorder } = tracked();
    pub({ type: "STRATEGY_SIGNAL_CREATED", runKey: "run-m", signalId: "s1", payload: { id: "s1", symbol: "AAA", qty: 10, direction: "long", triggerLabel: "breakout_momentum_entry" } });
    pub({ type: "ORDER_INTENT_CREATED", payload: { id: "i1", signalId: "s1", runId: "run-m", symbol: "AAA", qty: 10, side: "buy", orderType: "limit", limitPrice: 11.02 } });
    pub({ type: "ORDER_SUBMITTED", payload: { id: "o1", intentId: "i1", signalId: "s1", runId: "run-m", symbol: "AAA", qty: 10 } });
    pub({ type: "ORDER_FILLED", orderId: "o1", fill: { symbol: "AAA", qty: 10, price: 11 } });
    pub({ type: "RISK_REJECTED", reason: "stale", failedCheck: "STALE_QUOTE", rejectedIntent: { id: "i2", runId: "run-m", symbol: "AAA", qty: 5, side: "sell" } });
    const rows = (recorder as unknown as { events: { rows: AuditEventRow[] } }).events.rows;
    const chains = orderChains(rows, "run-m", 10);
    expect(chains.map((c) => [c.id, c.status, c.side])).toEqual([["i2", "rejected", "sell"], ["i1", "filled", "buy"]]);
    expect(chains[1].audit.map((s) => s.stage)).toEqual(["signal", "order_request", "submitted", "fill"]);
    expect(chains[1].audit[3].detail).toBe("10 @ 11");
    expect(chains[0].audit[0].detail).toMatch(/STALE_QUOTE/);
    expect(orderChains(rows, "other", 10)).toEqual([]);
  });
});
