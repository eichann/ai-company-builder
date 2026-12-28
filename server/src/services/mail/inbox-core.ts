/**
 * What every part of the inbox (inbox.ts) shares: the words of a message as the inbox keeps it, the deps, and one
 * context of the reads each part asks (the company's data, its settings, a member, a record the member reads, a
 * thread's writers and open work). A change here is a change to what the inbox reads, not to any one of its rules.
 *
 * The names the inbox takes from other areas (共通の土台, 記録) are imported here once and handed on to the other
 * inbox files, so splitting the inbox adds no import across areas (tests/unit/service-areas.test.ts).
 */
import type { OwnAiMakes } from '../own-ai-makes'
import { WAIT_OVER_ACTION } from '../../../shared/core/core-types'
import { FEATURE_OFF } from '../../../shared/core/features'
import type { ConnectorRole, RoleResolution } from '../../../shared/core/connector-roles'
import { defaultIntakeSettings, parseIntakeSettings, type IntakeSettings } from '../../../shared/core/intake-settings'
import { normalizeEmail } from '../../../shared/core/mail'
import { hashCanonical } from '../../lib/content-hash'
import type { ConnectedNotifier } from '../../../shared/core/notification-senders'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import { RECORD_ID_RE } from '../../../shared/core/records'
import type { TaskSettings } from '../../../shared/core/task-settings'
import { INBOX_AI_TITLE_MAX, INBOX_CHANNELS, INBOX_NO_SUBJECT, type IncomingMessage, type IncomingParty, type InboxChannel } from '../../../shared/types/inbox'
import type { ThreadUnavailableReason } from '../../../shared/types/threads'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { InboxMessageRow, InboxSource } from '../../ports/inbox'
import type { SentMailNumber } from './sent-numbers'
import type { Transactions } from '../../ports/transactions'
import type { RecordRow } from '../../ports/records'
import { hasFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { inAudience, onList, recordReader, type ConcernedReading } from '../record-access'
import { openReadable, readableRows, readRow } from '../readable-row'
import { placeOfRow, type ServiceActor, type ServiceRecordWriter, type ServiceWriteResult } from '../record-engine'
import { recordSummaries, RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import { logCode, logId, logWarn, type Fixed } from '../../lib/error-log'
import type { Role } from '../../../shared/core/roles'

// Handed on to the other inbox files (one import per area, above).
export { hasFullAccess, inAudience, ok, onList, placeOfRow, readableRows, recordReader, recordSummaries, refuse }
export type { Member, Outcome, ServiceActor }

export const NOT_AI_TURN = { error: 'この連絡はいま AI の番ではありません', code: 'NOT_AI_TURN' }

export const VERSION_CONFLICT = { error: 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', code: 'VERSION_CONFLICT' }

/** Limits of what the inbox keeps from a message (no body is ever kept). */
export const INBOX_LIMITS = {
  messageId: 998,
  sourceRef: 500,
  references: 50,
  parties: 50,
  /** Addresses kept on the record (To / CC each), the rest only counted. */
  keptAddresses: 20,
  title: 200,
  /** The AI's short title for a message without a subject (a chat message, a mail with none). */
  aiTitle: INBOX_AI_TITLE_MAX,
  reason: 500,
  endCondition: 2000,
  deadlineNote: 200,
  setAsideList: 100,
} as const

export const SUBJECT_NONE = INBOX_NO_SUBJECT
/** The ledger's note when the member's own reply was seen in the thread. */
export const REPLIED_THERE: Record<InboxChannel, string> = { email: 'メールで返信済み', chat: 'チャット（Slack）で返信済み' }

/** How many records sharing a thread pointer are looked at: as many found → the search was cut, nothing is sure. */
export const THREAD_MATCH_MAX = 5

const TASK_FINAL = ['done', 'cancelled']
const REPLY_FINAL = ['closed', 'dropped']

export interface InboxDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  /**
   * The member's own message is (or may be) one ACB sent for her — a send of hers by its provider id, or in flight in
   * that place (`acb-sends.ts` `sentByAcb`, read from pointers): the connector's copy can come before ACB's own report,
   * and such a reply keeps the AI's check (`shared/core/reply-seen.ts`). Absent → only the flag on ACB's own report.
   */
  sentByAcb?: (companyId: string, userId: string, msg: IncomingMessage) => boolean
  /** A message of theirs came in and is on a 来た連絡 now: a step it may start puts itself down in the same stretch (services/plugins/step-arrivals.ts). */
  replyCame?: (companyId: string, reporterId: string, msg: IncomingMessage) => void
  /** Reads a sent mail's copy in the member's own mailbox, for its real number (sent-numbers.ts). Absent → never read. */
  sentMailNumber?: SentMailNumber
  companyData: CompanyDataSource
  /**
   * 「使う機能」 受信の振り分け・返事のお願い is on (records.md "Features on and off"). Off: nothing comes in
   * (the clock's mail poll, Slack's signals, our own replies), 「返事を待つ」 waits for nothing, and the
   * AI's judgement / reply check and 引き受ける answer 409 FEATURE_OFF. What came in before stays
   * readable. Absent → on.
   */
  enabled?: (companyId: string) => boolean
  /**
   * The member's own 来た連絡 runs (「画面に出す物」, tasks.md "Each member's record switches"; 受信を読む is asked beside it, by the
   * connector). Not: nothing that came to them is taken in — from their mailbox only what was sent to a department's shared
   * address is read, so the department loses nothing. `null` = the switch could not be read: nothing is read this time, and the
   * window stays where it was. Absent → it runs.
   */
  takesFor?: (companyId: string, userId: string) => boolean | null
  /** The member's own 「画面に出す物」: what their AI, working by itself, may not pick out (services/own-ai-makes.ts). Absent → anything. */
  ownAiMakes?: OwnAiMakes
  clock: Clock
  ids: IdGenerator
  /** 「返事が要る」 checks and creates in one transaction (inbox.md "返事が要る"). */
  transactions: Transactions
  writer: Pick<ServiceRecordWriter, 'create' | 'transition' | 'retitle'>
  /** 名寄せ (identity.md): the 相手 an address is, as that member may see it. */
  resolveAddress: (member: Member, address: string) => Outcome<{ person: string[]; company: string[] }>
  roleOf: (companyId: string, userId: string) => Role | null
  /** The members' own addresses (mail is matched to members by them). */
  memberAddresses: (companyId: string) => Array<{ userId: string; email: string }>
  /** The task settings: the reply 目安 and the company's holidays (task-settings.ts). */
  taskSettings: (companyId: string) => TaskSettings
  /** Which connector serves a core role now (services/connector-roles.ts); absent until lane A wires it. */
  roles?: { resolve(companyId: string, role: ConnectorRole, operation?: string | null): Promise<RoleResolution> }
  /**
   * Whether the member's own grant of a core connector reads now (Slack: active, its 読む on):
   * a per-member notifier (notification-senders.ts `perMember`) counts only then. Absent: never.
   */
  connectorReadsFor?: (companyId: string, userId: string, connectorId: string) => boolean
  /** The notification senders that installed, on connector plugins declare (`notification_senders`). Absent: none. */
  pluginNotifiers?: (companyId: string) => Promise<ConnectedNotifier[]>
  /**
   * Whether the member's own 自動で進める is on (`tasks.md` "Each member's switches"): after their own
   * reply, tasks made from the message become their AI's check only then (else a note on each).
   * Absent: on (the company default).
   */
  autoRunFor?: (companyId: string, userId: string) => boolean
  /**
   * Whether a type's 「使う機能」 is off for the company (records.md "Features on and off"): work made from a message counts
   * for 「返事が要る」 only while its type is on, as 「AI が済ませたもの」 counts it (message-work.ts). Absent: never off.
   */
  typeOff?: (companyId: string, type: string) => boolean
  /**
   * Why the message's original thread cannot be read now with the member's own permission (services/mail/threads.ts: the AI's
   * `inbox_read` gets the same answer), null when it reads or the record is not theirs to read. Asked only after the AI's
   * turn on a message failed (`afterFailedTriage`). Absent: never asked.
   */
  threadUnreadable?: (member: Member, recordId: string) => Promise<ThreadUnavailableReason | null>
  /** Whether the AI's run of `step` on this record stopped with a failure (services/ai-runs.ts `stoppedOn`). Absent: no sweep. */
  stoppedRun?: (companyId: string, recordId: string, step: string) => boolean
  /**
   * Whether ACB may put an event on this member's own calendar (inbox.md "A meeting time settled by her reply"): her
   * calendar's write permission granted and on. Asked when her reply ended or moved a 返事のお願い of hers: only then does
   * her AI read the reply for a meeting time. Absent: never (nothing read, nothing put).
   */
  calendarWritable?: (companyId: string, userId: string) => boolean
  /** Her AI read exactly one settled slot (the row is `pending`): put it on her calendar now (services/mail/reply-schedules.ts). */
  onScheduleRead?: (companyId: string, interactionId: string) => void
}

export const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/g
export const oneLine = (s: string, max: number) => s.normalize('NFC').replace(CONTROL_RE, ' ').trim().slice(0, max)

export function fieldsOf(handle: CompanyData, id: string): { state: string | null; version: number; fields: Record<string, LedgerValue> } {
  const s = handle.records.states([id])[0]
  let fields: Record<string, LedgerValue> = {}
  try { fields = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { fields = {} }
  return { state: s?.state ?? null, version: s?.version ?? 0, fields }
}

/** A message as the connector sent it, checked; null when it is not one (logged as a count only). */
export function readMessage(m: unknown): IncomingMessage | null {
  if (!isObject(m)) return null
  if (!INBOX_CHANNELS.includes(m.channel as InboxChannel)) return null
  if (typeof m.messageId !== 'string' || m.messageId === '' || m.messageId.length > INBOX_LIMITS.messageId) return null
  if (typeof m.sourceRef !== 'string' || m.sourceRef === '' || m.sourceRef.length > INBOX_LIMITS.sourceRef) return null
  if (typeof m.occurredAt !== 'string' || Number.isNaN(Date.parse(m.occurredAt))) return null
  const party = (p: unknown): IncomingParty | null => (isObject(p) && typeof p.address === 'string' && p.address !== '' && p.address.length <= 320
    ? { address: p.address, memberId: str(p.memberId), name: typeof p.name === 'string' ? p.name : null } : null)
  const from = party(m.from)
  if (!from) return null
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, INBOX_LIMITS.parties).map(party).filter((p): p is IncomingParty => p !== null) : [])
  return {
    channel: m.channel as InboxChannel,
    messageId: m.messageId,
    references: Array.isArray(m.references) ? m.references.filter((r): r is string => typeof r === 'string' && r !== '' && r.length <= INBOX_LIMITS.messageId).slice(-INBOX_LIMITS.references) : [],
    threadRef: typeof m.threadRef === 'string' && m.threadRef.length <= INBOX_LIMITS.sourceRef ? m.threadRef : null,
    sourceRef: m.sourceRef,
    occurredAt: new Date(m.occurredAt).toISOString(),
    subject: typeof m.subject === 'string' ? m.subject : null,
    from,
    senderAddress: typeof m.senderAddress === 'string' && m.senderAddress.length <= 320 ? m.senderAddress : null,
    to: list(m.to),
    cc: list(m.cc),
    outgoing: m.outgoing === true,
    sentFromAcb: m.sentFromAcb === true,
    bulk: m.bulk === true,
    automated: m.automated === true,
    spam: m.spam === true,
  }
}

/** The reads every part of the inbox shares, made once per inbox service. */
export function createInboxContext(deps: InboxDeps) {
  const { companyData, clock } = deps
  const sources = new Map<string, InboxSource>()
  const handleOf = (companyId: string) => companyData.forCompany(companyId)
  const notFound = () => refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
  const disabled = () => refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
  const featureOn = (companyId: string) => deps.enabled?.(companyId) ?? true
  const featureOff = () => refuse('conflict', FEATURE_OFF.error, { code: FEATURE_OFF.code })
  const takesFor = (companyId: string, userId: string): boolean | null => (deps.takesFor ? deps.takesFor(companyId, userId) : true)

  /** The settings in force (a stored document that no longer validates reads as the defaults). */
  function settingsOf(companyId: string): IntakeSettings {
    const stored = handleOf(companyId).inbox.settings()
    if (!stored) return defaultIntakeSettings()
    let raw: unknown
    try { raw = JSON.parse(stored.settings) } catch { raw = null }
    const r = parseIntakeSettings(raw)
    if ('error' in r) {
      logWarn('inbox', 'stored intake settings are invalid; using the defaults', { company: logId(companyId) })
      return defaultIntakeSettings()
    }
    return r.value
  }

  /** A member as their own record reader sees them; null when they are no member. */
  function memberOf(companyId: string, userId: string): Member | null {
    const role = deps.roleOf(companyId, userId)
    return role === null ? null : { companyId, userId, role }
  }

  /**
   * A live record of `type` the member reads in full, or null (missing, unreadable, only that it was sent, another type:
   * one answer). Read through `readRow`: nothing of the inbox's own answers comes from a record known only as a stub.
   */
  function readable(member: Member, recordId: unknown, type: string): { handle: CompanyData; row: RecordRow } | null {
    if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return null
    const handle = handleOf(member.companyId)
    const row = handle.records.byIds([recordId])[0]
    if (!row || row.type !== type) return null
    const read = readRow(recordReader(member, handle.scopes.listWithRules(), deps.concerned), member, handle.records, row)
    switch (read.kind) {
      case 'readable': return { handle, row: openReadable(read.proof, member, recordId) }
      case 'who-and-when-only': return null
      case 'none': return null
    }
  }

  /** The 相手 to link: the one person by address, else the one company by its domain, as the owner may see them. */
  function counterpartOf(owner: Member, address: string | null): string[] {
    if (!address) return []
    const r = deps.resolveAddress(owner, address)
    if (!r.ok) return []
    if (r.value.person.length === 1) return [r.value.person[0]]
    if (r.value.company.length === 1) return [r.value.company[0]]
    return []
  }

  /** The non-final reply requests of an interaction (any reader: the service acts for the inbox). */
  function replyRequestsOf(handle: CompanyData, interactionId: string): Array<{ id: string; state: string | null; version: number; fields: Record<string, LedgerValue> }> {
    return handle.records.candidates({ types: ['reply_request'], link: { name: 'interaction', id: interactionId } }, 50)
      .map(r => ({ id: r.id, ...fieldsOf(handle, r.id) }))
      .filter(r => r.state !== 'closed' && r.state !== 'dropped')
  }

  /** The clock moved it out of 返事待ち (WAIT_OVER) and it has not gone back to waiting since: a follow-up (B5). */
  function followingUp(handle: CompanyData, replyRequestId: string): boolean {
    const ledger = handle.records.ledger(replyRequestId)
    const lastOver = ledger.map(e => e.action).lastIndexOf(WAIT_OVER_ACTION)
    const lastWait = ledger.map(e => e.toState).lastIndexOf('waiting_reply')
    return lastOver >= 0 && lastOver > lastWait
  }

  function logFailure<W extends string>(what: Fixed<W>, r: ServiceWriteResult) {
    if (!r.ok) logWarn('inbox', what, { written: false, reason: logCode(r.reason) })
  }

  /**
   * An address as the inbox keeps a writer: a digest of the normalized address, never the address (the inbox's tables
   * hold pointers and times only; the address lives on the owner's record). Not an address → null.
   */
  const writerKey = (address: unknown): string | null => {
    const a = normalizeEmail(address)
    return a ? hashCanonical(`inbox-writer\n${a}`) : null
  }

  /**
   * Who wrote the newest mail that came in to this 来た連絡 (`writerKey`) — what her reply must be written to, to answer it:
   * the writer kept with that message; with one message only, the record's sender as well (rows from before the writer was
   * kept). Not known → null (her mail is then no answer: `reachesSender` false). `sentAt`: her mail's time — one written
   * before (or with) their newest of several is no answer to it, whoever wrote it (as before the writer was kept: a
   * late-reported Sent mail never ends what their newer mail asks).
   */
  function newestWriterOf(handle: CompanyData, interactionId: string, sentAt?: string): string | null {
    const incoming = incomingOf(handle, interactionId)
    const newest = incoming.at(-1)
    if (incoming.length > 1 && sentAt !== undefined && !(Date.parse(sentAt) > Date.parse(newest!.occurredAt))) return null
    if (newest?.fromDigest) return newest.fromDigest
    if (incoming.length !== 1) return null
    return writerKey(str(fieldsOf(handle, interactionId).fields.from_address))
  }

  /** The messages of a 来た連絡 that came in (their times are what her own message must come after). */
  const incomingOf = (handle: CompanyData, interactionId: string) => handle.inbox.messagesOf(interactionId).filter(m => m.direction === 'in')

  /** Work still open about a message: a task made from it not finished, or a 返事のお願い not ended. */
  function openWork(handle: CompanyData, interactionId: string): { tasks: number; replies: number } {
    const taskIds = handle.records.candidates({ types: ['task'], link: { name: 'interaction', id: interactionId } }, 50).map(r => r.id)
    const states = handle.records.byIds(taskIds).filter(r => r.removedAt === null).map(r => fieldsOf(handle, r.id).state ?? '')
    const replies = replyRequestsOf(handle, interactionId).filter(r => !REPLY_FINAL.includes(r.state ?? '')).length
    return { tasks: states.filter(st => !TASK_FINAL.includes(st)).length, replies }
  }

  /**
   * The row of a message the inbox has already: by its number, and a mail of the member's own also by its pointer in their
   * mailbox — ACB's report and the mailbox's copy of one mail may carry two numbers (sent-numbers.ts).
   */
  function seenMessage(handle: CompanyData, reporterId: string, msg: Pick<IncomingMessage, 'channel' | 'messageId' | 'sourceRef' | 'outgoing'>): InboxMessageRow | null {
    return handle.inbox.message(msg.channel, msg.messageId)
      ?? (msg.channel === 'email' && msg.outgoing === true ? handle.inbox.sentBySource(reporterId, msg.sourceRef) : null)
  }

  /** The role's connector for the inbox's channel, or why there is none. */
  async function sourceFor(companyId: string): Promise<InboxSource | null> {
    if (!deps.roles) return null
    const r = await deps.roles.resolve(companyId, 'mail', 'read')
    return r.ok ? sources.get(r.connectorId) ?? null : null
  }

  return {
    deps, companyData, clock, sources, handleOf, notFound, disabled, featureOn, featureOff, takesFor,
    settingsOf, memberOf, readable, counterpartOf, replyRequestsOf, followingUp, openWork, logFailure,
    writerKey, newestWriterOf, incomingOf, seenMessage, sourceFor,
  }
}

export type InboxContext = ReturnType<typeof createInboxContext>
