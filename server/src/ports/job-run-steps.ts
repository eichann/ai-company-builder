/**
 * Confirmed steps of a job run (クラウド実行 Level 2–3, db/schema/job-run-steps.ts, shared/core/cloud-continue.ts): what a
 * continuation reads back instead of doing that step again. Every statement names its company.
 */
export interface JobRunStepRow {
  companyId: string
  occurrenceId: string
  key: string
  note: string
  runId: string
  generation: number
  createdAt: string
}

export interface JobRunStepRepository {
  /** Keep a step; false when the occurrence already has one with this key (the first one stays). */
  insert(row: JobRunStepRow): boolean
  /** The occurrence's steps, oldest first. */
  ofOccurrence(companyId: string, occurrenceId: string): JobRunStepRow[]
}
