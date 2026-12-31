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

const SUBJECT_NAME_RE = /^[a-z][a-z0-9_]{0,39}$/
/** At most this many subjects in one written list: a short list of people, not a rule language. */
export const WHO_LIST_MAX = 10

/**
 * A written list of subjects (YAML `- field: sales_rep` / `- role: legal`), each of a type in `allowed`; undefined when
 * absent. Names are checked for shape only: what they point at (a person field, a declared role) is the caller's to
 * check. Problems go to `err`, in Japanese, naming `where`.
 */
export function parseWhoList(raw: unknown, allowed: readonly WhoSubjectType[], where: string, err: (m: string) => void): WhoSubject[] | undefined {
  if (raw === undefined || raw === null) return undefined
  const shape = `${where}は「- ${allowed.join(': 名前」か「- ')}: 名前」の並びで書いてください（${WHO_LIST_MAX} 個まで）`
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > WHO_LIST_MAX) { err(shape); return undefined }
  const out: WhoSubject[] = []
  for (const item of raw) {
    const entries = item && typeof item === 'object' && !Array.isArray(item) ? Object.entries(item as Record<string, unknown>) : []
    const [type, id] = entries.length === 1 ? entries[0] : [undefined, undefined]
    if (!isWhoSubjectType(type) || !allowed.includes(type) || typeof id !== 'string' || !SUBJECT_NAME_RE.test(id)) { err(shape); return undefined }
    if (!out.some(s => s.type === type && s.id === id)) out.push({ type, id })
  }
  return out
}

const sameList = (a: readonly WhoSubject[], b: readonly WhoSubject[]) => {
  const key = (l: readonly WhoSubject[]) => JSON.stringify(l.map(s => `${s.type}:${s.id}`).sort())
  return key(a) === key(b)
}
export { sameList as sameWhoList }

/** What a record type says of who reads it, and the plugin whose roles those are (null: no plugin's). */
export interface TypeReaders { audience?: readonly WhoSubject[]; plugin: string | null | undefined }

/**
 * Are the records of both types always read by the same people? Only when both say **the same roles, in the same order,
 * of one plugin**, and nothing else: whoever holds a role holds it for both, today and after the holders change. A
 * person field never counts, even under the same name: each record holds its own person. The one rule for a record of
 * `child` following a parent whose type names its readers: the server asks it of what is stored, the kit's `check` of
 * what is declared.
 */
export function sameReadersByRole(child: TypeReaders, parent: TypeReaders): boolean {
  return !!child.plugin && child.plugin === parent.plugin && sameRoleList(child.audience ?? [], parent.audience ?? [])
}

/** Two lists of roles and nothing else, the same in the same order (whose roles they are is the caller's to know). */
export function sameRoleList(a: readonly WhoSubject[], b: readonly WhoSubject[]): boolean {
  return a.length > 0 && a.length === b.length && a.every((s, i) => s.type === 'role' && b[i].type === 'role' && s.id === b[i].id)
}

/**
 * The subjects with each `field` resolved against these values of the record (whom each person field holds): what a
 * record's type audience would be once a write puts `values` in. Other subjects are kept as they were resolved.
 */
export function withFieldValues(subjects: readonly ResolvedWhoSubject[], values: Readonly<Record<string, unknown>>): ResolvedWhoSubject[] {
  return subjects.map(s => (s.type === 'field' ? { ...s, memberIds: typeof values[s.id] === 'string' ? [values[s.id] as string] : [] } : s))
}
