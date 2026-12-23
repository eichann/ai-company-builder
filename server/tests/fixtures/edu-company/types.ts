/**
 * The fictional education company's types (type migration stage C, design 2026-12-12 §1-1): the
 * old 受講生 type that holds everything in one record, and the three types it is split into
 * (人物・受講契約・在籍). Every one is stored on the server (`storage: server`): a company type
 * left to the default would be a file type, which Git could change past a 見るだけ old type.
 *
 * Owner decisions 2026-12-12 (§6): the coach is a field of the 在籍 (changing it is an action, so
 * the ledger keeps who and when); a return from leave continues the same 在籍 (休学中 → 在籍中);
 * the payment status is not carried over (the old record keeps it, read only).
 *
 * The target types are a starting point for the conversion (stage C step 5); that step may
 * change them before they are put in a company. No money field anywhere (`money: true` unused).
 */

/** Courses of the fictional school (the same options in the old and the new types). */
export const COURSES = ['web', 'data', 'design', 'ai'] as const
export type Course = typeof COURSES[number]
export const COURSE_LABELS: Record<Course, string> = { web: 'Webアプリ開発', data: 'データ分析', design: 'UIデザイン', ai: 'AI活用' }

const courseField = `course: { label: 講座, kind: choice, source: server, options: [${COURSES.join(', ')}], option_labels: { ${COURSES.map(c => `${c}: ${COURSE_LABELS[c]}`).join(', ')} } }`

/** 受講生（旧）: everything on one record — the person, what was bought, the enrolment, the payment. */
export const EDU_STUDENT_TYPE = `---
label: 受講生
version: 1
storage: server
fields:
  email: { label: メール, kind: text, source: server }
  ${courseField}
  started_on: { label: 開始日, kind: date, source: server }
  payment: { label: 支払い, kind: choice, source: server, options: [unpaid, paid, corporate], option_labels: { unpaid: 未払い, paid: 済み, corporate: 法人払い } }
  corporate_name: { label: 法人名, kind: text, source: server }
  coach: { label: 担当コーチ, kind: person, source: server }
  memo: { label: メモ, kind: long_text, source: server }
states: [enrolled, on_leave, completed]
state_labels: { enrolled: 在籍中, on_leave: 休学中, completed: 修了 }
initial: enrolled
final: [completed]
actions:
  take_leave: { label: 休学にする, from: [enrolled], to: on_leave, who: [coach, admin, dept_manager] }
  return_from_leave: { label: 復学にする, from: [on_leave], to: enrolled, who: [coach, admin, dept_manager] }
  complete: { label: 修了にする, from: [enrolled], to: completed, who: [coach, admin, dept_manager] }
  change_coach: { label: 担当を替える, from: [enrolled, on_leave], to: null, who: [admin, dept_manager], args: { coach: person } }
---
受講生の記録（移行の前の形）。
`

/** 人物: a person across the company's work; the least that tells people apart. Not in 名寄せ. */
export const EDU_PERSON_TYPE = `---
label: 人物
version: 1
storage: server
fields:
  email: { label: メール, kind: text, source: server }
states: []
---
`

/** 受講契約: who bought which course, apart from who takes it (one company contract, many people). */
export const EDU_CONTRACT_TYPE = `---
label: 受講契約
version: 1
storage: server
fields:
  ${courseField}
  party_kind: { label: 契約した側, kind: choice, source: server, options: [self, corporate], option_labels: { self: 本人, corporate: 法人 } }
  corporate_name: { label: 法人名, kind: text, source: server }
  contracted_on: { label: 契約日, kind: date, source: server }
links:
  learners: { label: 受ける人, target: edu_person, cardinality: many, inverse: contracts }
states: [active, ended]
state_labels: { active: 有効, ended: 終了 }
initial: active
final: [ended]
actions:
  end: { label: 終了にする, from: [active], to: ended, who: [admin, dept_manager] }
---
`

/** 在籍: who is in which course since when, with which coach. */
export const EDU_ENROLLMENT_TYPE = `---
label: 在籍
version: 1
storage: server
fields:
  ${courseField}
  started_on: { label: 開始日, kind: date, source: server }
  coach: { label: 担当コーチ, kind: person, source: server }
links:
  person: { label: 人物, target: edu_person, cardinality: one, inverse: enrollments }
  contract: { label: 受講契約, target: edu_contract, cardinality: one, inverse: enrollments }
states: [enrolled, on_leave, completed, withdrawn]
state_labels: { enrolled: 在籍中, on_leave: 休学中, completed: 修了, withdrawn: 退学 }
initial: enrolled
final: [completed, withdrawn]
actions:
  take_leave: { label: 休学にする, from: [enrolled], to: on_leave, who: [coach, admin, dept_manager] }
  return_from_leave: { label: 復学にする, from: [on_leave], to: enrolled, who: [coach, admin, dept_manager] }
  complete: { label: 修了にする, from: [enrolled], to: completed, who: [coach, admin, dept_manager] }
  withdraw: { label: 退学にする, from: [enrolled, on_leave], to: withdrawn, who: [admin, dept_manager] }
  change_coach: { label: 担当を替える, from: [enrolled, on_leave], to: null, who: [admin, dept_manager], args: { coach: person } }
---
`

/** The type files as `.acb/types/<name>.md` would hold them. */
export const EDU_OLD_TYPES = { edu_student: EDU_STUDENT_TYPE } as const
export const EDU_NEW_TYPES = { edu_person: EDU_PERSON_TYPE, edu_contract: EDU_CONTRACT_TYPE, edu_enrollment: EDU_ENROLLMENT_TYPE } as const
