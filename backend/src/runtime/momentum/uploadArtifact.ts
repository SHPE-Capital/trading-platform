/**
 * runtime/momentum/uploadArtifact.ts
 *
 * Uploads a research artifact (weekly config or results summary) to the momentum
 * dashboard API with the backend-only ingest token. Validates locally first so a bad
 * file never reaches the server. Never prints the token.
 *
 * Usage:
 *   MOMENTUM_INGEST_TOKEN=... npm run momentum:upload -- --kind weekly-config --file weekly.json [--url http://localhost:8080]
 * Exit code: 0 uploaded, 1 invalid file or upload failure, 2 bad arguments.
 */

import "dotenv/config";
import { readFile } from "node:fs/promises";
import { validateResultsSummary, validateWeeklyConfig } from "../../app/controllers/momentumValidation";

export type ArtifactKind = "weekly-config" | "results-summary";

const ENDPOINTS: Record<ArtifactKind, string> = {
  "weekly-config": "/api/momentum/artifacts/weekly-config",
  "results-summary": "/api/momentum/results/summary",
};

export interface UploadResult {
  ok: boolean;
  status?: number;
  message: string;
}

export async function uploadArtifact(opts: {
  kind: ArtifactKind;
  json: string;
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<UploadResult> {
  if (!opts.token) return { ok: false, message: "MOMENTUM_INGEST_TOKEN is not set" };
  let body: unknown;
  try {
    body = JSON.parse(opts.json);
  } catch {
    return { ok: false, message: "File is not valid JSON" };
  }
  const errors = opts.kind === "weekly-config" ? validateWeeklyConfig(body) : validateResultsSummary(body);
  if (errors.length > 0) {
    return { ok: false, message: `Invalid ${opts.kind}: ${errors.slice(0, 20).join("; ")}` };
  }
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const res = await doFetch(opts.baseUrl.replace(/\/+$/, "") + ENDPOINTS[opts.kind], {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
    const text = await res.text();
    if (res.status === 201) return { ok: true, status: 201, message: `Uploaded: ${text}` };
    if (res.status === 409) return { ok: false, status: 409, message: `Already uploaded (conflict): ${text}` };
    return { ok: false, status: res.status, message: `Upload rejected (${res.status}): ${text}` };
  } catch (err) {
    return { ok: false, message: `Upload failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

export async function main(argv: string[]): Promise<number> {
  const kind = arg(argv, "--kind") as ArtifactKind | undefined;
  const file = arg(argv, "--file");
  if (!kind || !(kind in ENDPOINTS) || !file) {
    console.error("Usage: --kind weekly-config|results-summary --file <path> [--url <base>]");
    return 2;
  }
  const baseUrl = arg(argv, "--url") ?? `http://localhost:${process.env.PORT || 8080}`;
  let json: string;
  try {
    json = await readFile(file, "utf8");
  } catch (err) {
    console.error(`Cannot read ${file}: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const result = await uploadArtifact({ kind, json, baseUrl, token: process.env.MOMENTUM_INGEST_TOKEN ?? "" });
  (result.ok ? console.log : console.error)(result.message);
  return result.ok ? 0 : 1;
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
