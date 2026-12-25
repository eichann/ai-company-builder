import type Database from 'better-sqlite3'

/**
 * 「会社で使えるようにする」: a member's request that their own Skill draft (made from their recordings) becomes a company
 * Skill. Rules: services/browser-skill-requests.ts. **A new table only.** Behind the company handle
 * (ports/browser-skill-requests.ts).
 *
 * - One row per request, holding exactly what will be written (`name`, `declaration`, `steps`, their `version` as the draft
 *   had it): what the owner / admin reads is what the server writes. Fixed once written (trigger): only the state moves.
 * - `state` moves pending → writing → approved, writing → pending (the write did not happen), pending → declined, and
 *   pending → replaced (the sender asked again for the same name). At most one `pending` / `writing` request per sender and
 *   name (unique index): asking again replaces the older one in the same transaction.
 * - An owner / admin's own press is the approval: the row is written `writing` by them and goes `approved` in the same
 *   answer (`decided_by` = `user_id`).
 * - `closed_at`: when it was decided or replaced. A declined or replaced request's texts (`declaration`, `steps`) are emptied
 *   30 days after it (the server clock), like the draft they were copied from; the trigger allows exactly that on a closed
 *   row and nothing else. An approved one keeps them (they are the company Skill's own).
 * - `stopped`: per write, a JSON list of what the sender's own recordings said of its place when they asked (`stopped`: the
 *   app stopped a write of it before it left; `unknown`: a recording could not be read; null), fixed like the rest; NULL: asked
 *   of a server before 2026-12-25, or nothing to say.
 * - Left out of the company archive (adapters/sqlite/company-archive.ts), like the drafts they come from.
 */
export const browserSkillRequestSchema = `
    CREATE TABLE IF NOT EXISTS browser_skill_requests (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      draft_id TEXT NOT NULL,
      name TEXT NOT NULL,
      domain TEXT NOT NULL,
      declaration TEXT NOT NULL,
      steps TEXT NOT NULL,
      version TEXT NOT NULL CHECK (version GLOB 'sha256:*'),
      state TEXT NOT NULL CHECK (state IN ('pending', 'writing', 'approved', 'declined', 'replaced')),
      requested_at TEXT NOT NULL,
      writing_at TEXT,
      decided_by TEXT,
      decided_at TEXT,
      mode TEXT CHECK (mode IS NULL OR mode IN ('per_run', 'pre_approved')),
      closed_at TEXT,
      PRIMARY KEY (company_id, id),
      CHECK ((state = 'writing') = (writing_at IS NOT NULL)),
      CHECK ((state IN ('approved', 'declined')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
      CHECK ((state = 'approved') = (mode IS NOT NULL)),
      CHECK ((state IN ('approved', 'declined', 'replaced')) = (closed_at IS NOT NULL)),
      CHECK (length(CAST(steps AS BLOB)) <= 32768)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_skill_requests_open ON browser_skill_requests(company_id, user_id, name)
      WHERE state IN ('pending', 'writing');
    CREATE INDEX IF NOT EXISTS idx_browser_skill_requests_at ON browser_skill_requests(company_id, requested_at);
    CREATE TRIGGER IF NOT EXISTS browser_skill_requests_fixed BEFORE UPDATE ON browser_skill_requests
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.draft_id IS NOT OLD.draft_id
        OR NEW.name IS NOT OLD.name OR NEW.domain IS NOT OLD.domain OR NEW.version IS NOT OLD.version OR NEW.requested_at IS NOT OLD.requested_at
        OR ((NEW.declaration IS NOT OLD.declaration OR NEW.steps IS NOT OLD.steps)
          AND NOT (OLD.state IN ('declined', 'replaced') AND NEW.declaration = '' AND NEW.steps = ''))
        OR (OLD.state IN ('approved', 'declined', 'replaced') AND (NEW.state IS NOT OLD.state OR NEW.writing_at IS NOT OLD.writing_at
          OR NEW.decided_by IS NOT OLD.decided_by OR NEW.decided_at IS NOT OLD.decided_at OR NEW.mode IS NOT OLD.mode
          OR NEW.closed_at IS NOT OLD.closed_at))
    BEGIN
      SELECT RAISE(ABORT, 'a request keeps what it asks for, and a decided one stays decided (only its texts may be emptied later)');
    END;
`

/** What the recordings said when it was asked (a column added to a table that may exist already), and its trigger. Idempotent. */
export function migrateBrowserSkillRequestStopped(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(browser_skill_requests)').all() as Array<{ name: string }>).map(c => c.name))
  if (!cols.has('stopped')) conn.exec('ALTER TABLE browser_skill_requests ADD COLUMN stopped TEXT')
  conn.exec(`CREATE TRIGGER IF NOT EXISTS browser_skill_requests_stopped_fixed BEFORE UPDATE ON browser_skill_requests WHEN NEW.stopped IS NOT OLD.stopped
    BEGIN SELECT RAISE(ABORT, 'a request keeps what its sender''s recordings said when it was asked'); END`)
}
