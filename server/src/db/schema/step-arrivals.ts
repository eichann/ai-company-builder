import type Database from 'better-sqlite3'

/**
 * What arrived from outside for a business plugin's step (services/plugins/step-arrivals.ts). New tables only, so an
 * older server ignores them. Part of the one schema run by db/index.ts.
 */
export const stepArrivalSchema = `
    -- One row per arrival × plugin step: the same arrival never starts a step twice. What it says stays where it was kept
    -- (kind 'outside': outside_events); nothing of it is written here. record_id: the one record it is about, once there is
    -- exactly one. The run it started is an ai_runs row (subject_kind 'step-arrival', this id): whether it runs now is asked
    -- there. kind and reason have no CHECK: later words are added, and a row with one an older build does not know is left alone.
    CREATE TABLE IF NOT EXISTS step_arrivals (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      step TEXT NOT NULL,
      kind TEXT NOT NULL,
      source_id TEXT NOT NULL,
      record_id TEXT,
      occurred_at TEXT NOT NULL,
      received_at TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'done', 'stopped')),
      reason TEXT,
      ended_at TEXT,
      CHECK ((state = 'waiting') = (ended_at IS NULL)),
      CHECK ((state = 'stopped') = (reason IS NOT NULL)),
      PRIMARY KEY (company_id, id),
      UNIQUE (company_id, plugin_id, step, kind, source_id)
    );
    CREATE INDEX IF NOT EXISTS idx_step_arrivals_waiting ON step_arrivals(company_id, plugin_id, step, received_at) WHERE state = 'waiting';
    CREATE INDEX IF NOT EXISTS idx_step_arrivals_record ON step_arrivals(company_id, record_id) WHERE record_id IS NOT NULL;

    -- One answer to one send starts a step once, however many times the mailbox is read again under another pointer
    -- (services/plugins/step-reply.ts: the send's id and the answer's Message-ID, never words or an address).
    -- arrival_id says which row took it first; the rows from before this table are carried over by the migration below.
    CREATE TABLE IF NOT EXISTS step_arrival_replies (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      send_id TEXT NOT NULL,
      message_id TEXT NOT NULL,
      arrival_id TEXT NOT NULL,
      PRIMARY KEY (company_id, send_id, message_id),
      FOREIGN KEY (company_id, arrival_id) REFERENCES step_arrivals(company_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_step_arrival_replies_arrival ON step_arrival_replies(company_id, arrival_id);
    -- What is over is over: a row ends once and is never another arrival's.
    CREATE TRIGGER IF NOT EXISTS step_arrivals_end_once BEFORE UPDATE ON step_arrivals
    WHEN OLD.state <> 'waiting' OR NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.plugin_id IS NOT OLD.plugin_id
      OR NEW.step IS NOT OLD.step OR NEW.kind IS NOT OLD.kind OR NEW.source_id IS NOT OLD.source_id
      OR NEW.occurred_at IS NOT OLD.occurred_at OR NEW.received_at IS NOT OLD.received_at
    BEGIN SELECT RAISE(ABORT, 'an arrival of a step ends once'); END;
`

/**
 * The answers taken before there was a row of their send and Message-ID, carried over. Ids only; a duplicate keeps
 * every arrival row as it was (the first marks the answer, so nothing is lost and nothing new starts twice). Idempotent.
 */
export function migrateStepArrivalReplies(conn: Database.Database): void {
  conn.exec(`
    INSERT OR IGNORE INTO step_arrival_replies (company_id, send_id, message_id, arrival_id)
    SELECT company_id, json_extract(source_id, '$[0]'), json_extract(source_id, '$[2]'), id FROM step_arrivals
    WHERE kind = 'mail_reply' AND json_valid(source_id) AND json_type(source_id) = 'array' AND json_array_length(source_id) = 3
      AND json_type(source_id, '$[0]') = 'text' AND json_type(source_id, '$[1]') = 'text' AND json_type(source_id, '$[2]') = 'text'
      AND json_extract(source_id, '$[0]') <> '' AND json_extract(source_id, '$[2]') <> ''
    ORDER BY received_at, occurred_at, id
  `)
}
