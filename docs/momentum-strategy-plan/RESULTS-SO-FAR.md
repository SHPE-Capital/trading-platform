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

**What the chart shows.** This is a **30-symbol smoke run on real data** (HPG job 53564338),
the only backtest that has finished. With zero cost the four configs are roughly flat in the
development period (−0.2% to +5.2% over three years) and slightly positive in the holdout (+4.3%
to +9.8% over two years). Every config loses money from 2 bps upward, and losses grow almost
linearly with cost (about −35% to −52% at 10 bps). The Sharpe ratios at 0 bps are small and
noisy (development 0.1 to 1.2, holdout 1.1 to 2.1).

**What it does not show.** 30 symbols is too few to say anything about the strategy. The zero
cost line is a theoretical upper bound, not an expectation. The universe is today's survivors,
and the holdout is a single read. Treat the picture as evidence that the pipeline works and
that the strategy's result will hinge on the execution-cost model, not as a performance claim.

**In progress.** Runs on 300 symbols (job 53565083) and on all 1,504 symbols (job 53564505)
were still building data when this was written. The build re-reads each monthly file once per
week, so it is I/O-bound. Pending: replace it with a per-month reader.

## Defects found along the way

1. **SIGBUS on `/blue`.** The cause is not only memory-mapped `.npy` files. A minimal 8 GB
   memory-map test passed on `/blue` and local disk, while a SQLite `SELECT … WHERE` on a
   `/blue` file crashed 6 of 6 times (the same query without `WHERE` worked). The node-local
   run root avoids it. Unresolved; see the TODO in `README.md`.
2. **Ticker `NA` breaks the master.** `pd.read_csv` reads the ticker `NA` as a missing value, so
   the offline master validator rejects the whole archive and the benchmark fails at start-up.
   Patched on the HPG copy with `keep_default_na=False` (`rm9_market.py` lines 182 and 188).
   **Not yet in the repository; Christopher owns those files and needs to apply it.**
3. The old store uses a SQLite manifest, not the JSON manifest `DataStore` expects. The
   exploratory runner builds a read-only view for it.

## What is left

Benchmark result, the resume design for a multi-job full run (the run root has to live on
node-local disk), the full run and `verify`, the cost-contract review requested in Christopher's
handoff, the platform parity check, a dated instrument master, and PR #4's state (needs
`gh auth login`). Estimated 3–4 days, mostly the full run.

## Files

- `figures/make_figures.py` regenerates both figures (numbers are embedded from job 53564338).
- `hpg/` holds the sbatch scripts used for the audit, benchmark, backtest and diagnostic jobs.
- Exploratory code lives on research-python branch `exp-backtest` (commits `acf9fe6` and later,
  not pushed): `scripts/momentum/explore_backtest.py`, `src/shpe_research/data/panel_clean.py`.
