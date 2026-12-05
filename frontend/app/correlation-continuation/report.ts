interface Metrics {
  trades: number;
  netPnl: number;
  winRate: number | null;
  maxDrawdown: number;
  profitFactor: number | null;
}

export interface Session {
  date: string;
  pnl: number;
  trades: number;
  eligible: boolean;
  reason?: string;
}

export interface Trade {
  entryTs: number;
  exitTs: number;
  direction: "long" | "short";
  qty: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  reason: string;
  /** Per-share stop (and 1:1 target) distance; absent in older reports. */
  stopDistance?: number;
}

export interface Run {
  name: string;
  /** Traded and confirming tickers (QQQ/SPY in reports that predate pairs). */
  pair?: { trade: string; confirm: string };
  config: Record<string, unknown>;
  metrics: Metrics;
  days: Session[];
  trades: Trade[];
  diagnostics: Record<string, unknown>;
}

export interface Report {
  schemaVersion: 1;
  source: { kind: "historical" | "synthetic"; description: string; start: string; end: string; limitations?: string[] };
  runs: Run[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isCount(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isSafeInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isFinite(new Date(value).getTime());
}

function isDateText(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) && Number.isFinite(Date.parse(value));
}

function isMetrics(value: unknown): value is Metrics {
  return isRecord(value) && isCount(value.trades) && isFiniteNumber(value.netPnl) &&
    (value.winRate === null || (isFiniteNumber(value.winRate) && value.winRate >= 0 && value.winRate <= 1)) &&
    isFiniteNumber(value.maxDrawdown) && (value.profitFactor === null || isFiniteNumber(value.profitFactor));
}

function isSession(value: unknown): value is Session {
  return isRecord(value) && isDateText(value.date) && isFiniteNumber(value.pnl) && isCount(value.trades) &&
    typeof value.eligible === "boolean" && (value.reason === undefined || typeof value.reason === "string");
}

function isTrade(value: unknown): value is Trade {
  return isRecord(value) && isTimestamp(value.entryTs) && isTimestamp(value.exitTs) && value.exitTs >= value.entryTs &&
    (value.direction === "long" || value.direction === "short") && isFiniteNumber(value.qty) && value.qty > 0 &&
    isFiniteNumber(value.entryPrice) && isFiniteNumber(value.exitPrice) && isFiniteNumber(value.pnl) && typeof value.reason === "string";
}

function isRun(value: unknown): value is Run {
  return isRecord(value) && typeof value.name === "string" && value.name.trim().length > 0 && isRecord(value.config) &&
    isMetrics(value.metrics) && Array.isArray(value.days) && value.days.every(isSession) &&
    Array.isArray(value.trades) && value.trades.every(isTrade) && isRecord(value.diagnostics);
}

export function parseReport(text: string): Report {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("Could not read the selected file as JSON.");
  }
  if (!isRecord(value) || value.schemaVersion !== 1) {
    throw new Error("Select a correlation-continuation report with schema version 1.");
  }
  const { source, runs } = value;
  if (!isRecord(source) || (source.kind !== "historical" && source.kind !== "synthetic") ||
      typeof source.description !== "string" || !isDateText(source.start) || !isDateText(source.end) ||
      Date.parse(source.end) < Date.parse(source.start) ||
      (source.limitations !== undefined && (!Array.isArray(source.limitations) || !source.limitations.every((item) => typeof item === "string")))) {
    throw new Error("The report is missing a valid data source and date range.");
  }
  if (!Array.isArray(runs) || runs.length === 0 || !runs.every(isRun)) {
    throw new Error("The report must contain at least one run with valid metrics, sessions, trades, and diagnostics.");
  }
  return {
    schemaVersion: 1,
    source: { kind: source.kind, description: source.description, start: source.start, end: source.end, limitations: source.limitations },
    runs,
  };
}
