# Correlation Continuation Strategy: Status Report

2026-11-30 · Juan Cavallin

## Status at a glance

The original spec made 0 trades in 54 sessions on QQQ/SPY, so its edge cannot be measured; an improved, multi-pair version is now being tested on 6 months of data.

| Item | Status |
| --- | --- |
| Strategy engine (ranges, regime, SPY confirmation, risk, news filter, Ollama hook) | Done, tested |
| Spec backtest, QQQ/SPY, Sep 11 to Nov 25 2026 | Done: 0 trades in all 11 spec versions |
| Report viewer page with setup funnel | Done |
| Suggested fixes (opening-range box, 1-min trend bars, wider windows, $25 sizing) | Implemented, tested |
| Any-pair support (QQQ/SPY, XLK/QQQ, SOXX/SMH, IWM/SPY) | Implemented, tested |
| Tick download, 6 symbols, Jun 1 to Nov 25 2026, paid Alpaca key | Running |
| Multi-pair backtest, compiled results, screenshots | Next, after the download |
| Platform strategy (`correlation_continuation`, catalog `ready`): engine backtests, paper/live runs, UI forms | Done, tested (same code as the runner; parity pinned) |

Headline: the spec rules require QQQ and SPY to touch their 00:00 to 10:00 range edge within 5 minutes of each other while trending; that never happened in the sample.

## The strategy in plain terms

Buy the dip in an uptrend (or short the rally in a downtrend) on one fund, using a closely related fund as an early signal that the dip is over.

1. Draw the morning box: each fund's high and low before 10:00 ET (spec: from midnight; improved: 09:30 to 10:00).
2. Both funds must be trending the same way (EMA 20/50, EMA 50 slope, ADX, MACD, VWAP, market structure, weighted score).
3. Both must pull back to the trend-side edge of their box within a set window (spec: 5 minutes).
4. The confirming fund (SPY in the spec) must turn back first, on completed 1,000-trade candles, with at least 4 of 6 signals.
5. Enter the traded fund (QQQ in the spec): stop at 1 ATR, target at the same distance, sized for $25 risk.

Guardrails: trade 10:00 to 15:00 only, no first trade after noon, at most 5 trades and $75 loss per day, no entries around CPI, jobs reports and Fed decisions, flat by 15:00, box redrawn after each trade.

## Original spec backtest (QQQ/SPY)

Every spec-faithful configuration made 0 trades across Sep 11 to Nov 25, 2026 (54 sessions, 51 with valid overnight data, 24.6M trade prints per run).

| Configuration | Paired touches | Confirmed | Candidates | Trades | Net P&L |
| --- | ---: | ---: | ---: | ---: | ---: |
| Spec rules + correlation filter | 0 | 0 | 0 | 0 | $0 |
| Correlation filter off | 0 | 0 | 0 | 0 | $0 |
| 3 or 5 confirmation votes, weighted votes | 0 | 0 | 0 | 0 | $0 |
| Rolling or since-last-trade range recalibration | 0 | 0 | 0 | 0 | $0 |
| News filter off | 0 | 0 | 0 | 0 | $0 |
| Strict regime, wider touch tolerance (0.5 ATR) | 0 | 0 | 0 | 0 | $0 |
| QQQ confirms itself (SPY removed) | 16 | 6 | 5 | 1 | -$11.59 |
| Exploratory relaxed windows, SPY confirmation | 1 | 0 | 0 | 0 | $0 |
| Exploratory relaxed windows, QQQ only | 15 | 5 | 4 | 4 | +$26.50 |

The only trades (exploratory, QQQ only): Sep 28 long +$7.75, Oct 19 short +$7.51, Oct 20 short -$11.59, Nov 24 long +$22.83. Four trades prove nothing: 3 or more wins out of 4 happens 31% of the time by chance.

Position size was capped at 13 shares (~$9.3k) by the platform's default $10k max position, so trades risked $8 to $23 instead of $25. This is fixed in the improved version.

Ollama was not measured: it is only asked at entry candidates, and SPY-confirmed runs had none. The integration works (qwen2.5:7b, about 2.3 s per assessment).

## Why the spec version barely trades

Setups die at the pairing step: QQQ and SPY each touched their range edge, but never within 5 minutes of each other.

*[Figure: Spec backtest report, docs/strategies/figures/correlation-continuation, Sep 11 to Nov 25 2026. Embedded chart in the original doc; not exported here.]*

Three structural reasons: the joint regime was "uncertain" 64% of the entry window (both bullish 16%, both bearish 17%); a trend rarely revisits the far edge of a midnight-to-10:00 box; and 14 touched setups were cancelled by breakouts beyond the edge. Removing SPY (grey) produces 16 pairs but only 1 trade, because the noon cutoff blocked 4 of 5 candidates.

## Fixes and improvements implemented

All five recommendations from the first brief are now in the code, plus support for any pair of symbols.

| Change | What it does | Why |
| --- | --- | --- |
| Opening-range box (09:30 to 10:00) | Range set from the first 30 minutes of regular trading | The midnight box contradicted "trending" most days |
| Trend on 1-minute bars | Regime and broad trend use time bars; 1,000-trade candles keep confirmation and ATR | EMA 50 on ~15-second candles was only a ~10-minute trend |
| 15-minute touch and confirmation windows | Both funds may reach their edge up to 15 minutes apart | 5 minutes never paired in the sample |
| $60k strategy position cap | Replaces the $10k default and 30% concentration limit for this strategy only | Lets trades use the full $25 risk budget |
| 6 months of history | Jun 1 to Nov 25 2026 instead of Sep 11 to Nov 25 | More sessions, more trades to measure |
| Any pair | Traded and confirming symbols are configurable | Test pairs more likely to trade |
| Retracement hold | A touched setup survives a short dip to "uncertain" if the broad trend holds | The spec says pullbacks must not cancel setups |
| Odd-lot filter | Excludes odd-lot and special-condition prints | They printed up to 2% off-market and distorted ranges |
| Setup funnel diagnostics | Shows where setups stop: touches, pairs, confirmations, candidates | Explains zero-trade runs |
| Ollama prompt fix | Prompt explains the setup; context sized to 8k tokens | The raw prompt overflowed and dropped the instructions |

The original spec configuration stays available, so both versions can be compared.

## Multi-pair test (in progress)

Four liquid, highly correlated pairs are being tested over Jun 1 to Nov 25, 2026 (about 123 sessions); results are not in yet.

| Pair (trade / confirm) | Why this pair |
| --- | --- |
| QQQ / SPY | Baseline from the spec |
| XLK / QQQ | Tech sector fund confirmed by the Nasdaq-100 |
| SOXX / SMH | Two semiconductor funds, about 0.98 correlated |
| IWM / SPY | Small caps confirmed by the S&P 500 |

Each pair trades the less liquid fund and confirms with the more liquid one, which tends to move first. Each pair runs 4 variants:

1. Improved: all fixes on.
2. No confirmation instrument: the control that shows whether the confirming fund adds value.
3. Correlation filter off.
4. Search all day: drops the noon cutoff, which blocked 4 of 5 QQQ-only candidates before.

Data status: about 90% of the 6 months downloaded for all 6 symbols, no failures. The 4 pairs will then run in parallel. Results, screenshots and the compiled comparison will be added here.

## Data and Alpaca key setup

The paid key is active and verified: Alpaca answers with a 10,000 requests per minute limit, up from 200 on the free plan.

| | Free plan (before) | Paid key (now) |
| --- | --- | --- |
| Request budget | 200 per minute | 10,000 per minute |
| 6 symbols over 6 months | Several hours | About 15 minutes |
| Quotes | Fetched on demand only | Full history practical |
| Live stream | IEX only, about 2 to 3% of volume | Full SIP feed available |

Where the keys live: `backend/.env`. The paid key is currently set as `ALPACA_API_KEY` / `ALPACA_API_SECRET`, so it serves both trading and data, with `ALPACA_DATA_REQUESTS_PER_MINUTE=9000`. A separate data-only key can go in `ALPACA_DATA_KEY` / `ALPACA_DATA_SECRET`. The file is git-ignored; key values are never printed or committed.

What is pulled: every eligible trade (odd lots and special-condition prints excluded) from 09:30 to 15:01 ET, one compressed file per symbol per day, cached under `backend/.local/marketdata/correlation-continuation`. Quotes are fetched in one-minute chunks only while a setup is live or a position is open. The spec run also used Blue Ocean overnight trades from midnight.

## What must change to run on real or live data

Historical data already works with no changes; live paper or real trading needs a few settings plus one piece of code that does not exist yet.

| # | Change | Where | Needed for |
| --- | --- | --- | --- |
| 1 | Switch the live stream from IEX to SIP: `wss://stream.data.alpaca.markets/v2/sip` | `ALPACA_DATA_STREAM_URL` in `backend/.env` (now `/v2/iex`) | Live data; IEX is about 2 to 3% of volume, so 1,000-trade candles would differ |
| 2 | Register the strategy in the platform catalog and wire it to the live feed and broker | Done: `correlation_continuation` is `ready` (engine tick-replay backtests, live trades/quotes, broker status feed) | Paper or real trading from the platform; see the brief's "Platform integration" |
| 3 | Raise `MAX_POSITION_SIZE_USD` (now 10000) and `MAX_NOTIONAL_EXPOSURE_USD` (now 50000) | `backend/.env` | Live orders large enough for $25 risk; the live risk engine uses these, not the backtest cap |
| 4 | Keep the economic calendar current (now covers through Dec 31, 2027) | `backend/src/strategies/correlationContinuation/economicCalendar.ts` (shared by the runner and the platform) | Outside coverage the news filter blocks every entry, by design, and live runs log why |
| 5 | `ENABLE_LIVE_TRADING=true` and `ALPACA_TRADING_MODE=live` | `backend/.env` (now false / paper) | Real money only; paper trading needs neither |
| 6 | Run `ollama serve` with qwen2.5:7b | Local machine | CLI experiments only; the platform path refuses `aiEnabled` |
| 7 | Start live runs before 09:30 ET | Strategies page | The strategy has no warm-up; a run started after the opening range sits out that day |

Recommendation: run it on paper first for several weeks, and only after the historical results show a measurable edge.

## Files, verification and how to reproduce

See the brief's "Platform integration" section for the current verification; the table below is from the research phase.

| Check | Result |
| --- | --- |
| Backend tests (strategy, session, data tape) | 18 passed |
| Frontend report viewer tests | 3 passed |
| Backend and frontend typecheck, lint | Clean |

Key files:

- `backend/src/strategies/correlationContinuation/` (analysis, session, risk sizing, Ollama assessment, parameters)
- `backend/src/runtime/correlationContinuationData.ts` (tick download and replay)
- `backend/src/runtime/correlationContinuation.ts` (experiment runner, modes `alpaca` and `pairs`)
- `frontend/app/correlation-continuation/` (report viewer)
- `docs/strategies/qqq-spy-correlation-continuation.md` (first brief, with screenshots and the spec report JSON)

Reproduce, from `backend/`:

```
npx ts-node --transpile-only src/runtime/correlationContinuationData.ts pull 2026-06-01 2026-11-25 SMH,SOXX,XLK,IWM,QQQ,SPY 09:30
npx ts-node --transpile-only src/runtime/correlationContinuation.ts pairs ../pairs-report.json 2026-06-01 2026-11-25 none
```

Open the report JSON at `/correlation-continuation` in the frontend.
