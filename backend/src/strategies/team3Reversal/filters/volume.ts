/**
 * strategies/team3Reversal/filters/volume.ts
 *
 * Filter: Skip high-volume moves.   Switch: useVolume   Knob: volumeMaxRatio (plus lookbackBars)
 * Status: done (docs/team3/components/volume.md). Spec: R1-liquidity.md, the one-liner.
 *
 * Idea in plain words: a move on very high volume is more often news, and
 * news moves tend to keep going instead of coming back. The evidence is
 * two-sided (R1: in large stocks high-volume moves can also reverse more), so
 * this is a hypothesis the ablation tests, with volumeMaxRatio pre-registered at 3.
 *
 * Rule:
 *   avg = mean volume of `history` (up to lookbackBars session bars before this bar)
 *   enter only if bar.volume <= volumeMaxRatio * avg.
 *   No history: allow (nothing to compare with; the session window already skips
 *   the first minutes). Earlier bars all zero volume while this bar traded: block
 *   (the ratio is unbounded).
 */

import { computeMean } from "../../../services/indicators";
import type { EntryFilter } from "./types";

export const volumeAllows: EntryFilter = ({ bar, history, config }) => {
  if (history.length === 0) return true;
  const avg = computeMean(history.map((b) => b.volume));
  return bar.volume <= config.volumeMaxRatio * avg;
};
