/**
 * When a business plugin's step starts because an answer came to a mail (`when: { mail_reply: { about, personal_info: not_used } }`):
 * a customer answers with the day that suits them, an applicant answers with what was missing. The rows, the runs and whose
 * turn it is are step-arrivals.ts's; this file says which mail is such an answer, what holds of it now and what its run may reach.
 *
 * - **The answer to one mail of one's own, nothing else of the mailbox**: it names the number of a mail its reader sent from
 *   ACB, came to that same person's mailbox, and is from an address that mail went to. A subject or a name decides nothing.
 * - **The record is the one the mail was sent about** (its まとまり): one mail has one, so none is ever guessed.
 * - **Its words stay with its reader**: on a record others read, its run writes days, figures and choices, never a sentence.
 * - **What it says is data**: anyone may write anything in it, so its run writes words on the record and makes a draft; the
 *   draft's reader is among those the first mail went to, and a person sends it.
 * - **One mail is read only while it is all they said**: another waiting in the same exchange ends it, before its run and in it.
 * - **The mail is never left lying**: until such a run begins, and once one is over with no draft, the answer is an ordinary
 *   message of the inbox, taken up by the member's own AI as before. So a step that does not start needs no notice.
 */
import { normalizeEmail } from '../../../shared/core/mail'
import type { IncomingMessage } from '../../../shared/types/inbox'
import type { CompanyData } from '../../ports/company-data'
import type { InboxMessageRow } from '../../ports/inbox'
import type { OutboundSendRow } from '../../ports/outbound-mail'

/** The kind of row such an arrival is kept as. Stored. */
export const REPLY = 'mail_reply'

/** What the row's `sourceId` says: the send it answers, where it is in its reader's own mailbox, and its number. No words, no address. */
export interface ReplySource { sendId: string; sourceRef: string; messageId: string }
export const replySource = (s: ReplySource): string => JSON.stringify([s.sendId, s.sourceRef, s.messageId])
export function parseReplySource(sourceId: string): ReplySource | null {
  try {
    const v = JSON.parse(sourceId) as unknown
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x): x is string => typeof x === 'string' && x !== '')) return null
    return { sendId: v[0], sourceRef: v[1], messageId: v[2] }
  } catch { return null }
}

const OUR_NUMBER = /^<acb\.([A-Za-z0-9.-]{1,64})@/
/**
 * The mail ACB sent that a message answers: the last one it names is the one it was written to (a conversation names every
 * mail before it, oldest first). One written to a mail that did not go out from ACB answers that one, whatever came before.
 */
export function sendAnswered(handle: CompanyData, references: readonly string[], ourNumber: (sendId: string, from: string) => string): OutboundSendRow | null {
  const ref = references.at(-1)
  if (ref === undefined) return null
  const byOurs = handle.outbound.send(OUR_NUMBER.exec(ref)?.[1] ?? '')
  const from = byOurs && handle.outbound.mail(byOurs.messageId)?.fromEmail
  // A number that only looks like ours names no mail of ours.
  if (byOurs && from && ref === ourNumber(byOurs.id, from)) return byOurs
  const numbered = handle.outbound.sendsNumbered([ref])[0]
  return numbered ? handle.outbound.send(numbered.id) : null
}

/** Those a send went to (To and Cc), as compared. */
export function wentTo(handle: CompanyData, send: Pick<OutboundSendRow, 'messageId' | 'version'>): ReadonlySet<string> {
  const v = handle.outbound.version(send.messageId, send.version)
  return new Set([...(v?.to ?? []), ...(v?.cc ?? [])].flatMap(r => normalizeEmail(r.email) ?? []))
}

/**
 * What a message that came into `reporterId`'s mailbox answers: a mail that person sent from ACB, about one record, to its
 * writer. Null for anything else — a list's, an automatic or a colleague's mail, one forwarded by someone it was not sent to.
 */
export function answered(handle: CompanyData, reporterId: string, msg: IncomingMessage, ourNumber: (sendId: string, from: string) => string): { send: OutboundSendRow; recordId: string } | null {
  if (msg.channel !== 'email' || msg.outgoing === true || msg.automated === true || msg.bulk === true || msg.spam === true) return null
  const send = sendAnswered(handle, msg.references ?? [], ourNumber)
  if (!send || send.outcome !== 'sent' || send.by !== reporterId) return null
  const from = normalizeEmail(msg.from.address)
  const recordId = handle.outbound.mail(send.messageId)?.bundleId
  return from && recordId && wentTo(handle, send).has(from) ? { send, recordId } : null
}

/**
 * The numbers of the other mails that came in the same exchange since the send, with no answer of ours after them: unless the
 * step was done with one, this answer alone is not what they say, and the member's own AI reads the whole exchange.
 */
export function alsoCame(messages: readonly Pick<InboxMessageRow, 'messageId' | 'direction' | 'occurredAt'>[], own: string, sentAt: string): string[] {
  const lastOut = messages.filter(m => m.direction === 'out').map(m => m.occurredAt).sort().at(-1) ?? ''
  return messages.filter(m => m.direction === 'in' && m.messageId !== own && m.occurredAt > sentAt && m.occurredAt > lastOut).map(m => m.messageId)
}

export interface ReplyFacts {
  /** The installed, running step still starts so, about records of this type. */
  listens: boolean
  /** The send still stands as sent, about this record. */
  sent: boolean
  /** The record is there and not over (or its own run brought it to its end). */
  open: boolean
  assignee: string | null
  sentBy: string | null
  /** Its reader answered it themselves after it came. */
  answered: boolean
  /** Somebody, or the member's own AI, took the message up before the step did. */
  takenUp: boolean
  /** Another mail that came in the same exchange waits to be read (`alsoCame`): one of them alone is not what they say. */
  newer: boolean
  /** A person did the step's own work on the record since the answer came: nothing is written over it. */
  byHand: boolean
  started: { userId: string } | null
  late: boolean
}
export type ReplyVerdict =
  | { kind: 'turn'; assignee: string }
  | { kind: 'end'; reason: 'STEP_OFF' | 'RECORD_CHANGED' | 'ASSIGNEE_CHANGED' | 'ANSWERED' | 'NEWER' | 'TAKEN_UP' | 'TOO_LATE' }

/** What such an answer is now: its reader's turn, or over. It never waits for something to be put right: it is an ordinary message then. */
export function judgeReply(f: ReplyFacts): ReplyVerdict {
  const end = (reason: Extract<ReplyVerdict, { kind: 'end' }>['reason']): ReplyVerdict => ({ kind: 'end', reason })
  if (!f.listens) return end('STEP_OFF')
  if (!f.sent || !f.open) return end('RECORD_CHANGED')
  // The mailbox is its sender's: another who has the record now does not read it.
  if (f.assignee === null || f.assignee !== f.sentBy || (f.started && f.started.userId !== f.assignee)) return end('ASSIGNEE_CHANGED')
  if (f.answered) return end('ANSWERED')
  if (f.newer) return end('NEWER')
  if (f.byHand) return end('TAKEN_UP')
  if (!f.started && f.takenUp) return end('TAKEN_UP')
  return f.late ? end('TOO_LATE') : { kind: 'turn', assignee: f.assignee }
}

/** Told to the AI that would write an answer's words where others read them: nothing was written, and where they may go. */
export const wordsToOthers = (labels: readonly string[]): string =>
  `この記録はほかの人も読むので、「${labels.join('・')}」に文は書けません。まだ何も書いていません。日付・数・選ぶ欄・はい/いいえ だけを入れて、もう一度実行してください（それを入れる操作がなければ、記録には書かずに進めてください）。文は返事の下書きか、最後の報告に書いてください`

/** Told to the AI whose action would do more than write what the answer says: nothing was written. */
export const NOT_FROM_ANSWER = {
  error: 'この返信をきっかけにした仕事では、この操作はできません。まだ何も書いていません。文・日付・数・選ぶ欄などを書くだけの操作を使ってください（なければ、記録には書かずに返事の下書きか最後の報告に書いてください）',
  code: 'NOT_FROM_ANSWER',
}

/** The routes such a run writes a mail by. A draft is read or changed only when the step made it for this record. */
const DRAFT_ROUTES: readonly string[] = ['POST /outbound', 'POST /outbound-recipients']
const ONE_DRAFT_ROUTES: readonly string[] = ['GET /outbound/:messageId', 'PUT /outbound/:messageId']
/** Whether a run started by an answer may use this mail route; null: it is no mail route. */
export function mailRouteAllowed(route: string, params: Readonly<Record<string, string | undefined>>, made: () => readonly string[]): boolean | null {
  if (DRAFT_ROUTES.includes(route)) return true
  if (ONE_DRAFT_ROUTES.includes(route)) return params.messageId !== undefined && made().includes(params.messageId)
  return route.includes(' /outbound') ? false : null
}
