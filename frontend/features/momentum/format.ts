/** Pure helpers for the momentum live page. All thresholds come from the snapshot. */
import type { MomentumActiveConfig, MomentumPosition } from "./types";

const POLICY_LABEL: Record<MomentumActiveConfig["policy"], string> = {
  similarity: "Similarity-weighted",
  recency: "Recency-weighted",
  uniform: "Uniform",
};

/** One phrase per signal component, from the grid parameters ("<component>.<name>"). */
function componentPhrase(component: string, p: Record<string, number>): string {
  switch (component) {
    case "breakout":
      return `${p["breakout.n"]}-minute breakout${p["breakout.b"] ? ` (+${p["breakout.b"]} ATR)` : ""}`;
    case "ema":
      return `EMA ${p["ema.fast"]}/${p["ema.slow"]} trend${p["ema.d"] ? ` (gap ${p["ema.d"]} ATR)` : ""}`;
    case "rvol":
      return `relative volume ≥ ${p["rvol.v"]} (${p["rvol.w"]}-session)`;
    case "adx":
      return `ADX(${p["adx.period"]}) ≥ ${p["adx.q"]}`;
    case "vwap":
      return `VWAP band ${p["vwap.e"]}`;
    default:
      return component;
  }
}

const COMPONENT_ORDER = ["breakout", "ema", "rvol", "adx", "vwap"];
const rank = (c: string) => {
  const i = COMPONENT_ORDER.indexOf(c);
  return i < 0 ? COMPONENT_ORDER.length : i;
};

export function describeConfig(c: MomentumActiveConfig): string {
  // Breakout is the trigger, so it reads first; filters follow in a fixed order.
  const subset = [...c.subset].sort((a, b) => rank(a) - rank(b));
  return `${subset.map((s) => componentPhrase(s, c.params)).join(" + ")} — ${POLICY_LABEL[c.policy] ?? c.policy} policy`;
}

/** Hours since the calibration's data cutoff (what the runtime's freshness limit measures). */
export function artifactAgeHours(c: MomentumActiveConfig, now: Date): number {
  return (now.getTime() - new Date(c.decisionCutoff).getTime()) / 3_600_000;
}

export function isArtifactStale(c: MomentumActiveConfig, now: Date): boolean {
  return artifactAgeHours(c, now) > c.freshnessLimitHours;
}

/** Minutes until the max-hold exit; negative once overdue. Uses the runtime's due time when given. */
export function minutesLeft(p: MomentumPosition, maxHoldMinutes: number, now: Date): number {
  if (p.exitDueAt) return Math.round((new Date(p.exitDueAt).getTime() - now.getTime()) / 60_000);
  const held = (now.getTime() - new Date(p.enteredAt).getTime()) / 60_000;
  return Math.round(maxHoldMinutes - held);
}

/** Fraction of the halt line already used by losses, clamped to [0, 1]. */
export function haltUsage(dayPnlPct: number | null, haltPct: number | null): number {
  if (dayPnlPct === null || haltPct === null || haltPct <= 0 || dayPnlPct >= 0) return 0;
  return Math.min(1, -dayPnlPct / haltPct);
}

export function money(n: number): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function pct(n: number, digits = 2): string {
  return `${(n * 100).toFixed(digits)}%`;
}
