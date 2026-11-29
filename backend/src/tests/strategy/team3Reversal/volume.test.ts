/**
 * Tests for filters/volume.ts (Skip high-volume moves; useVolume / volumeMaxRatio).
 * Rule: block when this bar's volume > volumeMaxRatio x the mean volume of `history`.
 */

import { volumeAllows } from '../../../strategies/team3Reversal/filters/volume';
import { TEAM3_FILTERS } from '../../../strategies/team3Reversal/filters';
import { createTeam3ReversalConfig, validateTeam3ReversalConfig } from '../../../strategies/team3Reversal/team3ReversalConfig';
import { entryInput, fakeBar, fakeHistory } from './helpers';

const closes = [100, 100.1, 99.9, 100];

describe('volume filter', () => {
  it('blocks a bar whose volume is more than volumeMaxRatio times the recent average', () => {
    const input = entryInput({ history: fakeHistory(closes, 1_000), bar: fakeBar(0, 101, 3_001), config: { volumeMaxRatio: 3 } });
    expect(volumeAllows(input)).toBe(false);
  });

  it('allows a bar at exactly volumeMaxRatio times the average (the limit is inclusive)', () => {
    const input = entryInput({ history: fakeHistory(closes, 1_000), bar: fakeBar(0, 101, 3_000), config: { volumeMaxRatio: 3 } });
    expect(volumeAllows(input)).toBe(true);
  });

  it('allows a bar with normal volume', () => {
    const input = entryInput({ history: fakeHistory(closes, 1_000), bar: fakeBar(0, 101, 1_200), config: { volumeMaxRatio: 3 } });
    expect(volumeAllows(input)).toBe(true);
  });

  it('uses the mean of the earlier bars, not the last one', () => {
    const history = [...fakeHistory([100, 100.1, 99.9], 500), fakeBar(-1, 100, 4_000)];   // mean = 1,375
    const ok = entryInput({ history, bar: fakeBar(0, 101, 4_100), config: { volumeMaxRatio: 3 } });
    const blocked = entryInput({ history, bar: fakeBar(0, 101, 4_200), config: { volumeMaxRatio: 3 } });
    expect(volumeAllows(ok)).toBe(true);
    expect(volumeAllows(blocked)).toBe(false);
  });

  it('blocks when the earlier bars traded nothing but this one did (the ratio is unbounded)', () => {
    const input = entryInput({ history: fakeHistory(closes, 0), bar: fakeBar(0, 101, 10), config: { volumeMaxRatio: 3 } });
    expect(volumeAllows(input)).toBe(false);
  });

  it('allows when there is no history to compare with (nothing says the volume is high)', () => {
    const input = { ...entryInput({ history: fakeHistory(closes), bar: fakeBar(0, 101, 50_000) }), history: [] };
    expect(volumeAllows(input)).toBe(true);
  });

  it('is registered as done, so validation accepts useVolume', () => {
    expect(TEAM3_FILTERS.entry.find((f) => f.name === 'volume')?.status).toBe('done');
    expect(() => validateTeam3ReversalConfig(createTeam3ReversalConfig({ useVolume: true }))).not.toThrow();
  });
});
