jest.mock("../../adapters/supabase/client", () => ({ getSupabaseClient: jest.fn() }));

import { insertSkippingDuplicates } from "../../adapters/supabase/momentumAuditRepository";

const dup = { code: "23505", message: "duplicate key value violates unique constraint" };

describe("insertSkippingDuplicates (momentum_audit_bars first-seen rows)", () => {
  it("writes a clean batch in one insert", async () => {
    const insert = jest.fn(async () => ({ error: null }));
    expect(await insertSkippingDuplicates("t", [1, 2, 3], insert)).toBe(3);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("retries row by row after a duplicate and skips only the repeats (restart mid-session)", async () => {
    const seen = new Set([2]);
    const insert = jest.fn(async (rows: unknown[]) => {
      if (rows.length > 1) return { error: dup };
      return { error: seen.has(rows[0] as number) ? dup : null };
    });
    expect(await insertSkippingDuplicates("t", [1, 2, 3], insert)).toBe(2);
    expect(insert).toHaveBeenCalledTimes(4);
  });

  it("throws on any other failure so the recorder retries later", async () => {
    await expect(insertSkippingDuplicates("t", [1], async () => ({ error: { code: "08006", message: "connection lost" } })))
      .rejects.toThrow(/connection lost/);
  });
});
