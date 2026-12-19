/**
 * Puts 「みらい学舎」's old 受講生 records into a company the way people would have made them: an
 * ordinary create (the body of `POST /records/item`) by the row's maker, then the old type's
 * actions (休学・復学・修了・担当を替える) by the people allowed them, so the ledger holds the
 * history too (design 2026-12-12 §1-2).
 *
 * The company itself (members, departments, the private folder and its readers, the type
 * definition) is the caller's: a unit test inserts it, a later tool may make it through the API.
 * `EduSeedTarget` is all this needs, so the same seeding runs on the engine in a test or on a
 * server copy.
 */
import { COURSE_LABELS } from './types'
import { EDU_PEOPLE, EDU_STUDENTS, type EduPersonKey, type EduStudentRow } from './students'

export const EDU_STUDENT_TYPE_NAME = 'edu_student'

export interface EduSeedTarget {
  /** Make a record as `userId` (an ACB member id) with a `POST /records/item` body; its id. */
  create(userId: string, body: Record<string, unknown>): Promise<string>
  /** Run an action as `userId` with a `POST …/actions/:action` body. */
  act(userId: string, recordId: string, action: string, body: { expectedVersion: number; args?: Record<string, unknown> }): Promise<void>
}

const uid = (k: EduPersonKey) => EDU_PEOPLE[k].id

/** The create body of one old record. */
export function eduCreateBody(row: EduStudentRow): Record<string, unknown> {
  const place = 'folder' in row.place ? { folder: row.place.folder }
    : 'personal' in row.place ? { personal: true }
      : { members: row.place.members.map(uid) }
  return {
    type: EDU_STUDENT_TYPE_NAME,
    title: row.name,
    summary: `${COURSE_LABELS[row.course]}（${row.startedOn}〜）`,
    ...place,
    fields: {
      email: row.email,
      course: row.course,
      started_on: row.startedOn,
      payment: row.payment,
      ...(row.corporateName ? { corporate_name: row.corporateName } : {}),
      coach: uid(row.coach),
      ...(row.memo ? { memo: row.memo } : {}),
    },
  }
}

/** Seed every old record in order; the record id of each row's `key`. */
export async function seedEduStudents(target: EduSeedTarget, rows: readonly EduStudentRow[] = EDU_STUDENTS): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  for (const row of rows) {
    const id = await target.create(uid(row.by), eduCreateBody(row))
    let version = 1
    for (const step of row.steps) {
      await target.act(uid(step.by), id, step.action, {
        expectedVersion: version,
        ...(step.action === 'change_coach' ? { args: { coach: uid(step.coach) } } : {}),
      })
      version++
    }
    ids.set(row.key, id)
  }
  return ids
}
