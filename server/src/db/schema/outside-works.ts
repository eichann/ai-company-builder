/**
 * Outside works (`.claude/rules/outside-works.md`): a piece of work about one outside subject (a thread), and its
 * writes. Part of the one schema run by db/index.ts initDatabase. Additive only. Behind the company handle
 * (`ports/outside-works.ts`). **No body**: a write keeps its idempotency key, the version it was made from and the
 * hash of what was sent — never the text.
 *
 * `state` columns have no CHECK (SQLite cannot change one without rebuilding the table): the service is the one place
 * that changes them, and treats a value it does not know as stopped.
 */
import type Database from 'better-sqlite3'

export const outsideWorkSchema = `
    -- One work: the business plugin's kind of work (its declaration's \`works\`), the subject it is pinned to, the member
    -- responsible (whose AI may read and write it), the connector's connection (outside account) it was started on —
    -- another connection never reads or writes it. state: open | drafted | stopped | needs_person.
    -- seen_version: the subject's version the last read saw (the next write is made from it); attempt: 0, or 1 after
    -- the one automatic regeneration.
    CREATE TABLE IF NOT EXISTS outside_works (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      work TEXT NOT NULL,
      subject TEXT NOT NULL,
      responsible_user_id TEXT NOT NULL,
      connection_id TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'open',
      stop_code TEXT,
      seen_version TEXT,
      attempt INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_outside_works_responsible ON outside_works(company_id, responsible_user_id, state);

    -- One write of a work per attempt (UNIQUE): its idempotency key is decided and stored here before the first send,
    -- with the version it was made from and the hash of the inputs sent. state: pending | applied | refused | stale |
    -- rate_limited | unknown.
    CREATE TABLE IF NOT EXISTS outside_work_writes (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      work_id TEXT NOT NULL,
      attempt INTEGER NOT NULL,
      version TEXT NOT NULL,
      body_hash TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      code TEXT,
      created_at TEXT NOT NULL,
      settled_at TEXT,
      UNIQUE (company_id, work_id, attempt)
    );

    CREATE TRIGGER IF NOT EXISTS outside_works_fixed BEFORE UPDATE OF company_id, plugin_id, work, subject, responsible_user_id, connection_id ON outside_works
    BEGIN SELECT RAISE(ABORT, 'an outside work never changes its company, plugin, kind, subject or responsible member'); END;
    CREATE TRIGGER IF NOT EXISTS outside_work_writes_fixed BEFORE UPDATE OF company_id, work_id, attempt, version, body_hash ON outside_work_writes
    BEGIN SELECT RAISE(ABORT, 'a write never changes what it was'); END;
    CREATE TRIGGER IF NOT EXISTS outside_work_writes_company BEFORE INSERT ON outside_work_writes
    WHEN (SELECT company_id FROM outside_works WHERE id = NEW.work_id) IS NOT NEW.company_id
    BEGIN SELECT RAISE(ABORT, 'a write belongs to a work of its own company'); END;

    -- From an event to a work (outside-works.md): per company, business plugin and kind of work, who is responsible for
    -- the works events start, and since when (only events received after enabled_at start one). One row per kind.
    CREATE TABLE IF NOT EXISTS outside_work_routes (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      plugin_id TEXT NOT NULL,
      work TEXT NOT NULL,
      responsible_user_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      enabled_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      PRIMARY KEY (company_id, plugin_id, work)
    );
`

/**
 * Additive, every startup, idempotent (outside-works.md "From an event to a work"): a work started by an event names it
 * (`event_id`: an event starts a given kind of work once — the unique index), and a person who closes a stopped work
 * is kept (`closed_by`, `closed_at`); an event names the work it went to (`outside_events.routed_work_id`).
 */
export function migrateOutsideWorkEvents(conn: Database.Database): void {
  const cols = (t: string) => new Set((conn.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map(c => c.name))
  const works = cols('outside_works')
  if (!works.has('event_id')) conn.exec('ALTER TABLE outside_works ADD COLUMN event_id TEXT')
  if (!works.has('closed_by')) conn.exec('ALTER TABLE outside_works ADD COLUMN closed_by TEXT')
  if (!works.has('closed_at')) conn.exec('ALTER TABLE outside_works ADD COLUMN closed_at TEXT')
  // The state a work was closed from (2026-12-03, the outcome counts): a closed work keeps how it had ended.
  if (!works.has('closed_from')) conn.exec('ALTER TABLE outside_works ADD COLUMN closed_from TEXT')
  conn.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_outside_works_event ON outside_works(company_id, event_id, plugin_id, work) WHERE event_id IS NOT NULL')
  conn.exec('CREATE INDEX IF NOT EXISTS idx_outside_works_subject ON outside_works(company_id, plugin_id, work, subject, state)')
  if (!cols('outside_events').has('routed_work_id')) conn.exec('ALTER TABLE outside_events ADD COLUMN routed_work_id TEXT')
  // The works a kind's events start per company day (outside-works.md "The day's cap"): over it the events wait.
  if (!cols('outside_work_routes').has('daily_cap')) conn.exec('ALTER TABLE outside_work_routes ADD COLUMN daily_cap INTEGER NOT NULL DEFAULT 50')
  // What a route waits for (its start_on and connector): the cleanup never removes an event still waiting for it.
  if (!cols('outside_work_routes').has('start_on')) conn.exec("ALTER TABLE outside_work_routes ADD COLUMN start_on TEXT NOT NULL DEFAULT '[]'")
  if (!cols('outside_work_routes').has('connector_id')) conn.exec("ALTER TABLE outside_work_routes ADD COLUMN connector_id TEXT NOT NULL DEFAULT ''")
  migrateOutsideWorkHandover(conn, cols)
  migrateOutsideWorkContext(conn, cols)
}

/**
 * The reads around a work (2026-12-05, outside-works.md "Reads around a work"; design memo 「外から届いた仕事に相手を固定した
 * 読む道具」 §5-3, §5-4). Additive: an older server ignores the columns (their defaults are "no person, nothing read") and
 * the table. On `outside_works`:
 * - `whose_ref`: whose work it is, from the work's read answer (a plain id; null: none yet). Set once, never changed.
 * - `context_stop`: why the reads around it stopped for good (`WHOSE_CHANGED`); never cleared.
 * - `context_generation`: moves on when the work's read starts, when the attempt changes, when the work leaves `open`
 *   and when the reads stop; never back. Ids remembered under an older one are never used.
 * - `reads_used`, `chars_used`: what the work's reads took, against its declared `limits`.
 * `outside_work_context_ids`: the ids a later read may take (`id_from`), per work, generation, source and field — ids
 * only, never a value of an answer. The triggers are replaced explicitly on every start, in one transaction.
 */
function migrateOutsideWorkContext(conn: Database.Database, cols: (t: string) => Set<string>): void {
  const works = cols('outside_works')
  if (!works.has('whose_ref')) conn.exec('ALTER TABLE outside_works ADD COLUMN whose_ref TEXT')
  if (!works.has('context_stop')) conn.exec('ALTER TABLE outside_works ADD COLUMN context_stop TEXT')
  if (!works.has('context_generation')) conn.exec('ALTER TABLE outside_works ADD COLUMN context_generation INTEGER NOT NULL DEFAULT 0')
  if (!works.has('reads_used')) conn.exec('ALTER TABLE outside_works ADD COLUMN reads_used INTEGER NOT NULL DEFAULT 0')
  if (!works.has('chars_used')) conn.exec('ALTER TABLE outside_works ADD COLUMN chars_used INTEGER NOT NULL DEFAULT 0')
  conn.exec(`
    CREATE TABLE IF NOT EXISTS outside_work_context_ids (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      work_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      source TEXT NOT NULL,
      field TEXT NOT NULL,
      value TEXT NOT NULL,
      UNIQUE (company_id, work_id, generation, source, field, value)
    );
  `)
  conn.transaction(() => {
    conn.exec(`
      DROP TRIGGER IF EXISTS outside_works_whose_fixed;
      CREATE TRIGGER outside_works_whose_fixed BEFORE UPDATE OF whose_ref ON outside_works
      WHEN OLD.whose_ref IS NOT NULL AND NEW.whose_ref IS NOT OLD.whose_ref
      BEGIN SELECT RAISE(ABORT, 'whose an outside work is never changes once known'); END;
      DROP TRIGGER IF EXISTS outside_works_context_stop_kept;
      CREATE TRIGGER outside_works_context_stop_kept BEFORE UPDATE OF context_stop ON outside_works
      WHEN OLD.context_stop IS NOT NULL AND NEW.context_stop IS NOT OLD.context_stop
      BEGIN SELECT RAISE(ABORT, 'the reads around an outside work stay stopped'); END;
      DROP TRIGGER IF EXISTS outside_works_context_generation_forward;
      CREATE TRIGGER outside_works_context_generation_forward BEFORE UPDATE OF context_generation ON outside_works
      WHEN NEW.context_generation < OLD.context_generation
      BEGIN SELECT RAISE(ABORT, 'an outside work''s generation never goes back'); END;
      DROP TRIGGER IF EXISTS outside_works_context_moved;
      CREATE TRIGGER outside_works_context_moved AFTER UPDATE OF state, attempt ON outside_works
      WHEN NEW.state IS NOT 'open' OR NEW.attempt IS NOT OLD.attempt
      BEGIN
        UPDATE outside_works SET context_generation = context_generation + 1 WHERE company_id = NEW.company_id AND id = NEW.id;
        DELETE FROM outside_work_context_ids WHERE company_id = NEW.company_id AND work_id = NEW.id;
      END;
      DROP TRIGGER IF EXISTS outside_work_context_ids_company;
      CREATE TRIGGER outside_work_context_ids_company BEFORE INSERT ON outside_work_context_ids
      WHEN (SELECT company_id FROM outside_works WHERE id = NEW.work_id) IS NOT NEW.company_id
      BEGIN SELECT RAISE(ABORT, 'an id remembered for a work belongs to a work of its own company'); END;
    `)
  })()
}

/**
 * The handover (2026-12-04, outside-works.md "The handover"): a route's backups and wait, and a work's candidates
 * (copied when made), its copied wait and who took it, when, at which rank. A work with candidates is taken once by the
 * first of them to claim it: the one change of its responsible member there is. The triggers are replaced explicitly
 * on every start (CREATE … IF NOT EXISTS never replaces one), in one transaction.
 */
function migrateOutsideWorkHandover(conn: Database.Database, cols: (t: string) => Set<string>): void {
  const routes = cols('outside_work_routes')
  if (!routes.has('backup_user_ids')) conn.exec("ALTER TABLE outside_work_routes ADD COLUMN backup_user_ids TEXT NOT NULL DEFAULT '[]'")
  if (!routes.has('handover_minutes')) conn.exec('ALTER TABLE outside_work_routes ADD COLUMN handover_minutes INTEGER NOT NULL DEFAULT 5')
  const works = cols('outside_works')
  if (!works.has('candidates')) conn.exec('ALTER TABLE outside_works ADD COLUMN candidates TEXT')
  if (!works.has('handover_minutes')) conn.exec('ALTER TABLE outside_works ADD COLUMN handover_minutes INTEGER')
  if (!works.has('taken_at')) conn.exec('ALTER TABLE outside_works ADD COLUMN taken_at TEXT')
  if (!works.has('taken_rank')) conn.exec('ALTER TABLE outside_works ADD COLUMN taken_rank INTEGER')
  conn.transaction(() => {
    conn.exec(`
      DROP TRIGGER IF EXISTS outside_works_fixed;
      CREATE TRIGGER outside_works_fixed BEFORE UPDATE OF company_id, plugin_id, work, subject, connection_id, candidates, handover_minutes ON outside_works
      BEGIN SELECT RAISE(ABORT, 'an outside work never changes its company, plugin, kind, subject or responsible member'); END;
      DROP TRIGGER IF EXISTS outside_works_taken;
      CREATE TRIGGER outside_works_taken BEFORE UPDATE OF responsible_user_id, taken_at, taken_rank ON outside_works
      WHEN NOT (
        NEW.responsible_user_id IS OLD.responsible_user_id AND NEW.taken_at IS OLD.taken_at AND NEW.taken_rank IS OLD.taken_rank
      ) AND NOT COALESCE((
        OLD.candidates IS NOT NULL AND OLD.taken_at IS NULL AND OLD.state = 'open'
        AND NEW.taken_at IS NOT NULL AND NEW.taken_rank IS NOT NULL
        AND NEW.taken_rank IS (SELECT CAST(key AS INTEGER) + 1 FROM json_each(OLD.candidates) WHERE value = NEW.responsible_user_id)
      ), 0)
      BEGIN SELECT RAISE(ABORT, 'an outside work never changes its company, plugin, kind, subject or responsible member'); END;
      DROP TRIGGER IF EXISTS outside_works_made_untaken;
      CREATE TRIGGER outside_works_made_untaken BEFORE INSERT ON outside_works
      WHEN NEW.taken_at IS NOT NULL OR NEW.taken_rank IS NOT NULL
        OR (NEW.candidates IS NOT NULL AND NEW.responsible_user_id IS NOT (SELECT value FROM json_each(NEW.candidates) WHERE key = 0))
      BEGIN SELECT RAISE(ABORT, 'an outside work is made untaken, under its first candidate'); END;
    `)
  })()
}
