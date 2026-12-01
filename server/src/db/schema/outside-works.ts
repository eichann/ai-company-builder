/**
 * Outside works (`.claude/rules/outside-works.md`): a piece of work about one outside subject (a thread), and its
 * writes. Part of the one schema run by db/index.ts initDatabase. Additive only. Behind the company handle
 * (`ports/outside-works.ts`). **No body**: a write keeps its idempotency key, the version it was made from and the
 * hash of what was sent — never the text.
 *
 * `state` columns have no CHECK (SQLite cannot change one without rebuilding the table): the service is the one place
 * that changes them, and treats a value it does not know as stopped.
 */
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
`
