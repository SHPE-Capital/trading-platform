/**
 * strategy.ts
 *
 * Types for strategy definitions, configuration, signals, and runtime state.
 * Strategies are pluggable modules; this file defines the shared contract.
 *
 * Inputs:  Normalized symbol/portfolio state, rolling windows, indicator results.
 * Outputs: StrategySignal or OrderIntent emitted to the execution pipeline.
 */

import type { StrategyRunStats } from "./analytics";
import type { UUID, EpochMs, Symbol, Metadata, ExecutionAlgoType, SizerType, OrderType, TimeInForce } from "./common";
import type { StrategyRiskBudget } from "./risk";

// ------------------------------------------------------------------
// Strategy Type Registry
// ------------------------------------------------------------------

/**
 * Supported strategy types.
 * Add new types here when additional strategies are implemented.
 */
export type StrategyType =
  | "pairs_trading"
  | "momentum"
  | "arbitrage"
  | "market_making"
  | "neural_network"
  | "minute_reversal"
  | "beginner_reversal"
  | "tutorial"
  | "mcarrasco_reversal"
  | "team3_reversal"
  | "correlation_continuation";

/** Strategy lifecycle status */
export type StrategyRunStatus = "idle" | "running" | "paused" | "stopped" | "error";

// ------------------------------------------------------------------
// Base Strategy Config
// ------------------------------------------------------------------

/**
 * Shared configuration fields present in every strategy.
 * Strategy-specific config extends this via intersection or inheritance.
 */
export interface BaseStrategyConfig {
  /** Strategy instance ID (assigned at creation) */
  id: UUID;
  /** Human-readable name for this strategy instance */
  name: string;
  /** Strategy algorithm type */
  type: StrategyType;
  /** Symbols this strategy monitors/trades */
  symbols: Symbol[];
  /** Rolling window duration in milliseconds */
  rollingWindowMs: number;
  /** Maximum position size in USD notional */
  maxPositionSizeUsd: number;
  /** Cooldown period after any exit (ms) */
  cooldownMs: number;
  /** Whether the strategy is enabled */
  enabled: boolean;
  /** Execution algorithm override for orders from this strategy */
  executionAlgo?: ExecutionAlgoType;
  /** Position sizer to use for qty computation */
  sizerType?: SizerType;
  /** Per-strategy capital allocation registered with the risk engine at startup */
  riskBudget?: StrategyRiskBudget;
  /**
   * Which Sharpe/Sortino annualization convention to use when this strategy
   * is backtested. "daily" (default) resamples the equity curve to one
   * observation per calendar day — appropriate for directional strategies.
   * "intraday" uses per-bar returns — appropriate for HFT/market-making
   * strategies (e.g. Avellaneda-Stoikov) whose risk unit is the bar interval.
   */
  sharpeConvention?: "daily" | "intraday";
  /** Optional description */
  description?: string;
  /** Optional custom metadata */
  meta?: Metadata;
}

// ------------------------------------------------------------------
// Signal Direction
// ------------------------------------------------------------------

/** Direction of a strategy signal */
export type SignalDirection = "long" | "short" | "flat" | "close_long" | "close_short";

// ------------------------------------------------------------------
// Strategy Signal
// ------------------------------------------------------------------

/**
 * A signal emitted by a strategy indicating a desired action.
 * The execution layer converts confirmed signals into OrderIntents.
 */
export interface StrategySignal {
  /** Unique signal ID */
  id: UUID;
  /** Strategy that generated this signal */
  strategyId: string;
  /** Strategy type for logging and routing */
  strategyType: StrategyType;
  /** Primary symbol for this signal */
  symbol: Symbol;
  /** Desired position direction */
  direction: SignalDirection;
  /**
   * Desired trade quantity (absolute value).
   * The execution layer applies side based on `direction`.
   */
  qty: number;
  /** Confidence score [0, 1] if applicable */
  confidence?: number;
  /** The metric/indicator value that triggered the signal */
  triggerValue?: number;
  /** Human-readable label for the trigger (e.g. "z_score_entry") */
  triggerLabel?: string;
  /** When the signal was generated (Unix ms) */
  ts: EpochMs;
  /** Optional signal metadata (e.g. hedge symbol, ratio) */
  meta?: Metadata;
  /**
   * How the signal's order is sent. Absent: a market order, immediate-or-cancel.
   * Applies to the signal's own symbol; a pair's counterpart leg stays a market order.
   */
  order?: SignalOrder;
  /**
   * Cancel this strategy's working orders on the signal's symbols (and
   * counterpart) before sending — e.g. an exit replacing a resting protective
   * stop, so the stop cannot fire after the position is gone. A "flat" signal
   * with this set only cancels.
   */
  cancelWorkingOrders?: boolean;
}

/** Order type, prices and time in force a strategy asks for. */
export interface SignalOrder {
  type: OrderType;
  /** Worst acceptable price; required for "limit" and "stop_limit". */
  limitPrice?: number;
  /** Trigger price; required for "stop" and "stop_limit". */
  stopPrice?: number;
  /** Defaults to "ioc" for market orders and "day" otherwise. */
  timeInForce?: TimeInForce;
}

// ------------------------------------------------------------------
// Strategy Run Record (persisted)
// ------------------------------------------------------------------

/** A persisted record of a strategy execution run */
export interface StrategyRun {
  id: UUID;
  /** References the strategies table config that was used to launch this run */
  strategyId: UUID;
  strategyType: StrategyType;
  /** Algorithm version from STRATEGY_DEFINITIONS at launch time */
  strategyVersion?: number;
  name: string;
  config: BaseStrategyConfig;
  status: StrategyRunStatus;
  executionMode: string;
  /** Deployment boundary; runners adopt only rows from their own origin. */
  runtimeOrigin?: string;
  /** Broker account the run trades (0015); absent on runs from before broker accounts. */
  brokerAccount?: string | null;
  buildSha?: string;
  buildDirty?: boolean;
  startedAt?: EpochMs;
  stoppedAt?: EpochMs;
  /** Automatic stop time for self-service paper sandbox runs. */
  expiresAt?: EpochMs | null;
  /**
   * Derived from the ledger (strategy_run_stats), never stored on the run.
   * Kept as flat fields for the run cards; `stats` has the full breakdown.
   */
  totalSignals?: number;
  totalOrders?: number;
  realizedPnl?: number;
  unrealizedPnl?: number;
  stats?: StrategyRunStats;
  /** Capital set aside when the run started; the denominator of its returns. */
  allocatedCapital?: number | null;
  meta?: Metadata;

  /**
   * The exact strategy_versions row this run executed. Set by the approval path;
   * absent on runs started before the review workflow existed.
   */
  versionId?: UUID;
  /** The proposal that authorised this run going live. */
  proposalId?: UUID;
  /** The member accountable for this run — the proposal's author. */
  ownerId?: UUID;

  /** Runner currently trading this run (0004). Only the lease holder may trade it. */
  leaseOwner?: string | null;
  /** When the lease lapses unless heartbeated; a lapsed lease is adopted by another runner. */
  leaseExpiresAt?: EpochMs | null;
  lastHeartbeatAt?: EpochMs | null;
  /** evaluate() errors in a row; the runner auto-disables the run at its limit. */
  consecutiveErrors?: number;
  /** Why the runner stopped this run on its own (e.g. repeated errors). */
  disabledReason?: string | null;
}

// ------------------------------------------------------------------
// Strategy Definition (strategies table)
// ------------------------------------------------------------------

/**
 * A stored strategy definition row from the `strategies` table.
 * version reflects the algorithm version at the time the config was created,
 * not an edit counter — see config/strategyDefaults.ts for the source.
 */
export interface Strategy {
  id: UUID;
  strategy_type: StrategyType;
  version: number;
  name: string;
  config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  /** Author who owns this saved strategy (0003_identity). */
  owner_id?: UUID | null;
}
