import request from "supertest";
import { createApp } from "../../app/index";
import { env } from "../../config/env";
import { clearVerifiedCallers } from "../../app/middleware/requireAuth";
import { BacktestEngine } from "../../core/backtest/backtestEngine";
import * as repositories from "../../adapters/supabase/repositories";
import * as jobs from "../../adapters/supabase/backtestJobRepository";
import * as review from "../../adapters/supabase/reviewRepositories";
import { getSupabaseClient } from "../../adapters/supabase/client";

jest.mock("../../core/backtest/backtestEngine");
jest.mock("../../adapters/supabase/repositories", () => ({
  ...jest.requireActual("../../adapters/supabase/repositories"),
  findMatchingBacktestResult: jest.fn(),
  backtestResultExists: jest.fn(),
  getStrategyById: jest.fn(),
}));
jest.mock("../../adapters/supabase/backtestJobRepository");
jest.mock("../../adapters/supabase/reviewRepositories");
jest.mock("../../adapters/supabase/client");

const mockGetUser = jest.fn();
(getSupabaseClient as jest.Mock).mockReturnValue({ auth: { getUser: mockGetUser } });

const mockEnqueue = jobs.enqueueBacktestJob as jest.Mock;

describe("Backtest HTTP API", () => {
  const app = createApp();

  beforeEach(() => {
    jest.clearAllMocks();
    clearVerifiedCallers();
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-1" } }, error: null });
    (review.getAppUserById as jest.Mock).mockResolvedValue({
      id: "user-1", email: "member@shpe.test", displayName: "Member", role: "member", membershipStatus: "active",
    });
    (repositories.findMatchingBacktestResult as jest.Mock).mockResolvedValue(null);
    (jobs.findReusableJob as jest.Mock).mockResolvedValue(null);
    mockEnqueue.mockImplementation(async ({ id }: { id: string }) => ({ jobId: id, status: "queued", deduped: false }));
  });

  const payload = {
    name: "Test Run",
    startDate: "2023-01-01",
    endDate: "2023-01-07",
    initialCapital: 100000,
    strategyConfig: { type: "pairs_trading", leg1Symbol: "SPY", leg2Symbol: "QQQ", symbols: ["SPY", "QQQ"] },
  };

  test("POST /api/backtests/run — queues a job and returns 202", async () => {
    const response = await request(app).post("/api/backtests/run").set("Authorization", "Bearer valid").send(payload);

    expect(response.status).toBe(202);
    expect(response.body.backtestId).toBeDefined();
    expect(response.body.message).toContain("Backtest queued");
    expect(mockEnqueue).toHaveBeenCalledTimes(1);
  });

  test("backtests another catalog strategy and resolves its version server-side", async () => {
    const response = await request(app).post("/api/backtests/run").set("Authorization", "Bearer valid").send({
      ...payload, strategyVersion: 999,
      strategyConfig: { type: "minute_reversal", symbols: ["SPY"] },
    });
    expect(response.status).toBe(202);
    expect(mockEnqueue.mock.calls[0][0].config.strategyVersion).not.toBe(999);
    expect(mockEnqueue.mock.calls[0][0].config.strategyConfig.type).toBe("minute_reversal");
  });

  test("rejects an invalid reversal config before queueing", async () => {
    const response = await request(app).post("/api/backtests/run").set("Authorization", "Bearer valid").send({
      ...payload, strategyConfig: { type: "beginner_reversal", symbols: ["SPY"], qtyPerTrade: 0 },
    });
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/qtyPerTrade/);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // Process isolation. Trading runtimes mount this same API. Before the queue,
  // that meant a UI backtest could run the engine inside the live process; now
  // every process only enqueues, and the engine runs in a worker.
  // ---------------------------------------------------------------------------
  describe("process isolation", () => {
    test("a trading process enqueues instead of running the engine in-process", async () => {
      const tradingApp = createApp({ orchestrator: {} as never, executionMode: "paper" });

      const response = await request(tradingApp).post("/api/backtests/run").set("Authorization", "Bearer valid").send(payload);

      expect(response.status).toBe(202);
      expect(mockEnqueue).toHaveBeenCalledTimes(1);
      expect(BacktestEngine.prototype.run).not.toHaveBeenCalled();
    });

    test("the API-only process behaves the same way", async () => {
      const response = await request(createApp()).post("/api/backtests/run").set("Authorization", "Bearer valid").send(payload);
      expect(response.status).toBe(202);
      expect(BacktestEngine.prototype.run).not.toHaveBeenCalled();
    });
  });

  describe("submission limits", () => {
    const run = (body: object) =>
      request(app).post("/api/backtests/run").set("Authorization", "Bearer valid").send({ ...payload, ...body });
    // env is read-only in its type; the tests flip the limits on the mocked object.
    const limits = env as unknown as { backtestMaxDays: number; backtestAllowQuoteFills: boolean };
    const saved = { maxDays: limits.backtestMaxDays, quotes: limits.backtestAllowQuoteFills };
    afterEach(() => {
      limits.backtestMaxDays = saved.maxDays;
      limits.backtestAllowQuoteFills = saved.quotes;
    });

    test("rejects dates that do not parse or run backwards", async () => {
      expect((await run({ startDate: "not-a-date" })).status).toBe(400);
      const backwards = await run({ startDate: "2024-03-01", endDate: "2024-01-01" });
      expect(backwards.status).toBe(400);
      expect(backwards.body.error).toContain("after startDate");
      expect(mockEnqueue).not.toHaveBeenCalled();
    });

    test("rejects a range longer than BACKTEST_MAX_DAYS", async () => {
      limits.backtestMaxDays = 30;
      const tooLong = await run({ startDate: "2024-01-01", endDate: "2024-03-01" });
      expect(tooLong.status).toBe(400);
      expect(tooLong.body.error).toContain("at most 30 days");
      expect((await run({ startDate: "2024-01-01", endDate: "2024-01-20" })).status).toBe(202);
    });

    test("rejects quote fills when the server disallows them", async () => {
      limits.backtestAllowQuoteFills = false;
      const quote = await run({ execution: { model: "quote" } });
      expect(quote.status).toBe(400);
      expect(quote.body.error).toContain("Quote-fill");
      expect((await run({})).status).toBe(202);
    });
  });

  test("POST /api/backtests/run — handles missing fields with 400", async () => {
    const response = await request(app).post("/api/backtests/run").set("Authorization", "Bearer valid").send({ symbol: "SPY" });

    expect(response.status).toBe(400);
    expect(response.body.error).toContain("required");
  });

  test("GET /health — returns 200 ok", async () => {
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
  });

  test("ANY /invalid — returns 404", async () => {
    const response = await request(app).get("/api/invalid");
    expect(response.status).toBe(404);
  });

  test("POST /api/backtests/run — handles malformed JSON with 400", async () => {
    const response = await request(app)
      .post("/api/backtests/run")
      .send("invalid-json")
      .set("Content-Type", "application/json");

    expect(response.status).toBe(400);
  });

  // None of these fail in the engine: it "completes" them with corrupt metrics
  // (a string capital concatenates into equity "abc0", zero capital divides to
  // NaN, an unparseable start date gives a NaN period), and that result is then
  // saved and reused as if it were real. They have to be stopped before the queue.
  const badRuns: Array<[string, object]> = [
    ["zero initialCapital", { initialCapital: 0 }],
    ["negative initialCapital", { initialCapital: -100 }],
    ["string initialCapital", { initialCapital: "100000" }],
    ["object initialCapital", { initialCapital: {} }],
    ["unparseable startDate", { startDate: "garbage" }],
    ["numeric startDate", { startDate: 12345 }],
    ["endDate before startDate", { startDate: "2023-02-01", endDate: "2023-01-01" }],
    ["negative slippageBps", { slippageBps: -5 }],
    ["string slippageBps", { slippageBps: "5" }],
    ["negative commissionPerShare", { commissionPerShare: -0.01 }],
    ["unknown dataGranularity", { dataGranularity: "tick" }],
    ["non-object riskConfig", { riskConfig: "tight" }],
    ["string riskConfig field", { riskConfig: { maxIntradayDrawdownPct: "abc" } }],
    ["object name", { name: {} }],
  ];

  test.each(badRuns)("POST /api/backtests/run — %s is a 400 and queues nothing", async (_label, override) => {
    const response = await request(app)
      .post("/api/backtests/run")
      .set("Authorization", "Bearer valid")
      .send({ ...payload, ...override });

    expect(response.status).toBe(400);
    expect(mockEnqueue).not.toHaveBeenCalled();
  });
  // strategyId is copied into the queued config and, on save, into
  // backtest_results.strategy_id (uuid, FK to strategies). Unchecked, a value
  // that is not a saved strategy's id runs the whole backtest and then fails
  // the save with a 500 on every retry.
  describe("strategy link", () => {
    const STRATEGY = "11111111-1111-4111-8111-111111111111";
    const run = (body: object) =>
      request(app).post("/api/backtests/run").set("Authorization", "Bearer valid").send({ ...payload, ...body });

    beforeEach(() => {
      (repositories.getStrategyById as jest.Mock).mockImplementation(async (id: string) =>
        (id === STRATEGY ? { id: STRATEGY } : null));
    });

    test.each<[string, unknown]>([
      ["a non-uuid strategyId", "not-a-uuid"],
      ["an unknown strategyId", "22222222-2222-4222-8222-222222222222"],
      ["an empty strategyId", ""],
      ["a numeric strategyId", 42],
      ["an object strategyId", { id: STRATEGY }],
    ])("refuses %s before queueing", async (_label, strategyId) => {
      const response = await run({ strategyId });
      expect(response.status).toBe(400);
      expect(response.body.error).toMatch(/strategyId/);
      expect(mockEnqueue).not.toHaveBeenCalled();
    });

    test("queues with a saved strategy's id", async () => {
      const response = await run({ strategyId: STRATEGY });
      expect(response.status).toBe(202);
      expect(mockEnqueue.mock.calls[0][0].config.strategyId).toBe(STRATEGY);
    });

    test("queues without a strategyId, as an unsaved config", async () => {
      expect((await run({})).status).toBe(202);
      expect(repositories.getStrategyById).not.toHaveBeenCalled();
    });
  });
});
