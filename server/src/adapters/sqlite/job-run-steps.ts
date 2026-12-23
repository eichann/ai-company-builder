/** SQLite storage of a job run's confirmed steps (ports/job-run-steps.ts, db/schema/job-run-steps.ts). */
import type Database from 'better-sqlite3'
import type { JobRunStepRepository, JobRunStepRow } from '../../ports/job-run-steps'

type DbRow = { company_id: string; occurrence_id: string; step_key: string; note: string; run_id: string; generation: number; created_at: string }

export function sqliteJobRunSteps(conn: Database.Database): JobRunStepRepository {
  return {
    insert(row) {
      // The key's uniqueness says "already confirmed" (false); any other constraint is a bug and throws.
      return conn.prepare(`INSERT INTO ai_job_run_steps (company_id, occurrence_id, step_key, note, run_id, generation, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (company_id, occurrence_id, step_key) DO NOTHING`)
        .run(row.companyId, row.occurrenceId, row.key, row.note, row.runId, row.generation, row.createdAt).changes === 1
    },
    ofOccurrence(companyId, occurrenceId) {
      return (conn.prepare(`SELECT company_id, occurrence_id, step_key, note, run_id, generation, created_at FROM ai_job_run_steps
        WHERE company_id = ? AND occurrence_id = ? ORDER BY created_at, rowid`).all(companyId, occurrenceId) as DbRow[])
        .map((r): JobRunStepRow => ({ companyId: r.company_id, occurrenceId: r.occurrence_id, key: r.step_key, note: r.note, runId: r.run_id, generation: r.generation, createdAt: r.created_at }))
    },
  }
}
