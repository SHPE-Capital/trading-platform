import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ReportViewer from "../../app/correlation-continuation/ReportViewer";

const report = {
  schemaVersion: 1,
  source: {
    kind: "synthetic", description: "Deterministic QA fixture", start: "2026-11-02", end: "2026-11-02",
    limitations: ["Quotes are synthetic."],
  },
  runs: [
    {
      name: "Rules only",
      config: { requireAi: false },
      metrics: { trades: 1, netPnl: 17.34, winRate: 1, maxDrawdown: 0, profitFactor: null },
      days: [{ date: "2026-11-02", pnl: 17.34, trades: 1, eligible: true }],
      trades: [{ entryTs: 1793631600000, exitTs: 1793631900000, direction: "long", qty: 2, entryPrice: 600, exitPrice: 608.67, pnl: 17.34, reason: "profit_target" }],
      diagnostics: { gates: { approved: 1 }, lastAnalysis: { regime: "bullish" } },
    },
    {
      name: "Ollama required",
      config: { requireAi: true },
      metrics: { trades: 0, netPnl: 0, winRate: null, maxDrawdown: 0, profitFactor: null },
      days: [{ date: "2026-11-02", pnl: 0, trades: 0, eligible: true }],
      trades: [],
      diagnostics: { gates: { aiUnavailable: 1 }, lastAssessment: null },
    },
  ],
};

function upload(text: string) {
  const file = Object.assign(new File([text], "results.json", { type: "application/json" }), { text: async () => text });
  fireEvent.change(screen.getByLabelText("Open report JSON"), { target: { files: [file] } });
}

describe("continuation report viewer", () => {
  it("retains provenance and shows the selected run's trades and gates", async () => {
    render(<ReportViewer />);
    upload(JSON.stringify(report));

    expect(await screen.findByText("Synthetic data")).toBeVisible();
    expect(screen.getByText("Quotes are synthetic.")).toBeVisible();
    expect(screen.getByText("Profit target")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Ollama required" }));
    expect(screen.getByText("AI Unavailable")).toBeVisible();
    expect(screen.getByText(/No trades completed in the eligible sessions/)).toBeVisible();
    expect(screen.queryByText("Profit target")).toBeNull();
  });

  it("shows the setup funnel and its counts in the run comparison", async () => {
    const funnel = { regimeMinutes: { bullish: 30, bearish: 10, ranging: 0, uncertain: 60 }, touchQQQ: 3, touchSPY: 8, paired: 2, confirmed: 1, invalidated: 9, candidates: 1 };
    const withFunnel = { ...report, runs: report.runs.map((run) => ({ ...run, diagnostics: { ...run.diagnostics, funnel } })) };
    render(<ReportViewer />);
    upload(JSON.stringify(withFunnel));

    expect(await screen.findByRole("heading", { name: "Setup funnel" })).toBeVisible();
    expect(screen.getByText(/9 touched setups were invalidated/)).toBeVisible();
    expect(screen.getByText("SPY boundary touches").nextSibling?.nextSibling).toHaveTextContent("8");
    expect(screen.getByText("30%")).toBeVisible(); // bullish share of 100 regime minutes
    expect(screen.getByRole("columnheader", { name: "Candidates" })).toBeVisible();
  });

  it("keeps the valid report open if a different file is malformed", async () => {
    render(<ReportViewer />);
    upload(JSON.stringify(report));
    expect(await screen.findByText("Synthetic data")).toBeVisible();

    upload("{invalid");
    expect(await screen.findByRole("alert")).toHaveTextContent("The previous report is still open.");
    expect(screen.getByText("Synthetic data")).toBeVisible();
  });
});
