import { CorrelationAnalysis, type AnalysisConfig } from "./analysis";

const DATE = "2025-01-03";
const at = (clock: string) => Date.parse(`${DATE}T${clock}-05:00`);

function add(analysis: CorrelationAnalysis, symbol: "QQQ" | "SPY", clock: string, price: number): void {
  const ts = at(clock);
  analysis.ingestTrade({ symbol, ts, isoTs: new Date(ts).toISOString(), price, size: 10 });
}

function both(analysis: CorrelationAnalysis, clock: string, price: number): void {
  add(analysis, "QQQ", clock, price);
  add(analysis, "SPY", clock, price);
}

const testConfig: Partial<AnalysisConfig> = {
  ticksPerBar: 2,
  rangeStartMinute: 595,
  overnightMinTrades: 4,
  emaShort: 2,
  emaTrend: 3,
  emaBroad: 6,
  emaSlopeLookback: 1,
  macdFast: 2,
  macdSlow: 4,
  macdSignal: 2,
  atrPeriod: 3,
  adxPeriod: 3,
  adxTrending: 0,
  adxRanging: 0,
  regimeWeights: { emaOrder: 1, emaSlope: 0, adx: 0, macd: 0, structure: 0, vwap: 0 },
  confirmationThreshold: 2,
  touchAtr: 0.15,
  minPriceIncrement: 0.01,
  correlationEnabled: false,
};

function beforeOpen(analysis: CorrelationAnalysis, transform = (price: number) => price): void {
  for (let i = 0; i < 24; i++) {
    both(analysis, `09:50:${String(i).padStart(2, "0")}`, transform(92 + i / 3));
  }
  both(analysis, "09:55:00", transform(100));
  both(analysis, "09:56:00", transform(100.12));
  both(analysis, "09:57:00", transform(100.05));
  both(analysis, "09:59:00", transform(100.12));
}

describe("QQQ/SPY trade-print analysis", () => {
  it("builds independent tick bars and confirms only on a completed post-touch SPY candle", () => {
    const analysis = new CorrelationAnalysis(testConfig);
    beforeOpen(analysis);
    add(analysis, "QQQ", "10:00:01", 100.005);
    expect(analysis.snapshot()).toMatchObject({
      rangeReady: true, regime: "bullish", setup: { touches: { QQQ: at("10:00:01") }, pairedAt: null },
    });
    add(analysis, "SPY", "10:00:10", 100.007);
    add(analysis, "SPY", "10:00:20", 100.10);
    add(analysis, "SPY", "10:00:30", 100.30);
    expect(analysis.snapshot().markets.SPY.candles.at(-1)).toMatchObject({ ts: at("10:00:20"), trades: 2 });
    expect(analysis.snapshot().markets.QQQ.candles.at(-1)?.ts).toBe(at("09:59:00"));
    expect(analysis.evaluate(at("10:00:30"))).toBeNull();
    add(analysis, "SPY", "10:00:40", 100.35);
    expect(analysis.evaluate(at("10:00:40"))).toMatchObject({
      direction: "long", ts: at("10:00:40"), price: 100.005,
      key: `${DATE}:long:${at("10:00:01")}:${at("10:00:10")}`,
    });
    expect(analysis.evaluate(at("10:06:00"))).toBeNull();
  });

  it("requires the SPY rejection in the opposite direction for a short", () => {
    const analysis = new CorrelationAnalysis(testConfig);
    beforeOpen(analysis, (price) => 200 - price);
    add(analysis, "QQQ", "10:00:01", 99.995);
    add(analysis, "SPY", "10:00:10", 99.993);
    add(analysis, "SPY", "10:00:20", 99.90);
    add(analysis, "SPY", "10:00:30", 99.70);
    add(analysis, "SPY", "10:00:40", 99.65);
    expect(analysis.evaluate(at("10:00:40"))).toMatchObject({ direction: "short", price: 99.995 });
  });

  it("classifies the regime on time bars when trendBarMs is set, leaving tick candles for confirmation", () => {
    const analysis = new CorrelationAnalysis({ ...testConfig, trendBarMs: 60_000, emaShort: 1, emaTrend: 2, emaBroad: 3 });
    for (let minute = 0; minute < 8; minute++) {
      const clock = `09:${String(50 + minute).padStart(2, "0")}`;
      both(analysis, `${clock}:00`, 100 + minute * 0.1);
      both(analysis, `${clock}:30`, 100.05 + minute * 0.1);
    }
    const snapshot = analysis.snapshot();
    // 8 one-minute buckets -> 7 completed time bars (the 8th completes on the next minute's first print).
    expect(snapshot.markets.QQQ.trendCandle).toMatchObject({ startedAt: at("09:56:00") });
    expect(snapshot.markets.QQQ.regime).toBe("bullish");
    expect(snapshot.markets.QQQ.candles.at(-1)?.trades).toBe(2); // tick candles still every 2 prints
    expect(() => new CorrelationAnalysis({ ...testConfig, pair: { trade: "QQQ", confirm: "QQQ" } })).toThrow(RangeError);
  });

  it("fails closed for missing overnight data under default coverage", () => {
    const analysis = new CorrelationAnalysis({ ...testConfig, rangeStartMinute: 0 });
    beforeOpen(analysis);
    both(analysis, "10:00:00", 100.01);
    expect(analysis.snapshot()).toMatchObject({
      rangeReady: false,
      rangeReason: "QQQ opening range coverage is incomplete",
    });
    expect(analysis.evaluate(at("10:00:00"))).toBeNull();
  });

  it("freezes each symbol through subsequent highs and clears touches on a completed trade", () => {
    const analysis = new CorrelationAnalysis(testConfig);
    beforeOpen(analysis);
    add(analysis, "QQQ", "10:00:00", 100.005);
    add(analysis, "SPY", "10:00:02", 100.005);
    add(analysis, "SPY", "10:01:00", 101);
    add(analysis, "QQQ", "10:01:30", 102);
    expect(analysis.snapshot()).toMatchObject({
      markets: { QQQ: { range: { low: 100, high: 100.12 } }, SPY: { range: { low: 100, high: 100.12 } } },
    });
    analysis.tradeClosed(at("10:01:30"));
    expect(analysis.snapshot()).toMatchObject({
      setup: null,
      markets: { QQQ: { range: { low: 100, high: 102 } }, SPY: { range: { low: 100, high: 101 } } },
    });
    both(analysis, "10:02:00", 100.005);
    expect(analysis.snapshot().setup).toBeNull();
  });

  it("correlates completed adjacent minutes with prices on both tapes only", () => {
    const analysis = new CorrelationAnalysis({ correlationLookbackMinutes: 5, minCorrelationSamples: 2 });
    both(analysis, "08:00:01", 100);
    both(analysis, "08:01:01", 101);
    add(analysis, "QQQ", "08:02:01", 170);
    both(analysis, "08:03:01", 103);
    both(analysis, "08:04:01", 102);
    expect(analysis.snapshot().correlation).toBeNull();
    add(analysis, "SPY", "08:05:01", 200);
    expect(analysis.snapshot()).toMatchObject({ correlationSamples: 2, relativeStrength: 0 });
    expect(analysis.snapshot().correlation).toBeCloseTo(1);
  });

  it("requires a post-cooldown approach after a completed trade", () => {
    const analysis = new CorrelationAnalysis(testConfig);
    beforeOpen(analysis);
    both(analysis, "10:00:00", 100.005);
    analysis.tradeClosed(at("10:00:01"));
    both(analysis, "10:04:59", 100.005);
    both(analysis, "10:05:02", 100.005);
    expect(analysis.snapshot().setup?.touches).toEqual({});
    both(analysis, "10:05:03", 100.12);
    both(analysis, "10:05:04", 100.005);
    expect(analysis.snapshot().setup?.touches).toEqual({ QQQ: at("10:05:04"), SPY: at("10:05:04") });
  });

  it.each([
    ["rolling", 100.20],
    ["since_previous_trade", 100.18],
  ] as const)("clips %s recalibration to the selected trade history", (recalibration, expectedLow) => {
    const analysis = new CorrelationAnalysis({ ...testConfig, recalibration, rollingRangeMinutes: 2 });
    beforeOpen(analysis);
    both(analysis, "10:00:00", 100.30);
    analysis.tradeClosed(at("10:00:01"));
    both(analysis, "10:00:30", 100.18);
    both(analysis, "10:01:30", 100.20);
    both(analysis, "10:03:20", 100.40);
    analysis.tradeClosed(at("10:03:20"));
    expect(analysis.snapshot().markets.QQQ.range).toMatchObject({ low: expectedLow, high: 100.40 });
  });
});
