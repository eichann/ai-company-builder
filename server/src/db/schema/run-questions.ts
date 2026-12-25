import type Database from 'better-sqlite3'
import { RUN_ANSWER_MAX, RUN_QUESTION_MAX, RUN_QUESTION_MOVES, RUN_QUESTION_STATES, RUN_SO_FAR_MAX, RUN_WAIT_STATES } from '../../../shared/core/run-questions'

const list = (values: readonly string[]) => values.map(v => `'${v}'`).join(', ')
/** `RUN_QUESTION_MOVES` as SQL over a trigger's rows. */
const moves = RUN_QUESTION_STATES.filter(s => RUN_QUESTION_MOVES[s].length > 0)
  .map(s => `(OLD.state = '${s}' AND NEW.state IN (${list(RUN_QUESTION_MOVES[s])}))`).join(' OR ')

/**
 * 「人に聞いて続ける」: a run that waits (services/run-waits.ts), what it read until then, and the question it waits for
 * (services/run-questions.ts). New tables only, so an older server ignores them. Part of the one schema run by db/index.ts.
 */
export const runQuestionSchema = `
    -- A run's turn that ended to wait. It says nothing of what it waits for: that names the wait, never the other way
    -- round. generation: the run's when it stopped (another one = the run went on without it). user_id: the member the
    -- run was for. so_far: what the AI had done until then (null once erased).
    CREATE TABLE IF NOT EXISTS run_waits (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN (${list(RUN_WAIT_STATES)})),
      so_far TEXT CHECK (so_far IS NULL OR length(so_far) <= ${RUN_SO_FAR_MAX}),
      created_at TEXT NOT NULL,
      ended_at TEXT,
      CHECK ((state = 'waiting') = (ended_at IS NULL)),
      PRIMARY KEY (company_id, id),
      FOREIGN KEY (company_id, run_id) REFERENCES ai_runs(company_id, id) ON DELETE CASCADE
    );
    -- One work waits for one thing at a time.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_run_waits_waiting ON run_waits(company_id, record_id) WHERE state = 'waiting';
    CREATE INDEX IF NOT EXISTS idx_run_waits_run ON run_waits(company_id, run_id, created_at);

    -- What a run that may ask read (shared/core/run-reads.ts). known = 1 while the server can name every record it was
    -- shown, up to its claim of this generation; it only ever goes to 0. said: the app said, for this generation, that
    -- nothing was read elsewhere. No row (a run from an older server): not known.
    CREATE TABLE IF NOT EXISTS run_reading (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      known INTEGER NOT NULL CHECK (known IN (0, 1)),
      said INTEGER NOT NULL DEFAULT 0 CHECK (said IN (0, 1)),
      PRIMARY KEY (company_id, run_id),
      FOREIGN KEY (company_id, run_id) REFERENCES ai_runs(company_id, id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS run_opened_records (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      PRIMARY KEY (company_id, run_id, record_id),
      FOREIGN KEY (company_id, run_id) REFERENCES run_reading(company_id, run_id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_run_opened_records_record ON run_opened_records(company_id, record_id);

    -- One question of a run to one colleague. pressed_by: its person sent it with a press (null: it went by itself,
    -- everything read known and theirs to read). No due date, assignee or approval: a question carries no such thing.
    CREATE TABLE IF NOT EXISTS run_questions (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      wait_id TEXT NOT NULL,
      asked_by TEXT NOT NULL,
      asked_to TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN (${list(RUN_QUESTION_STATES)})),
      question TEXT CHECK (question IS NULL OR length(question) <= ${RUN_QUESTION_MAX}),
      answer TEXT CHECK (answer IS NULL OR length(answer) <= ${RUN_ANSWER_MAX}),
      answered_by TEXT,
      pressed_by TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      answered_at TEXT,
      CHECK (asked_to <> asked_by),
      CHECK (state <> 'answered' OR (answered_by IS NOT NULL AND answered_at IS NOT NULL)),
      CHECK (state = 'answered' OR answer IS NULL),
      CHECK (state NOT IN ('open', 'unknown', 'not_mine') OR sent_at IS NOT NULL),
      PRIMARY KEY (company_id, id),
      FOREIGN KEY (company_id, wait_id) REFERENCES run_waits(company_id, id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_run_questions_wait ON run_questions(company_id, wait_id);
    CREATE INDEX IF NOT EXISTS idx_run_questions_to ON run_questions(company_id, asked_to, state);
`

/** A wait ends once; what a run read is never known again; a question goes only forward and is never another question. Idempotent. */
export function migrateRunQuestions(conn: Database.Database): void {
  conn.exec(`
    CREATE TRIGGER IF NOT EXISTS run_waits_ends_once BEFORE UPDATE ON run_waits
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.record_id IS NOT OLD.record_id OR NEW.run_id IS NOT OLD.run_id
      OR NEW.generation IS NOT OLD.generation OR NEW.user_id IS NOT OLD.user_id
      OR (NEW.state IS NOT OLD.state AND OLD.state <> 'waiting')
      OR (NEW.so_far IS NOT OLD.so_far AND NEW.so_far IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'a wait of a run ends once'); END;
    CREATE TRIGGER IF NOT EXISTS run_reading_never_known_again BEFORE UPDATE ON run_reading
    WHEN NEW.company_id IS NOT OLD.company_id OR NEW.run_id IS NOT OLD.run_id OR NEW.known > OLD.known OR NEW.generation < OLD.generation
    BEGIN SELECT RAISE(ABORT, 'what a run read is never known again'); END;
    CREATE TRIGGER IF NOT EXISTS run_questions_forward BEFORE UPDATE ON run_questions
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.wait_id IS NOT OLD.wait_id
      OR NEW.asked_by IS NOT OLD.asked_by OR NEW.asked_to IS NOT OLD.asked_to
      OR (NEW.state IS NOT OLD.state AND NOT (${moves}))
      OR (NEW.question IS NOT OLD.question AND NEW.question IS NOT NULL)
      OR (OLD.state = 'answered' AND NEW.answer IS NOT OLD.answer AND NEW.answer IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'a question of a run is never rewritten and only goes forward'); END;
  `)
}
