// What followed the department tab, answered without it (design memo 2026-12-11 §3, tasks.md "Each member's
// affiliation"): the member's 所属 read in three states, and the department the current work gives as a clue.
// Pure: the reads are handed in.
import { affiliatedInOrder, affiliationFromAnswer, homeDepartment, type Affiliation } from '../../../../shared/core/affiliation'
import { pathKey } from '../../../../shared/core/paths'
import type { MyAffiliation, MyAffiliationAnswer } from '../../../../shared/types/task-settings'

export interface AffiliationRead {
  affiliation: Affiliation
  /** The server's whole answer (`home`, `bundleKind`); null when 所属 came the older way or was not read. */
  answer: MyAffiliation | null
}

export const AFFILIATION_LOADING: AffiliationRead = { affiliation: { state: 'loading' }, answer: null }

/**
 * 所属 from the server's `GET …/me/affiliation`; when that cannot be read (an older server has none), the older way —
 * each department's members — so a member there keeps their own departments. Neither readable → `unreadable`, never
 * 全社 and never "belongs nowhere".
 */
export async function readAffiliation(companyId: string, reads: {
  myAffiliation: (companyId: string) => Promise<MyAffiliationAnswer | undefined>
  myDepartments: (companyId: string) => Promise<{ success: boolean; departmentIds?: string[] } | undefined>
}): Promise<AffiliationRead> {
  // An answer that is no answer (an older main resolving nothing) is not readable, like a failure.
  const answer = await Promise.resolve().then(() => reads.myAffiliation(companyId)).catch((): MyAffiliationAnswer => ({ state: 'unreadable' }))
  if (answer?.state === 'known') {
    const rest: MyAffiliation = { departmentIds: answer.departmentIds, departments: answer.departments, home: answer.home, bundleKind: answer.bundleKind }
    return { affiliation: affiliationFromAnswer(rest), answer: rest }
  }
  const older = await Promise.resolve().then(() => reads.myDepartments(companyId)).catch(() => null)
  return { affiliation: older?.success ? affiliationFromAnswer({ departmentIds: older.departmentIds }) : { state: 'unreadable' }, answer: null }
}

export interface ClueDepartment { id: string; name: string; folder: string }

/**
 * The department the work in front of the member gives the AI as a clue (never a choice of 全社): the department folder
 * holding the file open in the middle. A record, a screen tab or nothing open gives none — the AI then goes by 所属.
 */
export function workDepartmentClue(activeKey: string | null, rootPath: string | undefined, departments: readonly ClueDepartment[]): ClueDepartment | undefined {
  if (!activeKey || !rootPath) return undefined
  const root = rootPath.replace(/\/+$/, '')
  if (!activeKey.startsWith(`${root}/`)) return undefined
  const top = activeKey.slice(root.length + 1).split('/')[0]
  if (!top) return undefined
  const key = pathKey(top)
  return departments.find(d => d.folder && pathKey(d.folder) === key)
}

/** The member's home department's folder (the first of 所属 in the company's order); null while loading, not readable or none — never 全社. */
export function homeFolderOf(read: AffiliationRead, departments: readonly ClueDepartment[]): string | null {
  const home = homeDepartment(read.affiliation, departments.filter(d => d.folder))
  return home.kind === 'department' ? home.department.folder : null
}

/** A department the member's work may go into (a Skill's folder, a request's readers). */
export interface WorkPlace { id: string; folder: string; name: string; color?: string }

/**
 * Where the member's work goes: `known` with the departments to choose from and, when 所属 gives one, the home among them
 * (absent → the member is asked: they belong nowhere or 所属 could not be read — never 全社); `loading` while 所属 or the
 * departments are read (a failed department read waits too: no department known is not "none"); `company` only when the
 * company is known to have no department at all — then the company itself is the place.
 */
export type WhereWorkGoes =
  | { state: 'loading' }
  | { state: 'known'; choices: WorkPlace[]; home?: WorkPlace }
  | { state: 'company' }

export interface AffiliationPlaces {
  read: AffiliationRead
  /** The member's departments in the company's order (none while not known). */
  mine: WorkPlace[]
  /** The home department's folder; null while loading, unreadable or none. */
  homeFolder: string | null
  /** For what the server keeps (a request's readers): every department of the company. */
  request: WhereWorkGoes
  /** For what is made on this PC (a Skill): the member's departments downloaded here, else every department here. */
  onThisPc: WhereWorkGoes
}

/** Every 所属-based place the screen needs, worked out once from 所属 and the company's departments (design memo §3). */
export function affiliationPlaces(input: {
  read: AffiliationRead
  departments: ReadonlyArray<WorkPlace & { folder: string }>
  departmentsRead: 'loading' | 'failed' | 'ready'
  isDownloaded: (folder: string) => boolean
}): AffiliationPlaces {
  const { read, departmentsRead, isDownloaded } = input
  const listed: WorkPlace[] = input.departments.filter(d => d.folder)
  const mine = affiliatedInOrder(read.affiliation, listed) ?? []
  const home = homeDepartment(read.affiliation, listed)
  const homePlace = home.kind === 'department' ? home.department : undefined
  const base = { read, mine, homeFolder: homePlace?.folder ?? null }
  if (listed.length === 0) {
    const state: WhereWorkGoes = departmentsRead === 'ready' && read.affiliation.state !== 'loading' ? { state: 'company' } : { state: 'loading' }
    return { ...base, request: state, onThisPc: state }
  }
  if (read.affiliation.state === 'loading') return { ...base, request: { state: 'loading' }, onThisPc: { state: 'loading' } }
  const mineHere = mine.filter(d => isDownloaded(d.folder))
  const pcChoices = mineHere.length > 0 ? mineHere : listed.filter(d => isDownloaded(d.folder))
  const pcHome = mineHere.length === 0 ? undefined
    : homePlace && mineHere.includes(homePlace) ? homePlace : mineHere.length === 1 ? mineHere[0] : undefined
  return {
    ...base,
    request: { state: 'known', choices: listed, ...(homePlace ? { home: homePlace } : {}) },
    onThisPc: { state: 'known', choices: pcChoices, ...(pcHome ? { home: pcHome } : {}) },
  }
}
