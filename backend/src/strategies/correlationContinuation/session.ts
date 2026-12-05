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
import type { Quote } from "../../types/market";
import type { ExecutionMode } from "../../types/common";
import { newEventId, newId } from "../../utils/ids";
import { setClockOverride } from "../../utils/time";
import { defaultAnalysisConfig, easternTradingTime } from "./analysis";
import type { AssessmentRecord, AssessmentRequest } from "./assessment";
import { CorrelationContinuationStrategy, type ContinuationDecision } from "./correlationContinuationStrategy";
import { continuationConfig, type ContinuationConfig } from "./parameters";
import type { RoundTrip, SessionCalendar, TapeRecord } from "./types";

export type { RoundTrip, SessionCalendar, TapeRecord } from "./types";

export interface SessionResult {
  date: string;
  pnl: number;
  trades: number;
  eligible: boolean;
  reason?: string;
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

let active = false;

/**
 * Research harness: plays a tick tape through the platform's EventBus,
 * Orchestrator, portfolio, risk engine and IOC order lifecycle, with
 * CorrelationContinuationStrategy registered like any platform strategy. Tape
 * records the live feed does not carry (status, clock, shutdown) are handed to
 * the strategy directly; IOC orders fill against the quote they were priced on.
 */
export async function runContinuation(name: string, records: Records, input: Partial<ContinuationConfig>, options: Options) {
  if (active) throw new Error("Only one continuation simulation can own the process clock");
  if (!Number.isFinite(options.sharesPerQuoteSize) || options.sharesPerQuoteSize <= 0) throw new Error("Invalid quote size unit");
  const config = continuationConfig(input);
  const analysisConfig = { ...defaultAnalysisConfig, ...config.analysis };
  const { trade: TRADE, confirm: CONFIRM } = analysisConfig.pair;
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
  const strategy = new CorrelationContinuationStrategy({
    ...config, analysis: analysisConfig,
    id: newId(), name, type: "correlation_continuation", symbols: [TRADE, CONFIRM],
    rollingWindowMs: 60_000, maxPositionSizeUsd: config.maxPositionUsd, cooldownMs: 0, enabled: true,
  }, {
    statusFromTape: true,
    calendar: (date) => calendar.get(date),
    riskLimits: riskConfig,
    liveTape: mode === "paper",
    killSwitch: () => risk.isKillSwitchActive(),
    assessments: options.assessments,
    assess: options.assess,
    assessMode: mode === "paper" ? "background" : "await",
  });
  orchestrator.registerStrategy(strategy);
  const days = new Map<string, SessionResult>(options.calendar.map(({ date }) => [
    date, { date, pnl: 0, trades: 0, eligible: false, reason: "No complete tick session in input" },
  ]));
  const emergencyOrders = new Set<string>();
  let day: SessionResult | undefined;
  let clock = 0;
  let minuteKey = -1;
  let currentMinute = 0;
  let peak = config.initialCapital;
  let maxDrawdown = 0;
  let inputRecords = 0;
  let totalOrders = 0;
  let partialFills = 0;
  let lastPublishedMinute = -1;
  let reportedTrips = 0;
  /** Joint QQQ/SPY regime by minute of the entry window on sessions with a valid range. */
  const regimeMinutes = { bullish: 0, bearish: 0, ranging: 0, uncertain: 0 };

  function markEquity() {
    const equity = portfolio.getRiskView().equity;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }

  /** Routes a decision the orchestrator did not (from a status/clock record or an AI wait) and fills it. */
  function execute(decision: ContinuationDecision | null): void {
    if (!decision) return;
    if (decision.kind === "emergency_close") {
      if (!sink.pendingCount(TRADE)) {
        // Mirrors the platform's direct emergency liquidation, exclusively
        // reducing the reconciled open quantity under the latched kill switch.
        void executor.submit({ id: newId(), strategyId: "kill_switch", symbol: TRADE,
          side: decision.side, qty: decision.qty, orderType: "market", timeInForce: "ioc",
          ts: clock, reason: "KILL_SWITCH_EMERGENCY_CLOSE" });
      }
    } else if (!decision.routed) {
      eventBus.publish({
        id: newEventId(), type: "STRATEGY_SIGNAL_CREATED", ts: clock, mode, strategyId: strategy.id,
        signalId: newId(), payload: decision.signal,
      });
    }
    sink.flushMarketAtQuote(decision.quote, clock, options.sharesPerQuoteSize);
    strategy.syncOrders(orders, portfolio);
  }

  orchestrator.start();
  eventBus.onAll((event) => {
    switch (event.type) {
      case "ORDER_SUBMITTED":
        totalOrders++;
        if (event.payload.strategyId === "kill_switch") emergencyOrders.add(event.payload.id);
        break;
      case "ORDER_PARTIAL_FILL":
        partialFills++;
        if (emergencyOrders.has(event.orderId)) strategy.applyExternalFill(event.fill);
        markEquity();
        break;
      case "ORDER_FILLED":
        if (emergencyOrders.has(event.orderId)) strategy.applyExternalFill(event.fill);
        markEquity();
        emergencyOrders.delete(event.orderId);
        break;
      case "RISK_REJECTED": strategy.countGate(`platform_risk:${event.failedCheck ?? "unknown"}`); break;
      case "CAPITAL_UNAVAILABLE": strategy.countGate("platform_capital_unavailable"); break;
      case "ORDER_EXPIRED":
        strategy.countGate("ioc_expired");
        emergencyOrders.delete(event.orderId);
        break;
    }
  });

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
          if (strategy.hasPosition) {
            strategy.countGate("unreconciled_position_at_day_boundary");
            strategy.shutdownNow();
            break;
          }
          day = days.get(time.day) ?? { date: time.day, pnl: 0, trades: 0, eligible: false };
          days.set(time.day, day);
        }
      }
      strategy.advanceClock(clock);
      if (record.kind === "trade" || record.kind === "quote") {
        if (record.data.symbol !== TRADE && record.data.symbol !== CONFIRM) continue;
      }
      let decision: ContinuationDecision | null = null;
      if (record.kind === "trade") {
        const trade = record.data;
        if (trade.ts !== clock || !Number.isFinite(trade.price) || trade.price <= 0 || !Number.isFinite(trade.size) || trade.size <= 0) {
          strategy.countGate("invalid_trade");
          decision = strategy.step(clock, true);
        } else {
          eventBus.publish({ id: newEventId(), type: "TRADE_RECEIVED", ts: clock, mode, payload: trade });
          // Under the kill switch the orchestrator stops evaluating; exits still run.
          if (!strategy.hasObserved(trade)) { strategy.observeTrade(trade); strategy.step(clock, true); }
          decision = strategy.takeDecision();
        }
      } else if (record.kind === "quote") {
        if (record.data.ts !== clock || !quoteIsValid(record.data)) {
          strategy.rejectQuote(record.data.symbol);
          decision = strategy.step(clock, false);
        } else {
          const { data } = record;
          const quote = { ...data, midPrice: (data.askPrice + data.bidPrice) / 2, spread: data.askPrice - data.bidPrice };
          eventBus.publish({ id: newEventId(), type: "QUOTE_RECEIVED", ts: clock, mode, payload: quote });
          if (!strategy.hasObserved(quote)) { strategy.observeQuote(quote); strategy.step(clock, false); }
          decision = strategy.takeDecision();
        }
      } else if (record.kind === "status") {
        strategy.onStatus(record);
        decision = strategy.step(clock, false);
      } else if (record.kind === "clock") {
        decision = strategy.step(clock, true);
      } else {
        strategy.shutdownNow();
        decision = strategy.step(clock, false);
      }
      execute(decision);
      if (strategy.awaitingAssessment) execute(await strategy.resolveAssessment());
      for (; reportedTrips < strategy.roundTrips.length; reportedTrips++) {
        if (!day) break;
        day.pnl += strategy.roundTrips[reportedTrips].pnl;
        day.trades++;
      }
      if (strategy.hasPosition) markEquity();
      if (options.quoteDemand) options.quoteDemand.active = strategy.quoteDemand(sink.pendingCount(TRADE));
      if (day && lastPublishedMinute !== minuteKey) {
        lastPublishedMinute = minuteKey;
        const current = strategy.snapshot();
        const session = calendar.get(day.date);
        if (current.rangeReady && currentMinute >= analysisConfig.rangeEndMinute && currentMinute < config.closeMinute) {
          regimeMinutes[current.regime]++;
        }
        if (current.day === day.date) {
          day.eligible = current.rangeReady && session !== undefined;
          day.reason = !session ? "Session calendar missing" : (current.rangeReason ?? undefined);
        }
        options.onUpdate?.({
          date: day.date, pnl: day.pnl, analysis: current, lastAssessment: strategy.lastAssessment,
          position: strategy.positionSnapshot(), gates: strategy.gates,
        });
      }
    }
    if (day) {
      const current = strategy.snapshot();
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

  const trades: RoundTrip[] = strategy.roundTrips;
  const openQuantity = strategy.openQuantity;
  if (openQuantity) strategy.countGate("open_position_at_end");
  const netPnl = portfolio.getRiskView().equity - config.initialCapital;
  const profitable = trades.filter((trade) => trade.pnl > 0);
  const grossWin = profitable.reduce((sum, trade) => sum + trade.pnl, 0);
  const grossLoss = -trades.filter((trade) => trade.pnl < 0).reduce((sum, trade) => sum + trade.pnl, 0);
  return {
    name, pair: { trade: TRADE, confirm: CONFIRM }, config: { ...config, analysis: strategy.analysisConfig },
    metrics: {
      trades: trades.length, netPnl, winRate: trades.length ? profitable.length / trades.length : null,
      maxDrawdown, profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    },
    days: [...days.values()].sort((left, right) => left.date.localeCompare(right.date)),
    trades,
    diagnostics: {
      gates: strategy.gates, lastAnalysis: strategy.snapshot(), lastAssessment: strategy.lastAssessment,
      orders: totalOrders, partialFills, openQuantity, inputRecords,
      funnel: { regimeMinutes, ...strategy.analysis.setupFunnel(), candidates: strategy.candidates },
    },
    assessments: strategy.assessmentTape,
  };
}
