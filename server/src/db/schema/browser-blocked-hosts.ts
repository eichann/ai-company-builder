/**
 * 「外部の読み込み先」 a registered domain's pages tried to load and a member's app window refused
 * (services/browser-blocked-hosts.ts), one row per company × domain × host. **A new table only**: an older build never
 * reads it. No path, no query, nothing the page showed: the host and whether it was a program.
 *
 * - `kind`: `script` once any report saw a program from it (a program wins over a picture).
 * - `decision`: NULL while waiting for an owner / admin; `added` (put into that domain's 「詳しい設定」, recorded in its
 *   history too) or `declined` (kept out; never asked again). A decided row is never undecided again, except that an
 *   `added` picture host later seen loading a program asks again (a program needs its own yes).
 */
export const browserBlockedHostSchema = `
    CREATE TABLE IF NOT EXISTS browser_blocked_hosts (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      site TEXT NOT NULL,
      host TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('script', 'part')),
      first_seen_at TEXT NOT NULL,
      first_seen_by TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      seen_count INTEGER NOT NULL CHECK (seen_count >= 1),
      decision TEXT CHECK (decision IS NULL OR decision IN ('added', 'declined')),
      decided_at TEXT,
      decided_by TEXT,
      PRIMARY KEY (company_id, site, host),
      CHECK ((decision IS NULL) = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_browser_blocked_hosts_waiting ON browser_blocked_hosts(company_id, site) WHERE decision IS NULL;
`
