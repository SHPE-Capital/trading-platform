/**
 * core/backtest/tickReplay.ts
 *
 * Historical trade/quote replay for strategies whose decision clock is trades
 * and quotes (no "bar" trigger). BacktestEngine runs it instead of the bar loop:
 * every trade of the strategies' symbols is published as TRADE_RECEIVED in time
 * order, through the same Orchestrator, risk engine and simulated sink, with
 * the simulated clock at each print. Quotes are published too, fetched one
 * minute at a time while any strategy asks for them (quoteDemand) — a full day
 * of NBBO updates is ~15M records per symbol, too many to replay whole. The
 * decision to fetch uses only state built from records already played, so it
 * adds no look-ahead.
 *
 * Fills: market IOC orders fill at the latest replayed quote of their symbol
 * (SimulatedExecutionSink.flushMarketAtQuote: bid/ask plus slippage, displayed
 * size as the cap, the rest expires).
 *
 * Inputs:  strategies, HistoricalTickSource, trading days with their closes.
 * Outputs: events published on the run's EventBus; returns events replayed.
 */

import type { EventBus } from "../engine/eventBus";
import type { SimulatedExecutionSink } from "../execution/simulatedExecution";
import type { PortfolioStateManager } from "../state/portfolioState";
import type { SymbolStateManager } from "../state/symbolState";
import type { IStrategy } from "../../strategies/base/strategy";
import type { PortfolioSnapshot } from "../../types/portfolio";
import type { Quote, Trade } from "../../types/market";
import { newEventId } from "../../utils/ids";
import type { HistoricalTickSource } from "./tickSource";

const MINUTE = 60_000;
/** Trades are loaded in windows this long, so a day never sits in memory whole. */
const TRADE_CHUNK_MS = 30 * MINUTE;
/** Extended-hours SIP prints start at 04:00 ET. */
const SIP_START_MINUTE = 4 * 60;
const YIELD_EVERY_EVENTS = 5_000;

/** A regular session to replay: ET date and close (minutes after 00:00 ET). */
export interface TradingDay {
  date: string;
  closeMinute: number;
}

/** Optional hints a tick-driven strategy gives the replay. */
export interface TickReplayHints {
  /** Minutes after 00:00 ET to replay, [start, end). Defaults to the regular session. */
  tickWindow?(): { startMinute: number; endMinute: number };
  /** True while the next decisions read quotes. Without it quotes are always loaded. */
  quoteDemand?(pendingOrders: number): boolean;
  /** Shares per displayed quote size unit (Alpaca SIP sizes are round lots). Defaults to 100. */
  readonly sharesPerQuoteSize?: number;
}

/** True when every strategy decides on trades/quotes and none on bars. */
export function isTickDriven(strategies: readonly IStrategy[]): boolean {
  return strategies.length > 0 && strategies.every((s) =>
    !!s.triggers && !s.triggers.includes("bar") && s.triggers.some((kind) => kind === "trade" || kind === "quote"));
}

/** Weekdays in [start, end] (YYYY-MM-DD) with a 16:00 close, for runs without a market calendar. */
export function weekdaySessions(startDate: string, endDate: string): TradingDay[] {
  const days: TradingDay[] = [];
  const first = new Date(`${startDate.slice(0, 10)}T12:00:00Z`);
  const last = new Date(`${endDate.slice(0, 10)}T12:00:00Z`);
  for (const day = first; day <= last; day.setUTCDate(day.getUTCDate() + 1)) {
    const weekday = day.getUTCDay();
    if (weekday !== 0 && weekday !== 6) days.push({ date: day.toISOString().slice(0, 10), closeMinute: 960 });
  }
  return days;
}

const ET_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** America/New_York calendar date (YYYY-MM-DD) of `ts`. */
export function easternDate(ts: number): string {
  return ET_DATE.format(new Date(ts));
}

/** Epoch ms of `minute` minutes after 00:00 America/New_York on `date` (DST-aware). */
export function easternMinuteMs(date: string, minute: number): number {
  for (const offset of ["-04:00", "-05:00"]) {
    const midnight = Date.parse(`${date}T00:00:00${offset}`);
    // Midnight in that offset is the Eastern midnight when an hour earlier is still the previous date.
    if (easternDate(midnight) === date && easternDate(midnight - 3_600_000) !== date) return midnight + minute * MINUTE;
  }
  throw new Error(`Cannot resolve Eastern time for ${date}`);
}

function merge<T extends { ts: number }>(left: T[], right: T[]): T[] {
  const out: T[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    out.push(j >= right.length || (i < left.length && left[i].ts <= right[j].ts) ? left[i++] : right[j++]);
  }
  return out;
}

export interface TickReplayContext {
  strategies: readonly IStrategy[];
  symbols: readonly string[];
  days: readonly TradingDay[];
  source: HistoricalTickSource;
  eventBus: EventBus;
  sink: SimulatedExecutionSink;
  symbolState: SymbolStateManager;
  portfolioState: PortfolioStateManager;
  setClock(ts: number): void;
  /** Called after each minute's last event with the portfolio snapshot (equity curve sampling). */
  onMinute(snapshot: () => PortfolioSnapshot, ts: number): void;
  /** Yields to the event loop and throws when the run was aborted. */
  checkpoint(): Promise<void>;
  /** Symbols that produced at least one trade. */
  seenSymbols: Set<string>;
}

/** Replays every day; returns the number of market events published. */
export async function replayTicks(ctx: TickReplayContext): Promise<number> {
  const hints = ctx.strategies as readonly (IStrategy & TickReplayHints)[];
  const windows = hints.map((s) => s.tickWindow?.() ?? { startMinute: 570, endMinute: 960 });
  const startMinute = Math.max(SIP_START_MINUTE, Math.min(...windows.map((w) => w.startMinute)));
  const endMinute = Math.max(...windows.map((w) => w.endMinute));
  const sharesPerQuoteSize = hints.find((s) => s.sharesPerQuoteSize)?.sharesPerQuoteSize ?? 100;
  const demand = (): boolean => hints.some((s) => !s.quoteDemand || s.quoteDemand(ctx.sink.pendingCount()));
  let events = 0;
  let lastMinute = -1;

  const publishTrade = (trade: Trade): void => {
    ctx.setClock(trade.ts);
    ctx.seenSymbols.add(trade.symbol);
    ctx.eventBus.publish({ id: newEventId(), type: "TRADE_RECEIVED", ts: trade.ts, mode: "backtest", simulatedTs: trade.ts, payload: trade });
  };
  const publishQuote = (quote: Quote): void => {
    ctx.setClock(quote.ts);
    ctx.eventBus.publish({ id: newEventId(), type: "QUOTE_RECEIVED", ts: quote.ts, mode: "backtest", simulatedTs: quote.ts, payload: quote });
  };
  /** Fills orders the event's decisions placed, at the latest quote of their symbol. */
  const settle = (ts: number): void => {
    if (!ctx.sink.pendingCount()) return;
    for (const symbol of ctx.symbols) {
      if (!ctx.sink.pendingCount(symbol)) continue;
      const quote = ctx.symbolState.get(symbol)?.latestQuote;
      if (quote) ctx.sink.flushMarketAtQuote(quote, ts, sharesPerQuoteSize);
    }
    // An IOC with no quote to price it cannot rest.
    if (ctx.sink.pendingCount()) ctx.sink.expireAllPending();
  };
  const afterEvent = async (ts: number): Promise<void> => {
    settle(ts);
    events++;
    const minute = Math.floor(ts / MINUTE);
    if (minute !== lastMinute) {
      lastMinute = minute;
      ctx.onMinute(() => ctx.portfolioState.getSnapshot(), ts);
    }
    if (events % YIELD_EVERY_EVENTS === 0) await ctx.checkpoint();
  };

  for (const day of ctx.days) {
    const dayStart = easternMinuteMs(day.date, startMinute);
    const dayEnd = easternMinuteMs(day.date, Math.min(endMinute, day.closeMinute + 1));
    let loadedMinute = -1;
    let played = dayStart;
    let pending: Quote[] = [];
    for (let from = dayStart; from < dayEnd; from += TRADE_CHUNK_MS) {
      const to = Math.min(dayEnd, from + TRADE_CHUNK_MS);
      const perSymbol = await Promise.all(ctx.symbols.map((symbol) => ctx.source.trades(symbol, from, to)));
      const trades = perSymbol.reduce((all, list) => merge(all, list), [] as Trade[]);
      for (const trade of trades) {
        const minute = Math.floor(trade.ts / MINUTE);
        if (loadedMinute !== minute && demand()) {
          loadedMinute = minute;
          const chunks = await Promise.all(ctx.symbols.map((symbol) => ctx.source.quotes(symbol, minute * MINUTE, (minute + 1) * MINUTE)));
          // Quotes since demand began (the last played record) still lie ahead of the tape.
          pending = merge(pending, chunks.reduce((all, list) => merge(all, list), [] as Quote[]).filter((q) => q.ts >= played));
        }
        while (pending.length && pending[0].ts <= trade.ts) {
          const quote = pending.shift()!;
          played = quote.ts;
          publishQuote(quote);
          await afterEvent(quote.ts);
        }
        played = trade.ts;
        publishTrade(trade);
        await afterEvent(trade.ts);
      }
    }
  }
  return events;
}
