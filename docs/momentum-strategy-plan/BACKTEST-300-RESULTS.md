# 300-symbol exploratory backtest: full results

**EXPLORATORY. Not RM9 evidence and outside RM9's frozen protocol.** Run on UF HiPerGator, job 53565083
(12 min 13 s, 4 CPUs, node-local working directory). Code: research-python branch `exp-backtest`
(`scripts/momentum/explore_backtest.py`, `src/shpe_research/data/panel_clean.py`). Raw machine-readable
output: `figures/report-300-symbols.json`.

## Setup

- **Data:** old raw (unadjusted) 1-minute SIP bars, 2020-09-01 to 2025-10-31. 300 symbols: the first 300
  alphabetically of the 1,504 that have full monthly coverage. 1,299 sessions in 270 weekly chunks. Survivorship bias is present (today's symbols).
- **Cleaning (point-in-time):** impossible bars dropped (0 found); a symbol is eligible on a session
  only if its median close over the previous 60 sessions is at least $5 and its median dollar volume is
  at least $10 M (at least 45 prior observations); sessions within 20 sessions after a split-like price jump
  are excluded. On average 210 symbols were eligible per session, and
  1.67 per session were split-flagged
  (2,172 symbol-sessions in total).
- **Configs, declared before any result was seen (mid-grid values of the Appendix A domain):**
  - `breakout+ema` (id `ee6583226883f977`): breakout n=20, b=0.10; ema fast=8, slow=35, d=0.10
  - `breakout+rvol` (id `f0dd455dbbd854ef`): breakout n=20, b=0.10; rvol w=5, v=1.5
  - `breakout+vwap` (id `7970681a3c0aaf64`): breakout n=20, b=0.10; vwap e=2
  - `breakout+ema+rvol` (id `20552ca759614ad9`): breakout n=20, b=0.10; ema fast=8, slow=35, d=0.10; rvol w=5, v=1.5
- **Costs:** a fixed sweep of 0, 2, 5 and 10 bps per trade (`cost_bps` in the engine's account config). 0 bps is a
  theoretical upper bound.
- **Account:** the engine's default account rules (100,000 starting cash, up to 10 positions, 8% per stock,
  ATR exits). The account resets every week; daily returns are chained across weeks.
- **Periods:** development 2020-09 to 2023-06 (654 trading days after the first 12 warm-up weeks); holdout
  2023-07-03 to 2025-10 (587 days), read once after the configs and costs were fixed.

## Results

Total return compounds the chained daily returns over the period. CAGR, volatility and Sharpe are annualized
with 252 days. Max drawdown is on the chained equity curve. Trades is the count over the period.

| config | cost bps | period | days | trades | total return | CAGR | ann. vol | Sharpe | max drawdown |
|---|---|---|---|---|---|---|---|---|---|
| breakout+ema | 0 | dev | 654 | 76,306 | 50.3% | 17.0% | 5.2% | 3.07 | -2.6% |
| breakout+ema | 0 | holdout | 587 | 74,711 | 14.5% | 6.0% | 5.1% | 1.17 | -7.8% |
| breakout+ema | 2 | dev | 654 | 76,306 | -38.6% | -17.1% | 5.2% | -3.61 | -40.0% |
| breakout+ema | 2 | holdout | 587 | 74,556 | -52.5% | -27.3% | 5.0% | -6.31 | -53.0% |
| breakout+ema | 5 | dev | 654 | 76,104 | -84.0% | -50.6% | 5.2% | -13.58 | -84.1% |
| breakout+ema | 5 | holdout | 587 | 74,208 | -87.2% | -58.6% | 5.0% | -17.63 | -87.2% |
| breakout+ema | 10 | dev | 654 | 73,911 | -98.1% | -78.4% | 4.9% | -31.26 | -98.1% |
| breakout+ema | 10 | holdout | 587 | 71,184 | -98.4% | -83.0% | 4.6% | -38.05 | -98.4% |
| breakout+rvol | 0 | dev | 654 | 72,737 | 21.7% | 7.9% | 3.6% | 2.11 | -5.1% |
| breakout+rvol | 0 | holdout | 587 | 72,228 | 4.4% | 1.9% | 4.4% | 0.45 | -6.7% |
| breakout+rvol | 2 | dev | 654 | 72,737 | -36.8% | -16.2% | 3.6% | -4.86 | -37.5% |
| breakout+rvol | 2 | holdout | 587 | 72,208 | -45.7% | -23.1% | 4.3% | -6.04 | -45.7% |
| breakout+rvol | 5 | dev | 654 | 72,737 | -76.3% | -42.6% | 3.7% | -15.18 | -76.3% |
| breakout+rvol | 5 | holdout | 587 | 72,099 | -79.7% | -49.6% | 4.3% | -15.72 | -79.7% |
| breakout+rvol | 10 | dev | 654 | 72,603 | -95.4% | -69.4% | 3.8% | -31.28 | -95.4% |
| breakout+rvol | 10 | holdout | 587 | 71,482 | -96.0% | -74.9% | 4.4% | -31.20 | -96.0% |
| breakout+vwap | 0 | dev | 654 | 55,874 | 33.9% | 11.9% | 3.9% | 2.90 | -2.6% |
| breakout+vwap | 0 | holdout | 587 | 55,506 | 9.4% | 3.9% | 3.8% | 1.04 | -9.0% |
| breakout+vwap | 2 | dev | 654 | 55,874 | -33.2% | -14.4% | 4.0% | -3.90 | -34.6% |
| breakout+vwap | 2 | holdout | 587 | 55,497 | -45.3% | -22.8% | 3.8% | -6.79 | -46.0% |
| breakout+vwap | 5 | dev | 654 | 55,874 | -76.5% | -42.7% | 4.1% | -13.73 | -76.7% |
| breakout+vwap | 5 | holdout | 587 | 55,476 | -80.7% | -50.6% | 3.9% | -18.13 | -80.7% |
| breakout+vwap | 10 | dev | 654 | 55,646 | -95.8% | -70.6% | 4.2% | -28.92 | -95.8% |
| breakout+vwap | 10 | holdout | 587 | 54,939 | -96.5% | -76.4% | 4.0% | -35.65 | -96.5% |
| breakout+ema+rvol | 0 | dev | 654 | 57,337 | 15.9% | 5.9% | 3.5% | 1.65 | -4.4% |
| breakout+ema+rvol | 0 | holdout | 587 | 56,778 | 6.0% | 2.5% | 3.8% | 0.67 | -5.7% |
| breakout+ema+rvol | 2 | dev | 654 | 57,337 | -35.1% | -15.3% | 3.5% | -4.78 | -35.7% |
| breakout+ema+rvol | 2 | holdout | 587 | 56,754 | -40.5% | -20.0% | 3.8% | -5.84 | -40.5% |
| breakout+ema+rvol | 5 | dev | 654 | 57,337 | -72.8% | -39.5% | 3.5% | -14.35 | -72.8% |
| breakout+ema+rvol | 5 | holdout | 587 | 56,749 | -75.0% | -44.8% | 3.8% | -15.58 | -75.0% |
| breakout+ema+rvol | 10 | dev | 654 | 57,291 | -93.6% | -65.4% | 3.6% | -29.25 | -93.6% |
| breakout+ema+rvol | 10 | holdout | 587 | 56,503 | -94.1% | -70.3% | 4.0% | -30.57 | -94.1% |

## Summary by cost level

Total return, development / holdout.

| config | 0 bps | 2 bps | 5 bps | 10 bps |
|---|---|---|---|---|
| breakout+ema | 50.3% / 14.5% | -38.6% / -52.5% | -84.0% / -87.2% | -98.1% / -98.4% |
| breakout+rvol | 21.7% / 4.4% | -36.8% / -45.7% | -76.3% / -79.7% | -95.4% / -96.0% |
| breakout+vwap | 33.9% / 9.4% | -33.2% / -45.3% | -76.5% / -80.7% | -95.8% / -96.5% |
| breakout+ema+rvol | 15.9% / 6.0% | -35.1% / -40.5% | -72.8% / -75.0% | -93.6% / -94.1% |

Trades per trading day (average over the period, at 0 bps):

| config | development | holdout |
|---|---|---|
| breakout+ema | 117 | 127 |
| breakout+rvol | 111 | 123 |
| breakout+vwap | 85 | 95 |
| breakout+ema+rvol | 88 | 97 |

## Charts

![Equity curves](figures/equity-curves.png)

At 0 bps the curves rise steadily through 2023, then flatten from mid-2024 and dip in 2025 before a
late-2025 recovery. At 2 bps all four curves fall almost in a straight line, from 1.00 to about 0.29 to 0.39 by the end
of October 2025, so the loss comes from trading frequency, not from a bad stretch.

![Drawdown at 0 bps](figures/drawdown.png)

Gross drawdowns stay small until 2022 (about 5%) and are deepest in the 2025 dip (breakout + vwap about 9%,
breakout + ema about 8%). A cost-free curve this smooth is part of why the edge looks attractive, and part of why
the cost result matters.

![Sharpe ratio, development vs holdout](figures/sharpe-dev-vs-holdout.png)

Every config's Sharpe falls by more than half from development to holdout, which is the usual sign that
part of the development result was fitted to that period, even with only four configs.

Regenerate with `figures/make_performance_figures.py` (reads `figures/weekly-results-300-symbols.json` and
`figures/report-300-symbols.json`, both from job 53565083).

## Reading the results

- **There is a gross edge.** At 0 bps all four configs are profitable in development (+15.9% to +50.3%, Sharpe 1.65
  to 3.07) and in the holdout (+4.4% to +14.5%, Sharpe 0.45 to 1.17). The edge shrinks from development to
  holdout in every config. Breakout + ema is the strongest in both periods.
- **Cost removes it.** At 2 bps every config loses 33% to 53% over a period; at 5 bps 73% to 87%; at 10 bps 94% to
  98%. The strategy trades about 85 to 130 times per day, so the break-even cost is below 2 bps.
- **Volatility is low** (3.5% to 5.2% annualized at 0 bps), because exposure is capped and positions are short.

## Limits of this evidence

- 300 symbols, the first alphabetically, not a random sample; survivorship bias; raw prices with only a
  split-jump screen (a real adjusted series is not available in the old store).
- I have not verified whether `cost_bps` is charged per side or per round trip, or how it interacts with the
  engine's built-in 0.20% entry limit markup, so the cost axis is indicative. RM9 uses a sampled-cost fill
  model instead, so these numbers do not predict RM9's result.
- Weekly account resets mean there is no compounding of position size across weeks; chained returns are an
  approximation of a continuously run account.
- The holdout is one read of one period; no confidence intervals or multiple-testing correction are included.
- The 1,504-symbol run (job 53564505) has not finished, so only the 300-symbol subset is reported.
