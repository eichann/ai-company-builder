/**
 * 「会議で分かったこと」 of one company's meetings (shared/core/meeting-findings.ts). Their texts live in the content store
 * under the meeting's record; this port writes and reads them, and erasing stays with `RecordContentEraser`.
 */
export interface NewMeetingFinding { id: string; text: string; quote: string; speaker: string | null }

export interface MeetingFindingRow {
  id: string
  recordId: string
  readVersion: number
  docVersion: string
  readBy: string
  createdAt: string
  /** null = erased. */
  text: string | null
  quote: string | null
  /** null = none was given, or erased. */
  speaker: string | null
  hiddenAt: string | null
  hiddenBy: string | null
  /** The content store's rows of its texts (what an operator erases). */
  contentIds: string[]
}

export interface MeetingFindingsRepository {
  /** Keep one reading's findings in this order. Call it inside the transaction that finished the reading. */
  add(recordId: string, reading: { version: number; docVersion: string; readBy: string; at: string }, findings: readonly NewMeetingFinding[]): void
  /** Every finding of a meeting, hidden ones too, in reading order. */
  list(recordId: string): MeetingFindingRow[]
  find(id: string): MeetingFindingRow | null
  /** Hide these, as this member's doing (one hidden already stays as it is). */
  hide(ids: readonly string[], by: string, at: string): void
  /** Put back these, of the ones this member hid. */
  putBack(ids: readonly string[], by: string): void
}
