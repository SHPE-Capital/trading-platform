import { computeDrift, checkDrift, DedupDriftStore, type DriftStore } from "../../core/ledger/driftCheck";
import { positionsFromFills } from "../../core/ledger/positions";

describe("computeDrift", () => {
  it("reports nothing when running runs account for every position", () => {
    expect(computeDrift(
      [{ symbol: "SPY", qty: 10 }],
      [{ runId: "r1", symbol: "SPY", qty: 6 }, { runId: "r2", symbol: "SPY", qty: 4 }],
      new Set(["r1", "r2"]),
    )).toEqual([]);
  });

  it("flags shares held by stopped runs", () => {
    expect(computeDrift([{ symbol: "SPY", qty: 35 }], [{ runId: "old", symbol: "SPY", qty: 35 }], new Set())).toEqual([
      { symbol: "SPY", brokerQty: 35, runningQty: 0, stoppedQty: 35, unattributedQty: 0 },
    ]);
  });

  it("flags shares no run accounts for, including fills with no run", () => {
    expect(computeDrift(
      [{ symbol: "F", qty: 3 }],
      [{ runId: null, symbol: "F", qty: 3 }],
      new Set(),
    )).toEqual([{ symbol: "F", brokerQty: 3, runningQty: 0, stoppedQty: 0, unattributedQty: 3 }]);
  });

  it("flags a run that believes it holds shares the broker does not", () => {
    expect(computeDrift([], [{ runId: "r1", symbol: "QQQ", qty: 5 }], new Set(["r1"]))).toEqual([
      { symbol: "QQQ", brokerQty: 0, runningQty: 5, stoppedQty: 0, unattributedQty: -5 },
    ]);
  });

  it("checkDrift stores the rows for the account", async () => {
    const store: DriftStore = {
      runPositions: jest.fn(async () => [{ runId: "r1", symbol: "SPY", qty: 1 }]),
      runningRunIds: jest.fn(async () => new Set<string>()),
      replaceDrift: jest.fn(async () => {}),
    };
    const rows = await checkDrift("ACCT", [{ symbol: "SPY", qty: 1 }], store, () => 42);
    expect(store.runningRunIds).toHaveBeenCalledWith(["r1"]);
    expect(store.replaceDrift).toHaveBeenCalledWith("ACCT", rows, 42);
    expect(rows[0].stoppedQty).toBe(1);
  });
});

describe("DedupDriftStore", () => {
  const row = { symbol: "SPY", brokerQty: 3, runningQty: 0, stoppedQty: 3, unattributedQty: 0 };
  const inner = (): DriftStore & { replaceDrift: jest.Mock } => ({
    runPositions: jest.fn(async () => []),
    runningRunIds: jest.fn(async () => new Set<string>()),
    replaceDrift: jest.fn(async () => {}),
  });

  it("writes unchanged drift once per heartbeat, and any change at once", async () => {
    const store = inner();
    const dedup = new DedupDriftStore(store, 3_600_000);
    await dedup.replaceDrift("ACCT", [], 0);
    await dedup.replaceDrift("ACCT", [], 60_000);
    await dedup.replaceDrift("ACCT", [], 3_599_999);
    expect(store.replaceDrift).toHaveBeenCalledTimes(1);

    await dedup.replaceDrift("ACCT", [row], 3_600_000); // changed
    await dedup.replaceDrift("ACCT", [row], 3_660_000);
    expect(store.replaceDrift).toHaveBeenCalledTimes(2);

    await dedup.replaceDrift("ACCT", [row], 7_200_000); // heartbeat
    expect(store.replaceDrift).toHaveBeenCalledTimes(3);
  });

  it("tracks accounts separately and retries a write that failed", async () => {
    const store = inner();
    store.replaceDrift.mockRejectedValueOnce(new Error("db down"));
    const dedup = new DedupDriftStore(store);
    await expect(dedup.replaceDrift("A", [], 0)).rejects.toThrow("db down");
    await dedup.replaceDrift("A", [], 1_000);
    await dedup.replaceDrift("B", [], 1_000);
    expect(store.replaceDrift.mock.calls.map((c) => [c[0], c[2]])).toEqual([["A", 0], ["A", 1_000], ["B", 1_000]]);
  });

  it("passes reads straight through", async () => {
    const store = inner();
    const dedup = new DedupDriftStore(store);
    await dedup.runPositions("A");
    await dedup.runningRunIds(["r1"]);
    expect(store.runPositions).toHaveBeenCalledWith("A");
    expect(store.runningRunIds).toHaveBeenCalledWith(["r1"]);
  });
});

describe("positionsFromFills", () => {
  it("averages entries and realizes on reductions", () => {
    const p = positionsFromFills([
      { symbol: "SPY", side: "buy", qty: 10, price: 100 },
      { symbol: "SPY", side: "buy", qty: 10, price: 110 },
      { symbol: "SPY", side: "sell", qty: 5, price: 120 },
    ]).get("SPY")!;
    expect(p.qty).toBe(15);
    expect(p.avgPrice).toBe(105);
    expect(p.realizedPnl).toBe(75);
  });

  it("handles shorts and flips through flat", () => {
    const p = positionsFromFills([
      { symbol: "MU", side: "sell", qty: 2, price: 1000 },
      { symbol: "MU", side: "buy", qty: 3, price: 990 },
    ]).get("MU")!;
    expect(p.qty).toBe(1);
    expect(p.avgPrice).toBe(990);
    expect(p.realizedPnl).toBe(20);
  });

  it("charges commissions to realized PnL", () => {
    const p = positionsFromFills([{ symbol: "F", side: "buy", qty: 1, price: 12, commission: 0.01 }]).get("F")!;
    expect(p.realizedPnl).toBeCloseTo(-0.01);
  });
});
