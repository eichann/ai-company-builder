import type Database from 'better-sqlite3'
import { RUN_QUESTION_MOVES, RUN_QUESTION_STATES, RUN_WAIT_STATES } from '../../../shared/core/run-questions'

const list = (values: readonly string[]) => values.map(v => `'${v}'`).join(', ')
/** `RUN_QUESTION_MOVES` as SQL over a trigger's rows. */
const moves = RUN_QUESTION_STATES.filter(s => RUN_QUESTION_MOVES[s].length > 0)
  .map(s => `(OLD.state = '${s}' AND NEW.state IN (${list(RUN_QUESTION_MOVES[s])}))`).join(' OR ')

/**
 * 「人に聞いて続ける」: a run that waits (services/run-waits.ts), and the question it waits for
 * (services/run-questions.ts). New tables only, so an older server ignores them. How long a text may be is the service's
 * (`plainWords`), not written here: a table keeps the check it was made with. Part of the one schema run by db/index.ts.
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
      so_far TEXT,
      created_at TEXT NOT NULL,
      ended_at TEXT,
      CHECK ((state = 'waiting') = (ended_at IS NULL)),
      PRIMARY KEY (company_id, id),
      FOREIGN KEY (company_id, run_id) REFERENCES ai_runs(company_id, id) ON DELETE CASCADE
    );
    -- One work waits for one thing at a time.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_run_waits_waiting ON run_waits(company_id, record_id) WHERE state = 'waiting';
    CREATE INDEX IF NOT EXISTS idx_run_waits_run ON run_waits(company_id, run_id, created_at);

    -- One question of a run: to a member (asked_to), to someone who does not use ACB (asked_name; '' once erased), or
    -- to nobody (neither: its person finds out). answered_by: who put the answer in; heard: they say it is what the one
    -- asked told them. pressed_by: who read it and sent it: none goes
    -- without one. nth: a wait's questions in order (its person asked another): the last is the one it waits for. No due date, assignee or approval: a question carries no such thing.
    -- remind: ACB reminds the one asked (its person was shown so when they sent it, and has not stopped it). reminded: how
    -- often it has, one more once its person was told that no answer came. reminded_at: when the one asked was last reminded.
    CREATE TABLE IF NOT EXISTS run_questions (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      wait_id TEXT NOT NULL,
      asked_by TEXT NOT NULL,
      asked_to TEXT,
      asked_name TEXT,
      state TEXT NOT NULL CHECK (state IN (${list(RUN_QUESTION_STATES)})),
      question TEXT,
      answer TEXT,
      answered_by TEXT,
      heard INTEGER NOT NULL DEFAULT 0 CHECK (heard IN (0, 1)),
      pressed_by TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      answered_at TEXT,
      nth INTEGER NOT NULL DEFAULT 1,
      remind INTEGER NOT NULL DEFAULT 0,
      reminded INTEGER NOT NULL DEFAULT 0,
      reminded_at TEXT,
      CHECK (asked_to IS NULL OR asked_name IS NULL),
      CHECK (asked_to <> asked_by),
      CHECK (heard = 0 OR (state = 'answered' AND answered_by IS NOT asked_to AND COALESCE(asked_to, asked_name) IS NOT NULL)),
      CHECK (state <> 'answered' OR (answered_by IS NOT NULL AND answered_at IS NOT NULL)),
      CHECK (state = 'answered' OR answer IS NULL),
      CHECK (state NOT IN ('open', 'unknown', 'not_mine') OR (asked_to IS NOT NULL AND sent_at IS NOT NULL AND pressed_by IS NOT NULL)),
      PRIMARY KEY (company_id, id),
      FOREIGN KEY (company_id, wait_id) REFERENCES run_waits(company_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_run_questions_to ON run_questions(company_id, asked_to, state);
`

/**
 * A wait ends once; a question goes only forward and is never another question. The triggers are made anew at every start: they are written from the code's own table (`moves`).
 * A wait had one question before `nth`: its index is made anew too, under the same name, so an earlier server put back
 * finds one there and does not make its own, which several questions of a wait would refuse.
 */
export function migrateRunQuestions(conn: Database.Database): void {
  const columns = (conn.pragma('table_info(run_questions)') as Array<{ name: string }>).map(c => c.name)
  if (!columns.includes('nth')) conn.exec('ALTER TABLE run_questions ADD COLUMN nth INTEGER NOT NULL DEFAULT 1')
  // A question sent before there were reminders has none: its person was not told of any.
  for (const [name, type] of [['remind', 'INTEGER NOT NULL DEFAULT 0'], ['reminded', 'INTEGER NOT NULL DEFAULT 0'], ['reminded_at', 'TEXT']]) {
    if (!columns.includes(name)) conn.exec(`ALTER TABLE run_questions ADD COLUMN ${name} ${type}`)
  }
  conn.exec(`
    DROP INDEX IF EXISTS idx_run_questions_wait;
    CREATE UNIQUE INDEX idx_run_questions_wait ON run_questions(company_id, wait_id, nth);
    DROP TRIGGER IF EXISTS run_waits_ends_once;
    CREATE TRIGGER run_waits_ends_once BEFORE UPDATE ON run_waits
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.record_id IS NOT OLD.record_id OR NEW.run_id IS NOT OLD.run_id
      OR NEW.generation IS NOT OLD.generation OR NEW.user_id IS NOT OLD.user_id
      OR (NEW.state IS NOT OLD.state AND OLD.state <> 'waiting')
      OR (NEW.so_far IS NOT OLD.so_far AND NEW.so_far IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'a wait of a run ends once'); END;
    DROP TRIGGER IF EXISTS run_questions_forward;
    CREATE TRIGGER run_questions_forward BEFORE UPDATE ON run_questions
    WHEN NEW.id IS NOT OLD.id OR NEW.company_id IS NOT OLD.company_id OR NEW.wait_id IS NOT OLD.wait_id
      OR NEW.asked_by IS NOT OLD.asked_by OR NEW.asked_to IS NOT OLD.asked_to OR NEW.nth IS NOT OLD.nth
      OR (NEW.asked_name IS NOT OLD.asked_name AND (OLD.asked_name IS NULL OR NEW.asked_name IS NOT ''))
      OR (OLD.state = 'answered' AND (NEW.answered_by IS NOT OLD.answered_by OR NEW.heard IS NOT OLD.heard))
      OR (NEW.state IS NOT OLD.state AND NOT (${moves}))
      OR (NEW.question IS NOT OLD.question AND NEW.question IS NOT NULL)
      OR (OLD.state = 'answered' AND NEW.answer IS NOT OLD.answer AND NEW.answer IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'a question of a run is never rewritten and only goes forward'); END;
  `)
}
