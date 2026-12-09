import type { AnalysisConfig } from "./analysis";
import { runContinuation, type TapeRecord } from "./session";

const DATE = "2025-01-03";
const at = (clock: string) => Date.parse(`${DATE}T${clock}-05:00`);

const analysis: Partial<AnalysisConfig> = {
  ticksPerBar: 2, rangeStartMinute: 595, overnightMinTrades: 4, emaShort: 2, emaTrend: 3, emaBroad: 6,
  emaSlopeLookback: 1, macdFast: 2, macdSlow: 4, macdSignal: 2, atrPeriod: 3, adxPeriod: 3,
  adxTrending: 0, adxRanging: 0, regimeWeights: { emaOrder: 1, emaSlope: 0, adx: 0, macd: 0, structure: 0, vwap: 0 },
  confirmationThreshold: 2, touchAtr: 0.15, minPriceIncrement: 0.01, correlationEnabled: false,
};
const config = { analysis, aiEnabled: false, volatilityFilter: false, maxMarketAgeMs: 60_000 };
const calendar = [{ date: DATE, closeMinute: 960, news: [], newsComplete: true }];

function trade(symbol: string, clock: string, price: number): TapeRecord {
  const ts = at(clock);
  return { kind: "trade", ts, data: { symbol, ts, isoTs: "", price, size: 10 } };
}

function quote(symbol: string, clock: string, bid: number, ask = bid + 0.01): TapeRecord {
  const ts = at(clock);
  return { kind: "quote", ts, data: {
    symbol, ts, isoTs: "", bidPrice: bid, askPrice: ask, bidSize: 50, askSize: 50,
    midPrice: (bid + ask) / 2, spread: ask - bid, microPrice: (bid + ask) / 2, imbalance: 0,
  } };
}

/** Bullish morning, QQQ then SPY touch the 100.00 range low, SPY confirms on completed candles. */
function setupTape(): TapeRecord[] {
  const tape: TapeRecord[] = [{ kind: "status", ts: at("09:50:00"), halted: false, shortable: true, shortRestricted: false, buyingPower: 100_000 }];
  const both = (clock: string, price: number) => tape.push(trade("QQQ", clock, price), trade("SPY", clock, price));
  for (let i = 0; i < 24; i++) both(`09:50:${String(i).padStart(2, "0")}`, 92 + i / 3);
  both("09:55:00", 100);
  both("09:56:00", 100.12);
  both("09:57:00", 100.05);
  both("09:59:00", 100.12);
  tape.push({ kind: "status", ts: at("10:00:00"), halted: false, shortable: true, shortRestricted: false, buyingPower: 100_000 });
  tape.push(trade("QQQ", "10:00:01", 100.005), trade("SPY", "10:00:10", 100.007), trade("SPY", "10:00:20", 100.10),
    trade("SPY", "10:00:30", 100.30), quote("QQQ", "10:00:39", 100.00), quote("SPY", "10:00:39", 100.34),
    trade("SPY", "10:00:40", 100.35));
  return tape;
}

describe("continuation session (platform event bus, risk sizing, IOC fills)", () => {
  /** Runs the setup, then a QQQ quote/print at `entry ± offset` stop distances one second apart. */
  async function exitAt(stopMultiple: number) {
    const probe = await runContinuation("probe", [...setupTape(), { kind: "clock" as const, ts: at("10:00:41") }], config, { sharesPerQuoteSize: 100, calendar });
    expect(probe.diagnostics.openQuantity).toBeGreaterThan(0);
    const entryPrice = 100.01 * 1.00005;
    const stopDistance = probe.diagnostics.lastAnalysis.markets.QQQ.candles.at(-1)!.atr!;
    const distance = Math.ceil(stopDistance / 0.01 - 1e-9) * 0.01;
    const bid = Math.round((entryPrice + stopMultiple * distance) * 100) / 100;
    // Exits need a fresh quote, so the 15:00 session close gets one too.
    const tape = [...setupTape(), quote("QQQ", "10:01:00", bid), trade("QQQ", "10:01:00", bid),
      quote("QQQ", "15:00:00", bid), { kind: "clock" as const, ts: at("15:00:00") }];
    return runContinuation("exit", tape, config, { sharesPerQuoteSize: 100, calendar });
  }

  it("enters long on SPY confirmation, sizes to the $25 budget and exits at the 1:1 target", async () => {
    const result = await exitAt(1.02);
    expect(result.trades).toHaveLength(1);
    const [roundTrip] = result.trades;
    expect(roundTrip).toMatchObject({ direction: "long", reason: "target", entryTs: at("10:00:40"), exitTs: at("10:01:00") });
    expect(roundTrip.entryPrice).toBeCloseTo(100.01 * 1.00005, 6); // ask + 0.5 bp slippage
    // Risk at the stop, including spread, slippage and commissions, stays inside $25.
    expect(roundTrip.qty * roundTrip.stopDistance).toBeLessThanOrEqual(25);
    expect(roundTrip.qty * roundTrip.stopDistance).toBeGreaterThan(20);
    expect(roundTrip.pnl).toBeGreaterThan(20);
    expect(roundTrip.pnl).toBeLessThan(27);
    expect(result.metrics).toMatchObject({ trades: 1, winRate: 1 });
    expect(result.metrics.netPnl).toBeCloseTo(roundTrip.pnl, 6);
    expect(result.diagnostics.funnel).toMatchObject({ touchTrade: 1, touchConfirm: 1, paired: 1, confirmed: 1, candidates: 1 });
  });

  it("stops out for roughly the $25 budget and never widens the stop", async () => {
    const result = await exitAt(-1.02);
    expect(result.trades).toHaveLength(1);
    const [roundTrip] = result.trades;
    expect(roundTrip.reason).toBe("stop");
    expect(roundTrip.pnl).toBeLessThan(-20);
    expect(roundTrip.pnl).toBeGreaterThan(-27);
    expect(result.days[0]).toMatchObject({ date: DATE, trades: 1, eligible: true });
  });

  it("does not exit inside the stop/target band", async () => {
    const result = await exitAt(0.5);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].reason).toBe("session_close"); // closed by the 15:00 clock instead
  });

  it("trades any configured pair on its traded symbol", async () => {
    const rename = { QQQ: "XLK", SPY: "QQQ" } as Record<string, string>;
    const tape = [...setupTape(), quote("QQQ", "10:01:00", 103), trade("QQQ", "10:01:00", 103), { kind: "clock" as const, ts: at("15:00:00") }]
      .map((record) => record.kind === "trade" || record.kind === "quote"
        ? { ...record, data: { ...record.data, symbol: rename[record.data.symbol] } } as TapeRecord : record);
    const result = await runContinuation("pair", tape, { ...config, analysis: { ...analysis, pair: { trade: "XLK", confirm: "QQQ" } } },
      { sharesPerQuoteSize: 100, calendar });
    expect(result.pair).toEqual({ trade: "XLK", confirm: "QQQ" });
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0]).toMatchObject({ direction: "long", reason: "target" });
    expect(Object.keys(result.diagnostics.lastAnalysis.markets).sort()).toEqual(["QQQ", "XLK"]);
  });

  it("opens no position when the news calendar is incomplete", async () => {
    const tape = [...setupTape(), quote("QQQ", "10:01:00", 103), trade("QQQ", "10:01:00", 103)];
    const result = await runContinuation("no-news", tape, config, {
      sharesPerQuoteSize: 100, calendar: [{ ...calendar[0], newsComplete: false }],
    });
    expect(result.trades).toHaveLength(0);
    expect(result.diagnostics.gates).toMatchObject({ news_calendar_missing: 1 });
  });
});
