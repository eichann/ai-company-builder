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
 * - Kept in the company archive (it is the record of who asked for and approved a company Skill).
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
      PRIMARY KEY (company_id, id),
      CHECK ((state = 'writing') = (writing_at IS NOT NULL)),
      CHECK ((state IN ('approved', 'declined')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
      CHECK ((state = 'approved') = (mode IS NOT NULL)),
      CHECK (length(CAST(steps AS BLOB)) <= 32768)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_skill_requests_open ON browser_skill_requests(company_id, user_id, name)
      WHERE state IN ('pending', 'writing');
    CREATE INDEX IF NOT EXISTS idx_browser_skill_requests_at ON browser_skill_requests(company_id, requested_at);
    CREATE TRIGGER IF NOT EXISTS browser_skill_requests_fixed BEFORE UPDATE ON browser_skill_requests
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id OR NEW.draft_id IS NOT OLD.draft_id
        OR NEW.name IS NOT OLD.name OR NEW.domain IS NOT OLD.domain OR NEW.declaration IS NOT OLD.declaration
        OR NEW.steps IS NOT OLD.steps OR NEW.version IS NOT OLD.version OR NEW.requested_at IS NOT OLD.requested_at
        OR OLD.state IN ('approved', 'declined', 'replaced')
    BEGIN
      SELECT RAISE(ABORT, 'a request keeps what it asks for, and a decided one stays decided');
    END;
`
