/**
 * runtime/correlationContinuationData.ts
 *
 * Historical tick tapes for the correlation-continuation backtest, for any
 * pair of symbols (the traded instrument and the confirming instrument).
 *
 * Trades are pulled once per symbol-day at full fidelity and stored as one gzip
 * file of [ts, price, size] rows: trades/{SYMBOL}/{date}@{startMinute}.jsonl.gz.
 * A start before 04:00 ET uses Alpaca's BOATS feed for the overnight hours and
 * SIP from 04:00; otherwise SIP only. Every file ends at the entry-window close
 * (15:00 ET plus one minute).
 *
 * Full quote history is ~15M NBBO updates per symbol-day, which the free data
 * plan (200 requests/min) cannot download. The strategy reads quotes only for
 * entry gates (spread, liquidity, staleness), fills, and exits, so the tape
 * fetches SIP quotes in one-minute chunks *on demand*: while a setup has a
 * boundary touch, an order is pending, or a position is open. The decision to
 * fetch uses only state built from records already played, so it adds no
 * look-ahead. Chunks are thinned to the last valid quote per 100 ms and cached,
 * so every experiment configuration replays the same quotes.
 *
 * Usage:
 *   ts-node src/runtime/correlationContinuationData.ts pull <start> <end> <SYM,SYM,...> [HH:MM start, default 09:30]
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { env } from "../config/env";
import { AlpacaHistoricalClient } from "../adapters/alpaca/historicalData";
import { alpacaGet } from "../adapters/alpaca/rest";
import { normalizeQuote } from "../adapters/alpaca/normalizer";
import { rfc3339ToEpochMs } from "../core/telemetry/clock";
import type { Quote, RawTick } from "../types/market";
import type { TapeRecord } from "../strategies/correlationContinuation/session";
import { easternTradingTime } from "../strategies/correlationContinuation/analysis";

const MINUTE = 60_000;
/** Last minute of trades kept per day (15:00 ET): entries stop and positions close there. */
const TAPE_END_MINUTE = 15 * 60 + 1;
const QUOTE_BUCKET_MS = 100;
/**
 * Sale conditions that do not set a last-sale price (average-price, derivatively
 * priced, out-of-sequence, prior-reference, contingent, official open/close
 * re-reports) and odd lots ("I"). Odd lots do not update the consolidated
 * last/high/low either; pre-market off-exchange odd lots print up to 2% away
 * from the market and would otherwise set the opening range.
 */
const EXCLUDED_CONDITIONS = new Set(["W", "4", "Z", "U", "P", "7", "V", "C", "N", "R", "H", "M", "Q", "9", "O", "I"]);
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})@(\d+)\.jsonl\.gz$/;

export const dataRoot = () => path.resolve(env.marketDataDir, "correlation-continuation");
const symbolDir = (symbol: string) => path.join(dataRoot(), "trades", symbol);
const tradeFile = (symbol: string, date: string, startMinute: number) =>
  path.join(symbolDir(symbol), `${date}@${startMinute}.jsonl.gz`);
const quoteFile = (symbol: string, minuteStart: number) =>
  path.join(dataRoot(), "quotes", symbol, `${minuteStart}.json`);

export interface MarketDay {
  date: string;
  closeMinute: number;
}

/** Traded instrument and confirming instrument. */
export interface Pair {
  trade: string;
  confirm: string;
}

/** Epoch ms of 00:00 America/New_York on `date`, DST-aware. */
export function easternMidnight(date: string): number {
  for (const offset of ["-04:00", "-05:00"]) {
    const ts = Date.parse(`${date}T00:00:00${offset}`);
    const et = easternTradingTime(ts);
    if (et.day === date && et.minute === 0) return ts;
  }
  throw new Error(`Cannot resolve Eastern midnight for ${date}`);
}

/** Regular sessions (with early closes) from Alpaca's trading calendar. */
export async function marketCalendar(start: string, end: string): Promise<MarketDay[]> {
  const base = env.alpacaPaperBaseUrl.replace(/\/v2\/?$/, "");
  const days = await alpacaGet<{ date: string; open: string; close: string }[]>(
    base, `/v2/calendar?start=${start}&end=${end}`, { key: env.alpacaApiKey, secret: env.alpacaApiSecret },
  );
  return days.map(({ date, close }) => {
    const [hour, minute] = close.split(":").map(Number);
    return { date, closeMinute: hour * 60 + minute };
  });
}

function eligible(record: RawTick): boolean {
  const conditions = record.c as string[] | undefined;
  return Number(record.p) > 0 && Number(record.s) > 0 && !conditions?.some((c) => EXCLUDED_CONDITIONS.has(c));
}

/** The stored file for a symbol-day that starts at or before `startMinute`, if any. */
export function dayFile(symbol: string, date: string, startMinute: number): string | null {
  if (!existsSync(symbolDir(symbol))) return null;
  for (const name of readdirSync(symbolDir(symbol))) {
    const match = DAY_FILE.exec(name);
    if (match && match[1] === date && Number(match[2]) <= startMinute) return path.join(symbolDir(symbol), name);
  }
  return null;
}

export function hasDay(pair: Pair, date: string, startMinute: number): boolean {
  return dayFile(pair.trade, date, startMinute) !== null && dayFile(pair.confirm, date, startMinute) !== null;
}

async function writeRows(file: string, rows: [number, number, number][]): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  await writeFile(temp, gzipSync(rows.map((row) => JSON.stringify(row)).join("\n") + "\n"));
  await rename(temp, file);
}

/** Pulls and stores one symbol-day of eligible trades. Returns rows written. */
export async function pullDay(client: AlpacaHistoricalClient, symbol: string, day: MarketDay, startMinute: number): Promise<number> {
  const midnight = easternMidnight(day.date);
  const start = midnight + startMinute * MINUTE;
  const preMarket = midnight + 4 * 60 * MINUTE;
  const end = midnight + Math.min(TAPE_END_MINUTE, day.closeMinute) * MINUTE;
  const [overnight, consolidated] = await Promise.all([
    // BOATS (Blue Ocean ATS) is the only overnight source; HistoricalFeed lists the backtest feeds.
    start < preMarket ? client.fetch("trades", symbol, start, preMarket, "boats" as never) : Promise.resolve([]),
    client.fetch("trades", symbol, Math.max(start, preMarket), end, "sip"),
  ]);
  const rows = [...overnight, ...consolidated].filter(eligible)
    .map((r) => [rfc3339ToEpochMs(r.t), Number(r.p), Number(r.s)] as [number, number, number])
    .sort((a, b) => a[0] - b[0]);
  await writeRows(tradeFile(symbol, day.date, startMinute), rows);
  return rows.length;
}

/** Splits the original merged QQQ/SPY day files (rows [ts, symbolIndex, price, size]) into per-symbol files. */
async function migrateMergedFiles(): Promise<void> {
  const dir = path.join(dataRoot(), "trades");
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const match = /^(\d{4}-\d{2}-\d{2})\.jsonl\.gz$/.exec(name);
    if (!match) continue;
    const rows = gunzipSync(await readFile(path.join(dir, name))).toString("utf8").split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as [number, number, number, number]);
    for (const [index, symbol] of ["QQQ", "SPY"].entries()) {
      await writeRows(tradeFile(symbol, match[1], 0), rows.filter((row) => row[1] === index).map(([ts, , price, size]) => [ts, price, size]));
    }
    await rm(path.join(dir, name));
    console.log(`${match[1]} split into per-symbol QQQ/SPY files`);
  }
}

/** Thinned, cached one-minute SIP quote chunk. */
class QuoteChunks {
  readonly fetched = { chunks: 0, cached: 0 };
  constructor(private readonly client = new AlpacaHistoricalClient()) {}

  async load(symbol: string, minuteStart: number): Promise<Quote[]> {
    const file = quoteFile(symbol, minuteStart);
    try {
      const quotes = JSON.parse(await readFile(file, "utf8")) as Quote[];
      this.fetched.cached++;
      return quotes;
    } catch { /* not cached */ }
    const raw = await this.client.fetch("quotes", symbol, minuteStart, minuteStart + MINUTE, "sip");
    const thinned = new Map<number, Quote>();
    for (const record of raw) {
      const quote = normalizeQuote({ ...record, S: symbol } as never);
      if (!(quote.bidPrice > 0) || !(quote.askPrice >= quote.bidPrice) || !(quote.bidSize > 0) || !(quote.askSize > 0)) continue;
      thinned.set(Math.floor(quote.ts / QUOTE_BUCKET_MS), quote);
    }
    const quotes = [...thinned.values()];
    await mkdir(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`; // pairs run as parallel processes sharing symbols
    await writeFile(temp, JSON.stringify(quotes));
    await rename(temp, file);
    this.fetched.chunks++;
    return quotes;
  }
}

/** Set by the session after every record: true when the next decisions need quotes. */
export interface QuoteDemand { active: boolean }

const quoteChunks = new QuoteChunks();
export const quoteStats = () => ({ ...quoteChunks.fetched });

function readDay(symbol: string, date: string, startMinute: number): { ts: number; price: number; size: number; symbol: string }[] {
  const file = dayFile(symbol, date, startMinute);
  if (!file) return [];
  const from = easternMidnight(date) + startMinute * MINUTE;
  return gunzipSync(readFileSync(file)).toString("utf8").split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as [number, number, number])
    .filter(([ts]) => ts >= from)
    .map(([ts, price, size]) => ({ ts, price, size, symbol }));
}

/**
 * Plays both symbols' stored trades for `days` from `startMinute` (ET) in time
 * order, with a minute status record (no halt or short restriction data is
 * available historically; the traded symbol is treated as easy to borrow) and
 * on-demand quotes for both symbols while `demand.active`.
 */
export async function* historicalTape(
  days: MarketDay[], demand: QuoteDemand, buyingPower: number, pair: Pair, startMinute = 0,
): AsyncGenerator<TapeRecord> {
  const symbols = [pair.trade, pair.confirm];
  for (const day of days) {
    if (!hasDay(pair, day.date, startMinute)) continue;
    const [first, second] = symbols.map((symbol) => readDay(symbol, day.date, startMinute));
    const trades: typeof first = [];
    for (let i = 0, j = 0; i < first.length || j < second.length;) {
      trades.push(j >= second.length || (i < first.length && first[i].ts <= second[j].ts) ? first[i++] : second[j++]);
    }
    let statusMinute = -1;
    let loadedMinute = -1;
    let played = 0; // timestamp of the last record yielded; the tape never goes back before it
    let pending: Quote[] = [];
    for (const { ts, price, size, symbol } of trades) {
      const minute = Math.floor(ts / MINUTE);
      if (demand.active && loadedMinute !== minute) {
        loadedMinute = minute;
        const chunks = await Promise.all(symbols.map((name) => quoteChunks.load(name, minute * MINUTE)));
        // Quotes since demand began (the last played record) still lie ahead of the tape.
        pending = [...pending, ...chunks.flat().filter((quote) => quote.ts >= played)].sort((a, b) => a.ts - b.ts);
      }
      while (pending.length && pending[0].ts <= ts) {
        const quote = pending.shift()!;
        if (demand.active) {
          played = quote.ts;
          yield { kind: "quote", ts: quote.ts, data: quote };
        }
      }
      if (minute !== statusMinute) {
        statusMinute = minute;
        yield { kind: "status", ts, halted: false, shortable: true, shortRestricted: false, buyingPower };
      }
      played = ts;
      yield { kind: "trade", ts, data: { symbol, ts, price, size, isoTs: "" } };
    }
    yield { kind: "clock", ts: easternMidnight(day.date) + Math.min(day.closeMinute, TAPE_END_MINUTE) * MINUTE };
  }
}

async function saveCalendar(days: MarketDay[]): Promise<void> {
  const file = path.join(dataRoot(), "calendar.json");
  const known = new Map<string, MarketDay>();
  try {
    for (const day of JSON.parse(await readFile(file, "utf8")) as MarketDay[]) known.set(day.date, day);
  } catch { /* first pull */ }
  for (const day of days) known.set(day.date, day);
  await writeFile(file, JSON.stringify([...known.values()].sort((a, b) => a.date.localeCompare(b.date)), null, 2));
}

async function main(): Promise<void> {
  const [command, start, end, symbolList, from = "09:30"] = process.argv.slice(2);
  if (command !== "pull" || !start || !end || !symbolList || !/^\d{2}:\d{2}$/.test(from)) {
    throw new Error("Usage: correlationContinuationData pull <startDate> <endDate> <SYM,SYM,...> [HH:MM]");
  }
  const [hour, minute] = from.split(":").map(Number);
  const startMinute = hour * 60 + minute;
  const symbols = symbolList.split(",").map((symbol) => symbol.trim().toUpperCase()).filter(Boolean);
  await mkdir(dataRoot(), { recursive: true });
  await migrateMergedFiles();
  const days = (await marketCalendar(start, end)).reverse();
  await saveCalendar(days);
  const client = new AlpacaHistoricalClient();
  // Each fetch pages sequentially, so overlap days to use a large (paid) request budget.
  // The shared rate limiter still caps the account's total requests per minute.
  const concurrency = env.alpacaDataRequestsPerMinute > 1_000 ? 8 : 1;
  const queue = [...days];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let day = queue.shift(); day; day = queue.shift()) await pullSessionDay(day);
  }));

  async function pullSessionDay(day: MarketDay): Promise<void> {
    await Promise.all(symbols.map(async (symbol) => {
      if (dayFile(symbol, day.date, startMinute)) return;
      const started = Date.now();
      try {
        const rows = await pullDay(client, symbol, day, startMinute);
        console.log(`${day.date} ${symbol} ${rows} trades in ${Math.round((Date.now() - started) / 1000)}s`);
      } catch (error) {
        console.error(`${day.date} ${symbol} FAILED ${error instanceof Error ? error.message : String(error)}`);
      }
    }));
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
