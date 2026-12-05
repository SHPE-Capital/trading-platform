import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { MomentumLiveView } from "../../features/momentum/MomentumLiveView";
import { buildMockSnapshot } from "../../features/momentum/mockData";
import { haltUsage, minutesLeft } from "../../features/momentum/format";
import MomentumPage from "../../app/momentum/page";
import { toSnapshot, type MomentumStatusResponse } from "../../features/momentum/apiSource";

const { apiGet } = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock("../../services/api", () => ({ apiGet }));

/** A /api/momentum/status body as the backend sends it. */
function statusBody(over: Partial<MomentumStatusResponse> = {}): MomentumStatusResponse {
  return {
    asOf: "2026-11-24T15:00:00.000Z",
    config: {
      configId: "5575e5f41ca2e9a0", policy: "similarity", subset: ["adx", "breakout"],
      params: { "adx.period": 14, "adx.q": 20, "breakout.b": 0.1, "breakout.n": 20 },
      activation: { start: "2026-11-23", end: "2026-11-27" }, decisionCutoff: "2026-11-20T21:00:00Z",
      artifactCreatedAt: "2026-11-20T21:05:00Z", freshness: { ageHours: 90, limitHours: 216, stale: false },
      noDeploymentReason: null,
      exit: { max_hold_minutes: 60, initial_stop_atr: 1.5, session_exit_minutes_before_close: 5 },
      universe: { size: 3, symbols: ["AAPL", "MSFT", "NVDA"] },
    },
    entries: { enabled: true, code: null, reason: null },
    runtimeConnected: true,
    runtime: { symbols: ["AAPL", "MSFT", "NVDA"], guard: { passed: true }, shadows: [{ policy: "uniform", signals: 2 }] },
    positions: [{
      symbol: "AAPL", qty: 10, entryPrice: 100, lastPrice: 101, stopPrice: 98.5, trailing: true,
      enteredAt: "2026-11-24T14:35:00Z", exitDueAt: "2026-11-24T15:36:00Z",
    }],
    orders: [{ id: "i1", symbol: "AAPL", side: "buy", qty: 10, status: "filled", at: "2026-11-24T14:34:01Z", audit: [{ stage: "fill", at: "x", detail: "10 @ 100" }] }],
    halt: { haltPct: 0.01, dayPnl: 10, dayPnlPct: 0.0001, halted: false },
    lastBarAt: "2026-11-24T14:59:00Z",
    ...over,
  };
}

beforeEach(() => {
  apiGet.mockReset();
});

const NOW = new Date("2026-11-13T15:00:00Z");

describe("momentum format helpers", () => {
  it("computes minutes left against the configured max hold", () => {
    const s = buildMockSnapshot(NOW);
    expect(minutesLeft(s.positions[0], 60, NOW)).toBe(38);
    expect(minutesLeft(s.positions[0], 30, NOW)).toBe(8);
    expect(minutesLeft(s.positions[1], 30, NOW)).toBeLessThan(0);
  });

  it("measures halt usage from loss only", () => {
    expect(haltUsage(-0.005, 0.01)).toBeCloseTo(0.5);
    expect(haltUsage(0.02, 0.01)).toBe(0);
    expect(haltUsage(-0.05, 0.01)).toBe(1);
  });
});

describe("MomentumLiveView", () => {
  it("renders config in plain language, positions and audit chain", () => {
    render(<MomentumLiveView snapshot={buildMockSnapshot(NOW)} now={NOW} />);
    expect(screen.getByText(/20-minute breakout \+ EMA 9\/21 trend/)).toBeInTheDocument();
    expect(screen.getByText("Artifact fresh: 30.0h old (limit 72h)")).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    expect(screen.getByText("NVDA")).toBeInTheDocument();
    expect(screen.getByText("38 min")).toBeInTheDocument();
    expect(screen.getByText(/halt line -1.00%/)).toBeInTheDocument();
    expect(screen.getByText(/rejected: STALE_QUOTE/)).toBeInTheDocument();
  });

  it("shows disabled entries, stale artifact, no-deployment reason and halt", () => {
    const s = buildMockSnapshot(NOW);
    s.entries = { enabled: false, code: "daily_halt", reason: "Daily halt reached" };
    s.halt = { ...s.halt, halted: true, dayPnlPct: -0.012 };
    s.config!.freshnessLimitHours = 12;
    s.config!.noDeploymentReason = "no config passed acceptance";
    s.positions = [];
    render(<MomentumLiveView snapshot={s} now={NOW} />);
    expect(screen.getByText("Disabled")).toBeInTheDocument();
    expect(screen.getByText("Daily halt reached")).toBeInTheDocument();
    expect(screen.getByText(/Stale artifact/)).toBeInTheDocument();
    expect(screen.getByText(/No deployment this week: no config passed acceptance/)).toBeInTheDocument();
    expect(screen.getByText(/HALTED/)).toBeInTheDocument();
    expect(screen.getByText("No open positions.")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });
});

describe("API snapshot", () => {
  it("maps the status response and renders real runtime data", () => {
    const s = toSnapshot(statusBody());
    expect(s.config).toMatchObject({ activationWeek: "2026-11-23", exit: { maxHoldMinutes: 60, initialStopAtr: 1.5 } });
    render(<MomentumLiveView snapshot={s} now={new Date(s.asOf)} />);
    expect(screen.getByText(/20-minute breakout \(\+0.1 ATR\) \+ ADX\(14\) ≥ 20 — Similarity-weighted policy/)).toBeInTheDocument();
    expect(screen.getByText("Artifact fresh: 90.0h old (limit 216h)")).toBeInTheDocument();
    expect(screen.getByText("36 min")).toBeInTheDocument(); // from exitDueAt
    expect(screen.getByText("98.50 (trailing)")).toBeInTheDocument();
    expect(screen.getByText(/session guard passed/)).toBeInTheDocument();
    expect(screen.getByText("Streaming 3 (most liquid first)")).toBeInTheDocument();
    expect(screen.getByText(/Shadows: uniform 2/)).toBeInTheDocument();
  });

  it("renders a not-running runtime with no artifact without crashing", () => {
    const s = toSnapshot(statusBody({
      config: null, runtimeConnected: false, runtime: null, positions: [], orders: [], lastBarAt: null,
      entries: { enabled: false, code: "no_artifact", reason: "No weekly config artifact has been uploaded" },
      halt: { haltPct: null, dayPnl: null, dayPnlPct: null, halted: false },
    }));
    render(<MomentumLiveView snapshot={s} now={new Date(s.asOf)} />);
    expect(screen.getByText(/No usable weekly configuration is in force: No weekly config artifact/)).toBeInTheDocument();
    expect(screen.getByText("Disabled")).toBeInTheDocument();
    expect(screen.getByText("No momentum run in the trading runtime")).toBeInTheDocument();
    expect(screen.getByText(/halt line —/)).toBeInTheDocument();
  });

  it("shows a restored position with no hold limit as exiting at the session exit", () => {
    const s = toSnapshot(statusBody());
    s.positions = [{ ...s.positions[0], exitDueAt: null, stopPrice: null, adopted: true }];
    render(<MomentumLiveView snapshot={s} now={new Date(s.asOf)} />);
    expect(screen.getByText("at session exit")).toBeInTheDocument();
    expect(screen.getByText("AAPL (adopted)")).toBeInTheDocument();
  });
});

describe("MomentumPage", () => {
  it("loads the status from the API", async () => {
    apiGet.mockResolvedValue(statusBody());
    render(<MomentumPage />);
    await waitFor(() => expect(screen.getByText("Active weekly configuration")).toBeInTheDocument());
    expect(apiGet).toHaveBeenCalledWith("/momentum/status");
    expect(screen.queryByText(/mock data/)).not.toBeInTheDocument();
  });

  it("shows an API failure", async () => {
    apiGet.mockImplementation(async () => { throw new Error("Status endpoint unavailable"); });
    render(<MomentumPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Status endpoint unavailable"));
  });
});
