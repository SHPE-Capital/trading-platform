import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { env } from "../config/env";
import { assessWithOllama, type AssessmentRecord } from "../strategies/correlationContinuation/assessment";
import { fixtureCalendar, fixtureDates, syntheticTape } from "../strategies/correlationContinuation/fixture";
import { continuationConfig, type ContinuationConfig } from "../strategies/correlationContinuation/parameters";
import { runContinuation, type SessionCalendar, type TapeRecord } from "../strategies/correlationContinuation/session";
import { dataRoot, easternMidnight, hasDay, historicalTape, quoteStats, type MarketDay, type Pair } from "./correlationContinuationData";

/**
 * Scheduled releases inside the cached history (ET), confirmed against
 * bls.gov/schedule/2026 and federalreserve.gov/monetarypolicy/fomccalendars.htm.
 */
const ECONOMIC_EVENTS: Record<string, string[]> = {
  "2026-06-05": ["08:30"], "2026-06-10": ["08:30"], "2026-06-17": ["14:00"],
  "2026-07-02": ["08:30"], "2026-07-14": ["08:30"], "2026-07-29": ["14:00"],
  "2026-08-07": ["08:30"], "2026-08-12": ["08:30"],
  "2026-09-04": ["08:30"], "2026-09-11": ["08:30"], "2026-09-16": ["14:00"],
  "2026-10-02": ["08:30"], "2026-10-14": ["08:30"], "2026-10-28": ["14:00"],
  "2026-11-06": ["08:30"], "2026-11-10": ["08:30"],
};
/**
 * Dates ECONOMIC_EVENTS is known to be complete for. A session outside it is
 * marked newsComplete: false, which (with newsFilter on, the default) blocks
 * every entry that day as news_calendar_missing. Extend both from the official
 * BLS and Fed calendars; never guess dates.
 */
const EVENTS_COVER = { start: "2026-05-25", end: "2026-11-30" };

/** Names the sessions the economic calendar does not cover, or null when all are covered. */
function calendarGapWarning(dates: string[]): string | null {
  const uncovered = dates.filter((date) => date < EVENTS_COVER.start || date > EVENTS_COVER.end);
  if (!uncovered.length) return null;
  return `Economic calendar covers ${EVENTS_COVER.start}..${EVENTS_COVER.end} only; ${uncovered.length} session(s) ` +
    `outside it (${uncovered[0]}..${uncovered.at(-1)}) are marked newsComplete=false, so with newsFilter on every entry ` +
    `those days is blocked as news_calendar_missing. Add the real BLS/FOMC dates to ECONOMIC_EVENTS and extend EVENTS_COVER.`;
}

function eventTimes(date: string): number[] {
  return (ECONOMIC_EVENTS[date] ?? []).map((hm) => {
    const [hour, minute] = hm.split(":").map(Number);
    return easternMidnight(date) + (hour * 60 + minute) * 60_000;
  });
}

interface Input {
  source: { kind: "historical" | "synthetic"; description: string; start: string; end: string; limitations?: string[] };
  sharesPerQuoteSize: number;
  calendar: SessionCalendar[];
  runs: { name: string; config: Partial<ContinuationConfig>; pair?: Pair; tapeStartMinute?: number }[];
}

/** Liquid, highly correlated pairs: trade the less liquid fund, confirm with the more liquid one. */
const PAIRS: Pair[] = [
  { trade: "QQQ", confirm: "SPY" },
  { trade: "XLK", confirm: "QQQ" },
  { trade: "SOXX", confirm: "SMH" },
  { trade: "IWM", confirm: "SPY" },
];
/**
 * The brief's suggested fixes: a 09:30-10:00 opening-range box, regime and broad
 * trend on 1-minute bars (1,000-trade candles stay for confirmation and ATR),
 * 15-minute touch and confirmation windows, and the strategy's $60k position cap
 * (parameters default) so the $25 risk budget is actually used.
 */
const improvedAnalysis = {
  rangeStartMinute: 570, overnightMinTrades: 200, trendBarMs: 60_000,
  touchWindowMs: 15 * 60_000, confirmationWindowMs: 15 * 60_000,
};
function pairRuns(pair: Pair): Input["runs"] {
  const label = `${pair.trade}/${pair.confirm}`;
  const analysis = { ...improvedAnalysis, pair };
  const run = (name: string, config: Partial<ContinuationConfig>) => ({ name: `${label} · ${name}`, config, pair, tapeStartMinute: 570 });
  return [
    run("improved", { aiEnabled: false, analysis }),
    run("no confirmation instrument", { aiEnabled: false, analysis: { ...analysis, spyConfirmationEnabled: false, correlationEnabled: false } }),
    run("correlation filter off", { aiEnabled: false, analysis: { ...analysis, correlationEnabled: false } }),
    run("search all day", { aiEnabled: false, firstWindowEndMinute: 899, analysis }),
  ];
}

const rules = { aiEnabled: false };
const relaxed = {
  firstWindowEndMinute: 899,
  analysis: { touchWindowMs: 15 * 60_000, confirmationWindowMs: 15 * 60_000, touchAtr: 0.25, penetrationAtr: 1.0, sustainedBreakoutMs: 3 * 60_000 },
} satisfies Partial<ContinuationConfig>;
const experiments: Input["runs"] = [
  { name: "Ollama required", config: {} },
  { name: "Technical rules + correlation", config: rules },
  { name: "Correlation disabled", config: { ...rules, analysis: { correlationEnabled: false } } },
  { name: "QQQ-only confirmation", config: { ...rules, analysis: { correlationEnabled: false, spyConfirmationEnabled: false } } },
  { name: "Three confirmation votes", config: { ...rules, analysis: { confirmationThreshold: 3 } } },
  { name: "Five confirmation votes", config: { ...rules, analysis: { confirmationThreshold: 5 } } },
  { name: "Weighted confirmation and regime", config: {
    ...rules, analysis: {
      confirmationWeights: { directionalClose: 1, consecutiveCloses: 0, breakSwing: 1, histogram: 2, distance: 1, emaSlope: 0 },
      regimeWeights: { emaOrder: 3, emaSlope: 2, adx: 2, macd: 1, structure: 1, vwap: 1 },
    },
  } },
  { name: "Rolling recalibration", config: { ...rules, analysis: { recalibration: "rolling" } } },
  { name: "Since-previous-close recalibration", config: { ...rules, analysis: { recalibration: "since_previous_trade" } } },
  { name: "News filter disabled", config: { ...rules, analysis: { correlationEnabled: false }, newsFilter: false } },
  { name: "Strict regime (no retracement hold)", config: { ...rules, analysis: { retracementHold: false } } },
  { name: "Wider touch tolerance (0.5 ATR)", config: { ...rules, analysis: { touchAtr: 0.5, penetrationAtr: 0.75 } } },
  // Exploratory, not the specification: the spec's 5-minute windows and 0.1 ATR
  // tolerance on 1,000-trade candles rarely pair touches, so these relax timing
  // and tolerance only, to see whether the SPY-confirmation mechanism (and the
  // Ollama filter) trades at all. Identical except for the factor compared.
  { name: "Exploratory relaxed: SPY confirmation", config: { ...rules, ...relaxed } },
  { name: "Exploratory relaxed: QQQ-only", config: { ...rules, ...relaxed, analysis: { ...relaxed.analysis, spyConfirmationEnabled: false, correlationEnabled: false } } },
  { name: "Exploratory relaxed: SPY + Ollama", config: { ...relaxed } },
];

async function* readTape(file: string): AsyncGenerator<TapeRecord> {
  const input = file === "-" ? process.stdin : createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const line of lines) {
    lineNumber++;
    if (!line.trim()) continue;
    const record = JSON.parse(line) as TapeRecord | null;
    if (!record || !["trade", "quote", "status", "clock", "shutdown"].includes(record.kind) ||
        !Number.isSafeInteger(record.ts) ||
        ((record.kind === "trade" || record.kind === "quote") && (!record.data || typeof record.data.symbol !== "string")) ||
        (record.kind === "status" && (typeof record.halted !== "boolean" || typeof record.shortable !== "boolean" ||
          typeof record.shortRestricted !== "boolean" || !Number.isFinite(record.buyingPower)))) {
      throw new Error(`Invalid tick input on line ${lineNumber}`);
    }
    yield record;
  }
}

function validate(input: Input): void {
  if (!input.source || !["historical", "synthetic"].includes(input.source.kind) ||
      !input.source.description || !input.source.start || !input.source.end || !input.runs?.length ||
      !input.calendar?.length || duplicate(input.calendar.map((day) => day.date)) ||
      duplicate(input.runs.map((run) => run.name))) throw new Error("Invalid report source, run list or calendar");
  for (const day of input.calendar) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day.date) || !Number.isSafeInteger(day.closeMinute) ||
        day.closeMinute <= 570 || day.closeMinute > 960 || typeof day.newsComplete !== "boolean" ||
        !Array.isArray(day.news) || day.news.some((ts) => !Number.isSafeInteger(ts))) throw new Error(`Invalid calendar for ${day.date}`);
  }
}

function duplicate(values: string[]): boolean {
  return new Set(values).size !== values.length;
}

async function main() {
  const [mode, output, inputFile, tapeFile, aiMode] = process.argv.slice(2);
  if (!output || !["fixture", "audit-cache", "historical", "paper", "alpaca", "pairs"].includes(mode ?? "")) {
    throw new Error("Usage: correlationContinuation <fixture|audit-cache|historical|paper|alpaca|pairs> <report.json> [input.json ticks.jsonl|- [ollama|assessments.json]]\n" +
      "       correlationContinuation alpaca <report.json> <start> <end> [ollama|assessments.json|none] [runName,...]   (QQQ/SPY, original spec)\n" +
      "       correlationContinuation pairs <report.json> <start> <end> [ollama|assessments.json|none] [TRADE/CONFIRM,...]   (improved rules)");
  }
  let input: Input;
  let records: (run: Input["runs"][number]) => Iterable<TapeRecord> | AsyncIterable<TapeRecord> = syntheticTape;
  let demand: { active: boolean } | undefined;
  if (mode === "alpaca" || mode === "pairs") {
    const [start, end, , filter] = [inputFile, tapeFile, aiMode, process.argv[7]];
    if (!start || !end) throw new Error(`${mode} mode needs <start> <end> dates`);
    const calendar = (JSON.parse(await readFile(path.join(dataRoot(), "calendar.json"), "utf8")) as MarketDay[])
      .filter((day) => day.date >= start && day.date <= end);
    const pairs = mode === "alpaca" ? [PAIRS[0]] : filter
      ? filter.split(",").map((text) => { const [trade, confirm] = text.toUpperCase().split("/"); return { trade, confirm }; })
      : PAIRS;
    const runs = mode === "alpaca"
      ? experiments.filter((run) => !filter || filter.split(",").includes(run.name)).map((run) => ({ ...run, pair: PAIRS[0], tapeStartMinute: 0 }))
      : pairs.flatMap(pairRuns);
    const covered = (run: Input["runs"][number], date: string) => hasDay(run.pair!, date, run.tapeStartMinute!);
    const days = calendar.filter((day) => runs.some((run) => covered(run, day.date)));
    if (!days.length) throw new Error("No cached trade tapes in range; run correlationContinuationData pull first");
    const missing = pairs.flatMap((pair) => calendar
      .filter((day) => !hasDay(pair, day.date, mode === "alpaca" ? 0 : 570)).map((day) => `${pair.trade}/${pair.confirm} ${day.date}`));
    const symbols = [...new Set(pairs.flatMap((pair) => [pair.trade, pair.confirm]))].join(", ");
    const calendarGap = calendarGapWarning(days.map((day) => day.date));
    if (calendarGap) console.warn(`WARNING: ${calendarGap}`);
    input = {
      source: {
        kind: "historical",
        description: mode === "alpaca"
          ? `Alpaca historical ticks for QQQ and SPY: BOATS overnight trades 00:00-04:00 ET, SIP trades 04:00-15:00 ET, SIP quotes on demand (${days.length} sessions)`
          : `Alpaca historical SIP trades 09:30-15:00 ET and SIP quotes on demand for ${symbols}; pairs ${pairs.map((pair) => `${pair.trade}/${pair.confirm}`).join(", ")} (${days.length} sessions)`,
        start: days[0].date, end: days.at(-1)!.date,
        limitations: [
          "Quotes are fetched in one-minute SIP chunks only while a setup touch is live, an order is pending or a position is open, thinned to the last quote per 100 ms. Sizes are treated as round lots (100 shares).",
          "Historical halt and short-sale-restriction status is unavailable; the traded fund is treated as shortable and unhalted. Missing prints still trip the stale-data gate.",
          "Fills are simulated as IOC market orders at the observed bid/ask plus 0.5 bp slippage and $0.005/share commission; no queue position or market impact.",
          "Economic calendar: BLS CPI and Employment Situation (08:30 ET) and FOMC statements (14:00 ET) confirmed on bls.gov and federalreserve.gov.",
          ...(calendarGap ? [calendarGap] : []),
          ...(missing.length ? [`Sessions without a cached tape (pull failed or pending): ${missing.join(", ")}.`] : []),
        ],
      },
      sharesPerQuoteSize: 100,
      calendar: days.map((day) => ({
        date: day.date, closeMinute: day.closeMinute,
        newsComplete: day.date >= EVENTS_COVER.start && day.date <= EVENTS_COVER.end, news: eventTimes(day.date),
      })),
      runs,
    };
    records = (run) => {
      demand = { active: false };
      return historicalTape(days.filter((day) => covered(run, day.date)), demand, 100_000, run.pair!, run.tapeStartMinute!);
    };
  } else if (mode === "fixture") {
    input = {
      source: { kind: "synthetic", description: "Four directed QA tapes with true 1,000-print candles", start: fixtureDates[0], end: fixtureDates.at(-1)!,
        limitations: ["Designed price paths exercise strategy behavior. Results cannot estimate historical performance or an investment edge."] },
      sharesPerQuoteSize: 1, calendar: fixtureCalendar, runs: experiments,
    };
  } else if (mode === "audit-cache") {
    const coverage = ["QQQ", "SPY"].flatMap((symbol) => ["trades", "quotes"].map((kind) => ({
      kind, symbol, cached: existsSync(path.join(env.marketDataDir, "sip", kind, symbol)),
    })));
    const start = "2026-10-12";
    const end = "2026-10-16";
    if (coverage.every((entry) => entry.cached)) {
      throw new Error("Tick cache directories exist. Supply verified full-session coverage via the historical tape interface.");
    }
    input = {
      source: { kind: "historical", description: "Local historical tick-cache availability audit", start, end,
        limitations: [
          ...coverage.filter((entry) => !entry.cached).map((entry) => `No cached SIP ${entry.kind} directory for ${entry.symbol}.`),
          "The strategy requires verified midnight coverage plus synchronized QQQ/SPY trades and quotes. Minute bars were excluded.",
          "No historical performance or AI comparison was measured.",
        ] },
      sharesPerQuoteSize: 100,
      calendar: ["12", "13", "14", "15", "16"].map((d) => ({ date: `2026-10-${d}`, closeMinute: 960, newsComplete: false, news: [] })),
      runs: experiments.slice(0, 3),
    };
    records = () => [];
  } else {
    if (!inputFile || !tapeFile) throw new Error("This mode needs a source manifest and normalized tick tape");
    input = JSON.parse(await readFile(inputFile, "utf8")) as Input;
    if (mode === "historical" && input.source.kind !== "historical") throw new Error("Use fixture mode for synthetic input");
    if (mode === "paper" && (input.runs.length !== 1 || tapeFile !== "-")) throw new Error("Paper mode accepts one configuration and streaming stdin");
    records = () => readTape(tapeFile);
  }
  validate(input);
  const priorAssessments = aiMode && aiMode !== "ollama" && aiMode !== "none"
    ? new Map<string, AssessmentRecord>(Object.entries(JSON.parse(await readFile(aiMode, "utf8"))))
    : new Map<string, AssessmentRecord>();
  const report = { schemaVersion: 1 as const, source: input.source, runs: [] as Omit<Awaited<ReturnType<typeof runContinuation>>, "assessments">[] };
  const outputAssessments = new Map(priorAssessments);
  await mkdir(path.dirname(path.resolve(output)), { recursive: true });
  for (const experiment of input.runs) {
    const config = continuationConfig(experiment.config);
    const tape = records(experiment);
    const { assessments, ...run } = await runContinuation(experiment.name, tape, config, {
      quoteDemand: demand,
      calendar: input.calendar,
      sharesPerQuoteSize: input.sharesPerQuoteSize,
      mode: mode === "paper" ? "paper" : "backtest",
      assessments: priorAssessments,
      assess: aiMode === "ollama" ? (request) => assessWithOllama(request, config.aiModel, config.aiTimeoutMs) : undefined,
      onUpdate: mode === "paper" ? (snapshot) => console.log(JSON.stringify(snapshot)) : undefined,
    });
    for (const [key, record] of assessments) outputAssessments.set(key, record);
    report.runs.push(run);
    console.log(JSON.stringify({ run: run.name, ...run.metrics, gates: run.diagnostics.gates, quotes: quoteStats() }));
    await writeFile(output + ".partial.json", JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  await mkdir(path.dirname(path.resolve(output)), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n", "utf8");
  if (outputAssessments.size) {
    await writeFile(`${output}.assessments.json`, JSON.stringify(Object.fromEntries(outputAssessments), null, 2) + "\n", "utf8");
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
