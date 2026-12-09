/**
 * The live wiring of momentum runs: artifact loading (and fail-closed reasons),
 * the streamed universe with warm-up before subscription, the session guard
 * gate, shadow policies, and the status the dashboard reads.
 */
jest.mock('../../config/env', () => ({ env: { logLevel: 'error', nodeEnv: 'test' } }));

import fs from 'node:fs';
import path from 'node:path';
import { MomentumLiveRuntime, newYorkDate, type MomentumLiveRuntimeDeps } from '../../runtime/momentum/momentumLiveRuntime';
import { BreakoutMomentumStrategy } from '../../strategies/momentum/breakoutMomentumStrategy';
import { createBreakoutMomentumConfig } from '../../strategies/momentum/breakoutMomentumConfig';
import { computeConfigId } from '../../strategies/momentum/weeklyConfigLoader';
import { SymbolStateManager } from '../../core/state/symbolState';
import { PortfolioStateManager } from '../../core/state/portfolioState';
import { OrderStateManager } from '../../core/state/orderState';
import { logger } from '../../utils/logger';
import type { Bar } from '../../types/market';
import type { BreakoutMomentumConfig, BreakoutSignalSettings } from '../../strategies/momentum/breakoutMomentumTypes';
import type { IStrategy } from '../../strategies/base/strategy';

const MIN = 60_000;
const MON = '2026-11-23';
const OPEN = 570;
const at = (date: string, minute: number) => Date.parse(`${date}T00:00:00-05:00`) + minute * MIN;
const NOW = at(MON, 600); // 10:00 New York
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'strategy', 'fixtures', 'weeklyConfig', 'selected.json'), 'utf8'));
const PARAMS = { 'breakout.n': 3, 'breakout.b': 0.5 };

function artifact(mutate?: (a: any) => void) {
  const a = JSON.parse(JSON.stringify(FIXTURE));
  a.activation = { start: MON, end: '2026-11-27' };
  a.selected = { config_id: computeConfigId('v1', ['breakout'], PARAMS), grid_version: 'v1', subset: ['breakout'], params: PARAMS };
  mutate?.(a);
  return a;
}

function bar(symbol: string, minute: number, h: number, l: number, c: number, v = 100, date = MON): Bar {
  const ts = at(date, minute);
  return { symbol, open: c, high: h, low: l, close: c, volume: v, ts, isoTs: new Date(ts).toISOString(), timeframe: '1m' };
}

function strategy(over: Partial<BreakoutMomentumConfig> = {}) {
  const s = new BreakoutMomentumStrategy(createBreakoutMomentumConfig({
    id: 'bm', signals: { atrLength: 2, warmupMultiple: 1, emaSlowLookback: 1 } as BreakoutSignalSettings, ...over,
  }));
  s.start();
  return s;
}

function setup(opts: { row?: unknown; findArtifact?: jest.Mock; over?: Partial<MomentumLiveRuntimeDeps> } = {}) {
  let rowPayload = opts.row === undefined ? artifact() : opts.row;
  const symbolsByRun = new Map<string, string[]>();
  const deps = {
    findArtifact: opts.findArtifact ?? jest.fn(async () => (rowPayload === null ? null : { id: 'row-1', createdAt: '2026-11-20T21:05:00Z', payload: rowPayload })),
    setRunSymbols: jest.fn((runId: string, s: IStrategy, symbols: readonly string[]) => {
      s.config.symbols.splice(0, s.config.symbols.length, ...symbols);
      symbolsByRun.set(runId, [...symbols]);
      return true;
    }),
    loadBars: jest.fn(async (): Promise<Bar[]> => []),
    getSession: jest.fn(async () => ({ isTradingDay: true, openMs: at(MON, OPEN), closeMs: at(MON, 960), earlyClose: false })),
    brokerAccount: 'PA-1',
    getBrokerPositions: jest.fn(async () => []),
    getBrokerOpenOrders: jest.fn(async () => []),
    getInternalPositions: jest.fn(() => []),
    getInternalOpenOrders: jest.fn(() => []),
    getDataStatus: jest.fn(() => ({ connected: true, lastDataAtMs: NOW - 30_000 })),
    getOrderConnectionStatus: jest.fn(() => ({ connected: true })),
    now: () => NOW,
    ...opts.over,
  } as unknown as jest.Mocked<MomentumLiveRuntimeDeps>;
  const runtime = new MomentumLiveRuntime(deps, { pollMs: 60_000, maxArtifactAgeHours: 216, dataMaxAgeMs: 180_000, historyTimeoutMs: 5_000 });
  return { runtime, deps, symbolsByRun, setRow: (r: unknown) => { rowPayload = r; } };
}

async function attachAndRefresh(rt: MomentumLiveRuntime, runId: string, s: BreakoutMomentumStrategy) {
  rt.attach(runId, s);
  await rt.refreshAll();
}

afterEach(() => jest.restoreAllMocks());

describe('artifact -> subscription -> entries', () => {
  it('submits the active artifact, warms then subscribes its universe, passes the guard, and trades', async () => {
    const { runtime, deps, symbolsByRun } = setup();
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);

    expect(deps.findArtifact).toHaveBeenCalledWith(newYorkDate(NOW), null);
    expect(s.latestWeeklyConfig?.run_id).toBe(FIXTURE.run_id);
    // History for the new symbols is requested before they are routed and subscribed.
    expect(deps.loadBars).toHaveBeenCalledWith(['AAPL', 'MSFT', 'NVDA'], expect.any(String), expect.any(String), '1Min');
    expect(deps.loadBars.mock.invocationCallOrder[0]).toBeLessThan(deps.setRunSymbols.mock.invocationCallOrder[0]);
    expect(symbolsByRun.get('run-1')).toEqual(['AAPL', 'MSFT', 'NVDA']);
    expect(s.config.symbols).toEqual(['AAPL', 'MSFT', 'NVDA']);

    const status = runtime.status()!;
    expect(status).toMatchObject({ runId: 'run-1', entriesBlocked: null, guard: { passed: true }, artifact: { code: null, id: 'row-1' } });

    // The strategy now opens an entry on a breakout.
    const symbolState = new SymbolStateManager();
    const portfolioState = new PortfolioStateManager(100_000);
    const orderState = new OrderStateManager();
    s.setSizer(() => 10);
    const bars = [0, 1, 2, 3, 4].map((i) => bar('AAPL', OPEN + i, 10, 10, 10)).concat([bar('AAPL', OPEN + 5, 11, 10, 11)]);
    const signals = bars.map((b) => {
      symbolState.onBar(b);
      return s.evaluate({ symbol: 'AAPL', symbolState, portfolioState, orderState });
    });
    expect(signals[5]).toMatchObject({ direction: 'long', qty: 10 });
  });

  it('keeps entries off until the guard has passed (fail closed on attach)', () => {
    const { runtime } = setup();
    const s = strategy();
    runtime.attach('run-1', s);
    expect(runtime.status()!.entriesBlocked).not.toBeNull();
    const gate = (s as unknown as { entryGate: () => string | null }).entryGate;
    expect(gate()).toBe('session_guard');
  });

  it('cuts a large universe to the most liquid maxSymbols and keeps held symbols', async () => {
    const universe = ['AAA', 'BBB', 'CCC', 'DDD'].map((symbol, i) => ({ asset_id: `a-${i}`, symbol }));
    const dollar: Record<string, number> = { AAA: 1, BBB: 50, CCC: 10, DDD: 30 };
    const { runtime, deps, symbolsByRun } = setup({ row: artifact((a) => { a.universe = universe; }) });
    deps.loadBars.mockImplementation(async (symbols: string[], _s: string, _e: string, tf: string) =>
      tf === '1Day' ? symbols.map((sym) => ({ ...bar(sym, OPEN, 1, 1, 1), close: 1, volume: dollar[sym] })) : []);
    const s = strategy({ maxSymbols: 2 });
    await attachAndRefresh(runtime, 'run-1', s);
    expect(symbolsByRun.get('run-1')).toEqual(['BBB', 'DDD']);
  });

  it('falls back to the artifact order when daily bars cannot be loaded', async () => {
    const universe = ['AAA', 'BBB', 'CCC'].map((symbol, i) => ({ asset_id: `a-${i}`, symbol }));
    const { runtime, deps, symbolsByRun } = setup({ row: artifact((a) => { a.universe = universe; }) });
    deps.loadBars.mockImplementation(async (_s: string[], _a: string, _b: string, tf: string) => {
      if (tf === '1Day') throw new Error('rate limited');
      return [];
    });
    await attachAndRefresh(runtime, 'run-1', strategy({ maxSymbols: 2 }));
    expect(symbolsByRun.get('run-1')).toEqual(['AAA', 'BBB']);
  });

  it('subscribes even when warm-up history fails (cold start, logged)', async () => {
    const { runtime, deps, symbolsByRun } = setup();
    deps.loadBars.mockRejectedValue(new Error('alpaca down'));
    const warn = jest.spyOn(logger, 'warn');
    await attachAndRefresh(runtime, 'run-1', strategy());
    expect(symbolsByRun.get('run-1')).toEqual(['AAPL', 'MSFT', 'NVDA']);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/start cold/), expect.anything());
  });
});

describe('fail closed with a clear reason, logged once', () => {
  it('a stale artifact gives the strategy nothing and says why', async () => {
    const { runtime } = setup({ row: artifact((a) => { a.decision_cutoff = '2026-11-01T21:00:00Z'; }) });
    const warn = jest.spyOn(logger, 'warn');
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);
    await runtime.refreshAll();
    expect(s.latestWeeklyConfig).toBeNull();
    expect(runtime.status()!.entriesBlocked).toMatchObject({ code: 'stale_artifact', reason: expect.stringMatching(/h old \(limit 216h\)/) });
    expect(warn.mock.calls.filter(([m]) => /entries disabled by the weekly artifact/.test(String(m)))).toHaveLength(1);
    expect(s.config.symbols).toEqual([]); // nothing to stream
  });

  it('no artifact, an invalid one and no_deployment each report their own code', async () => {
    const none = setup({ row: null });
    await attachAndRefresh(none.runtime, 'r', strategy());
    expect(none.runtime.status()!.entriesBlocked?.code).toBe('no_artifact');

    const bad = setup({ row: artifact((a) => { a.schema_version = 'weekly_config.v9'; }) });
    await attachAndRefresh(bad.runtime, 'r', strategy());
    expect(bad.runtime.status()!.entriesBlocked?.code).toBe('invalid_artifact');

    const nd = setup({ row: artifact((a) => { a.selected = null; a.no_deployment = { reason: 'acceptance failed' }; }) });
    await attachAndRefresh(nd.runtime, 'r', strategy());
    expect(nd.runtime.status()!.entriesBlocked).toMatchObject({ code: 'no_deployment', reason: expect.stringMatching(/acceptance failed/) });
  });

  it('a database error keeps the artifact in force and is logged once', async () => {
    const find = jest.fn(async () => ({ id: 'row-1', createdAt: 'x', payload: artifact() }));
    const { runtime } = setup({ findArtifact: find });
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);
    find.mockRejectedValue(new Error('connection reset'));
    const warn = jest.spyOn(logger, 'warn');
    await runtime.refreshAll();
    await runtime.refreshAll();
    expect(s.latestWeeklyConfig?.run_id).toBe(FIXTURE.run_id);
    expect(warn.mock.calls.filter(([m]) => /unreadable/.test(String(m)))).toHaveLength(1);
  });

  it('a new upload replaces the artifact on the next poll', async () => {
    const { runtime, setRow, deps } = setup();
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);
    setRow(artifact((a) => { a.run_id = 'rm9-next'; }));
    (deps.findArtifact as jest.Mock).mockImplementation(async () => ({ id: 'row-2', createdAt: 'y', payload: artifact((a) => { a.run_id = 'rm9-next'; }) }));
    await runtime.refreshAll();
    expect(s.latestWeeklyConfig?.run_id).toBe('rm9-next');
  });
});

describe('session guard', () => {
  it('a broker position the book does not know blocks entries with the guard reason', async () => {
    const { runtime, deps } = setup();
    deps.getBrokerPositions.mockResolvedValue([{ symbol: 'AAPL', qty: 5 }, { symbol: 'XOM', qty: 3 }]);
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);
    const status = runtime.status()!;
    expect(status.entriesBlocked?.code).toBe('session_guard');
    // Only the run's own symbols are reconciled: XOM (another strategy's) is not a mismatch.
    expect(status.guard.reasons).toEqual([expect.objectContaining({ code: 'position_mismatch', detail: 'AAPL: broker 5 vs internal 0' })]);
    expect((s as unknown as { entryGate: () => string | null }).entryGate()).toBe('session_guard');
  });

  it('an early close is passed to the strategy', async () => {
    const { runtime, deps } = setup();
    deps.getSession.mockResolvedValue({ isTradingDay: true, openMs: at(MON, OPEN), closeMs: at(MON, 780), earlyClose: true });
    const s = strategy();
    const spy = jest.spyOn(s, 'setSessionClose');
    await attachAndRefresh(runtime, 'run-1', s);
    expect(spy).toHaveBeenCalledWith(MON, 780);
  });
});

describe('restart: the run keeps what it holds', () => {
  it('keeps restored positions streamed with no artifact, and exits them at the session exit', async () => {
    const { runtime, symbolsByRun } = setup({
      row: null,
      over: { getRunSeed: () => ({ positions: [{ symbol: 'TSLA', qty: 3, avgEntryPrice: 200 }], orderState: null }) },
    });
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);
    expect(runtime.status()!.entriesBlocked?.code).toBe('no_artifact');
    expect(symbolsByRun.get('run-1')).toEqual(['TSLA']);
    const symbolState = new SymbolStateManager();
    const portfolioState = new PortfolioStateManager(100_000);
    const orderState = new OrderStateManager();
    const run = (b: Bar) => {
      symbolState.onBar(b);
      return s.evaluate({ symbol: b.symbol, symbolState, portfolioState, orderState });
    };
    expect(run(bar('TSLA', 900, 201, 199, 200))).toBeNull();
    expect(runtime.status()!.positions).toEqual([expect.objectContaining({ symbol: 'TSLA', qty: 3, adopted: true, exitDueAt: null })]);
    expect(run(bar('TSLA', 954, 201, 199, 200))).toMatchObject({ direction: 'close_long', qty: 3, meta: { exitReason: 'session_exit' } });
  });

  it('keeps a held name subscribed after it falls out of the ranked universe', async () => {
    const universe = ['AAA', 'BBB', 'CCC'].map((symbol, i) => ({ asset_id: `a-${i}`, symbol }));
    const { runtime, deps, symbolsByRun } = setup({
      row: artifact((a) => { a.universe = universe; }),
      over: { getRunSeed: () => ({ positions: [{ symbol: 'CCC', qty: 1, avgEntryPrice: 1 }], orderState: null }) },
    });
    const dollar: Record<string, number> = { AAA: 50, BBB: 40, CCC: 1 };
    deps.loadBars.mockImplementation(async (symbols: string[], _s: string, _e: string, tf: string) =>
      tf === '1Day' ? symbols.map((sym) => ({ ...bar(sym, OPEN, 1, 1, 1), volume: dollar[sym] })) : []);
    await attachAndRefresh(runtime, 'run-1', strategy({ maxSymbols: 2 }));
    expect(symbolsByRun.get('run-1')).toEqual(['AAA', 'BBB', 'CCC']);
  });

  it('a seeding failure is logged and does not stop the run', async () => {
    const { runtime } = setup({ over: { getRunSeed: () => { throw new Error('boom'); } } });
    const error = jest.spyOn(logger, 'error');
    await attachAndRefresh(runtime, 'run-1', strategy());
    expect(runtime.isMomentumRun('run-1')).toBe(true);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/could not seed/), expect.anything());
  });
});

describe('status lookup', () => {
  it('returns null for a policy no held run trades (no fallback to another run)', async () => {
    const { runtime } = setup();
    await attachAndRefresh(runtime, 'run-1', strategy({ policy: 'similarity' }));
    expect(runtime.status('similarity')?.runId).toBe('run-1');
    expect(runtime.status('uniform')).toBeNull();
    expect(runtime.status()?.runId).toBe('run-1');
  });
});

describe('shadows, detach, other strategies', () => {
  it('runs the other two policies signal-only when a live policy is set', async () => {
    const records: unknown[] = [];
    const { runtime, deps } = setup({ over: { shadowSink: () => ({ write: (r: unknown) => records.push(r) }) } });
    await attachAndRefresh(runtime, 'run-1', strategy({ policy: 'similarity' }));
    const policies = (deps.findArtifact as jest.Mock).mock.calls.map((c) => c[1]);
    expect(policies).toEqual(expect.arrayContaining(['similarity', 'uniform', 'recency']));
    expect(runtime.status('similarity')!.shadows.map((x) => x.policy)).toEqual(['uniform', 'recency']);
    // Shadows see the streamed bars; a breakout makes a signal-only record per shadow.
    [0, 1, 2, 3, 4].map((i) => bar('AAPL', OPEN + i, 10, 10, 10)).concat([bar('AAPL', OPEN + 5, 11, 10, 11)]).forEach((b) => runtime.onBar(b));
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({ shadow: true, symbol: 'AAPL', livePolicyId: 'similarity' });
  });

  it('ignores non-momentum strategies and forgets a detached run', async () => {
    const { runtime, deps } = setup();
    runtime.attach('pairs', { id: 'p', config: { symbols: ['XOM'] } } as unknown as IStrategy);
    expect(runtime.status()).toBeNull();
    const s = strategy();
    await attachAndRefresh(runtime, 'run-1', s);
    expect(runtime.isMomentumRun('run-1')).toBe(true);
    expect(runtime.tracksSymbol('AAPL')).toBe(true);
    expect(runtime.soleRunId()).toBe('run-1');
    runtime.detach('run-1');
    expect(runtime.status()).toBeNull();
    expect(runtime.isMomentumRun('run-1')).toBe(false);
    expect((s as unknown as { entryGate: unknown }).entryGate).toBeNull();
    expect(deps.findArtifact).toHaveBeenCalledTimes(1);
  });
});
