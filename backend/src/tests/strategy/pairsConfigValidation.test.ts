jest.mock('../../config/env', () => ({ env: {} }));

import { createPairsConfig, validatePairsConfig } from '../../strategies/pairs/pairsConfig';
import { configProblem, STRATEGY_FACTORY } from '../../config/strategyDefaults';

describe('validatePairsConfig: maxHoldingTimeMs', () => {
  it('accepts the default and the bounds', () => {
    expect(() => validatePairsConfig(createPairsConfig('A', 'B'))).not.toThrow();
    expect(() => validatePairsConfig({ maxHoldingTimeMs: 60_000 })).not.toThrow();
    expect(() => validatePairsConfig({ maxHoldingTimeMs: 527_040 * 60_000 })).not.toThrow();
  });

  it.each([NaN, Infinity, 0, -1, 59_999, 1.5, undefined as unknown as number])('rejects %p', (v) => {
    expect(() => validatePairsConfig({ maxHoldingTimeMs: v })).toThrow(/maxHoldingTimeMs/);
  });

  it('rejects a value over one year and says it is milliseconds', () => {
    expect(() => validatePairsConfig({ maxHoldingTimeMs: 527_040 * 60_000 + 1 })).toThrow(/milliseconds/);
  });

  it('is reported at save time through configProblem', () => {
    expect(configProblem('pairs_trading', { leg1Symbol: 'A', leg2Symbol: 'B', maxHoldingTimeMs: NaN })).toMatch(/maxHoldingTimeMs/);
    expect(configProblem('pairs_trading', { leg1Symbol: 'A', leg2Symbol: 'B' })).toBeNull();
  });

  it('does not constrain other strategies', () => {
    expect(configProblem('beginner_reversal', { maxHoldingTimeMs: NaN })).toBeNull();
  });
});

describe('pairs_trading catalog: symbols must match the legs', () => {
  const problem = (config: Record<string, unknown>) => configProblem('pairs_trading', config);

  it('accepts symbols equal to [leg1Symbol, leg2Symbol], or omitted, or legs taken from symbols', () => {
    expect(problem({ leg1Symbol: 'XOM', leg2Symbol: 'CVX', symbols: ['XOM', 'CVX'] })).toBeNull();
    expect(problem({ leg1Symbol: 'XOM', leg2Symbol: 'CVX' })).toBeNull();
    expect(problem({ symbols: ['XOM', 'CVX'] })).toBeNull();
  });

  it.each([
    [['SPY', 'QQQ']],
    [['CVX', 'XOM']],
    [['XOM']],
    [['XOM', 'CVX', 'SPY']],
    ['XOM,CVX'],
  ])('rejects legs XOM/CVX with symbols %p', (symbols) => {
    expect(problem({ leg1Symbol: 'XOM', leg2Symbol: 'CVX', symbols })).toMatch(/symbols must be \[leg1Symbol, leg2Symbol\]/);
  });

  it('refuses to build a strategy whose symbols disagree with its legs', () => {
    const create = STRATEGY_FACTORY.pairs_trading;
    expect(() => create({ leg1Symbol: 'XOM', leg2Symbol: 'CVX', symbols: ['SPY', 'QQQ'] })).toThrow(/symbols must be/);
    expect(create({ leg1Symbol: 'XOM', leg2Symbol: 'CVX', symbols: ['XOM', 'CVX'] }).config.symbols).toEqual(['XOM', 'CVX']);
  });
});
