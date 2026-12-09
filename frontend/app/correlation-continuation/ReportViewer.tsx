"use client";

import Link from "next/link";
import { useState, type ChangeEvent, type ReactNode } from "react";
import { isRecord, parseReport, type Report, type Run, type Session } from "./report";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const pct = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
const diagnosticNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 5 });
const eastern = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit",
});
const card = "rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900";
const muted = "text-zinc-600 dark:text-zinc-400";
const tableHeader = "whitespace-nowrap border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 text-left text-xs font-medium text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400";
const tableCell = "px-4 py-2.5 align-top";

function pnlClass(value: number) {
  if (value === 0) return muted;
  return value > 0 ? "text-emerald-700 dark:text-emerald-400" : "text-red-700 dark:text-red-400";
}

function label(key: string): string {
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ")
    .replace(/\b(ai|qqq|spy|ema|atr|adx|macd|vwap)\b/g, (word) => word.toUpperCase());
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className={`${card} min-w-0 overflow-hidden`}>
      <div className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800 sm:px-5">
        <h2 className="text-sm font-semibold">{title}</h2>
        {note && <p className={`mt-1 text-xs ${muted}`}>{note}</p>}
      </div>
      {children}
    </section>
  );
}

interface Funnel {
  regimeMinutes: Record<string, number>;
  touchTrade: number;
  touchConfirm: number;
  paired: number;
  confirmed: number;
  invalidated: number;
  candidates: number;
}

/** The runner's cumulative setup funnel, when the report carries one. */
function funnelOf(run: Run): Funnel | null {
  const value = run.diagnostics.funnel;
  if (!isRecord(value) || !isRecord(value.regimeMinutes)) return null;
  // Reports written before pairs were configurable used touchQQQ/touchSPY.
  const normalized: Record<string, unknown> = { ...value, touchTrade: value.touchTrade ?? value.touchQQQ, touchConfirm: value.touchConfirm ?? value.touchSPY };
  const counts = ["touchTrade", "touchConfirm", "paired", "confirmed", "invalidated", "candidates"] as const;
  if (!counts.every((key) => typeof normalized[key] === "number")) return null;
  return normalized as unknown as Funnel;
}

function pairOf(run: Run): { trade: string; confirm: string } {
  return run.pair ?? { trade: "QQQ", confirm: "SPY" };
}

function SetupFunnel({ run }: { run: Run }) {
  const funnel = funnelOf(run);
  if (!funnel) return null;
  const minutes = Object.values(funnel.regimeMinutes).reduce((sum, value) => sum + value, 0);
  const { trade, confirm } = pairOf(run);
  const stages: [string, number, string][] = [
    [`${trade} boundary touches`, funnel.touchTrade, `${trade} came within the touch tolerance of the trend-side range boundary.`],
    [`${confirm} boundary touches`, funnel.touchConfirm, `${confirm} did the same (not required when the confirmation instrument is off).`],
    ["Paired touches", funnel.paired, "All required symbols touched within the touch window."],
    ["Confirmations", funnel.confirmed, "Completed candles of the confirming instrument met the confirmation score."],
    ["Entry candidates", funnel.candidates, "Passed correlation, late-entry and momentum checks; then risk, filters and AI decide."],
    ["Trades", run.metrics.trades, "Completed round trips."],
  ];
  const widest = Math.max(1, ...stages.map(([, value]) => value));
  return (
    <Section title="Setup funnel" note={`Where boundary opportunities stopped. ${funnel.invalidated} touched setups were invalidated by a breakout beyond the boundary.`}>
      <div className="grid gap-5 px-4 py-4 sm:px-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div>
          <h3 className="text-xs font-semibold">Joint regime, 10:00–15:00 ET</h3>
          <dl className="mt-2 space-y-1.5 text-xs tabular-nums">
            {Object.entries(funnel.regimeMinutes).map(([regime, value]) => (
              <div key={regime} className="grid grid-cols-[5.5rem_minmax(0,1fr)_3.5rem] items-center gap-2">
                <dt className={muted}>{label(regime)}</dt>
                <dd className="h-2 rounded bg-zinc-100 dark:bg-zinc-800"><div className="h-2 rounded bg-blue-600 dark:bg-blue-400" style={{ width: `${minutes ? (value / minutes) * 100 : 0}%` }} /></dd>
                <dd className="text-right">{minutes ? pct.format(value / minutes) : "—"}</dd>
              </div>
            ))}
          </dl>
          <p className={`mt-2 text-xs ${muted}`}>{number.format(minutes)} minutes on sessions with a valid range.</p>
        </div>
        <ol className="space-y-2 text-xs tabular-nums">
          {stages.map(([name, value, help]) => (
            <li key={name} title={help} className="grid grid-cols-[9.5rem_minmax(0,1fr)_2.5rem] items-center gap-2">
              <span className={muted}>{name}</span>
              <span className="h-2 rounded bg-zinc-100 dark:bg-zinc-800"><span className="block h-2 rounded bg-emerald-600 dark:bg-emerald-400" style={{ width: `${(value / widest) * 100}%` }} /></span>
              <span className="text-right font-medium">{number.format(value)}</span>
            </li>
          ))}
        </ol>
      </div>
    </Section>
  );
}

function ReportComparison({ runs, selected, select }: { runs: Run[]; selected: number; select: (index: number) => void }) {
  return (
    <Section title="Run comparison" note="Select a run to inspect sessions, trades, and decision diagnostics.">
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead><tr>{["Configuration", "Eligible sessions", "Paired", "Confirmed", "Candidates", "Trades", "Net P&L", "Win rate", "Max drawdown", "Profit factor"].map((heading) => <th key={heading} scope="col" className={tableHeader}>{heading}</th>)}</tr></thead>
          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {runs.map((run, index) => (
              <tr key={index} className={selected === index ? "bg-blue-50/80 dark:bg-blue-950/40" : undefined}>
                <th scope="row" className={`${tableCell} text-left font-medium`}>
                  <button type="button" aria-pressed={selected === index} onClick={() => select(index)} className="whitespace-nowrap rounded text-blue-800 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600 dark:text-blue-300">{run.name}</button>
                </th>
                <td className={tableCell}>{run.days.filter((day) => day.eligible).length} / {run.days.length}</td>
                {(["paired", "confirmed", "candidates"] as const).map((key) => {
                  const funnel = funnelOf(run);
                  return <td key={key} className={`${tableCell} ${muted}`}>{funnel ? number.format(funnel[key]) : "—"}</td>;
                })}
                <td className={tableCell}>{number.format(run.metrics.trades)}</td>
                <td className={`${tableCell} ${pnlClass(run.metrics.netPnl)}`}>{usd.format(run.metrics.netPnl)}</td>
                <td className={tableCell}>{run.metrics.winRate === null ? "—" : pct.format(run.metrics.winRate)}</td>
                <td className={tableCell}>{usd.format(run.metrics.maxDrawdown)}</td>
                <td className={tableCell}>{run.metrics.profitFactor === null ? "—" : number.format(run.metrics.profitFactor)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function Sessions({ days }: { days: Session[] }) {
  const maxPnl = days.reduce((max, day) => Math.max(max, Math.abs(day.pnl)), 0);
  return (
    <Section title="Daily P&L" note="Sessions and dates shown in Eastern Time.">
      {days.length === 0 ? <p className={`px-4 py-4 text-sm ${muted}`}>No session records were supplied.</p> : (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="sticky top-0"><tr>{["Date", "Session", "Trades", "Net P&L"].map((heading) => <th key={heading} scope="col" className={tableHeader}>{heading}</th>)}</tr></thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {days.map((day, index) => (
                <tr key={`${day.date}-${index}`}>
                  <th scope="row" className={`${tableCell} whitespace-nowrap text-left font-medium`}>{day.date.slice(0, 10)}</th>
                  <td className={tableCell}>
                    <span className={day.eligible ? "text-emerald-700 dark:text-emerald-400" : "text-amber-800 dark:text-amber-300"}>{day.eligible ? "Eligible" : "Skipped"}</span>
                    {day.reason && <span className={`mt-0.5 block text-xs ${muted}`}>{day.reason}</span>}
                  </td>
                  <td className={tableCell}>{number.format(day.trades)}</td>
                  <td className={`${tableCell} min-w-24 ${pnlClass(day.pnl)}`}>
                    {usd.format(day.pnl)}
                    {day.pnl !== 0 && <div aria-hidden="true" className={`mt-1 h-1 rounded ${day.pnl > 0 ? "bg-emerald-500" : "bg-red-500"}`} style={{ width: `${Math.abs(day.pnl) / maxPnl * 100}%` }} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function TradeHistory({ trades }: { trades: Run["trades"] }) {
  return (
    <Section title="Trade history" note="Fills and exits on the traded instrument. Times shown in Eastern Time.">
      {trades.length === 0 ? <p className={`px-4 py-4 text-sm ${muted}`}>This run recorded no completed trades.</p> : (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-sm tabular-nums">
            <thead className="sticky top-0"><tr>{["Entered", "Exited", "Side", "Shares", "Entry", "Exit", "Stop distance", "Risk at stop", "Net P&L", "Exit reason"].map((heading) => <th key={heading} scope="col" className={tableHeader}>{heading}</th>)}</tr></thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {trades.map((trade, index) => (
                <tr key={`${trade.entryTs}-${index}`}>
                  <td className={`${tableCell} whitespace-nowrap`}>{eastern.format(trade.entryTs)}</td>
                  <td className={`${tableCell} whitespace-nowrap`}>{eastern.format(trade.exitTs)}</td>
                  <td className={`${tableCell} capitalize`}>{trade.direction}</td>
                  <td className={tableCell}>{number.format(trade.qty)}</td>
                  <td className={tableCell}>{usd.format(trade.entryPrice)}</td>
                  <td className={tableCell}>{usd.format(trade.exitPrice)}</td>
                  <td className={tableCell}>{trade.stopDistance === undefined ? "—" : usd.format(trade.stopDistance)}</td>
                  <td className={tableCell}>{trade.stopDistance === undefined ? "—" : usd.format(trade.stopDistance * trade.qty)}</td>
                  <td className={`${tableCell} ${pnlClass(trade.pnl)}`}>{usd.format(trade.pnl)}</td>
                  <td className={tableCell}>{label(trade.reason)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function Fields({ values }: { values: Record<string, unknown> }) {
  return (
    <dl className="divide-y divide-zinc-100 text-xs dark:divide-zinc-800">
      {Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => {
        const complex = Array.isArray(value) || isRecord(value);
        const timestamp = typeof value === "number" && /(?:^ts$|Ts$|At$)/.test(key) && Number.isFinite(new Date(value).getTime());
        return (
          <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] gap-3 py-2">
            <dt className={`break-words ${muted}`}>{label(key)}</dt>
            <dd className="min-w-0 text-right font-medium tabular-nums">
              {complex ? (
                <details>
                  <summary className="cursor-pointer text-blue-800 dark:text-blue-300">{Array.isArray(value) ? `${value.length} items` : "View"}</summary>
                  <pre className="mt-2 max-h-64 overflow-auto rounded bg-zinc-100 p-2 text-left text-[11px] dark:bg-zinc-950">{JSON.stringify(value, null, 2)}</pre>
                </details>
              ) : <span className="break-words">{value === null ? "—" : timestamp ? eastern.format(value) : typeof value === "number" ? diagnosticNumber.format(value) : String(value)}</span>}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function MarketAnalysis({ analysis }: { analysis: Record<string, unknown> }) {
  const { markets, regime, rangeReady, correlation, relativeStrength, ...context } = analysis;
  return (
    <div className="space-y-3">
      <Fields values={{ regime, rangeReady, correlation, relativeStrength }} />
      {isRecord(markets) && Object.keys(markets).map((symbol) => {
        const market = markets[symbol];
        if (!isRecord(market)) return null;
        const { range, candles, ...indicators } = market;
        const latest = Array.isArray(candles) ? candles.at(-1) as unknown : null;
        return (
          <details key={symbol} className="rounded border border-zinc-200 px-3 py-2 dark:border-zinc-800">
            <summary className="cursor-pointer text-xs font-semibold text-blue-800 dark:text-blue-300">{symbol} range and indicators</summary>
            {isRecord(range) ? <Fields values={range} /> : <p className={`mt-2 text-xs ${muted}`}>No frozen range is available.</p>}
            <Fields values={indicators} />
            {isRecord(latest) && <><p className="mt-2 text-xs font-semibold">Latest completed candle</p><Fields values={latest} /></>}
          </details>
        );
      })}
      <details>
        <summary className="cursor-pointer text-xs text-blue-800 dark:text-blue-300">Setup and coverage</summary>
        <Fields values={context} />
      </details>
    </div>
  );
}

function Diagnostics({ run }: { run: Run }) {
  const { gates, lastAnalysis, lastAssessment, ...rest } = run.diagnostics;
  // The setup funnel has its own section.
  const detail = Object.fromEntries(Object.entries(rest).filter(([key]) => key !== "funnel"));
  const hasGates = isRecord(gates) && Object.keys(gates).length > 0;
  return (
    <Section title="Decision diagnostics" note="Values captured by the selected run.">
      <div className="space-y-3 px-4 py-3 sm:px-5">
        {hasGates && <div><h3 className="text-xs font-semibold">Entry gates</h3><Fields values={gates} /></div>}
        {Object.keys(detail).length > 0 && <Fields values={detail} />}
        {!hasGates && Object.keys(detail).length === 0 && <p className={`text-sm ${muted}`}>No gate or execution counts were supplied.</p>}
        <details className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <summary className="cursor-pointer text-xs font-semibold text-blue-800 dark:text-blue-300">
            Latest market analysis{isRecord(lastAnalysis) && typeof lastAnalysis.regime === "string" ? ` · ${label(lastAnalysis.regime)}` : ""}
          </summary>
          <div className="mt-2">
            {isRecord(lastAnalysis) ? <MarketAnalysis analysis={lastAnalysis} /> : <p className={`text-xs ${muted}`}>No market snapshot was captured.</p>}
          </div>
        </details>
        <details className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <summary className="cursor-pointer text-xs font-semibold text-blue-800 dark:text-blue-300">Latest AI assessment</summary>
          <div className="mt-2">
            {isRecord(lastAssessment) ? <Fields values={lastAssessment} /> : <p className={`text-xs ${muted}`}>No AI assessment was captured.</p>}
          </div>
        </details>
        <details className="border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <summary className="cursor-pointer text-xs font-semibold text-blue-800 dark:text-blue-300">Run parameters</summary>
          <div className="mt-2"><Fields values={run.config} /></div>
        </details>
      </div>
    </Section>
  );
}

export default function ReportViewer() {
  const [loaded, setLoaded] = useState<{ report: Report; filename: string } | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  async function importReport(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    input.value = "";
    setReading(true);
    setError(null);
    try {
      setLoaded({ report: parseReport(await file.text()), filename: file.name });
      setSelected(0);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not open the report.");
    } finally {
      setReading(false);
    }
  }

  const report = loaded?.report;
  const run = report?.runs[selected];
  const eligible = run?.days.filter((day) => day.eligible).length ?? 0;

  return (
    <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 text-zinc-900 dark:text-zinc-100 sm:px-6 lg:px-8">
      <header className="space-y-3">
        <Link href="/backtest" className={`text-sm underline-offset-4 hover:underline ${muted}`}>← Backtest</Link>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Correlation continuation backtests</h1>
            <p className={`mt-1 text-sm ${muted}`}>Compare tick-based runs across ETF pairs and configurations.</p>
          </div>
          <label className={`relative inline-flex min-h-10 items-center rounded-md bg-zinc-900 px-4 text-sm font-medium text-white focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-blue-600 dark:bg-zinc-100 dark:text-zinc-900 ${reading ? "cursor-wait opacity-70" : "cursor-pointer hover:bg-zinc-700 dark:hover:bg-zinc-300"}`}>
            {reading ? "Reading report…" : "Open report JSON"}
            <input type="file" accept=".json,application/json" onChange={(event) => void importReport(event)} disabled={reading} className="sr-only" />
          </label>
        </div>
      </header>

      {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">{error}{loaded && " The previous report is still open."}</p>}

      {!report || !run ? (
        <section className={`${card} p-6`}>
          <h2 className="text-sm font-semibold">Open a backtest report</h2>
          <p className={`mt-2 text-sm ${muted}`}>Choose a JSON report exported by the correlation-continuation backtest runner. The file stays in this browser tab.</p>
        </section>
      ) : (
        <>
          <section aria-label="Data source" className={`${card} flex flex-wrap items-start justify-between gap-3 px-4 py-3 sm:px-5`}>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className={`rounded border px-2 py-0.5 text-xs font-semibold ${report.source.kind === "synthetic" ? "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300" : "border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800"}`}>
                  {report.source.kind === "synthetic" ? "Synthetic data" : "Historical data"}
                </span>
                <span className={`text-xs tabular-nums ${muted}`}>{report.source.start.slice(0, 10)} to {report.source.end.slice(0, 10)}</span>
              </div>
              <p className={`mt-2 break-words text-sm ${muted}`}>{report.source.description}</p>
              {report.source.kind === "synthetic" && <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">Synthetic runs verify simulated behavior. A trading edge requires historical evidence.</p>}
              {report.source.limitations && report.source.limitations.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-amber-800 dark:text-amber-300">
                  {report.source.limitations.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
                </ul>
              )}
            </div>
            <p className={`max-w-full break-all font-mono text-xs ${muted}`}>{loaded.filename}</p>
          </section>

          <ReportComparison runs={report.runs} selected={selected} select={setSelected} />

          <div className="space-y-2">
            <h2 className="text-lg font-semibold tracking-tight">{run.name}</h2>
            {run.metrics.trades === 0 && <p className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">{eligible > 0 ? "No trades completed in the eligible sessions." : "No sessions met the data requirements for this run."} Win rate and profit factor require completed trades.</p>}
          </div>

          <SetupFunnel run={run} />
          <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Sessions days={run.days} />
            <Diagnostics run={run} />
          </div>
          <TradeHistory trades={run.trades} />
        </>
      )}
    </div>
  );
}
