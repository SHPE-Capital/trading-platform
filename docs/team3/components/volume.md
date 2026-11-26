# Volume (skip high-volume moves)

**Type:** entry filter  ·  **File:** `filters/volume.ts`
**Switch:** `useVolume`  ·  **Knobs:** `volumeMaxRatio` = 3 (pre-registered, not tuned)  ·  **Status:** ablated, not kept (VERSION 9)

## Main idea
A move on very high volume is more often news, and news moves tend to keep going.

## Objective
- Removes / improves: fades of news-driven moves.
- Success looks like: net P&L ↑ on Momentum, mostly through fewer `stop` exits, under the keep rule (MASTER.md, Testing rules).

## How it works for us
- Hooks in at: entry filters, after vwapRegime and before relativeToSpy.
- Inputs it reads: `bar.volume`, and `history` (up to `lookbackBars` = 30 earlier session bars today).
- Missing data: no history means allow (nothing to compare against, and the session window skips the first 15 minutes anyway). Earlier bars all at zero volume while this bar traded means block (the ratio is unbounded).

## Math
Let v be this bar's volume and v̄ the mean volume of `history`. Enter only if v ≤ `volumeMaxRatio` · v̄.

## Source
R1-liquidity.md, candidate 2 (the one-liner). The evidence runs both ways:
- Campbell–Grossman–Wang (1993): high-volume moves in large stocks reverse *more*.
- Llorente et al. (2002): they continue where informed trading is heavy.

So this is a hypothesis, not a known effect.

## Tests
`backend/src/tests/strategy/team3Reversal/volume.test.ts`:
- blocks above the ratio and allows at it (the limit is inclusive);
- compares against the mean, not the last bar;
- blocks when earlier volume is zero and allows with no history;
- is registered `done`, so validation accepts the switch.

## Ablation rows
[VERSION 9 section](../ablation.md#version-9-local-runner-reproduction-forward-window-volume-filter-2026-11-26):
- **V4 + volume, Momentum:** +$145 over 32 days, share 0.86, but halves −0.72 / +9.79.
- **Core:** +$55, share 0.98, but halves −0.23 / +3.67.
- **L2 + volume:** one entry changed.
- **Verdict:** fails keep-rule test 4 (halves agree). Not kept.
