jest.mock('../../config/env', () => ({ env: {} }));

import { configProblem } from '../../config/strategyDefaults';
import { mcarrascoReversalManifest } from '../../strategies/mcarrasco_reversal/manifest';

describe('mcarrasco_reversal manifest validate', () => {
  const problem = (config: Record<string, unknown>) => configProblem('mcarrasco_reversal', config);

  it('accepts the defaults and a partial config filled from them', () => {
    expect(problem(mcarrascoReversalManifest.defaultConfig)).toBeNull();
    expect(problem({})).toBeNull();
    expect(problem({ symbols: ['SPY', 'AAPL'], maxPositionQty: 5 })).toBeNull();
  });

  it.each([0, -1, 1.5, NaN, Infinity, '2', null])('rejects maxPositionQty %p', (maxPositionQty) => {
    expect(problem({ maxPositionQty })).toMatch(/maxPositionQty must be a whole number >= 1/);
  });

  it.each([[[]], ['SPY'], [null]])('rejects symbols that are not a non-empty list: %p', (symbols) => {
    expect(problem({ symbols })).toMatch(/symbols must be a non-empty list/);
  });

  it('rejects blank and duplicate symbols', () => {
    expect(problem({ symbols: ['SPY', ' '] })).toMatch(/non-empty ticker/);
    expect(problem({ symbols: ['SPY', 42] })).toMatch(/non-empty ticker/);
    expect(problem({ symbols: ['SPY', 'SPY'] })).toMatch(/unique/);
  });
});
