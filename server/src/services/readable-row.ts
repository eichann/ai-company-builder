// これを外すと起きる事故：やりとり単位で確かめた後に、受け取っていない人へ返事の本文を返してしまう（#1270）
/**
 * The checked rows of a record read — so that "this member may read this row" is something a later function can
 * require, not a true / false someone had to remember to ask (#1270 F01: a thread was checked, a reply in it shown).
 *
 * `readRow(reader, records, row)` is the one way to get them. It asks the member's record reader
 * (`services/record-access.ts`) once and answers:
 *
 * - `readable`: a `ReadableRow` — a proof that this member (company, user) may read this one record in full. It
 *   does not show the row: `openReadable(proof, member, recordId)` gives it back, and only to the same member and for
 *   the same record (anything else throws: a proof is never reused for another person, company or record). A copy
 *   of a proof (`{ ...proof }`) or a forged one opens nothing either — the rows are kept here, not on the proof.
 * - `who-and-when-only`: a `WhoAndWhenOnlyRow` — for a member who may know only that a mail was sent (a stub,
 *   outbound-mail.md "Who reads a sent mail"). It is **built new from the allowed fields only**
 *   (`MAIL_STUB_FIELDS`: who, when, the channel) and a fixed title; the subject, the summary, the path and every
 *   other field are never copied into it, so nothing hidden can be left on the object.
 * - `none`: nothing of it (missing for this member).
 *
 * What it does not cover yet: once opened, the row is a plain `RecordRow`; what is read from it next (the thread's words,
 * read with the viewer's own mailbox in threads.ts; the inbox's view) does not ask for the proof again.
 *
 * Both types may be made only in this file: a cast into them anywhere else is an ESLint error
 * (`shared/guardrails/gates.mjs`). The mail, received-message and thread reads (inbox.ts, contact-threads.ts,
 * threads.ts) read records through here; their remaining true / false reads are counted and only go down
 * (`shared/guardrails/unguarded-calls.mjs`).
 */
import { MAIL_STUB_NOTICE, mailStubFields, mailStubTitle } from '../../shared/core/mail-visibility'
import type { RecordSummary } from '../../shared/types/records'
import type { RecordRepository, RecordRow, RecordStateRow } from '../ports/records'
import type { Member } from './access'
import { keepPrimed, type KeepRow, type RecordReader } from './record-access'

declare const readableMark: unique symbol
/** A proof that one member may read one record in full. Made by `readRow` only; opened by `openReadable` only. */
export interface ReadableRow {
  readonly [readableMark]: true
  /** The record it is about (to find it again; the row itself is opened with `openReadable`). */
  readonly recordId: string
}

declare const whoAndWhenMark: unique symbol
/** The fields a who-and-when-only row may carry (`MAIL_STUB_FIELDS`; the test holds the two lists together). */
export type WhoAndWhenField = 'requested_by' | 'assignee' | 'sent_at' | 'channel' | 'occurred_at'
/**
 * Who sent a mail, when, by which channel — and nothing else: no subject (a fixed title), no summary, no path, no other
 * field. Made by `readRow` / `whoAndWhenOnlySummary` only.
 */
export interface WhoAndWhenOnlyRow {
  readonly [whoAndWhenMark]: true
  readonly id: string
  readonly type: string
  readonly typeVersion: number | null
  /** `MAIL_STUB_TITLE` or `MAIL_STUB_REPLY_TITLE`, never the record's own. */
  readonly title: string
  readonly summary: ''
  readonly path: null
  readonly state: string | null
  readonly fields: Readonly<Partial<Record<WhoAndWhenField, RecordSummary['fields'][string]>>>
  readonly version: number
  readonly updatedAt: string
  readonly reduced: true
  readonly reducedNotice: string
  readonly personal?: true
  readonly membersOnly?: true
}

/** What `readRow` found: a guarded union (every `switch` on it names each kind). */
export type RowRead =
  | { kind: 'readable'; proof: ReadableRow }
  | { kind: 'who-and-when-only'; row: WhoAndWhenOnlyRow }
  | { kind: 'none' }

/** The row behind each proof, and whom it was checked for. Kept here so that a proof carries no row to copy or alter. */
const held = new WeakMap<ReadableRow, { row: RecordRow; companyId: string; userId: string }>()

/**
 * The one check: how `member` reads this live row. `reader` must be theirs (`recordReader(member, …)` with the rule of who
 * reads a mail) — a reader of someone else, of another company, or one that asks the place alone (`BY_PLACE`) throws: its
 * answer is not about what this member may be shown. A removed row is `none`. `records` is asked for the stub's state
 * only when the row is a stub.
 */
export function readRow(reader: RecordReader, member: Member, records: Pick<RecordRepository, 'states'>, row: RecordRow): RowRead {
  if (reader.member.companyId !== member.companyId || reader.member.userId !== member.userId) throw new Error('readable row: the reader is another member\'s')
  if (reader.placeOnly) throw new Error('readable row: a reader of places alone decides nothing shown')
  if (row.removedAt !== null) return { kind: 'none' }
  if (reader.record(row)) {
    const proof = Object.freeze({ recordId: row.id }) as ReadableRow
    held.set(proof, { row, companyId: member.companyId, userId: member.userId })
    return { kind: 'readable', proof }
  }
  if (reader.stub(row)) return { kind: 'who-and-when-only', row: whoAndWhenOnlySummary(row, records.states([row.id])[0]) }
  return { kind: 'none' }
}

/** The proof's row, for the member it was checked for and the record named — else it throws (a programming error). */
export function openReadable(proof: ReadableRow, member: Member, recordId: string): RecordRow {
  const h = held.get(proof)
  if (!h) throw new Error('readable row: not made by readRow')
  if (h.companyId !== member.companyId || h.userId !== member.userId) throw new Error('readable row: checked for another member')
  if (h.row.id !== recordId) throw new Error('readable row: checked for another record')
  return h.row
}

/** The rows of `rows` `member` reads in full (each through `readRow`), opened for them. */
export function readableRows(reader: RecordReader, member: Member, records: Pick<RecordRepository, 'states'>, rows: readonly RecordRow[]): RecordRow[] {
  return rows.flatMap(r => {
    const read = readRow(reader, member, records, r)
    return read.kind === 'readable' ? [openReadable(read.proof, member, r.id)] : []
  })
}

/**
 * For scanning a page of candidates (`records.ts` `readableCandidates`, which hands the check each page first):
 * keeps the candidates the member reads in full. The rows found are then read again through `readRow` /
 * `readableRows` before anything of them is shown.
 */
export function keepReadable(reader: RecordReader): KeepRow {
  return keepPrimed(reader, r => reader.record(r))
}

/**
 * A stub of a record, built from nothing but what a stub may show: its id and type, a fixed title, its state and
 * version, the allowed fields (`mailStubFields`) and when it changed, and whether it is someone's own or members-only.
 * Used by `readRow` and by the record summaries' reduced view (records.ts), which decide first that it is a stub.
 */
export function whoAndWhenOnlySummary(row: RecordRow, state: RecordStateRow | undefined): WhoAndWhenOnlyRow {
  let fields: RecordSummary['fields'] = {}
  try { fields = state ? JSON.parse(state.fields) as RecordSummary['fields'] : {} } catch { fields = {} }
  const shown: Omit<WhoAndWhenOnlyRow, typeof whoAndWhenMark> = {
    id: row.id, type: row.type, typeVersion: row.typeVersion, title: mailStubTitle(row.type), summary: '', path: null,
    state: state?.state ?? null, fields: mailStubFields(fields), version: state?.version ?? 0,
    updatedAt: state && state.updatedAt > row.updatedAt ? state.updatedAt : row.updatedAt,
    reduced: true, reducedNotice: MAIL_STUB_NOTICE,
    ...(row.personalOwner !== null ? { personal: true as const } : {}),
    ...(row.members !== null ? { membersOnly: true as const } : {}),
  }
  return shown as WhoAndWhenOnlyRow
}
