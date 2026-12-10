/**
 * config/env.ts
 *
 * Reads and validates environment variables from process.env.
 * Throws at startup if any required variable is missing.
 * All env access in the codebase should go through this module.
 *
 * Inputs:  process.env (populated by dotenv in the entry point).
 * Outputs: Typed `env` object consumed by all other config modules.
 */

import "dotenv/config";
import { resolveBuild } from "./gitBuild";

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function optional(key: string, defaultValue: string): string {
  return process.env[key] ?? defaultValue;
}

function optionalNumber(key: string, defaultValue: number): number {
  const raw = process.env[key];
  if (!raw) return defaultValue;
  const parsed = Number(raw);
  if (Number.isNaN(parsed)) throw new Error(`Environment variable ${key} must be a number, got: "${raw}"`);
  return parsed;
}

/** Longest delay setTimeout/setInterval honour (2^31 - 1 ms, ~24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * An interval that feeds a timer, counted in units of `unitMs` milliseconds.
 * Node runs a timer whose delay is 0, negative, Infinity or over MAX_TIMER_MS
 * after 1 ms, so such a value would poll continuously instead of rarely or never:
 * refuse it at startup.
 */
function optionalTimerInterval(key: string, defaultValue: number, unitMs: number, unit: string): number {
  const value = optionalNumber(key, defaultValue);
  if (!(value > 0) || value * unitMs > MAX_TIMER_MS) {
    throw new Error(
      `Environment variable ${key} must be a positive number of ${unit} up to ${Math.floor(MAX_TIMER_MS / unitMs)}, got: "${process.env[key]}"`,
    );
  }
  return value;
}

const TRUE_VALUES = new Set(["true", "1", "yes", "on"]);
const FALSE_VALUES = new Set(["false", "0", "no", "off"]);

/** true/1/yes/on or false/0/no/off, any case; anything else is a startup error, not a silent false. */
export function parseBool(key: string, raw: string | undefined, defaultValue: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return defaultValue;
  const value = raw.trim().toLowerCase();
  if (TRUE_VALUES.has(value)) return true;
  if (FALSE_VALUES.has(value)) return false;
  throw new Error(`Environment variable ${key} must be true/false (or 1/0, yes/no, on/off), got: "${raw}"`);
}

function optionalBool(key: string, defaultValue: boolean): boolean {
  return parseBool(key, process.env[key], defaultValue);
}

/**
 * Where a trading runtime's orders go. "sim" fills them locally against market
 * data and never contacts a broker; the alpaca targets trade the account whose
 * keys are configured, subject to the startup account check.
 */
export type ExecutionTarget = "sim" | "alpaca-paper" | "alpaca-live";

/**
 * What a trading runtime does with market data that fails validation (see
 * adapters/alpaca/normalizer.ts). "quarantine" drops it before it reaches
 * prices, marks and strategies; "pass" restores the old behaviour.
 */
function marketDataInvalidPolicy(): "pass" | "quarantine" {
  const raw = optional("MARKET_DATA_INVALID_POLICY", "quarantine");
  if (raw === "pass" || raw === "quarantine") return raw;
  throw new Error(`MARKET_DATA_INVALID_POLICY must be pass or quarantine, got: "${raw}"`);
}

/**
 * How a sim runtime streaming live data prices orders: "quote" against the
 * live quotes and trades (the backtest's quote model), "bar" on the next bar.
 */
function simExecutionModel(): "quote" | "bar" {
  const raw = optional("SIM_EXECUTION_MODEL", "quote");
  if (raw === "quote" || raw === "bar") return raw;
  throw new Error(`SIM_EXECUTION_MODEL must be quote or bar, got: "${raw}"`);
}

function executionTarget(): ExecutionTarget {
  const raw = optional("EXECUTION_TARGET", "sim");
  if (raw === "sim" || raw === "alpaca-paper" || raw === "alpaca-live") return raw;
  throw new Error(`EXECUTION_TARGET must be sim, alpaca-paper or alpaca-live, got: "${raw}"`);
}

function alpacaTradingMode(): "paper" | "live" {
  const raw = optional("ALPACA_TRADING_MODE", "paper");
  if (raw === "paper" || raw === "live") return raw;
  throw new Error(`ALPACA_TRADING_MODE must be paper or live, got: "${raw}"`);
}

const alpacaApiKey = optional("ALPACA_API_KEY", "");
const alpacaApiSecret = optional("ALPACA_API_SECRET", "");

function strategyPolicyProfile(): "development" | "shared" {
  const value = optional("STRATEGY_POLICY_PROFILE", "shared");
  if (value !== "development" && value !== "shared") throw new Error("STRATEGY_POLICY_PROFILE must be development or shared");
  if (value === "development" && optional("APP_RUNTIME_ORIGIN", "local") === "aws-prod") {
    throw new Error("aws-prod requires STRATEGY_POLICY_PROFILE=shared");
  }
  return value;
}

// Explicit APP_BUILD_SHA / APP_BUILD_DIRTY (Docker images), else git (local checkouts).
const build = resolveBuild({
  sha: process.env.APP_BUILD_SHA, dirty: process.env.APP_BUILD_DIRTY, nodeEnv: process.env.NODE_ENV,
});

export const env = {
  // Server
  port: optionalNumber("PORT", 8080),
  nodeEnv: optional("NODE_ENV", "development"),
  corsOrigin: optional("CORS_ORIGIN", "http://localhost:3000"),
  /** Isolation boundary for queues and live-run adoption (for example local/prod). */
  runtimeOrigin: optional("APP_RUNTIME_ORIGIN", "local"),
  buildSha: build.sha,
  buildDirty: build.dirty,

  // Execution
  executionTarget: executionTarget(),
  strategyPolicyProfile: strategyPolicyProfile(),
  /**
   * Account number this runtime must be trading. Mandatory on the AWS origin;
   * optional for a member's own paper account.
   */
  expectedBrokerAccount: optional("EXPECTED_BROKER_ACCOUNT", ""),

  // Alpaca. Trading keys are only needed by the alpaca targets; data keys
  // (market data and the market clock) fall back to them when unset.
  alpacaApiKey,
  alpacaApiSecret,
  alpacaDataKey: optional("ALPACA_DATA_KEY", alpacaApiKey),
  alpacaDataSecret: optional("ALPACA_DATA_SECRET", alpacaApiSecret),
  alpacaTradingMode: alpacaTradingMode(),
  alpacaPaperBaseUrl: optional("ALPACA_PAPER_BASE_URL", "https://paper-api.alpaca.markets"),
  alpacaLiveBaseUrl: optional("ALPACA_LIVE_BASE_URL", "https://api.alpaca.markets"),
  alpacaDataStreamUrl: optional("ALPACA_DATA_STREAM_URL", "wss://stream.data.alpaca.markets/v2/iex"),
  marketDataInvalidPolicy: marketDataInvalidPolicy(),
  alpacaPaperStreamUrl: optional("ALPACA_PAPER_STREAM_URL", "wss://paper-api.alpaca.markets/stream"),
  alpacaLiveStreamUrl: optional("ALPACA_LIVE_STREAM_URL", "wss://api.alpaca.markets/stream"),
  /**
   * Historical market-data requests per minute this process may make. Alpaca's
   * free plan allows 200 across everything on the key; the default leaves room
   * for the bar loader.
   */
  alpacaDataRequestsPerMinute: optionalNumber("ALPACA_DATA_REQUESTS_PER_MINUTE", 190),
  /** Local cache of historical bars, quotes and trades (relative paths resolve from the process's cwd). */
  marketDataDir: optional("MARKET_DATA_DIR", ".local/marketdata"),
  /** Where minute/day bars are cached: "file" (MARKET_DATA_DIR, default) or "supabase" (bars table). */
  barCache: optional("BAR_CACHE", "file") === "supabase" ? "supabase" : "file",
  /**
   * Longest backtest this server accepts, in calendar days (0 = no limit).
   * Production caps it so one member's run cannot hold the shared box for hours.
   */
  backtestMaxDays: optionalNumber("BACKTEST_MAX_DAYS", 0),
  /** Whether quote-fill backtests (historical SIP quotes and trades, GBs per run) are accepted here. */
  backtestAllowQuoteFills: optionalBool("BACKTEST_ALLOW_QUOTE_FILLS", true),
  /** False on a lean deploy (no backtest worker): new backtests are refused; approvals accept saved local ones. */
  backtestsEnabled: optionalBool("BACKTESTS_ENABLED", true),

  // Supabase
  supabaseUrl: requireEnv("SUPABASE_URL"),
  supabaseAnonKey: requireEnv("SUPABASE_ANON_KEY"),
  supabaseServiceRoleKey: requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
  databaseUrl: optional("DATABASE_URL", ""),

  // Logging
  logLevel: optional("LOG_LEVEL", "info") as "debug" | "info" | "warn" | "error",

  // Rolling window defaults
  defaultRollingWindowMs: optionalNumber("DEFAULT_ROLLING_WINDOW_MS", 60_000),

  // Risk defaults
  maxPositionSizeUsd: optionalNumber("MAX_POSITION_SIZE_USD", 10_000),
  maxNotionalExposureUsd: optionalNumber("MAX_NOTIONAL_EXPOSURE_USD", 50_000),
  orderCooldownMs: optionalNumber("ORDER_COOLDOWN_MS", 5_000),

  // Live runner (Part 05)
  /** How long a runner's claim on a strategy run survives without a heartbeat. */
  runLeaseSeconds: optionalNumber("RUN_LEASE_SECONDS", 90),
  /** evaluate() errors in a row before a live strategy is auto-disabled. */
  maxConsecutiveStrategyErrors: optionalNumber("MAX_CONSECUTIVE_STRATEGY_ERRORS", 5),
  /** Seconds without data for a strategy's symbol (market open) before the runner warns about it. */
  diagnosticsNoDataSeconds: optionalNumber("DIAGNOSTICS_NO_DATA_SECONDS", 300),
  /** A repeated blocked or rejected order is logged once per this many seconds, with a count of the rest. */
  diagnosticsLogWindowSeconds: optionalNumber("DIAGNOSTICS_LOG_WINDOW_SECONDS", 60),
  /** Maximum share of the paper book available to a self-service sandbox run. */
  sandboxMaxCapitalPct: optionalNumber("SANDBOX_MAX_CAPITAL_PCT", 0.05),
  /** Maximum concurrently running paper sandboxes owned by one member. */
  sandboxMaxActiveRunsPerMember: optionalNumber("SANDBOX_MAX_ACTIVE_RUNS_PER_MEMBER", 2),
  /** Automatic lifetime of a self-service paper sandbox. */
  sandboxRunTtlHours: optionalNumber("SANDBOX_RUN_TTL_HOURS", 24),
  /** Buy-and-hold benchmark shown beside run and strategy performance. */
  benchmarkSymbol: optional("BENCHMARK_SYMBOL", "SPY"),
  /** How often a trading runtime copies its broker's orders and fills into the ledger. */
  brokerSyncIntervalMs: optionalTimerInterval("BROKER_SYNC_INTERVAL_MS", 60_000, 1, "milliseconds"),
  /**
   * /ready answers 503 once the market-data stream has been down this long
   * during the regular session (app/controllers/readinessController.ts).
   */
  readyMaxDisconnectMinutes: optionalNumber("READY_MAX_DISCONNECT_MINUTES", 5),
  /** Gap between ledger passes while the market is closed. */
  brokerSyncOffHoursIntervalMs: optionalNumber("BROKER_SYNC_OFF_HOURS_INTERVAL_MS", 900_000),

  // Sim fills. With live data a sim runtime prices orders on the stream's
  // quotes and trades, assuming SIM_LATENCY_MS from decision to market; a
  // replay has bars only and fills on the next bar.
  simExecutionModel: simExecutionModel(),
  simLatencyMs: optionalNumber("SIM_LATENCY_MS", 250),

  // Latency instrumentation of a trading runtime (docs/guides/latency-benchmark.md).
  // Off by default; when on it only observes — no trading decision changes.
  latencyProbe: optionalBool("LATENCY_PROBE", false),
  /** Output directory; default artifacts/latency/runtime-<mode>-<run id> under the working directory. */
  latencyProbeDir: optional("LATENCY_PROBE_DIR", ""),
  latencyProbeSample: optionalNumber("LATENCY_PROBE_SAMPLE", 0.01),
  latencyProbeDetail: optional("LATENCY_PROBE_DETAIL", "frame") as "frame" | "stage",
  latencyProbeExportSeconds: optionalTimerInterval("LATENCY_PROBE_EXPORT_SECONDS", 60, 1_000, "seconds"),
  /** Also record raw inbound market-data frames from this runtime's own stream. */
  latencyRecord: optionalBool("LATENCY_RECORD", false),
  latencyRecordMaxMb: optionalNumber("LATENCY_RECORD_MAX_MB", 2048),

  // Records a trading runtime's event stream and saves it to event_logs on
  // graceful shutdown, for the replay runtime (docs/guides/replay.md).
  replayRecord: optionalBool("REPLAY_RECORD", false),
  /** Events kept in memory; beyond this the oldest are dropped. */
  replayRecordMaxEvents: optionalNumber("REPLAY_RECORD_MAX_EVENTS", 200_000),

  // Momentum dashboard API (P3-1). Weekly artifacts and research summaries are
  // uploaded by backend jobs with this shared token; unset means uploads are refused.
  momentumIngestToken: optional("MOMENTUM_INGEST_TOKEN", ""),
  /** A weekly artifact whose decision cutoff is older than this is stale (entries disabled). */
  momentumArtifactMaxAgeHours: optionalNumber("MOMENTUM_ARTIFACT_MAX_AGE_HOURS", 216),
  /** How often a trading runtime re-reads the weekly artifact and re-runs the session guard. */
  momentumArtifactPollSeconds: optionalTimerInterval("MOMENTUM_ARTIFACT_POLL_SECONDS", 60, 1_000, "seconds"),

  // Book-wide daily halt in the risk engine: new buys stop once equity falls this
  // fraction below the session's opening equity, reset at each session open
  // (which also makes the intraday drawdown check per session). 0 = off, the
  // default, which leaves every strategy's behaviour as before. Momentum has its
  // own halt from its weekly artifact (account.daily_halt_pct) either way.
  riskDailyHaltPct: optionalNumber("RISK_DAILY_HALT_PCT", 0),

  // Feature flags
  enableLiveTrading: optionalBool("ENABLE_LIVE_TRADING", false),
  enableWebSocketPush: optionalBool("ENABLE_WEBSOCKET_PUSH", true),

  // Portfolio
  initialCapital: optionalNumber("INITIAL_CAPITAL", 100_000),

  // Optional startup strategy (standalone / debug use).
  // When both are set, bootstrap auto-registers a pairs strategy on boot.
  // Leave empty (the default) when the frontend manages all strategies.
  startupLeg1: optional("STARTUP_LEG1", ""),
  startupLeg2: optional("STARTUP_LEG2", ""),
} as const;

/** True when a CORS_ORIGIN entry points at this machine (a dev frontend). */
function isLocalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "0.0.0.0";
  } catch {
    return /localhost|127\.0\.0\.1/.test(origin);
  }
}

export interface ProdSafetyInput {
  runtimeOrigin: string;
  alpacaTradingMode: string;
  enableLiveTrading: boolean;
  executionTarget: string;
  /** Raw CORS_ORIGIN; undefined when unset (the localhost default applies). */
  corsOrigin: string | undefined;
}

/**
 * The production deployment (APP_RUNTIME_ORIGIN=aws-prod) trades paper only and
 * serves the deployed frontend: refuse to start with live-trading settings or
 * a development CORS origin rather than discover it later. real-trading is not
 * deployed there (deploy/docker-compose.prod.yml); adding it is its own change.
 */
export function assertProdSafety(input: ProdSafetyInput): void {
  if (input.runtimeOrigin !== "aws-prod") return;
  const problems: string[] = [];
  if (input.alpacaTradingMode !== "paper") problems.push(`ALPACA_TRADING_MODE must be paper (got "${input.alpacaTradingMode}")`);
  if (input.enableLiveTrading) problems.push("ENABLE_LIVE_TRADING must be false");
  if (input.executionTarget === "alpaca-live") problems.push("EXECUTION_TARGET must not be alpaca-live");
  const origins = (input.corsOrigin ?? "").split(",").map((o) => o.trim()).filter(Boolean);
  if (origins.length === 0) problems.push("CORS_ORIGIN must be set to the deployed frontend origin(s)");
  else if (origins.some(isLocalOrigin)) problems.push(`CORS_ORIGIN must not include a localhost origin (got "${input.corsOrigin}")`);
  if (problems.length > 0) throw new Error(`aws-prod refuses to start: ${problems.join("; ")}`);
}

assertProdSafety({
  runtimeOrigin: env.runtimeOrigin,
  alpacaTradingMode: env.alpacaTradingMode,
  enableLiveTrading: env.enableLiveTrading,
  executionTarget: env.executionTarget,
  corsOrigin: process.env.CORS_ORIGIN,
});
