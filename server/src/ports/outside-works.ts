/**
 * Outside works' storage (`.claude/rules/outside-works.md`), behind the company handle (`outsideWorks`): every method
 * is limited to the handle's company. Never a body: a write keeps its key, version and the hash of what was sent.
 */

export type OutsideWorkState = 'open' | 'drafted' | 'stopped' | 'needs_person'
export type OutsideWriteState = 'pending' | 'applied' | 'refused' | 'stale' | 'rate_limited' | 'unknown'

export interface OutsideWorkRow {
  id: string
  pluginId: string
  work: string
  subject: string
  responsibleUserId: string
  /** The connector's connection the work was started on: another connection (outside account) never touches it. */
  connectionId: string
  state: string
  stopCode: string | null
  seenVersion: string | null
  attempt: number
  createdAt: string
  createdBy: string
  updatedAt: string
}

export interface OutsideWriteRow {
  /** The idempotency key. */
  id: string
  workId: string
  attempt: number
  version: string
  bodyHash: string
  state: string
  code: string | null
  createdAt: string
  settledAt: string | null
}

export interface OutsideWorkRepository {
  add(row: OutsideWorkRow): void
  work(id: string): OutsideWorkRow | null
  /** The version the read saw, only while the work is open at `attempt` and that attempt has no write yet (its version is then fixed). */
  setSeenVersion(id: string, attempt: number, version: string, at: string): boolean
  /** Move the work on, only from the state and attempt the caller decided on (a compare-and-set). */
  changeWork(id: string, from: { state: string; attempt: number }, to: { state: OutsideWorkState; attempt?: number; stopCode?: string | null; seenVersion?: string | null }, at: string): boolean
  /** The write of an attempt, if any. */
  writeOf(workId: string, attempt: number): OutsideWriteRow | null
  /** The newest write of a work. */
  latestWrite(workId: string): OutsideWriteRow | null
  /** Store a write before it is sent; false when the attempt already has one (nothing written). */
  addWrite(row: OutsideWriteRow): boolean
  /** Remove a pending write that was never sent (refused before anything left ACB). */
  dropUnsent(id: string): void
  settleWrite(id: string, state: OutsideWriteState, code: string | null, at: string): void
}
