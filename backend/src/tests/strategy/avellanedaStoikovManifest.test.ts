/**
 * Avellaneda-Stoikov as a catalog entry: built from a saved config, validated at
 * save time, and runnable end to end in the common backtest engine on bars.
 */

jest.mock('../../config/env', () => ({
  env: {
    alpacaApiKey: 'k', alpacaApiSecret: 's', alpacaTradingMode: 'paper',
    alpacaPaperBaseUrl: '', alpacaLiveBaseUrl: '', alpacaDataStreamUrl: '', alpacaPaperStreamUrl: '', alpacaLiveStreamUrl: '',
    supabaseUrl: '', supabaseAnonKey: '', supabaseServiceRoleKey: '',
    port: 8080, nodeEnv: 'test', corsOrigin: '', logLevel: 'error', defaultRollingWindowMs: 60_000,
    maxPositionSizeUsd: 1_000_000_000, maxNotionalExposureUsd: 1_000_000_000, orderCooldownMs: 0,
    enableLiveTrading: false, enableWebSocketPush: false, databaseUrl: '',
  },
}));

import { STRATEGY_DEFINITIONS, STRATEGY_FACTORY, configProblem } from '../../config/strategyDefaults';
import { BACKTESTABLE_TYPES, buildBacktestStrategies } from '../../core/backtest/strategyFactory';
import { BacktestEngine } from '../../core/backtest/backtestEngine';
import type { BacktestLoader } from '../../core/backtest/backtestLoader';
import { AvellanedaStoikovStrategy } from '../../strategies/marketMaking/avellanedaStoikovStrategy';
import { MIN_QUOTE_REFRESH_MS } from '../../strategies/marketMaking/manifest';
import { ImbalanceForecastStrategy } from '../../strategies/marketMaking/imbalanceForecastStrategy';
import type { BacktestConfig } from '../../types/backtest';
import type { Bar } from '../../types/market';

const MINUTE = 60_000;
const T0 = Date.UTC(2024, 0, 2, 14, 30);

describe('market_making catalog entry (Avellaneda-Stoikov)', () => {
  it('is experimental, visible, backtestable, and reports the class version', () => {
    expect(STRATEGY_DEFINITIONS.market_making).toMatchObject({
      status: 'experimental', backtestable: true, algorithmVersion: AvellanedaStoikovStrategy.VERSION,
    });
    expect(STRATEGY_DEFINITIONS.market_making.hidden).toBeFalsy();
    expect(BACKTESTABLE_TYPES.has('market_making')).toBe(true);
  });

  it('every form field exists in its default config, and the defaults validate', () => {
    const def = STRATEGY_DEFINITIONS.market_making;
    for (const p of def.params ?? []) expect(def.defaultConfig).toHaveProperty(p.key);
    expect(configProblem('market_making', def.defaultConfig)).toBeNull();
  });

  it('builds from a partial saved config: symbols decides the quoted symbol, preset then overrides apply', () => {
    const s = STRATEGY_FACTORY.market_making({ id: 'mm-1', symbols: ['QQQ'], preset: 'conservative', baseOrderQty: 3 });
    expect(s).toBeInstanceOf(AvellanedaStoikovStrategy);
    expect((s as AvellanedaStoikovStrategy).asConfig).toMatchObject({
      id: 'mm-1', type: 'market_making', symbol: 'QQQ', symbols: ['QQQ'], gamma: 1.5, baseOrderQty: 3,
    });
  });

  it('never refreshes faster than MIN_QUOTE_REFRESH_MS, even with a faster preset', () => {
    expect(STRATEGY_DEFINITIONS.market_making.defaultConfig.quoteRefreshMs).toBe(MIN_QUOTE_REFRESH_MS);
    const s = STRATEGY_FACTORY.market_making({ symbols: ['SPY'], preset: 'aggressive' }) as AvellanedaStoikovStrategy;
    expect(s.asConfig.quoteRefreshMs).toBe(MIN_QUOTE_REFRESH_MS);
    const slow = STRATEGY_FACTORY.market_making({ symbols: ['SPY'], quoteRefreshMs: 15_000 }) as AvellanedaStoikovStrategy;
    expect(slow.asConfig.quoteRefreshMs).toBe(15_000);
  });

  it.each([
    [{ symbols: ['SPY', 'QQQ'] }, /exactly one symbol/],
    [{ symbols: [''] }, /non-empty ticker/],
    [{ preset: 'yolo' }, /preset/],
    [{ gamma: 'high' }, /gamma must be a number/],
    [{ gamma: 0 }, /gamma must be > 0/],
    [{ minHalfSpread: 0.5, maxHalfSpread: 0.1 }, /maxHalfSpread/],
    [{ baseOrderQty: 10, maxQuoteQty: 5 }, /maxQuoteQty/],
    [{ volEstimator: 'garch' }, /volEstimator/],
    [{ quoteRefreshMs: 1_000 }, /quoteRefreshMs must be >= 5000/],
  ])('rejects %j at save time', (config, message) => {
    expect(configProblem('market_making', { symbols: ['SPY'], ...config })).toMatch(message);
  });

  it('runs in the common backtest engine on bars and sends paired limit quotes', async () => {
    // A gentle oscillation: enough mids for the vol window, never near the kill switch.
    const bars: Bar[] = Array.from({ length: 40 }, (_, i) => {
      const ts = T0 + i * MINUTE;
      const close = 100 + (i % 2 === 0 ? 0.05 : -0.05);
      return { symbol: 'SPY', ts, isoTs: new Date(ts).toISOString(), timeframe: '1Min', open: close, high: close + 0.1, low: close - 0.1, close, volume: 100_000 };
    });
    const strategyConfig = { ...STRATEGY_DEFINITIONS.market_making.defaultConfig, id: 'mm-bt', type: 'market_making' };
    const config = {
      id: 'bt', name: 'mm', strategyConfig, startDate: new Date(T0).toISOString(), endDate: new Date(T0 + 40 * MINUTE).toISOString(),
      initialCapital: 1_000_000, dataGranularity: 'bar', slippageBps: 0, commissionPerShare: 0,
    } as unknown as BacktestConfig;
    const loader = { streamBars: async function* () { yield bars; } } as unknown as BacktestLoader;

    const result = await new BacktestEngine(loader).run(config, () => buildBacktestStrategies(config));

    const orders = result.orders ?? [];
    expect(orders.length).toBeGreaterThan(0);
    expect(orders.every((o) => o.orderType === 'limit' && o.limitPrice !== undefined)).toBe(true);
    expect(new Set(orders.map((o) => o.side))).toEqual(new Set(['buy', 'sell']));
  });
});

describe('ImbalanceForecastStrategy', () => {
  it('has its own type and is not catalogued (it needs a quote feed the bar engine does not provide)', () => {
    const s = new ImbalanceForecastStrategy({
      id: 'imb', name: 'imb', type: 'market_making_imbalance', symbols: ['SPY'],
      rollingWindowMs: 60_000, maxPositionSizeUsd: 10_000, cooldownMs: 0, enabled: true,
    });
    expect(s.type).toBe('market_making_imbalance');
    expect(STRATEGY_DEFINITIONS.market_making_imbalance).toBeUndefined();
  });
});
