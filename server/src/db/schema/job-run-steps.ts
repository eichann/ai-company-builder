/**
 * Confirmed steps of a job run (クラウド実行 Level 2–3, shared/core/cloud-continue.ts): one meeting's note per row, written by
 * the run's holder at its generation, kept per occurrence so that whoever continues the run (the cloud, or the PC again)
 * reads them back instead of doing that meeting again. **A new table only**: an older build never reads it.
 *
 * Invariants the database keeps: one row per occurrence and key (a second write of the same step is the first one); a row
 * never changes (a step, once confirmed, is what the continuation reads); the note is short text (never logged).
 */
export const jobRunStepSchema = `
    CREATE TABLE IF NOT EXISTS ai_job_run_steps (
      company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      occurrence_id TEXT NOT NULL,
      step_key TEXT NOT NULL CHECK (length(step_key) BETWEEN 1 AND 200),
      note TEXT NOT NULL CHECK (length(note) BETWEEN 1 AND 300),
      run_id TEXT NOT NULL,
      generation INTEGER NOT NULL CHECK (generation >= 1),
      created_at TEXT NOT NULL,
      PRIMARY KEY (company_id, occurrence_id, step_key)
    );
    CREATE TRIGGER IF NOT EXISTS ai_job_run_steps_fixed BEFORE UPDATE ON ai_job_run_steps
      BEGIN SELECT RAISE(ABORT, 'ai_job_run_steps: a confirmed step never changes'); END;
`
