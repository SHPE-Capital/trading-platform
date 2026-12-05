/**
 * features/momentum/apiSource.ts
 *
 * The live page's data source: GET /api/momentum/status on the trading
 * runtime (config.apiBaseUrl), mapped onto MomentumLiveSnapshot.
 */

import { apiGet } from "../../services/api";
import type { MomentumDataSource, MomentumLiveSnapshot, MomentumOrder, MomentumPolicy, MomentumPosition } from "./types";

/** The JSON the backend returns (backend/src/app/controllers/momentumController.ts). */
export interface MomentumStatusResponse {
  asOf: string;
  config: {
    configId: string | null;
    policy: MomentumPolicy;
    subset: string[];
    params: Record<string, number>;
    activation: { start: string; end: string };
    decisionCutoff: string;
    artifactCreatedAt: string;
    freshness: { ageHours: number; limitHours: number; stale: boolean };
    noDeploymentReason: string | null;
    exit: { max_hold_minutes: number; initial_stop_atr: number; session_exit_minutes_before_close: number };
    universe: { size: number; symbols: string[] };
  } | null;
  entries: { enabled: boolean; code: string | null; reason: string | null };
  runtimeConnected: boolean;
  runtime: {
    symbols: string[];
    guard: { passed: boolean } | null;
    shadows: { policy: string; signals: number }[];
  } | null;
  positions: MomentumPosition[];
  orders: MomentumOrder[];
  halt: { haltPct: number | null; dayPnl: number | null; dayPnlPct: number | null; halted: boolean };
  lastBarAt: string | null;
}

const SAMPLE = 10;

export function toSnapshot(r: MomentumStatusResponse): MomentumLiveSnapshot {
  const c = r.config;
  return {
    config: c && {
      configId: c.configId,
      policy: c.policy,
      subset: c.subset,
      params: c.params,
      activationWeek: c.activation.start,
      decisionCutoff: c.decisionCutoff,
      freshnessLimitHours: c.freshness.limitHours,
      noDeploymentReason: c.noDeploymentReason,
      exit: {
        maxHoldMinutes: c.exit.max_hold_minutes,
        initialStopAtr: c.exit.initial_stop_atr,
        sessionExitMinutesBeforeClose: c.exit.session_exit_minutes_before_close,
      },
    },
    universe: c ? { size: c.universe.size, sample: c.universe.symbols.slice(0, SAMPLE) } : { size: 0, sample: [] },
    entries: r.entries,
    halt: r.halt,
    runtime: {
      connected: r.runtimeConnected,
      symbols: r.runtime?.symbols ?? [],
      guardPassed: r.runtime?.guard ? r.runtime.guard.passed : null,
      shadows: r.runtime?.shadows ?? [],
    },
    positions: r.positions,
    orders: r.orders,
    lastBarAt: r.lastBarAt,
    asOf: r.asOf,
  };
}

export function createApiMomentumSource(policy?: MomentumPolicy): MomentumDataSource {
  const path = policy ? `/momentum/status?policy=${policy}` : "/momentum/status";
  return {
    async getLive() {
      return toSnapshot(await apiGet<MomentumStatusResponse>(path));
    },
  };
}
