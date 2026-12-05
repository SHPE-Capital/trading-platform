import { WilderAdx } from "../../services/indicators/adx";
import { WilderAtr } from "../../services/indicators/atr";
import { updateEMA } from "../../services/indicators/ema";
import type { Trade } from "../../types/market";

const MINUTE = 60_000;
/** Internal roles: the traded instrument and the confirming instrument (QQQ and SPY by default). */
const ROLES = ["trade", "confirm"] as const;
const TRADE_ONLY = ["trade"] as const;
type Role = typeof ROLES[number];
export type Direction = "long" | "short";
export type Regime = "bullish" | "bearish" | "ranging" | "uncertain";
type RegimeFactor = "emaOrder" | "emaSlope" | "adx" | "macd" | "structure" | "vwap";
type ConfirmationFactor = "directionalClose" | "consecutiveCloses" | "breakSwing" | "histogram" | "distance" | "emaSlope";

export interface AnalysisConfig {
  ticksPerBar: number;
  rangeStartMinute: number;
  rangeEndMinute: number;
  overnightStartToleranceMinutes: number;
  overnightMaxGapMinutes: number;
  overnightMinTrades: number;
  regularOpenMinute: number;
  regularCloseMinute: number;
  cooldownMs: number;
  emaShort: number;
  emaTrend: number;
  emaBroad: number;
  emaSlopeLookback: number;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  atrPeriod: number;
  adxPeriod: number;
  adxRanging: number;
  adxTrending: number;
  flatSlopeAtr: number;
  weakMacdAtr: number;
  rangingCrossCount: number;
  structureLookback: number;
  swingLookback: number;
  consecutiveCloses: number;
  regimeWeights: Record<RegimeFactor, number>;
  regimeThreshold: number;
  regimeMargin: number;
  maxCandleAgeMs: number;
  minPriceIncrement: number;
  touchAtr: number;
  touchWindowMs: number;
  confirmationWindowMs: number;
  penetrationAtr: number;
  sustainedBreakoutMs: number;
  confirmationDistanceAtr: number;
  confirmationThreshold: number;
  confirmationWeights: Record<ConfirmationFactor, number>;
  lateEntryAtr: number;
  opposingMomentumAtr: number;
  correlationEnabled: boolean;
  correlationLookbackMinutes: number;
  minCorrelationSamples: number;
  minCorrelation: number;
  spyConfirmationEnabled: boolean;
  /**
   * Keep a touched setup alive while the joint regime dips to ranging/uncertain
   * during the retracement itself, as long as the broad trend (EMA trend vs broad
   * order and broad slope) holds on every required symbol. An opposite regime or
   * a broad-trend break still invalidates it.
   */
  retracementHold: boolean;
  recalibration: "expanding" | "rolling" | "since_previous_trade";
  rollingRangeMinutes: number;
  snapshotCandles: number;
  /** Traded instrument and confirming instrument. */
  pair: { trade: string; confirm: string };
  /**
   * 0: regime and broad-trend checks run on the tick candles (the original spec).
   * Otherwise they run on time bars of this length (e.g. 60_000), while tick
   * candles keep driving confirmation, touch tolerance and stop ATR.
   */
  trendBarMs: number;
}

export const defaultAnalysisConfig: AnalysisConfig = {
  ticksPerBar: 1000,
  rangeStartMinute: 0,
  rangeEndMinute: 600,
  overnightStartToleranceMinutes: 10,
  // SPY prints on the BOATS overnight venue go quiet for 9-13 minutes on normal
  // nights (Nov 2026); pre-market gaps stay under 3. A feed outage still fails
  // the 10-minute start tolerance or shows as a far longer gap.
  overnightMaxGapMinutes: 20,
  overnightMinTrades: 1000,
  regularOpenMinute: 570,
  regularCloseMinute: 960,
  cooldownMs: 5 * MINUTE,
  emaShort: 9,
  emaTrend: 20,
  emaBroad: 50,
  emaSlopeLookback: 3,
  macdFast: 12,
  macdSlow: 26,
  macdSignal: 9,
  atrPeriod: 14,
  adxPeriod: 14,
  adxRanging: 20,
  adxTrending: 25,
  flatSlopeAtr: 0.035,
  weakMacdAtr: 0.10,
  rangingCrossCount: 2,
  structureLookback: 3,
  swingLookback: 5,
  consecutiveCloses: 2,
  regimeWeights: { emaOrder: 3, emaSlope: 2, adx: 1, macd: 1, structure: 1, vwap: 1 },
  regimeThreshold: 0.60,
  regimeMargin: 0.15,
  maxCandleAgeMs: 20 * MINUTE,
  minPriceIncrement: 0.01,
  touchAtr: 0.10,
  touchWindowMs: 5 * MINUTE,
  confirmationWindowMs: 5 * MINUTE,
  penetrationAtr: 0.50,
  sustainedBreakoutMs: MINUTE,
  confirmationDistanceAtr: 0.20,
  confirmationThreshold: 4,
  confirmationWeights: {
    directionalClose: 1, consecutiveCloses: 1, breakSwing: 1, histogram: 1, distance: 1, emaSlope: 1,
  },
  lateEntryAtr: 0.75,
  opposingMomentumAtr: 0.35,
  correlationEnabled: true,
  correlationLookbackMinutes: 30,
  minCorrelationSamples: 25,
  minCorrelation: 0.60,
  spyConfirmationEnabled: true,
  retracementHold: true,
  recalibration: "expanding",
  rollingRangeMinutes: 120,
  snapshotCandles: 12,
  pair: { trade: "QQQ", confirm: "SPY" },
  trendBarMs: 0,
};

const ET = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
let lastUtcMinute = NaN;
let lastEasternMinute: Readonly<{ day: string; minute: number }>;

export function easternTradingTime(ts: number): Readonly<{ day: string; minute: number }> {
  const utcMinute = Math.floor(ts / MINUTE);
  if (utcMinute !== lastUtcMinute) {
    const parts = Object.fromEntries(ET.formatToParts(ts).map(({ type, value }) => [type, value]));
    lastEasternMinute = Object.freeze({
      day: `${parts.year}-${parts.month}-${parts.day}`,
      minute: Number(parts.hour) * 60 + Number(parts.minute),
    });
    lastUtcMinute = utcMinute;
  }
  return lastEasternMinute;
}

interface Extrema { high: number; low: number }
interface Range extends Extrema { midpoint: number; width: number }
interface Coverage {
  firstTs: number | null;
  lastTs: number | null;
  maxGapMs: number;
  trades: number;
}
interface Ohlcv extends Extrema {
  startedAt: number;
  ts: number;
  open: number;
  close: number;
  volume: number;
  trades: number;
}
interface Candle extends Ohlcv {
  emaShort: number | null;
  emaTrend: number | null;
  emaBroad: number | null;
  emaShortSlope: number | null;
  emaBroadSlope: number | null;
  macd: number | null;
  macdSignal: number | null;
  histogram: number | null;
  histogramChange: number | null;
  adx: number | null;
  atr: number | null;
  vwap: number | null;
}
interface DirectionalAssessment {
  regime: Regime;
  longScore: number;
  shortScore: number;
  swingHigh: number | null;
  swingLow: number | null;
}
interface MarketSnapshot extends DirectionalAssessment {
  price: number | null;
  lastTradeTs: number | null;
  range: Range | null;
  coverage: Coverage;
  distanceFromLow: number | null;
  distanceFromHigh: number | null;
  rangePosition: number | null;
  sessionVwap: number | null;
  candles: Candle[];
  /** Latest time bar when trend bars are enabled. */
  trendCandle: Candle | null;
}
export interface Candidate {
  ts: number;
  direction: Direction;
  atr: number;
  price: number;
  key: string;
}
export interface AnalysisSnapshot {
  day: string | null;
  ts: number;
  rangeReady: boolean;
  rangeReason: string | null;
  regime: Regime;
  regimeChanges: { ts: number; regime: Regime }[];
  correlation: number | null;
  correlationSamples: number;
  relativeStrength: number | null;
  setup: {
    direction: Direction;
    /** Touch timestamps keyed by ticker. */
    touches: Readonly<Partial<Record<string, number>>>;
    pairedAt: number | null;
    confirmation: Record<ConfirmationFactor, boolean> | null;
    confirmationScore: number | null;
  } | null;
  pair: { trade: string; confirm: string };
  /** Keyed by ticker. */
  markets: Record<string, MarketSnapshot>;
}

function extrema(value: Extrema | null, price: number): Extrema {
  if (!value) return { low: price, high: price };
  value.low = Math.min(value.low, price);
  value.high = Math.max(value.high, price);
  return value;
}

function freezeRange(bounds: Extrema | null): Range | null {
  if (!bounds || bounds.high <= bounds.low) return null;
  return { ...bounds, midpoint: (bounds.high + bounds.low) / 2, width: bounds.high - bounds.low };
}

/** Timestamped monotonic extrema queues give exact print-based rolling ranges. */
class RollingExtrema {
  private lows: { ts: number; price: number }[] = [];
  private highs: { ts: number; price: number }[] = [];
  private lowHead = 0;
  private highHead = 0;

  add(ts: number, price: number, cutoff: number): void {
    this.evict(cutoff);
    while (this.lows.length > this.lowHead && this.lows.at(-1)!.price >= price) this.lows.pop();
    while (this.highs.length > this.highHead && this.highs.at(-1)!.price <= price) this.highs.pop();
    this.lows.push({ ts, price });
    this.highs.push({ ts, price });
  }

  get(cutoff: number): Extrema | null {
    this.evict(cutoff);
    if (this.lowHead === this.lows.length) return null;
    return { low: this.lows[this.lowHead].price, high: this.highs[this.highHead].price };
  }

  private evict(cutoff: number): void {
    while (this.lowHead < this.lows.length && this.lows[this.lowHead].ts < cutoff) this.lowHead++;
    while (this.highHead < this.highs.length && this.highs[this.highHead].ts < cutoff) this.highHead++;
    if (this.lowHead > 1024 && this.lowHead * 2 >= this.lows.length) {
      this.lows = this.lows.slice(this.lowHead);
      this.lowHead = 0;
    }
    if (this.highHead > 1024 && this.highHead * 2 >= this.highs.length) {
      this.highs = this.highs.slice(this.highHead);
      this.highHead = 0;
    }
  }
}

class Ema {
  private count = 0;
  private sum = 0;
  private value: number | null = null;

  constructor(private readonly period: number) {}

  update(value: number): number | null {
    if (this.value !== null) {
      this.value = updateEMA(value, this.value, this.period);
    } else {
      this.count++;
      this.sum += value;
      if (this.count === this.period) this.value = this.sum / this.period;
    }
    return this.value;
  }
}

function diff(current: number | null, prior: number | null | undefined): number | null {
  return current === null || prior == null ? null : current - prior;
}

function numeric(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

function scoreWeight<T extends string>(factors: Record<T, boolean>, weights: Record<T, number>): number {
  return (Object.keys(factors) as T[]).reduce((score, factor) => score + (factors[factor] ? weights[factor] : 0), 0);
}

function countCrossings(values: (number | null)[]): number {
  let previous = 0;
  let crosses = 0;
  for (const value of values) {
    if (!value) continue;
    const sign = Math.sign(value);
    if (previous && sign !== previous) crosses++;
    previous = sign;
  }
  return crosses;
}

/** One bar stream (tick candles or time bars) with its own indicator state. */
class Series {
  private readonly emaShort: Ema;
  private readonly emaTrend: Ema;
  private readonly emaBroad: Ema;
  private readonly macdFast: Ema;
  private readonly macdSlow: Ema;
  private readonly macdSignal: Ema;
  private readonly atr: WilderAtr;
  private readonly adx: WilderAdx;
  readonly candles: Candle[] = [];

  constructor(private readonly config: AnalysisConfig, private readonly historyLimit: number) {
    this.emaShort = new Ema(config.emaShort);
    this.emaTrend = new Ema(config.emaTrend);
    this.emaBroad = new Ema(config.emaBroad);
    this.macdFast = new Ema(config.macdFast);
    this.macdSlow = new Ema(config.macdSlow);
    this.macdSignal = new Ema(config.macdSignal);
    this.atr = new WilderAtr(config.atrPeriod);
    this.adx = new WilderAdx(config.adxPeriod);
  }

  get last(): Candle | undefined { return this.candles.at(-1); }

  add(ohlcv: Ohlcv, vwap: number | null): Candle {
    const emaShort = this.emaShort.update(ohlcv.close);
    const emaTrend = this.emaTrend.update(ohlcv.close);
    const emaBroad = this.emaBroad.update(ohlcv.close);
    const macd = diff(this.macdFast.update(ohlcv.close), this.macdSlow.update(ohlcv.close));
    const macdSignal = macd === null ? null : this.macdSignal.update(macd);
    const histogram = diff(macd, macdSignal);
    const candle: Candle = {
      ...ohlcv, emaShort, emaTrend, emaBroad, macd, macdSignal, histogram,
      emaShortSlope: diff(emaShort, this.last?.emaShort),
      emaBroadSlope: diff(emaBroad, this.candles.at(-this.config.emaSlopeLookback)?.emaBroad),
      histogramChange: diff(histogram, this.last?.histogram),
      adx: numeric(this.adx.update(ohlcv).adx),
      atr: numeric(this.atr.update(ohlcv)),
      vwap,
    };
    this.candles.push(candle);
    if (this.candles.length > this.historyLimit) this.candles.shift();
    return candle;
  }
}

function startBar(ts: number, price: number): Ohlcv {
  return { startedAt: ts, ts, open: price, close: price, high: price, low: price, volume: 0, trades: 0 };
}

function extendBar(bar: Ohlcv, ts: number, price: number, size: number): void {
  extrema(bar, price);
  bar.ts = ts;
  bar.close = price;
  bar.volume += size;
  bar.trades++;
}

class MarketAnalysis {
  private partial: Ohlcv | null = null;
  private partialTrend: Ohlcv | null = null;
  private trendBucket = -1;
  private readonly tick: Series;
  /** Time bars for regime and broad trend; null when they run on tick candles. */
  private readonly trend: Series | null;
  private minute = -1;
  readonly minuteCloses = new Map<number, number>();
  private volume = 0;
  private priceVolume = 0;
  private rolling = new RollingExtrema();
  private full: Extrema | null = null;
  private initial: Extrema | null = null;
  private sinceClose: Extrema | null = null;
  price: number | null = null;
  lastTradeTs: number | null = null;
  range: Range | null = null;
  coverage: Coverage = { firstTs: null, lastTs: null, maxGapMs: 0, trades: 0 };
  assessment: DirectionalAssessment = { regime: "uncertain", longScore: 0, shortScore: 0, swingHigh: null, swingLow: null };
  /** Short-term swing extremes from the tick candles, for confirmation. */
  swingHigh: number | null = null;
  swingLow: number | null = null;

  constructor(private readonly config: AnalysisConfig) {
    const historyLimit = Math.max(
      config.snapshotCandles, config.emaSlopeLookback + 1, config.structureLookback * 2,
      config.swingLookback + 1, config.consecutiveCloses + 1, 12,
    );
    this.tick = new Series(config, historyLimit);
    this.trend = config.trendBarMs > 0 ? new Series(config, historyLimit) : null;
  }

  newDay(): void {
    this.partial = null;
    this.partialTrend = null;
    this.trendBucket = -1;
    this.minute = -1;
    this.minuteCloses.clear();
    this.volume = 0;
    this.priceVolume = 0;
    this.rolling = new RollingExtrema();
    this.full = null;
    this.initial = null;
    this.sinceClose = null;
    this.price = null;
    this.lastTradeTs = null;
    this.range = null;
    this.coverage = { firstTs: null, lastTs: null, maxGapMs: 0, trades: 0 };
  }

  get candles(): Candle[] { return this.tick.candles; }
  get lastCandle(): Candle | undefined { return this.tick.last; }
  /** The bar the regime and broad-trend checks use. */
  get trendCandle(): Candle | undefined { return (this.trend ?? this.tick).last; }
  get sessionVwap(): number | null { return this.volume ? this.priceVolume / this.volume : null; }

  add(trade: Trade, etMinute: number): boolean {
    const { ts, price, size } = trade;
    const minute = Math.floor(ts / MINUTE);
    if (minute !== this.minute) {
      const cutoff = minute - this.config.correlationLookbackMinutes - 2;
      for (const stamp of this.minuteCloses.keys()) {
        if (stamp >= cutoff) break;
        this.minuteCloses.delete(stamp);
      }
      this.minute = minute;
    }
    this.minuteCloses.set(minute, price);
    this.price = price;
    this.lastTradeTs = ts;
    if (etMinute >= this.config.rangeStartMinute) {
      this.full = extrema(this.full, price);
      this.sinceClose = extrema(this.sinceClose, price);
      if (this.config.recalibration === "rolling") {
        this.rolling.add(ts, price, ts - this.config.rollingRangeMinutes * MINUTE);
      }
      if (etMinute < this.config.rangeEndMinute) {
        this.initial = extrema(this.initial, price);
        const coverage = this.coverage;
        coverage.firstTs ??= ts;
        if (coverage.lastTs !== null) coverage.maxGapMs = Math.max(coverage.maxGapMs, ts - coverage.lastTs);
        coverage.lastTs = ts;
        coverage.trades++;
      }
    }
    if (etMinute >= this.config.regularOpenMinute && etMinute < this.config.regularCloseMinute) {
      this.volume += size;
      this.priceVolume += price * size;
    }
    if (this.trend) {
      // A time bar completes when the first print of the next bucket arrives.
      const bucket = Math.floor(ts / this.config.trendBarMs);
      if (this.partialTrend && bucket !== this.trendBucket) {
        const candle = this.trend.add(this.partialTrend, this.sessionVwap);
        this.assessment = assess(this.config, this.trend.candles, candle);
        this.partialTrend = null;
      }
      this.trendBucket = bucket;
      this.partialTrend ??= startBar(ts, price);
      extendBar(this.partialTrend, ts, price, size);
    }
    this.partial ??= startBar(ts, price);
    extendBar(this.partial, ts, price, size);
    if (this.partial.trades !== this.config.ticksPerBar) return false;
    const candle = this.tick.add(this.partial, this.sessionVwap);
    this.partial = null;
    if (!this.trend) this.assessment = assess(this.config, this.tick.candles, candle);
    const swings = this.tick.candles.slice(-this.config.swingLookback - 1, -1);
    this.swingHigh = swings.length ? Math.max(...swings.map((bar) => bar.high)) : null;
    this.swingLow = swings.length ? Math.min(...swings.map((bar) => bar.low)) : null;
    return true;
  }

  freezeInitial(): void {
    this.range = freezeRange(this.initial);
  }

  recalibrate(ts: number, firstClose: boolean): void {
    let source = this.full;
    if (this.config.recalibration === "rolling") {
      source = this.rolling.get(ts - this.config.rollingRangeMinutes * MINUTE);
    } else if (this.config.recalibration === "since_previous_trade" && !firstClose) {
      source = this.sinceClose;
    }
    this.range = freezeRange(source);
    this.sinceClose = null;
  }

  snapshot(): MarketSnapshot {
    const { price, range } = this;
    return {
      ...this.assessment, swingHigh: this.swingHigh, swingLow: this.swingLow, price, lastTradeTs: this.lastTradeTs,
      range: range ? { ...range } : null, coverage: { ...this.coverage },
      distanceFromLow: price === null || !range ? null : price - range.low,
      distanceFromHigh: price === null || !range ? null : range.high - price,
      rangePosition: price === null || !range ? null : (price - range.low) / range.width,
      sessionVwap: this.sessionVwap,
      candles: this.candles.slice(-this.config.snapshotCandles).map((candle) => ({ ...candle })),
      trendCandle: this.trend?.last ? { ...this.trend.last } : null,
    };
  }
}

function assess(config: AnalysisConfig, candles: Candle[], candle: Candle): DirectionalAssessment {
  const { emaTrend, emaBroad, emaBroadSlope, adx, macd, atr, vwap, close } = candle;
  const swings = candles.slice(-config.swingLookback - 1, -1);
  const swingHigh = swings.length ? Math.max(...swings.map((bar) => bar.high)) : null;
  const swingLow = swings.length ? Math.min(...swings.map((bar) => bar.low)) : null;
  const result: DirectionalAssessment = { regime: "uncertain", longScore: 0, shortScore: 0, swingHigh, swingLow };
  if (emaTrend === null || emaBroad === null || emaBroadSlope === null || adx === null || macd === null || !atr) return result;

  const recent = candles.slice(-config.structureLookback);
  const prior = candles.slice(-config.structureLookback * 2, -config.structureLookback);
  const highShift = Math.max(...recent.map((bar) => bar.high)) - Math.max(...prior.map((bar) => bar.high));
  const lowShift = Math.min(...recent.map((bar) => bar.low)) - Math.min(...prior.map((bar) => bar.low));
  const structure = (sign: number) => prior.length >= config.structureLookback && highShift * sign > 0 && lowShift * sign > 0;
  const scores = (sign: number): Record<RegimeFactor, boolean> => ({
    emaOrder: (emaTrend - emaBroad) * sign > 0,
    emaSlope: emaBroadSlope * sign > 0,
    adx: adx >= config.adxTrending && emaBroadSlope * sign > 0,
    macd: macd * sign > 0,
    structure: structure(sign),
    vwap: vwap !== null && (close - vwap) * sign > 0,
  });
  const total = Object.values(config.regimeWeights).reduce((sum, weight) => sum + weight, 0);
  result.longScore = scoreWeight(scores(1), config.regimeWeights) / total;
  result.shortScore = scoreWeight(scores(-1), config.regimeWeights) / total;

  if (adx < config.adxRanging) {
    const recentClock = candles.slice(-12);
    const conditions = [
      Math.abs(emaBroadSlope) <= atr * config.flatSlopeAtr,
      countCrossings(recentClock.map((bar) => diff(bar.emaTrend, bar.emaBroad))) >= config.rangingCrossCount,
      countCrossings(recentClock.map((bar) => diff(bar.close, bar.vwap))) >= config.rangingCrossCount,
      Math.abs(macd) <= atr * config.weakMacdAtr,
      !structure(1) && !structure(-1),
    ];
    if (conditions.filter(Boolean).length >= 2) result.regime = "ranging";
    return result;
  }
  // The missing ADX trend-strength vote raises the directional evidence needed
  // in the transitional band without treating a short pullback as a reversal.
  if (result.longScore >= config.regimeThreshold && result.longScore - result.shortScore >= config.regimeMargin) {
    result.regime = "bullish";
  } else if (result.shortScore >= config.regimeThreshold && result.shortScore - result.longScore >= config.regimeMargin) {
    result.regime = "bearish";
  }
  return result;
}

interface Setup {
  direction: Direction;
  touches: Partial<Record<Role, number>>;
  outsideSince: Partial<Record<Role, number>>;
  blockedBy: Role | null;
  pairedAt: number | null;
  confirmation: Record<ConfirmationFactor, boolean> | null;
  confirmationScore: number | null;
}

function newSetup(direction: Direction): Setup {
  return { direction, touches: {}, outsideSince: {}, blockedBy: null, pairedAt: null, confirmation: null, confirmationScore: null };
}

function distance(market: MarketAnalysis, direction: Direction, price: number): number | null {
  if (!market.range) return null;
  return direction === "long" ? price - market.range.low : market.range.high - price;
}

function confirmation(
  config: AnalysisConfig, market: MarketAnalysis, direction: Direction,
): Record<ConfirmationFactor, boolean> | null {
  const current = market.lastCandle;
  if (!current || !current.atr) return null;
  const previous = market.candles.at(-2);
  const sign = direction === "long" ? 1 : -1;
  const boundaryDistance = distance(market, direction, current.close);
  const swing = direction === "long" ? market.swingHigh : market.swingLow;
  const consecutive = market.candles.slice(-config.consecutiveCloses - 1);
  return {
    directionalClose: (current.close - current.open) * sign > 0 && !!previous && (current.close - previous.close) * sign > 0,
    consecutiveCloses: consecutive.length === config.consecutiveCloses + 1 && consecutive.slice(1)
      .every((bar, i) => (bar.close - consecutive[i].close) * sign > 0),
    breakSwing: swing !== null && (current.close - swing) * sign > 0,
    histogram: current.histogramChange !== null && current.histogramChange * sign > 0,
    distance: boundaryDistance !== null && boundaryDistance >= current.atr * config.confirmationDistanceAtr,
    emaSlope: current.emaShortSlope !== null && current.emaShortSlope * sign > 0
      && previous?.emaShortSlope != null && current.emaShortSlope * sign > previous.emaShortSlope * sign,
  };
}

function pearson(pairs: [number, number][]): number | null {
  if (pairs.length < 2) return null;
  const x = pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length;
  const y = pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const [q, s] of pairs) {
    const dx = q - x;
    const dy = s - y;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  return xx > 0 && yy > 0 ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null;
}

function normalizedConfig(input: Partial<AnalysisConfig>): AnalysisConfig {
  const config = {
    ...defaultAnalysisConfig, ...input,
    regimeWeights: { ...defaultAnalysisConfig.regimeWeights, ...input.regimeWeights },
    confirmationWeights: { ...defaultAnalysisConfig.confirmationWeights, ...input.confirmationWeights },
    pair: { ...defaultAnalysisConfig.pair, ...input.pair },
  };
  const ticker = (value: unknown) => typeof value === "string" && /^[A-Z][A-Z0-9.]{0,9}$/.test(value);
  const integers = [
    config.ticksPerBar, config.overnightMinTrades, config.emaShort, config.emaTrend, config.emaBroad,
    config.emaSlopeLookback, config.macdFast, config.macdSlow, config.macdSignal, config.atrPeriod,
    config.adxPeriod, config.rangingCrossCount, config.structureLookback, config.swingLookback,
    config.consecutiveCloses, config.correlationLookbackMinutes, config.minCorrelationSamples,
    config.rollingRangeMinutes, config.snapshotCandles,
  ];
  const nonnegative = [
    config.overnightStartToleranceMinutes, config.overnightMaxGapMinutes, config.cooldownMs, config.adxRanging,
    config.adxTrending, config.flatSlopeAtr, config.weakMacdAtr, config.maxCandleAgeMs, config.touchAtr,
    config.touchWindowMs, config.confirmationWindowMs, config.penetrationAtr, config.sustainedBreakoutMs,
    config.confirmationDistanceAtr, config.lateEntryAtr, config.opposingMomentumAtr,
    ...Object.values(config.regimeWeights), ...Object.values(config.confirmationWeights),
  ];
  const validClock = (start: number, end: number) =>
    Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= 1440;
  const inUnitInterval = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
  if (integers.some((value) => !Number.isSafeInteger(value) || value <= 0) ||
      nonnegative.some((value) => !Number.isFinite(value) || value < 0) ||
      !validClock(config.rangeStartMinute, config.rangeEndMinute) ||
      !validClock(config.regularOpenMinute, config.regularCloseMinute) ||
      !inUnitInterval(config.regimeThreshold) || !inUnitInterval(config.regimeMargin) ||
      !Number.isFinite(config.minCorrelation) || Math.abs(config.minCorrelation) > 1 ||
      config.minCorrelationSamples < 2 || config.minCorrelationSamples > config.correlationLookbackMinutes ||
      !Number.isFinite(config.minPriceIncrement) || config.minPriceIncrement <= 0 ||
      config.adxRanging > config.adxTrending || config.adxTrending > 100 ||
      !(config.emaShort < config.emaTrend && config.emaTrend < config.emaBroad) ||
      config.macdFast >= config.macdSlow ||
      config.penetrationAtr < config.touchAtr ||
      !Number.isFinite(config.confirmationThreshold) || config.confirmationThreshold <= 0 ||
      config.confirmationThreshold > Object.values(config.confirmationWeights).reduce((sum, weight) => sum + weight, 0) ||
      !Object.values(config.regimeWeights).some((weight) => weight > 0) ||
      !["expanding", "rolling", "since_previous_trade"].includes(config.recalibration) ||
      typeof config.correlationEnabled !== "boolean" || typeof config.spyConfirmationEnabled !== "boolean" ||
      typeof config.retracementHold !== "boolean" ||
      !ticker(config.pair.trade) || !ticker(config.pair.confirm) || config.pair.trade === config.pair.confirm ||
      !Number.isSafeInteger(config.trendBarMs) || config.trendBarMs < 0) {
    throw new RangeError("Invalid correlation analysis configuration");
  }
  return config;
}

export class CorrelationAnalysis {
  readonly config: AnalysisConfig;
  private readonly markets: Record<Role, MarketAnalysis>;
  private day: string | null = null;
  private ts = 0;
  private rangeChecked = false;
  private rangeReason: string | null = "Collecting opening range";
  private regime: Regime = "uncertain";
  private regimeChanges: AnalysisSnapshot["regimeChanges"] = [];
  private correlation: number | null = null;
  private correlationSamples = 0;
  private relativeStrength: number | null = null;
  private lastCorrelationMinute = -1;
  private setup: Setup | null = null;
  /** Cumulative setup funnel across the run: where boundary opportunities stop. */
  private readonly funnel = { touchTrade: 0, touchConfirm: 0, paired: 0, confirmed: 0, invalidated: 0 };
  private confirmedSetup: Setup | null = null;
  private readyAfter = 0;
  private closedTrade = false;
  private nearSinceClose: Record<Role, boolean> = { trade: false, confirm: false };

  constructor(config: Partial<AnalysisConfig> = {}) {
    this.config = normalizedConfig(config);
    this.markets = { trade: new MarketAnalysis(this.config), confirm: new MarketAnalysis(this.config) };
  }

  ingestTrade(trade: Trade): void {
    const { pair } = this.config;
    const symbol: Role | null = trade.symbol === pair.trade ? "trade" : trade.symbol === pair.confirm ? "confirm" : null;
    if (!symbol) return;
    const { ts, price, size } = trade;
    if (!Number.isFinite(ts) || ts < this.ts || !Number.isFinite(price) || price <= 0 ||
        !Number.isFinite(size) || size <= 0) return;
    const { day, minute } = easternTradingTime(ts);
    if (day !== this.day) this.newDay(day);
    this.ts = ts;
    if (!this.rangeChecked && minute >= this.config.rangeEndMinute) this.freezeInitial(ts, minute);
    const completed = this.markets[symbol].add(trade, minute);
    this.updateCorrelation(ts);
    this.updateRegime(ts);
    const direction = this.rangeReason ? null : this.tradeDirection(ts);
    if (!direction) return;
    let freshTouch = true;
    if (this.closedTrade) {
      const nearBoundary = this.nearBoundary(symbol, direction);
      freshTouch = nearBoundary && !this.nearSinceClose[symbol];
      this.nearSinceClose[symbol] = nearBoundary;
    }
    if (ts < this.readyAfter) return;
    this.updateSetup(symbol, price, ts, completed, direction, freshTouch);
  }

  evaluate(ts: number): Candidate | null {
    const { setup, config, markets } = this;
    const q = markets.trade;
    if (!setup || setup.pairedAt === null || setup.confirmationScore === null ||
        setup.confirmationScore < config.confirmationThreshold || this.rangeReason ||
        ts < this.ts || ts - setup.pairedAt > config.confirmationWindowMs ||
        easternTradingTime(ts).day !== this.day || this.regimeAt(ts) !== this.regime ||
        !this.directionValid(setup.direction, ts)) return null;
    if (config.correlationEnabled && (this.correlation === null || this.correlation < config.minCorrelation)) return null;
    const last = q.lastCandle;
    if (!last?.atr || q.price === null) return null;
    const sign = setup.direction === "long" ? 1 : -1;
    const qDistance = distance(q, setup.direction, q.price);
    const confirming = config.spyConfirmationEnabled ? markets.confirm : q;
    if (confirming.price === null) return null;
    const confirmingDistance = distance(confirming, setup.direction, confirming.price);
    const histogram = last.histogram ?? 0;
    const slope = last.emaShortSlope ?? 0;
    if (qDistance === null || qDistance < -last.atr * config.penetrationAtr ||
        qDistance > last.atr * config.lateEntryAtr || confirmingDistance === null || confirmingDistance <= 0 ||
        (histogram * sign < -last.atr * config.opposingMomentumAtr && slope * sign < 0)) return null;
    return {
      ts, direction: setup.direction, atr: last.atr, price: q.price,
      key: `${this.day}:${setup.direction}:${setup.touches.trade}:${setup.touches.confirm ?? "trade-only"}`,
    };
  }

  setupFunnel(): Readonly<CorrelationAnalysis["funnel"]> {
    return { ...this.funnel };
  }

  /** True once a setup has at least one fresh boundary touch (quotes are needed from here on). */
  setupLive(): boolean {
    const setup = this.setup;
    return !!setup && !setup.blockedBy && (setup.pairedAt !== null || Object.keys(setup.touches).length > 0);
  }

  tradeClosed(ts: number): void {
    if (ts < this.ts) throw new RangeError("Trade close precedes the latest observed market event");
    if (easternTradingTime(ts).day !== this.day || !this.rangeChecked) return;
    this.ts = ts;
    for (const symbol of ROLES) this.markets[symbol].recalibrate(ts, !this.closedTrade);
    this.closedTrade = true;
    // A failed overnight check is never repaired retroactively by a closing fill.
    if (this.rangeReason === null || this.rangeReason === "Recalibrated range has no width") {
      this.rangeReason = this.requiredSymbols().every((symbol) => this.markets[symbol].range)
        ? null : "Recalibrated range has no width";
    }
    this.readyAfter = ts + this.config.cooldownMs;
    this.setup = null;
    this.updateRegime(ts);
    this.recordBoundaryState();
  }

  snapshot(): AnalysisSnapshot {
    const { setup } = this;
    return {
      day: this.day, ts: this.ts, rangeReady: this.rangeReason === null, rangeReason: this.rangeReason,
      regime: this.regime, regimeChanges: this.regimeChanges.map((change) => ({ ...change })),
      correlation: this.correlation, correlationSamples: this.correlationSamples, relativeStrength: this.relativeStrength,
      setup: setup ? {
        direction: setup.direction, pairedAt: setup.pairedAt,
        touches: Object.fromEntries(Object.entries(setup.touches).map(([role, ts]) => [this.config.pair[role as Role], ts])),
        confirmation: setup.confirmation ? { ...setup.confirmation } : null, confirmationScore: setup.confirmationScore,
      } : null,
      pair: { ...this.config.pair },
      markets: { [this.config.pair.trade]: this.markets.trade.snapshot(), [this.config.pair.confirm]: this.markets.confirm.snapshot() },
    };
  }

  private requiredSymbols(): readonly Role[] {
    return this.config.spyConfirmationEnabled ? ROLES : TRADE_ONLY;
  }

  private newDay(day: string): void {
    this.day = day;
    this.regime = "uncertain";
    this.regimeChanges = [];
    this.rangeChecked = false;
    this.rangeReason = "Collecting opening range";
    this.correlation = null;
    this.correlationSamples = 0;
    this.relativeStrength = null;
    this.lastCorrelationMinute = -1;
    this.setup = null;
    this.readyAfter = 0;
    this.closedTrade = false;
    this.nearSinceClose = { trade: false, confirm: false };
    for (const symbol of ROLES) this.markets[symbol].newDay();
  }

  private freezeInitial(ts: number, minute: number): void {
    this.rangeChecked = true;
    const { config } = this;
    const currentMinute = Math.floor(ts / MINUTE) * MINUTE;
    const rangeStart = currentMinute - (minute - config.rangeStartMinute) * MINUTE;
    const rangeEnd = currentMinute - (minute - config.rangeEndMinute) * MINUTE;
    const maxGap = config.overnightMaxGapMinutes * MINUTE;
    for (const symbol of ROLES) this.markets[symbol].freezeInitial();
    for (const symbol of this.requiredSymbols()) {
      const { coverage, range } = this.markets[symbol];
      if (!range || coverage.firstTs === null || coverage.lastTs === null ||
          coverage.trades < config.overnightMinTrades ||
          coverage.firstTs - rangeStart > config.overnightStartToleranceMinutes * MINUTE ||
          rangeEnd - coverage.lastTs > maxGap || coverage.maxGapMs > maxGap) {
        this.rangeReason = `${this.config.pair[symbol]} opening range coverage is incomplete`;
        return;
      }
    }
    this.rangeReason = null;
  }

  private regimeAt(ts: number): Regime {
    const qualified = (market: MarketAnalysis): Regime =>
      market.lastTradeTs === null || !market.trendCandle ||
      ts - market.trendCandle.ts > this.config.maxCandleAgeMs
        ? "uncertain" : market.assessment.regime;
    const q = qualified(this.markets.trade);
    if (!this.config.spyConfirmationEnabled) return q;
    const spy = qualified(this.markets.confirm);
    return q === spy ? q : "uncertain";
  }

  private updateRegime(ts: number): void {
    const regime = this.regimeAt(ts);
    if (regime === this.regime) return;
    this.regime = regime;
    this.regimeChanges.push({ ts, regime });
    if (this.regimeChanges.length > 12) this.regimeChanges.shift();
    if (!this.setup || !this.setupLive() || !this.directionValid(this.setup.direction, ts)) this.setup = null;
    if (this.closedTrade) this.recordBoundaryState();
  }

  /** Direction to track this trade: the trending regime, or a held retracement setup. */
  private tradeDirection(ts: number): Direction | null {
    if (this.regime === "bullish") return "long";
    if (this.regime === "bearish") return "short";
    if (!this.setup) return null;
    if (this.setupLive() && this.directionValid(this.setup.direction, ts)) return this.setup.direction;
    this.setup = null;
    return null;
  }

  /** The trend regime agrees, or a retracement hold applies (not opposite, broad trend intact). */
  private directionValid(direction: Direction, ts: number): boolean {
    const regime = this.regimeAt(ts);
    if (regime === (direction === "long" ? "bullish" : "bearish")) return true;
    if (!this.config.retracementHold || regime === (direction === "long" ? "bearish" : "bullish")) return false;
    const sign = direction === "long" ? 1 : -1;
    return this.requiredSymbols().every((symbol) => {
      const candle = this.markets[symbol].trendCandle;
      return !!candle && ts - candle.ts <= this.config.maxCandleAgeMs &&
        candle.emaTrend !== null && candle.emaBroad !== null && candle.emaBroadSlope !== null &&
        (candle.emaTrend - candle.emaBroad) * sign > 0 && candle.emaBroadSlope * sign > 0;
    });
  }

  private recordBoundaryState(): void {
    const direction = this.regime === "bullish" ? "long" : this.regime === "bearish" ? "short" : null;
    for (const symbol of ROLES) this.nearSinceClose[symbol] = direction !== null && this.nearBoundary(symbol, direction);
  }

  private nearBoundary(symbol: Role, direction: Direction): boolean {
    const market = this.markets[symbol];
    const atr = market.lastCandle?.atr;
    if (!atr || market.price === null) return false;
    const d = distance(market, direction, market.price);
    return d !== null && d <= Math.max(this.config.minPriceIncrement, this.config.touchAtr * atr);
  }

  private updateCorrelation(ts: number): void {
    const minute = Math.floor(ts / MINUTE);
    if (this.lastCorrelationMinute === minute) return;
    this.lastCorrelationMinute = minute;
    const q = this.markets.trade.minuteCloses;
    const spy = this.markets.confirm.minuteCloses;
    const pairs: [number, number][] = [];
    for (let i = minute - this.config.correlationLookbackMinutes; i < minute; i++) {
      const qNow = q.get(i);
      const qPrev = q.get(i - 1);
      const spyNow = spy.get(i);
      const spyPrev = spy.get(i - 1);
      if (qNow !== undefined && qPrev !== undefined && spyNow !== undefined && spyPrev !== undefined) {
        pairs.push([Math.log(qNow / qPrev), Math.log(spyNow / spyPrev)]);
      }
    }
    this.correlationSamples = pairs.length;
    this.correlation = pairs.length >= this.config.minCorrelationSamples ? pearson(pairs) : null;
    this.relativeStrength = pairs.length ? pairs.reduce((sum, pair) => sum + pair[0] - pair[1], 0) : null;
  }

  private updateSetup(
    symbol: Role, price: number, ts: number, completed: boolean, direction: Direction, freshTouch: boolean,
  ): void {
    if (!this.config.spyConfirmationEnabled && symbol !== "trade") return;
    const market = this.markets[symbol];
    const d = distance(market, direction, price);
    const atr = market.lastCandle?.atr;
    if (d === null || !atr) return;
    const { config } = this;
    const tolerance = Math.max(config.minPriceIncrement, config.touchAtr * atr);
    this.setup ??= newSetup(direction);
    if (this.setup.blockedBy) {
      if (this.setup.blockedBy === symbol && d > tolerance) this.setup = newSetup(direction);
      return;
    }
    if (this.setup.pairedAt !== null && ts - this.setup.pairedAt > config.confirmationWindowMs) {
      this.setup = newSetup(direction);
    }
    const setup = this.setup;
    if (d < 0) setup.outsideSince[symbol] ??= ts;
    const sustained = d < 0 && ts - setup.outsideSince[symbol]! >= config.sustainedBreakoutMs;
    if (d >= 0) delete setup.outsideSince[symbol];
    if (d < -config.penetrationAtr * atr || sustained) {
      if (Object.keys(setup.touches).length) this.funnel.invalidated++;
      this.setup = { ...newSetup(direction), blockedBy: symbol };
      return;
    }
    if (setup.pairedAt === null) {
      for (const required of this.requiredSymbols()) {
        const touch = setup.touches[required];
        if (touch !== undefined && ts - touch > config.touchWindowMs) delete setup.touches[required];
      }
      if (d <= tolerance && freshTouch && setup.touches[symbol] === undefined) {
        setup.touches[symbol] = ts;
        this.funnel[symbol === "trade" ? "touchTrade" : "touchConfirm"]++;
      }
      if (this.requiredSymbols().every((required) => setup.touches[required] !== undefined)) {
        setup.pairedAt = ts;
        this.funnel.paired++;
      }
    }
    const confirmingSymbol = config.spyConfirmationEnabled ? "confirm" : "trade";
    if (symbol !== confirmingSymbol || !completed || setup.pairedAt === null || ts <= setup.pairedAt) return;
    const previous = market.candles.at(-2);
    const sign = direction === "long" ? 1 : -1;
    setup.confirmation = confirmation(config, market, direction);
    const score = setup.confirmation ? scoreWeight(setup.confirmation, config.confirmationWeights) : 0;
    setup.confirmationScore = previous && (price - previous.close) * sign > 0 && d > 0 ? score : 0;
    if (setup.confirmationScore >= config.confirmationThreshold && this.confirmedSetup !== setup) {
      this.confirmedSetup = setup;
      this.funnel.confirmed++;
    }
  }
}
