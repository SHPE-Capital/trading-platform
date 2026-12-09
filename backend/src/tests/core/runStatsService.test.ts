jest.mock("../../utils/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import {
  RunStatsService,
  selectRunsToRefresh,
  STATS_MAX_AGE_CLOSED_MS,
  STATS_MAX_AGE_OPEN_MS,
} from "../../core/analytics/runStatsService";
import type { RunStatsLedger } from "../../core/analytics/runPerformance";
import type { StrategyRun } from "../../types/strategy";

const run = (id: string) => ({ id }) as unknown as StrategyRun;
const ledger = (runId: string): RunStatsLedger => ({
  runId,
  fills: [{ orderId: "o1", symbol: "SPY", side: "buy", qty: 2, price: 100, commission: 0.5, ts: 1 }],
  orders: [{ id: "o1", symbol: "SPY", side: "buy", status: "filled", decisionPrice: 100 }],
  signalOutcomes: { total: 3 },
  rejectionsByCheck: { total: 1 },
});

describe("RunStatsService.refresh", () => {
  it("computes each run once from the stats ledger and stores them in one upsert", async () => {
    const upsert = jest.fn().mockResolvedValue(undefined);
    const loadLedger = jest.fn(async (r: StrategyRun) => ledger(r.id));
    const svc = new RunStatsService({ getRun: async (id) => run(id), loadLedger, upsert, now: () => 42 });

    const out = await svc.refresh(["a", "b", "a"], new Map([["SPY", 110]]));

    expect(loadLedger).toHaveBeenCalledTimes(2);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(out.map((s) => s.runId).sort()).toEqual(["a", "b"]);
    expect(out[0]).toMatchObject({ signals: 3, rejections: 1, orders: 1, filledOrders: 1, fills: 1, fees: 0.5, unrealizedPnl: 20, updatedAt: 42 });
  });

  it("skips a run that fails or no longer exists and still stores the rest", async () => {
    const upsert = jest.fn().mockResolvedValue(undefined);
    const svc = new RunStatsService({
      getRun: async (id) => (id === "gone" ? null : run(id)),
      loadLedger: async (r) => { if (r.id === "bad") throw new Error("boom"); return ledger(r.id); },
      upsert,
    });

    const out = await svc.refresh(["ok", "bad", "gone"]);

    expect(out.map((s) => s.runId)).toEqual(["ok"]);
    expect(upsert).toHaveBeenCalledWith(out);
  });

  it("loads at most three runs at a time", async () => {
    let inFlight = 0;
    let peak = 0;
    const svc = new RunStatsService({
      getRun: async (id) => run(id),
      loadLedger: async (r) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
        return ledger(r.id);
      },
      upsert: async () => {},
    });

    const out = await svc.refresh(["1", "2", "3", "4", "5", "6", "7"]);

    expect(out).toHaveLength(7);
    expect(peak).toBe(3);
  });
});

describe("selectRunsToRefresh", () => {
  const base = { held: [] as string[], lastHeld: [] as string[], changed: [] as string[], lastRefreshAt: new Map<string, number>(), now: 1_000_000_000, marketOpen: true };

  it("refreshes a held run it has never refreshed", () => {
    expect(selectRunsToRefresh({ ...base, held: ["r1"] })).toEqual(["r1"]);
  });

  it("leaves a quiet held run alone until its stats are older than the session's max age", () => {
    const fresh = new Map([["r1", base.now - STATS_MAX_AGE_OPEN_MS + 1]]);
    expect(selectRunsToRefresh({ ...base, held: ["r1"], lastRefreshAt: fresh })).toEqual([]);
    const stale = new Map([["r1", base.now - STATS_MAX_AGE_OPEN_MS]]);
    expect(selectRunsToRefresh({ ...base, held: ["r1"], lastRefreshAt: stale })).toEqual(["r1"]);
  });

  it("waits longer while the market is closed", () => {
    const at = new Map([["r1", base.now - STATS_MAX_AGE_OPEN_MS]]);
    expect(selectRunsToRefresh({ ...base, held: ["r1"], lastRefreshAt: at, marketOpen: false })).toEqual([]);
    const old = new Map([["r1", base.now - STATS_MAX_AGE_CLOSED_MS]]);
    expect(selectRunsToRefresh({ ...base, held: ["r1"], lastRefreshAt: old, marketOpen: false })).toEqual(["r1"]);
  });

  it("always refreshes changed runs and runs that just stopped, once each", () => {
    const fresh = new Map([["r1", base.now], ["r2", base.now]]);
    const out = selectRunsToRefresh({
      ...base, held: ["r1"], lastHeld: ["r1", "r2"], changed: ["r1", "r3", "r3"], lastRefreshAt: fresh,
    });
    expect(out.sort()).toEqual(["r1", "r2", "r3"]);
  });
});
