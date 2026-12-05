/**
 * features/momentum/types.ts
 *
 * Shape of the momentum live page's data: GET /api/momentum/status (served by
 * the paper trading runtime that holds the momentum run) mapped by
 * apiSource.ts. Every tunable the page displays (hold limit, halt line, grid
 * parameters) arrives in the data from the weekly artifact; the UI holds no
 * strategy constants.
 */

export type MomentumPolicy = "similarity" | "recency" | "uniform";

export interface MomentumActiveConfig {
  /** Protocol config id (hash) of the weekly selection; null on a no-deployment week. */
  configId: string | null;
  policy: MomentumPolicy;
  /** Signal components the selection uses, e.g. ["adx", "breakout"]. */
  subset: string[];
  /** Grid parameters keyed "<component>.<name>", e.g. "breakout.n". */
  params: Record<string, number>;
  /** ISO date the config became active (Monday of the week). */
  activationWeek: string;
  /** ISO timestamp of the calibration's data cutoff; freshness is measured from it. */
  decisionCutoff: string;
  /** Artifact older than this many hours is stale and opens no entries. */
  freshnessLimitHours: number;
  /** Set when the calibration chose not to deploy this week. */
  noDeploymentReason: string | null;
  exit: { maxHoldMinutes: number; initialStopAtr: number; sessionExitMinutesBeforeClose: number };
}

export interface MomentumUniverse {
  size: number;
  /** A sample of symbols for display; the full list lives in the artifact. */
  sample: string[];
}

export interface MomentumPosition {
  symbol: string;
  qty: number;
  entryPrice: number;
  lastPrice: number;
  /** Current stop (initial or trailed); null when the runtime has none for it. */
  stopPrice: number | null;
  /** ISO timestamp of the entry. */
  enteredAt: string;
  /** ISO timestamp of the max-hold exit, when the runtime reports it. */
  exitDueAt?: string | null;
  trailing?: boolean;
  /** Found at the broker after a restart rather than opened by this run. */
  adopted?: boolean;
}

export interface MomentumOrderAuditStep {
  /** e.g. signal, order_request, submitted, fill, risk_rejected. */
  stage: string;
  at: string;
  detail: string;
}

export interface MomentumOrder {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  qty: number;
  status: "filled" | "rejected" | "canceled" | "open";
  at: string;
  /** Audit chain (P2-6): signal -> order -> fill. */
  audit: MomentumOrderAuditStep[];
}

export interface MomentumRuntimeView {
  /** Whether a momentum run is active in the runtime that answered. */
  connected: boolean;
  /** Symbols currently streamed for the run. */
  symbols: string[];
  /** Last session-guard result; null before the first check. */
  guardPassed: boolean | null;
  /** Signal-only shadow policies. */
  shadows: { policy: string; signals: number }[];
}

export interface MomentumLiveSnapshot {
  /** Null when no usable weekly artifact is in force. */
  config: MomentumActiveConfig | null;
  universe: MomentumUniverse;
  entries: { enabled: boolean; code: string | null; reason: string | null };
  halt: {
    /** Day PnL as a fraction of start-of-day equity (negative = loss); null without a run. */
    dayPnlPct: number | null;
    dayPnl: number | null;
    /** Halt triggers when dayPnlPct <= -haltPct (config account.daily_halt_pct). */
    haltPct: number | null;
    halted: boolean;
  };
  runtime: MomentumRuntimeView;
  positions: MomentumPosition[];
  orders: MomentumOrder[];
  lastBarAt: string | null;
  asOf: string;
}

/** Where the page gets its snapshot: the API (apiSource.ts) or the mock (tests, dev). */
export interface MomentumDataSource {
  getLive(): Promise<MomentumLiveSnapshot>;
}
