/**
 * The one vocabulary for "who" (owner review 2026-12-23): the people a rule names, as a list of subjects. An audience
 * (範囲, records.md "Audiences") is written in it today; a type's own readers (the people its person fields hold, the
 * holders of its plugin's roles) are written in it next, and the other "who" rules of the core (`ok_by`, `create_who`,
 * 「この人たちだけ」's list, a stage's `runs_as`) are its next users.
 *
 * - `everyone`  — every member of the company.
 * - `user`      — one member (`id` = their user id).
 * - `group` / `department` — the people in a まとまり of people or a department now.
 * - `role`      — the holders of a business plugin's role now (`id` = the role's name in that plugin).
 * - `field`     — the member a person field **of the record itself** holds now (`id` = the field's name).
 *
 * A subject is **resolved** by whoever stores what it points at (the server in the read gate's own query, the kit in
 * its world): `memberIds` = who it names now. Matching (`subjectsInclude`) is pure and the same for every caller, so
 * the server, the app and the kit apply one copy of it. A subject that names someone only through what it points at
 * (group, department, role, field) and was not resolved names nobody: a caller that forgets to resolve it shows less,
 * never more.
 *
 * Pure: imports nothing outside shared/core.
 */

export const WHO_SUBJECT_TYPES = ['everyone', 'user', 'group', 'department', 'role', 'field'] as const
export type WhoSubjectType = typeof WHO_SUBJECT_TYPES[number]

/** One subject as it is written or stored. `id` is '' for `everyone`. */
export interface WhoSubject {
  type: WhoSubjectType
  id: string
}

/** …as read with what it points at: who it names now (absent for `everyone` and `user`, which need nothing). */
export interface ResolvedWhoSubject extends WhoSubject {
  memberIds?: readonly string[]
}

/** Subjects that name people only through something stored elsewhere (resolved by the caller). */
const RESOLVED_TYPES: readonly WhoSubjectType[] = ['group', 'department', 'role', 'field']

/** Does this list of subjects name the user? An empty list names nobody. */
export function subjectsInclude(subjects: readonly ResolvedWhoSubject[], userId: string): boolean {
  return subjects.some(s => s.type === 'everyone'
    || (s.type === 'user' && s.id === userId)
    || (RESOLVED_TYPES.includes(s.type) && (s.memberIds ?? []).includes(userId)))
}

/** Everyone the subjects name now (`everyone` is not expanded: the caller knows the company's members). */
export function subjectUserIds(subjects: readonly ResolvedWhoSubject[]): string[] {
  return [...new Set(subjects.flatMap(s => (s.type === 'user' ? [s.id] : RESOLVED_TYPES.includes(s.type) ? [...(s.memberIds ?? [])] : [])))]
}

/** Is it one of the vocabulary's types? */
export const isWhoSubjectType = (v: unknown): v is WhoSubjectType => typeof v === 'string' && (WHO_SUBJECT_TYPES as readonly string[]).includes(v)

/**
 * An action's `who` words (record-types.ts) said in this vocabulary, as far as they name people: `anyone` → everyone,
 * `role:<name>` → role, a person field's name → field. The built-in roles (`admin`, `dept_manager`, `ai`) are not
 * subjects of a list and are left out. For checks that ask "who may change this" in the same words as "who reads it".
 */
export function whoWordsAsSubjects(words: readonly string[], personFields: ReadonlySet<string>): WhoSubject[] {
  return words.flatMap((w): WhoSubject[] => {
    if (w === 'anyone') return [{ type: 'everyone', id: '' }]
    if (w.startsWith('role:')) return [{ type: 'role', id: w.slice('role:'.length) }]
    if (personFields.has(w)) return [{ type: 'field', id: w }]
    return []
  })
}
