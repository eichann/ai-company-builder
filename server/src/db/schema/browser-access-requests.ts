/**
 * 「サイトを使えるようにする」: a member's request that the sites they need, their own level on each and their PC become usable
 * with one press of an owner / admin. Rules: services/browser-access-requests.ts. **A new table only.** Behind the company
 * handle (ports/browser-access-requests.ts).
 *
 * - One row per request. What it asks for (`sites` as JSON, the PC's registration, the asker) never changes (trigger): what
 *   the owner / admin decides on is what was asked. `state` moves once: pending → applied, declined, or withdrawn (by its
 *   asker: `decided_by` = `user_id`).
 * - `content` digests what is asked, by whom: at most one pending request of the same content (unique index), so a press
 *   repeated is the same request.
 * - The permissions themselves are not here: they live where they always did (the site setting, the people's levels, the PCs).
 */
export const browserAccessRequestSchema = `
    CREATE TABLE IF NOT EXISTS browser_access_requests (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      sites TEXT NOT NULL,
      device_id TEXT NOT NULL,
      content TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'applied', 'declined', 'withdrawn')),
      requested_at TEXT NOT NULL,
      decided_by TEXT,
      decided_at TEXT,
      PRIMARY KEY (company_id, id),
      CHECK ((state = 'pending') = (decided_at IS NULL)),
      CHECK ((decided_at IS NULL) = (decided_by IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_browser_access_requests_open ON browser_access_requests(company_id, content) WHERE state = 'pending';
    CREATE INDEX IF NOT EXISTS idx_browser_access_requests_at ON browser_access_requests(company_id, requested_at);
    CREATE TRIGGER IF NOT EXISTS browser_access_requests_fixed BEFORE UPDATE ON browser_access_requests
      WHEN OLD.state IS NOT 'pending' OR NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
        OR NEW.sites IS NOT OLD.sites OR NEW.device_id IS NOT OLD.device_id OR NEW.content IS NOT OLD.content OR NEW.requested_at IS NOT OLD.requested_at
    BEGIN
      SELECT RAISE(ABORT, 'a request keeps what it asks for, and a decided one stays decided');
    END;
`
