/**
 * CorrelationContinuationStrategy on the platform path: evaluate() fed from
 * symbol state, fills read from order state, status and session close from the
 * market context. The CLI-harness behaviour is pinned by the parity test.
 */
import { setMarketContext } from "../../core/market/marketContext";
import { OrderStateManager } from "../../core/state/orderState";
import { PortfolioStateManager } from "../../core/state/portfolioState";
import { SymbolStateManager } from "../../core/state/symbolState";
import { correlationContinuationManifest } from "../../strategies/correlationContinuation/manifest";
import {
  CorrelationContinuationStrategy, createCorrelationContinuationConfig, type ContinuationInputs, type CorrelationContinuationConfig,
} from "../../strategies/correlationContinuation/correlationContinuationStrategy";
import type { TapeRecord } from "../../strategies/correlationContinuation/types";
import type { Fill, Order } from "../../types/orders";
import type { StrategySignal } from "../../types/strategy";
import { at, quote, setupTape, smallAnalysis, trade } from "./correlationContinuationParityRuns";

const base: Partial<CorrelationContinuationConfig> = {
  // The platform defaults add 1-minute trend bars and 15-minute windows; this tape uses the small spec-style setup.
  id: "cc-1", name: "cc", symbols: ["QQQ", "SPY"], analysis: { ...smallAnalysis, trendBarMs: 0, touchWindowMs: 300_000, confirmationWindowMs: 300_000 },
  volatilityFilter: false, maxMarketAgeMs: 60_000, newsFilter: false, maxPositionUsd: 60_000,
};

function harness(overrides: Partial<CorrelationContinuationConfig> = {}, inputs: ContinuationInputs = {}) {
  const strategy = new CorrelationContinuationStrategy(createCorrelationContinuationConfig({ ...base, ...overrides }), inputs);
  strategy.start();
  const symbolState = new SymbolStateManager();
  const portfolioState = new PortfolioStateManager(100_000);
  const orderState = new OrderStateManager();
  const signals: StrategySignal[] = [];
  const feed = (records: TapeRecord[]) => {
    for (const record of records) {
      if (record.kind === "trade") symbolState.onTrade(record.data);
      else if (record.kind === "quote") symbolState.onQuote(record.data);
      else continue;
      const signal = strategy.evaluate({ symbol: record.data.symbol, symbolState, portfolioState, orderState });
      if (signal) signals.push(signal);
    }
  };
  let orders = 0;
  /** Books an order for the strategy (working, no fills yet). */
  const book = (signal: StrategySignal, ts: number): Order => {
    const side = signal.direction === "long" || signal.direction === "close_short" ? "buy" : "sell";
    const order = {
      id: `o${++orders}`, intentId: `i${orders}`, strategyId: strategy.id, symbol: signal.symbol, side, qty: signal.qty,
      filledQty: 0, orderType: "market", timeInForce: "ioc", status: "submitted", submittedAt: ts, updatedAt: ts, fills: [],
    } as unknown as Order;
    orderState.addOrder(order);
    return order;
  };
  const applyFills = (order: Order, sizes: number[], price: number, ts: number) => {
    for (const [index, qty] of sizes.entries()) {
      const f: Fill = { id: `${order.id}-f${index}`, orderId: order.id, symbol: order.symbol, side: order.side, qty, price, notional: qty * price, commission: qty * 0.005, ts, isoTs: "" };
      orderState.applyFill(order.id, f);
      portfolioState.applyFill(f);
    }
  };
  /** Books an order and fills it; an IOC that did not fill completely is canceled. */
  const fill = (signal: StrategySignal, sizes: number[], price: number, ts: number) => {
    const order = book(signal, ts);
    applyFills(order, sizes, price, ts);
    if (order.status !== "filled") orderState.markCanceled(order.id);
  };
  return { strategy, feed, signals, fill, book, applyFills, symbolState, portfolioState, orderState };
}

afterEach(() => {
  setMarketContext(null);
  jest.restoreAllMocks();
});

describe("CorrelationContinuationStrategy (platform path)", () => {
  it("decides on trades and quotes of both symbols and enters with a market IOC sized to the risk budget", () => {
    const { strategy, feed, signals } = harness();
    expect(strategy.triggers).toEqual(["trade", "quote"]);
    expect(strategy.config.symbols).toEqual(["QQQ", "SPY"]);
    feed(setupTape());
    expect(signals).toHaveLength(1);
    const [entry] = signals;
    expect(entry).toMatchObject({ symbol: "QQQ", direction: "long", strategyType: "correlation_continuation", order: { type: "market", timeInForce: "ioc" } });
    expect(entry.meta).toMatchObject({ entry: true });
    // $25 at the stop, costs included, and inside the $60k cap.
    expect(entry.qty * (entry.meta!.distance as number)).toBeLessThanOrEqual(25);
    expect(entry.qty * 100.01).toBeLessThanOrEqual(60_000);
    expect(strategy.gates).toMatchObject({ submitted: 1 });
  });

  it("blocks entries when the economic calendar does not cover the day", () => {
    const { strategy, feed, signals } = harness({ newsFilter: true });
    feed(setupTape());
    expect(signals).toHaveLength(0);
    expect(strategy.gates).toMatchObject({ news_calendar_missing: 1 });
  });

  it("fails closed in live without broker status, and honours halted / not-shortable status", () => {
    let now = 0;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    const tape = setupTape();
    const live = (status: Parameters<typeof setMarketContext>[0], short = false) => {
      setMarketContext(status);
      const h = harness({}, { liveTape: true });
      for (const record of short ? setupTape({ short: true }) : tape) { now = record.ts; h.feed([record]); }
      return h;
    };
    expect(live(null).strategy.gates).toMatchObject({ market_status_missing: 1 });
    const status = (patch: object) => ({ tradingStatus: () => ({ ts: now, halted: false, shortable: true, shortRestricted: false, buyingPower: 100_000, ...patch }) });
    expect(live(status({ halted: true })).strategy.gates).toMatchObject({ halted: 1 });
    expect(live(status({ shortable: false }), true).strategy.gates).toMatchObject({ short_unavailable: 1 });
    const ok = live(status({}));
    expect(ok.signals).toHaveLength(1);
  });

  it("rejects a lagging live tape", () => {
    jest.spyOn(Date, "now").mockImplementation(() => at("10:00:40") + 120_000);
    setMarketContext({ tradingStatus: () => ({ ts: at("10:00:40"), halted: false, shortable: true, shortRestricted: false, buyingPower: 1e5 }) });
    const { strategy, feed, signals } = harness({}, { liveTape: true });
    feed(setupTape());
    expect(signals).toHaveLength(0);
    expect(strategy.gates).toMatchObject({ stale_live_tape: 1 });
  });

  it("aggregates partial entry fills and exits the whole position at the target", () => {
    // Live: a working exit order blocks another (simulated orders exist synchronously).
    jest.spyOn(Date, "now").mockImplementation(() => at("10:01:30"));
    setMarketContext({ tradingStatus: () => ({ ts: at("10:00:40"), halted: false, shortable: true, shortRestricted: false, buyingPower: 1e5 }) });
    const { strategy, feed, signals, fill, book, applyFills } = harness({}, { liveTape: true });
    feed(setupTape());
    const [entry] = signals;
    fill(entry, [10, 15], 100.015, at("10:00:40")); // IOC partially filled in two pieces, rest canceled
    feed([quote("QQQ", "10:00:50", 100.05)]);
    expect(strategy.openQuantity).toBe(25);
    expect(signals).toHaveLength(1); // inside the band
    feed([quote("QQQ", "10:01:00", 100.6), trade("QQQ", "10:01:00", 100.6)]);
    expect(signals).toHaveLength(2);
    expect(signals[1]).toMatchObject({ direction: "close_long", qty: 25, triggerLabel: "target" });
    // No second exit while the first is working.
    const exit = book(signals[1], at("10:01:00"));
    feed([quote("QQQ", "10:01:01", 100.61)]);
    expect(signals).toHaveLength(2);
    applyFills(exit, [25], 100.595, at("10:01:01"));
    feed([quote("QQQ", "10:01:02", 100.6)]);
    expect(strategy.hasPosition).toBe(false);
    expect(strategy.roundTrips).toHaveLength(1);
    expect(strategy.roundTrips[0]).toMatchObject({ qty: 25, reason: "target", direction: "long" });
    expect(strategy.roundTrips[0].pnl).toBeCloseTo(25 * (100.595 - 100.015) - 50 * 0.005, 6);
  });

  it("manages an entry the broker acknowledged after the ack timeout and flattens it at the close", () => {
    jest.spyOn(Date, "now").mockImplementation(() => at("10:01:30"));
    setMarketContext({
      sessionCloseAt: () => at("10:02:00"),
      tradingStatus: () => ({ ts: at("10:00:40"), halted: false, shortable: true, shortRestricted: false, buyingPower: 1e5 }),
    });
    const { strategy, feed, signals, book, applyFills } = harness({}, { liveTape: true });
    feed(setupTape());
    const [entry] = signals;
    // The submit is slow: no order exists for over 10 s, so the signal times out.
    feed([quote("QQQ", "10:00:52", 100.02)]);
    expect(strategy.hasPosition).toBe(false);
    // The order then shows up and fills.
    const order = book(entry, at("10:00:53"));
    applyFills(order, [entry.qty], 100.015, at("10:00:53"));
    feed([quote("QQQ", "10:00:54", 100.03)]);
    expect(strategy.hasPosition).toBe(true);
    expect(strategy.openQuantity).toBe(entry.qty);
    // Its exits run: flat at the (early) session close.
    feed([quote("QQQ", "10:01:00", 100.03)]);
    expect(signals).toHaveLength(2);
    expect(signals[1]).toMatchObject({ direction: "close_long", qty: entry.qty, triggerLabel: "session_close" });
  });

  it("blocks a second entry while a timed-out entry is still unacknowledged, until its order settles", () => {
    jest.spyOn(Date, "now").mockImplementation(() => at("10:01:30"));
    setMarketContext({ tradingStatus: () => ({ ts: at("10:00:40"), halted: false, shortable: true, shortRestricted: false, buyingPower: 1e5 }) });
    const { strategy, feed, signals, book, orderState } = harness({}, { liveTape: true });
    feed(setupTape());
    const [entry] = signals;
    feed([quote("QQQ", "10:00:52", 100.005)]); // ack timeout passes with no order
    // A second setup shows up (fresh candidate key) while the first order may still reach the broker.
    (strategy as unknown as { evaluations: Map<string, Set<string>> }).evaluations.clear();
    feed([trade("SPY", "10:00:53", 100.35), trade("QQQ", "10:00:53", 100.005)]);
    expect(signals).toHaveLength(1);
    expect(strategy.gates).toMatchObject({ unacknowledged_order: 1 });
    const blocked = () => (strategy as unknown as { unacked: unknown }).unacked !== null;
    expect(blocked()).toBe(true);
    // Exits are not held back meanwhile, and the block lifts once the order settles (here: appears, canceled unfilled).
    const order = book(entry, at("10:00:55"));
    feed([quote("QQQ", "10:00:55", 100.005)]);
    expect(blocked()).toBe(true); // working: it is the outstanding order now
    orderState.markCanceled(order.id);
    feed([quote("QQQ", "10:00:56", 100.005)]);
    expect(blocked()).toBe(false);
  });

  it("unblocks entries with a warning when no order ever appears within the grace period", () => {
    jest.spyOn(Date, "now").mockImplementation(() => at("10:01:30"));
    setMarketContext({ tradingStatus: () => ({ ts: at("10:00:40"), halted: false, shortable: true, shortRestricted: false, buyingPower: 1e5 }) });
    const { strategy, feed } = harness({}, { liveTape: true });
    const blocked = () => (strategy as unknown as { unacked: unknown }).unacked !== null;
    feed(setupTape());
    feed([quote("QQQ", "10:00:52", 100.005)]);
    expect(blocked()).toBe(true);
    feed([quote("QQQ", "10:02:30", 100.005)]);
    expect(blocked()).toBe(true);
    feed([quote("QQQ", "10:02:41", 100.005)]);
    expect(blocked()).toBe(false);
  });

  it("flattens at an early close the platform clock reports", () => {
    // Alpaca's clock says today's session closes at 10:02 ET.
    setMarketContext({ sessionCloseAt: () => at("10:02:00") });
    const { strategy, feed, signals, fill } = harness();
    feed(setupTape());
    fill(signals[0], [signals[0].qty], 100.015, at("10:00:40"));
    feed([quote("QQQ", "10:00:50", 100.05)]);
    expect(signals).toHaveLength(1);
    feed([quote("QQQ", "10:01:00", 100.05)]);
    expect(signals).toHaveLength(2);
    expect(signals[1]).toMatchObject({ direction: "close_long", triggerLabel: "session_close" });
    expect(strategy.hasPosition).toBe(true);
  });

  it("drops a position the book no longer holds (live kill-switch liquidation)", () => {
    jest.spyOn(Date, "now").mockImplementation(() => at("10:01:30"));
    setMarketContext({ tradingStatus: () => ({ ts: at("10:00:40"), halted: false, shortable: true, shortRestricted: false, buyingPower: 1e5 }) });
    const h = harness({}, { liveTape: true });
    jest.spyOn(Date, "now").mockImplementation(() => at("10:00:40"));
    h.feed(setupTape());
    h.fill(h.signals[0], [h.signals[0].qty], 100.015, at("10:00:40"));
    h.feed([quote("QQQ", "10:00:50", 100.05)]);
    expect(h.strategy.hasPosition).toBe(true);
    // Something else sold the position.
    h.portfolioState.applyFill({ id: "x", orderId: "kill", symbol: "QQQ", side: "sell", qty: h.signals[0].qty, price: 100, notional: 100 * h.signals[0].qty, commission: 0, ts: at("10:00:55"), isoTs: "" });
    h.feed([quote("QQQ", "10:00:56", 100.05)]);
    expect(h.strategy.hasPosition).toBe(false);
    expect(h.strategy.gates).toMatchObject({ external_close: 1 });
  });

  it("keeps odd lots and special-condition prints out of the analysis", () => {
    const { strategy, feed } = harness();
    feed(setupTape().slice(0, 10));
    const before = strategy.snapshot().markets.QQQ;
    const odd = trade("QQQ", "09:50:30", 140);
    (odd as Extract<TapeRecord, { kind: "trade" }>).data.conditions = ["@", "I"];
    feed([odd]);
    expect(strategy.snapshot().markets.QQQ.price).toBe(before.price);
  });
});

describe("correlation_continuation manifest", () => {
  it("is released with a generic form and a fully populated default config", () => {
    expect(correlationContinuationManifest).toMatchObject({ type: "correlation_continuation", status: "ready", version: CorrelationContinuationStrategy.VERSION });
    expect(correlationContinuationManifest.backtestable).not.toBe(false);
    for (const spec of correlationContinuationManifest.params ?? []) expect(correlationContinuationManifest.defaultConfig).toHaveProperty(spec.key);
    expect(correlationContinuationManifest.defaultConfig).toMatchObject({ symbols: ["QQQ", "SPY"], aiEnabled: false });
    const strategy = correlationContinuationManifest.create({ id: "x", type: "correlation_continuation", symbols: ["XLK", "QQQ"] });
    expect(strategy.config.symbols).toEqual(["XLK", "QQQ"]);
    expect((strategy as CorrelationContinuationStrategy).analysisConfig).toMatchObject({ pair: { trade: "XLK", confirm: "QQQ" }, rangeStartMinute: 570 });
  });

  it("validates saved configs: two distinct symbols, sane limits, no AI gate on the platform", () => {
    const validate = correlationContinuationManifest.validate!;
    expect(validate({})).toBeNull();
    expect(validate({ symbols: ["QQQ"] })).toMatch(/symbols/);
    expect(validate({ symbols: ["QQQ", "QQQ"] })).toMatch(/symbols/);
    expect(validate({ riskPerTrade: -1 })).toMatch(/riskPerTrade|Invalid/);
    expect(validate({ closeMinute: 1000 })).toMatch(/Invalid/);
    expect(validate({ aiEnabled: true })).toMatch(/aiEnabled is CLI-only/);
  });
});
