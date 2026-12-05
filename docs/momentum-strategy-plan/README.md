# Intraday momentum: status and task board

Source: *Intraday Momentum Research and Implementation Guide*, design version 3. Section
numbers (§) refer to that guide. **Protocol freeze Nov 21 2026; presentation Nov 30 2026.**

The remaining work is split across **four teammates**. Each has one file with their task
packets (owned files, dependencies, "done when"):

| Teammate | Focus | Repo | Packets | Key date |
|---|---|---|---|---|
| **1 Data** | Real data into the calibrator: pull audit, panel build on HiPerGator, missing bars, identity, eligibility, weekly universe, market descriptors | research-python | [teammate-1-data.md](teammate-1-data.md) | universe schedule and descriptors on HPG by **Nov 20** |
| **2 Calibration** | Protocol config, corrected benchmark, real-data calibration and walk-forward, leakage tests, freeze, reserved run | research-python | [teammate-2-calibration.md](teammate-2-calibration.md) | freeze **Nov 21**, reserved run Nov 21 to 25 |
| **3 Evaluation** | Policy comparison report, search diagnostics, dashboard on real results, presentation | research-python, trading-platform frontend | [teammate-3-evaluation.md](teammate-3-evaluation.md) | report Nov 26, rehearsal **Nov 27** |
| **4 Platform** | Broker and bar-timing runs, research-to-platform artifact path, paper demo, platform cross-check | trading-platform | [teammate-4-platform.md](teammate-4-platform.md) | bar timing before **Nov 21**, demo by Nov 26 |

Every tunable number and the scope decisions are in [config-reference.md](config-reference.md).
Learned components (ranking, entry model, sizing) are after Nov 30: [later-ideas.md](later-ideas.md).

## Update 2026-11-28: RM9 pipeline supersedes the calibration packets

The Nov 19 handoff (research-python PR #4, merged into `integrate/all` on Nov 28) added a
self-contained weekly research pipeline, **RM9**, driven by `scripts/momentum/rm9.py`
(`probe`, `plan`, `stage`, `audit-data`, `benchmark`, `run`, `verify`, `ledger`,
`compare-ledgers`). It replaces the Teammate 1/2 packets that were still open (A2 to A5, A7,
0-G rest, real-data calibration) with one runner and a locked protocol: **1,000 stocks per
week, Nov 2016 to Nov 2026, 522 weeks, 405 forward weeks (last 52 primary), 48 h cumulative
compute cap**. Read `studies/momentum/rm9-weekly-calibration/` (research-python):
`LOCKED_RESEARCH_PROTOCOL.md`, `EXECUTION_RULE_AUDIT.md`, `JUAN_RUNBOOK.md`. The status
sections below are the Nov 18 snapshot and are kept for the platform side.

### Done (RM9, as of Nov 28)

- RM9 code, protocol (`protocol.json`) and tests merged into research-python `integrate/all`.
- HiPerGator: RM9 source copied to `/blue/dream_team/juancavallin/momentum/research-python-rm9`
  (old Nov 17 copy left untouched); conda env `/blue/dream_team/juancavallin/envs/rm9`
  built by `setup_rm9.sbatch`. 500 × 5 pull store from Nov 18 still in `momentum/store`.
- Remote access: SSH to `hpg` needs Duo every login (key-only login is refused). A shared
  WSL connection (`ControlPersist`) lets an operator or Claude run non-interactive commands.
- **RM9 demo passes on HPG** (job 53197383, 2 CPUs, 13 s): `demo` then `verify --mode demo
  --deep` both PASS, scientific digest `bb1bb8a4...`. It passed only with the run root and
  `NUMBA_CACHE_DIR` on **node-local `/tmp`** (`rm9_demo_local.sbatch` in the momentum dir).

### Known problem: run root AND Numba cache both on `/blue`

With both on `/blue/dream_team/...` the demo fails: `--workers 2` hung at 14 of 286 cells
(job 53195736), `--workers 1` died with `Bus error (core dumped)` (job 53197128), and a fresh
repeat hung again in the benchmark stage (job 53197762, main process idle, workers gone,
cancelled). Isolation runs, each demo with 2 workers:

| Run root | `NUMBA_CACHE_DIR` | Result |
|---|---|---|
| node-local `/tmp` | node-local `/tmp` | PASS (job 53197383) |
| `/blue` | node-local `/tmp` | PASS (job 53197681) |
| node-local `/tmp` | `/blue` | PASS (job 53197682) |
| `/blue` | `/blue` | hang / bus error (3 runs) |

**The Numba-cache theory was wrong.** The real pilot (job 53250808, run root on `/blue`, Numba
cache local) also died with SIGBUS (exit 0:7) in the `weekend` stage. The root cause is
almost certainly the **memory-mapped prepared arrays** under the run root (`prepared/`,
`open_memmap(..., "w+")` and `mmap_mode="r"` in `rm9_engine.py`) on `/blue`, which is Lustre.
The earlier passing `/blue`-root demos were luck. SQLite is not the issue (journal mode is
`DELETE`). Not yet proven by a minimal repro.

**Fix on a pushed branch (not yet run on HPG):** research-python branch `rm9/no-mmap` (from `integrate/all`, on origin; merged into the local `JC` branch, which is not pushed, and not yet on `main`) compiles weeks in RAM and writes them with `np.save`, loads with plain `np.load` (read-only), and `rm9.sbatch` now defaults a node-local `NUMBA_CACHE_DIR`. Rerun the demo and pilot with a `/blue` run root to confirm before trusting it for the full run.

**Working procedure:** put the run root on node-local disk for the job and copy it back to
`/blue` at the end (`momentum/rm9_pilot_local.sbatch`: benchmark, run and verify in one job,
`trap` copies results back even on failure; archive stays on `/blue`, read-only). Cost: no
durable mid-run checkpoint, so a long (multi-day) run needs a periodic copy-back or a fix in
the code (for example plain `np.load` instead of memory maps) before it is safe. The
`rm9.sbatch` template from the handoff assumes a durable root and will hit this.

### TODO before the full run: memory-mapped arrays on `/blue` (option 1, chosen 2026-11-29)

Do later; staging continues meanwhile. Keep the durable parts on `/blue` and move only the
derived, memory-mapped prepared arrays to node-local disk.

- [x] Minimal test run 2026-11-30 (job 53563307): an 8 GB `open_memmap` write plus a read-back
      passed on both `/blue` and node-local `/tmp`. A simple single-process memory map does **not**
      reproduce the SIGBUS, so the cause is still unproven (candidates: concurrent
      writers/readers, the `tmp` directory renamed while still mapped, a sparse file on Lustre
      under quota pressure). Node-local `/tmp` has 1.6 TB free, enough for all prepared weeks
      (about 300 MB per week, 522 weeks).
- [x] New evidence 2026-11-30: the exploratory-backtest runner crashed with SIGBUS 6 of 6 times,
      on node-local and `/blue` environments alike, inside a SQLite `SELECT ... WHERE` on
      `archive_manifest.sqlite` (on `/blue`), before any memory-mapped array existed. The same file read without
      the `WHERE` clause worked in every test. So SIGBUS on `/blue` is not only about `.npy`
      memory maps; SQLite reads of `/blue` files are a second suspect, and RM9 also reads SQLite
      there (`archive.sqlite3`, the archive manifest). Not yet resolved; the local run root
      avoids all of it.
- [x] Audit of the sealed full archive (job 53563306, 11 min, `--deep`): PASS, 522 weeks. Coverage
      warning for the write-up: median 855 of 1,000 stocks per week, minimum 609, 439 weeks short
      of 1,000; latest quote 2016-11-10 (`--approximate-master`, not survivorship-free).
- [x] `prepared/` is always `<root>/prepared` (`rm9.py:113`, `rm9_ops.py:224` and `:314`) and
      `compile_week` rebuilds a missing week, so a symlink `<root>/prepared -> /tmp/...` needs no
      code change. Catch: `verify --deep` reads every prepared week, so verify has to run on
      the same node and job, or the weeks are recompiled first.
- [ ] Decide between the symlink in the sbatch and a real `--prepared` option in `rm9_engine.py`
      (lines ~83 `open_memmap(..., "w+")`, ~182 `mmap_mode="r"`); the benchmark gives the
      recompile cost per week.
- [ ] Keep `archive.sqlite3` (committed decisions), manifests, `clock.json`, `progress*` and
      reports on `/blue`; prepared arrays are rebuildable, so a lost node only costs a rebuild.
- [ ] Update `scripts/momentum/hpg/rm9.sbatch`: set `NUMBA_CACHE_DIR` to node-local, create the
      local prepared directory, and point the run at it.
- [ ] Test: kill and resume a pilot run mid-way with the split layout; `verify --deep` must PASS
      with the same scientific digest as an uninterrupted run.
- [ ] Tell Christopher (owner of PR #4); the change is in his files.
- Fallbacks if option 1 is not feasible: plain `np.load`/`np.save` instead of memory maps, or a
  fully local run directory with periodic copy-back (weakest: loses work on a hard kill).

### Pending (RM9, in order)

1. ~~Run `demo` and `verify` on HPG~~ done (PASS). Use a node-local `NUMBA_CACHE_DIR` for
   every job; `rm9.sbatch` does not set one, so `export NUMBA_CACHE_DIR=/tmp/$USER-numba` before
   `sbatch --export=ALL` (untested with `rm9.sbatch` itself; the passing jobs used their own
   scripts that created the directory first).
2. **Pilot done 2026-11-28/29** (approximate master, 12 weeks, 9 stocks, 27 quote strata):
   `audit-data --deep` clean (9 stocks every week, no shortfall); benchmark READY (2 workers,
   18 initial + 2 per week); run complete (286 reference cells, 15 policy-week decisions, 5
   forward weeks); `verify --deep` PASS, digest `8e262f9f...`. Results in
   `momentum/rm9-pilot-local-53250875` (47 s on 4 CPUs). The first forward weeks were cash for
   all three policies; this is engineering evidence, not a market result, and platform parity
   is still pending. The original item text follows for the record. Real-data pilot: `probe`, `plan`, `stage --approximate-master`, `audit-data --deep`,
   `benchmark`, `run`, `verify` with `--mode pilot` (12 weeks, 9 stocks). Needs SIP keys on the
   staging machine only; compute jobs unset them.
3. Full archive: supply a dated instrument master (or accept `--approximate-master` and its
   survivorship caveat), `stage --mode full`, `audit-data --deep`. Check the `/blue` quota
   first (about 39 GB for prepared arrays alone, plus raw data). The 500 × 5 store is not the
   same scope as the 1,000 × 10 protocol.
4. `benchmark` on the same node class and request as the run; wait for READY.
5. `run` (resubmit after each PAUSED exit 75), then `verify --deep`; read `report.json`.
6. Platform parity: `ledger --week 117` vs an independent platform replay, then
   `compare-ledgers` (trading-platform adapter and `platform-costs.json` sidecar).
7. ~~Merge research-python `integrate/all` into `main`~~: done via PR #5. Still to push: the local `JC` branch (`rm9/no-mmap` and `exp-backtest` merged on top), then merge it into `main`.
8. Platform side still open: P2-1 and P2-7 never run against Alpaca, and the end-to-end paper
   demo. The runtime wiring is done (Dec 5, strategy VERSION 2; see "Platform wiring" below). The artifact upload script now exists (`npm --prefix backend run momentum:upload`, see `docs/guides/live-paper-trading.md`); it has not been run against a deployed API.

Status below is as of Nov 18.

## Status (2026-11-18)

### Running now

- **HiPerGator:** the 500 × 5 pull over the 1,500-ticker interim pool (`mo-pull-500x5`,
  store at `/blue/dream_team/$USER/momentum/store`) **finished on Nov 18**. It is not audited
  yet and no panel has been built from it. No other jobs are queued.
- Nothing else runs: no calibration, no paper runtime.

### Built

Task IDs are the original packet IDs (0-A … P3-3); their full text is in git history
(`docs/momentum-strategy-plan/momentum-tasks-*.md` before 2026-11-18).

| Area | Done | Where | Known gaps |
|---|---|---|---|
| Contracts | 0-A weekly artifact schema, 0-B grid (69,732 configs), 0-C account types and `calibration/` layer, 0-D golden format, 0-E T1 merged (Nov 17) | research-python `contracts/`, `strategies/momentum/breakout/grid.py`, `trade/account_types.py` | 0-B subset rule is **inferred** (Appendix A not in the repo); ADR 0013 is still *Proposed* |
| Protocol config (0-G) | Sections for weights, score, search, surrogate, validation, acceptance, cache, compute, walk-forward | `config/momentum.py`, `configs/momentum/protocol.default.yaml` | Universe, data, eligibility, grid, signals, fill, costs, exit, account, bootstrap and quote-replay sections missing (`TODO(MO-0G-rest)`) |
| Data | A1 pull script, interim universe builder, HPG job scripts; A6 week-chunk panels | `scripts/momentum/pull_archive.py`, `build_interim_universe.py`, `hpg/`; `data/panel.py` | No CLI to build panels from the store; A2 to A5 and A7 not built |
| Signals | B1 to B5 batch forms with Numba kernels; B6 golden fixtures | `features/momentum/`, `strategies/momentum/breakout/`, `scripts/momentum/make_golden.py` | Incremental per-bar forms deferred (platform parity passes without them); B7 not built |
| Account | C1 fill proxy, C2 exits, C3 sizing, C4 engine, C5 Numba kernel (exact parity), C7 scenarios | `trade/` | C7 "halt prevents exit" not modelled; C6 quote replay not built |
| Calibration | D1 to D9: score, weights, search, surrogate, acceptance, week-chunk cache, mask dedup, strategy registry, weekend calibrator, walk-forward with reserved-period guard | `calibration/`, `shpe momentum calibrate` and `walkforward` | Runs on stand-ins: `StaticUniverseProvider` (until A5), `PanelProxyDescriptors` (until A7), default `AccountConfig` (until 0-G rest). Never run on real data |
| Benchmark | E1 harness on the real engine; E6 compute intake | `scripts/momentum/bench.py`, `studies/momentum/rm9-weekly-calibration/bench/` | The prepare-once fix is in the code, but `e1_table.md` still holds the **inflated** pre-fix numbers (10 to 15 times too slow). Not rerun |
| Platform strategy | P1-1 indicators, P1-2 weekly config loader, P1-3 strategy and manifest, P1-4 batch allocator, P1-5 funded sizer, P1-6 golden parity (indicators, signals, ranked and sized orders) | trading-platform `backend/src/strategies/momentum/`, `services/indicators/`, `core/sizing/fundedAccountSizer.ts` | none known |
| Platform execution | P2-2 quote-gated entry, P2-3 exit state machine, P2-4 daily halt, P2-5 session guard, P2-6 audit recorder (migration 0020), P2-8 shadow policies; P2-1 and P2-7 scripts and docs | `core/execution/`, `core/live/`, `runtime/verify/`, `runtime/momentum/` | **Wired** (Dec 5): artifact, sizer, session guard, daily halt, audit recorder and shadows; see "Platform wiring". P2-2 quote gating and the P2-3 broker exit state machine are **not** wired (reasons below). **P2-1 and P2-7 have never been run**: every Alpaca claim in their docs is unverified |
| Dashboard | P3-1 API and artifact storage (migration 0021), P3-2 live page, P3-3 results view | `app/routes/momentum.ts`, `frontend/features/momentum/` | Live page and results view read the real API (`/api/momentum/status`, `/api/momentum/results/summary`); the mocks remain for tests and `NEXT_PUBLIC_MOMENTUM_MOCK=true` |

research-python: `origin/main` has `integrate/all` (PR #5). The local `JC` branch has since been fast-forwarded to `integrate/all` plus `rm9/no-mmap` and has `exp-backtest` merged in; that local `JC` is **not pushed**, so `rm9/no-mmap` and `exp-backtest` are not on `main` yet.

### Platform wiring (Dec 5, strategy VERSION 2)

The momentum catalog entry is `ready` and visible. A paper run of type `momentum` in the paper
trading runtime (`runtime/momentum/momentumLiveRuntime.ts`, wired in `runtime/bootstrap.ts`):

- **Artifact:** polls `momentum_artifacts` every `MOMENTUM_ARTIFACT_POLL_SECONDS` (default 60)
  for the active week's config (policy from the run's `policy` param, or any) and calls
  `submitArtifact` on start, adoption and change. The switch happens when the strategy's own
  book is flat. No artifact, a stale one (decision cutoff older than
  `MOMENTUM_ARTIFACT_MAX_AGE_HOURS`), an invalid one or a no-deployment week opens no entries;
  the reason shows on `/api/momentum/status` and is logged once. A database error keeps the
  artifact in force.
- **Universe:** the artifact universe, cut to the `maxSymbols` (default 30, the IEX limit) most
  liquid by median daily dollar volume, plus held symbols. New symbols are warmed from
  history, then routed and subscribed in one synchronous step between bars, so dispatch stays
  in order and replay deterministic.
- **Sizing:** `allocateBatch` (P1-4/P1-5) with the artifact's account settings, as a batch of
  one in arrival order (research ranks the candidates within a minute: a known deviation),
  against the run's risk budget share of equity.
- **Entries:** limit IOC at close × (1 + `fill.limit_markup`), the artifact's fill model.
  **Quote gating (P2-2) is not wired:** the protocol has quote replay (C6) out of scope, so
  research fills are not quote-gated and live entries match them.
- **Exits:** in the strategy on completed bars, sent as market `close_long`: initial stop,
  trailing stop, max hold, session exit (early closes from the Alpaca calendar), daily halt.
  Positions come from the strategy's own book (fills of its own orders only), never the
  shared account book, so another strategy's shares are never managed or sold. After a restart
  the run's positions are restored from its persisted fills and adopted (current ATR, hold
  clock restarts; with no config in force they are held to the session exit). Held names and
  symbols with working orders stay streamed whatever the artifact says. **The P2-3 broker resting-stop machine is not wired** because the T4-2
  broker spike never ran; bar exits lag up to a minute and do not protect against gaps.
- **Daily halt:** trips when the strategy's own P&L (realized + unrealized) since the session's
  first bar reaches `account.daily_halt_pct` of the capital allocated to it (book equity x risk
  budget share), reset at each session. Other strategies' P&L never counts. The global RiskEngine `dailyHaltPct` plus session reset is opt-in
  (`RISK_DAILY_HALT_PCT`, default off) so other strategies keep their behaviour.
- **Session guard (P2-5):** checked on every poll against the run's own symbols (broker open
  orders in one `status=open` request); a failure blocks entries and shows its reasons.
- **Audit (P2-6):** `MomentumAuditRecorder` writes `momentum_audit_bars`, `_events` and
  `momentum_bar_corrections` (migration 0020) in batches every 5 s, filtered to momentum runs
  and their symbols; failures retry and never block trading. No new migration was needed.
- **Shadows (P2-8):** with a `policy` set, the other two policies run signal-only from their
  own artifacts and write to the signals table.

Open risks: live bars are IEX while warm-up history is SIP (RVOL and the liquidity cap see
different volume), IEX's sparse bars, the 30-symbol stream shared with other strategies, and
the guard reconciling account-wide positions in the run's symbols.

### Not built

A2 to A5, A7 (stand-ins in use), 0-G remaining sections, E2 report, E3 diagnostics, E4
leakage tests, E5 study folder and freeze, E7 presentation, E8 platform cross-check, C6
quote replay (scope undecided), B7 (optional), the end-to-end paper demo, and scheduling of the weekly calibration job.

## Decisions the lead owes

| # | Decision | Blocks | Recommendation |
|---|---|---|---|
| 1 | **Reserved-period start date** (`walkforward.reserved_start`) | every real-data calibration (the guard refuses to run without it) | Declare it today. The pull covers about 2020-11 to 2025-10-31 (script default end; confirm) |
| 2 | Weekly universe for the freeze: real A5 schedule, or the static interim pool if A2 to A5 slip | Teammate 2's first real runs | Decide on Nov 20 from Teammate 1's status; the static pool has survivor bias that must be stated |
| 3 | Quote replay (C6) in or out | Teammate 3's scope | Out for Nov 30; report the 20 bps scenario instead |
| 4 | Which policy runs live (the other two are shadows) | Teammate 4's demo | Pick after the first dev walk-forward |
| 5 | Push research-python `JC` (now `integrate/all` + `rm9/no-mmap` + `exp-backtest`, local only) and merge it into `main` (`integrate/all` is already there via PR #5); accept ADR 0013 | clean branches for four people | Before Nov 20 |
| 6 | Confirm the 0-B subset rule against Appendix A | the frozen grid | Whoever has the guide; a correction is a new grid version |
| 7 | Whether the ORB studies (RM3, RM5, RM7) are shared | protocol text | Separate programs; say so in the protocol |

## Handoffs between teammates

| What | From | To | Needed by |
|---|---|---|---|
| Panel chunks for the full window on HPG | 1 | 2 | Nov 19 |
| Field lists for the universe, data and eligibility config sections | 1 | 2 (owns `config/momentum.py`) | Nov 19 |
| `WeeklyUniverseProvider` and real descriptor provider | 1 | 2 | Nov 20 |
| Corrected E1 numbers and the chosen budget and workers | 2 | lead, 3 | Nov 19 |
| Dev-week calibration audit trails and walk-forward output | 2 | 3 (E2, E3) | Nov 20 |
| Frozen protocol hash | 2 | everyone | Nov 21 |
| Per-policy daily account series and finalists from the reserved run | 2 | 3 (E2), 4 (E8) | Nov 25 |
| E2 JSON summary | 3 | 4 (upload), dashboard | Nov 26 |
| Bar-timing result and live-universe option | 4 | lead, 2 (can change the replay) | before Nov 21 |
| Weekly artifact upload path | 4 | 2, 3 | Nov 24 |

## Remaining dependencies

```
reserved_start (lead) ─► T2-3 dev calibrations ─► T2-5 freeze ─► T2-6 reserved run
T1-1 audit ─► T1-2 panels ─► T2-2 E1 rerun, T2-3
T1-3 A2, T1-4 A3 ─► T1-5 A4 ─► T1-6 A5 ─┐
T1-7 A7 ───────────────────────────────┴─► T2-3 (or the static fallback)
T2-1 0-G rest ─► T2-3, T2-5
T2-3 ─► T3-2 E3 ─► T2-5;  T2-3 ─► T2-4 E4
T2-6 ─► T3-1 E2 ─► T3-5 E7;  T2-6 ─► T4-5 E8
T4-1 bar timing ─► T2-5 (batch deadline, live universe)
T4-2 broker spike ─► T4-4 paper demo ◄─ T4-3 artifact path
```

## Calendar

| Dates | Milestone |
|---|---|
| Nov 18 | Lead sets `reserved_start`. Pull audit and panel build on HPG start. Bar-timing and broker runs scheduled |
| Nov 19 | Panels on HPG. Corrected E1 on the real panel; budget and workers fixed to fit 70% of the 36 h cap. 0-G rest merged |
| Nov 20 | A5 schedule and A7 descriptors on HPG, or the lead picks the static fallback. Early and late dev calibrations; dev walk-forward starts. E3 and E4 run |
| **Nov 21** | **Protocol freeze** (E5): universe procedure, formulas, exits, costs, weights, budgets, metrics, acceptance rules, hash |
| Nov 21 to 25 | Reserved run on HPG (36 h cap per run, checkpointed). Paper demo. Artifact upload |
| Nov 25 to 27 | E2 report, E8 cross-check, charts, presentation; rehearsal Nov 27 |
| Nov 28 to 30 | Buffer |

## Working rules (both repos)

- **One task = one branch = one worktree**, named `<name>/MO-<ID>`. A packet's **Owns** list
  is exclusive; files marked **Coordinate** need a heads-up to the other owner first.
- Other sessions may share a checkout: no `git stash`, stage files by path, never `git add -A`.
- research-python: follow `AGENTS.md` (`uv run pytest`, `uv run ruff check`, no data in the
  repo, ask before changing `contracts/` or adding a dependency).
- trading-platform: follow `AGENTS.md` (typecheck, lint, focused Jest tests). Do not launch
  paper or real trading runtimes, run migrations or call the broker incidentally.
- Every number is a protocol config field (0-G), never a code constant. A tunable literal in
  module code is a review defect.
- **Nothing reads the reserved period before the freeze.** D8 enforces it in code; reviewers
  check it.
- HiPerGator's `dream_team` QOS (32 CPUs, 250 GB) is shared with every DTE project: announce
  runs above 8 CPUs or use `dream_team-b`.
- Each module has an owner and a reviewer from another teammate. Report what verification
  actually ran.
