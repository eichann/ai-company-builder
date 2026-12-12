// What followed the department tab, answered without it (design memo 2026-12-11 §3, tasks.md "Each member's
// affiliation"): the member's 所属 read in three states, and the department the current work gives as a clue.
// Pure: the reads are handed in.
import { affiliationFromAnswer, homeDepartment, type Affiliation } from '../../../../shared/core/affiliation'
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
