jest.mock("../../config/env", () => {
  const path = jest.requireActual<typeof import("node:path")>("node:path");
  const os = jest.requireActual<typeof import("node:os")>("node:os");
  return { env: { marketDataDir: path.join(os.tmpdir(), `cc-data-test-${process.pid}`), logLevel: "error", alpacaDataRequestsPerMinute: 190 } };
});
const mockFetch = jest.fn();
jest.mock("../../adapters/alpaca/historicalData", () => ({
  AlpacaHistoricalClient: class { fetch(...args: unknown[]) { return mockFetch(...args); } },
}));

import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { dataRoot, easternMidnight, hasDay, historicalTape, type QuoteDemand } from "../../runtime/correlationContinuationData";
import type { TapeRecord } from "../../strategies/correlationContinuation/session";

const DATE = "2026-11-24";
const MIDNIGHT = easternMidnight(DATE);
const T0 = MIDNIGHT + 10 * 3_600_000; // 10:00 ET
const day = { date: DATE, closeMinute: 960 };

function rawQuote(ts: number, bid: number) {
  return { t: new Date(ts).toISOString(), bp: bid, ap: bid + 0.01, bs: 3, as: 4, bx: "Q", ax: "Q" };
}

const PAIR = { trade: "QQQ", confirm: "SPY" };

async function collect(demand: QuoteDemand, activateAfterTrades = Infinity, startMinute = 600): Promise<TapeRecord[]> {
  const records: TapeRecord[] = [];
  let trades = 0;
  for await (const record of historicalTape([day], demand, 100_000, PAIR, startMinute)) {
    records.push(record);
    if (record.kind === "trade" && ++trades >= activateAfterTrades) demand.active = true;
  }
  return records;
}

function writeDay(symbol: string, startMinute: number, rows: number[][]): void {
  const dir = path.join(dataRoot(), "trades", symbol);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${DATE}@${startMinute}.jsonl.gz`), gzipSync(rows.map((row) => JSON.stringify(row)).join("\n") + "\n"));
}

beforeAll(() => {
  // Per-symbol [ts, price, size] files; the tape merges them in time order (trade symbol first on ties).
  writeDay("QQQ", 0, [[T0 - 600_000, 599, 100], [T0 + 1_000, 600, 100], [T0 + 30_000, 600.1, 100]]);
  writeDay("SPY", 0, [[T0 + 1_000, 680, 200], [T0 + 61_000, 680.2, 100]]);
});

afterAll(() => rmSync(dataRoot(), { recursive: true, force: true }));

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (_kind: string, symbol: string, start: number) => [
    rawQuote(start + 500, symbol === "QQQ" ? 599.9 : 679.9),
    rawQuote(start + 520, symbol === "QQQ" ? 599.95 : 679.95), // same 100 ms bucket: thinned away
    rawQuote(start + 20_000, symbol === "QQQ" ? 600.0 : 680.0),
    rawQuote(start + 40_000, symbol === "QQQ" ? 0 : 680.1), // invalid bid: dropped
  ]);
});

describe("correlation-continuation historical tape", () => {
  it("resolves Eastern midnight across the DST change", () => {
    expect(new Date(easternMidnight("2026-10-30")).toISOString()).toBe("2026-10-30T04:00:00.000Z");
    expect(new Date(easternMidnight("2026-11-02")).toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });

  it("starts each day at the requested minute and needs both symbols' files", async () => {
    const all = await collect({ active: false }, Infinity, 0);
    expect(all.filter((r) => r.kind === "trade").map((r) => r.ts - T0)).toEqual([-600_000, 1_000, 1_000, 30_000, 61_000]);
    const fromTen = await collect({ active: false });
    expect(fromTen.filter((r) => r.kind === "trade")).toHaveLength(4);
    expect(hasDay(PAIR, DATE, 570)).toBe(true); // files starting at 00:00 cover a 09:30 start
    expect(hasDay({ trade: "XLK", confirm: "QQQ" }, DATE, 570)).toBe(false);
  });

  it("plays trades in order with minute status records and no quotes while nothing needs them", async () => {
    const records = await collect({ active: false });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(records.filter((r) => r.kind === "quote")).toHaveLength(0);
    expect(records.filter((r) => r.kind === "trade").map((r) => r.ts)).toEqual([T0 + 1_000, T0 + 1_000, T0 + 30_000, T0 + 61_000]);
    expect(records.filter((r) => r.kind === "status")).toHaveLength(2);
    expect(records.at(-1)).toEqual({ kind: "clock", ts: MIDNIGHT + 901 * 60_000 });
    expect(records.every((r, i) => i === 0 || r.ts >= records[i - 1].ts)).toBe(true);
  });

  it("fetches quote chunks only once demand starts, never replays the past, and serves later runs from cache", async () => {
    const records = await collect({ active: false }, 2);
    const quotes = records.filter((r): r is Extract<TapeRecord, { kind: "quote" }> => r.kind === "quote");
    // Demand starts after the 10:00:01 trades, so the 10:00:00.5 quotes are already in the past and
    // skipped. Quotes between demand starting and the next trade are kept, and so are the next
    // minute's quotes before its first trade. Thinning keeps the last quote per 100 ms bucket
    // (+520 ms, not +500 ms) and the zero bid never appears.
    expect(quotes.map((q) => [q.data.symbol, q.ts - T0])).toEqual([
      ["QQQ", 20_000], ["SPY", 20_000], ["SPY", 40_000], ["QQQ", 60_520], ["SPY", 60_520],
    ]);
    expect(quotes[0].data.bidPrice).toBe(600);
    expect(records.every((r, i) => i === 0 || r.ts >= records[i - 1].ts)).toBe(true);
    expect(quotes.every((q) => q.data.ts === q.ts)).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(4); // two minutes x two symbols

    const again = await collect({ active: true });
    expect(mockFetch).toHaveBeenCalledTimes(4); // every chunk now comes from the cache
    // Demand from the first record also plays the 10:00:00.5 quotes ahead of the first trade.
    expect(again.filter((r) => r.kind === "quote")).toHaveLength(7);
    expect(again.every((r, i) => i === 0 || r.ts >= again[i - 1].ts)).toBe(true);
  });
});
