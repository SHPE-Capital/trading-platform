/**
 * strategies/correlationContinuation/correlationContinuationStrategy.ts
 *
 * Trend-continuation entries on one fund (config.symbols[0]) confirmed by a
 * correlated fund (config.symbols[1]); see docs/strategies/qqq-spy-correlation-
 * continuation.md. The entry gates, risk sizing, stop/target/session-close exits
 * and the optional AI gate live here, so the platform's backtest engine, live
 * runners and the research CLI harness (session.ts) run the same code.
 *
 * Decision clock: every trade and quote of either symbol. Trades feed the
 * analysis (1,000-print candles, ranges, regime, confirmation); quotes price
 * entries and exits. Inputs the market feed does not carry come from:
 *   - trading status (halt, shortability, buying power): tape records in the
 *     harness; in the platform, the broker-fed market context in live
 *     (core/market/marketContext.ts) and "tradable, cash as buying power" in
 *     simulations;
 *   - the session close: the harness calendar, else the market context (Alpaca
 *     clock next_close, so early closes count), else 16:00 ET;
 *   - the economic calendar: economicCalendar.ts.
 *
 * The strategy keeps its own round trips from its orders' fills (read from
 * OrderStateManager), because stop/target distances and the daily loss limit
 * are defined per round trip including commissions.
 */

import { BaseStrategy, type EvaluationContext } from "../base/strategy";
import type { OrderStateManager } from "../../core/state/orderState";
import type { PortfolioStateManager } from "../../core/state/portfolioState";
import { getMarketContext } from "../../core/market/marketContext";
import type { Fill, Order } from "../../types/orders";
import type { MarketEventKind, Quote, Trade } from "../../types/market";
import type { BaseStrategyConfig, StrategySignal, StrategyType } from "../../types/strategy";
import { isClockLockedForLive } from "../../utils/time";
import { logger } from "../../utils/logger";
import { CorrelationAnalysis, easternTradingTime, type AnalysisConfig, type AnalysisSnapshot, type Candidate } from "./analysis";
import { assessmentKey, isAssessment, type AssessmentRecord, type AssessmentRequest } from "./assessment";
import { calendarCovers, eventTimes } from "./economicCalendar";
import { continuationConfig, continuationDefaults, type ContinuationConfig } from "./parameters";
import type { RoundTrip, SessionCalendar, TradingStatus } from "./types";

export type CorrelationContinuationConfig = BaseStrategyConfig & ContinuationConfig;

/** Risk-engine limits the sizing respects so orders are not rejected downstream. */
export interface ContinuationRiskLimits {
  maxPositionSizeUsd: number;
  maxNotionalExposureUsd: number;
  maxConcentrationPct?: number;
  cashReservePct?: number;
}

/** Inputs the research harness injects; the platform path leaves them unset. */
export interface ContinuationInputs {
  /** Status comes only from onStatus() (tape records); missing or stale status blocks entries. */
  statusFromTape?: boolean;
  /** Session calendar by ET date; defaults to the market context and economicCalendar.ts. */
  calendar?: (date: string) => SessionCalendar | undefined;
  riskLimits?: ContinuationRiskLimits;
  /** Reject entries when the tape lags the wall clock (live feeds). Defaults to on in live processes. */
  liveTape?: boolean;
  /** Latched platform kill switch (the harness's risk engine). */
  killSwitch?: () => boolean;
  /** Recorded assessments, keyed by assessmentKey(). */
  assessments?: ReadonlyMap<string, AssessmentRecord>;
  /**
   * Assessment source for aiEnabled. "background" requests run without blocking
   * and are read on later evaluations (paper tape); "await" leaves the request
   * for the caller to resolve with resolveAssessment() before the next record
   * (deterministic replay). The platform path passes none: see manifest.ts.
   */
  assess?: (request: AssessmentRequest) => Promise<AssessmentRecord>;
  assessMode?: "background" | "await";
}

interface OpenPosition {
  direction: "long" | "short";
  entry: { ts: number; qty: number; price: number; notional: number; commission: number };
  distance: number;
  target: number;
  remaining: number;
  exitNotional: number;
  exitFees: number;
  exitReason?: string;
}

/** What the last decision asked for, and the quote it was priced on (the harness fills against it). */
export type ContinuationDecision =
  | { kind: "signal"; signal: StrategySignal; quote: Quote; routed: boolean }
  | { kind: "emergency_close"; side: "buy" | "sell"; qty: number; quote: Quote };

/**
 * Sale conditions that do not set a last-sale price (average-price, derivatively
 * priced, out-of-sequence, prior-reference, contingent, official open/close
 * re-reports) and odd lots ("I"). They are kept out of the analysis: pre-market
 * odd lots print up to 2% off the market and would otherwise set the range.
 */
export const EXCLUDED_TRADE_CONDITIONS: ReadonlySet<string> = new Set(["W", "4", "Z", "U", "P", "7", "V", "C", "N", "R", "H", "M", "Q", "9", "O", "I"]);
const TERMINAL: ReadonlySet<Order["status"]> = new Set(["filled", "canceled", "expired", "rejected"]);
/** Live only: a signal with no order after this long was rejected before submission. */
const ORDER_ACK_TIMEOUT_MS = 10_000;
/**
 * Live only: after the ack timeout, entries stay blocked until the timed-out
 * signal's order settles, or this long passes with no order ever appearing.
 */
const UNACKED_ENTRY_GRACE_MS = 120_000;

function quoteIsValid(quote: Quote): boolean {
  return Number.isFinite(quote.bidPrice) && Number.isFinite(quote.askPrice) &&
    quote.bidPrice > 0 && quote.askPrice >= quote.bidPrice &&
    Number.isFinite(quote.bidSize) && Number.isFinite(quote.askSize) &&
    quote.bidSize >= 0 && quote.askSize >= 0;
}

function executablePrice(quote: Quote, buy: boolean, bps: number): number {
  return buy ? quote.askPrice * (1 + bps / 10_000) : quote.bidPrice * (1 - bps / 10_000);
}

export function riskSize(config: ContinuationConfig, quote: Quote, candidate: Candidate, available: number, dailyRisk: number) {
  const buy = candidate.direction === "long";
  const price = executablePrice(quote, buy, config.slippageBps);
  const distance = Math.max(config.tickSize, Math.ceil(candidate.atr * config.stopAtr / config.tickSize) * config.tickSize);
  const cost = quote.askPrice - quote.bidPrice + 2 * price * config.slippageBps / 10_000 + 2 * config.commissionPerShare;
  const qty = Math.floor(Math.min(
    Math.min(config.riskPerTrade, dailyRisk) / (distance + cost),
    available / (quote.askPrice * (1 + config.slippageBps / 10_000) + config.commissionPerShare),
  ));
  const target = distance * config.targetProfit / config.riskPerTrade;
  return { qty, distance, target };
}

export class CorrelationContinuationStrategy extends BaseStrategy {
  /** v1: first platform version (entry/exit logic moved from the CLI harness). */
  static readonly VERSION = 1;
  readonly version = CorrelationContinuationStrategy.VERSION;
  readonly type: StrategyType = "correlation_continuation";
  readonly triggers: readonly MarketEventKind[] = ["trade", "quote"];
  declare readonly config: CorrelationContinuationConfig;

  readonly analysis: CorrelationAnalysis;
  readonly tradeSymbol: string;
  readonly confirmSymbol: string;
  private readonly settings: ContinuationConfig;
  private readonly riskLimits: ContinuationRiskLimits;
  private readonly liveTape: boolean;
  private readonly killSwitch: () => boolean;

  // Clock and session
  private clock = 0;
  private minuteKey = -1;
  private currentMinute = 0;
  private day: string | null = null;
  private sessionCache: { key: string; session: SessionCalendar | undefined } | null = null;
  private dayPnl = 0;
  private dayEntries = 0;
  private morningComplete = false;
  private shutdown = false;
  private loggedToday = new Set<string>();

  // Market inputs
  private status: TradingStatus | null = null;
  private readonly marks = new Map<string, Quote>();
  private readonly lastPrint = new Map<string, number>();
  private readonly seenTrade = new Map<string, Trade>();
  private readonly seenQuote = new Map<string, Quote>();
  private analysisTs = 0;

  // Orders and position
  private position: OpenPosition | null = null;
  private pendingEntry: { distance: number; target: number } | null = null;
  private outstanding: { since: number } | null = null;
  /** Live: a signal timed out with no order yet; no new entry may stack on it. */
  private unacked: { since: number } | null = null;
  private readonly fillsSeen = new Map<string, number>();
  private readonly doneOrders = new Set<string>();
  private exitQuote: Quote | undefined;
  private orderState: OrderStateManager | null = null;
  private portfolio: PortfolioStateManager | null = null;
  private decision: ContinuationDecision | null = null;

  // Diagnostics
  readonly gates: Record<string, number> = {};
  readonly roundTrips: RoundTrip[] = [];
  private readonly evaluations = new Map<string, Set<string>>();
  private readonly seenCandidates = new Set<string>();
  candidates = 0;

  // AI gate
  readonly assessmentTape: Map<string, AssessmentRecord>;
  private readonly paperAssessments = new Map<string, { requestedAt: number; record?: AssessmentRecord; failed?: boolean }>();
  private awaiting: { request: AssessmentRequest; key: string; candidate: Candidate; quote: Quote; qty: number; distance: number; target: number } | null = null;
  lastAssessment: AssessmentRecord | null = null;

  constructor(config: CorrelationContinuationConfig, private readonly inputs: ContinuationInputs = {}) {
    const [trade, confirm] = config.symbols ?? [];
    if (!trade || !confirm || trade === confirm || config.symbols.length !== 2) {
      throw new Error("correlation_continuation: symbols must be [traded symbol, confirming symbol]");
    }
    const settings = continuationConfig({ ...config, analysis: { ...config.analysis, pair: { trade, confirm } } });
    super({ ...config, ...settings });
    this.settings = settings;
    this.analysis = new CorrelationAnalysis(settings.analysis);
    this.tradeSymbol = trade;
    this.confirmSymbol = confirm;
    this.riskLimits = inputs.riskLimits ?? {
      maxPositionSizeUsd: settings.maxPositionUsd, maxNotionalExposureUsd: Infinity, maxConcentrationPct: 1, cashReservePct: 0,
    };
    this.liveTape = inputs.liveTape ?? isClockLockedForLive();
    this.killSwitch = inputs.killSwitch ?? (() => false);
    this.assessmentTape = new Map(inputs.assessments);
  }

  // ------------------------------------------------------------------
  // Platform entry point
  // ------------------------------------------------------------------

  evaluate(context: EvaluationContext): StrategySignal | null {
    if (!this.isActive) return null;
    this.orderState = context.orderState;
    this.portfolio = context.portfolioState;
    const state = context.symbolState.get(context.symbol);
    if (!state) return null;
    const trade = state.latestTrade && state.latestTrade !== this.seenTrade.get(context.symbol) ? state.latestTrade : null;
    const quote = state.latestQuote && state.latestQuote !== this.seenQuote.get(context.symbol) ? state.latestQuote : null;
    if (!trade && !quote) return null;
    const ts = Math.max(trade?.ts ?? 0, quote?.ts ?? 0);
    this.advanceClock(ts);
    this.syncOrders();
    if (trade) this.observeTrade(trade);
    if (quote) this.observeQuote(quote);
    const decision = this.step(this.clock, trade !== null);
    if (decision?.kind !== "signal") return null;
    decision.routed = true;
    return decision.signal;
  }

  // ------------------------------------------------------------------
  // Inputs (also called directly by the harness)
  // ------------------------------------------------------------------

  /** Moves the strategy clock forward; a new ET day resets the daily limits. */
  advanceClock(ts: number): void {
    if (!Number.isFinite(ts) || ts < this.clock) return;
    this.clock = ts;
    const nextMinute = Math.floor(ts / 60_000);
    if (nextMinute === this.minuteKey) return;
    const time = easternTradingTime(ts);
    this.minuteKey = nextMinute;
    this.currentMinute = time.minute;
    if (this.day === time.day) return;
    if (this.position) {
      // A position should have closed at the session close; trade no further until it is resolved.
      this.countGate("unreconciled_position_at_day_boundary");
      this.shutdown = true;
      logger.error("CorrelationContinuation: position still open at the day boundary; entries disabled", {
        strategyId: this.id, symbol: this.tradeSymbol, remaining: this.position.remaining,
      });
    }
    this.day = time.day;
    this.dayPnl = 0;
    this.dayEntries = 0;
    this.morningComplete = false;
    this.status = null;
    this.evaluations.clear();
    this.paperAssessments.clear();
    this.marks.clear();
    this.lastPrint.clear();
    this.loggedToday.clear();
  }

  observeTrade(trade: Trade): void {
    this.seenTrade.set(trade.symbol, trade);
    this.lastPrint.set(trade.symbol, trade.ts);
    if (trade.conditions?.some((c) => EXCLUDED_TRADE_CONDITIONS.has(c))) return;
    if (Number.isFinite(trade.price) && trade.price > 0 && Number.isFinite(trade.size) && trade.size > 0 && trade.ts >= this.analysisTs) {
      this.analysisTs = trade.ts;
    }
    this.analysis.ingestTrade(trade);
  }

  observeQuote(quote: Quote): void {
    this.seenQuote.set(quote.symbol, quote);
    if (!quoteIsValid(quote)) { this.rejectQuote(quote.symbol); return; }
    this.marks.set(quote.symbol, { ...quote, midPrice: (quote.askPrice + quote.bidPrice) / 2, spread: quote.askPrice - quote.bidPrice });
  }

  /** True once the strategy has consumed this trade/quote object. */
  hasObserved(record: Trade | Quote): boolean {
    return this.seenTrade.get(record.symbol) === record || this.seenQuote.get(record.symbol) === record;
  }

  rejectQuote(symbol: string): void {
    this.marks.delete(symbol);
    this.countGate("invalid_quote");
  }

  onStatus(status: TradingStatus): void {
    this.advanceClock(status.ts);
    const valid = typeof status.halted === "boolean" && typeof status.shortable === "boolean" &&
      typeof status.shortRestricted === "boolean" && Number.isFinite(status.buyingPower);
    this.status = valid ? { ts: status.ts, halted: status.halted, shortable: status.shortable, shortRestricted: status.shortRestricted, buyingPower: status.buyingPower } : null;
    if (!valid) this.countGate("invalid_status");
  }

  /** Emergency shutdown: no new entries, close any position at the next fresh quote. */
  shutdownNow(): void {
    this.shutdown = true;
  }

  countGate(reason: string): void {
    this.gates[reason] = (this.gates[reason] ?? 0) + 1;
  }

  /**
   * Decides at `now` from state already observed: exits while a position is
   * open, otherwise (when `evaluateCandidate`) an entry on the analysis's
   * current candidate. Returns the decision, also kept for takeDecision().
   */
  step(now: number, evaluateCandidate: boolean): ContinuationDecision | null {
    this.advanceClock(now);
    this.decision = null;
    const session = this.session();
    const candidate = evaluateCandidate ? this.analysis.evaluate(this.clock) : null;
    if (this.position) this.checkExit(this.position, session);
    else if (candidate) this.checkCandidate(candidate, session);
    return this.decision;
  }

  /** The decision of the last step(), once. */
  takeDecision(): ContinuationDecision | null {
    const decision = this.decision;
    this.decision = null;
    return decision;
  }

  get hasPosition(): boolean {
    return this.position !== null;
  }

  get openQuantity(): number {
    return this.position?.remaining ?? 0;
  }

  positionSnapshot(): Readonly<OpenPosition> | null {
    return this.position ? { ...this.position, entry: { ...this.position.entry } } : null;
  }

  get awaitingAssessment(): boolean {
    return this.awaiting !== null;
  }

  snapshot(): AnalysisSnapshot {
    return this.analysis.snapshot();
  }

  get analysisConfig(): AnalysisConfig {
    return this.analysis.config;
  }

  /** Alpaca SIP quote sizes are round lots; the engine's tick replay caps fills at size x 100 shares. */
  readonly sharesPerQuoteSize = 100;

  /**
   * Ticks the engine replays per day (minutes after 00:00 ET): from the range
   * start (or the 09:30 open, if earlier) through the entry-window close. The
   * engine replays SIP prints from 04:00 at the earliest; a midnight range (the
   * original spec) then fails its overnight-coverage check and does not trade.
   */
  tickWindow(): { startMinute: number; endMinute: number } {
    return { startMinute: Math.min(this.analysis.config.rangeStartMinute, 570), endMinute: this.settings.closeMinute + 1 };
  }

  /** True while the next decisions read quotes: a live setup in an open entry window, a pending order, or a position. */
  quoteDemand(pendingOrders: number): boolean {
    const session = this.session();
    const canEnter = this.day !== null && !!session && !this.shutdown && this.dayEntries < this.settings.dailyTradeLimit &&
      this.dayPnl > -this.settings.dailyLossLimit && this.currentMinute < Math.min(this.settings.closeMinute, session.closeMinute - 1) &&
      (this.currentMinute < this.settings.firstWindowEndMinute || this.morningComplete);
    return this.position !== null || pendingOrders > 0 || (canEnter && this.analysis.setupLive());
  }

  // ------------------------------------------------------------------
  // Fills
  // ------------------------------------------------------------------

  /**
   * Applies new fills of this strategy's orders. Called at the start of each
   * evaluation, and by the harness right after it fills an order.
   */
  syncOrders(orderState: OrderStateManager | null = this.orderState, portfolio: PortfolioStateManager | null = this.portfolio): void {
    if (orderState) this.orderState = orderState;
    if (portfolio) this.portfolio = portfolio;
    if (!this.orderState || (!this.outstanding && !this.liveTape)) {
      this.reconcileExternalClose();
      return;
    }
    // Live, every evaluation scans this strategy's unsettled orders, not only
    // while a signal is outstanding: an order acknowledged after the ack
    // timeout (a slow broker submit) still fills, and that fill must open or
    // close the strategy's position so its exits keep running.
    let open = false;
    let found = false;
    let settled = false;
    for (const order of this.orderState.getAllOrders()) {
      if (order.strategyId !== this.id || this.doneOrders.has(order.id)) continue;
      found = true;
      const seen = this.fillsSeen.get(order.id) ?? 0;
      for (const fill of order.fills.slice(seen)) this.applyFill(fill, false);
      this.fillsSeen.set(order.id, order.fills.length);
      if (TERMINAL.has(order.status)) {
        this.doneOrders.add(order.id);
        settled = true;
        this.fillsSeen.delete(order.id);
      } else {
        open = true;
      }
    }
    // A working order (including one that showed up after the timeout) blocks new signals.
    if (open) {
      this.outstanding ??= { since: this.clock };
    } else if (this.outstanding && (found || !this.liveTape || this.clock - this.outstanding.since > ORDER_ACK_TIMEOUT_MS)) {
      // A simulated order exists as soon as the signal is routed, so none means the
      // risk engine refused it. Live, submission is asynchronous: wait a while.
      // pendingEntry stays: it is the stop/target plan a late entry fill opens with.
      // Live with no order yet, exits may run again but entries stay blocked.
      if (this.liveTape && !found) this.unacked ??= { since: this.outstanding.since };
      this.outstanding = null;
    }
    if (this.unacked && (settled || this.clock - this.unacked.since > UNACKED_ENTRY_GRACE_MS)) {
      if (!settled) {
        logger.warn("CorrelationContinuation: no order ever appeared for a timed-out signal; entries unblocked", {
          strategyId: this.id, symbol: this.tradeSymbol, signalAt: this.unacked.since,
        });
      }
      this.unacked = null;
    }
    if (!this.outstanding) this.reconcileExternalClose();
  }

  /** A fill the strategy did not order that reduces its position (the platform's kill-switch liquidation). */
  applyExternalFill(fill: Fill): void {
    this.applyFill(fill, true);
  }

  private applyFill(fill: Fill, emergency: boolean): void {
    if (fill.symbol !== this.tradeSymbol) return;
    const position = this.position;
    if (!position) {
      if (emergency || !this.pendingEntry) return;
      this.position = {
        direction: fill.side === "buy" ? "long" : "short",
        entry: { ts: fill.ts, qty: fill.qty, price: fill.price, notional: fill.notional, commission: fill.commission },
        distance: this.pendingEntry.distance, target: this.pendingEntry.target,
        remaining: fill.qty, exitNotional: 0, exitFees: 0,
      };
      this.dayEntries++;
      return;
    }
    const entrySide = position.direction === "long" ? "buy" : "sell";
    if (!emergency && fill.side === entrySide) {
      // Another partial fill of the entry order (live IOCs can fill in pieces).
      const entry = position.entry;
      entry.qty += fill.qty;
      entry.notional += fill.notional;
      entry.commission += fill.commission;
      entry.price = entry.notional / entry.qty;
      position.remaining += fill.qty;
      return;
    }
    if (emergency) position.exitReason = "platform_kill_switch";
    position.remaining -= fill.qty;
    position.exitNotional += fill.notional;
    position.exitFees += fill.commission;
    if (position.remaining > 0) return;
    const { entry, direction, exitNotional, exitFees } = position;
    const pnl = (direction === "long" ? 1 : -1) * (exitNotional - entry.notional) - exitFees - entry.commission;
    this.roundTrips.push({
      entryTs: entry.ts, exitTs: fill.ts, direction, qty: entry.qty, entryPrice: entry.price,
      exitPrice: exitNotional / entry.qty, pnl, reason: position.exitReason ?? "exit", stopDistance: position.distance,
    });
    this.dayPnl += pnl;
    this.morningComplete ||= this.currentMinute < this.settings.firstWindowEndMinute;
    this.position = null;
    this.analysis.tradeClosed(Math.max(fill.ts, this.analysisTs));
    if (this.liveTape) {
      logger.info("CorrelationContinuation: round trip closed", {
        strategyId: this.id, symbol: this.tradeSymbol, direction, qty: entry.qty, pnl, reason: position.exitReason ?? "exit",
      });
    }
  }

  /** Live: the position is gone from the book without our exit (kill switch, manual close). */
  private reconcileExternalClose(): void {
    if (!this.position || !this.liveTape || !this.portfolio) return;
    const held = this.portfolio.getPosition(this.tradeSymbol)?.qty ?? 0;
    if (held !== 0) return;
    logger.warn("CorrelationContinuation: position closed outside the strategy; dropping it", {
      strategyId: this.id, symbol: this.tradeSymbol, remaining: this.position.remaining,
    });
    this.countGate("external_close");
    this.position = null;
    this.analysis.tradeClosed(Math.max(this.clock, this.analysisTs));
  }

  // ------------------------------------------------------------------
  // Decisions
  // ------------------------------------------------------------------

  private session(): SessionCalendar | undefined {
    if (this.day === null) return undefined;
    const key = `${this.day}:${this.minuteKey}`;
    if (this.sessionCache?.key === key) return this.sessionCache.session;
    const session = this.inputs.calendar ? this.inputs.calendar(this.day) : this.platformSession(this.day);
    this.sessionCache = { key, session };
    return session;
  }

  /** Close from the platform clock (early closes included) when it knows today's; news from the economic calendar. */
  private platformSession(date: string): SessionCalendar {
    let closeMinute = 960;
    const closeAt = getMarketContext().sessionCloseAt?.(this.clock);
    if (closeAt != null) {
      const close = easternTradingTime(closeAt);
      if (close.day === date) closeMinute = close.minute;
    }
    return { date, closeMinute, news: eventTimes(date), newsComplete: calendarCovers(date) };
  }

  private tradingStatus(): TradingStatus | null {
    if (this.inputs.statusFromTape) return this.status;
    const reported = getMarketContext().tradingStatus?.(this.tradeSymbol);
    if (reported) return reported;
    if (this.liveTape) return null;
    // Simulation without status data: tradable, with the book's cash as buying power.
    const cash = this.portfolio?.getRiskView().cash ?? this.settings.initialCapital;
    return { ts: this.clock, halted: false, shortable: true, shortRestricted: false, buyingPower: Math.max(0, cash) };
  }

  private freshQuote(symbol: string): Quote | undefined {
    const quote = this.marks.get(symbol);
    return quote && this.clock - quote.ts <= this.settings.maxMarketAgeMs ? quote : undefined;
  }

  private reject(candidate: Candidate, reason: string): void {
    const reasons = this.evaluations.get(candidate.key) ?? new Set<string>();
    if (!reasons.has(reason)) {
      this.countGate(reason);
      if (this.liveTape && !this.loggedToday.has(reason)) {
        this.loggedToday.add(reason);
        const message = reason === "news_calendar_missing"
          ? "CorrelationContinuation: entries blocked, the economic calendar does not cover today (extend economicCalendar.ts)"
          : "CorrelationContinuation: entry skipped";
        logger.info(message, { strategyId: this.id, symbol: this.tradeSymbol, reason, direction: candidate.direction, day: this.day });
      }
    }
    reasons.add(reason);
    this.evaluations.set(candidate.key, reasons);
  }

  private entryGate(candidate: Candidate, quote: Quote | undefined, session: SessionCalendar | undefined, status: TradingStatus | null): string | null {
    const s = this.settings;
    const clock = this.clock;
    if (this.day === null || !session) return "session_calendar_missing";
    if (this.shutdown || this.killSwitch()) return "emergency_shutdown";
    if (this.currentMinute >= Math.min(s.closeMinute, session.closeMinute - 1) ||
        (this.currentMinute >= s.firstWindowEndMinute && !this.morningComplete)) return "entry_window_closed";
    if (this.dayEntries >= s.dailyTradeLimit) return "daily_trade_limit";
    if (this.dayPnl <= -s.dailyLossLimit) return "daily_loss_limit";
    if (this.liveTape && (Date.now() - clock > s.maxMarketAgeMs || clock > Date.now() + 1000)) return "stale_live_tape";
    if (!status || clock - status.ts > s.maxStatusAgeMs) return "market_status_missing";
    if (status.halted) return "halted";
    if (!Number.isFinite(status.buyingPower) || status.buyingPower <= 0) return "buying_power";
    if (candidate.direction === "short" && (!s.allowShort || !status.shortable || status.shortRestricted)) return "short_unavailable";
    if (s.newsFilter && !session.newsComplete) return "news_calendar_missing";
    if (s.newsFilter && session.news.some((ts) => clock >= ts - s.newsBeforeMs && clock <= ts + s.newsAfterMs)) return "news_blackout";
    const confirm = this.freshQuote(this.confirmSymbol);
    if (!quote || !confirm || [this.tradeSymbol, this.confirmSymbol].some((symbol) => clock - (this.lastPrint.get(symbol) ?? -Infinity) > s.maxMarketAgeMs)) return "stale_market_data";
    const bothQuotes = [quote, confirm];
    if (s.spreadFilter && bothQuotes.some((book) => book.spread / book.midPrice * 10_000 > s.maxSpreadBps)) return "wide_spread";
    if (s.liquidityFilter && bothQuotes.some((book) => Math.min(book.bidSize, book.askSize) < s.minQuoteSize)) return "low_liquidity";
    if (s.volatilityFilter && candidate.atr / candidate.price > s.maxAtrPct) return "high_volatility";
    return null;
  }

  private checkCandidate(candidate: Candidate, session: SessionCalendar | undefined): void {
    if (!this.seenCandidates.has(candidate.key)) {
      this.seenCandidates.add(candidate.key);
      this.candidates++;
    }
    if (this.evaluations.get(candidate.key)?.has("submitted")) return;
    // One order at a time: a previous signal's order has not settled yet.
    if (this.outstanding) return;
    // A timed-out entry may still reach the broker; never stack a second one on it.
    if (this.unacked) { this.reject(candidate, "unacknowledged_order"); return; }
    const quote = this.freshQuote(this.tradeSymbol);
    const status = this.tradingStatus();
    const blocked = this.entryGate(candidate, quote, session, status);
    if (blocked || !quote || !status || this.day === null) { this.reject(candidate, blocked ?? "missing_quote"); return; }
    const { equity, cash } = this.portfolio?.getRiskView() ?? { equity: this.settings.initialCapital, cash: this.settings.initialCapital };
    const limits = this.riskLimits;
    const notionalLimit = Math.min(limits.maxPositionSizeUsd, limits.maxNotionalExposureUsd, equity * (limits.maxConcentrationPct ?? 1));
    const available = Math.min(status.buyingPower, Math.min(cash, equity) - equity * (limits.cashReservePct ?? 0), notionalLimit);
    const { qty, distance, target } = riskSize(this.settings, quote, candidate, available, this.settings.dailyLossLimit + this.dayPnl);
    if (qty < 1) { this.reject(candidate, "risk_or_buying_power"); return; }
    if (this.settings.aiEnabled) {
      const record = this.assessmentFor(candidate, quote, qty, distance, target);
      if (record === undefined) return;
      if (!this.assessmentApproves(candidate, record)) return;
    }
    this.submitEntry(candidate, quote, qty, distance, target);
  }

  /**
   * The assessment for this candidate: a record (possibly null = none), or
   * undefined when no decision can be made yet (requested, or rejected).
   */
  private assessmentFor(candidate: Candidate, quote: Quote, qty: number, distance: number, target: number): AssessmentRecord | null | undefined {
    const { assess } = this.inputs;
    if (assess && this.inputs.assessMode === "background") {
      let pending = this.paperAssessments.get(candidate.key);
      if (!pending) {
        const request = { candidate, market: this.analysis.snapshot() };
        pending = { requestedAt: Date.now() };
        const response = pending;
        this.paperAssessments.set(candidate.key, pending);
        this.reject(candidate, "ai_requested");
        void assess(request).then((result) => {
          response.record = result;
          this.assessmentTape.set(assessmentKey(request), result);
        }).catch(() => { response.failed = true; });
        return undefined;
      }
      if (pending.failed) { this.reject(candidate, "ai_unavailable"); return undefined; }
      if (Date.now() - pending.requestedAt > this.settings.aiMaxAgeMs) { this.reject(candidate, "ai_missing_invalid_or_stale"); return undefined; }
      if (!pending.record) return undefined;
      return pending.record;
    }
    if (this.evaluations.get(candidate.key)?.has("ai_requested")) return undefined;
    this.reject(candidate, "ai_requested");
    const request = { candidate, market: this.analysis.snapshot() };
    const key = assessmentKey(request);
    const record = this.assessmentTape.get(key);
    if (!record && assess) {
      // The caller resolves it (resolveAssessment) before the next record.
      this.awaiting = { request, key, candidate, quote, qty, distance, target };
      return undefined;
    }
    return record ?? null;
  }

  /** Runs an awaited assessment and finishes the candidate's entry decision. */
  async resolveAssessment(): Promise<ContinuationDecision | null> {
    const awaiting = this.awaiting;
    this.awaiting = null;
    this.decision = null;
    if (!awaiting || !this.inputs.assess) return null;
    let record: AssessmentRecord;
    try {
      record = await this.inputs.assess(awaiting.request);
      this.assessmentTape.set(awaiting.key, record);
    } catch {
      this.reject(awaiting.candidate, "ai_unavailable");
      return null;
    }
    if (this.assessmentApproves(awaiting.candidate, record)) {
      this.submitEntry(awaiting.candidate, awaiting.quote, awaiting.qty, awaiting.distance, awaiting.target);
    }
    return this.decision;
  }

  private assessmentApproves(candidate: Candidate, record: AssessmentRecord | null): boolean {
    const clock = this.clock;
    if (!record || !isAssessment(record.value) || !record.model ||
        !Number.isFinite(record.ts) || record.ts > clock || clock - record.ts > this.settings.aiMaxAgeMs) {
      this.reject(candidate, "ai_missing_invalid_or_stale");
      return false;
    }
    this.lastAssessment = record;
    const value = record.value;
    if (!value.approved || value.confidence < this.settings.aiConfidence || value.bias !== candidate.direction ||
        // A held retracement can read as ranging/uncertain; only an opposite regime rejects.
        value.regime === (candidate.direction === "long" ? "bearish" : "bullish") ||
        !value.instrumentsAgree || !value.spyConfirmed || value.movement !== "retracement") {
      this.reject(candidate, "ai_rejected");
      return false;
    }
    return true;
  }

  private submitEntry(candidate: Candidate, quote: Quote, qty: number, distance: number, target: number): void {
    this.reject(candidate, "submitted");
    this.pendingEntry = { distance, target };
    this.emit({ direction: candidate.direction, qty, triggerLabel: "continuation_entry", meta: { entry: true, distance, target } }, quote);
  }

  private checkExit(open: OpenPosition, session: SessionCalendar | undefined): void {
    const s = this.settings;
    const quote = this.freshQuote(this.tradeSymbol);
    const end = Math.min(s.closeMinute, (session?.closeMinute ?? s.closeMinute + 1) - 1);
    const killSwitch = this.killSwitch();
    if (this.shutdown) open.exitReason ??= "emergency_shutdown";
    if (killSwitch) open.exitReason = "platform_kill_switch";
    if (this.currentMinute >= end) open.exitReason ??= "session_close";
    const status = this.inputs.statusFromTape ? this.status : this.tradingStatus();
    if (!quote || quote === this.exitQuote || status?.halted) return;
    // One exit order at a time.
    if (this.outstanding && !killSwitch) return;
    const long = open.direction === "long";
    const exitPrice = long ? quote.bidPrice : quote.askPrice;
    const change = (long ? 1 : -1) * (exitPrice - open.entry.price);
    if (change <= -open.distance) open.exitReason ??= "stop";
    if (change >= open.target) open.exitReason ??= "target";
    if (!open.exitReason) return;
    this.exitQuote = quote;
    if (killSwitch) {
      // The harness mirrors the platform's direct emergency liquidation.
      this.decision = { kind: "emergency_close", side: long ? "sell" : "buy", qty: open.remaining, quote };
      return;
    }
    this.emit({ direction: long ? "close_long" : "close_short", qty: open.remaining, triggerLabel: open.exitReason }, quote);
  }

  private emit(signal: Pick<StrategySignal, "direction" | "qty" | "triggerLabel" | "meta">, quote: Quote): void {
    this.outstanding = { since: this.clock };
    this.decision = {
      kind: "signal", quote, routed: false,
      signal: this.buildSignal({ ...signal, symbol: this.tradeSymbol, order: { type: "market", timeInForce: "ioc" } }),
    };
  }
}

/** Platform defaults: the improved rules from the status report, AI off, sized to the platform's default risk caps. */
export const DEFAULT_CORRELATION_CONTINUATION_CONFIG: Omit<CorrelationContinuationConfig, "id" | "type" | "name"> = {
  ...continuationDefaults,
  symbols: ["QQQ", "SPY"],
  rollingWindowMs: 60_000,
  maxPositionSizeUsd: 10_000,
  cooldownMs: 0,
  enabled: true,
  aiEnabled: false,
  maxPositionUsd: 10_000,
  analysis: {
    rangeStartMinute: 570, overnightMinTrades: 200, trendBarMs: 60_000,
    touchWindowMs: 15 * 60_000, confirmationWindowMs: 15 * 60_000,
  },
};

/** Fills a saved config from the defaults (nested analysis merged too). */
export function createCorrelationContinuationConfig(input: Partial<CorrelationContinuationConfig>): CorrelationContinuationConfig {
  const defaults = DEFAULT_CORRELATION_CONTINUATION_CONFIG;
  return {
    ...defaults,
    name: "Correlation Continuation",
    ...input,
    analysis: { ...defaults.analysis, ...(input.analysis ?? {}) },
    symbols: input.symbols ?? [...defaults.symbols],
  } as CorrelationContinuationConfig;
}

/**
 * Platform-path check. The AI gate stays a CLI research feature: the platform
 * path never makes network calls from a strategy, so aiEnabled is refused here
 * (with it on and no assessor the strategy would fail closed and never trade).
 */
export function validateCorrelationContinuationConfig(config: CorrelationContinuationConfig): void {
  if (config.aiEnabled) {
    throw new Error("correlation_continuation: aiEnabled is CLI-only (Ollama); the platform path runs without the AI gate");
  }
  new CorrelationContinuationStrategy(config);
}
