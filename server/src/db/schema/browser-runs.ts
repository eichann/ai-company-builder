import type Database from 'better-sqlite3'
import { rebuildTableFor } from './table-rebuild'

/**
 * The trigger that keeps a run's fixed columns (since "Room for a Skill run" also its budget, the frames run it named and
 * its end, and its step count only growing by one while it runs). One text for a new database and the migration, so both
 * end the same.
 */
const BROWSER_RUNS_FIXED_TRIGGER = `CREATE TRIGGER IF NOT EXISTS browser_runs_fixed BEFORE UPDATE ON browser_runs
      WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.user_id IS NOT OLD.user_id OR NEW.host IS NOT OLD.host
        OR NEW.device_id IS NOT OLD.device_id OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.started_at IS NOT OLD.started_at
        OR NEW.budget IS NOT OLD.budget OR NEW.frame_run_id IS NOT OLD.frame_run_id OR NEW.ends_at IS NOT OLD.ends_at
        OR NEW.steps < OLD.steps OR NEW.steps > OLD.steps + 1
        OR (OLD.state <> 'running' AND (NEW.state IS NOT OLD.state OR NEW.reason IS NOT OLD.reason OR NEW.ended_at IS NOT OLD.ended_at OR NEW.lease_until IS NOT OLD.lease_until OR NEW.steps IS NOT OLD.steps))
        OR (OLD.log_written = 1 AND (NEW.log_written <> 1 OR NEW.steps_left_out IS NOT OLD.steps_left_out))
    BEGIN
      SELECT RAISE(ABORT, 'a browser run only moves from running, once');
    END`
/**
 * The write steps' table and its two triggers: one text for a new database and the rebuild that added the outcome
 * `site-refused` ("Recovering from a failed write": the site answered that it did not take the write).
 */
const BROWSER_RUN_WRITES_TABLE = `CREATE TABLE IF NOT EXISTS browser_run_writes (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      after_step INTEGER NOT NULL CHECK (after_step >= 0),
      frame INTEGER,
      method TEXT NOT NULL CHECK (method IN ('POST', 'PUT', 'PATCH', 'DELETE', 'OTHER')),
      page TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('done', 'not-sent', 'unknown', 'refused', 'site-refused')),
      PRIMARY KEY (company_id, run_id, idx)
    );`
const BROWSER_RUN_WRITES_NO_UPDATE = `CREATE TRIGGER IF NOT EXISTS browser_run_writes_no_update BEFORE UPDATE ON browser_run_writes
    BEGIN
      SELECT RAISE(ABORT, 'a browser run log is append-only');
    END`
const BROWSER_RUN_WRITES_NO_DELETE = `CREATE TRIGGER IF NOT EXISTS browser_run_writes_no_delete BEFORE DELETE ON browser_run_writes
      WHEN EXISTS (SELECT 1 FROM companies WHERE id = OLD.company_id)
    BEGIN
      SELECT RAISE(ABORT, 'a browser run log is append-only');
    END`

/**
 * The budgets a run may have (shared/core/browser-run-budget.ts `BROWSER_RUN_BUDGET_NAMES`; `skill_preview` since a Skill
 * run's preview got its own allowance): the table of a new database and the rebuild that widened an older one
 * (`migrateBrowserRunPreviewBudget`).
 */
const BROWSER_RUN_BUDGET_CHECK = "CHECK (budget IN ('standard', 'skill', 'skill_preview'))"
/**
 * The runs' table with every column (a new database is made whole; an older one gets the later columns from
 * `migrateBrowserRunBudget` and is rebuilt to this text once its budget CHECK must widen).
 */
const BROWSER_RUNS_TABLE = `CREATE TABLE IF NOT EXISTS browser_runs (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      host TEXT NOT NULL,
      device_id TEXT,
      conversation_id TEXT,
      state TEXT NOT NULL CHECK (state IN ('running', 'done', 'stopped', 'failed', 'timed_out', 'refused', 'left')),
      reason TEXT,
      started_at TEXT NOT NULL,
      lease_until TEXT NOT NULL,
      ended_at TEXT,
      log_written INTEGER NOT NULL DEFAULT 0 CHECK (log_written IN (0, 1)),
      budget TEXT NOT NULL DEFAULT 'standard' ${BROWSER_RUN_BUDGET_CHECK},
      steps INTEGER NOT NULL DEFAULT 0 CHECK (steps >= 0),
      frame_run_id TEXT,
      ends_at TEXT,
      steps_left_out INTEGER NOT NULL DEFAULT 0 CHECK (steps_left_out >= 0),
      PRIMARY KEY (company_id, id),
      CHECK ((state = 'running') = (ended_at IS NULL))
    );`
const BROWSER_RUNS_LOCK_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_runs_lock ON browser_runs(company_id, host) WHERE state = 'running'"
const BROWSER_RUNS_STARTED_INDEX = 'CREATE INDEX IF NOT EXISTS idx_browser_runs_started ON browser_runs(company_id, started_at)'
const BROWSER_RUNS_SKILL_ONCE_INDEX = "CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_runs_skill_once ON browser_runs(company_id, frame_run_id) WHERE budget = 'skill'"
const BROWSER_RUNS_COLUMNS = [
  'company_id', 'id', 'user_id', 'host', 'device_id', 'conversation_id', 'state', 'reason', 'started_at', 'lease_until',
  'ended_at', 'log_written', 'budget', 'steps', 'frame_run_id', 'ends_at', 'steps_left_out',
] as const

/** The trigger as SQLite keeps it in `sqlite_master` (it drops `IF NOT EXISTS`): what the migration compares with. */
const BROWSER_RUNS_FIXED_TRIGGER_STORED = BROWSER_RUNS_FIXED_TRIGGER.replace('CREATE TRIGGER IF NOT EXISTS ', 'CREATE TRIGGER ')

/**
 * The operator's runs of 「ブラウザ操作」 (redesign step ④; agent-browser.md "The operator's window tools"): one row per run
 * and its log. Behind the company handle (ports/browser-runs.ts). **New tables only**: nothing of the plan tables changes,
 * and an older build never reads these.
 *
 * - `browser_runs`: who, which registered domain, from which PC, when, the state and the lock's lease. **At most one
 *   `running` row per company × domain** (partial unique index: the lock, design memo D10); a run not heard from by its
 *   `lease_until` is over (the service ends it on the next touch). The trigger keeps the fixed columns and lets a state
 *   move only from `running` (every other state is final); `log_written` goes 0 → 1 once (the log is written once),
 *   and `steps_left_out` (how many steps the log had no room for; 0: it is whole) is fixed from then on.
 * - `browser_run_log`: per step the page as a pattern, what was done, the label of what was pressed — never a value
 *   (shared/core/browser-run-log.ts). Append-only while its company exists.
 * - `browser_run_writes` (step ⑤b, additive): a write run's page writes — after which step, the frame, the method, the
 *   path as a pattern, the outcome (`site-refused` since "Recovering from a failed write", `migrateBrowserRunWriteSiteRefused`).
 *   Never a value. Append-only like the log.
 */
export const browserRunSchema = `
    ${BROWSER_RUNS_TABLE}
    ${BROWSER_RUNS_LOCK_INDEX};
    ${BROWSER_RUNS_STARTED_INDEX};
    ${BROWSER_RUNS_FIXED_TRIGGER};

    CREATE TABLE IF NOT EXISTS browser_run_log (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      page TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('click', 'type', 'select', 'go', 'back', 'wait')),
      label TEXT,
      PRIMARY KEY (company_id, run_id, idx)
    );
    CREATE TRIGGER IF NOT EXISTS browser_run_log_no_update BEFORE UPDATE ON browser_run_log
    BEGIN
      SELECT RAISE(ABORT, 'a browser run log is append-only');
    END;
    CREATE TRIGGER IF NOT EXISTS browser_run_log_no_delete BEFORE DELETE ON browser_run_log
      WHEN EXISTS (SELECT 1 FROM companies WHERE id = OLD.company_id)
    BEGIN
      SELECT RAISE(ABORT, 'a browser run log is append-only');
    END;

    ${BROWSER_RUN_WRITES_TABLE}
    ${BROWSER_RUN_WRITES_NO_UPDATE};
    ${BROWSER_RUN_WRITES_NO_DELETE};
`

/**
 * A run's budget ("Room for a Skill run", shared/core/browser-run-budget.ts): `budget` (the name the server chose at the
 * start), `frame_run_id` (the frames run it named, or null), `ends_at` (the lock's hard end: the budget's `runMs` from the
 * start, never past the named frames run's own end; null for an older build's row = its start + the standard 6 minutes)
 * — all fixed — and `steps` (the operator's answers so far: each `continue` adds one, never past the budget). **At most
 * one `skill` run per frames run** (partial unique index, behind the service's own check). Added with defaults: an older
 * build inserts without them and its rows read as before. The fixed-columns trigger is replaced when the stored one
 * differs (once; a second start finds it equal and leaves it). Idempotent.
 */
export function migrateBrowserRunBudget(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(browser_runs)').all() as Array<{ name: string }>).map(c => c.name))
  // The column as it was first added (the budgets of that build); `migrateBrowserRunPreviewBudget` then rebuilds the table
  // to a new database's, so an upgraded database ends exactly like a new one.
  if (!cols.has('budget')) conn.exec("ALTER TABLE browser_runs ADD COLUMN budget TEXT NOT NULL DEFAULT 'standard' CHECK (budget IN ('standard', 'skill'))")
  if (!cols.has('steps')) conn.exec('ALTER TABLE browser_runs ADD COLUMN steps INTEGER NOT NULL DEFAULT 0 CHECK (steps >= 0)')
  if (!cols.has('frame_run_id')) conn.exec('ALTER TABLE browser_runs ADD COLUMN frame_run_id TEXT')
  if (!cols.has('ends_at')) conn.exec('ALTER TABLE browser_runs ADD COLUMN ends_at TEXT')
  // Not of the budget, but here: before the trigger below and the rebuild after it, which both name every column.
  if (!cols.has('steps_left_out')) conn.exec('ALTER TABLE browser_runs ADD COLUMN steps_left_out INTEGER NOT NULL DEFAULT 0 CHECK (steps_left_out >= 0)')
  conn.exec(BROWSER_RUNS_SKILL_ONCE_INDEX)
  const trigger = conn.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'browser_runs_fixed'").get() as { sql: string } | undefined
  if (trigger?.sql !== BROWSER_RUNS_FIXED_TRIGGER_STORED) {
    conn.exec('DROP TRIGGER IF EXISTS browser_runs_fixed')
    conn.exec(BROWSER_RUNS_FIXED_TRIGGER)
  }
}

/**
 * The budget `skill_preview` (agent-browser.md "Room for a Skill run": a Skill run's preview has its own allowance): a
 * `browser_runs` whose budget CHECK predates it is rebuilt once to the table a new database has (every row and rowid kept,
 * its indexes and the fixed-columns trigger made again from the same texts). After `migrateBrowserRunBudget`. Idempotent.
 */
export function migrateBrowserRunPreviewBudget(conn: Database.Database): boolean {
  return rebuildTableFor(conn, {
    table: 'browser_runs',
    marker: "'skill_preview'",
    create: BROWSER_RUNS_TABLE,
    after: [BROWSER_RUNS_LOCK_INDEX, BROWSER_RUNS_STARTED_INDEX, BROWSER_RUNS_SKILL_ONCE_INDEX, BROWSER_RUNS_FIXED_TRIGGER],
    drop: [
      'DROP TRIGGER IF EXISTS browser_runs_fixed', 'DROP INDEX IF EXISTS idx_browser_runs_lock',
      'DROP INDEX IF EXISTS idx_browser_runs_started', 'DROP INDEX IF EXISTS idx_browser_runs_skill_once',
    ],
    columns: BROWSER_RUNS_COLUMNS,
  })
}

/** The write steps' outcome `site-refused`: a `browser_run_writes` made before it is rebuilt once (every row kept). Idempotent. */
export function migrateBrowserRunWriteSiteRefused(conn: Database.Database): boolean {
  return rebuildTableFor(conn, {
    table: 'browser_run_writes',
    marker: "'site-refused'",
    create: BROWSER_RUN_WRITES_TABLE,
    after: [BROWSER_RUN_WRITES_NO_UPDATE, BROWSER_RUN_WRITES_NO_DELETE],
    drop: ['DROP TRIGGER IF EXISTS browser_run_writes_no_update', 'DROP TRIGGER IF EXISTS browser_run_writes_no_delete'],
    columns: ['company_id', 'run_id', 'idx', 'after_step', 'frame', 'method', 'page', 'outcome'],
  })
}
