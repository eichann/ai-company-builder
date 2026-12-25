/**
 * A plugin screen's bridge (plan 4b B6, `.claude/rules/plugin-frame.md`). Part of
 * the one schema run by db/index.ts initDatabase (after every table exists).
 */
import type Database from 'better-sqlite3'

/**
 * record_ledger.via — the plugin screen a change came through (JSON `{ plugin,
 * version }`, shared/core/record-ledger.ts LedgerVia). Nullable and additive: an
 * older build keeps inserting without it.
 */
export function migrateRecordLedgerVia(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(record_ledger)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('via')) conn.exec('ALTER TABLE record_ledger ADD COLUMN via TEXT')
}

/** `compute_confirmations.fields` (12/25): added to a table made before it; its rows stay without. */
export function migrateComputeConfirmationFields(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(compute_confirmations)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('fields')) conn.exec('ALTER TABLE compute_confirmations ADD COLUMN fields TEXT')
}

/**
 * A 業務の関数's confirmed answer (ports/compute.ts `ComputeConfirmation`): the answer the screen showed and the
 * server computed again, kept with what it was confirmed for — the record an action changed or a create made, or
 * the approval request — written in that write's own transaction (ports/transactions.ts `HeldInWrite`), never apart
 * from it. Separate from fixed_payloads (an approved content unchanged since approval is another promise). Append-only (nothing updates or deletes a row but the company's removal). The answer is data
 * like the record's own and is never logged.
 */
export const computeConfirmationSchema = `
    CREATE TABLE IF NOT EXISTS compute_confirmations (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      plugin_id TEXT NOT NULL,
      plugin_version TEXT NOT NULL,
      name TEXT NOT NULL,
      -- The values it was computed on, as canonical JSON.
      input TEXT NOT NULL,
      -- The answer as canonical JSON (at most 64 KB: shared/core/plugin-compute-declaration.ts COMPUTE_LIMITS).
      answer TEXT NOT NULL,
      user_id TEXT NOT NULL,
      op TEXT NOT NULL CHECK (op IN ('act', 'create', 'approval')),
      -- The record changed or made, or the approval request.
      target TEXT NOT NULL,
      -- The record's version the write made (NULL: an approval request).
      target_version INTEGER,
      created_at TEXT NOT NULL,
      -- Which of the answer's values the server put into which fields, as canonical JSON (NULL: a person's screen).
      fields TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_compute_confirmations_target ON compute_confirmations(company_id, target);
`
