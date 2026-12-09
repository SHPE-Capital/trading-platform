# Momentum strategy: results so far (2026-11-30)

![Status](figures/status.png)

## What exists and what it proves

**RM9 engineering pipeline (the frozen protocol, run on UF HiPerGator).**
Full-data staging finished: 522 weekly chunks sealed, 25 GB, 23.4 h. The deep audit passed in
11 minutes. The demo and pilot pass with reproducible digests (pilot `8e262f9f…`, `verify --deep`
PASS). **None of this is performance evidence.** The full benchmark is running; the full run
(up to 48 h of compute) has not started, so there is no full-study result yet.

**Data caveats that must be stated with any RM9 result.**
- The instrument master is the approximate present-day directory (`--approximate-master`), which
  is not survivorship-free.
- Coverage is thin in places: median 855 of 1,000 stocks per week, minimum 609, and 439 of 522
  weeks are below 1,000. The latest quote data is from 2016-11-10.

## Exploratory backtest (not RM9 evidence)

An engine-based backtest on the old raw 1-minute store (2020-09 to 2025-10), built to give
*some* performance numbers while RM9 runs. Design, fixed before any result was seen: four
configs (breakout+ema, +rvol, +vwap, +ema+rvol, mid-grid values), a fixed cost sweep of 0, 2,
5 and 10 bps per trade, a development period to 2023-06 and a holdout from 2023-07 read once.
Cleaning is point-in-time: impossible bars dropped, a prior-60-session liquidity filter
(median close ≥ $5, median dollar volume ≥ $10 M), and a split-jump screen on raw prices.
Weekly accounts reset and daily returns are chained. There is no benchmark.

![Cost sensitivity](figures/cost-sensitivity.png)

**What the chart shows.** This is the **300-symbol run on real data** (HPG job 53565083, 12 minutes;
the first 300 tickers alphabetically, so not a random sample). At 0 bps per trade the strategy
has a gross edge in all four configs:

| config | dev total (Sharpe) | holdout total (Sharpe) |
|---|---|---|
| breakout + ema | +50.3% (3.07) | +14.5% (1.17) |
| breakout + vwap | +33.9% (2.90) | +9.4% (1.04) |
| breakout + rvol | +21.7% (2.11) | +4.4% (0.45) |
| breakout + ema + rvol | +15.9% (1.65) | +6.0% (0.67) |

The edge is smaller in the holdout than in development, which is the usual direction. It does not
survive cost: at **2 bps per trade every config loses 33% to 53%**, and at 10 bps nearly everything
is lost (−94% to −98%). The strategy trades about 85 to 130 times a day (55k to 76k trades per
period), so even a very small per-trade cost compounds into a large loss. The break-even cost is
below 2 bps.

**What it does not show.** The 0 bps line is a theoretical upper bound, not an expectation. The
universe is today's survivors and the sample is alphabetical. The holdout is a single read. I have
not verified what `cost_bps` charges per trade (one side or round trip) or how it interacts with
the engine's built-in 0.20% entry limit markup, so the cost axis is indicative only. RM9 uses a
sampled-cost model, so these numbers do not predict RM9's result. The honest reading is: **there is a
raw signal, and the result will be decided by the execution-cost model.**

Every row of the run, plus equity-curve, drawdown and Sharpe charts, is in [BACKTEST-300-RESULTS.md](BACKTEST-300-RESULTS.md).

**In progress.** The run on all 1,504 symbols (job 53564505) was still building data after 24
minutes. The build re-reads each monthly file once per week and is I/O-bound. A per-month reader
would fix it.

## Defects found along the way

1. **SIGBUS on `/blue`.** The cause is not only memory-mapped `.npy` files. A minimal 8 GB
   memory-map test passed on `/blue` and local disk, while a SQLite `SELECT … WHERE` on a
   `/blue` file crashed 6 of 6 times (the same query without `WHERE` worked). The node-local
   run root avoids it. Unresolved; see the TODO in `README.md`.
2. **Ticker `NA` breaks the master.** `pd.read_csv` reads the ticker `NA` as a missing value, so
   the offline master validator rejects the whole archive and the benchmark fails at start-up.
   Patched on the HPG copy with `keep_default_na=False` (`rm9_market.py` lines 182 and 188).
   **Not yet in the repository; Christopher owns those files and needs to apply it.**
3. **The full benchmark returns `NO_FIT`** (job 53565578, 8 CPUs, 48 GB). The frozen protocol allows
   10% of the 48 h cap (17,280 s) for cold-feature compile overhead; the benchmark estimates
   47,627 s (13.2 h) because the compile is timed against the archive on Lustre. All other limits
   pass (search and weekly time, RAM, 38.7 GB of prepared arrays against 1.6 TB free). A retry with
   the archive copied to node-local disk (job 53567321, copy verified by checksum) is running. If it
   still does not fit, the options are more workers for the compile or a decision from Christopher
   about the reserve fraction; I will not change a frozen parameter myself.
4. The old store uses a SQLite manifest, not the JSON manifest `DataStore` expects. The
   exploratory runner builds a read-only view for it.

## What is left

A benchmark that fits (see defect 3), the resume design for a multi-job full run (the run root has to live on
node-local disk), the full run and `verify`, the cost-contract review requested in Christopher's
handoff, the platform parity check, a dated instrument master, and PR #4's state (needs
`gh auth login`). Estimated 3–4 days, mostly the full run.

## Files

- `figures/make_figures.py` regenerates both figures (reads `figures/report-300-symbols.json`, from job 53565083).
- `hpg/` holds the sbatch scripts used for the audit, benchmark, backtest and diagnostic jobs.
- Exploratory code lives on research-python branch `exp-backtest` (commits `acf9fe6` and later,
  not pushed): `scripts/momentum/explore_backtest.py`, `src/shpe_research/data/panel_clean.py`.
