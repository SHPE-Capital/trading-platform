/**
 * adapters/supabase/momentumAuditRepository.ts
 *
 * Writes the momentum audit trail (tables from migration 0020) for
 * core/live/momentumAuditRecorder.ts. The tables are append-only.
 *
 * momentum_audit_bars keeps one first-seen row per run, symbol, timeframe and
 * bar (a unique expression index). A runner restarted mid-session sees some of
 * the same bars again; the batch insert then fails on the duplicate, and the
 * rows are retried one by one so the new ones land and the repeats are skipped
 * (the first sighting stands). PostgREST cannot target an expression index with
 * on_conflict, hence the fallback instead of an upsert.
 */

import { getSupabaseClient } from "./client";
import type { AuditBarRow, AuditEventRow, BarCorrectionRow } from "../../core/live/momentumAuditRecorder";

const UNIQUE_VIOLATION = "23505";

interface InsertError { code?: string; message: string }
type Insert = (rows: unknown[]) => PromiseLike<{ error: InsertError | null }>;

const insertInto = (table: string): Insert => (rows) => getSupabaseClient().from(table).insert(rows);

/** Inserts rows; on a duplicate-key failure retries each row and skips the duplicates. */
export async function insertSkippingDuplicates(table: string, rows: unknown[], insert: Insert = insertInto(table)): Promise<number> {
  if (rows.length === 0) return 0;
  const { error } = await insert(rows);
  if (!error) return rows.length;
  if (error.code !== UNIQUE_VIOLATION) throw new Error(`${table} insert failed: ${error.message}`);
  let written = 0;
  for (const row of rows) {
    const one = await insert([row]);
    if (!one.error) written += 1;
    else if (one.error.code !== UNIQUE_VIOLATION) throw new Error(`${table} insert failed: ${one.error.message}`);
  }
  return written;
}

export async function insertMomentumAuditBars(rows: AuditBarRow[]): Promise<void> {
  await insertSkippingDuplicates("momentum_audit_bars", rows);
}

export async function insertMomentumAuditEvents(rows: AuditEventRow[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await getSupabaseClient().from("momentum_audit_events").insert(rows);
  if (error) throw new Error(`momentum_audit_events insert failed: ${error.message}`);
}

export async function insertMomentumBarCorrections(rows: BarCorrectionRow[]): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await getSupabaseClient().from("momentum_bar_corrections").insert(rows);
  if (error) throw new Error(`momentum_bar_corrections insert failed: ${error.message}`);
}
