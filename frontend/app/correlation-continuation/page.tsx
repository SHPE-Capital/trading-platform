import type { Metadata } from "next";
import ReportViewer from "./ReportViewer";

export const metadata: Metadata = {
  title: "Correlation continuation backtests | SHPE Capital",
  description: "Inspect tick-based correlation-continuation backtest reports for any ETF pair.",
};

export default function CorrelationContinuationPage() {
  return <ReportViewer />;
}
