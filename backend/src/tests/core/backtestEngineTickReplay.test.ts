jest.mock('../../config/env', () => ({
  env: {
    alpacaApiKey: 'k', alpacaApiSecret: 's', alpacaTradingMode: 'paper',
    alpacaPaperBaseUrl: '', alpacaLiveBaseUrl: '',
    alpacaDataStreamUrl: '', alpacaPaperStreamUrl: '', alpacaLiveStreamUrl: '',
    supabaseUrl: '', supabaseAnonKey: '', supabaseServiceRoleKey: '',
    port: 8080, nodeEnv: 'test', corsOrigin: '', logLevel: 'error',
    defaultRollingWindowMs: 60_000, maxPositionSizeUsd: 10_000,
    maxNotionalExposureUsd: 50_000, orderCooldownMs: 0,
    enableLiveTrading: false, enableWebSocketPush: false, databaseUrl: '',
  },
}));

jest.mock('../../core/backtest/backtestLoader');

import { BacktestEngine } from '../../core/backtest/backtestEngine';
import { BacktestLoader } from '../../core/backtest/backtestLoader';
import { buildBacktestStrategies } from '../../core/backtest/strategyFactory';
import { easternMinuteMs, isTickDriven, weekdaySessions } from '../../core/backtest/tickReplay';
import type { HistoricalTickSource } from '../../core/backtest/tickSource';
import { DEFAULT_EXECUTION } from '../../core/execution/quoteFillModel';
import { getMarketContext } from '../../core/market/marketContext';
import { CorrelationContinuationStrategy } from '../../strategies/correlationContinuation/correlationContinuationStrategy';
import type { TapeRecord } from '../../strategies/correlationContinuation/types';
import type { BacktestConfig } from '../../types/backtest';
import type { Quote, Trade } from '../../types/market';
import { DATE, at, quote, setupTape, smallAnalysis, trade } from '../strategy/correlationContinuationParityRuns';
import golden from '../strategy/fixtures/correlationContinuationGolden.json';

const MockLoader = BacktestLoader as jest.MockedClass<typeof BacktestLoader>;

/** The parity "long target" tape, served by symbol and window like the tick cache. */
function sourceFor(tape: TapeRecord[]) {
  const trades = tape.flatMap((r) => (r.kind === 'trade' ? [r.data] : []));
  const quotes = tape.flatMap((r) => (r.kind === 'quote' ? [r.data] : []));
  const source: HistoricalTickSource = {
    feed: 'sip',
    trades: jest.fn(async (symbol: string, from: number, to: number): Promise<Trade[]> =>
      trades.filter((t) => t.symbol === symbol && t.ts >= from && t.ts < to)),
    quotes: jest.fn(async (symbol: string, from: number, to: number): Promise<Quote[]> =>
      quotes.filter((q) => q.symbol === symbol && q.ts >= from && q.ts < to)),
  };
  return source;
}

const targetTape = (): TapeRecord[] => [
  ...setupTape(), quote('QQQ', '10:01:00', 100.6), trade('QQQ', '10:01:00', 100.6),
  quote('QQQ', '15:00:00', 100.5), trade('QQQ', '15:00:00', 100.5),
];

function config(overrides: Record<string, unknown> = {}, bt: Partial<BacktestConfig> = {}): BacktestConfig {
  return {
    id: 'bt-cc', name: 'continuation',
    strategyConfig: {
      id: 'cc', name: 'cc', type: 'correlation_continuation', symbols: ['QQQ', 'SPY'],
      rollingWindowMs: 60_000, maxPositionSizeUsd: 60_000, cooldownMs: 0, enabled: true,
      // Same settings as the parity harness runs.
      analysis: { ...smallAnalysis, trendBarMs: 0, touchWindowMs: 300_000, confirmationWindowMs: 300_000 },
      volatilityFilter: false, maxMarketAgeMs: 60_000, newsFilter: false, maxPositionUsd: 60_000,
      ...overrides,
    } as BacktestConfig['strategyConfig'],
    startDate: `${DATE}T00:00:00Z`, endDate: `${DATE}T23:59:00Z`,
    initialCapital: 100_000, dataGranularity: 'bar', slippageBps: 0.5, commissionPerShare: 0.005,
    riskConfig: { maxPositionSizeUsd: 60_000, maxNotionalExposureUsd: 60_000, maxConcentrationPct: 0.6 },
    strategyVersion: CorrelationContinuationStrategy.VERSION,
    ...bt,
  };
}

function engine(tape: TapeRecord[], calendar = true) {
  MockLoader.mockImplementation(() => ({ streamBars: jest.fn(async function* () { throw new Error('bars must not be loaded'); }) } as unknown as BacktestLoader));
  const source = sourceFor(tape);
  const sessionCalendar = jest.fn(async () => [{ date: DATE, closeMinute: 960 }]);
  return {
    engine: new BacktestEngine(new BacktestLoader(), { tickSource: () => source, ...(calendar ? { sessionCalendar } : {}) }),
    source, sessionCalendar,
  };
}

describe('BacktestEngine — tick replay for trade/quote strategies', () => {
  it('detects tick-driven strategies and resolves Eastern session times', () => {
    const [strategy] = buildBacktestStrategies(config());
    expect(isTickDriven([strategy])).toBe(true);
    expect(easternMinuteMs('2025-01-03', 570)).toBe(Date.parse('2025-01-03T09:30:00-05:00'));
    expect(easternMinuteMs('2026-07-01', 570)).toBe(Date.parse('2026-07-01T09:30:00-04:00'));
    expect(weekdaySessions('2026-12-04', '2026-12-08').map((d) => d.date)).toEqual(['2026-12-04', '2026-12-07', '2026-12-08']);
  });

  it('replays trades and on-demand quotes through the orchestrator and matches the CLI harness round trip', async () => {
    const { engine: e, source, sessionCalendar } = engine(targetTape());
    const result = await e.run(config(), (deps) => { void deps; return buildBacktestStrategies(config()); });

    expect(sessionCalendar).toHaveBeenCalledWith(DATE, DATE);
    expect(result.status).toBe('completed');
    expect(result.config.strategyVersion).toBe(CorrelationContinuationStrategy.VERSION);
    expect(result.fills).toHaveLength(2);
    const [entry, exit] = result.fills!;
    const harness = (golden as Array<{ name: string; trades: Array<{ entryTs: number; exitTs: number; qty: number; entryPrice: number; exitPrice: number; pnl: number }> }>)
      .find((run) => run.name === 'long target')!.trades[0];
    expect(entry).toMatchObject({ side: 'buy', qty: harness.qty, ts: harness.entryTs, source: 'quote' });
    expect(entry.price).toBeCloseTo(harness.entryPrice, 9);
    expect(exit).toMatchObject({ side: 'sell', qty: harness.qty, ts: harness.exitTs });
    expect(exit.price).toBeCloseTo(harness.exitPrice, 9);
    expect(result.metrics.totalReturn).toBeCloseTo(harness.pnl, 6);
    expect(result.metrics.totalTrades).toBe(1);
    expect(result.event_count).toBeGreaterThan(0);
    // Quotes were fetched a minute at a time, not for the whole day.
    for (const [, from, to] of (source.quotes as jest.Mock).mock.calls) expect(to - from).toBe(60_000);
    // The run's session-close provider is removed afterwards.
    expect(getMarketContext().sessionCloseAt).toBeUndefined();
  });

  it('blocks entries on days the economic calendar does not cover when the news filter is on', async () => {
    const { engine: e } = engine(targetTape());
    const result = await e.run(config({ newsFilter: true }), () => buildBacktestStrategies(config({ newsFilter: true })));
    expect(result.fills).toHaveLength(0);
  });

  it('flattens at the session close from the market calendar (early close)', async () => {
    const tape = [...setupTape(), quote('QQQ', '10:01:00', 100.05), trade('QQQ', '10:01:00', 100.05),
      quote('QQQ', '12:59:00', 100.1), trade('QQQ', '12:59:00', 100.1), trade('SPY', '12:59:01', 100.1)];
    const { engine: e, sessionCalendar } = engine(tape);
    sessionCalendar.mockResolvedValue([{ date: DATE, closeMinute: 13 * 60 }]);
    const result = await e.run(config(), () => buildBacktestStrategies(config()));
    expect(result.fills!.map((f) => [f.side, f.ts])).toEqual([['buy', at('10:00:40')], ['sell', at('12:59:00')]]);
  });

  it('falls back to weekdays with a warning when no calendar is configured', async () => {
    const { engine: e } = engine(targetTape(), false);
    const result = await e.run(config(), () => buildBacktestStrategies(config()));
    expect(result.fills).toHaveLength(2);
    expect(result.data_validation!.issues.map((i) => i.message).join(' ')).toMatch(/No market calendar/);
  });

  it('refuses the quote execution model and runs without a tick source', async () => {
    const { engine: e } = engine(targetTape());
    await expect(e.run(config({}, { execution: { ...DEFAULT_EXECUTION, model: 'quote' } }), () => buildBacktestStrategies(config())))
      .rejects.toThrow(/bar fill model/);
    MockLoader.mockImplementation(() => ({}) as unknown as BacktestLoader);
    await expect(new BacktestEngine(new BacktestLoader()).run(config(), () => buildBacktestStrategies(config())))
      .rejects.toThrow(/no tick source/);
  });
});
