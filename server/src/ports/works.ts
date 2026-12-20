/**
 * 「任せた仕事」 storage (db/schema/works.ts, shared/core/works.ts). Every statement names its company. A change is
 * compare-and-set on the state and the version the caller read (`changes === 1`); the database's own triggers refuse a
 * finished work changing again.
 */
import type { WorkKind, WorkRunPlace, WorkRunner, WorkSource, WorkState } from '../../shared/core/works'

export interface WorkRow {
  companyId: string
  id: string
  userId: string
  title: string
  goal: string
  inputs: string[]
  doneWhen: string
  due: string | null
  checkerId: string
  place: WorkRunPlace
  kind: WorkKind
  source: WorkSource
  conversationId: string | null
  /** The press's own id (the chat card's): one work per requester and ref. */
  ref: string | null
  state: WorkState
  runner: WorkRunner | null
  leaseUntil: string | null
  leaseId: string | null
  progressDone: number | null
  progressTotal: number | null
  progressUnit: string | null
  progressStep: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export type WorkChange = Partial<Pick<WorkRow, 'state' | 'place' | 'runner' | 'leaseUntil' | 'leaseId' | 'progressDone' | 'progressTotal' | 'progressUnit' | 'progressStep'>>

export interface WorkRepository {
  insert(row: WorkRow): void
  byId(companyId: string, id: string): WorkRow | null
  /** The requester's work made by this press (`ref`), or null. */
  byRef(companyId: string, userId: string, ref: string): WorkRow | null
  /** A member's works, newest first (at most `limit`). */
  ofUser(companyId: string, userId: string, limit: number): WorkRow[]
  /** The works a member checks that are not theirs, newest first (at most `limit`). */
  ofChecker(companyId: string, userId: string, limit: number): WorkRow[]
  /** How many of a member's works are not finished. */
  openCount(companyId: string, userId: string): number
  /**
   * Change a work still in one of `from` and, unless `version` is null, at that version (the version moves by one); false =
   * someone moved it first.
   */
  move(companyId: string, id: string, version: number | null, from: readonly WorkState[], change: WorkChange, at: string): boolean
}
