jest.mock('../../config/env', () => ({ env: { logLevel: 'error', nodeEnv: 'test' } }));

import { EventBus } from '../../core/engine/eventBus';
import { SymbolStateManager } from '../../core/state/symbolState';
import { SimulatedExecutionSink } from '../../core/execution/simulatedExecution';
import type { OrderIntent } from '../../types/orders';
import type { Quote } from '../../types/market';
import type { TradingEvent, OrderExpiredEvent, OrderFilledEvent, OrderPartialFillEvent } from '../../types/events';

const SLIPPAGE_BPS = 10;
const COMMISSION = 0.01;

function quote(overrides: Partial<Quote> = {}): Quote {
  return {
    symbol: 'SPY', bidPrice: 99.9, askPrice: 100, bidSize: 4, askSize: 4,
    midPrice: 99.95, spread: 0.1, ts: 1_000, isoTs: new Date(1_000).toISOString(),
    ...overrides,
  } as Quote;
}

let n = 0;
function intent(overrides: Partial<OrderIntent> = {}): OrderIntent {
  return {
    id: `intent-${++n}`, strategyId: 's', symbol: 'SPY', side: 'buy', qty: 3,
    orderType: 'market', timeInForce: 'ioc', ts: 1_000, decisionPrice: 99.95,
    ...overrides,
  };
}

function setup() {
  const bus = new EventBus();
  const sink = new SimulatedExecutionSink(bus, new SymbolStateManager(), 'backtest', SLIPPAGE_BPS, COMMISSION);
  const events: TradingEvent[] = [];
  for (const type of ['ORDER_FILLED', 'ORDER_PARTIAL_FILL', 'ORDER_EXPIRED'] as const) {
    bus.on(type, (e) => { events.push(e as TradingEvent); });
  }
  const summary = () => events.map((e) => {
    if (e.type === 'ORDER_EXPIRED') return [e.type, (e as OrderExpiredEvent).orderId];
    const { orderId, fill } = e as OrderFilledEvent | OrderPartialFillEvent;
    return [e.type, orderId, fill.side, fill.qty];
  });
  return { sink, events, summary };
}

describe('SimulatedExecutionSink.flushMarketAtQuote', () => {
  it('fills what the touch displays, then expires the IOC remainder', async () => {
    const { sink, events, summary } = setup();
    const order = await sink.submitOrder(intent({ qty: 5 }));

    sink.flushMarketAtQuote(quote({ askSize: 2 }), 2_000, 1);

    expect(summary()).toEqual([
      ['ORDER_PARTIAL_FILL', order.id, 'buy', 2],
      ['ORDER_EXPIRED', order.id],
    ]);
    const partial = events[0] as OrderPartialFillEvent;
    expect(partial.remainingQty).toBe(3);
    expect(partial.fill.price).toBeCloseTo(100 * (1 + SLIPPAGE_BPS / 10_000), 10);
    expect(partial.fill.commission).toBeCloseTo(2 * COMMISSION, 10);
    expect(partial.fill).toMatchObject({ source: 'quote', ts: 2_000, arrivalBid: 99.9, arrivalAsk: 100, decisionMid: 99.95 });
    expect(sink.pendingCount('SPY')).toBe(0);
  });

  it('scales displayed size by sharesPerSize and sells at the bid less slippage', async () => {
    const { sink, events, summary } = setup();
    const order = await sink.submitOrder(intent({ side: 'sell', qty: 150 }));

    sink.flushMarketAtQuote(quote({ bidSize: 2 }), 2_000, 100);

    expect(summary()).toEqual([['ORDER_FILLED', order.id, 'sell', 150]]);
    expect((events[0] as OrderFilledEvent).fill.price).toBeCloseTo(99.9 * (1 - SLIPPAGE_BPS / 10_000), 10);
  });

  it('depletes each side of one quote once, across orders and calls, and resets on a new quote', async () => {
    const { sink, summary } = setup();
    const q = quote({ askSize: 4, bidSize: 2 });
    const buy1 = await sink.submitOrder(intent({ qty: 3 }));
    const buy2 = await sink.submitOrder(intent({ qty: 3 }));
    const sell = await sink.submitOrder(intent({ side: 'sell', qty: 2 }));
    sink.flushMarketAtQuote(q, 2_000, 1);

    // A later order against the same quote object finds the ask exhausted.
    const buy3 = await sink.submitOrder(intent({ qty: 1 }));
    sink.flushMarketAtQuote(q, 2_100, 1);

    // A fresh quote displays fresh liquidity.
    const buy4 = await sink.submitOrder(intent({ qty: 1 }));
    sink.flushMarketAtQuote(quote({ askSize: 4, ts: 2_200 }), 2_200, 1);

    expect(summary()).toEqual([
      ['ORDER_FILLED', buy1.id, 'buy', 3],
      ['ORDER_PARTIAL_FILL', buy2.id, 'buy', 1],
      ['ORDER_EXPIRED', buy2.id],
      ['ORDER_FILLED', sell.id, 'sell', 2],
      ['ORDER_EXPIRED', buy3.id],
      ['ORDER_FILLED', buy4.id, 'buy', 1],
    ]);
  });

  it.each([
    ['crossed', { bidPrice: 100.1, askPrice: 100 }],
    ['zero bid', { bidPrice: 0 }],
    ['NaN ask', { askPrice: NaN }],
    ['zero ask size', { askSize: 0 }],
    ['NaN ask size', { askSize: NaN }],
  ])('expires without a fill on a %s quote', async (_label, bad) => {
    const { sink, summary } = setup();
    const order = await sink.submitOrder(intent({ qty: 1 }));
    sink.flushMarketAtQuote(quote(bad), 2_000, 1);
    expect(summary()).toEqual([['ORDER_EXPIRED', order.id]]);
    expect(sink.pendingCount('SPY')).toBe(0);
  });

  it('leaves orders queued when the quote is newer than the clock', async () => {
    const { sink, events } = setup();
    await sink.submitOrder(intent());
    sink.flushMarketAtQuote(quote({ ts: 3_000 }), 2_000, 1);
    expect(events).toHaveLength(0);
    expect(sink.pendingCount('SPY')).toBe(1);
  });

  it('only prices market IOC orders; others stay queued', async () => {
    const { sink, summary } = setup();
    await sink.submitOrder(intent({ orderType: 'limit', limitPrice: 100, timeInForce: 'day' }));
    await sink.submitOrder(intent({ timeInForce: 'day' }));
    const ioc = await sink.submitOrder(intent({ qty: 1 }));
    sink.flushMarketAtQuote(quote(), 2_000, 1);
    expect(summary()).toEqual([['ORDER_FILLED', ioc.id, 'buy', 1]]);
    expect(sink.pendingCount('SPY')).toBe(2);
  });
});
