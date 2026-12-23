import type Database from 'better-sqlite3'

/*
 * The meetings area's tables (minutes, the meeting discovery, each member's automatic reading). Their rows are still
 * read and written through the records adapter; only their definitions live here, apart from the company map's.
 * Run by db/index.ts initDatabase at startup (additive, idempotent), as before.
 */

/**
 * 「この定例は次から自動で読む」 (minutes.md "Meetings for their attendees", owner decision
 * 2026-11-04): a member's own choice per recurring series. `series_key` is a digest of the
 * calendar's series id (no Google id stored here). `meeting_events`: what discovery knows of one
 * calendar event (key = a digest of its id): the record made from it, marked private by someone's
 * calendar (never recorded), and the back-off while its minutes are not there yet. Additive, idempotent.
 */
export function migrateMeetingAutoSeries(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS meeting_auto_series (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      series_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, series_key)
    );
    CREATE TABLE IF NOT EXISTS meeting_events (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      event_key TEXT NOT NULL,
      record_id TEXT,
      private INTEGER NOT NULL DEFAULT 0,
      tries INTEGER NOT NULL DEFAULT 0,
      next_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, event_key)
    );
  `)
}

/**
 * 「届いた議事録を AI が自動で読む」 (minutes.md "Automatic reading by the member's setting", 4b-4
 * design memo 1.1). Two additive tables:
 * - `meeting_series_off`: a member's 「この定例は次から自動で読まない」 kept as a row (a series then has
 *   three choices: a row in `meeting_auto_series` = 読む, here = 読まない, neither = the setting
 *   decides). Kept apart from `meeting_auto_series` on purpose: an older build reads every row there
 *   as 読む, so 読まない written there would be read as its opposite after a rollback.
 * - `meeting_auto_read`: each member's setting (`outside` / `all` / `off`); `chosen` 0 = the starting
 *   value. Made once: when the table is created, every member of every company then gets `off`
 *   (owner decision D1-1: nobody's AI use grows without their choice); a member who joins later has
 *   no row and starts at `outside` (`NEW_MEMBER_AUTO_READ`). Never run again (the table exists).
 */
export function migrateMeetingAutoRead(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS meeting_series_off (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      series_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, user_id, series_key)
    );
  `)
  const exists = conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meeting_auto_read'").get()
  if (exists) return
  conn.transaction(() => {
    conn.exec(`
      CREATE TABLE IF NOT EXISTS meeting_auto_read (
        company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('outside', 'all', 'off')),
        chosen INTEGER NOT NULL DEFAULT 0 CHECK (chosen IN (0, 1)),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (company_id, user_id)
      );
    `)
    conn.prepare("INSERT OR IGNORE INTO meeting_auto_read (company_id, user_id, mode, chosen, updated_at) SELECT company_id, user_id, 'off', 0, ? FROM memberships")
      .run(new Date().toISOString())
  })()
}

/**
 * 「会議で分かったこと」 (shared/core/meeting-findings.ts): which findings one reading of a meeting kept, in order. No text
 * here: the statement, the quote and the speaker are each their own row of the content store (`record_contents`, of the
 * meeting's record), so any of them is erased alone and the finding stays with its number. `read_version`: the meeting's
 * version that finished the reading; `doc_version`: the documents the quotes were found in. Never rewritten; hiding one
 * only sets `hidden_*` (trigger). Additive, idempotent.
 */
export function migrateMeetingFindings(conn: Database.Database): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS meeting_findings (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      read_version INTEGER NOT NULL CHECK (read_version >= 1),
      position INTEGER NOT NULL CHECK (position >= 1),
      text_content TEXT NOT NULL,
      quote_content TEXT NOT NULL,
      speaker_content TEXT,
      doc_version TEXT NOT NULL,
      read_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      hidden_at TEXT,
      hidden_by TEXT,
      PRIMARY KEY (company_id, id),
      UNIQUE (company_id, record_id, read_version, position),
      CHECK ((hidden_at IS NULL) = (hidden_by IS NULL))
    );
    CREATE TRIGGER IF NOT EXISTS meeting_findings_immutable BEFORE UPDATE ON meeting_findings
    WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.record_id IS NOT OLD.record_id
      OR NEW.read_version IS NOT OLD.read_version OR NEW.position IS NOT OLD.position OR NEW.text_content IS NOT OLD.text_content
      OR NEW.quote_content IS NOT OLD.quote_content OR NEW.speaker_content IS NOT OLD.speaker_content
      OR NEW.doc_version IS NOT OLD.doc_version OR NEW.read_by IS NOT OLD.read_by OR NEW.created_at IS NOT OLD.created_at
    BEGIN SELECT RAISE(ABORT, 'a meeting finding is never rewritten (only hidden or put back)'); END;
  `)
}
