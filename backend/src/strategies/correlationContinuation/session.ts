import { BACKTEST_RISK_CONFIG } from "../../config/defaults";
import { EventBus } from "../../core/engine/eventBus";
import { Orchestrator } from "../../core/engine/orchestrator";
import { ExecutionEngine } from "../../core/execution/executionEngine";
import { SimulatedExecutionSink } from "../../core/execution/simulatedExecution";
import { RiskEngine } from "../../core/risk/riskEngine";
import { regularSessionHours } from "../../core/market/marketHours";
import { OrderStateManager } from "../../core/state/orderState";
import { PortfolioStateManager } from "../../core/state/portfolioState";
import { SymbolStateManager } from "../../core/state/symbolState";
import type { Fill, OrderIntent } from "../../types/orders";
import type { Quote, Trade } from "../../types/market";
import type { ExecutionMode } from "../../types/common";
import type { StrategySignal } from "../../types/strategy";
import { newEventId, newId } from "../../utils/ids";
import { setClockOverride } from "../../utils/time";
import { CorrelationAnalysis, defaultAnalysisConfig, easternTradingTime, type Candidate } from "./analysis";
import { assessmentKey, isAssessment, type AssessmentRecord, type AssessmentRequest } from "./assessment";
import { continuationConfig, type ContinuationConfig } from "./parameters";

export type TapeRecord =
  | { kind: "trade"; ts: number; data: Trade }
  | { kind: "quote"; ts: number; data: Quote }
  | { kind: "status"; ts: number; halted: boolean; shortable: boolean; shortRestricted: boolean; buyingPower: number }
  | { kind: "clock"; ts: number }
  | { kind: "shutdown"; ts: number };

export interface SessionCalendar {
  date: string;
  closeMinute: number;
  news: number[];
  newsComplete: boolean;
}

export interface RoundTrip {
  entryTs: number;
  exitTs: number;
  direction: "long" | "short";
  qty: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  reason: string;
  /** Stop (and 1:1 target) distance in dollars per share, fixed at entry. */
  stopDistance: number;
}

export interface SessionResult {
  date: string;
  pnl: number;
  trades: number;
  eligible: boolean;
  reason?: string;
}

interface Position {
  direction: "long" | "short";
  entry: Fill;
  distance: number;
  target: number;
  remaining: number;
  exitNotional: number;
  exitFees: number;
  exitReason?: string;
}

interface Options {
  mode?: "backtest" | "paper";
  sharesPerQuoteSize: number;
  calendar: SessionCalendar[];
  assessments?: ReadonlyMap<string, AssessmentRecord>;
  assess?: (request: AssessmentRequest) => Promise<AssessmentRecord>;
  onUpdate?: (snapshot: Record<string, unknown>) => void;
  /**
   * Updated after every record: true while the next decisions read quotes (a
   * live setup touch during an open entry window, a pending order, or an open
   * position). Historical tapes use it to fetch quotes on demand.
   */
  quoteDemand?: { active: boolean };
}

type Records = Iterable<TapeRecord> | AsyncIterable<TapeRecord>;

function quoteIsValid(quote: Quote): boolean {
  return Number.isFinite(quote.bidPrice) && Number.isFinite(quote.askPrice) &&
    quote.bidPrice > 0 && quote.askPrice >= quote.bidPrice &&
    Number.isFinite(quote.bidSize) && Number.isFinite(quote.askSize) &&
    quote.bidSize >= 0 && quote.askSize >= 0;
}

function executablePrice(quote: Quote, buy: boolean, bps: number): number {
  return buy ? quote.askPrice * (1 + bps / 10_000) : quote.bidPrice * (1 - bps / 10_000);
}

function riskSize(config: ContinuationConfig, quote: Quote, candidate: Candidate, available: number, dailyRisk: number) {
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

let active = false;

/** Tick playback uses the same EventBus, Orchestrator, portfolio, risk and IOC order lifecycle as the platform. */
export async function runContinuation(name: string, records: Records, input: Partial<ContinuationConfig>, options: Options) {
  if (active) throw new Error("Only one continuation simulation can own the process clock");
  if (!Number.isFinite(options.sharesPerQuoteSize) || options.sharesPerQuoteSize <= 0) throw new Error("Invalid quote size unit");
  const config = continuationConfig(input);
  const analysisConfig = { ...defaultAnalysisConfig, ...config.analysis };
  const analysis = new CorrelationAnalysis(analysisConfig);
  const { trade: TRADE, confirm: CONFIRM } = analysis.config.pair;
  // The strategy's own position cap replaces the environment-wide backtest
  // defaults ($10k position, 30% concentration) so the $25 risk budget can be met.
  const riskConfig = {
    ...BACKTEST_RISK_CONFIG,
    maxPositionSizeUsd: config.maxPositionUsd,
    maxNotionalExposureUsd: Math.max(BACKTEST_RISK_CONFIG.maxNotionalExposureUsd, config.maxPositionUsd),
    maxConcentrationPct: Math.min(1, Math.max(BACKTEST_RISK_CONFIG.maxConcentrationPct ?? 0, config.maxPositionUsd / config.initialCapital)),
  };
  const mode: ExecutionMode = options.mode ?? "backtest";
  const calendar = new Map(options.calendar.map((day) => [day.date, day]));
  const eventBus = new EventBus();
  const symbols = new SymbolStateManager();
  const portfolio = new PortfolioStateManager(config.initialCapital);
  const orders = new OrderStateManager();
  const risk = new RiskEngine(riskConfig);
  risk.setMarketHours(regularSessionHours);
  const sink = new SimulatedExecutionSink(eventBus, symbols, mode, config.slippageBps, config.commissionPerShare);
  const executor = new ExecutionEngine(sink);
  const orchestrator = new Orchestrator(eventBus, symbols, portfolio, orders, risk, executor, mode);
  const strategyId = newId();
  const days = new Map<string, SessionResult>(options.calendar.map(({ date }) => [
    date, { date, pnl: 0, trades: 0, eligible: false, reason: "No complete tick session in input" },
  ]));
  const trades: RoundTrip[] = [];
  const gates: Record<string, number> = {};
  const count = (reason: string) => { gates[reason] = (gates[reason] ?? 0) + 1; };
  const evaluations = new Map<string, Set<string>>();
  const marks = new Map<string, Quote>();
  const lastPrint = new Map<string, number>();
  const assessmentTape = new Map(options.assessments);
  const byOrder = new Map<string, OrderIntent>();
  const emergencyOrders = new Set<string>();
  const paperAssessments = new Map<string, { requestedAt: number; record?: AssessmentRecord; failed?: boolean }>();
  let lastAssessment: AssessmentRecord | null = null;
  let status: Extract<TapeRecord, { kind: "status" }> | null = null;
  let day: SessionResult | undefined;
  let position: Position | null = null;
  let dayEntries = 0;
  let morningComplete = false;
  let shutdown = false;
  let clock = 0;
  let minuteKey = -1;
  let currentMinute = 0;
  let exitQuote: Quote | undefined;
  let peak = config.initialCapital;
  let maxDrawdown = 0;
  let inputRecords = 0;
  let totalOrders = 0;
  let partialFills = 0;
  let lastPublishedMinute = -1;
  let candidates = 0;
  const seenCandidates = new Set<string>();
  /** Joint QQQ/SPY regime by minute of the entry window on sessions with a valid range. */
  const regimeMinutes = { bullish: 0, bearish: 0, ranging: 0, uncertain: 0 };

  function receiveFill(fill: Fill): void {
    const intent = byOrder.get(fill.orderId);
    const emergency = emergencyOrders.has(fill.orderId);
    if ((!intent && !emergency) || !day) return;
    if (intent?.meta?.entry === true) {
      if (position) throw new Error("Unexpected second entry fill");
      position = {
        direction: fill.side === "buy" ? "long" : "short", entry: fill,
        distance: Number(intent.meta.distance), target: Number(intent.meta.target),
        remaining: fill.qty, exitNotional: 0, exitFees: 0,
      };
      dayEntries++;
      return;
    }
    if (!position) throw new Error("Unexpected exit fill while flat");
    if (emergency) position.exitReason = "platform_kill_switch";
    position.remaining -= fill.qty;
    position.exitNotional += fill.notional;
    position.exitFees += fill.commission;
    if (position.remaining > 0) return;
    const { entry, direction, exitNotional, exitFees } = position;
    const pnl = (direction === "long" ? 1 : -1) * (exitNotional - entry.notional) - exitFees - entry.commission;
    trades.push({
      entryTs: entry.ts, exitTs: fill.ts, direction, qty: entry.qty, entryPrice: entry.price,
      exitPrice: exitNotional / entry.qty, pnl, reason: position.exitReason ?? "exit", stopDistance: position.distance,
    });
    day.pnl += pnl;
    day.trades++;
    morningComplete ||= currentMinute < config.firstWindowEndMinute;
    position = null;
    analysis.tradeClosed(fill.ts);
  }

  function recordMarket(record: TapeRecord): void {
    if (record.kind === "trade") {
      const trade = record.data;
      if (trade.ts !== clock || !Number.isFinite(trade.price) || trade.price <= 0 ||
          !Number.isFinite(trade.size) || trade.size <= 0) { count("invalid_trade"); return; }
      lastPrint.set(trade.symbol, trade.ts);
      analysis.ingestTrade(trade);
      eventBus.publish({ id: newEventId(), type: "TRADE_RECEIVED", ts: clock, mode, payload: trade });
    } else if (record.kind === "quote") {
      if (record.data.ts !== clock || !quoteIsValid(record.data)) {
        marks.delete(record.data.symbol);
        count("invalid_quote");
        return;
      }
      const { data } = record;
      const quote = { ...data, midPrice: (data.askPrice + data.bidPrice) / 2, spread: data.askPrice - data.bidPrice };
      marks.set(quote.symbol, quote);
      eventBus.publish({ id: newEventId(), type: "QUOTE_RECEIVED", ts: clock, mode, payload: quote });
    } else if (record.kind === "status") {
      const valid = typeof record.halted === "boolean" && typeof record.shortable === "boolean" &&
        typeof record.shortRestricted === "boolean" && Number.isFinite(record.buyingPower);
      status = valid ? record : null;
      if (!valid) count("invalid_status");
    } else if (record.kind === "shutdown") {
      shutdown = true;
    }
  }

  function order(signal: Omit<StrategySignal, "id" | "ts" | "strategyId" | "strategyType" | "symbol">, quote: Quote): void {
    const id = newId();
    eventBus.publish({
      id: newEventId(), type: "STRATEGY_SIGNAL_CREATED", ts: clock, mode, strategyId, signalId: id,
      payload: {
        ...signal, ts: clock, id, strategyId, strategyType: "correlation_continuation", symbol: TRADE,
        order: { type: "market", timeInForce: "ioc" },
      },
    });
    sink.flushMarketAtQuote(quote, clock, options.sharesPerQuoteSize);
  }

  function reject(candidate: Candidate, reason: string): void {
    const reasons = evaluations.get(candidate.key) ?? new Set<string>();
    if (!reasons.has(reason)) count(reason);
    reasons.add(reason);
    evaluations.set(candidate.key, reasons);
  }

  function freshQuote(symbol: string): Quote | undefined {
    const quote = marks.get(symbol);
    return quote && clock - quote.ts <= config.maxMarketAgeMs ? quote : undefined;
  }

  function entryGate(candidate: Candidate, quote: Quote | undefined, session: SessionCalendar | undefined): string | null {
    if (!day || !session) return "session_calendar_missing";
    if (shutdown || risk.isKillSwitchActive()) return "emergency_shutdown";
    if (currentMinute >= Math.min(config.closeMinute, session.closeMinute - 1) ||
        (currentMinute >= config.firstWindowEndMinute && !morningComplete)) return "entry_window_closed";
    if (dayEntries >= config.dailyTradeLimit) return "daily_trade_limit";
    if (day.pnl <= -config.dailyLossLimit) return "daily_loss_limit";
    if (options.mode === "paper" && (Date.now() - clock > config.maxMarketAgeMs || clock > Date.now() + 1000)) return "stale_live_tape";
    if (!status || clock - status.ts > config.maxStatusAgeMs) return "market_status_missing";
    if (status.halted) return "halted";
    if (!Number.isFinite(status.buyingPower) || status.buyingPower <= 0) return "buying_power";
    if (candidate.direction === "short" && (!config.allowShort || !status.shortable || status.shortRestricted)) return "short_unavailable";
    if (config.newsFilter && !session.newsComplete) return "news_calendar_missing";
    if (config.newsFilter && session.news.some((ts) => clock >= ts - config.newsBeforeMs && clock <= ts + config.newsAfterMs)) return "news_blackout";
    if (!quote || !freshQuote(CONFIRM) || [TRADE, CONFIRM].some((symbol) => clock - (lastPrint.get(symbol) ?? -Infinity) > config.maxMarketAgeMs)) return "stale_market_data";
    const bothQuotes = [quote, freshQuote(CONFIRM)!];
    if (config.spreadFilter && bothQuotes.some((book) => book.spread / book.midPrice * 10_000 > config.maxSpreadBps)) return "wide_spread";
    if (config.liquidityFilter && bothQuotes.some((book) => Math.min(book.bidSize, book.askSize) < config.minQuoteSize)) return "low_liquidity";
    if (config.volatilityFilter && candidate.atr / candidate.price > config.maxAtrPct) return "high_volatility";
    return null;
  }

  async function checkCandidate(candidate: Candidate, session: SessionCalendar | undefined): Promise<void> {
    if (!seenCandidates.has(candidate.key)) {
      seenCandidates.add(candidate.key);
      candidates++;
    }
    if (evaluations.get(candidate.key)?.has("submitted")) return;
    const quote = freshQuote(TRADE);
    const blocked = entryGate(candidate, quote, session);
    if (blocked || !quote || !status || !day) { reject(candidate, blocked ?? "missing_quote"); return; }
    const { equity, cash } = portfolio.getRiskView();
    const notionalLimit = Math.min(riskConfig.maxPositionSizeUsd, riskConfig.maxNotionalExposureUsd,
      equity * (riskConfig.maxConcentrationPct ?? 1));
    const available = Math.min(status.buyingPower,
      Math.min(cash, equity) - equity * (riskConfig.cashReservePct ?? 0), notionalLimit);
    const { qty, distance, target } = riskSize(config, quote, candidate, available, config.dailyLossLimit + day.pnl);
    if (qty < 1) { reject(candidate, "risk_or_buying_power"); return; }
    if (config.aiEnabled) {
      let record: AssessmentRecord | undefined;
      if (options.mode === "paper" && options.assess) {
        let pending = paperAssessments.get(candidate.key);
        if (!pending) {
          const request = { candidate, market: analysis.snapshot() };
          pending = { requestedAt: Date.now() };
          const response = pending;
          paperAssessments.set(candidate.key, pending);
          reject(candidate, "ai_requested");
          void options.assess(request).then((result) => {
            response.record = result;
            assessmentTape.set(assessmentKey(request), result);
          }).catch(() => { response.failed = true; });
          return;
        }
        if (pending.failed) { reject(candidate, "ai_unavailable"); return; }
        if (Date.now() - pending.requestedAt > config.aiMaxAgeMs) { reject(candidate, "ai_missing_invalid_or_stale"); return; }
        if (!pending.record) return;
        record = pending.record;
      } else {
        if (evaluations.get(candidate.key)?.has("ai_requested")) return;
        reject(candidate, "ai_requested");
        const request = { candidate, market: analysis.snapshot() };
        const key = assessmentKey(request);
        record = assessmentTape.get(key);
        if (!record && options.assess) {
          try {
            record = await options.assess(request);
            assessmentTape.set(key, record);
          } catch {
            reject(candidate, "ai_unavailable");
            return;
          }
        }
      }
      if (!record || !isAssessment(record.value) || !record.model ||
          !Number.isFinite(record.ts) || record.ts > clock || clock - record.ts > config.aiMaxAgeMs) {
        reject(candidate, "ai_missing_invalid_or_stale");
        return;
      }
      lastAssessment = record;
      const value = record.value;
      if (!value.approved || value.confidence < config.aiConfidence || value.bias !== candidate.direction ||
          // A held retracement can read as ranging/uncertain; only an opposite regime rejects.
          value.regime === (candidate.direction === "long" ? "bearish" : "bullish") ||
          !value.instrumentsAgree || !value.spyConfirmed || value.movement !== "retracement") {
        reject(candidate, "ai_rejected");
        return;
      }
    }
    reject(candidate, "submitted");
    order({
      direction: candidate.direction, qty, triggerLabel: "continuation_entry",
      meta: { entry: true, distance, target },
    }, quote);
  }

  function checkExit(open: Position, session: SessionCalendar | undefined): void {
    const quote = freshQuote(TRADE);
    const end = Math.min(config.closeMinute, (session?.closeMinute ?? config.closeMinute + 1) - 1);
    if (shutdown) open.exitReason ??= "emergency_shutdown";
    if (risk.isKillSwitchActive()) open.exitReason = "platform_kill_switch";
    if (currentMinute >= end) open.exitReason ??= "session_close";
    if (!quote || quote === exitQuote || status?.halted) return;
    const long = open.direction === "long";
    const exitPrice = long ? quote.bidPrice : quote.askPrice;
    const change = (long ? 1 : -1) * (exitPrice - open.entry.price);
    if (change <= -open.distance) open.exitReason ??= "stop";
    if (change >= open.target) open.exitReason ??= "target";
    if (!open.exitReason) return;
    exitQuote = quote;
    if (risk.isKillSwitchActive()) {
      if (!sink.pendingCount(TRADE)) {
        // Mirrors the platform's direct emergency liquidation, exclusively
        // reducing the reconciled open quantity under the latched kill switch.
        void executor.submit({ id: newId(), strategyId: "kill_switch", symbol: TRADE,
          side: long ? "sell" : "buy", qty: open.remaining, orderType: "market", timeInForce: "ioc",
          ts: clock, reason: "KILL_SWITCH_EMERGENCY_CLOSE" });
      }
      sink.flushMarketAtQuote(quote, clock, options.sharesPerQuoteSize);
      return;
    }
    order({
      direction: long ? "close_long" : "close_short", qty: open.remaining, triggerLabel: open.exitReason,
    }, quote);
  }

  orchestrator.start();
  eventBus.onAll((event) => {
    switch (event.type) {
      case "ORDER_INTENT_CREATED": byOrder.set(event.payload.id, event.payload); break;
      case "ORDER_SUBMITTED":
        totalOrders++;
        if (event.payload.strategyId === "kill_switch") emergencyOrders.add(event.payload.id);
        break;
      case "ORDER_PARTIAL_FILL": partialFills++; receiveFill(event.fill); markEquity(); break;
      case "ORDER_FILLED":
        receiveFill(event.fill);
        markEquity();
        byOrder.delete(event.orderId);
        emergencyOrders.delete(event.orderId);
        break;
      case "RISK_REJECTED": count(`platform_risk:${event.failedCheck ?? "unknown"}`); break;
      case "CAPITAL_UNAVAILABLE": count("platform_capital_unavailable"); break;
      case "ORDER_EXPIRED":
        count("ioc_expired");
        byOrder.delete(event.orderId);
        emergencyOrders.delete(event.orderId);
        break;
    }
  });

  function markEquity() {
    const equity = portfolio.getRiskView().equity;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  active = true;
  let clockOwned = false;
  try {
    setClockOverride(() => clock);
    clockOwned = true;
    for await (const record of records) {
      if (!Number.isSafeInteger(record.ts) || record.ts < clock) throw new Error("Tick tape timestamps must be nondecreasing epoch milliseconds");
      clock = record.ts;
      inputRecords++;
      const nextMinute = Math.floor(clock / 60_000);
      if (nextMinute !== minuteKey) {
        const time = easternTradingTime(clock);
        minuteKey = nextMinute;
        currentMinute = time.minute;
        if (day?.date !== time.day) {
          if (position) {
            count("unreconciled_position_at_day_boundary");
            shutdown = true;
            break;
          }
          day = days.get(time.day) ?? { date: time.day, pnl: 0, trades: 0, eligible: false };
          days.set(time.day, day);
          dayEntries = 0;
          morningComplete = false;
          status = null;
          evaluations.clear();
          paperAssessments.clear();
          marks.clear();
          lastPrint.clear();
        }
      }
      if (record.kind === "trade" || record.kind === "quote") {
        if (record.data.symbol !== TRADE && record.data.symbol !== CONFIRM) continue;
      }
      recordMarket(record);
      const session = day ? calendar.get(day.date) : undefined;
      const candidate = record.kind === "trade" || record.kind === "clock" ? analysis.evaluate(clock) : null;
      if (position) {
        checkExit(position, session);
      } else if (candidate) {
        await checkCandidate(candidate, session);
      }
      if (position) markEquity();
      if (options.quoteDemand) {
        const canEnter = !!day && !!session && !shutdown && dayEntries < config.dailyTradeLimit &&
          day.pnl > -config.dailyLossLimit && currentMinute < Math.min(config.closeMinute, session.closeMinute - 1) &&
          (currentMinute < config.firstWindowEndMinute || morningComplete);
        options.quoteDemand.active = position !== null || sink.pendingCount(TRADE) > 0 ||
          (canEnter && analysis.setupLive());
      }
      if (day && lastPublishedMinute !== minuteKey) {
        lastPublishedMinute = minuteKey;
        const current = analysis.snapshot();
        if (current.rangeReady && currentMinute >= analysisConfig.rangeEndMinute && currentMinute < config.closeMinute) {
          regimeMinutes[current.regime]++;
        }
        if (current.day === day.date) {
          day.eligible = current.rangeReady && session !== undefined;
          day.reason = !session ? "Session calendar missing" : (current.rangeReason ?? undefined);
        }
        options.onUpdate?.({ date: day.date, pnl: day.pnl, analysis: current, lastAssessment, position, gates });
      }
    }
    if (day) {
      const current = analysis.snapshot();
      if (current.day === day.date) {
        day.eligible = current.rangeReady && calendar.has(day.date);
        day.reason = calendar.has(day.date) ? (current.rangeReason ?? undefined) : "Session calendar missing";
      }
    }
    markEquity();
  } finally {
    if (clockOwned) setClockOverride(null);
    active = false;
    orchestrator.stop();
  }

  const openQuantity = (position as Position | null)?.remaining ?? 0;
  if (openQuantity) count("open_position_at_end");
  const netPnl = portfolio.getRiskView().equity - config.initialCapital;
  const profitable = trades.filter((trade) => trade.pnl > 0);
  const grossWin = profitable.reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = -trades.filter((trade) => trade.pnl < 0).reduce((sum, trade) => sum + trade.pnl, 0);
  return {
    name, pair: { trade: TRADE, confirm: CONFIRM }, config: { ...config, analysis: analysis.config },
    metrics: {
      trades: trades.length, netPnl, winRate: trades.length ? profitable.length / trades.length : null,
      maxDrawdown, profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    },
    days: [...days.values()].sort((left, right) => left.date.localeCompare(right.date)),
    trades,
    diagnostics: {
      gates, lastAnalysis: analysis.snapshot(), lastAssessment, orders: totalOrders, partialFills, openQuantity, inputRecords,
      funnel: { regimeMinutes, ...analysis.setupFunnel(), candidates },
    },
    assessments: assessmentTape,
  };
}
