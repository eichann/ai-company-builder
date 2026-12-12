/**
 * Who a member belongs to (所属する部署, tasks.md "Department membership"), as the places that used to follow the
 * department tab read it once the tab is gone (design memo 2026-12-11 §3, step 3 「部署の切り離し」): the name of a new
 * 案件・プロジェクト, where a request is put, which department's AI instruction text a consultation gets.
 *
 * Three states, never mixed: still being read (`loading`), could not be read (`unreadable`), read (`known`, possibly
 * none). **Not readable is never 全社**: the tab's absence used to mean "the whole company was chosen", and treating an
 * unknown affiliation that way would put a member's records where everyone sees them. So the home place answers
 * `unknown` until it is known; `none` (belongs nowhere) is a known answer the caller decides on — never 全社 either.
 *
 * Pure: imports nothing outside shared/core.
 */
import { pathKey } from './paths'

export type Affiliation =
  | { state: 'loading' }
  | { state: 'unreadable' }
  | { state: 'known'; departmentIds: readonly string[] }

export interface AffiliationDepartment {
  id: string
  folder: string
}

/**
 * The member's home department: the first one they belong to in the company's order (the departments' sort order,
 * as the server lists them). `none`: they belong nowhere; `unknown`: not read yet or not readable. There is no
 * company-wide answer.
 */
export type HomePlace<D extends AffiliationDepartment = AffiliationDepartment> =
  | { kind: 'department'; department: D }
  | { kind: 'none' }
  | { kind: 'unknown' }

export function homeDepartment<D extends AffiliationDepartment>(affiliation: Affiliation, departmentsInOrder: readonly D[]): HomePlace<D> {
  if (affiliation.state !== 'known') return { kind: 'unknown' }
  const mine = new Set(affiliation.departmentIds)
  const first = departmentsInOrder.find(d => mine.has(d.id))
  return first ? { kind: 'department', department: first } : { kind: 'none' }
}

/** The departments the member belongs to, in the company's order (ids the company no longer has left out). */
export function affiliatedInOrder<D extends AffiliationDepartment>(affiliation: Affiliation, departmentsInOrder: readonly D[]): D[] | null {
  if (affiliation.state !== 'known') return null
  const mine = new Set(affiliation.departmentIds)
  return departmentsInOrder.filter(d => mine.has(d.id))
}

/**
 * The server's answer (`GET …/me/affiliation`, `MyAffiliation`) read strictly: `known` only when `departmentIds` is a
 * list of non-empty strings; anything else — a failed read, an older server, a malformed body — is `unreadable`.
 */
export function affiliationFromAnswer(answer: unknown): Affiliation {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return { state: 'unreadable' }
  const ids = (answer as { departmentIds?: unknown }).departmentIds
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id.length > 0)) return { state: 'unreadable' }
  return { state: 'known', departmentIds: [...new Set(ids as string[])] }
}

/**
 * Whose AI instruction texts a consultation gets (owner decision 2026-12-12, as the company key decides: `key-broker.md`
 * "Who may use a company key"): the work's clue — the department the app sends with the turn (a 案件's or a record's) —
 * when the member belongs to it; else every department they belong to, in the company's order (none when they belong
 * nowhere). Not read: `unknown` — no department's text, never the whole company's in its place. One department: always
 * that one. The clue is a folder, compared as a path key.
 */
export type InstructionDepartments<D extends AffiliationDepartment = AffiliationDepartment> =
  | { kind: 'departments'; by: 'clue' | 'affiliation'; departments: D[] }
  | { kind: 'unknown' }

export function instructionDepartments<D extends AffiliationDepartment>(
  affiliation: Affiliation, departmentsInOrder: readonly D[], clueFolder: string | null,
): InstructionDepartments<D> {
  const mine = affiliatedInOrder(affiliation, departmentsInOrder)
  if (mine === null) return { kind: 'unknown' }
  const clue = clueFolder ? pathKey(clueFolder) : null
  const hit = clue === null ? undefined : mine.find(d => pathKey(d.folder) === clue)
  return hit ? { kind: 'departments', by: 'clue', departments: [hit] } : { kind: 'departments', by: 'affiliation', departments: mine }
}
