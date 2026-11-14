jest.mock("../../adapters/supabase/client");
jest.mock("../../config/env", () => ({ env: { initialCapital: 100_000, logLevel: "error" } }));

import { getSupabaseClient } from "../../adapters/supabase/client";
import { loadRunStatsLedger } from "../../adapters/supabase/analyticsRepository";
import type { StrategyRun } from "../../types/strategy";

/** A chainable PostgREST stand-in: every builder method returns itself; awaiting gives `result`. */
function query(result: unknown) {
  const q: Record<string, jest.Mock> & PromiseLike<unknown> = {
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject),
  } as never;
  for (const m of ["select", "eq", "order", "range"]) q[m] = jest.fn(() => q);
  return q;
}

describe("loadRunStatsLedger", () => {
  it("reads fills and orders, counts signals and rejections in the database, and never reads snapshots", async () => {
    const tables: Record<string, ReturnType<typeof query>> = {
      fills: query({ data: [{ order_id: "o1", symbol: "SPY", side: "buy", qty: "2", price: "100", commission: "0.5", ts: "2026-11-02T15:00:00Z" }], error: null }),
      orders: query({ data: [{ id: "o1", symbol: "SPY", side: "buy", status: "filled", decision_price: "99.5" }], error: null }),
      signals: query({ count: 7, data: null, error: null }),
      risk_rejections: query({ count: 2, data: null, error: null }),
    };
    const from = jest.fn((table: string) => {
      if (!tables[table]) throw new Error(`unexpected table ${table}`);
      return tables[table];
    });
    (getSupabaseClient as jest.Mock).mockReturnValue({ from });

    const ledger = await loadRunStatsLedger({ id: "run-1" } as StrategyRun);

    expect(from.mock.calls.map((c) => c[0]).sort()).toEqual(["fills", "orders", "risk_rejections", "signals"]);
    expect(tables.signals.select).toHaveBeenCalledWith("id", { count: "exact", head: true });
    expect(tables.risk_rejections.select).toHaveBeenCalledWith("id", { count: "exact", head: true });
    expect(ledger).toEqual({
      runId: "run-1",
      fills: [{ orderId: "o1", symbol: "SPY", side: "buy", qty: 2, price: 100, commission: 0.5, ts: Date.parse("2026-11-02T15:00:00Z") }],
      orders: [{ id: "o1", symbol: "SPY", side: "buy", status: "filled", decisionPrice: 99.5 }],
      signalOutcomes: { total: 7 },
      rejectionsByCheck: { total: 2 },
    });
  });

  it("fails loudly when a count fails, so the refresh skips the run instead of storing zeros", async () => {
    const ok = query({ data: [], error: null });
    const bad = query({ count: null, data: null, error: { message: "timeout" } });
    (getSupabaseClient as jest.Mock).mockReturnValue({ from: (t: string) => (t === "signals" ? bad : ok) });

    await expect(loadRunStatsLedger({ id: "run-1" } as StrategyRun)).rejects.toThrow("run signals count failed: timeout");
  });
});
