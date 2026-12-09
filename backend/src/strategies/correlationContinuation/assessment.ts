import { createHash } from "node:crypto";
import type { AnalysisSnapshot, Candidate } from "./analysis";

export interface Assessment {
  regime: "bullish" | "bearish" | "ranging" | "uncertain";
  bias: "long" | "short" | "neutral";
  confidence: number;
  instrumentsAgree: boolean;
  movement: "retracement" | "reversal" | "uncertain";
  spyConfirmed: boolean;
  approved: boolean;
  explanation: string;
}

const properties = {
  regime: { enum: ["bullish", "bearish", "ranging", "uncertain"] },
  bias: { enum: ["long", "short", "neutral"] },
  confidence: { type: "number", minimum: 0, maximum: 100 },
  instrumentsAgree: { type: "boolean" },
  movement: { enum: ["retracement", "reversal", "uncertain"] },
  spyConfirmed: { type: "boolean" },
  approved: { type: "boolean" },
  explanation: { type: "string", minLength: 1, maxLength: 1000 },
};
const schema = { type: "object", properties, required: Object.keys(properties), additionalProperties: false };

export function isAssessment(value: unknown): value is Assessment {
  if (value === null || typeof value !== "object") return false;
  const result = value as Record<string, unknown>;
  return Object.keys(result).length === schema.required.length &&
    properties.regime.enum.includes(String(result.regime)) &&
    properties.bias.enum.includes(String(result.bias)) &&
    properties.movement.enum.includes(String(result.movement)) &&
    typeof result.confidence === "number" && Number.isFinite(result.confidence) &&
    result.confidence >= 0 && result.confidence <= 100 &&
    typeof result.instrumentsAgree === "boolean" && typeof result.spyConfirmed === "boolean" &&
    typeof result.approved === "boolean" && typeof result.explanation === "string" &&
    result.explanation.trim().length > 0 && result.explanation.length <= 1000;
}

export interface AssessmentRecord {
  ts: number;
  model: string;
  value: Assessment;
}

export interface AssessmentRequest {
  candidate: Candidate;
  market: AnalysisSnapshot;
}

/** Prompt-only rounding: 4 decimals for prices and indicators; epoch timestamps stay exact. */
export function compactNumbers(_key: string, value: unknown): unknown {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e11
    ? Math.round(value * 1e4) / 1e4 : value;
}

export function assessmentKey(request: AssessmentRequest): string {
  return createHash("sha256").update(JSON.stringify(request)).digest("hex");
}

export async function assessWithOllama(
  request: AssessmentRequest,
  model: string,
  timeoutMs: number,
): Promise<AssessmentRecord> {
  const response = await fetch("http://127.0.0.1:11434/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      format: schema,
      // A full snapshot is ~4.3k tokens raw; past the context Ollama silently drops
      // the front of the prompt (the instructions), so size the context explicitly.
      options: { temperature: 0, seed: 42, num_ctx: 8192 },
      messages: [
        { role: "system", content: [
          "You filter trend-continuation trades on QQQ confirmed by SPY. Assess the supplied point-in-time setup using only the structured observations.",
          "candidate.direction is the proposed QQQ trade. Both instruments retraced to the frozen 00:00-10:00 ET range boundary (low for long, high for short) and SPY's completed 1,000-trade candles have since turned back in the trade direction (market.setup.confirmation).",
          "Short-term momentum against the prevailing trend is expected during a retracement and is not by itself a reversal. Judge whether the broader trend (EMA 20 vs 50, EMA 50 slope, ADX, MACD, VWAP, structure) is intact on both, whether QQQ and SPY agree and stay correlated, and whether QQQ shows strong opposing momentum or a genuine breakdown.",
          "regime describes the broader trend. Approve only setups you rate at least moderately strong. Confidence (0-100) is an assessment, not a probability. Return the requested JSON.",
        ].join(" ") },
        { role: "user", content: JSON.stringify(request, compactNumbers) },
      ],
    }),
  });
  if (!response.ok) throw new Error(`Ollama HTTP ${response.status}`);
  const body = await response.json() as { message?: { content?: string }; done?: boolean; model?: string };
  const value: unknown = JSON.parse(body.message?.content ?? "null");
  if (!body.done || !isAssessment(value)) throw new Error("Invalid Ollama assessment");
  return { ts: request.candidate.ts, model: body.model ?? model, value };
}
