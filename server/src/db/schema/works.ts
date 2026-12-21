import type Database from 'better-sqlite3'
/**
 * 「任せた仕事」 (shared/core/works.ts): one row per work, the one place the task lives. Part of the one schema run by
 * db/index.ts initDatabase. Additive only: a new table, nothing else changed. Behind ports/works.ts.
 *
 * The member's own words (title, goal, done condition) are kept here and shown only to the requester and the checker;
 * they are never logged. `inputs` is a JSON array of folder paths (each the requester's to read when it was handed).
 */
const FINAL = "('done', 'stopped', 'dropped')"

/**
 * A work's turns (クラウド実行 付録F 「計算は使い捨て、会話は続く」): the member's follow-ups (［続けて頼む］) and what each turn
 * made, in order — the conversation as ACB keeps it (the AI's own record of it is the member's runner's, never here). Turn 1
 * is the work's own request (`request` null: its goal); a row is written when a turn is asked (a follow-up) or answered (the
 * cloud's result). One row per (work, turn); a turn's request never changes, and an answered turn is never answered again.
 */
const workTurnSchema = `
    CREATE TABLE IF NOT EXISTS ai_work_turns (
      company_id TEXT NOT NULL,
      work_id TEXT NOT NULL,
      turn INTEGER NOT NULL CHECK (turn BETWEEN 1 AND 10),
      request TEXT CHECK (request IS NULL OR length(request) BETWEEN 1 AND 1000),
      result TEXT CHECK (result IS NULL OR length(result) BETWEEN 1 AND 8000),
      -- How the answer was made: the same conversation carried on, or read again from the start (a turn after the first).
      continuity TEXT CHECK (continuity IS NULL OR continuity IN ('memory', 'fresh')),
      -- The runner's attempt ACB took for this turn (opaque): the next turn's runner carries on only that attempt's record.
      attempt TEXT CHECK (attempt IS NULL OR (length(attempt) BETWEEN 8 AND 64 AND attempt NOT GLOB '*[^A-Za-z0-9_-]*')),
      asked_at TEXT NOT NULL,
      answered_at TEXT,
      PRIMARY KEY (company_id, work_id, turn),
      FOREIGN KEY (company_id, work_id) REFERENCES ai_works(company_id, id) ON DELETE CASCADE,
      CHECK ((turn = 1) = (request IS NULL))
    );
    CREATE TRIGGER IF NOT EXISTS ai_work_turns_fixed BEFORE UPDATE ON ai_work_turns
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.work_id IS NOT OLD.work_id OR NEW.turn IS NOT OLD.turn
        OR NEW.request IS NOT OLD.request OR NEW.asked_at IS NOT OLD.asked_at OR OLD.answered_at IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'ai_work_turns: a turn asked or answered never changes'); END;
`

export const workSchema = `
    CREATE TABLE IF NOT EXISTS ai_works (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL CHECK (id GLOB 'wk_[0-9a-f]*' AND length(id) = 35),
      -- Whose work it is: the member it acts for (never changes).
      user_id TEXT NOT NULL,
      title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
      goal TEXT NOT NULL CHECK (length(goal) BETWEEN 1 AND 2000),
      inputs TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(inputs) AND json_type(inputs) = 'array'),
      done_when TEXT NOT NULL CHECK (length(done_when) BETWEEN 1 AND 1000),
      due TEXT CHECK (due IS NULL OR due GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
      checker_id TEXT NOT NULL,
      place TEXT NOT NULL CHECK (place IN ('auto', 'pc', 'cloud')),
      kind TEXT NOT NULL CHECK (kind IN ('company', 'this_pc')),
      source TEXT NOT NULL CHECK (source IN ('chat', 'phone')),
      conversation_id TEXT CHECK (conversation_id IS NULL OR length(conversation_id) BETWEEN 1 AND 200),
      -- The press's own id (the chat card's): pressed twice, one work.
      ref TEXT CHECK (ref IS NULL OR length(ref) BETWEEN 1 AND 100),
      state TEXT NOT NULL CHECK (state IN ('draft', 'waiting', 'running', 'check', 'done', 'stopped', 'dropped')),
      -- Who holds it while running, and until when (the PC's or the cloud's lease; the hand-over reads these).
      runner TEXT CHECK (runner IS NULL OR runner IN ('pc', 'cloud')),
      lease_until TEXT,
      -- The hold's own id (one per take, the PC's or the cloud's): only its holder reports, finishes or lets go.
      lease_id TEXT CHECK (lease_id IS NULL OR length(lease_id) BETWEEN 1 AND 64),
      progress_done INTEGER CHECK (progress_done IS NULL OR progress_done >= 0),
      progress_total INTEGER CHECK (progress_total IS NULL OR progress_total >= 0),
      progress_unit TEXT CHECK (progress_unit IS NULL OR length(progress_unit) BETWEEN 1 AND 4),
      progress_step TEXT CHECK (progress_step IS NULL OR length(progress_step) BETWEEN 1 AND 10),
      -- What the cloud made (クラウド実行): plain text for the requester and the checker; never written into the repository.
      result TEXT CHECK (result IS NULL OR length(result) BETWEEN 1 AND 8000),
      -- Which turn it is on (クラウド実行 付録F): 1, then one more for each ［続けて頼む］ (ai_work_turns keeps each).
      turn INTEGER NOT NULL DEFAULT 1 CHECK (turn BETWEEN 1 AND 10),
      -- Moves by one on every change: a press names the version it saw.
      version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (company_id, id)
    );
    CREATE INDEX IF NOT EXISTS idx_ai_works_user ON ai_works(company_id, user_id, state);
    CREATE INDEX IF NOT EXISTS idx_ai_works_checker ON ai_works(company_id, checker_id, state);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_works_ref ON ai_works(company_id, user_id, ref) WHERE ref IS NOT NULL;

    -- Whose it is, what it is for and where it came from never change; a finished work never changes again (a stopped one
    -- is never resumed).
    CREATE TRIGGER IF NOT EXISTS ai_works_fixed BEFORE UPDATE ON ai_works
      WHEN NEW.company_id IS NOT OLD.company_id OR NEW.id IS NOT OLD.id OR NEW.user_id IS NOT OLD.user_id
        OR NEW.source IS NOT OLD.source OR NEW.conversation_id IS NOT OLD.conversation_id OR NEW.ref IS NOT OLD.ref OR NEW.created_at IS NOT OLD.created_at
      BEGIN SELECT RAISE(ABORT, 'ai_works: a fixed column changed'); END;
    CREATE TRIGGER IF NOT EXISTS ai_works_final BEFORE UPDATE ON ai_works
      WHEN OLD.state IN ${FINAL}
      BEGIN SELECT RAISE(ABORT, 'ai_works: a finished work never changes'); END;
${workTurnSchema}`

/** クラウド実行 付録F: which turn a work is on (a column added to a table that may exist already). Idempotent. */
export function migrateWorkTurn(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(ai_works)').all() as Array<{ name: string }>).map(c => c.name))
  if (cols.size > 0 && !cols.has('turn')) conn.exec('ALTER TABLE ai_works ADD COLUMN turn INTEGER NOT NULL DEFAULT 1 CHECK (turn BETWEEN 1 AND 10)')
}

/** クラウド実行: what the cloud made, kept on the work (a column added to a table that may exist already). Idempotent. */
export function migrateWorkResult(conn: Database.Database): void {
  const cols = new Set((conn.prepare('PRAGMA table_info(ai_works)').all() as Array<{ name: string }>).map(c => c.name))
  if (cols.size > 0 && !cols.has('result')) conn.exec('ALTER TABLE ai_works ADD COLUMN result TEXT CHECK (result IS NULL OR length(result) BETWEEN 1 AND 8000)')
}
