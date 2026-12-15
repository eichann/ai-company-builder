// What followed the department tab, answered without it (design memo 2026-12-11 §3, tasks.md "Each member's
// affiliation"): the member's 所属 read in three states, and the department the current work gives as a clue.
// Pure: the reads are handed in.
import { affiliationFromAnswer, type Affiliation } from '../../../../shared/core/affiliation'
import { pathKey } from '../../../../shared/core/paths'
import type { BundleKind } from '../../../../shared/types/records'
import type { MyAffiliation, MyAffiliationAnswer } from '../../../../shared/types/task-settings'
import type { WhereWorkGoes } from '../../types'

export interface AffiliationRead {
  affiliation: Affiliation
  /** The server's whole answer (`home`, `bundleKind`); null while loading or when it could not be read. */
  answer: MyAffiliation | null
}

export const AFFILIATION_LOADING: AffiliationRead = { affiliation: { state: 'loading' }, answer: null }

/**
 * 所属 from the server's `GET …/me/affiliation` (every server an app of MIN_APP_VERSION reaches has it). Not readable →
 * `unreadable`, never 全社 and never "belongs nowhere".
 */
export async function readAffiliation(companyId: string, reads: {
  myAffiliation: (companyId: string) => Promise<MyAffiliationAnswer | undefined>
}): Promise<AffiliationRead> {
  // An answer that is no answer is not readable, like a failure.
  const answer = await Promise.resolve().then(() => reads.myAffiliation(companyId)).catch((): MyAffiliationAnswer => ({ state: 'unreadable' }))
  if (answer?.state === 'known') {
    const rest: MyAffiliation = { departmentIds: answer.departmentIds, departments: answer.departments, home: answer.home, bundleKind: answer.bundleKind }
    return { affiliation: affiliationFromAnswer(rest), answer: rest }
  }
  return { affiliation: { state: 'unreadable' }, answer: null }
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

/** A department the member's work may go into (a Skill's folder, a request's readers). */
export interface WorkPlace { id: string; folder: string; name: string; color?: string }

export interface AffiliationPlaces {
  read: AffiliationRead
  /** The member's departments in the company's order (none while not known). */
  mine: WorkPlace[]
  /** The home department's folder; null while loading, unreadable or none. */
  homeFolder: string | null
  /** What the home department makes as its 案件・プロジェクト (null: not known yet, or records off). */
  bundleKind: BundleKind | null
  /** For what the server keeps (a request's readers): every department of the company. */
  request: WhereWorkGoes<WorkPlace>
  /** For what is made on this PC (a Skill): the member's departments downloaded here, else every department here. */
  onThisPc: WhereWorkGoes<WorkPlace>
}

/**
 * Every 所属-based place the screen needs, worked out once (design memo §3). The server's answer decides the member's
 * departments, the home one and its 案件・プロジェクト kind (`/me/affiliation`: `departments`, `home`, `bundleKind`);
 * while it is not readable the member has none of them here and the kind is the company's own (`unreadBundleKind`, the
 * task list's kinds). The company's departments are what may be chosen.
 */
export function affiliationPlaces(input: {
  read: AffiliationRead
  departments: ReadonlyArray<WorkPlace & { folder: string }>
  departmentsRead: 'loading' | 'failed' | 'ready'
  isDownloaded: (folder: string) => boolean
  /** 所属 not readable: the company's own 案件・プロジェクト kind (null when not known). */
  unreadBundleKind: () => BundleKind | null
}): AffiliationPlaces {
  const { read, departmentsRead, isDownloaded } = input
  const listed: WorkPlace[] = input.departments.filter(d => d.folder)
  const placeOf = (d: { id: string; folder: string; name: string }): WorkPlace => listed.find(l => l.id === d.id) ?? { id: d.id, folder: d.folder, name: d.name }
  const answer = read.answer
  const mine = answer ? answer.departments.map(placeOf) : []
  const homePlace = answer?.home ? placeOf(answer.home) : undefined
  const bundleKind = answer ? answer.bundleKind : read.affiliation.state === 'unreadable' ? input.unreadBundleKind() : null
  const base = { read, mine, homeFolder: homePlace?.folder ?? null, bundleKind }
  if (listed.length === 0) {
    const state: WhereWorkGoes<WorkPlace> = departmentsRead === 'ready' && read.affiliation.state !== 'loading' ? { state: 'company' } : { state: 'loading' }
    return { ...base, request: state, onThisPc: state }
  }
  if (read.affiliation.state === 'loading') return { ...base, request: { state: 'loading' }, onThisPc: { state: 'loading' } }
  const listedHome = homePlace && listed.find(d => d.id === homePlace.id)
  const mineHere = mine.filter(d => isDownloaded(d.folder))
  const pcChoices = mineHere.length > 0 ? mineHere : listed.filter(d => isDownloaded(d.folder))
  const pcHome = mineHere.length === 0 ? undefined
    : homePlace && mineHere.some(d => d.id === homePlace.id) ? mineHere.find(d => d.id === homePlace.id) : mineHere.length === 1 ? mineHere[0] : undefined
  return {
    ...base,
    request: { state: 'known', choices: listed, ...(listedHome ? { home: listedHome } : {}) },
    onThisPc: { state: 'known', choices: pcChoices, ...(pcHome ? { home: pcHome } : {}) },
  }
}
