/**
 * A scheduled job's record (schema 7, きっかけ ③a): at its time the server makes one record of a business plugin's type, as the
 * job's responsible person — the record engine's own create, so exactly what they could make themselves now (the place they
 * read, the type they see, records on, the type's rules), and only while the type's plugin runs. They are its assignee, so a
 * step that starts in its first state comes to them the usual way. The ledger keeps the run (never an event) and says the job
 * made it. Called inside the occurrence's transaction (job-occurrences.ts): nothing here awaits.
 */
import { JOB_ACTOR } from '../../shared/core/jobs'

/** What the ledger says of a record a scheduled job made (the person reads it under the record's history). */
export const JOB_RECORD_NOTE = '定期の仕事で作りました'

/** What a schema 7 occurrence makes (きっかけ ③a): `id` from the occurrence, so a second try never makes a second one. */
export interface RecordForRun {
  userId: string
  type: string
  folder: string
  title: string
  due: string | null
  id: string
  runId: string
}

export interface JobRecordDeps<M> {
  /** The member as their membership says now (their role); null when they are no longer one. */
  memberOf: (companyId: string, userId: string) => M | null
  /** The type is a business plugin's that runs now (plugins.ts `typeRunning`). */
  typeRunning: (companyId: string, type: string) => boolean
  /** The record engine's create (record-engine/create.ts), with the run it is made in. */
  create: (member: M, actor: { kind: 'human'; source: string }, body: unknown, chosen: { id: string; run: { id: string; note: string } })
    => { ok: true; value: { record: { id: string } } } | { ok: false }
}

export function createJobRecordMaker<M>(deps: JobRecordDeps<M>) {
  return (companyId: string, made: RecordForRun): { ok: true; recordId: string } | { ok: false } => {
    const member = deps.memberOf(companyId, made.userId)
    if (member === null || !deps.typeRunning(companyId, made.type)) return { ok: false }
    const created = deps.create(member, { kind: 'human', source: JOB_ACTOR.source }, {
      type: made.type, title: made.title, folder: made.folder,
      fields: { assignee: made.userId, ...(made.due !== null ? { due: made.due } : {}) },
    }, { id: made.id, run: { id: made.runId, note: JOB_RECORD_NOTE } })
    return created.ok ? { ok: true, recordId: created.value.record.id } : { ok: false }
  }
}
