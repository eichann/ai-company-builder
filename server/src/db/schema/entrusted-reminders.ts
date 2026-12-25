import type Database from 'better-sqlite3'

/**
 * 任せた催促 (services/mail/entrusted-reminders.ts). Part of the one schema run by db/index.ts initDatabase. The words of a
 * state or a reason have no CHECK (SQLite cannot change one without rebuilding the table): the triggers below hold the
 * ways a round may go, and they are replaced on every start.
 */
export const entrustedReminderSchema = `
    -- One press of the member: content is all they were shown (canonical JSON: title, people, times, texts) and
    -- content_hash its fingerprint; never rewritten, only cleared after the end, with
    -- subject and end_said. press_id: the app's id of that press,
    -- kept for good, so the same press arriving again makes nothing. subject: what is looked at outside, set once. end_said: how the business called the end.
    -- look_*: the newest look and whether its one answer was taken. At most one in force per record.
    CREATE TABLE IF NOT EXISTS entrusted_reminders (
      id TEXT PRIMARY KEY,
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      press_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      content TEXT,
      content_hash TEXT NOT NULL CHECK (content_hash GLOB 'sha256:*' AND length(content_hash) = 71),
      round_count INTEGER NOT NULL CHECK (round_count >= 1),
      subject TEXT,
      entrusted_at TEXT NOT NULL,
      look_id TEXT,
      look_started_at TEXT,
      look_answered INTEGER NOT NULL DEFAULT 0,
      ended_at TEXT,
      end_reason TEXT,
      end_said TEXT,
      content_cleared_at TEXT,
      UNIQUE (company_id, user_id, press_id),
      CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
      CHECK ((look_id IS NULL) = (look_started_at IS NULL)),
      CHECK ((content IS NULL) = (content_cleared_at IS NOT NULL)),
      CHECK (content IS NOT NULL OR ended_at IS NOT NULL)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_entrusted_reminders_live ON entrusted_reminders(company_id, record_id) WHERE ended_at IS NULL;

    -- Each round: when it may leave, and what became of it. One row is one right to send, taken once
    -- (waiting -> sending) by one look, to one member. sending -> sent | not_sent | unknown; waiting -> skipped.
    CREATE TABLE IF NOT EXISTS entrusted_reminder_rounds (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      reminder_id TEXT NOT NULL REFERENCES entrusted_reminders(id) ON DELETE CASCADE,
      round INTEGER NOT NULL,
      from_at TEXT NOT NULL,
      until_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting',
      reason TEXT,
      to_user TEXT,
      look_id TEXT,
      claimed_at TEXT,
      settled_at TEXT,
      sent_ref TEXT,
      PRIMARY KEY (company_id, reminder_id, round)
    );
`

export function migrateEntrustedReminders(conn: Database.Database): void {
  conn.transaction(() => {
    conn.exec(`
      DROP TRIGGER IF EXISTS entrusted_reminders_fixed;
      CREATE TRIGGER entrusted_reminders_fixed BEFORE UPDATE ON entrusted_reminders
      WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.user_id IS NOT OLD.user_id OR NEW.press_id IS NOT OLD.press_id
        OR NEW.record_id IS NOT OLD.record_id OR NEW.content_hash IS NOT OLD.content_hash OR NEW.round_count IS NOT OLD.round_count
        OR NEW.entrusted_at IS NOT OLD.entrusted_at
        OR (NEW.content IS NOT OLD.content AND NEW.content IS NOT NULL)
        OR (NEW.subject IS NOT OLD.subject AND (OLD.subject IS NOT NULL OR OLD.ended_at IS NOT NULL) AND NOT (NEW.subject IS NULL AND NEW.content IS NULL))
        OR (OLD.ended_at IS NOT NULL AND (NEW.ended_at IS NOT OLD.ended_at OR NEW.end_reason IS NOT OLD.end_reason
          OR (NEW.end_said IS NOT OLD.end_said AND NOT (NEW.end_said IS NULL AND NEW.content IS NULL)) OR NEW.look_id IS NOT OLD.look_id))
      BEGIN SELECT RAISE(ABORT, 'an entrusted reminder is never rewritten (only ended, once)'); END;

      -- Not a word about the state it is made in: a company put back from its archive brings rounds that were sent.
      DROP TRIGGER IF EXISTS entrusted_reminder_rounds_made;
      CREATE TRIGGER entrusted_reminder_rounds_made BEFORE INSERT ON entrusted_reminder_rounds
      WHEN NOT EXISTS (SELECT 1 FROM entrusted_reminders r
        WHERE r.id = NEW.reminder_id AND r.company_id = NEW.company_id AND NEW.round BETWEEN 1 AND r.round_count)
      BEGIN SELECT RAISE(ABORT, 'a round belongs to a reminder of its own company, within the rounds that were shown'); END;

      DROP TRIGGER IF EXISTS entrusted_reminder_rounds_way;
      CREATE TRIGGER entrusted_reminder_rounds_way BEFORE UPDATE ON entrusted_reminder_rounds
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.reminder_id IS NOT OLD.reminder_id OR NEW.round IS NOT OLD.round
        OR NEW.from_at IS NOT OLD.from_at OR NEW.until_at IS NOT OLD.until_at
        OR OLD.state NOT IN ('waiting', 'sending')
        OR (OLD.state = 'waiting' AND NEW.state NOT IN ('waiting', 'sending', 'skipped'))
        OR (OLD.state = 'sending' AND NEW.state NOT IN ('sent', 'not_sent', 'unknown'))
        OR ((NEW.to_user IS NOT OLD.to_user OR NEW.look_id IS NOT OLD.look_id) AND NOT (OLD.state = 'waiting' AND NEW.state = 'sending'))
        OR (NEW.state = 'sending' AND (NEW.to_user IS NULL OR NEW.look_id IS NULL OR NEW.claimed_at IS NULL
          OR NOT EXISTS (SELECT 1 FROM entrusted_reminders r WHERE r.id = NEW.reminder_id AND r.ended_at IS NULL)))
      BEGIN SELECT RAISE(ABORT, 'a round is sent at most once, while its reminder is in force'); END;
    `)
  })()
}
