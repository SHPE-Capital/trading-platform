/**
 * Live path: a launched correlation_continuation run subscribes both symbols,
 * receives the feed's trades and quotes through the orchestrator under the
 * live clock lock, sends market IOC orders to the broker sink, and reads its
 * fills back from order state. Status comes from the broker-fed market context.
 */
import { DEFAULT_RISK_CONFIG } from "../../config/defaults";
import { STRATEGY_FACTORY } from "../../config/strategyDefaults";
import { EventBus } from "../../core/engine/eventBus";
import { Orchestrator } from "../../core/engine/orchestrator";
import { ExecutionEngine } from "../../core/execution/executionEngine";
import type { IExecutionSink } from "../../core/execution/IExecutionSink";
import { LiveRunCoordinator, type LiveRunCoordinatorDeps } from "../../core/live/liveRunCoordinator";
import { setMarketContext } from "../../core/market/marketContext";
import { regularSessionHours } from "../../core/market/marketHours";
import { RiskEngine } from "../../core/risk/riskEngine";
import { OrderStateManager } from "../../core/state/orderState";
import { PortfolioStateManager } from "../../core/state/portfolioState";
import { SymbolStateManager } from "../../core/state/symbolState";
import type { TapeRecord } from "../../strategies/correlationContinuation/types";
import type { Order, OrderIntent } from "../../types/orders";
import { newEventId, newId } from "../../utils/ids";
import { lockClockForLive, unlockClockForLive } from "../../utils/time";
import { at, quote, setupTape, smallAnalysis, trade } from "../strategy/correlationContinuationParityRuns";

afterEach(() => {
  unlockClockForLive();
  setMarketContext(null);
  jest.restoreAllMocks();
});

function liveRuntime() {
  const eventBus = new EventBus();
  const symbolState = new SymbolStateManager();
  const portfolioState = new PortfolioStateManager(100_000);
  const orderState = new OrderStateManager();
  const risk = new RiskEngine({ ...DEFAULT_RISK_CONFIG, maxPositionSizeUsd: 60_000, maxNotionalExposureUsd: 60_000, maxConcentrationPct: 0.6, orderCooldownMs: 0 });
  risk.setMarketHours(regularSessionHours);
  const sent: Order[] = [];
  /** Stands in for the broker adapter: acknowledges, fills come back as events. */
  const broker: IExecutionSink = {
    async submitOrder(intent: OrderIntent): Promise<Order> {
      const order = {
        id: intent.id, brokerOrderId: `brk_${intent.id}`, intentId: intent.id, strategyId: intent.strategyId, symbol: intent.symbol,
        side: intent.side, qty: intent.qty, filledQty: 0, orderType: intent.orderType, timeInForce: intent.timeInForce,
        status: "submitted", submittedAt: intent.ts, updatedAt: intent.ts, fills: [], runId: intent.runId,
      } as Order;
      sent.push(order);
      eventBus.publish({ id: newEventId(), type: "ORDER_SUBMITTED", ts: intent.ts, mode: "paper", payload: order });
      return order;
    },
    async cancelOrder(): Promise<void> {},
  };
  const orchestrator = new Orchestrator(eventBus, symbolState, portfolioState, orderState, risk, new ExecutionEngine(broker), "paper");
  orchestrator.start();
  const fill = (order: Order, qty: number, price: number, ts: number) => eventBus.publish({
    id: newEventId(), type: "ORDER_FILLED", ts, mode: "paper", orderId: order.id,
    fill: { id: newId(), orderId: order.id, symbol: order.symbol, side: order.side, qty, price, notional: qty * price, commission: 0, ts, isoTs: "" },
  });
  return { eventBus, orchestrator, sent, fill, orderState };
}

describe("correlation_continuation live path (fake feed)", () => {
  it("subscribes both symbols, trades the confirmed setup and exits at the target", async () => {
    lockClockForLive("paper");
    let now = 0;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    setMarketContext({ tradingStatus: () => ({ ts: now, halted: false, shortable: true, shortRestricted: false, buyingPower: 100_000 }) });
    const rt = liveRuntime();

    const strategy = STRATEGY_FACTORY.correlation_continuation({
      name: "live cc", symbols: ["QQQ", "SPY"], newsFilter: false, volatilityFilter: false, maxMarketAgeMs: 60_000, maxPositionUsd: 60_000,
      analysis: { ...smallAnalysis, trendBarMs: 0, touchWindowMs: 300_000, confirmationWindowMs: 300_000 },
    });
    const subscribe = jest.fn();
    const coordinator = new LiveRunCoordinator("owner", 30, {
      registry: rt.orchestrator, subscribe, unsubscribe: jest.fn(),
    } as unknown as LiveRunCoordinatorDeps);
    coordinator.activate("run-1", strategy);
    expect(subscribe).toHaveBeenCalledWith(["QQQ", "SPY"]);

    /** The market-data adapter's events, delivered as they happen. */
    const play = (records: TapeRecord[]) => {
      for (const record of records) {
        now = record.ts;
        if (record.kind === "trade") rt.eventBus.publish({ id: newEventId(), type: "TRADE_RECEIVED", ts: now, mode: "paper", payload: record.data });
        if (record.kind === "quote") rt.eventBus.publish({ id: newEventId(), type: "QUOTE_RECEIVED", ts: now, mode: "paper", payload: record.data });
      }
    };
    play(setupTape());
    await Promise.resolve();
    expect(rt.sent).toHaveLength(1);
    const [entry] = rt.sent;
    expect(entry).toMatchObject({ symbol: "QQQ", side: "buy", orderType: "market", timeInForce: "ioc", runId: "run-1" });
    expect(entry.qty).toBeGreaterThan(0);

    // Broker fills arrive later; nothing else is sent meanwhile.
    play([quote("QQQ", "10:00:45", 100.02)]);
    expect(rt.sent).toHaveLength(1);
    rt.fill(entry, entry.qty, 100.015, at("10:00:46"));
    play([quote("QQQ", "10:00:50", 100.05), quote("QQQ", "10:01:00", 100.6), trade("QQQ", "10:01:00", 100.6)]);
    await Promise.resolve();
    expect(rt.sent).toHaveLength(2);
    expect(rt.sent[1]).toMatchObject({ side: "sell", qty: entry.qty, orderType: "market", timeInForce: "ioc" });
  });

  it("opens nothing until the broker status feed has reported", async () => {
    lockClockForLive("paper");
    let now = 0;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    const rt = liveRuntime();
    const strategy = STRATEGY_FACTORY.correlation_continuation({
      name: "live cc", symbols: ["QQQ", "SPY"], newsFilter: false, volatilityFilter: false, maxMarketAgeMs: 60_000,
      analysis: { ...smallAnalysis, trendBarMs: 0, touchWindowMs: 300_000, confirmationWindowMs: 300_000 },
    });
    rt.orchestrator.registerStrategy(strategy, "run-2");
    for (const record of setupTape()) {
      now = record.ts;
      if (record.kind === "trade") rt.eventBus.publish({ id: newEventId(), type: "TRADE_RECEIVED", ts: now, mode: "paper", payload: record.data });
      if (record.kind === "quote") rt.eventBus.publish({ id: newEventId(), type: "QUOTE_RECEIVED", ts: now, mode: "paper", payload: record.data });
    }
    await Promise.resolve();
    expect(rt.sent).toHaveLength(0);
    expect((strategy as unknown as { gates: Record<string, number> }).gates).toMatchObject({ market_status_missing: 1 });
  });
});
