/**
 * The company's marks, the person's permissions and the shapes of past sends (db/schema/browser-familiar.ts), from the
 * company handle: every method limited to that company. Rules: services/browser-familiar.ts.
 */
export interface FreeSendMarkRow {
  approvalSeq: number
  frameIdx: number
  /** The body fields whose value may differ from one send to the next. */
  changing: string[]
  /** Where a send is withdrawn on the site, in the admin's words. */
  undoWords: string
  markedBy: string
  markedAt: string
}

/** Whose sends, of which shape: what a permission and a count are about. */
export interface SendShapeKey { userId: string; deviceId: string; approvalSeq: number; frameIdx: number; sameMark: string }

export type FreeSendEnd = 'declined' | 'person' | 'unused' | 'wrong' | 'differs' | 'refused' | 'unknown'
export interface FreeSendPermissionRow extends SendShapeKey {
  id: string
  markedAt: string
  grantedAt: string
  endedAt: string | null
  endReason: FreeSendEnd | null
}

export interface SendShapeRow extends SendShapeKey {
  runId: string
  seq: number
  /** `together`: on a press that covered several. */
  how: 'pressed' | 'together' | 'free'
  permissionId: string | null
  askId: string | null
  wholeMark: string
  recordedAt: string
}

export interface BrowserFamiliarRepository {
  /** The mark in force on a send, or null. */
  mark(approvalSeq: number, frameIdx: number): FreeSendMarkRow | null
  insertMark(row: FreeSendMarkRow): void
  /** False when none is in force. */
  endMark(approvalSeq: number, frameIdx: number, by: string, at: string): boolean
  /** The permission in force under a mark in force, or null. */
  permission(key: SendShapeKey): FreeSendPermissionRow | null
  permissionById(id: string): FreeSendPermissionRow | null
  /** Every permission of that shape, declined ones too, oldest first. */
  permissionsOf(key: SendShapeKey): FreeSendPermissionRow[]
  /** The person's permissions in force under marks in force, whichever the PC. */
  livePermissionsOf(userId: string): FreeSendPermissionRow[]
  insertPermission(row: Omit<FreeSendPermissionRow, 'endedAt' | 'endReason'>, declined: boolean): void
  /** False when it is over already. The other reasons are the tables' own triggers'. */
  endPermission(id: string, at: string, reason: 'person' | 'unused'): boolean
  /** Whose write it is, whether its shape was kept or not; null: there is none. */
  sender(runId: string, seq: number): string | null
  /** Said once per send, by whose it is; ends the permission of its shape. A second word changes nothing. */
  insertWrong(row: { runId: string; seq: number; said: 'differs' | 'wrong'; saidBy: string; saidAt: string }): void
  /** When a send of that shape was last said to be wrong, or null. */
  lastWrong(key: SendShapeKey): string | null
  /** When a send of that shape last left without a press, or null. */
  lastFree(key: SendShapeKey): string | null
  /** How many of the person's sends left without a press after `since`. */
  freeSince(userId: string, since: string): number
  shape(runId: string, seq: number): SendShapeRow | null
  /** Only in the permit's transaction, beside its write (the trigger). */
  insertShape(row: SendShapeRow): void
  /** The sends of that shape the person pressed, and what became of each. */
  pressedSends(key: SendShapeKey): Array<{ at: string; how: 'pressed' | 'together'; state: 'permitted' | 'done' | 'verified' | 'not_sent' | 'unknown' | 'refused' }>
  /** Did an earlier send of theirs from this PC, wholly the same, leave (or may it have)? */
  sentWhole(userId: string, deviceId: string, wholeMark: string): boolean
  /** Did a send leave without a press for this request, or in this run, already? */
  requestUsed(userId: string, askId: string, runId: string): boolean
}
