/**
 * Execution runs of 「AI の番」 (stage 2 S10b, records.md "Execution runs").
 * Part of the one schema run by db/index.ts initDatabase (tables before every migration).
 */
import type Database from 'better-sqlite3'
import { aiRunShapeSql } from '../../../shared/core/ai-run-machine'

export const aiRunSchema = `
    -- One run per AI step of a record (shared/core/ai-runs.ts). Behind the company
    -- handle (ports/ai-runs.ts). user_id: the member under whose authority the AI
    -- runs; device_id: the app instance holding the claim (until claim_expires_at);
    -- generation: raised by every claim — a write of an older generation is refused.
    -- failure_code is a short code, never free text.
    CREATE TABLE IF NOT EXISTS ai_runs (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      step TEXT NOT NULL,
      user_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running', 'open', 'retry_later', 'waiting_setup', 'waiting_person', 'waiting_reconcile', 'done')),
      generation INTEGER NOT NULL,
      device_id TEXT,
      conversation_id TEXT,
      claim_expires_at TEXT,
      failure_class TEXT,
      failure_code TEXT,
      retry_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      plugin_version TEXT,
      steps_version TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      closed_at TEXT,
      PRIMARY KEY (company_id, id)
    );
    -- A run's state and the columns that go with it agree (AI_RUN_SHAPES, shared/core/ai-run-machine.ts — the one
    -- table the TS type and the reader are made from too): done is the only closed state, only a running run has a
    -- holder's lease, a waiting run keeps the failure that sent it there. A new shape is a new trigger name (_v2).
    CREATE TRIGGER IF NOT EXISTS ai_runs_shape_v1_insert BEFORE INSERT ON ai_runs
      WHEN NOT (${aiRunShapeSql('NEW')}) BEGIN SELECT RAISE(ABORT, 'ai_runs: the state and its columns disagree'); END;
    CREATE TRIGGER IF NOT EXISTS ai_runs_shape_v1_update BEFORE UPDATE ON ai_runs
      WHEN NOT (${aiRunShapeSql('NEW')}) BEGIN SELECT RAISE(ABORT, 'ai_runs: the state and its columns disagree'); END;
    -- At most one open run per record and step: two app instances cannot both start one.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_runs_open ON ai_runs(company_id, record_id, step) WHERE closed_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_ai_runs_user ON ai_runs(company_id, user_id, closed_at);

    -- The outside operations of a run, by the caller's idempotency key (unique per run):
    -- in_progress (sent, no answer yet), done (ref = what it made), unknown (the effect may
    -- or may not have happened: a person reconciles), not_done (a person said it did not
    -- happen: the key may run again). fingerprint = sha256 of the request, so a key is never
    -- reused for another request. No request or answer body is kept.
    CREATE TABLE IF NOT EXISTS ai_run_operations (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      key TEXT NOT NULL,
      fingerprint TEXT NOT NULL,
      kind TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('in_progress', 'done', 'unknown', 'not_done')),
      generation INTEGER NOT NULL,
      ref_kind TEXT,
      ref_id TEXT,
      status INTEGER,
      reconciled_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, key),
      FOREIGN KEY (company_id, run_id) REFERENCES ai_runs(company_id, id) ON DELETE CASCADE
    );
`

/**
 * Additive columns for runs (nullable: an older build keeps inserting without them):
 * record_ai_tokens.run_id / run_generation — a token bound to a run is refused once the
 * run was claimed again; record_ledger.run_id and plugin_operations.run_id — a change made
 * in a run (records.md "Who caused a change"). Runs after migratePluginTables (it may
 * rebuild plugin_operations).
 */
export function migrateAiRunColumns(conn: Database.Database): void {
  const cols = (table: string) => new Set((conn.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(c => c.name))
  const tokens = cols('record_ai_tokens')
  if (!tokens.has('run_id')) conn.exec('ALTER TABLE record_ai_tokens ADD COLUMN run_id TEXT')
  if (!tokens.has('run_generation')) conn.exec('ALTER TABLE record_ai_tokens ADD COLUMN run_generation INTEGER')
  if (!cols('record_ledger').has('run_id')) conn.exec('ALTER TABLE record_ledger ADD COLUMN run_id TEXT')
  conn.exec('CREATE INDEX IF NOT EXISTS idx_record_ledger_run ON record_ledger(company_id, run_id) WHERE run_id IS NOT NULL')
  if (!cols('plugin_operations').has('run_id')) conn.exec('ALTER TABLE plugin_operations ADD COLUMN run_id TEXT')
  // The outside object an update is still open on: at most one per object, cleared once it is settled (services/plugins/
  // plugin-operation-sending.ts `settleRead`). Null on every row from before: they never hold a new write up.
  if (!cols('plugin_operations').has('open_on')) conn.exec('ALTER TABLE plugin_operations ADD COLUMN open_on TEXT')
  conn.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_operations_open ON plugin_operations(company_id, open_on) WHERE open_on IS NOT NULL')
  // The approval an operation was started for: an approval starts at most one outside operation that is not definitely
  // refused (`failed`), kept by the database. Null on every row from before (and on rows no approval started).
  if (!cols('plugin_operations').has('approval_id')) conn.exec('ALTER TABLE plugin_operations ADD COLUMN approval_id TEXT')
  conn.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_plugin_operations_approval ON plugin_operations(company_id, approval_id) WHERE approval_id IS NOT NULL AND state != 'failed'")
  // Which procedure (records.md "Which procedure"): JSON of AiRunProcedure on the run (set at each
  // claim) and copied onto each ledger entry written in it (never rewritten afterwards).
  if (!cols('ai_runs').has('procedure')) conn.exec('ALTER TABLE ai_runs ADD COLUMN procedure TEXT')
  if (!cols('record_ledger').has('procedure')) conn.exec('ALTER TABLE record_ledger ADD COLUMN procedure TEXT')
}

/**
 * What a run works on, and its state changes (B 「実行を記録から分ける」 PR 2, owner decision D2 = option A:
 * add, never rebuild). Runs after migrateAiRunColumns, on every startup; a second run changes nothing.
 *
 * - `ai_runs.subject_kind` (NOT NULL DEFAULT 'record': every existing run, and every run an older
 *   build inserts without the column, is a record's). `record_id` keeps holding the subject's id for
 *   every kind; only adapters/sqlite/ai-runs.ts knows that column name.
 * - `ai_runs.grant_fingerprint` (nullable, unused until a job's run pins its grant: B PR 5).
 * - `idx_ai_runs_open_subject`: one open run per (subject kind, subject id, step). The older
 *   `idx_ai_runs_open` (record_id, step) is KEPT: while every row is a record it says the same, an
 *   older build rolled back to keeps its own guarantee, and a non-record id never equals a record id
 *   (`RECORD_ID_RE`), so it refuses nothing the new one allows. Drop it only with a reason, never as
 *   part of a rebuild.
 * - `ai_run_events`: who claimed, finished, gave back, reconciled a run and when it was refused by the
 *   emergency stop — short codes only (state, generation, `code`), never a reason's text or content.
 *
 * Never rebuilds or drops `ai_runs`: `ai_run_operations` (the idempotency keys that stop a second
 * send) is deleted with its run (`ON DELETE CASCADE`). Test: tests/unit/run-subjects-schema.test.ts
 * (the frozen database before this change, upgraded twice, keeps every run and key).
 */
export function migrateAiRunSubjects(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(ai_runs)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('subject_kind')) conn.exec("ALTER TABLE ai_runs ADD COLUMN subject_kind TEXT NOT NULL DEFAULT 'record'")
  if (!cols.has('grant_fingerprint')) conn.exec('ALTER TABLE ai_runs ADD COLUMN grant_fingerprint TEXT')
  // The person's one press of what the run prepared (services/prepared-press.ts): the claim is `press_state` changed by one
  // conditional UPDATE; `press_lease_until` frees a claim left by a crash. Null on every run from before: never pressed.
  // Added after the subject's columns, so a new database and every upgraded one list them in the same order.
  for (const c of ['press_state', 'press_hash', 'press_claim', 'press_lease_until', 'pressed_by', 'pressed_at']) {
    if (!cols.has(c)) conn.exec(`ALTER TABLE ai_runs ADD COLUMN ${c} TEXT`)
  }
  // 「直す」 (services/prepared-press.ts): `revises` — the run whose prepared set this one corrects; at most one per run, kept
  // by the database, so a set that is being corrected (or was) is never pressed again and never corrected twice.
  // `revise_left` — what the AI could not correct (shared/core/run-correction.ts, short lines), read by the run's person
  // only: it goes with the run (the company) and is cleared when its person leaves the company. Both null on every other run.
  for (const c of ['revises', 'revise_left']) if (!cols.has(c)) conn.exec(`ALTER TABLE ai_runs ADD COLUMN ${c} TEXT`)
  conn.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_runs_open_subject ON ai_runs(company_id, subject_kind, record_id, step) WHERE closed_at IS NULL;
    -- The runs of one subject, closed ones too (newestRunsOf, idsOn), without reading every run of the company.
    CREATE INDEX IF NOT EXISTS idx_ai_runs_subject ON ai_runs(company_id, subject_kind, record_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_runs_revises ON ai_runs(company_id, revises) WHERE revises IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_ai_run_operations_ref ON ai_run_operations(company_id, ref_id) WHERE ref_id IS NOT NULL;

    -- A run's state changes in order (seq per run). event: what happened; state_after: the run's
    -- state then (null when it did not change: refused_stopped); code: a short code (a failure's,
    -- RETRY, DONE…), never text. Deleted with its run.
    CREATE TABLE IF NOT EXISTS ai_run_events (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      at TEXT NOT NULL,
      event TEXT NOT NULL CHECK (event IN ('claimed', 'finished', 'given_back', 'reconciled', 'refused_stopped')),
      generation INTEGER NOT NULL,
      state_after TEXT,
      code TEXT CHECK (code IS NULL OR (length(code) BETWEEN 1 AND 60 AND code NOT GLOB '*[^A-Z0-9_]*')),
      PRIMARY KEY (company_id, run_id, seq),
      FOREIGN KEY (company_id, run_id) REFERENCES ai_runs(company_id, id) ON DELETE CASCADE
    );
  `)
}
