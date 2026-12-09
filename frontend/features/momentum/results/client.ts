/**
 * Data-fetch seam for the results view: the uploaded E2 summary from
 * GET /api/momentum/results/summary, or the mock for tests and UI work
 * without a backend (NEXT_PUBLIC_MOMENTUM_MOCK=true).
 */
import { config } from "../../../config";
import { apiGet } from "../../../services/api";
import { buildMockSummary } from "./mockData";
import type { MomentumResultsClient, MomentumResultsSummary } from "./types";

export const mockResultsClient: MomentumResultsClient = {
  async getSummary() {
    return buildMockSummary();
  },
};

/** Reads the summary through the authenticated API client. A 404 means none was uploaded yet. */
export function createHttpResultsClient(path = "/momentum/results/summary"): MomentumResultsClient {
  return {
    async getSummary(): Promise<MomentumResultsSummary> {
      return apiGet<MomentumResultsSummary>(path);
    },
  };
}

export const defaultResultsClient: MomentumResultsClient = config.momentumMock ? mockResultsClient : createHttpResultsClient();
