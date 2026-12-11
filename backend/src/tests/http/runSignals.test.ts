/**
 * tests/http/runSignals.test.ts
 *
 * GET /api/runs/:runId/signals with an id that names no run. signals.run_id is
 * a uuid column, so Postgres rejects a malformed id with 22P02 — the handler
 * must answer that as a missing run (404, like /fills), not a server error.
 */

jest.mock("../../adapters/supabase/client");
jest.mock("../../adapters/supabase/reviewRepositories");
jest.mock("../../adapters/supabase/repositories");

import request from "supertest";
import { createApp } from "../../app/index";
import { clearVerifiedCallers } from "../../app/middleware/requireAuth";
import { getSupabaseClient } from "../../adapters/supabase/client";
import * as review from "../../adapters/supabase/reviewRepositories";
import * as repos from "../../adapters/supabase/repositories";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KNOWN_RUN = "11111111-1111-1111-1111-111111111111";

const mockGetUser = jest.fn();
/** A signals query that behaves like PostgREST against a uuid run_id column. */
function signalsQuery() {
  let runId = "";
  const q = {
    select: () => q,
    eq: (_col: string, v: string) => { runId = v; return q; },
    order: () => q,
    limit: async () => UUID_RE.test(runId)
      ? { data: runId === KNOWN_RUN ? [{ id: "s1", ts: "2026-12-01T15:00:00Z", symbol: "SPY", direction: "long", outcome: "filled", outcome_reason: null }] : [], error: null }
      : { data: null, error: { code: "22P02", message: `invalid input syntax for type uuid: "${runId}"` } },
  };
  return q;
}
(getSupabaseClient as jest.Mock).mockReturnValue({ auth: { getUser: mockGetUser }, from: () => signalsQuery() });

const app = createApp();

beforeEach(() => {
  clearVerifiedCallers();
  mockGetUser.mockResolvedValue({ data: { user: { id: "m1" } }, error: null });
  (review.getAppUserById as jest.Mock).mockResolvedValue({
    id: "m1", email: "m@shpe.test", displayName: "M", role: "member", membershipStatus: "active",
  });
  // The read repository logs a database error and returns null.
  (repos.getStrategyRunById as jest.Mock).mockImplementation(async (id: string) =>
    id === KNOWN_RUN ? { id, executionMode: "paper" } : null);
});

const get = (runId: string) => request(app).get(`/api/runs/${runId}/signals`).set("Authorization", "Bearer t");

test.each(["not-a-uuid", "123", "00000000-0000-0000-0000-000000000000"])(
  "an id that names no run (%s) is a 404, not a 500", async (runId) => {
    const res = await get(runId);
    expect(res.status).toBe(404);
  });

test("a real run still returns its signals", async () => {
  const res = await get(KNOWN_RUN);
  expect(res.status).toBe(200);
  expect(res.body).toEqual([{ id: "s1", ts: Date.parse("2026-12-01T15:00:00Z"), symbol: "SPY", direction: "long", outcome: "filled", reason: null }]);
});
