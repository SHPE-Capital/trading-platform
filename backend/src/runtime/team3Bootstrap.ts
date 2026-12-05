/**
 * runtime/team3Bootstrap.ts
 *
 * Paired day-bootstrap of two saved Team 3 backtests (R6-T1; keep rule in
 * docs/team3/MASTER.md, Testing rules). A is the baseline, B the row.
 *
 *   npx ts-node src/runtime/team3Bootstrap.ts <rowId>                 (vs its universe's frozen V4 baseline)
 *   npx ts-node src/runtime/team3Bootstrap.ts <baselineId> <rowId> [--draws 10000] [--seed 20261123]
 *   npx ts-node src/runtime/team3Bootstrap.ts <baseline.trades.json> <row.trades.json>   (local runs: TEAM3_DUMP files)
 *
 * One id: the row's universe is read from its saved symbols and the matching
 * baseline is used (Momentum -> A04, Core -> A03; TEAM3_BASELINES in protocol.ts).
 * Two ids: both runs must be the same universe, or it refuses.
 *
 * Reads both equity curves from Supabase, rebuilds daily net P&L by ET date
 * (contract/daily.ts), and prints one line:
 *   TEAM3_BOOT {"a":..,"b":..,"all":{n,meanDiff,shareBBeatsA,ci95},"firstHalf":..,"secondHalf":..,"halvesAgree":..}
 *
 * Refuses runs that touch out-of-sample days unless --stage3 is given (OOS ban).
 */

import fs from "node:fs";
import { getBacktestResultById } from "../adapters/supabase/repositories";
import { pairedDayBootstrap, BOOTSTRAP_DEFAULTS } from "../strategies/team3Reversal/contract/bootstrap";
import { dailyPnl, type DailyPnl } from "../strategies/team3Reversal/contract/daily";
import { TEAM3_BASELINES, oosLocked, universeOf } from "../strategies/team3Reversal/contract/protocol";
import { logger } from "../utils/logger";

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

interface Run { daily: DailyPnl[]; window: { startDate: string; endDate: string }; symbols: string[] }

const isDump = (ref: string) => ref.endsWith(".json");

/** A saved backtest by id (Supabase), or a local TEAM3_DUMP file written by runtime/team3Backtest.ts. */
async function load(ref: string, stage3: boolean): Promise<Run> {
  let run: Run;
  if (isDump(ref)) {
    const dump = JSON.parse(fs.readFileSync(ref, "utf8")) as Partial<Run>;
    if (!dump.daily || !dump.window || !dump.symbols) throw new Error(`${ref}: no daily P&L in this dump (rerun it with the current runtime/team3Backtest.ts)`);
    run = { daily: dump.daily, window: dump.window, symbols: dump.symbols };
  } else {
    const result = await getBacktestResultById(ref);
    if (!result) throw new Error(`backtest ${ref} not found (was its summary saved?)`);
    const cfg = result.config as unknown as { startDate: string; endDate: string; initialCapital: number; strategyConfig: { symbols?: string[] } };
    const window = { startDate: cfg.startDate, endDate: cfg.endDate };
    run = { daily: dailyPnl(result.equity_curve ?? [], cfg.initialCapital, window), window, symbols: cfg.strategyConfig.symbols ?? [] };
  }
  if (oosLocked(run.window.endDate, stage3)) {
    throw new Error(`backtest ${ref} ends ${run.window.endDate}, after the in-sample window: OOS is locked until Stage 3 (pass --stage3 only then)`);
  }
  return run;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const positional = args.filter((x, i) => !x.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && args[i - 1] !== "--stage3"));
  if (positional.length < 1 || positional.length > 2) throw new Error("usage: team3Bootstrap.ts [<baselineId>] <rowId> [--draws N] [--seed S] [--stage3]");
  const draws = Number(flag(args, "--draws") ?? BOOTSTRAP_DEFAULTS.draws);
  const seed = Number(flag(args, "--seed") ?? BOOTSTRAP_DEFAULTS.seed);
  const stage3 = args.includes("--stage3");

  const universe = (r: Run) => universeOf(r.symbols);
  let idA: string, idB: string;
  let a: Awaited<ReturnType<typeof load>>, b: Awaited<ReturnType<typeof load>>;
  if (positional.length === 1) {
    idB = positional[0];
    if (isDump(idB)) throw new Error("a dump has no saved baseline to compare with: pass <baseline.trades.json> <row.trades.json>");
    b = await load(idB, stage3);
    const u = universe(b);
    if (!u || u === "expanded") throw new Error(`backtest ${idB}: no frozen baseline for this universe (${u ?? "?"}); pass the baseline id explicitly`);
    idA = TEAM3_BASELINES[u];
    a = await load(idA, stage3);
  } else {
    [idA, idB] = positional;
    [a, b] = await Promise.all([load(idA, stage3), load(idB, stage3)]);
    const ua = universe(a), ub = universe(b);
    if (!ua || ua !== ub) throw new Error(`universes differ or are unknown: A ${ua ?? "?"}, B ${ub ?? "?"} (compare Momentum rows to A04 and Core rows to A03)`);
  }
  if (a.window.startDate !== b.window.startDate || a.window.endDate !== b.window.endDate) {
    throw new Error(`windows differ: A ${a.window.startDate}..${a.window.endDate}, B ${b.window.startDate}..${b.window.endDate}`);
  }
  const dailyA = a.daily, dailyB = b.daily;
  const boot = pairedDayBootstrap(dailyA, dailyB, { draws, seed });

  const net = (d: { pnl: number }[]) => +d.reduce((s, x) => s + x.pnl, 0).toFixed(2);
  console.log("TEAM3_BOOT " + JSON.stringify({ universe: universe(b), a: idA, b: idB, netA: net(dailyA), netB: net(dailyB), ...boot }));
}

main().then(() => process.exit(0)).catch((err) => {
  logger.error("runtime/team3Bootstrap: fatal error", { err: String(err) });
  process.exit(1);
});
