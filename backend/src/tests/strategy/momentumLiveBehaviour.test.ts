/**
 * Breakout momentum v2 behaviour the engine adapter adds on top of decideBar():
 * funded-account sizing, bar-evaluated exits, the daily halt, the live entry
 * gate, early closes, own-position flatness, and the universe surface the live
 * runtime streams.
 */
jest.mock('../../config/env', () => ({
  env: {
    alpacaApiKey: 'k', alpacaApiSecret: 's', alpacaTradingMode: 'paper', supabaseUrl: 'https://t.supabase.co',
    supabaseAnonKey: 'a', supabaseServiceRoleKey: 's', port: 8080, nodeEnv: 'test', logLevel: 'error',
    defaultRollingWindowMs: 60_000, maxPositionSizeUsd: 10_000, maxNotionalExposureUsd: 50_000,
    orderCooldownMs: 5_000, databaseUrl: '',
  },
}));
jest.mock('../../utils/time', () => ({
  ...jest.requireActual('../../utils/time'),
  nowMs: jest.fn(),
}));

import fs from 'node:fs';
import path from 'node:path';
import { nowMs } from '../../utils/time';
import { BreakoutMomentumStrategy } from '../../strategies/momentum/breakoutMomentumStrategy';
import { createBreakoutMomentumConfig } from '../../strategies/momentum/breakoutMomentumConfig';
import { computeConfigId } from '../../strategies/momentum/weeklyConfigLoader';
import { SymbolStateManager } from '../../core/state/symbolState';
import { PortfolioStateManager } from '../../core/state/portfolioState';
import { OrderStateManager } from '../../core/state/orderState';
import type { Bar } from '../../types/market';
import type { Order } from '../../types/orders';
import type { BreakoutMomentumConfig, BreakoutSignalSettings } from '../../strategies/momentum/breakoutMomentumTypes';

const mockNowMs = nowMs as jest.Mock;
const MIN = 60_000;
const MON = '2026-11-23';
const TUE = '2026-11-24';
const OPEN = 570;
const SMALL: Partial<BreakoutSignalSettings> = { atrLength: 2, warmupMultiple: 1, emaSlowLookback: 1 };
const BREAKOUT_ONLY = { 'breakout.n': 3, 'breakout.b': 0.5 };
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'weeklyConfig', 'selected.json'), 'utf8'));

function artifact(runId = 'run-A', mutate?: (a: any) => void) {
  const a = JSON.parse(JSON.stringify(FIXTURE));
  a.run_id = runId;
  a.activation = { start: MON, end: '2026-11-27' };
  a.selected = { config_id: computeConfigId('v1', ['breakout'], BREAKOUT_ONLY), grid_version: 'v1', subset: ['breakout'], params: BREAKOUT_ONLY };
  mutate?.(a);
  return a;
}

const at = (date: string, minuteOfDay: number) => Date.parse(`${date}T00:00:00-05:00`) + minuteOfDay * MIN;
function bar(symbol: string, date: string, minute: number, h: number, l: number, c: number, v = 100): Bar {
  const ts = at(date, minute);
  return { symbol, open: c, high: h, low: l, close: c, volume: v, ts, isoTs: new Date(ts).toISOString(), timeframe: '1m' };
}
/** Flat at 10, then a breakout at start+5 (close 11, ATR .5) and start+6 (close 12). */
function breakoutDay(symbol: string, date: string, start = OPEN): Bar[] {
  const out = [0, 1, 2, 3, 4].map((i) => bar(symbol, date, start + i, 10, 10, 10));
  out.push(bar(symbol, date, start + 5, 11, 10, 11));
  return out;
}

function setup(over: Partial<BreakoutMomentumConfig> = {}, raw: unknown = artifact()) {
  const strategy = new BreakoutMomentumStrategy(createBreakoutMomentumConfig({
    id: 'bm-1', symbols: ['AAPL', 'MSFT'], weeklyConfigArtifact: raw, signals: SMALL as BreakoutSignalSettings, ...over,
  }));
  strategy.start();
  const symbolState = new SymbolStateManager();
  const portfolioState = new PortfolioStateManager(100_000);
  const orderState = new OrderStateManager();
  const onBar = (b: Bar) => {
    symbolState.onBar(b);
    portfolioState.updatePrice(b.symbol, b.close);
    return strategy.evaluate({ symbol: b.symbol, symbolState, portfolioState, orderState });
  };
  let n = 0;
  /** A filled order of `strategyId` (the account book sees every strategy's fills). */
  const fillFor = (strategyId: string, symbol: string, qty: number, price: number, ts: number) => {
    const id = `o-${++n}`;
    const side = qty > 0 ? 'buy' : 'sell';
    orderState.addOrder({
      id, intentId: `i-${n}`, strategyId, symbol, side, qty: Math.abs(qty), filledQty: 0, orderType: 'market',
      timeInForce: 'day', status: 'acknowledged', submittedAt: ts - 1000, updatedAt: ts - 1000, fills: [],
    } as Order);
    const f = {
      id: `f-${n}`, orderId: id, symbol, side, qty: Math.abs(qty), price,
      notional: Math.abs(qty) * price, commission: 0, ts, isoTs: new Date(ts).toISOString(),
    } as const;
    orderState.applyFill(id, f);
    portfolioState.applyFill(f);
  };
  const fill = (symbol: string, qty: number, price: number, ts: number) => fillFor('bm-1', symbol, qty, price, ts);
  const otherFill = (symbol: string, qty: number, price: number, ts: number) => fillFor('pairs-1', symbol, qty, price, ts);
  return { strategy, onBar, fill, otherFill, portfolioState, orderState };
}

/** Enters AAPL at the 09:35 breakout (sizer: 10 shares) and fills at 11. Returns the bar runner. */
function entered(over: Partial<BreakoutMomentumConfig> = {}, qty = 10, start = OPEN) {
  const t = setup(over);
  t.strategy.setSizer(() => qty);
  const day = breakoutDay('AAPL', MON, start);
  day.slice(0, 5).forEach((b) => t.onBar(b));
  expect(t.onBar(day[5])).toMatchObject({ direction: 'long', qty });
  t.fill('AAPL', qty, 11, day[5].ts + 30_000);
  return t;
}

beforeEach(() => mockNowMs.mockReturnValue(at(MON, 20 * 60)));

describe('funded-account sizing (P1-4/P1-5 allocator)', () => {
  /** One 09:35 bar of 1,000,000 shares in each of the 15 weekday sessions before MON. */
  const history = () => {
    const days: string[] = [];
    for (let d = new Date(`${MON}T12:00:00Z`); days.length < 15;) {
      d = new Date(d.getTime() - 86_400_000);
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days.unshift(d.toISOString().slice(0, 10));
    }
    return days.map((date) => bar('AAPL', date, OPEN + 5, 10, 10, 10, 1_000_000));
  };

  it('sizes with the research caps: the risk cap binds for a 0.5 ATR breakout', () => {
    const { strategy, onBar } = setup();
    strategy.warmUp(history());
    const sig = breakoutDay('AAPL', MON).map(onBar).find((s) => s !== null)!;
    const meta = sig.meta as { atr: number; referenceClose: number };
    const caps = [
      (0.08 * 100_000) / meta.referenceClose,
      (0.0025 * 100_000) / (1.5 * meta.atr),
      (0.8 * 100_000) / meta.referenceClose,
      0.01 * 1_000_000,
    ];
    expect(sig.qty).toBe(Math.floor(Math.min(...caps) + 1e-9));
  });

  it('sizes against the risk budget share of the book', () => {
    const full = setup();
    full.strategy.warmUp(history());
    const half = setup({ riskBudget: { maxCapitalPct: 0.5 } } as Partial<BreakoutMomentumConfig>);
    half.strategy.warmUp(history());
    const a = breakoutDay('AAPL', MON).map(full.onBar).find((s) => s !== null)!;
    const b = breakoutDay('AAPL', MON).map(half.onBar).find((s) => s !== null)!;
    expect(b.qty).toBe(Math.floor(a.qty / 2));
  });

  it('opens nothing without same-minute volume history (liquidity cap is zero)', () => {
    const { onBar } = setup();
    expect(breakoutDay('AAPL', MON).map(onBar).every((s) => s === null)).toBe(true);
  });
});

describe('exits on completed bars (artifact account.exit)', () => {
  it('initial stop: entry 11 - 1.5 x ATR 0.5 = 10.25', () => {
    const { onBar, strategy } = entered();
    expect(onBar(bar('AAPL', MON, OPEN + 6, 11.2, 10.9, 11))).toBeNull();
    expect(strategy.tradeViews()[0]).toMatchObject({ symbol: 'AAPL', entryPrice: 11, stopPrice: 10.25, trailing: false, adopted: false });
    expect(onBar(bar('AAPL', MON, OPEN + 7, 11, 10.2, 10.3))).toMatchObject({
      direction: 'close_long', qty: 10, triggerLabel: 'breakout_momentum_exit_initial_stop', cancelWorkingOrders: true,
    });
  });

  it('trailing stop: activates at entry + 1 ATR, trails highest close - 1.5 ATR, never lowers', () => {
    const { onBar, strategy } = entered();
    expect(onBar(bar('AAPL', MON, OPEN + 6, 12, 11, 12))).toBeNull(); // 12 >= 11.5: stop 12 - 0.75 = 11.25
    expect(strategy.tradeViews()[0]).toMatchObject({ stopPrice: 11.25, trailing: true });
    expect(onBar(bar('AAPL', MON, OPEN + 7, 11.9, 11.3, 11.5))).toBeNull(); // lower close: stop stays
    expect(strategy.tradeViews()[0].stopPrice).toBe(11.25);
    expect(onBar(bar('AAPL', MON, OPEN + 8, 11.5, 11.2, 11.3))).toMatchObject({
      direction: 'close_long', meta: { exitReason: 'trailing_stop', stop: 11.25 },
    });
  });

  it('time exit after max_hold_minutes from the entry (60)', () => {
    const { onBar } = entered();
    // Entry decided on the 09:35 bar: the hold clock starts at 09:36; the 10:35 bar ends at 10:36.
    for (let m = OPEN + 6; m < OPEN + 65; m++) expect(onBar(bar('AAPL', MON, m, 11, 11, 11))).toBeNull();
    expect(onBar(bar('AAPL', MON, OPEN + 65, 11, 11, 11))).toMatchObject({ meta: { exitReason: 'time_exit' } });
  });

  it('session exit 5 minutes before the close', () => {
    const { onBar } = entered({}, 10, 935); // entry decided 15:40
    for (let m = 941; m < 954; m++) expect(onBar(bar('AAPL', MON, m, 11, 11, 11))).toBeNull();
    expect(onBar(bar('AAPL', MON, 954, 11, 11, 11))).toMatchObject({ meta: { exitReason: 'session_exit' } });
  });

  it('an early close moves the entry window and the session exit (live hook)', () => {
    const t = setup();
    t.strategy.setSessionClose(MON, 13 * 60);
    t.strategy.setSizer(() => 10);
    const day = breakoutDay('AAPL', MON, 755); // entry decided 12:40
    day.slice(0, 5).forEach((b) => t.onBar(b));
    expect(t.onBar(day[5])).toMatchObject({ direction: 'long' });
    t.fill('AAPL', 10, 11, day[5].ts + 1000);
    for (let m = 761; m < 774; m++) expect(t.onBar(bar('AAPL', MON, m, 11, 11, 11))).toBeNull();
    expect(t.onBar(bar('AAPL', MON, 774, 11, 11, 11))).toMatchObject({ meta: { exitReason: 'session_exit' } });
    // The window for new entries closed with it: a breakout at 12:55 is refused.
    const late = breakoutDay('MSFT', MON, 770);
    late.forEach((b) => t.onBar(b));
    expect(t.strategy.lastDecision('MSFT')?.skipReason).toBe('entry_window_closed');
  });

  it('does not send a second sell while one is working', () => {
    const t = entered();
    const sellOpen = jest.spyOn(OrderStateManager.prototype, 'getOpenOrdersByStrategy')
      .mockReturnValue([{ symbol: 'AAPL', side: 'sell' } as any]);
    expect(t.onBar(bar('AAPL', MON, OPEN + 6, 11, 10, 10.1))).toBeNull();
    sellOpen.mockRestore();
  });

  it('forgets the trade once the position is flat', () => {
    const t = entered();
    t.onBar(bar('AAPL', MON, OPEN + 6, 11, 10, 10.1));
    t.fill('AAPL', -10, 10.1, at(MON, OPEN + 7));
    t.onBar(bar('AAPL', MON, OPEN + 7, 10.1, 10.1, 10.1));
    expect(t.strategy.tradeViews()).toEqual([]);
    expect(t.strategy.heldSymbols()).toEqual([]);
  });
});

describe('daily halt (account.daily_halt_pct = 1%)', () => {
  it('trips at a 1% fall from the session start, exits positions, blocks entries, resets next session', () => {
    const t = entered({}, 5000); // 5,000 x 11 = 55,000 of a 100,000 book
    expect(t.strategy.haltView()).toMatchObject({ sessionDate: MON, startEquity: 100_000, halted: false, haltPct: 0.01 });
    // 10.8 x 5,000 = 54,000: equity 99,000, a 1% fall; the stop (10.25) is not hit.
    expect(t.onBar(bar('AAPL', MON, OPEN + 6, 10.9, 10.8, 10.8))).toMatchObject({ meta: { exitReason: 'daily_halt' } });
    expect(t.strategy.haltView().halted).toBe(true);
    expect(t.strategy.haltView().dayPnl).toBeCloseTo(-1000, 6);
    expect(t.strategy.haltView().dayPnlPct).toBeCloseTo(-0.01, 10);

    breakoutDay('MSFT', MON, OPEN + 10).forEach((b) => t.onBar(b));
    expect(t.strategy.lastDecision('MSFT')?.skipReason).toBe('daily_halt');

    t.fill('AAPL', -5000, 10.8, at(MON, OPEN + 7));
    const next = breakoutDay('MSFT', TUE);
    next.slice(0, 5).forEach((b) => t.onBar(b));
    expect(t.onBar(next[5])).toMatchObject({ direction: 'long', symbol: 'MSFT' });
    expect(t.strategy.haltView()).toMatchObject({ sessionDate: TUE, halted: false });
  });
});

describe('live hooks and flatness', () => {
  it('the session guard gate blocks entries with its own reason', () => {
    const t = setup();
    t.strategy.setSizer(() => 10);
    t.strategy.setEntryGate(() => 'session_guard');
    expect(breakoutDay('AAPL', MON).map(t.onBar).every((s) => s === null)).toBe(true);
    expect(t.strategy.lastDecision('AAPL')?.skipReason).toBe('session_guard');
    t.strategy.setEntryGate(null);
    expect(t.onBar(bar('AAPL', MON, OPEN + 6, 12, 11, 12))).toMatchObject({ direction: 'long' });
  });

  it("another strategy's position in the shared book does not stop a weekly config switch", () => {
    const t = setup();
    t.otherFill('SPY', 10, 400, at(MON, OPEN));
    t.onBar(bar('AAPL', MON, OPEN, 10, 10, 10));
    t.strategy.submitArtifact(artifact('run-B'));
    t.onBar(bar('AAPL', MON, OPEN + 1, 10, 10, 10));
    expect(t.strategy.activeWeeklyConfig?.run_id).toBe('run-B');
  });

  it("never touches another strategy's long in a momentum symbol: no exit, no adoption, no halt", () => {
    const t = setup();
    t.strategy.setSizer(() => 10);
    // Pairs holds 5,000 AAPL bought at 11 in the same account.
    t.otherFill('AAPL', 5000, 11, at(MON, OPEN));
    // AAPL collapses: the account loses 5,000 (5% of the book), far past the 1% halt and any stop.
    for (let m = OPEN; m < OPEN + 70; m++) expect(t.onBar(bar('AAPL', MON, m, 10, 10, 10))).toBeNull();
    expect(t.strategy.tradeViews()).toEqual([]);
    expect(t.strategy.heldSymbols()).toEqual([]);
    expect(t.strategy.haltView()).toMatchObject({ halted: false, dayPnl: 0 });
    // And its own entries still work in that symbol, sized as if flat.
    const day = breakoutDay('AAPL', TUE);
    day.slice(0, 5).forEach((b) => t.onBar(b));
    expect(t.onBar(day[5])).toMatchObject({ direction: 'long', qty: 10 });
  });

  it("exits only its own shares when another strategy holds the same symbol", () => {
    const t = entered();
    t.otherFill('AAPL', 300, 11, at(MON, OPEN + 5) + 40_000);
    expect(t.onBar(bar('AAPL', MON, OPEN + 6, 11, 10.2, 10.3))).toMatchObject({
      direction: 'close_long', qty: 10, meta: { exitReason: 'initial_stop' },
    });
  });

  it('a restored position of this run is held to the session exit when no weekly config is in force', () => {
    const t = setup({}, null);
    t.strategy.seedBook([{ symbol: 'AAPL', qty: 7, avgEntryPrice: 10 }], t.orderState);
    expect(t.strategy.heldSymbols()).toEqual(['AAPL']);
    expect(t.onBar(bar('AAPL', MON, OPEN + 1, 10, 5, 5))).toBeNull(); // no stop without a plan
    expect(t.strategy.tradeViews()[0]).toMatchObject({ qty: 7, adopted: true, stopPrice: null, exitDueAt: null });
    expect(t.onBar(bar('AAPL', MON, 954, 10, 10, 10))).toMatchObject({
      direction: 'close_long', qty: 7, meta: { exitReason: 'session_exit', adopted: true },
    });
  });

  it('seeding does not double count fills already in the order book', () => {
    const t = setup();
    t.fill('AAPL', 10, 11, at(MON, OPEN));
    // RunBooks restored the same 10 shares from the persisted fills.
    t.strategy.seedBook([{ symbol: 'AAPL', qty: 10, avgEntryPrice: 11 }], t.orderState);
    t.onBar(bar('AAPL', MON, OPEN + 1, 11, 11, 11));
    expect(t.strategy.tradeViews()[0].qty).toBe(10);
  });

  it('keeps a symbol with a resting order of its own in heldSymbols until the order closes', () => {
    const t = setup();
    t.strategy.setSizer(() => 10);
    const day = breakoutDay('AAPL', MON);
    day.slice(0, 5).forEach((b) => t.onBar(b));
    expect(t.onBar(day[5])).toMatchObject({ direction: 'long' });
    t.orderState.addOrder({
      id: 'rest', intentId: 'ir', strategyId: 'bm-1', symbol: 'AAPL', side: 'buy', qty: 10, filledQty: 0, orderType: 'limit',
      timeInForce: 'day', status: 'acknowledged', submittedAt: day[5].ts, updatedAt: day[5].ts, fills: [],
    } as Order);
    t.onBar(bar('AAPL', MON, OPEN + 6, 11, 11, 11));
    t.onBar(bar('AAPL', MON, OPEN + 7, 11, 11, 11));
    expect(t.strategy.heldSymbols()).toEqual(['AAPL']);
    t.orderState.markCanceled('rest');
    t.onBar(bar('AAPL', MON, OPEN + 8, 11, 11, 11));
    expect(t.strategy.heldSymbols()).toEqual([]);
  });

  it('exposes the artifact universe (restricted to listed symbols) and the held symbols', () => {
    const all = new BreakoutMomentumStrategy(createBreakoutMomentumConfig({ weeklyConfigArtifact: artifact() }));
    expect(all.artifactUniverse()!.map((u) => u.symbol)).toEqual(['AAPL', 'MSFT', 'NVDA']);
    const some = new BreakoutMomentumStrategy(createBreakoutMomentumConfig({ symbols: ['NVDA', 'TSLA'], weeklyConfigArtifact: artifact() }));
    expect(some.artifactUniverse()!.map((u) => u.symbol)).toEqual(['NVDA']);
    expect(new BreakoutMomentumStrategy(createBreakoutMomentumConfig()).artifactUniverse()).toBeNull();
    const t = entered();
    expect(t.strategy.heldSymbols()).toEqual(['AAPL']);
  });
});
