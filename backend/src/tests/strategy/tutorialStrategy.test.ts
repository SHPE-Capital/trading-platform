jest.mock('../../config/env', () => ({
  env: {
    alpacaApiKey: 'test-key',
    alpacaApiSecret: 'test-secret',
    alpacaTradingMode: 'paper',
    supabaseUrl: 'https://test.supabase.co',
    supabaseAnonKey: 'test-anon',
    supabaseServiceRoleKey: 'test-service',
    port: 8080,
    nodeEnv: 'test',
    logLevel: 'error',
    defaultRollingWindowMs: 60_000,
    maxPositionSizeUsd: 10_000,
    maxNotionalExposureUsd: 50_000,
    orderCooldownMs: 5_000,
    databaseUrl: '',
  },
}));

import { TutorialStrategy } from '../../strategies/jcavallin_tutorial/strategy';
import { STRATEGY_FACTORY, STRATEGY_DEFINITIONS, configProblem } from '../../config/strategyDefaults';
import { SymbolStateManager } from '../../core/state/symbolState';
import { PortfolioStateManager } from '../../core/state/portfolioState';
import { OrderStateManager } from '../../core/state/orderState';
import type { EvaluationContext } from '../../strategies/base/strategy';
import type { Bar } from '../../types/market';

const MINUTE = 60_000;
const T0 = Date.UTC(2026, 9, 6, 17, 0);

function bar(symbol: string, minute: number, open: number, close: number): Bar {
  const ts = T0 + minute * MINUTE;
  return {
    symbol, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 100,
    ts, isoTs: new Date(ts).toISOString(), timeframe: '1m',
  };
}

function setup(overrides: Record<string, unknown> = {}) {
  const strategy = STRATEGY_FACTORY.tutorial({ id: 'tut-1', symbols: ['SPY'], ...overrides });
  strategy.start();
  const symbolState = new SymbolStateManager();
  const portfolioState = new PortfolioStateManager(100_000);
  const orderState = new OrderStateManager();
  const context = (symbol: string): EvaluationContext => ({ symbol, symbolState, portfolioState, orderState });
  const onBar = (b: Bar) => {
    symbolState.onBar(b);
    return strategy.evaluate(context(b.symbol));
  };
  const fill = (side: 'buy' | 'sell') =>
    portfolioState.applyFill({
      id: `f-${side}`, orderId: 'o', symbol: 'SPY', side, qty: 1, price: 100,
      notional: 100, commission: 0, ts: T0, isoTs: new Date(T0).toISOString(),
    });
  return { strategy, context, onBar, fill };
}

describe('tutorial strategy', () => {
  it('sells after a bar closes above its open and buys after one closes below it', () => {
    const { onBar } = setup({ maxPositionQty: 2 });
    expect(onBar(bar('SPY', 0, 100, 101))).toMatchObject({ symbol: 'SPY', direction: 'short', qty: 1, triggerLabel: 'bar_up_sell' });
    expect(onBar(bar('SPY', 1, 101, 100))).toMatchObject({ symbol: 'SPY', direction: 'long', qty: 1, triggerLabel: 'bar_down_buy' });
  });

  it('does nothing on a flat bar, a repeated bar, or a symbol outside its config', () => {
    const { onBar, strategy, context } = setup();
    expect(onBar(bar('SPY', 0, 100, 100))).toBeNull();
    expect(onBar(bar('SPY', 1, 100, 101))).not.toBeNull();
    expect(strategy.evaluate(context('SPY'))).toBeNull();
    expect(onBar(bar('QQQ', 2, 100, 101))).toBeNull();
  });

  it('respects maxPositionQty and closes back toward flat', () => {
    const { onBar, fill } = setup({ maxPositionQty: 1 });
    fill('sell');
    expect(onBar(bar('SPY', 0, 100, 101))).toBeNull();
    expect(onBar(bar('SPY', 1, 101, 100))).toMatchObject({ direction: 'close_short', qty: 1 });
  });

  it('is catalogued as experimental and hidden, with its class version', () => {
    const def = STRATEGY_DEFINITIONS.tutorial;
    expect(def).toMatchObject({ status: 'experimental', hidden: true, algorithmVersion: TutorialStrategy.VERSION });
    expect(setup().strategy).toBeInstanceOf(TutorialStrategy);
  });

  it('rejects an unusable saved config', () => {
    expect(configProblem('tutorial', { symbols: ['SPY'], maxPositionQty: 0 })).toMatch(/maxPositionQty/);
    expect(configProblem('tutorial', { symbols: [] })).toMatch(/symbols/);
    expect(configProblem('tutorial', { symbols: ['SPY'] })).toBeNull();
  });
});
