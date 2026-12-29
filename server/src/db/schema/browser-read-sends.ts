/**
 * The sends a member showed for a site's screen to be read (services/browser-read-sends.ts). **A new table only**: an
 * older build never reads it. One row per shape: the same address with other fixed values is another row.
 *
 * - A member's own, gone with their membership (the cascade), so joining again brings nothing back.
 * - `within_key`: the site's limit it was shown under, the unit its login is separated by.
 * - `rule` holds names, digests and kinds, never a value (shared/core/browser-read-send.ts).
 */
export const browserReadSendSchema = `
    CREATE TABLE IF NOT EXISTS browser_read_sends (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      site TEXT NOT NULL,
      within_key TEXT NOT NULL,
      host TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'POST' CHECK (method = 'POST'),
      path TEXT NOT NULL,
      rule TEXT NOT NULL,
      shape_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (company_id, user_id, site, within_key, host, path, shape_key),
      FOREIGN KEY (user_id, company_id) REFERENCES memberships(user_id, company_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_browser_read_sends_member ON browser_read_sends(company_id, user_id);
`
