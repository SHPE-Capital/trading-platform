/**
 * The harness now drives CorrelationContinuationStrategy through the platform
 * orchestrator. Its results must match what the pre-refactor harness produced
 * on the same tapes (fixtures/correlationContinuationGolden.json).
 */
import { readFileSync } from "node:fs";
import { goldenFile, parityRuns, runParity } from "./correlationContinuationParityRuns";

const golden = JSON.parse(readFileSync(goldenFile, "utf8")) as Array<{ name: string }>;

describe("correlation continuation: strategy-driven harness matches the pre-refactor harness", () => {
  it("covers every pinned run", () => {
    expect(golden.map((run) => run.name)).toEqual(parityRuns.map((run) => run.name));
  });

  it.each(parityRuns.map((run, index) => [run.name, index] as const))("%s", async (_name, index) => {
    const actual = await runParity(parityRuns[index]);
    expect(actual).toEqual(golden[index]);
  }, 60_000);
});
