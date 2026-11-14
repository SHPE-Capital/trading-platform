/**
 * core/analytics/runStatsService.ts
 *
 * Recomputes runs' stats from their ledger and stores them, so the run list
 * shows real numbers without rebuilding every run on each request. After each
 * ledger pass the runtime refreshes the runs selectRunsToRefresh picks; a read
 * of a run with no stored stats computes them on the spot.
 */

import { computeRunStats, type RunStatsLedger } from "./runPerformance";
import { runConcurrent } from "../../utils/concurrency";
import { logger } from "../../utils/logger";
import type { StrategyRun } from "../../types/strategy";
import type { StrategyRunStats } from "../../types/analytics";

/** Runs refreshed at once; each refresh is a handful of Supabase reads. */
const REFRESH_CONCURRENCY = 3;

/** A held run with no new activity is refreshed this often while the market is open (marks move). */
export const STATS_MAX_AGE_OPEN_MS = 5 * 60_000;
/** ...and this often while it is closed. */
export const STATS_MAX_AGE_CLOSED_MS = 30 * 60_000;

export interface RunStatsDeps {
  getRun(runId: string): Promise<StrategyRun | null>;
  loadLedger(run: StrategyRun): Promise<RunStatsLedger>;
  upsert(stats: StrategyRunStats[]): Promise<void>;
  now?: () => number;
}

export class RunStatsService {
  constructor(private readonly deps: RunStatsDeps) {}

  /** Refreshes `runIds` (a failing run is logged and skipped) and stores them in one upsert. */
  async refresh(runIds: string[], marks: Map<string, number> = new Map()): Promise<StrategyRunStats[]> {
    const now = (this.deps.now ?? Date.now)();
    const results = await runConcurrent([...new Set(runIds)].map((runId) => async () => {
      try {
        const run = await this.deps.getRun(runId);
        return run ? computeRunStats(await this.deps.loadLedger(run), marks, now) : null;
      } catch (err) {
        logger.warn("RunStatsService: could not refresh run stats", { runId, err: String(err) });
        return null;
      }
    }), REFRESH_CONCURRENCY);
    const out = results.filter((s): s is StrategyRunStats => s !== null);
    await this.deps.upsert(out);
    return out;
  }
}

export interface RefreshSelection {
  /** Runs this runtime holds now. */
  held: string[];
  /** Runs it held at the previous pass; one that stopped gets a final refresh. */
  lastHeld: string[];
  /** Runs with new fills or orders since their last refresh. */
  changed: Iterable<string>;
  /** When each run was last refreshed. */
  lastRefreshAt: ReadonlyMap<string, number>;
  now: number;
  marketOpen: boolean;
}

/**
 * The runs worth refreshing after a ledger pass: those that changed, those
 * that just stopped, and held runs whose stats are older than the max age for
 * the session (only marks move between fills, and only while the market is open).
 */
export function selectRunsToRefresh(s: RefreshSelection): string[] {
  const out = new Set<string>(s.changed);
  const heldNow = new Set(s.held);
  for (const runId of s.lastHeld) if (!heldNow.has(runId)) out.add(runId);
  const maxAge = s.marketOpen ? STATS_MAX_AGE_OPEN_MS : STATS_MAX_AGE_CLOSED_MS;
  for (const runId of s.held) {
    const last = s.lastRefreshAt.get(runId);
    if (last === undefined || s.now - last >= maxAge) out.add(runId);
  }
  return [...out];
}
