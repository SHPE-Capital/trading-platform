jest.mock('../../config/env', () => ({
  env: { maxPositionSizeUsd: 1_000_000, maxNotionalExposureUsd: 10_000_000, orderCooldownMs: 0 },
}));

import { RiskEngine } from '../../core/risk/riskEngine';
import type { OrderIntent } from '../../types/orders';
import type { PortfolioRiskView } from '../../types/portfolio';

const base = { gapBufferBps: 0, spreadBufferBps: 0, orderCooldownMs: 0, staleQuoteThresholdMs: 0, maxIntradayDrawdownPct: undefined };

function intent(side: 'buy' | 'sell', qty = 1, symbol = 'SPY'): OrderIntent {
  return { id: 'i', strategyId: 's', symbol, side, qty, orderType: 'market', timeInForce: 'day', ts: 0 };
}
/** A portfolio view; `held` gives signed share positions by symbol. */
const pf = (equity: number, held: Record<string, number> = {}): PortfolioRiskView => ({
  equity, cash: equity, initialCapital: 100_000,
  positions: Object.entries(held).map(([symbol, qty]) => ({
    id: symbol, symbol, qty, avgEntryPrice: 100, currentPrice: 100, marketValue: qty * 100, unrealizedPnl: 0,
    unrealizedPnlPct: 0, realizedPnl: 0, costBasis: qty * 100, openedAt: 0, updatedAt: 0,
  })) as PortfolioRiskView['positions'],
});

describe('RiskEngine daily halt (dailyHaltPct)', () => {
  it('is inert when dailyHaltPct is unset', () => {
    const r = new RiskEngine({ ...base });
    r.check(intent('buy'), pf(100_000), 100);
    expect(r.check(intent('buy'), pf(50_000), 100).passed).toBe(true);
  });

  it('blocks buys at a 1% fall from session-start equity, still allows sells, and latches', () => {
    const r = new RiskEngine({ ...base, dailyHaltPct: 0.01 });
    expect(r.check(intent('buy'), pf(100_000), 100).passed).toBe(true); // sets session start
    expect(r.check(intent('buy'), pf(99_100), 100).passed).toBe(true); // 0.9%
    const hit = r.check(intent('buy'), pf(99_000), 100); // 1.0%
    expect(hit.passed).toBe(false);
    expect(hit.failedCheck).toBe('DAILY_HALT');
    expect(r.check(intent('sell'), pf(99_000), 100).failedCheck).not.toBe('DAILY_HALT');
    expect(r.isKillSwitchActive()).toBe(false);
    // equity recovering does not re-open entries within the session
    expect(r.check(intent('buy'), pf(100_000), 100).failedCheck).toBe('DAILY_HALT');
  });

  it('after the halt, still lets a buy cover an existing short, but not one that flips to long or buys another symbol', () => {
    const r = new RiskEngine({ ...base, dailyHaltPct: 0.01 });
    r.check(intent('buy'), pf(100_000), 100);
    expect(r.check(intent('buy'), pf(98_000), 100).failedCheck).toBe('DAILY_HALT');   // trips
    const short = { SPY: -5 };
    expect(r.check(intent('buy', 5), pf(98_000, short), 100).failedCheck).not.toBe('DAILY_HALT');  // full cover
    expect(r.check(intent('buy', 2), pf(98_000, short), 100).failedCheck).not.toBe('DAILY_HALT');  // partial cover
    expect(r.check(intent('buy', 6), pf(98_000, short), 100).failedCheck).toBe('DAILY_HALT');      // would flip long
    expect(r.check(intent('buy', 1, 'QQQ'), pf(98_000, short), 100).failedCheck).toBe('DAILY_HALT'); // new long elsewhere
    expect(r.check(intent('buy', 1), pf(98_000, { SPY: 5 }), 100).failedCheck).toBe('DAILY_HALT');  // adding to a long
  });

  it('resetSession clears the latch', () => {
    const r = new RiskEngine({ ...base, dailyHaltPct: 0.01 });
    r.check(intent('buy'), pf(100_000), 100);
    r.check(intent('buy'), pf(98_000), 100);
    r.resetSession();
    expect(r.check(intent('buy'), pf(98_000), 100).passed).toBe(true);
  });
});
