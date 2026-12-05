# QQQ/SPY correlation continuation: backtest brief

**Period:** Sep 11 – Nov 25, 2026 (54 sessions, 24.6M QQQ/SPY trade prints per run)
**Report:** [`figures/correlation-continuation/report-2026-09-11_2026-11-25.json`](figures/correlation-continuation/report-2026-09-11_2026-11-25.json),
open it at `/correlation-continuation` in the frontend.

## Bottom line

- **As specified, the strategy never traded.** All 11 spec-faithful configurations made
  **0 trades** in 51 eligible sessions. The binding rule is that QQQ and SPY must both touch
  their range boundary within 5 minutes of each other: QQQ touched 4 times, SPY 21 times,
  and they **never paired**.
- **SPY confirmation cannot be shown to add an edge.** On this data it removes every trade.
  Without SPY (QQQ confirming itself) the setup appears 16 times. Even the relaxed variants
  produced at most 4 trades, far too few for any statistical conclusion.
- **Ollama's contribution cannot be measured.** It is only consulted at entry candidates,
  and every SPY-confirmed run produced zero, so there was nothing to assess. The
  integration works (qwen2.5:7b, ~2.3 s per assessment, schema-checked), but the final run
  was done rules-only to finish quickly.

## Update: improved rules on four pairs (Jun 1 – Nov 25, 2026)

**Report:** [`figures/correlation-continuation/pairs-report-2026-06-01_2026-11-25.json`](figures/correlation-continuation/pairs-report-2026-06-01_2026-11-25.json)
(125 sessions, all usable for every pair).

The suggested fixes were all applied:

- a 09:30–10:00 opening-range box;
- regime and trend measured on 1-minute bars, with 1,000-trade candles kept for confirmation;
- 15-minute pairing and confirmation windows;
- a strategy-level $60k position cap, so trades now risk $21–23 instead of $8–23;
- 6 months of history.

The engine now takes any traded/confirming pair.

![Pairs run comparison](figures/correlation-continuation/05-pairs-run-comparison.png)

- **The improved rules trade on 3 of 4 pairs, but nothing is statistically significant.** The best result, XLK/QQQ searching
  all day, made +$126.96 on 7 trades (6 wins). That would happen by chance 6% of the time, and it is the best of 16
  configurations tried.
- **Confirmation looks helpful but unproven.** Pooled across pairs, confirmed trades went 4 for 7 (+$25.09). Without the
  confirming fund, trades went 17 for 38 (−$149.94).
- **The correlation filter never binds on these pairs** (results with it on and off are identical), because their
  1-minute correlation stays above 0.60.
- **The new bottleneck is confirmation.** QQQ/SPY paired 23 times but confirmed only 3; IWM/SPY confirmed once. The noon
  cutoff still blocks most candidates.

![XLK/QQQ all-day trades](figures/correlation-continuation/08-xlk-qqq-all-day-trades.png)

**Next:** test XLK/QQQ on a year or more of history, plus an out-of-sample period chosen before looking at the results.
Both are cheap now with the paid data key.

Reproduce:

```bash
npx ts-node --transpile-only src/runtime/correlationContinuationData.ts pull 2026-06-01 2026-11-25 SMH,SOXX,XLK,IWM,QQQ,SPY 09:30
npx ts-node --transpile-only src/runtime/correlationContinuation.ts pairs ../pairs.json 2026-06-01 2026-11-25 none
```

## What the strategy does (plain terms)

1. Freeze each fund's high/low from 00:00–10:00 ET (the "box").
2. Require both funds to be trending the same way (EMA 20/50, EMA 50 slope, ADX, MACD, VWAP,
   market structure; weighted score).
3. Wait for both to pull back to the trend-side edge of their box (the low in an uptrend)
   within 5 minutes of each other.
4. Wait for SPY to turn back on completed 1,000-trade candles (4 of 6 signals), then buy
   (or short) QQQ with a 1 ATR stop, a 1:1 target and a $25 risk budget.
5. Guardrails: 10:00–15:00 only, no new first trade after noon, at most 5 trades a day,
   a $75 daily loss stop, news blackouts, flat by 15:00, and the box redrawn after each trade.

## Results

![Run comparison](figures/correlation-continuation/01-overview-run-comparison.png)

| Configuration | Paired | Confirmed | Candidates | Trades | Net P&L |
|---|---:|---:|---:|---:|---:|
| Spec rules + correlation filter | 0 | 0 | 0 | 0 | $0 |
| Correlation filter off | 0 | 0 | 0 | 0 | $0 |
| 3 / 5 confirmation votes, weighted votes | 0 | 0 | 0 | 0 | $0 |
| Rolling / since-last-trade recalibration | 0 | 0 | 0 | 0 | $0 |
| News filter off | 0 | 0 | 0 | 0 | $0 |
| Strict regime / wider touch tolerance (0.5 ATR) | 0 | 0 | 0 | 0 | $0 |
| **QQQ-only confirmation** (SPY removed) | 16 | 6 | 5 | 1 | −$11.59 |
| *Exploratory relaxed: SPY confirmation* | 1 | 0 | 0 | 0 | $0 |
| *Exploratory relaxed: QQQ-only* | 15 | 5 | 4 | 4 | +$26.50 |

*Exploratory* runs are not the spec. They use 15-minute touch and confirmation windows,
a 0.25 ATR touch tolerance, 1 ATR penetration, and keep searching until 15:00. They exist
to check whether the mechanism trades at all.

### Where the setups die

![Setup funnel, spec rules](figures/correlation-continuation/02-spec-rules-setup-funnel.png)

- **The joint regime is "uncertain" 64% of the time.** QQQ and SPY are classified
  separately and must agree. They are both bullish only 16% of the entry window and both
  bearish 17%.
- **Trend plus a pullback to the box edge is rare.** In an uptrend price usually sits near
  the *top* of the 00:00–10:00 box, and the box often contains the volatile 09:30–10:00 open.
  (On Nov 25 the box spanned $607–$631 and QQQ closed above it.)
- **Most touches become breakouts.** 14 of the touched setups were cancelled because price
  went more than 0.5 ATR, or more than 1 minute, beyond the boundary.
- **The windows are tight.** 1,000-trade candles last only ~10–20 seconds on QQQ, so a
  0.1 ATR tolerance is a few cents, and EMA 50 covers only ~10 minutes of trading.
- **The noon cutoff blocks most QQQ-only setups.** 4 of 5 QQQ-only candidates came after
  12:00 with no morning trade (`entry_window_closed`).

### The only trades

![Exploratory QQQ-only trades](figures/correlation-continuation/03-exploratory-qqq-only-trades.png)

| Run | Entered (ET) | Side | Result |
|---|---|---|---|
| QQQ-only confirmation, also relaxed QQQ-only | Oct 20 11:38 | Short | Stop, −$11.59 |
| Relaxed QQQ-only | Sep 28 12:16 | Long | Target, +$7.75 |
| Relaxed QQQ-only | Oct 19 12:55 | Short | Target, +$7.51 |
| Relaxed QQQ-only | Nov 24 12:06 | Long | Target, +$22.83 |

Four trades with a 75% win rate prove nothing: a coin flip gives 3 or more wins out of 4
about 31% of the time.

**Position size is capped at 13 shares (~$9.3k)** by the platform's backtest max position
(`MAX_POSITION_SIZE_USD`). Each trade therefore risked $8–23, not the full $25, so P&L per
trade is smaller than the spec intends.

### Indicators and decision diagnostics

Every run records the frozen ranges, all indicator values, gate counts and the last AI
assessment:

![Decision diagnostics](figures/correlation-continuation/04-decision-diagnostics-indicators.png)

## How it was run

- **Data.** Alpaca historical ticks: BOATS overnight trades 00:00–04:00 ET, SIP trades
  04:00–15:00 ET. Odd-lot and special-condition prints are excluded because they don't set
  the consolidated high/low; pre-market odd lots printed up to 2% off-market. 3 of 54
  sessions failed the overnight-coverage check and were skipped, as the spec requires. The
  pull was stopped at 54 of 61 sessions to finish faster (Sep 1–10 are missing).
- **Quotes.** The free plan (200 requests/min) cannot download full quote history (~15M
  updates per symbol-day). SIP quotes are fetched in 1-minute chunks only while a setup is
  live or a position is open, then cached. That decision uses past state only, so there is
  no look-ahead.
- **Execution.** Uses the platform's own event bus, risk engine and order lifecycle. Fills
  are IOC market orders at the bid/ask + 0.5 bp slippage, $0.005/share commission.
- **News blackout.** BLS CPI and jobs reports (08:30 ET) and FOMC statements (14:00 ET),
  with dates confirmed on bls.gov and federalreserve.gov.
- **Not modelled.** Historical halts and short-sale restrictions (QQQ is treated as
  shortable).

## Changes made to complete the strategy

- **Historical tick tapes plus on-demand quote replay**
  (`backend/src/runtime/correlationContinuationData.ts`) and an `alpaca` mode in the runner.
- **Retracement hold.** Previously, a pullback to the boundary flipped the fast regime
  votes to "uncertain" and erased the setup before SPY could confirm. A touched setup now
  survives while the broad trend (EMA 20/50 order and slope) holds, as the spec requires.
  This is configurable, and the strict version was tested.
- **Overnight gap tolerance raised from 10 to 20 minutes.** SPY's BOATS prints go quiet for
  9–13 minutes on normal nights.
- **Setup-funnel diagnostics** in the runner and a funnel panel in the report viewer.
- **Stop distance recorded** on every trade.
- **Ollama.** The prompt now explains the setup, prompt numbers are rounded, and the context
  is sized to 8k tokens. The raw snapshot was 4.3k tokens and overflowed the 4k default,
  which silently dropped the instructions. A held retracement may read as "uncertain", so
  the AI gate rejects only an *opposite* regime.
- **Tests** for the tape, the session (entry → target/stop at roughly ±$25, news gate) and
  the funnel UI.

## Recommendations

1. **Rethink the box before tuning anything else.** "Trending up but back at the 00:00–10:00
   low" contradicts itself most days. A 09:30–10:00 opening range, or the most recent swing,
   would produce testable setup counts.
2. **Measure trend on time bars (1–5 min) and keep 1,000-trade candles for SPY
   confirmation only.** EMA 50 on ~15-second candles is a ~10-minute trend.
3. **Relax the 5-minute pairing window, or measure first** how often QQQ and SPY reach their
   boundaries close together.
4. **Raise the max position (or accept smaller risk)** so the $25 budget is actually used.
5. **Use more history.** 54 sessions cannot measure an edge at 0–4 trades. A paid data plan,
   or a longer pull, would allow a year or more.

## Platform integration

The strategy is a platform strategy now: `correlation_continuation`, catalog status
`ready`, algorithm `VERSION` 1. It can be saved, backtested and started from the
Strategies and Backtest pages (generic form from the manifest `params`) or the API,
and proposals can cite its engine backtests as approval evidence.

**One implementation.** `CorrelationContinuationStrategy`
(`backend/src/strategies/correlationContinuation/correlationContinuationStrategy.ts`)
extends `BaseStrategy` and holds the entry gates, $25 risk sizing, stop/target/session-close
exits and the AI gate. `config.symbols` is `[traded, confirming]` (default `QQQ, SPY`)
and sets the analysis pair. It declares `triggers: ["trade", "quote"]`: trades feed
the analysis (1,000-print candles, ranges, regime, confirmation), quotes price entries
and exits. Its round trips come from its own orders' fills (order state), including
partial fills. The research runner (`runContinuation` in `session.ts`) registers the
same class with its Orchestrator and only hands it the tape records a live feed does
not carry (status, clock, shutdown). The 24 runs in
`backend/src/tests/strategy/fixtures/correlationContinuationGolden.json`, recorded from
the pre-refactor runner, match the current runner exactly
(`correlationContinuationParity.test.ts`).

**Backtests (common engine).** A strategy without a `bar` trigger makes `BacktestEngine`
replay historical ticks instead of bars (`backend/src/core/backtest/tickReplay.ts`):
each session's trades for both symbols from the tick cache / Alpaca, from 09:30 ET (or
the range start, 04:00 at the earliest) to the entry-window close plus one minute, and
quotes fetched one minute at a time while the strategy asks for them (a setup is live,
an order is pending or a position is open). Market IOC orders fill at the latest replayed
quote (bid/ask plus `slippageBps`, displayed size x 100 shares as the cap, rest expires).
Holidays and early closes come from Alpaca's calendar (`adapters/alpaca/calendar.ts`);
without it every weekday is replayed with a 16:00 close and the result carries a warning.
Choose the bar fill model in the form: the quote fill model is refused because this
strategy already fills at replayed quotes. Halt and short-sale status are not available
historically, so backtests treat the symbol as tradable and shortable, with the book's
cash as buying power. Tick replays are much heavier than bar runs (hundreds of thousands
of prints per symbol-day); keep ranges to weeks or a few months.

**Live / paper.** The runner subscribes both symbols' quotes, trades and bars
(`LiveRunCoordinator` -> `AlpacaMarketDataAdapter.subscribe`). Inputs the feed lacks come
from the runtime's market context (`core/market/marketContext.ts`, installed in
`runtime/bootstrap.ts`):

- session close: the Alpaca clock's `next_close`, so early closes flatten earlier;
- trading status: `core/live/tradingStatusFeed.ts` polls Alpaca `/v2/assets/{symbol}`
  every 30 s (not `tradable` or not `active` -> halted; `shortable` and `easy_to_borrow`
  -> shortable) and the account's buying power. Without a status answer no less than
  `maxStatusAgeMs` (60 s) old, entries are blocked (`market_status_missing`). Intraday
  LULD halts and SSR are not in that endpoint; halts surface as missing prints, which
  the stale-data gate blocks;
- economic calendar: `economicCalendar.ts`, shared with the runner (covers 2026-05-25 to
  2027-12-31). Outside coverage, with `newsFilter` on, entries are blocked as
  `news_calendar_missing` and the run logs why once per day.

A live run should start before 09:30 ET: the strategy has no warm-up, so a run started
after the opening range sits out that day. One order is in flight at a time; a position
the book no longer holds (kill-switch liquidation, manual close) is dropped with an
`external_close` note. Keep `maxPositionUsd` at or below the risk engine's
`MAX_POSITION_SIZE_USD` (default 10,000), or orders are rejected; raise both to use the
full $25 risk budget on QQQ.

**AI gate.** The platform path makes no network calls from the strategy: `validate()`
refuses `aiEnabled`, and the default config has it off. The Ollama experiments ("Ollama
required", "SPY + Ollama") stay in the CLI, which awaits each assessment during replay
(or requests it in the background in `paper` mode with a timeout and fail-closed fallback).

**Defaults.** The platform default config is the improved rule set (09:30-10:00 opening
range, 1-minute trend bars, 15-minute touch/confirmation windows), AI off, $10,000 max
position. The original spec (midnight range) needs BOATS overnight prints, which the
platform's SIP replay and stream do not carry, so it fails its overnight-coverage check
there; run it through the CLI.

No database migration is needed: `strategy_type` is plain text.

## Reproduce

```bash
cd backend
npx ts-node --transpile-only src/runtime/correlationContinuationData.ts pull 2026-09-01 2026-11-25
npx ts-node --transpile-only src/runtime/correlationContinuation.ts alpaca ../report.json 2026-09-11 2026-11-25 none
# Use "ollama" instead of "none" (with `ollama serve` and qwen2.5:7b pulled) to include the AI runs.
```
