/**
 * The inbox (来た連絡, stage 3 B2, `.claude/rules/inbox.md`): messages that
 * came in by mail or chat become `interaction` records, and the AI's
 * judgement of one becomes a `reply_request` (返事のお願い).
 *
 * Noticing is the server's job, judging the member's PC's:
 * - `receive` is the one entry point every core connector calls for one
 *   message (Slack from its events; Gmail through `poll`, which the server
 *   clock runs). It reads the core role (`mail` / `read`), never a service
 *   by name: a connector registers its `InboxSource` under its connector id.
 * - The routing rules are the company's intake settings
 *   (shared/core/intake-settings.ts `routeIncoming`): the To person's own
 *   record (持ち主だけ), CC told nothing, 確認待ち, the department's turn for a
 *   shared address, internal mail and newsletters left out.
 * - One interaction per thread per company: a message id is taken once, a
 *   message answering a known one joins its interaction; a reply from the
 *   other side moves a 返事待ち to the AI's check (`reply_arrived`), a reply
 *   from someone of the company ends it or has the AI check it (setting).
 * - No body is ever stored: pointers, ids, times, the subject and the
 *   addresses on the owner's own record.
 *
 * No leaks: an interaction or reply request is read through `recordReader`
 * (owner-only: its owner alone, admins included); a record the caller cannot
 * read gets exactly the missing record's answer. Lists answer only the
 * caller's own.
 */
import type { OwnAiMakes } from '../own-ai-makes'
import { INBOX_ACTIONS, INBOX_ACTOR, WAIT_OVER_ACTION } from '../../../shared/core/core-types'
import { FEATURE_OFF } from '../../../shared/core/features'
import type { ConnectorRole, RoleResolution } from '../../../shared/core/connector-roles'
import {
  companyDomains, defaultIntakeSettings, parseIntakeSettings, pollWindow, routeIncoming, BACKFILL_DAYS,
  type IntakeSettings, type RoutedParty,
} from '../../../shared/core/intake-settings'
import { emailDomain, normalizeEmail } from '../../../shared/core/mail'
import { hashCanonical } from '../../lib/content-hash'
import { BUILTIN_NOTIFICATION_SENDERS, notificationServiceOf, type ConnectedNotifier } from '../../../shared/core/notification-senders'
import { aiClosedAsNoReply } from '../../../shared/core/interaction-closure'
import { findPrivateScope } from '../../../shared/core/permissions'
import type { LedgerValue } from '../../../shared/core/record-ledger'
import { isDateValue } from '../../../shared/core/record-types'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { addressedToSender, answersThread, inOwnThread, isReplyOfOurs, ownReplyEnds, plainlyNoAnswer, REPLY_BACK_TO_HER, type OwnMessageSeen } from '../../../shared/core/reply-seen'
import { replyTarget, type TaskSettings } from '../../../shared/core/task-settings'
import { DEFAULT_COMPANY_TIME_ZONE } from '../../../shared/core/calendar'
import { draftScheduleSlot, mayReadTime, parseScheduleReading, scheduleEventId, SCHEDULE_WORDS, settledSlot, type DraftSchedule, type ScheduleReading } from '../../../shared/core/reply-schedule'
import {
  dmChannelOf, draftFate, draftOfContact, flowKeyOfMessage, flowKeyOfRecord, foldTarget, markedStale, targetOf, tidiedAway, touchedByHand, THREAD_TIDY_WORDS, type FlowEvent, type FoldCandidate,
} from '../../../shared/core/thread-tidy'
import {
  INBOX_AI_TITLE_MAX, INBOX_CHANNELS, INBOX_NO_SUBJECT, type IncomingMessage, type IncomingParty, type InboxChannel, type InboxItemView, type InboxJudgementResult,
  type InboxDraftRestoreResult, type InboxNeedsReplyResult, type InboxReplyCheckResult,
  type InboxSettingsView, type InboxStatus, type IntakeOutcome, type SetAsideItem, type SetAsideList,
} from '../../../shared/types/inbox'
import type { RecordSummary } from '../../../shared/types/records'
import type { ThreadUnavailableReason } from '../../../shared/types/threads'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyData, CompanyDataSource } from '../../ports/company-data'
import type { InboxSource } from '../../ports/inbox'
import type { MailAddressFilter } from '../../ports/mail'
import type { Transactions } from '../../ports/transactions'
import type { RecordRow } from '../../ports/records'
import { hasFullAccess, type Member } from '../access'
import { ok, refuse, type Outcome } from '../outcome'
import { inAudience, onList, recordReader, type ConcernedReading } from '../record-access'
import { openReadable, readableRows, readRow } from '../readable-row'
import { memberReads, seenWorkFrom } from './message-work'
import { placeOfRow, type ServiceActor, type ServiceRecordWriter, type ServiceWriteResult } from '../record-engine'
import { recordSummaries, RECORD_NOT_FOUND, RECORDS_DISABLED } from '../records'
import { logCode, logErrorName, logId, logInfo, logWarn, type Fixed } from '../../lib/error-log'
import type { Role } from '../../../shared/core/roles'

/** How far before its window each poll also lists (mail that shows up late keeps its earlier time). */
export const INBOX_POLL_OVERLAP_MS = 10 * 60_000
export const INBOX_SETTINGS_FORBIDDEN = 'Only owners and admins can change the intake settings'
export const INBOX_NOT_CONNECTED = { error: 'まだつないでいません。設定から「つなぐ」を押してください', code: 'INBOX_NOT_CONNECTED' }
export const NOT_AI_TURN = { error: 'この連絡はいま AI の番ではありません', code: 'NOT_AI_TURN' }
export const PERSON_DECIDED = { error: '人が「やることにする」と決めた連絡です。AI はやることにしないにはできません', code: 'PERSON_DECIDED' }
export const NOT_UNCLAIMED = { error: 'この連絡はもう誰かが引き受けました', code: 'NOT_UNCLAIMED' }
export const NOT_FROM_THIS_REPLY = { error: 'この連絡から作った、あなたが担当でまだ終わっていないタスクだけを扱えます', code: 'NOT_FROM_THIS_REPLY' }
export const NEEDS_CHECK = { error: '「確かめてから」のタスクは、確かめる人の OK で完了します。open にしてください', code: 'NEEDS_CHECK' }
const VERSION_CONFLICT = { error: 'ほかの人が先に変えました。最新の状態を見てからもう一度お試しください', code: 'VERSION_CONFLICT' }
/** 「返事が要る」 on a message that is not one the AI closed as 「返事は要らない」 by itself, or not the member's own. */
/** ［戻す］ on a draft that is no longer the one the flow put away (restored, changed or sent since). */
export const NOT_TIDIED = { error: 'この下書きは、もう片付けたときのままではありません。画面を読み直してください', code: 'NOT_TIDIED' }
/** ［戻す］ on a draft whose text is no longer kept. */
export const DRAFT_GONE = { error: 'この下書きの本文はもう残っていないため、戻せません', code: 'DRAFT_GONE' }
export const NOT_AI_NO_REPLY = { error: 'この連絡は、AI が「返事は要らない」とした、あなたの連絡ではありません', code: 'NOT_AI_NO_REPLY' }
/** 「返事が要る」 on a message something was already made from (a 返事のお願い, a task). */
export const ALREADY_MADE = { error: 'この連絡からは、もう返事のお願いかタスクができています', code: 'ALREADY_MADE' }
/** The 返事のお願い's first entry when the member made it with 「返事が要る」. */
export const NEEDS_REPLY_NOTE = '返事が要るとしました'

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

const SUBJECT_NONE = INBOX_NO_SUBJECT
/** The ledger's note when the member's own reply was seen in the thread. */
const REPLIED_THERE: Record<InboxChannel, string> = { email: 'メールで返信済み', chat: 'チャット（Slack）で返信済み' }
/** Added to that note when her own reply, seen there, ended her 返事のお願い (`shared/core/reply-seen.ts`). */
const SEEN_AND_CLOSED = '（返信を見たので終わりにしました）'
/** How many records sharing a thread pointer are looked at: as many found → the search was cut, nothing is sure. */
const THREAD_MATCH_MAX = 5
/** How a message of hers was matched to the 来た連絡 it continues (`shared/core/reply-seen.ts` `matched`). */
interface ThreadMatch {
  /** How many records its references or its pointer named: one, or nothing is sure. */
  matched: number
  /** By its thread pointer alone: it changes nothing unless it is her answer, and a chat message is not kept on it. */
  pointerOnly: boolean
}
/** A task the member's reply may have finished (owner FB #19): open, theirs to work on — not 準備中 (the AI's), not waiting for acceptance or a check. */
const REPLY_CHECK_TASK_STATES = ['todo', 'in_progress', 'waiting']
/** The note on a task the member's reply did not finish (owner FB #19). */
export const REPLY_NOTED = '返事は済み'
/** The note on a task the member's reply finished (the notice `replied_done` says it to them). */
export const REPLIED_DONE = '返事をしたので完了にしました'
/** The most tasks one reply check decides. */
const REPLY_CHECK_MAX = 20
/**
 * Mail that left the mailbox inbox (owner decision 2026-11-05, inbox.md "Mail archived in the
 * mailbox"): at most this many conversations are checked per member and poll (one read each).
 */
export const LEFT_CHECK_MAX = 20
/** The states a message is closed from when its mail left the inbox (the type's `left_inbox`). */
const LEFT_CLOSES_FROM = ['received', 'unsure']
/** The states a message the inbox watches is in: open, or handled with work still open. */
const LEFT_WATCHED_STATES = ['received', 'unsure', 'handled', 'replied']
/** A message closed for good (a person's own close here archives the mail there). */
const CLOSED_STATES = ['handled', 'excluded']
const TASK_FINAL = ['done', 'cancelled']
const REPLY_FINAL = ['closed', 'dropped']
/** The note when the mail left the inbox (「Gmail ではアーカイブ済み」) and when ACB archived it there. */
export const leftInboxNote = (label: string) => `${label} ではアーカイブ済み`
export const archivedThereNote = (label: string) => `${label} でもアーカイブしました`
export const archivedPartlyNote = (label: string) => `${label} でもアーカイブしました（一部はできませんでした）`
export const unarchiveFailedNote = (label: string) => `${label} の受信トレイに戻せませんでした`
/** The most messages one close takes out of the mailbox inbox (the newest; more → 「一部はできませんでした」). */
export const ARCHIVE_MESSAGES_MAX = 50
const DEFAULT_MAILBOX_LABEL = 'メール'
/** How far back a member's unthreaded chat message counts as the reply to the last message of that DM (B4). */
const DM_REPLY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

export interface InboxDeps {
  /** Who reads an approval request or a draft (record-access.ts `CONCERNED_TYPES`); without it nobody does here. */
  concerned?: ConcernedReading
  /**
   * The member's own message is (or may be) one ACB sent for her — a send of hers by its provider id, or in flight in
   * that place (`acb-sends.ts` `sentByAcb`, read from pointers): the connector's copy can come before ACB's own report,
   * and such a reply keeps the AI's check (`shared/core/reply-seen.ts`). Absent → only the flag on ACB's own report.
   */
  sentByAcb?: (companyId: string, userId: string, msg: IncomingMessage) => boolean
  companyData: CompanyDataSource
  /**
   * 「使う機能」 受信の振り分け・返事のお願い is on (records.md "Features on and off"). Off: nothing comes in
   * (the clock's mail poll, Slack's signals, our own replies), 「返事を待つ」 waits for nothing, and the
   * AI's judgement / reply check and 引き受ける answer 409 FEATURE_OFF. What came in before stays
   * readable. Absent → on.
   */
  enabled?: (companyId: string) => boolean
  /**
   * The member's own 来た連絡 runs (「使う記録」, tasks.md "Each member's record switches"; 受信を読む is asked beside it, by the
   * connector). Not: nothing that came to them is taken in — from their mailbox only what was sent to a department's shared
   * address is read, so the department loses nothing. `null` = the switch could not be read: nothing is read this time, and the
   * window stays where it was. Absent → it runs.
   */
  takesFor?: (companyId: string, userId: string) => boolean | null
  /** The member's own 「使う記録」: what their AI, working by itself, may not pick out (services/own-ai-makes.ts). Absent → anything. */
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

/**
 * The original is gone (inbox.md "When the original is gone"): deleted, or no longer visible to the member, or the message
 * never had a pointer to it. No retry of the AI's turn can read it, so it goes to its person. Every other reason
 * (not connected, turned off, stopped, a passing error) can change, and the AI's turn is retried as before.
 */
export const SOURCE_GONE_REASONS: readonly ThreadUnavailableReason[] = ['not-found', 'no-thread']
/** The AI's turn on a message (client/shared/ai-turn-steps/inbox-triage.ts). */
const TRIAGE_STEP = 'inbox-triage'
/** How often the sweep asks again about a message whose original still reads, and how many it asks about per company and pass. */
const STUCK_ASK_AGAIN_MS = 24 * 60 * 60 * 1000
const STUCK_PER_PASS = 20
const STUCK_PAGE = 500
/** The channels the thread reading knows (services/mail/threads.ts): only there does 「no pointer」 mean none will ever come. */
const READ_CHANNELS = new Set(['email', 'chat', 'slack'])
/** The note when the original is gone and the message leaves the list (「AI が済ませたもの」, 経緯). */
export const SOURCE_GONE_CLOSED_NOTE = '元の連絡が見つからないため、やることから外しました（消されたか、見られなくなっています）'
/** The same for a message a person put back: 確認待ち (the person reads it in 経緯 and on the 確認待ち row). */
export const SOURCE_GONE_NOTE = '元の連絡が見つからないため、AI では判断できませんでした（消されたか、見られなくなっています）'

/** To the AI: the member turned 返事のお願い off, so its judgement made none (there is nothing to draft for). */
export const REPLY_NOT_PICKED_NOTE = 'メンバーが「使う記録」で返事のお願いをオフにしているため、返事のお願いは作りませんでした。下書きも作らず、ここで終わってください。'

/** A message we sent first and wait an answer to (outbound-mail.md "Waiting for their answer"). */
export interface OwnMessageAwaiting {
  companyId: string
  /** The sender: the 返事のお願い's assignee. */
  userId: string
  /** The interaction the mail service recorded for the sent mail. */
  interactionId: string
  channel: InboxChannel
  /** Our message's id in the inbox's terms (mail: the Message-ID we gave it). */
  messageId: string
  sourceRef: string
  occurredAt: string
  /** 返事の見込み (`wait_until`): the day the member picked, its morning. */
  waitUntil: string
  title: string
  /** 待っているもの: 「〇〇さんからの返事」. */
  waitingOn: string
  /** The first To address (名寄せ when the interaction has no 相手). */
  to: string | null
  /** The task the mail came from, when there is one. */
  taskId: string | null
}

/** What a 返事のお願い for a mail we sent first ends on (the AI checks their answer against it). */
export const AWAITED_END_CONDITION = '送ったメールに相手から返事が来て、こちらがすることがなくなったら終わり（返事の中身で、次にすることがあれば担当に渡す）'

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f]/g
const oneLine = (s: string, max: number) => s.normalize('NFC').replace(CONTROL_RE, ' ').trim().slice(0, max)

function fieldsOf(handle: CompanyData, id: string): { state: string | null; version: number; fields: Record<string, LedgerValue> } {
  const s = handle.records.states([id])[0]
  let fields: Record<string, LedgerValue> = {}
  try { fields = s ? JSON.parse(s.fields) as Record<string, LedgerValue> : {} } catch { fields = {} }
  return { state: s?.state ?? null, version: s?.version ?? 0, fields }
}

/** A message as the connector sent it, checked; null when it is not one (logged as a count only). */
function readMessage(m: unknown): IncomingMessage | null {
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

export function createInboxService(deps: InboxDeps) {
  const { companyData, clock } = deps
  const sources = new Map<string, InboxSource>()
  const handleOf = (companyId: string) => companyData.forCompany(companyId)
  const notFound = () => refuse('not-found', RECORD_NOT_FOUND.error, { code: RECORD_NOT_FOUND.code })
  const disabled = () => refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
  const featureOn = (companyId: string) => deps.enabled?.(companyId) ?? true
  const featureOff = () => refuse('conflict', FEATURE_OFF.error, { code: FEATURE_OFF.code })
  const takesFor = (companyId: string, userId: string): boolean | null => (deps.takesFor ? deps.takesFor(companyId, userId) : true)
  /** What of a member's mailbox is read: all of it, only what these shared addresses got or sent, or nothing (`unknown`: not now). */
  function mailOf(companyId: string, userId: string): 'all' | 'none' | 'unknown' | { sharedOnly: MailAddressFilter } {
    const takes = takesFor(companyId, userId)
    if (takes === null) return 'unknown'
    if (takes) return 'all'
    const [first, ...rest] = settingsOf(companyId).sharedAddresses.map(s => s.address)
    return first !== undefined ? { sharedOnly: [first, ...rest] } : 'none'
  }
  /** When the sweep last asked about a stuck message (this process only: `settleStuck`). */
  const stuckAskedAt = new Map<string, number>()
  /** The last message each company's sweep looked at (absent: from the start). */
  const stuckAfter = new Map<string, string>()

  /** A person put this message into 届いた (「やることにする」, an undo …; not 「自分の担当にする」): it is never set aside over them. */
  function putBackByPerson(handle: CompanyData, recordId: string): boolean {
    const into = [...handle.records.ledger(recordId)].reverse().find(e => e.toState === 'received' && e.fromState !== 'received')
    return !!into && into.actorKind === 'human' && into.action !== INBOX_ACTIONS.claimed
  }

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

  /** Parties with the member each is (the connector's word when it is a member here, else by address). */
  function matchParties(companyId: string, parties: readonly IncomingParty[], byEmail: Map<string, string>): RoutedParty[] {
    return parties.map(p => {
      const given = p.memberId && deps.roleOf(companyId, p.memberId) !== null ? p.memberId : null
      const email = normalizeEmail(p.address)
      return { address: email ?? p.address, memberId: given ?? (email ? byEmail.get(email) ?? null : null) }
    })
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

  const addressList = (parties: readonly RoutedParty[]): string | null => {
    const kept = parties.slice(0, INBOX_LIMITS.keptAddresses).map(p => p.address).filter((a): a is string => !!a)
    if (kept.length === 0) return null
    const text = JSON.stringify(parties.length > kept.length ? [...kept, `+${parties.length - kept.length}`] : kept)
    return text.length <= 500 ? text : JSON.stringify(kept.slice(0, 5))
  }

  /** The non-final reply requests of an interaction (any reader: the service acts for the inbox). */
  function replyRequestsOf(handle: CompanyData, interactionId: string): Array<{ id: string; state: string | null; version: number; fields: Record<string, LedgerValue> }> {
    return handle.records.candidates({ types: ['reply_request'], link: { name: 'interaction', id: interactionId } }, 50)
      .map(r => ({ id: r.id, ...fieldsOf(handle, r.id) }))
      .filter(r => r.state !== 'closed' && r.state !== 'dropped')
  }

  /**
   * What every 返事のお願い made for this message starts with, whoever makes it (the AI's judgement, the member's 「返事が要る」):
   * the message's place (never wider), when it came, the company's 目安 for it, and its links — the message, its まとまり,
   * the 相手 (名寄せ again: a 相手 made since the message came is found now, identity.md resolveAddress).
   */
  function replyRequestBase(member: Member, handle: CompanyData, row: RecordRow, fields: Record<string, LedgerValue>) {
    const settings = deps.taskSettings(member.companyId)
    const occurred = str(fields.occurred_at) ?? clock.now()
    const guideline = replyTarget(occurred, settings.reply, settings.companyHolidays.map(h => h.date)).date
    const links = handle.records.linksFrom([row.id])
    const linked = (name: string) => links.filter(l => l.name === name && l.targetId).map(l => l.targetId as string).slice(0, 1)
    const counterpart = linked('counterpart').length > 0 ? linked('counterpart') : counterpartOf(member, str(fields.from_address))
    return { place: placeOfRow(row), occurred, guideline, links: { interaction: [row.id], counterpart, bundle: linked('bundle') } }
  }

  /** The assignee of the task a 返事のお願い came from (its `task` link: a mail we sent first from a task), if any. */
  function taskAssigneeOf(handle: CompanyData, replyRequestId: string): string[] {
    const task = handle.records.linksFrom([replyRequestId]).find(l => l.name === 'task' && l.targetId)?.targetId
    if (!task) return []
    const assignee = fieldsOf(handle, task).fields.assignee
    return typeof assignee === 'string' && assignee !== '' ? [assignee] : []
  }

  /**
   * The tasks the member's own reply may have finished (owner FB #19): made from this message (its
   * `interaction` link), the member's (assignee), readable by them, open and theirs to work on
   * (`REPLY_CHECK_TASK_STATES`). Never another's task.
   */
  function replyCheckTasks(member: Member, handle: CompanyData, interactionId: string) {
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const ids = handle.records.candidates({ types: ['task'], link: { name: 'interaction', id: interactionId } }, 50).map(r => r.id)
    return readableRows(reader, member, handle.records, handle.records.byIds(ids))
      .filter(r => r.type === 'task')
      .map(r => ({ row: r, ...fieldsOf(handle, r.id) }))
      .filter(t => t.fields.assignee === member.userId && REPLY_CHECK_TASK_STATES.includes(t.state ?? ''))
      .map(t => ({ id: t.row.id, title: t.row.title, state: t.state, version: t.version, canComplete: t.fields.when_done !== 'check' }))
  }

  /**
   * The member's own reply was seen in the thread (owner FB #19): tasks made from the message that are
   * still theirs to do become their AI's check — the interaction goes to 「返事のあとを確かめる」
   * (`replied`, an AI turn on their PC, run when the app opens) — or, with their 自動で進める off,
   * each gets the note 「返事は済み」 and the member decides. Only the interaction's own assignee's
   * reply, only from 対応済み.
   */
  /**
   * The meeting time the reply being received was sent with (`receiveOwnReply`): set only for that one synchronous
   * `receive` of that one message, so nothing else can settle it.
   */
  let sentWithSlot: DraftSchedule | null = null

  /**
   * Her reply carried the meeting time her AI chose (inbox.md "A meeting time the AI chose for a reply"): used instead of
   * reading the sent reply — the same rule as a time read (`settledSlot`), on a row `reading` for her. Not usable → her AI
   * reads the reply as before.
   */
  function settleFromDraft(companyId: string, handle: CompanyData, interactionId: string, schedule: DraftSchedule): void {
    const at = clock.now()
    const settled = draftScheduleSlot(schedule, { timeZone: DEFAULT_COMPANY_TIME_ZONE, nowMs: Date.parse(at) })
    if (!settled.ok) return
    if (handle.inbox.moveSchedule(interactionId, ['reading'], { state: 'pending', startMs: settled.slot.startMs, endMs: settled.slot.endMs, nextTryMs: 0 }, at)) {
      deps.onScheduleRead?.(companyId, interactionId)
    }
  }

  function afterOwnReply(companyId: string, handle: CompanyData, interactionId: string, replierId: string, channel: InboxChannel, answeredHers = false): void {
    const cur = fieldsOf(handle, interactionId)
    // Another reply of hers while her AI is asked for the time: what it read before this one is stale (a corrected time).
    const asking = handle.inbox.schedule(interactionId)
    if (asking?.state === 'reading' && asking.userId === replierId) handle.inbox.askScheduleAgain(interactionId, clock.now())
    if (cur.state !== 'handled' || cur.fields.assignee !== replierId) return
    const member = memberOf(companyId, replierId)
    if (!member) return
    const tasks = replyCheckTasks(member, handle, interactionId)
    const autoRun = deps.autoRunFor?.(companyId, replierId) ?? true
    // Her reply answered a 返事のお願い of hers: her AI also reads whether it settled a meeting time — only when ACB may
    // put it on her calendar, her AI runs by itself (below), and the one rule lets this 来た連絡 be read (`mayReadTime`: none
    // read before; a row still `reading` — she checked it herself, 自分で確かめる — is asked again with this reply; one whose
    // last reply only offered times, `proposed`, is read for their pick).
    const earlier = handle.inbox.schedule(interactionId)
    const readTime = answeredHers && (deps.calendarWritable?.(companyId, replierId) ?? false) && mayReadTime(earlier, replierId)
    if (tasks.length === 0 && !readTime) return
    if (autoRun) {
      const moved = deps.writer.transition(companyId, {
        recordId: interactionId, action: INBOX_ACTIONS.replySeen, expectedVersion: cur.version, to: 'replied',
        actor: INBOX_ACTOR, note: REPLIED_THERE[channel], quiet: true,
      })
      logFailure('reply check', moved)
      if (moved.ok && readTime) {
        const now = clock.now()
        // Asked again after proposals: back to `reading` (compare-and-set: a second copy of this reply finds it moved), one
        // more `ask` so nothing read before counts, and started now (`createdAt`: the time ACB sent with it may still settle
        // it when her Sent mail of this reply came in first, `receiveOwnReply`).
        if (earlier?.state === 'proposed') {
          if (handle.inbox.moveSchedule(interactionId, ['proposed'], { state: 'reading', createdAt: now }, now)) handle.inbox.askScheduleAgain(interactionId, now)
        } else handle.inbox.startSchedule({ interactionId, userId: replierId, state: 'reading', eventId: scheduleEventId(companyId, interactionId), createdAt: now })
        // This very reply carried the time her AI chose: that time, once the reply counted as her answer (above).
        if (sentWithSlot) settleFromDraft(companyId, handle, interactionId, sentWithSlot)
      }
      return
    }
    for (const t of tasks) {
      logFailure('reply noted', deps.writer.transition(companyId, {
        recordId: t.id, action: INBOX_ACTIONS.replyNoted, expectedVersion: t.version, to: null, actor: INBOX_ACTOR,
        note: `${REPLY_NOTED}（${REPLIED_THERE[channel]}）`, quiet: true,
      }))
    }
  }

  /** The interaction itself, or a 返事のお願い's interaction — both read by the member; else null. */
  function interactionFor(member: Member, handle: CompanyData, recordId: string): RecordRow | null {
    const own = readable(member, recordId, 'interaction')
    if (own) return own.row
    const request = readable(member, recordId, 'reply_request')
    if (!request) return null
    const linked = handle.records.linksFrom([request.row.id]).find(l => l.name === 'interaction' && l.targetId)
    return linked ? readable(member, linked.targetId, 'interaction')?.row ?? null : null
  }

  /** What the AI sees of an interaction: pointers, its state, what was made for it — only what the member reads. */
  function itemView(member: Member, handle: CompanyData, row: RecordRow): InboxItemView {
    const { state, version, fields } = fieldsOf(handle, row.id)
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const live = (ids: string[]) => readableRows(reader, member, handle.records, handle.records.byIds(ids))
    const tasks = live(handle.records.candidates({ types: ['task'], link: { name: 'interaction', id: row.id } }, 20).map(r => r.id))
    const requests = replyRequestsOf(handle, row.id)
    const readableRequests = new Set(live(requests.map(r => r.id)).map(r => r.id))
    const cp = handle.records.linksFrom([row.id]).find(l => l.name === 'counterpart' && l.targetId)
    const counterpart = cp ? live([cp.targetId as string])[0] ?? null : null
    return {
      recordId: row.id, channel: str(fields.channel), threadRef: str(fields.thread_ref), sourceRef: str(fields.source_ref),
      messages: handle.inbox.messagesOf(row.id).map(m => ({ messageId: m.messageId, direction: m.direction, occurredAt: m.occurredAt })),
      state, version, title: row.title,
      replyRequests: requests.filter(r => readableRequests.has(r.id)).map(r => ({ id: r.id, state: r.state })),
      tasks: tasks.map(t => ({ id: t.id, title: t.title })),
      counterpart: counterpart ? { id: counterpart.id, title: counterpart.title } : null,
      ...(state === 'replied' ? { replyCheck: {
        tasks: replyCheckTasks(member, handle, row.id),
        // Her AI is asked whether her reply settled one meeting time (the time zone the answer is read in).
        ...(() => {
          const asking = handle.inbox.schedule(row.id)
          return asking?.state === 'reading' && fields.assignee === member.userId ? { schedule: { timeZone: DEFAULT_COMPANY_TIME_ZONE, ask: asking.asked } } : {}
        })(),
      } } : {}),
    }
  }

  /** The clock moved it out of 返事待ち (WAIT_OVER) and it has not gone back to waiting since: a follow-up (B5). */
  function followingUp(handle: CompanyData, replyRequestId: string): boolean {
    const ledger = handle.records.ledger(replyRequestId)
    const lastOver = ledger.map(e => e.action).lastIndexOf(WAIT_OVER_ACTION)
    const lastWait = ledger.map(e => e.toState).lastIndexOf('waiting_reply')
    return lastOver >= 0 && lastOver > lastWait
  }

  /** What a 返事のお願い is in the AI's turn for (B5): the item view tells the PC's AI. */
  function requestView(handle: CompanyData, id: string): NonNullable<InboxItemView['request']> {
    const { state, version, fields } = fieldsOf(handle, id)
    const purpose = state === 'checking' ? 'check_reply' : state === 'preparing' ? (followingUp(handle, id) ? 'follow_up' : 'draft') : 'none'
    return {
      id, state, version, purpose, waitUntil: str(fields.wait_until), due: str(fields.due), endCondition: str(fields.end_condition), triggerKind: str(fields.trigger_kind),
    }
  }

  /** The note of the drafts 「もう返した」 discards: what `restoreDrafts` recognises them by. */
  const REPLIED_ELSEWHERE_NOTE = 'ほかの経路で返信済み（もう返した）'

  /**
   * The 返事のお願い's prepared drafts still in 下書き — and, with `alsoThread`, every reply draft to its
   * 連絡 (the card's own, outbound-mail.md "Replies") — discarded: the reply went out elsewhere, so
   * none is offered to send a second time.
   */
  function discardDrafts(companyId: string, handle: CompanyData, replyRequestId: string, note: string, alsoThread = false): void {
    const links = handle.records.linksFrom([replyRequestId])
    const ids = new Set(links.filter(l => l.name === 'prepared' && l.targetId).map(l => l.targetId as string))
    const interactionId = links.find(l => l.name === 'interaction' && l.targetId)?.targetId
    if (alsoThread && interactionId) {
      for (const r of handle.records.candidates({ types: ['outbound_message'], link: { name: 'interaction', id: interactionId } }, 50)) ids.add(r.id)
    }
    // Only this 連絡's drafts (`draftOfContact`): a prepared link to another 連絡's draft never reaches it.
    const own = interactionId ? [...ids].filter(id => draftOfThisContact(handle, id, interactionId)) : []
    const started = new Set(handle.outbound.withStartedSend(own))
    for (const row of handle.records.byIds(own)) {
      if (row.type !== 'outbound_message' || row.removedAt !== null || started.has(row.id)) continue
      const cur = fieldsOf(handle, row.id)
      if (cur.state !== 'draft') continue
      logFailure('draft discarded', deps.writer.transition(companyId, {
        recordId: row.id, action: INBOX_ACTIONS.memberReplied, expectedVersion: cur.version, to: 'discarded',
        actor: INBOX_ACTOR, note, quiet: true,
      }))
    }
  }

  /**
   * 「もう返した」 undone (its entry, at `since`): the reply drafts that very action discarded come back to 下書き, so the
   * card offers them again — only a draft whose newest entry is still that discard (nothing changed it since) and whose
   * body is kept (never one finished by the mail service or cleared by retention). Nothing is sent: sending stays the
   * person's (records.md "The AI at the member's request").
   */
  function restoreDrafts(companyId: string, handle: CompanyData, replyRequestId: string, since: string): void {
    const links = handle.records.linksFrom([replyRequestId])
    const ids = new Set(links.filter(l => l.name === 'prepared' && l.targetId).map(l => l.targetId as string))
    const interactionId = links.find(l => l.name === 'interaction' && l.targetId)?.targetId
    if (interactionId) {
      for (const r of handle.records.candidates({ types: ['outbound_message'], link: { name: 'interaction', id: interactionId } }, 50)) ids.add(r.id)
    }
    for (const row of handle.records.byIds([...ids])) {
      if (row.type !== 'outbound_message' || row.removedAt !== null) continue
      const cur = fieldsOf(handle, row.id)
      if (cur.state !== 'discarded') continue
      const last = handle.records.ledger(row.id).at(-1)
      if (!last || last.action !== INBOX_ACTIONS.memberReplied || last.note !== REPLIED_ELSEWHERE_NOTE || last.at < since) continue
      const mail = handle.outbound.mail(row.id)
      if (!mail || mail.finishedAt !== null || mail.bodyDeletedAt !== null) continue
      logFailure('draft restored', deps.writer.transition(companyId, {
        recordId: row.id, action: INBOX_ACTIONS.draftRestored, expectedVersion: cur.version, to: 'draft',
        actor: INBOX_ACTOR, note: '「もう返した」を取り消したため、下書きに戻しました', quiet: true,
      }))
    }
  }

  /** Every reply draft of a 連絡: the card's own (its `interaction` link) and each 返事のお願い's prepared ones. */
  function draftIdsOf(handle: CompanyData, interactionId: string): string[] {
    const ids = new Set(handle.records.candidates({ types: ['outbound_message'], link: { name: 'interaction', id: interactionId } }, 50).map(r => r.id))
    for (const rr of handle.records.candidates({ types: ['reply_request'], link: { name: 'interaction', id: interactionId } }, 50)) {
      for (const l of handle.records.linksFrom([rr.id])) if (l.name === 'prepared' && l.targetId) ids.add(l.targetId)
    }
    return [...ids].filter(id => draftOfThisContact(handle, id, interactionId))
  }

  /** Is the draft one of this 連絡's (`draftOfContact`): asked of the draft itself, never through a capped list. */
  function draftOfThisContact(handle: CompanyData, draftId: string, interactionId: string): boolean {
    const own = handle.records.linksFrom([draftId]).filter(l => l.name === 'interaction' && l.targetId).map(l => l.targetId as string)
    if (own.length > 0) return draftOfContact(own, interactionId, false)
    const preparers = handle.records.linksTo([draftId]).filter(l => l.name === 'prepared').map(l => l.sourceId)
    const preparedHere = preparers.length > 0 && handle.records.linksFrom(preparers)
      .some(l => l.name === 'interaction' && l.targetId === interactionId)
    return draftOfContact(own, interactionId, preparedHere)
  }


  /**
   * The flow moved on (`shared/core/thread-tidy.ts`): each reply draft of this 連絡 still in 下書き is judged once — put
   * away as out of date (`draft_tidied`, its author's ［戻す］ brings it back), or, a draft a person touched, kept with
   * the note 「古いかも」. Nothing with a send started is touched. Quiet: the card shows it when read.
   */
  function tidyDrafts(companyId: string, handle: CompanyData, interactionId: string, event: FlowEvent, messageId: string): void {
    // The message that moved the flow is never what an earlier draft answered.
    const incoming = incomingOf(handle, interactionId).filter(m => m.messageId !== messageId)
    const ids = draftIdsOf(handle, interactionId)
    // Any send started (sending / sent / unknown), whatever the clock said when: never touched.
    const started = new Set(handle.outbound.withStartedSend(ids))
    for (const row of handle.records.byIds(ids)) {
      if (row.type !== 'outbound_message' || row.removedAt !== null) continue
      const cur = fieldsOf(handle, row.id)
      const ledger = handle.records.ledger(row.id)
      const madeAt = ledger[0]?.at ?? ''
      const fate = draftFate({
        state: cur.state, hasSend: started.has(row.id), touchedByHand: touchedByHand(ledger),
        targetAt: targetOf(incoming, madeAt), madeAt, authorId: handle.outbound.mail(row.id)?.authorId ?? null,
      }, event)
      if (fate === 'retire') {
        logFailure('draft tidied', deps.writer.transition(companyId, {
          recordId: row.id, action: INBOX_ACTIONS.draftTidied, expectedVersion: cur.version, to: 'discarded',
          actor: INBOX_ACTOR, note: THREAD_TIDY_WORDS.retired, quiet: true,
        }))
      } else if (fate === 'stale' && !markedStale(ledger, INBOX_ACTIONS.draftMaybeStale)) {
        logFailure('draft marked stale', deps.writer.transition(companyId, {
          recordId: row.id, action: INBOX_ACTIONS.draftMaybeStale, expectedVersion: cur.version, to: null,
          actor: INBOX_ACTOR, note: THREAD_TIDY_WORDS.stale, quiet: true,
        }))
      }
    }
  }

  /**
   * The card a new message of the other side joins in its flow (`foldTarget`), or null: the owner's own 来た連絡 of the
   * same Slack thread, Slack DM or mail conversation, read first by her own connector, still in front of her.
   */
  function foldInto(handle: CompanyData, msg: IncomingMessage, owner: string, reporterId: string): RecordRow | null {
    const key = flowKeyOfMessage(msg)
    if (key === null || owner !== reporterId) return null
    let ids: string[]
    const dm = msg.channel === 'chat' ? dmChannelOf(msg.messageId) : null
    if (dm) {
      // A DM: the card of the newest message that came in there (a DM is one conversation). Any time: two Slack messages
      // in the same millisecond, or one listed late, are judged by `foldTarget` against the card's newest.
      const last = handle.inbox.latestIncoming('chat', `${dm}:`, '', '~')
      ids = last ? [last.interactionId] : []
    } else {
      ids = handle.records.candidates({
        types: ['interaction'], fields: [{ name: 'thread_ref', values: [msg.threadRef ?? null] }, { name: 'assignee', values: [owner] }],
        notOwnerOnlyOfOthers: owner,
      }, THREAD_MATCH_MAX).map(r => r.id)
    }
    const rows = handle.records.byIds(ids).filter(r => r.type === 'interaction' && r.removedAt === null)
    const candidates: FoldCandidate[] = rows.map(row => {
      const cur = fieldsOf(handle, row.id)
      const messages = handle.inbox.messagesOf(row.id)
      const first = messages.find(x => x.sourceRef !== null && x.sourceRef === cur.fields.source_ref)
      const work = openWork(handle, row.id)
      return {
        id: row.id, flowKey: flowKeyOfRecord(cur.fields as { channel: unknown; message_id: unknown; thread_ref: unknown }),
        personalOwner: row.personalOwner, assignee: cur.fields.assignee, firstReporterId: first?.reporterId ?? null,
        state: cur.state, openWork: work.tasks + work.replies > 0,
        lastIncomingAt: messages.filter(x => x.direction === 'in').map(x => x.occurredAt).sort().at(-1) ?? null,
      }
    })
    const id = foldTarget(key, owner, reporterId, msg.occurredAt, candidates)
    return id ? rows.find(r => r.id === id) ?? null : null
  }

  function logFailure<W extends string>(what: Fixed<W>, r: ServiceWriteResult) {
    if (!r.ok) logWarn('inbox', what, { written: false, reason: logCode(r.reason) })
  }

  /**
   * What is known around her own message in this 来た連絡 (`shared/core/reply-seen.ts`): the sources report; this
   * gathers. ACB's own send — flagged, or a send of hers in flight there (`InboxDeps.sentByAcb`) —, the mail's
   * recipients against the sender, and her own mailbox's conversation pointer against the record's.
   */
  function ownMessageSeen(companyId: string, handle: CompanyData, interaction: RecordRow, msg: IncomingMessage, reporterId: string, how: ThreadMatch): OwnMessageSeen {
    const cur = fieldsOf(handle, interaction.id)
    let reachesSender: boolean | null = null
    let threadAgrees: boolean | null = null
    if (msg.channel === 'email') {
      const sender = newestWriterOf(handle, interaction.id, msg.occurredAt)
      reachesSender = !!sender && [...msg.to, ...(msg.cc ?? [])].some(p => writerKey(p.address) === sender)
      // A conversation id is its mailbox's: compared only when her own connector read the record's first message.
      const first = handle.inbox.messagesOf(interaction.id).find(m => m.sourceRef !== null && m.sourceRef === cur.fields.source_ref)
      const recordThread = str(cur.fields.thread_ref)
      if (first?.reporterId === reporterId && recordThread && msg.threadRef) threadAgrees = recordThread === msg.threadRef
    }
    const sentFromAcb = msg.sentFromAcb === true || (deps.sentByAcb?.(companyId, reporterId, msg) ?? false)
    // Who she wrote to (shared/core/reply-seen.ts `addressedToSender`): the thread's sender as the record keeps it
    // (whoever wrote its first message), her To / CC or the people her chat message mentions, the newest message held.
    const mail = msg.channel === 'email'
    const recordSender = str(cur.fields.from_address)
    const newest = handle.inbox.messagesOf(interaction.id).filter(m => m.occurredAt <= msg.occurredAt)
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)).at(-1)
    const addressed = addressedToSender({
      // ACB's send, reported or (chat) its connector copy first — a card reply whose Slack event comes before ACB's own
      // report must still count: another member's mention in it would take its id, and the report would be a duplicate.
      // A mail is judged by its recipients whatever sent it (the rule ignores this for mail).
      channel: msg.channel, direct: msg.channel === 'chat' && dmChannelOf(msg.messageId) !== null, sentFromAcb,
      sender: recordSender === null ? null : mail ? normalizeEmail(recordSender) : recordSender,
      addressees: [...msg.to, ...(msg.cc ?? [])].map(p => mail ? normalizeEmail(p.address) : p.address).filter((a): a is string => !!a),
      newestIsTheirs: newest?.direction === 'in',
    })
    return {
      replierId: reporterId, occurredAt: msg.occurredAt, sentFromAcb,
      automated: msg.automated === true, matched: how.matched, reachesSender, threadAgrees, addressed,
    }
  }

  /**
   * An address as the inbox keeps a writer: a digest of the normalized address, never the address (the inbox's tables
   * hold pointers and times only; the address lives on the owner's record). Not an address → null.
   */
  const writerKey = (address: unknown): string | null => {
    const a = normalizeEmail(address)
    return a ? hashCanonical(`inbox-writer\n${a}`) : null
  }
  /** Who wrote a mail that came in, kept with it (`writerKey`); nothing for our own messages or chat. */
  const writerOf = (msg: IncomingMessage, outgoing: boolean): string | null =>
    !outgoing && msg.channel === 'email' ? writerKey(msg.from.address) : null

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

  /** When she last put this 返事のお願い back in her turn herself (`REPLY_BACK_TO_HER`), or null. */
  const backToHerAt = (handle: CompanyData, replyRequestId: string) =>
    handle.records.ledger(replyRequestId).filter(e => REPLY_BACK_TO_HER.includes(e.action)).at(-1)?.at ?? null

  /** The thread went on: a message answering one the interaction already has. false: matched by pointer alone, nothing done. */
  function continueThread(companyId: string, handle: CompanyData, interaction: RecordRow, msg: IncomingMessage, outgoing: boolean, reporterId: string, reached: string[], how: ThreadMatch = { matched: 1, pointerOnly: false }): boolean {
    const at = clock.now()
    // Her own message: what is known about it, before it is kept (it must come after everything that came in).
    const own = outgoing ? ownMessageSeen(companyId, handle, interaction, msg, reporterId, how) : null
    // Not written to whoever wrote what came in (a message to someone else in a thread of several people), automatic, or
    // in another conversation of her mailbox (`isReplyOfOurs`): no reply of the company at all — nothing moves, no draft is put away, nothing of it is kept (a later judgement still sees the
    // thread waiting on her). The one rule (`addressedToSender`) for every path below: the 返事のお願い, 「返事は済み」 on
    // the tasks, thread-tidy's drafts, a message not judged yet. Matched by pointer alone: as unknown (false).
    if (own !== null && !isReplyOfOurs(own)) return !how.pointerOnly
    const answered = own !== null && answersThread(own, incomingOf(handle, interaction.id))
    const replies = replyRequestsOf(handle, interaction.id)
    // Who replied is named only when they can read the record (someone's own record never names another reader).
    const replier = outgoing ? memberOf(companyId, reporterId) : null
    const mayName = (id: string) => {
      const row = handle.records.byIds([id])[0]
      return !!replier && !!row && recordReader(replier, handle.scopes.listWithRules(), deps.concerned).record(row)
    }
    const ends = (r: ReturnType<typeof replyRequestsOf>[number]) => answered && own !== null
      && ownReplyEnds(own, { state: r.state, assignee: r.fields.assignee, readable: mayName(r.id), backToHerAt: backToHerAt(handle, r.id) })
    // Matched by its pointer alone: only her answer ending a 返事のお願い of hers does anything; else nothing is written or kept.
    if (how.pointerOnly && !replies.some(ends)) return false
    // A chat message matched by its pointer alone is not kept on the record: its id may still be another member's
    // mention in the same message (Slack lists the sender's own signal first), which must come in as theirs.
    if (!(how.pointerOnly && msg.channel === 'chat')) handle.inbox.insertMessage({
      channel: msg.channel, messageId: msg.messageId, interactionId: interaction.id, direction: outgoing ? 'out' : 'in', occurredAt: msg.occurredAt, seenAt: at,
      sourceRef: msg.sourceRef, reporterId, fromDigest: writerOf(msg, outgoing),
    })
    // Who their message reached reads it, also on a sent mail's 「やりとり」 the company's setting keeps from others
    // (outbound-mail.md "Who reads a sent mail": received mail is never narrowed by it).
    if (!outgoing) handle.inbox.addReached(interaction.id, reached)
    if (outgoing) {
      // Someone of the company replied in the thread (spec §7-3: 返事と終わりは別 — the AI checks, or the setting ends it).
      const close = settingsOf(companyId).memberReply === 'close'
      // Her own answer moved a 返事のお願い of hers (ended it, or her AI checks it): a meeting time it settled may go on her calendar.
      let answeredHers = false
      for (const r of replies) {
        // Hers, owed by her, answered (shared/core/reply-seen.ts): ended as her 「もう返した」 would (owner request
        // 2026-12-16), whatever the company's 「社内の誰かが返信したとき」 — that rule is for a colleague's reply and for what is
        // not known; never for a message matched by its pointer alone, nor one plainly no answer (`plainlyNoAnswer`).
        const end = ends(r)
        const owed = r.state === 'preparing' || r.state === 'open'
        const closes = close && !(own !== null && plainlyNoAnswer(own, backToHerAt(handle, r.id)))
        const to = end ? 'closed' : how.pointerOnly ? null : closes ? 'closed' : owed ? 'checking' : null
        if (to === null) continue
        const moved = deps.writer.transition(companyId, {
          recordId: r.id, action: INBOX_ACTIONS.memberReplied, expectedVersion: r.version, to,
          fields: { trigger_kind: 'our_reply', trigger_ref: msg.sourceRef, ...(replier && mayName(r.id) ? { replied_by: replier.userId } : {}) },
          actor: INBOX_ACTOR, note: end ? `${REPLIED_THERE[msg.channel]}${SEEN_AND_CLOSED}` : REPLIED_THERE[msg.channel], quiet: to === 'checking',
        })
        logFailure('member reply', moved)
        if (moved.ok && answered && r.fields.assignee === reporterId) answeredHers = true
      }
      // Her reply went out there: her drafts made before it are out of date (put away, or 「古いかも」 when she touched
      // one: thread-tidy.ts) — never offered to send as they were. (What is no reply — `isReplyOfOurs` — never got here.)
      tidyDrafts(companyId, handle, interaction.id, { kind: 'our_reply', at: msg.occurredAt, by: reporterId }, msg.messageId)
      // Not judged yet (or 確認待ち): the member answered it themselves — nothing is left to do.
      const cur = fieldsOf(handle, interaction.id)
      // Not one written before their newest message (a Sent mail reported late): that message is still to be judged.
      const newestIn = incomingOf(handle, interaction.id).at(-1)
      const before = newestIn !== undefined && Date.parse(msg.occurredAt) < Date.parse(newestIn.occurredAt)
      if (replies.length === 0 && !before && (cur.state === 'received' || cur.state === 'unsure')) {
        logFailure('replied before judged', deps.writer.transition(companyId, {
          recordId: interaction.id, action: INBOX_ACTIONS.memberReplied, expectedVersion: cur.version, to: 'handled',
          fields: { needs_reply: false }, actor: INBOX_ACTOR, note: REPLIED_THERE[msg.channel], quiet: true,
        }))
      }
      // Tasks made from the message: did the reply finish them? (Their AI checks; owner FB #19.)
      afterOwnReply(companyId, handle, interaction.id, reporterId, msg.channel, answeredHers)
      return true
    }
    // An automatic reply is no reply (spec §7-3).
    if (msg.automated || msg.bulk) return true
    // 返事待ち, or a nudge being drafted or handed over after 返事の見込み passed (B5): the reply came.
    const waiting = replies.filter(r => r.state === 'waiting_reply' || ((r.state === 'preparing' || r.state === 'open') && followingUp(handle, r.id)))
    for (const r of waiting) {
      const moved = deps.writer.transition(companyId, {
        recordId: r.id, action: INBOX_ACTIONS.replyArrived, expectedVersion: r.version, to: 'checking',
        fields: { trigger_kind: 'their_reply', trigger_ref: msg.sourceRef }, actor: INBOX_ACTOR, note: '',
        // The assignee hears 「返事が来た」 (notice `reply_arrived`); the AI's check is their AI's turn.
        // A mail we sent first from a task: that task's assignee hears it too (a notice reaches only a reader).
        notify: [...(typeof r.fields.assignee === 'string' ? [r.fields.assignee] : []), ...taskAssigneeOf(handle, r.id)],
      })
      logFailure('reply arrived', moved)
      // A nudge drafted for it is no longer wanted: never offered to send.
      // The nudge's drafts: out of date now — put away or marked by the one rule below (never one a person touched, never one being sent).
    }
    // A newer message of theirs: a reply drafted for an earlier one is out of date (thread-tidy.ts).
    tidyDrafts(companyId, handle, interaction.id, { kind: 'their_message', at: msg.occurredAt }, msg.messageId)
    if (replies.length > 0) return true
    // Nothing open about it: a handled interaction is the AI's to judge again — and no longer the
    // member's 「済んだ」 (`settled_by`, interaction 6: what 今日終わったこと lists).
    const cur = fieldsOf(handle, interaction.id)
    if (cur.state === 'handled' && typeof cur.fields.assignee === 'string') {
      logFailure('continued', deps.writer.transition(companyId, {
        recordId: interaction.id, action: INBOX_ACTIONS.continued, expectedVersion: cur.version, to: 'received', actor: INBOX_ACTOR, note: '', quiet: true,
        ...(cur.fields.settled_by ? { fields: { settled_by: null } } : {}),
      }))
    }
    return true
  }

  /**
   * The member's own 来た連絡 in the thread her own message names by pointer (`inOwnThread`). Only her own records whose
   * first message her own connector read: never another member's, a department's, or one read from someone else's
   * mailbox. More than one is not sure (`answersThread` wants one).
   */
  function ownThreadOf(handle: CompanyData, msg: IncomingMessage, reporterId: string): RecordRow[] {
    const own = { replierId: reporterId, channel: msg.channel, threadRef: msg.threadRef ?? null }
    const found = handle.records.candidates({
      types: ['interaction'], fields: [{ name: 'thread_ref', values: [own.threadRef] }, { name: 'assignee', values: [reporterId] }],
      notOwnerOnlyOfOthers: reporterId,
    }, THREAD_MATCH_MAX)
    // Cut at the limit: another one of hers may lie past it, so which one it answers is not known.
    if (found.length >= THREAD_MATCH_MAX) return []
    return handle.records.byIds(found.map(r => r.id)).filter(row => {
      if (row.type !== 'interaction' || row.removedAt !== null) return false
      const cur = fieldsOf(handle, row.id)
      const first = handle.inbox.messagesOf(row.id).find(m => m.sourceRef !== null && m.sourceRef === cur.fields.source_ref)
      return inOwnThread(own, {
        personalOwner: row.personalOwner, assignee: cur.fields.assignee, channel: cur.fields.channel, threadRef: cur.fields.thread_ref,
        firstReporterId: first?.reporterId ?? null,
      })
    })
  }

  /** One message (inbox.md "Receiving"): never throws; the outcome is a word, nothing of the message. */
  function receive(companyId: string, reporterId: string, raw: unknown, departmentOnly = false): IntakeOutcome {
    const msg = readMessage(raw)
    if (!msg) { logWarn('inbox', 'a message without the required pointers was skipped'); return 'skipped' }
    const handle = handleOf(companyId)
    if (!handle.records.settings().enabled) return 'skipped'
    // The inbox turned off: nothing comes in (Slack's signals, our own replies) until it is on again.
    if (!featureOn(companyId)) return 'skipped'
    if (deps.roleOf(companyId, reporterId) === null) return 'skipped'
    const known = handle.inbox.message(msg.channel, msg.messageId)
    if (known) {
      // The same message in another member's mailbox (Bcc, a list): it reached them too.
      if (known.direction === 'in' && msg.outgoing !== true) handle.inbox.addReached(known.interactionId, [reporterId])
      return 'duplicate'
    }
    const settings = settingsOf(companyId)
    const members = deps.memberAddresses(companyId)
    const byEmail = new Map<string, string>()
    for (const m of members) { const e = normalizeEmail(m.email); if (e && !byEmail.has(e)) byEmail.set(e, m.userId) }
    const [from] = matchParties(companyId, [msg.from], byEmail)
    const to = matchParties(companyId, msg.to, byEmail)
    const cc = matchParties(companyId, msg.cc ?? [], byEmail)
    // Ours only when the connector says so: the member's own Sent label (Gmail), their own Slack
    // message, a mail ACB sent. A From header naming a member proves nothing (forwarded, spoofed):
    // such a message is neither ours nor theirs — it moves nothing and nothing of it is kept, so the
    // sender's own Sent copy (reported by that member) is still taken when it comes (audit B-M3).
    const outgoing = msg.outgoing === true
    if (!outgoing && from.memberId !== null) return 'skipped'

    // A thread the company already has: the same interaction — when it concerns its owner.
    const recipients = new Set([...to, ...cc].map(p => p.memberId).filter((m): m is string => !!m))
    const reporterAndRecipients = new Set([reporterId, ...recipients])
    const reporter = memberOf(companyId, reporterId)
    const inRowsAudience = (row: RecordRow, userId: string) => { const m = memberOf(companyId, userId); return m !== null && inAudience(row.audience, m) }
    const reporterReads = (row: RecordRow) => !!reporter && recordReader(reporter, handle.scopes.listWithRules(), deps.concerned).record(row)
    const eligible: RecordRow[] = []
    for (const id of handle.inbox.interactionsOf(msg.channel, msg.references ?? [])) {
      const row = handle.records.byIds([id])[0]
      if (!row || row.removedAt !== null || row.type !== 'interaction') continue
      if (departmentOnly && row.personalOwner !== null) continue
      // Someone's own interaction takes the other side's message only when it reached its owner
      // (a reply that went to another member alone is not the owner's to hear of).
      if (!outgoing && row.personalOwner !== null && !reporterAndRecipients.has(row.personalOwner)) continue
      // A members-only one only when it reached someone on its list (never as if it were the company's).
      if (row.members !== null && ![...reporterAndRecipients].some(u => onList(row, u))) continue
      // One with an audience (records.md "Audiences") likewise: only when it reached someone in it.
      if (row.audience !== null && ![...reporterAndRecipients].some(u => inRowsAudience(row, u))) continue
      // The reporter's own message (their Sent mail, their own chat message) touches only a record
      // they read: another member's sent mail never moves someone else's records. Nothing is kept,
      // so the copy that reached the owner (their inbox) is still taken when it comes.
      // One exception: a member's own sent reply that went to the record's owner (To / CC of their
      // Sent mail — they did send it to her) counts in her own thread (owner FB #19).
      if (outgoing && !reporterReads(row) && !(row.personalOwner !== null && recipients.has(row.personalOwner))) continue
      eligible.push(row)
    }
    // Its references may name more than one 来た連絡 it may join (a thread that split): then none is sure to be the one it
    // answers. Only those counted: one it may not join is as unknown (its existence never changes the outcome).
    if (eligible.length > 0) {
      continueThread(companyId, handle, eligible[0], msg, outgoing, reporterId, [...reporterAndRecipients], { matched: eligible.length, pointerOnly: false })
      return 'continued'
    }
    // A member's plain (unthreaded) message in a chat DM answers the latest message they got there
    // within DM_REPLY_WINDOW_MS (Slack DMs are seldom threaded).
    if (outgoing && msg.channel === 'chat' && (msg.references ?? []).length === 0) {
      const dm = dmChannelOf(msg.messageId)
      const since = new Date(Date.parse(msg.occurredAt) - DM_REPLY_WINDOW_MS).toISOString()
      const last = dm ? handle.inbox.latestIncoming('chat', `${dm}:`, since, msg.occurredAt) : null
      const row = last ? handle.records.byIds([last.interactionId])[0] : undefined
      if (row && row.removedAt === null && row.type === 'interaction' && (row.personalOwner === null || row.personalOwner === reporterId)
        && (row.members === null || onList(row, reporterId)) && inRowsAudience(row, reporterId)) {
        continueThread(companyId, handle, row, msg, outgoing, reporterId, [...reporterAndRecipients])
        return 'continued'
      }
    }
    // Her own message with no reference ACB knows, in the thread of a 来た連絡 of her own (a Slack thread whose root
    // never came in, a new mail in the same Gmail conversation): matched by its thread pointer, only after what came in.
    if (outgoing && !departmentOnly && msg.threadRef) {
      const rows = ownThreadOf(handle, msg, reporterId)
      if (rows.length === 1 && continueThread(companyId, handle, rows[0], msg, outgoing, reporterId, [...reporterAndRecipients], { matched: 1, pointerOnly: true })) return 'continued'
    }
    // What the company sends is not intake (a sent mail's receipt is the mail service's).
    if (outgoing) return 'skipped'

    const decision = routeIncoming(settings, {
      from, to, cc, reporterId, bulk: msg.bulk === true, automated: msg.automated === true, spam: msg.spam === true,
      // 社内どうし is mail's rule: a colleague's Slack DM or mention to the member is what chat intake is for.
      internalDomains: msg.channel === 'email' ? companyDomains(settings, members.map(m => m.email)) : [],
    })
    if (decision.kind === 'skip') return 'skipped'
    // The one it came to takes nothing in (「使う記録」) — also when another member's mailbox brought it.
    if (decision.kind === 'member' && (departmentOnly || !takesFor(companyId, decision.owner))) return 'skipped'

    const title = oneLine(msg.subject ?? '', INBOX_LIMITS.title) || SUBJECT_NONE
    const owner = decision.kind === 'member' ? memberOf(companyId, decision.owner) : null
    if (decision.kind === 'member' && !owner) return 'skipped'
    // One flow, one card (thread-tidy.ts): her own card of the same thread / DM / conversation, still in front of her,
    // takes the newer message (its history keeps the earlier ones) instead of a second card.
    if (owner && decision.kind === 'member' && decision.state === 'received' && !departmentOnly) {
      const into = foldInto(handle, msg, owner.userId, reporterId)
      if (into) {
        const cur = fieldsOf(handle, into.id)
        logFailure('flow joined', deps.writer.transition(companyId, {
          recordId: into.id, action: INBOX_ACTIONS.flowJoined, expectedVersion: cur.version, to: null,
          actor: INBOX_ACTOR, note: THREAD_TIDY_WORDS.joined, quiet: true,
        }))
        continueThread(companyId, handle, into, msg, false, reporterId, [...reporterAndRecipients])
        return 'continued'
      }
    }
    const fields: Record<string, LedgerValue> = {
      occurred_at: msg.occurredAt,
      channel: msg.channel === 'email' ? 'email' : 'chat',
      // Chat: the sender's name only (the app shows 「<name> から」; a Slack user id says nothing to a member).
      counterpart_text: msg.channel === 'chat'
        ? oneLine(msg.from.name ?? '', 200) || null
        : oneLine(msg.from.name ? `${msg.from.name} <${from.address ?? ''}>` : from.address ?? '', 200) || null,
      source_ref: msg.sourceRef,
      message_id: msg.messageId.slice(0, 500),
      thread_ref: msg.threadRef ?? null,
      from_address: (from.address ?? '').slice(0, 320) || null,
      to_addresses: addressList(to),
      cc_addresses: addressList(cc),
      intake_reason: decision.reason,
    }
    if (owner) { fields.assignee = owner.userId; fields.next_actor = owner.userId }
    const state = decision.kind === 'member' ? decision.state : 'unclaimed'
    const made = deps.writer.create(companyId, {
      type: 'interaction', title,
      ...(owner ? { personalOwner: owner.userId } : { folder: decision.kind === 'department' ? decision.folder : null }),
      fields,
      links: owner ? { counterpart: counterpartOf(owner, from.address) } : {},
      actor: INBOX_ACTOR,
      state,
      // 「届いた」 is the AI's turn and 「やることにしなかった」 nobody's: no notice. 確認待ち tells its owner (`intake_unsure`).
      quiet: state !== 'unsure',
    })
    if (!made.ok) { logFailure('interaction', made); return 'skipped' }
    handle.inbox.insertMessage({
      channel: msg.channel, messageId: msg.messageId, interactionId: made.record.id, direction: 'in', occurredAt: msg.occurredAt, seenAt: clock.now(),
      sourceRef: msg.sourceRef, reporterId, fromDigest: writerOf(msg, false),
    })
    return 'created'
  }

  /**
   * We sent first and wait for their answer (outbound-mail.md "Waiting for their answer"): our own
   * message joins the interaction the mail service recorded for it (its id is what their reply
   * references), and a 返事のお願い starts in 返事待ち until `waitUntil` for the sender — placed like
   * the interaction, linked to it, its まとまり, the 相手 (the interaction's, else 名寄せ of `to`) and
   * the task the mail came from. From here the machinery is the usual one: their reply → `checking`,
   * silence past `waitUntil` → the clock's follow-up (B5). Never throws; null when nothing was made.
   */
  function awaitOwnMessage(input: OwnMessageAwaiting): string | null {
    const { companyId, userId } = input
    const handle = handleOf(companyId)
    if (!handle.records.settings().enabled) return null
    if (!featureOn(companyId)) return null
    const member = memberOf(companyId, userId)
    if (!member) return null
    const interaction = handle.records.byIds([input.interactionId])[0]
    if (!interaction || interaction.removedAt !== null || interaction.type !== 'interaction') return null
    if (handle.inbox.message(input.channel, input.messageId)) return null
    handle.inbox.insertMessage({
      channel: input.channel, messageId: input.messageId, interactionId: interaction.id, direction: 'out', occurredAt: input.occurredAt, seenAt: clock.now(),
      sourceRef: input.sourceRef, reporterId: userId,
    })
    const links = handle.records.linksFrom([interaction.id])
    const linked = (name: string) => links.filter(l => l.name === name && l.targetId).map(l => l.targetId as string).slice(0, 1)
    const counterpart = linked('counterpart').length > 0 ? linked('counterpart') : counterpartOf(member, input.to)
    // The task only when the sender reads it (the mail service checked; checked again here).
    const task = input.taskId ? readable(member, input.taskId, 'task') : null
    const made = deps.writer.create(companyId, {
      type: 'reply_request', title: oneLine(input.title, INBOX_LIMITS.title) || SUBJECT_NONE,
      ...placeOfRow(interaction),
      fields: {
        assignee: userId, occurred_at: input.occurredAt, wait_until: input.waitUntil,
        waiting_on: oneLine(input.waitingOn, 200) || null, end_condition: AWAITED_END_CONDITION,
      },
      links: { interaction: [interaction.id], counterpart, bundle: linked('bundle'), ...(task ? { task: [task.row.id] } : {}) },
      actor: { id: userId, kind: 'human', source: null }, state: 'waiting_reply',
      // The sender chose it on the send screen: nobody else's turn, nothing to tell.
      quiet: true,
    })
    if (!made.ok) { logFailure('awaited reply request', made); return null }
    return made.record.id
  }

  /**
   * The connected services whose notification mails the member's mail intake leaves out (owner FB
   * #18, inbox.md "Notification mails of connected services"): a built-in connector's senders while
   * it serves the role whose own intake brings the thing in (Slack's only for a member whose grant
   * reads), and what installed, on connector plugins declare. A failing lookup leaves that one out
   * (the mail is then taken in as before: never lost).
   */
  async function notifiersFor(companyId: string, userId: string): Promise<ConnectedNotifier[]> {
    const out: ConnectedNotifier[] = []
    if (deps.roles) {
      for (const [connectorId, entries] of Object.entries(BUILTIN_NOTIFICATION_SENDERS)) {
        for (const e of entries) {
          const r = await deps.roles.resolve(companyId, e.role, e.operation).catch(() => null)
          if (!r?.ok || r.connectorId !== connectorId) continue
          if (e.perMember && !deps.connectorReadsFor?.(companyId, userId, connectorId)) continue
          out.push({ service: e.service, from: e.from, sender: e.sender })
        }
      }
    }
    if (deps.pluginNotifiers) out.push(...await deps.pluginNotifiers(companyId).catch(() => []))
    return out
  }

  // -------------------------------------------------------------------------------------------
  // Mail archived in the mailbox (owner decision 2026-11-05, inbox.md "Mail archived in the mailbox").

  /** Records already checked at a cursor the poll could not finish in one look (memory only: a restart checks again). */
  const checkedAt = new Map<string, Set<string>>()
  /** Interactions whose mailbox follow-up is running: a second one at once does nothing (one call, one notice). */
  const inFlight = new Set<string>()

  /** Archive calls still running (afterAct cannot wait for Google): tests and shutdown wait on them. */
  const running = new Set<Promise<void>>()
  const track = (p: Promise<void>) => {
    const done = p.catch(e => { logWarn('inbox', 'mailbox follow-up failed', { error: logErrorName(e) }) }).finally(() => { running.delete(done) })
    running.add(done)
  }

  /**
   * The mailbox an email interaction's pointer is in, when it is its owner's own: the record is
   * someone's own (`personal_owner`), its first message was reported by that same member (their
   * poll read it from their mailbox), and it has a thread pointer. Anything else (a department's
   * mail, mail read from another member's mailbox, rows from before the reporter was kept): null —
   * never another member's permission.
   */
  function ownMailbox(handle: CompanyData, row: RecordRow): { owner: string; threadRef: string; fields: Record<string, LedgerValue>; state: string | null; version: number } | null {
    if (row.type !== 'interaction' || row.removedAt !== null || row.personalOwner === null) return null
    const cur = fieldsOf(handle, row.id)
    const threadRef = str(cur.fields.thread_ref)
    if (cur.fields.channel !== 'email' || !threadRef || cur.fields.assignee !== row.personalOwner) return null
    const first = handle.inbox.messagesOf(row.id).find(m => m.sourceRef !== null && m.sourceRef === cur.fields.source_ref)
    if (!first || first.reporterId !== row.personalOwner) return null
    return { owner: row.personalOwner, threadRef, fields: cur.fields, state: cur.state, version: cur.version }
  }

  /** Work still open about a message: a task made from it not finished, or a 返事のお願い not ended. */
  function openWork(handle: CompanyData, interactionId: string): { tasks: number; replies: number } {
    const taskIds = handle.records.candidates({ types: ['task'], link: { name: 'interaction', id: interactionId } }, 50).map(r => r.id)
    const states = handle.records.byIds(taskIds).filter(r => r.removedAt === null).map(r => fieldsOf(handle, r.id).state ?? '')
    const replies = replyRequestsOf(handle, interactionId).filter(r => !REPLY_FINAL.includes(r.state ?? '')).length
    return { tasks: states.filter(st => !TASK_FINAL.includes(st)).length, replies }
  }

  /** When the newest message of the thread was seen (later entries are about what is there now). */
  const lastSeenOf = (handle: CompanyData, id: string) => handle.inbox.messagesOf(id).map(m => m.seenAt).sort().at(-1) ?? ''

  /** ACB archived it there since the thread's newest message (`archived_there`). */
  const archivedByUsSince = (handle: CompanyData, id: string) => {
    const since = lastSeenOf(handle, id)
    return handle.records.ledger(id).some(e => e.action === INBOX_ACTIONS.archivedThere && e.at >= since)
  }

  /** The member undid an entry with this action since the thread's newest message: they want it as it is. */
  function undoneSince(handle: CompanyData, id: string, action: string): boolean {
    const ledger = handle.records.ledger(id)
    const since = lastSeenOf(handle, id)
    return ledger.some(e => e.action === 'undo' && e.at >= since && ledger.find(x => x.version === e.reversesVersion)?.action === action)
  }

  /**
   * Gmail → ACB: the member's mail left their mailbox inbox (archived, trashed, deleted there). Nothing
   * was made from it → closed (`left_inbox`, as the inbox — never the member; `settled_by` untouched)
   * and its owner told with ［元に戻す］; a task or 返事のお願い still open → only the note
   * 「Gmail ではアーカイブ済み」 (people who keep an empty inbox archive mail that still needs work).
   */
  function mailLeftInbox(companyId: string, handle: CompanyData, row: RecordRow, label: string): 'closed' | 'noted' | 'none' {
    const mine = ownMailbox(handle, row)
    if (!mine) return 'none'
    // ACB took it out of the mailbox itself (the member closed it here, then may have taken that
    // back): the mailbox's change is ours — never a reason to close or note it again.
    if (archivedByUsSince(handle, row.id)) return 'none'
    const work = openWork(handle, row.id)
    const note = leftInboxNote(label)
    if (work.tasks > 0 || work.replies > 0) {
      const since = lastSeenOf(handle, row.id)
      if (handle.records.ledger(row.id).some(e => e.action === INBOX_ACTIONS.leftInboxNoted && e.at >= since)) return 'none'
      const r = deps.writer.transition(companyId, { recordId: row.id, action: INBOX_ACTIONS.leftInboxNoted, expectedVersion: mine.version, to: null, actor: INBOX_ACTOR, note, quiet: true })
      logFailure('left inbox noted', r)
      return r.ok ? 'noted' : 'none'
    }
    if (!LEFT_CLOSES_FROM.includes(mine.state ?? '')) return 'none'
    // The member took a close like this back: it stays open until the thread goes on.
    if (undoneSince(handle, row.id, INBOX_ACTIONS.leftInbox)) return 'none'
    const r = deps.writer.transition(companyId, {
      recordId: row.id, action: INBOX_ACTIONS.leftInbox, expectedVersion: mine.version, to: 'handled', actor: INBOX_ACTOR, note,
      // Its owner hears it, with ［元に戻す］ (the undo of this entry, UNDO_BY_ASSIGNEE).
      notify: [mine.owner],
    })
    logFailure('left inbox', r)
    return r.ok ? 'closed' : 'none'
  }

  /** The member's own email interactions worth checking: what a left inbox would close or note. */
  function leftWatched(handle: CompanyData, userId: string, threadRefs: string[] | null): Array<{ row: RecordRow; threadRef: string }> {
    const rows = handle.records.byIds(handle.records.candidates({
      types: ['interaction'], states: LEFT_WATCHED_STATES,
      fields: [{ name: 'assignee', values: [userId] }, ...(threadRefs ? [{ name: 'thread_ref', values: threadRefs.slice(0, 500) }] : [])],
    }, 200).map(r => r.id))
    const out: Array<{ row: RecordRow; threadRef: string }> = []
    for (const row of rows) {
      const mine = ownMailbox(handle, row)
      if (!mine || mine.owner !== userId) continue
      if (archivedByUsSince(handle, row.id)) continue
      const work = openWork(handle, row.id)
      const open = work.tasks > 0 || work.replies > 0
      if (!open && !LEFT_CLOSES_FROM.includes(mine.state ?? '')) continue
      // Noted already for this thread state: nothing more to do with it.
      if (open && handle.records.ledger(row.id).some(e => e.action === INBOX_ACTIONS.leftInboxNoted && e.at >= lastSeenOf(handle, row.id))) continue
      out.push({ row, threadRef: mine.threadRef })
    }
    return out
  }

  /**
   * One member's look at what left their mailbox inbox (the poll, after reading new mail): the
   * source's change log since the stored cursor names the conversations; only the member's own
   * watched records among them are checked (`inInbox`, at most LEFT_CHECK_MAX). Without a cursor (or
   * one too old) the watched records themselves are checked, newest first, within the same limit.
   * The cursor moves only after a successful look.
   */
  async function syncLeft(companyId: string, userId: string, source: InboxSource): Promise<number> {
    if (!source.leftSince || !source.inInbox) return 0
    const handle = handleOf(companyId)
    const conn = handle.inbox.connection(userId, 'email')
    if (!conn) return 0
    const look = await source.leftSince(companyId, userId, conn.leftCursor ?? null).catch(() => 'not-connected' as const)
    if (look === 'not-connected') return 0
    const watched = (look.threadRefs === null || look.threadRefs.length > 0) ? leftWatched(handle, userId, look.threadRefs) : []
    // More than one look checks: the ones not checked yet at this starting point go first, and the
    // cursor stays until every one was checked (the next polls go on), so none is skipped.
    const key = `${companyId}|${userId}|${conn.leftCursor ?? ''}`
    const seen = checkedAt.get(key) ?? new Set<string>()
    const pending = watched.filter(w => !seen.has(w.row.id))
    const checked = (pending.length > 0 ? pending : watched).slice(0, LEFT_CHECK_MAX)
    const finished = pending.length <= LEFT_CHECK_MAX
    let changed = 0
    if (checked.length > 0) {
      const state = await source.inInbox(companyId, userId, [...new Set(checked.map(c => c.threadRef))]).catch(() => 'not-connected' as const)
      if (state === 'not-connected') return 0
      for (const c of checked) {
        if (state[c.threadRef] !== false) continue
        if (mailLeftInbox(companyId, handle, c.row, source.label ?? DEFAULT_MAILBOX_LABEL) !== 'none') changed++
      }
    }
    if (!finished) {
      for (const c of checked) seen.add(c.row.id)
      checkedAt.set(key, seen)
      logInfo('inbox', 'mail left the inbox: some left for the next look', { left: pending.length - checked.length })
      return changed
    }
    checkedAt.delete(key)
    handle.inbox.setLeftCursor(userId, 'email', look.cursor)
    return changed
  }

  /**
   * ACB → Gmail (owner decision 2026-11-05, opt-in): a message its owner closed here — their own
   * 「済んだ」, 「取り込まない」 or another action of theirs into 対応済み / やることにしなかった, or every
   * task made from it finished — is archived in their own mailbox with their own permission (the
   * source refuses without it: `not-allowed`, nothing sent). Never when work is still open, never
   * when the inbox closed it because the mailbox had already archived it (no loop), never twice
   * for the same thread state, never another member's mailbox.
   */
  async function archiveThere(companyId: string, interactionId: string): Promise<void> {
    const flight = `${companyId}|${interactionId}`
    if (inFlight.has(flight)) return
    inFlight.add(flight)
    try { await archiveThereOnce(companyId, interactionId) } finally { inFlight.delete(flight) }
  }

  /**
   * What a close takes out of the mailbox inbox: the incoming messages ACB took in from the owner's own
   * mailbox (never their own Sent mail), oldest first; the newest `ARCHIVE_MESSAGES_MAX` are tried and
   * `left` counts the rest.
   */
  function archivable(handle: CompanyData, interactionId: string, owner: string): { refs: string[]; left: number } {
    const all = handle.inbox.messagesOf(interactionId).filter(m => m.direction === 'in' && m.reporterId === owner && m.sourceRef !== null).map(m => m.sourceRef as string)
    const refs = all.slice(-ARCHIVE_MESSAGES_MAX)
    return { refs, left: all.length - refs.length }
  }

  async function archiveThereOnce(companyId: string, interactionId: string): Promise<void> {
    const handle = handleOf(companyId)
    const row = handle.records.byIds([interactionId])[0]
    if (!row) return
    const mine = ownMailbox(handle, row)
    if (!mine || !CLOSED_STATES.includes(mine.state ?? '')) return
    const work = openWork(handle, interactionId)
    if (work.tasks > 0 || work.replies > 0) return
    const ledger = handle.records.ledger(interactionId)
    const since = lastSeenOf(handle, interactionId)
    // The mailbox had archived it already (the inbox closed or noted it for that): nothing to do
    // there — and no loop. Once per thread state: archived since its newest message, or put back.
    const already = [INBOX_ACTIONS.leftInbox, INBOX_ACTIONS.leftInboxNoted, INBOX_ACTIONS.archivedThere] as string[]
    if (ledger.some(e => already.includes(e.action) && e.at >= since)) return
    const source = await sourceFor(companyId)
    if (!source?.archive) return
    // Only the incoming messages ACB took in, and of those only the ones in the inbox now: a reply that
    // came since the last poll, the member's own Sent mail and what they archived themselves stay as they are.
    const { refs, left } = archivable(handle, interactionId, mine.owner)
    if (refs.length === 0) return
    const r = await source.archive(companyId, mine.owner, refs, false)
    if (r.stop === 'failed') logWarn('inbox', 'archiving in the mailbox stopped partway', { done: r.changed.length, of: refs.length })
    // Nothing changed (not allowed, nothing in the inbox, or the first call failed): nothing to tell.
    if (r.changed.length === 0) return
    const label = source.label ?? DEFAULT_MAILBOX_LABEL
    const partly = r.stop !== null || left > 0
    // Written meanwhile (another follow-up of the same close): one entry, one notice — ours goes back. Taken back while
    // Google answered (her 「済んだ」 undone, a task or 返事のお願い open again): no note on a record that is open — ours goes back.
    const after = lastSeenOf(handle, interactionId)
    const nowRow = handle.records.byIds([interactionId])[0]
    const nowMine = nowRow ? ownMailbox(handle, nowRow) : null
    const nowWork = openWork(handle, interactionId)
    const stillClosed = !!nowMine && CLOSED_STATES.includes(nowMine.state ?? '') && nowWork.tasks === 0 && nowWork.replies === 0
    const written = !stillClosed || handle.records.ledger(interactionId).some(e => e.action === INBOX_ACTIONS.archivedThere && e.at >= after) ? null
      : deps.writer.transition(companyId, {
        recordId: interactionId, action: INBOX_ACTIONS.archivedThere, expectedVersion: fieldsOf(handle, interactionId).version, to: null, actor: INBOX_ACTOR,
        note: partly ? archivedPartlyNote(label) : archivedThereNote(label),
        // Its owner hears it, with ［元に戻す］: the undo of this entry puts back exactly what it changed (afterAct).
        notify: [mine.owner],
      })
    if (written?.ok) {
      handle.inbox.putArchived(interactionId, written.entry.version, r.changed)
      return
    }
    if (written) logFailure('archived there', written)
    // No entry to undo it by: what was taken out goes back (never archived without a notice and an undo).
    const back = await source.archive(companyId, mine.owner, r.changed, true)
    if (back.changed.length < r.changed.length) logWarn('inbox', 'putting back an archive with no entry stopped', { done: back.changed.length, of: r.changed.length })
  }

  /** ［元に戻す］ of 「Gmail でもアーカイブしました」: exactly the messages that entry took out go back in the inbox. */
  async function unarchiveThere(companyId: string, interactionId: string, entryVersion: number): Promise<void> {
    const handle = handleOf(companyId)
    const row = handle.records.byIds([interactionId])[0]
    const mine = row ? ownMailbox(handle, row) : null
    const refs = handle.inbox.archived(interactionId, entryVersion) ?? []
    const source = mine && refs.length > 0 ? await sourceFor(companyId) : null
    if (!mine || !source?.archive) return
    const r = await source.archive(companyId, mine.owner, refs, true)
    if (r.stop === null) return
    logWarn('inbox', 'putting the mail back in the mailbox stopped', { done: r.changed.length, of: refs.length })
    const now = fieldsOf(handle, interactionId)
    logFailure('unarchive failed', deps.writer.transition(companyId, {
      recordId: interactionId, action: INBOX_ACTIONS.unarchiveFailed, expectedVersion: now.version, to: null, actor: INBOX_ACTOR,
      note: unarchiveFailedNote(source.label ?? DEFAULT_MAILBOX_LABEL), quiet: true,
    }))
  }

  /**
   * Which closes archive the mail there (afterAct): on an interaction, its owner's own action (a
   * person — never the AI's judgement, the inbox or the clock) into 対応済み / やることにしなかった;
   * on a task made from a message, reaching 完了 (its message is then checked: closed, every task
   * finished, at least one done). The undo of 「…でもアーカイブしました」 puts it back.
   */
  /**
   * The person's own act: their press, or their own AI at their request (records.md "The AI at the member's request",
   * owner decision 2026-11-26: such a close behaves exactly like the member pressing it, the archive included).
   */
  const personsOwnAct = (entry: { actorId: string; actorKind: string; askedBy?: string | null }) =>
    entry.actorKind === 'human' || (entry.actorKind === 'ai' && typeof entry.askedBy === 'string' && entry.askedBy === entry.actorId)

  function mailboxFollowUp(companyId: string, change: { type: string; entry: { recordId: string; action: string; actorId: string; actorKind: string; fromState: string | null; toState: string | null; reversesVersion?: number | null; askedBy?: string | null } }): void {
    const { type, entry } = change
    const handle = handleOf(companyId)
    if (type === 'interaction') {
      if (entry.action === 'undo') {
        const reversed = handle.records.ledger(entry.recordId).find(e => e.version === entry.reversesVersion)
        if (reversed?.action === INBOX_ACTIONS.archivedThere) track(unarchiveThere(companyId, entry.recordId, reversed.version))
        return
      }
      const row = handle.records.byIds([entry.recordId])[0]
      if (!row || !personsOwnAct(entry) || entry.actorId !== row.personalOwner) return
      if (entry.toState === null || entry.toState === entry.fromState || !CLOSED_STATES.includes(entry.toState)) return
      track(archiveThere(companyId, entry.recordId))
      return
    }
    // A task a person completed — or their own AI at their request (the AI's own completion, the reply check, is not their say).
    if (type === 'task' && entry.toState === 'done' && entry.fromState !== 'done' && entry.action !== 'undo' && personsOwnAct(entry)) {
      for (const l of handle.records.linksFrom([entry.recordId])) {
        if (l.name === 'interaction' && l.targetId) track(archiveThere(companyId, l.targetId))
      }
    }
  }

  /** The role's connector for the inbox's channel, or why there is none. */
  async function sourceFor(companyId: string): Promise<InboxSource | null> {
    if (!deps.roles) return null
    const r = await deps.roles.resolve(companyId, 'mail', 'read')
    return r.ok ? sources.get(r.connectorId) ?? null : null
  }

  function status(member: Member): InboxStatus {
    const inbox = handleOf(member.companyId).inbox
    return {
      connections: inbox.connections(member.userId).map(c => ({ channel: c.channel, connectedAt: c.connectedAt, checkedUntil: c.checkedUntil })),
      gaps: inbox.gaps(member.userId).map(g => ({ channel: g.channel, from: g.from, to: g.to })),
    }
  }

  function view(member: Member): InboxSettingsView {
    const stored = handleOf(member.companyId).inbox.settings()
    return { settings: settingsOf(member.companyId), canEdit: hasFullAccess(member.role), updatedAt: stored?.updatedAt ?? null, updatedBy: stored?.updatedBy ?? null }
  }

  /**
   * One poll of one member's mail (the server clock): the window from where
   * the last one got to, at most 7 days back — a longer break is kept as an
   * unchecked gap, shown to the member, never silently skipped.
   */
  async function poll(companyId: string, userId: string): Promise<{ read: number; outcome: 'done' | 'not-connected' | 'no-source' | 'turned-off' }> {
    const handle = handleOf(companyId)
    const conn = handle.inbox.connection(userId, 'email')
    if (!conn) return { read: 0, outcome: 'not-connected' }
    const reads = mailOf(companyId, userId)
    if (reads === 'none') return { read: 0, outcome: 'turned-off' }
    if (reads === 'unknown') return { read: 0, outcome: 'not-connected' }
    const source = await sourceFor(companyId)
    if (!source) return { read: 0, outcome: 'no-source' }
    const startedMs = clock.nowMs()
    const window = pollWindow(conn.checkedUntil, startedMs)
    // A little before the window too (mail listed late keeps its earlier time; seen ones are
    // `duplicate`), never before the connection unless the window itself is (「過去7日を見直す」).
    const fromMs = Date.parse(window.from)
    const since = new Date(Math.max(fromMs - INBOX_POLL_OVERLAP_MS, Math.min(fromMs, Date.parse(conn.connectedAt)))).toISOString()
    let listed: Awaited<ReturnType<InboxSource['listSince']>>
    try {
      listed = await source.listSince(companyId, userId, since, reads === 'all' ? undefined : reads.sharedOnly)
    } catch {
      return { read: 0, outcome: 'not-connected' }
    }
    if (listed === 'not-connected' || mailOf(companyId, userId) === 'unknown') return { read: 0, outcome: 'not-connected' }
    const messages = Array.isArray(listed) ? listed : listed.messages
    if (window.gap) handle.inbox.addGap({ userId, channel: 'email', from: window.gap.from, to: window.gap.to, notedAt: clock.now() })
    // The source stopped at its limit: what came before its oldest is an unchecked gap, never skipped silently.
    if (!Array.isArray(listed) && Date.parse(listed.readFrom) > fromMs) {
      handle.inbox.addGap({ userId, channel: 'email', from: window.from, to: new Date(Date.parse(listed.readFrom)).toISOString(), notedAt: clock.now() })
    }
    // A connected service's notification mail (a Meet note, a calendar invitation, a Slack mention
    // digest, a plugin service's notice) is not taken in: that service's own intake brings it in.
    // Decided from From / Sender only; nothing is written, and only counts are logged.
    const notifiers = messages.length > 0 ? await notifiersFor(companyId, userId) : []
    const left = new Map<string, number>()
    for (const m of messages) {
      const parsed = notifiers.length > 0 ? readMessage(m) : null
      const service = parsed?.channel === 'email' ? notificationServiceOf({ from: parsed.from.address, sender: parsed.senderAddress }, notifiers) : null
      if (service) { left.set(service, (left.get(service) ?? 0) + 1); continue }
      receive(companyId, userId, m, reads !== 'all')
    }
    for (const [service, count] of left) logInfo('inbox', 'notification mails of a connected service left out', { service: logId(service), count })
    handle.inbox.setCheckedUntil(userId, 'email', new Date(startedMs).toISOString())
    // What left the mailbox inbox since the last look (owner decision 2026-11-05): closed or noted here.
    if (reads === 'all') await syncLeft(companyId, userId, source).catch(() => 0)
    return { read: messages.length, outcome: 'done' }
  }

  /**
   * The member can be read (the poll, when the source says they are ready): a first
   * connection starts now (no reading back: spec §7-1); a reconnection keeps where the
   * last poll got to, so the next poll reads back up to 7 days.
   */
  function connect(companyId: string, userId: string, channel: InboxChannel): void {
    const now = clock.now()
    const existing = handleOf(companyId).inbox.connection(userId, channel)
    handleOf(companyId).inbox.putConnection({ userId, channel, connectedAt: now, checkedUntil: existing?.checkedUntil ?? now })
  }

  return {
    settingsOf,

    /** The company's own mail domains (the settings' and the members' own, never free mail): who is 身内 by mail. */
    internalDomains(companyId: string): string[] {
      return companyDomains(settingsOf(companyId), deps.memberAddresses(companyId).map(m => m.email))
    },

    /**
     * Someone of the company by mail: a member's own address (free mail too), or an address of the company's domains.
     * The thread's 「（社外）」 mark (outbound-mail.md "Replies"); an address only, never a name.
     */
    insideAddress(companyId: string, address: string): boolean {
      const e = normalizeEmail(address)
      if (!e) return false
      const members = deps.memberAddresses(companyId)
      if (members.some(m => normalizeEmail(m.email) === e)) return true
      return companyDomains(settingsOf(companyId), members.map(m => m.email)).includes(emailDomain(e))
    },

    /** A core connector that serves the `mail` role's `read` registers how to list a member's messages. */
    registerSource(connectorId: string, source: InboxSource): void {
      if (sources.has(connectorId)) throw new Error(`Inbox source registered twice: ${connectorId}`)
      sources.set(connectorId, source)
    },

    receive,

    /**
     * A reply ACB sent for her (`ReplySent`), with the meeting time its AI chose when the sent version carried one: received
     * as any reply of hers; the time is used only if this message counts as her answer and her AI would be asked for the
     * time (`afterOwnReply`).
     */
    receiveOwnReply(companyId: string, reporterId: string, raw: IncomingMessage, schedule: DraftSchedule | null): IntakeOutcome {
      sentWithSlot = schedule
      let outcome: IntakeOutcome
      try { outcome = receive(companyId, reporterId, raw) } finally { sentWithSlot = null }
      // Her Sent mail / Slack's signal of this very message came in first (the time then not known): when that is what
      // started her AI's reading of the time (her row, started once it was seen), the time she sent settles it instead.
      if (outcome === 'duplicate' && schedule) {
        const handle = handleOf(companyId)
        const known = handle.inbox.message(raw.channel, raw.messageId)
        const row = known?.direction === 'out' ? handle.inbox.schedule(known.interactionId) : null
        // …and only while it is her newest message there: a reply she sent after it (a correction) is what counts.
        const newestOut = known ? handle.inbox.messagesOf(known.interactionId).filter(x => x.direction === 'out').at(-1) : undefined
        if (known && row?.state === 'reading' && row.userId === reporterId && row.createdAt >= known.seenAt && newestOut?.messageId === known.messageId) {
          settleFromDraft(companyId, handle, known.interactionId, schedule)
        }
      }
      return outcome
    },

    awaitOwnMessage,

    /**
     * Whether her reply to this 来た連絡, sent now to `recipients` (a mail's To / CC; none for Slack), would have its meeting
     * time put on her calendar (audit H04: the draft's card says so only then) — `afterOwnReply`'s `readTime` and
     * `continueThread`'s `answeredHers` as they stand before it goes: the inbox on, ACB may write her calendar, her 自動で進める
     * on, the 来た連絡 hers and 対応済み, no time read for it before (a row still `reading` is asked again), a 返事のお願い she
     * still owes on it (準備中 / 対応中: her reply moves it whatever it says — one she already answered moves only when the
     * reply is read so, unknown before it goes; with the company's 「社内の誰かが返信したとき」 = 終わりにする, any open one of hers), and for a mail: one message came in and its writer is among `recipients`
     * (`ownMessageSeen`'s `reachesSender`). A forecast that fails closed: what happens is decided when the reply is seen.
     */
    replyTimeWouldBePut(companyId: string, userId: string, interactionId: string, recipients: readonly string[]): boolean {
      if (!featureOn(companyId)) return false
      if (!(deps.calendarWritable?.(companyId, userId) ?? false)) return false
      if (!(deps.autoRunFor?.(companyId, userId) ?? true)) return false
      const handle = handleOf(companyId)
      const cur = fieldsOf(handle, interactionId)
      if (cur.state !== 'handled' || cur.fields.assignee !== userId) return false
      if (!mayReadTime(handle.inbox.schedule(interactionId), userId)) return false
      if (cur.fields.channel === 'email') {
        // As when it is seen: written to the 来た連絡's sender (`addressedToSender`) and to the writer of their newest mail
        // (`reachesSender`).
        const to = new Set(recipients.map(a => writerKey(a)))
        const sender = newestWriterOf(handle, interactionId)
        const first = writerKey(str(cur.fields.from_address))
        if (!sender || !first || !to.has(sender) || !to.has(first)) return false
      }
      // 「社内の誰かが返信したとき」 = 終わりにする: her reply (sent now, after any 「やり直す」) ends any open one of hers too.
      const anyOpen = settingsOf(companyId).memberReply === 'close'
      return replyRequestsOf(handle, interactionId).some(r => r.fields.assignee === userId && (anyOpen || r.state === 'preparing' || r.state === 'open'))
    },

    /**
     * The engine wrote an action (composition.ts `afterAct`): the person's 「もう返した」 (a reply ACB
     * cannot see) drops every reply draft for that 返事のお願い, as a reply seen in the thread does.
     */
    afterAct(companyId: string, change: { type: string; entry: { recordId: string; action: string; actorId: string; actorKind: string; fromState: string | null; toState: string | null; reversesVersion?: number | null; askedBy?: string | null } }): void {
      // A close by the mailbox's owner archives the mail there too, when they allowed it (2026-11-05).
      try { mailboxFollowUp(companyId, change) } catch { /* the action stands */ }
      if (change.type !== 'reply_request') return
      // 「もう返した」 taken back (［取り消す］, the person's or after their AI's): the drafts it discarded come back.
      if (change.entry.action === 'undo') {
        const handle = handleOf(companyId)
        const reversed = handle.records.ledger(change.entry.recordId).find(e => e.version === change.entry.reversesVersion)
        if (reversed?.action === 'replied_elsewhere') restoreDrafts(companyId, handle, change.entry.recordId, reversed.at)
        return
      }
      if (change.entry.action !== 'replied_elsewhere') return
      discardDrafts(companyId, handleOf(companyId), change.entry.recordId, REPLIED_ELSEWHERE_NOTE, true)
    },

    /** The mailbox follow-ups still running (archive / put back): tests wait for them. */
    async whenIdle(): Promise<void> {
      while (running.size > 0) await Promise.all([...running])
    },

    connect,

    poll,

    /**
     * Every connected member's mail of one company (the server clock's job). A member the
     * source can read now but not yet connected (they granted, 受信を読む on) is connected
     * first: their first window starts at this run. `between` lets the event loop serve
     * requests between members (the clock's yield).
     */
    async pollCompany(companyId: string, between: () => Promise<void> = async () => {}): Promise<number> {
      // The inbox turned off: no mailbox is read (the clock skips it; on again, it reads from where it stopped).
      if (!featureOn(companyId)) return 0
      const source = await sourceFor(companyId)
      if (source?.ready) {
        for (const { userId } of deps.memberAddresses(companyId)) {
          if (handleOf(companyId).inbox.connection(userId, 'email')) continue
          if (['none', 'unknown'].includes(mailOf(companyId, userId) as string)) continue
          if (await source.ready(companyId, userId).catch(() => false)) connect(companyId, userId, 'email')
        }
      }
      let read = 0
      for (const c of handleOf(companyId).inbox.connected('email')) {
        read += (await poll(companyId, c.userId)).read
        await between()
      }
      return read
    },

    /** The member's own connections and unchecked gaps (GET /inbox/status). */
    status,

    /** 「過去7日を見直す」: the member's next poll reads the last 7 days again (already seen messages are skipped). */
    backfill(member: Member, body: unknown): Outcome<InboxStatus> {
      const channel = isObject(body) ? body.channel : null
      if (!INBOX_CHANNELS.includes(channel as InboxChannel)) return refuse('bad-request', 'channel は email か chat です', { code: 'BAD_REQUEST' })
      const inbox = handleOf(member.companyId).inbox
      const conn = inbox.connection(member.userId, channel as InboxChannel)
      if (!conn) return refuse('not-found', INBOX_NOT_CONNECTED.error, { code: INBOX_NOT_CONNECTED.code })
      const back = new Date(clock.nowMs() - BACKFILL_DAYS * 24 * 60 * 60 * 1000).toISOString()
      if (back < conn.checkedUntil) inbox.setCheckedUntil(member.userId, channel as InboxChannel, back)
      return ok(status(member))
    },

    /** 「やることにしなかった一覧」: the member's own left-out messages they can read, newest first. */
    setAside(member: Member): Outcome<SetAsideList> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      const rows = handle.records.candidates({ types: ['interaction'], states: ['excluded'], fields: [{ name: 'assignee', values: [member.userId] }] }, 500)
      const full = readableRows(reader, member, handle.records, handle.records.byIds(rows.map(r => r.id)))
      const items: SetAsideItem[] = full.map(row => {
        const { fields } = fieldsOf(handle, row.id)
        const last = [...handle.records.ledger(row.id)].reverse().find(e => e.toState === 'excluded')
        const by: SetAsideItem['by'] = last?.actorKind === 'ai' ? 'ai' : last?.actorKind === 'human' ? 'human' : 'intake'
        return {
          recordId: row.id, title: row.title, channel: str(fields.channel), from: str(fields.from_address), occurredAt: str(fields.occurred_at),
          // Intake left it out as it came in; anything later says why in its note.
          reason: last?.fromState === null ? str(fields.intake_reason) : (last?.note || null), by,
        }
      }).sort((a, b) => ((b.occurredAt ?? '') < (a.occurredAt ?? '') ? -1 : (b.occurredAt ?? '') > (a.occurredAt ?? '') ? 1 : 0))
      return ok({ items: items.slice(0, INBOX_LIMITS.setAsideList) })
    },

    /** 部署の番: messages to a shared address the member can read that nobody took yet. */
    department(member: Member): Outcome<{ records: RecordSummary[] }> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
      // In the candidates' order (newest first): `byIds` keeps none, and the list is cut at 200 below.
      const ids = handle.records.candidates({ types: ['interaction'], states: ['unclaimed'] }, 500).map(r => r.id)
      const byId = new Map(handle.records.byIds(ids).map(r => [r.id, r]))
      const rows = readableRows(reader, member, handle.records, ids.flatMap(id => byId.get(id) ?? []))
      const sums = recordSummaries(handle.records, rows, undefined, undefined, reader)
      return ok({ records: rows.map(r => sums.get(r.id)).filter((s): s is RecordSummary => !!s).slice(0, 200) })
    },

    /** 引き受ける: a member who reads a department's message takes it (it becomes their AI's turn). */
    claim(member: Member, recordId: string, body: unknown): Outcome<{ record: RecordSummary }> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const found = readable(member, recordId, 'interaction')
      if (!found) return notFound()
      const cur = fieldsOf(handle, recordId)
      const expected = isObject(body) ? body.expectedVersion : undefined
      if (typeof expected !== 'number' || !Number.isInteger(expected)) return refuse('bad-request', 'expectedVersion が要ります', { code: 'BAD_REQUEST' })
      if (cur.state !== 'unclaimed') return refuse('conflict', NOT_UNCLAIMED.error, { code: NOT_UNCLAIMED.code })
      if (expected !== cur.version) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
      const r = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.claimed, expectedVersion: expected, to: 'received',
        fields: { assignee: member.userId, next_actor: member.userId }, actor: { id: member.userId, kind: 'human', source: null }, quiet: true,
      })
      if (!r.ok) return r.reason === 'stale' ? refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code }) : refuse('conflict', NOT_UNCLAIMED.error, { code: NOT_UNCLAIMED.code })
      return ok({ record: r.record })
    },

    /** What the AI judges by (no body; the thread itself is A4's `GET /api/records-ai/threads/:recordId`). */
    item(member: Member, recordId: string): Outcome<InboxItemView> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      // The interaction itself, or a 返事のお願い and its interaction (B5: with why it is the AI's turn).
      const row = interactionFor(member, handle, recordId)
      if (!row) return notFound()
      const view = itemView(member, handle, row)
      return ok(row.id !== recordId ? { ...view, request: requestView(handle, recordId) } : view)
    },

    /**
     * The AI's judgement of an interaction in its turn (records-ai-inbox):
     * a 返事のお願い (with its end condition and due — the message's own
     * deadline, else the company's 目安), handled, やることにしない (never
     * over a person's 「やることにする」), or 確認待ち.
     */
    judge(member: Member, actor: ServiceActor, recordId: string, body: unknown): Outcome<InboxJudgementResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const found = readable(member, recordId, 'interaction')
      if (!found) return notFound()
      const bad = (error: string) => refuse('bad-request', error, { code: 'BAD_REQUEST' })
      if (!isObject(body)) return bad('本文の形が正しくありません')
      const outcome = body.outcome
      if (outcome !== 'reply' && outcome !== 'no_reply' && outcome !== 'set_aside' && outcome !== 'unsure' && outcome !== 'task') {
        return bad('outcome は reply / no_reply / set_aside / unsure / task のどれかです')
      }
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion)) return bad('expectedVersion が要ります')
      const reason = typeof body.reason === 'string' ? oneLine(body.reason, INBOX_LIMITS.reason) : ''
      if (reason === '') return bad('reason（判断のわけ）が要ります')
      const endCondition = typeof body.endCondition === 'string' ? body.endCondition.normalize('NFC').trim().slice(0, INBOX_LIMITS.endCondition) : ''
      if (body.deadline !== undefined && !isDateValue(body.deadline)) return bad('deadline は YYYY-MM-DD か YYYY-MM-DDTHH:MM です')
      const title = typeof body.title === 'string' ? oneLine(body.title, INBOX_LIMITS.title) : ''
      const deadlineNote = typeof body.deadlineNote === 'string' ? oneLine(body.deadlineNote, INBOX_LIMITS.deadlineNote) : ''

      const cur = fieldsOf(handle, recordId)
      if (cur.state !== 'received' || cur.fields.assignee !== member.userId) return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      if (body.expectedVersion !== cur.version) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
      // task: the AI made it (records_create, owner-only) and it names this message as its もとの連絡.
      let taskId: string | null = null
      if (outcome === 'task') {
        const task = readable(member, body.taskId, 'task')
        const links = task ? handle.records.linksFrom([task.row.id]) : []
        if (!task || !links.some(l => l.name === 'interaction' && l.targetId === recordId)) {
          return bad('taskId には、この連絡を「もとの連絡」（interaction）につないだタスクを指定してください')
        }
        taskId = task.row.id
      }
      if (outcome === 'set_aside') {
        // A person's 「やることにする」 / 「自分の担当にする」 wins over the AI (the latest move into 届いた).
        if (putBackByPerson(handle, recordId)) return refuse('conflict', PERSON_DECIDED.error, { code: PERSON_DECIDED.code })
      }

      // The member already answered in the thread (the newest message is ours): no 返事のお願い.
      const seen = handle.inbox.messagesOf(recordId)
      const alreadyReplied = outcome === 'reply' && seen.length > 0 && seen[seen.length - 1].direction === 'out'
      let replyRequestId: string | null = null
      let notPicked = false
      if (outcome === 'reply' && !alreadyReplied) {
        const existing = replyRequestsOf(handle, recordId)[0]
        if (existing) {
          replyRequestId = existing.id
        } else if (deps.ownAiMakes?.(member, actor, { type: 'reply_request', interactionId: recordId })) {
          // The member does not have the AI pick out replies of their own: the message is closed as judged, with no 返事のお願い.
          notPicked = true
        } else {
          const base = replyRequestBase(member, handle, found.row, cur.fields)
          const made = deps.writer.create(member.companyId, {
            type: 'reply_request', title: title || found.row.title,
            ...base.place,
            fields: {
              assignee: member.userId, occurred_at: base.occurred, end_condition: endCondition || null,
              due: typeof body.deadline === 'string' ? body.deadline : base.guideline, guideline_due: base.guideline, due_note: deadlineNote || null,
            },
            links: base.links,
            actor, note: reason,
            // 「準備中」 is the AI's turn (the reply's draft): the person hears of it when it is handed over.
            quiet: true,
          })
          if (!made.ok) return refuse('conflict', '返事のお願いを作れませんでした', { code: 'NOT_CREATED', reason: made.reason })
          replyRequestId = made.record.id
        }
      }
      const handled = outcome === 'reply' || outcome === 'no_reply' || outcome === 'task'
      const to = handled ? 'handled' : outcome === 'set_aside' ? 'excluded' : 'unsure'
      const moved = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.judged, expectedVersion: cur.version, to, actor,
        note: alreadyReplied ? `${reason}（${REPLIED_THERE[cur.fields.channel === 'chat' ? 'chat' : 'email']}）`
          : notPicked ? `${reason}（返事のお願いをオフにしているため、作りませんでした）` : reason,
        fields: handled ? { needs_reply: outcome === 'reply' && !alreadyReplied && !notPicked } : {},
        quiet: to !== 'unsure',
      })
      if (!moved.ok) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code })
      // A message without a subject gets the owner's AI's short title — never over a subject it came with.
      const aiTitle = title.slice(0, INBOX_LIMITS.aiTitle).trim()
      if (aiTitle !== '' && found.row.title === SUBJECT_NONE && found.row.personalOwner === member.userId) {
        deps.writer.retitle(member.companyId, recordId, SUBJECT_NONE, aiTitle)
      }
      return ok({ interactionId: recordId, state: to, replyRequestId, taskId, ...(alreadyReplied ? { alreadyReplied: true } : {}), ...(notPicked ? { note: REPLY_NOT_PICKED_NOTE } : {}) })
    },

    /**
     * After the member's AI could not finish its turn on a message in 届いた (the run finished as failed: services/ai-runs.ts
     * `afterFailed`, wired in composition.ts) and for one already stuck (`settleStuck`): when the original thread is gone
     * (`SOURCE_GONE_REASONS`), nobody can do anything with it, so the inbox moves it to やることにしなかった with
     * `SOURCE_GONE_CLOSED_NOTE`, telling nobody: it is listed in 「AI が済ませたもの」 with 「決めることに戻す」 (owner decision
     * 2026-12-10). One a person put back into 届いた (やることにする, an undo …) is never taken out again: it goes to them
     * as 確認待ち with `SOURCE_GONE_NOTE` and the `intake_unsure` notice. Anything
     * else (the thread reads, a reason that can pass, the message moved on meanwhile, not the member's turn) changes
     * nothing — so does a run of another step, and one left waiting to be reconciled (an outside result nobody knows: a
     * person looks at the run first). Returns whether it moved the message.
     */
    async afterFailedTriage(member: Member, run: { recordId: string; step: string; state?: string }): Promise<boolean> {
      if (!deps.threadUnreadable || run.step !== TRIAGE_STEP || run.state === 'waiting_reconcile') return false
      const recordId = run.recordId
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled || !featureOn(member.companyId)) return false
      if (!readable(member, recordId, 'interaction')) return false
      const before = fieldsOf(handle, recordId)
      if (before.state !== 'received' || before.fields.assignee !== member.userId) return false
      const reason = await deps.threadUnreadable(member, recordId)
      if (reason === null || !SOURCE_GONE_REASONS.includes(reason)) return false
      // A message of a source the thread reading does not know has no pointer it reads, but is not gone.
      if (reason === 'no-thread' && !READ_CHANNELS.has(String(before.fields.channel ?? ''))) return false
      // At the version read before the thread was asked: anything that moved it meanwhile (the AI, the person) wins.
      const putBack = putBackByPerson(handle, recordId)
      const moved = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.judged, expectedVersion: before.version, actor: INBOX_ACTOR,
        ...(putBack ? { to: 'unsure', note: SOURCE_GONE_NOTE } : { to: 'excluded', note: SOURCE_GONE_CLOSED_NOTE, quiet: true }),
      })
      if (!moved.ok && moved.reason !== 'stale') logWarn('inbox', 'source gone: not moved', { reason: logCode(moved.reason) })
      return moved.ok
    },

    /**
     * Messages already stuck in 届いた (the server clock, beside the mail poll): the app does not start a failed turn again
     * by itself, so one whose AI run stopped is asked about here — the same check and move as `afterFailedTriage`, whose
     * reads are the member's own. Asked once per server start and then once a day, `STUCK_PER_PASS` per company and pass.
     */
    async settleStuck(companyId: string, between: () => Promise<void> = async () => {}): Promise<number> {
      if (!deps.threadUnreadable || !deps.stoppedRun || !featureOn(companyId)) return 0
      const handle = handleOf(companyId)
      if (!handle.records.settings().enabled) return 0
      let moved = 0
      let asked = 0
      // One page a pass, going on from where the last one stopped: many messages nobody can settle never hide the others.
      const page = handle.records.candidatePage({ types: ['interaction'], states: ['received'] }, stuckAfter.get(companyId) ?? null, STUCK_PAGE)
      if (page.length < STUCK_PAGE) stuckAfter.delete(companyId)
      else stuckAfter.set(companyId, page[page.length - 1].id)
      for (const [i, { id }] of page.entries()) {
        if (asked >= STUCK_PER_PASS) { stuckAfter.set(companyId, page[i - 1].id); break }
        const key = `${companyId}:${id}`
        if (clock.nowMs() - (stuckAskedAt.get(key) ?? -Infinity) < STUCK_ASK_AGAIN_MS) continue
        if (!deps.stoppedRun(companyId, id, TRIAGE_STEP)) continue
        const assignee = fieldsOf(handle, id).fields.assignee
        const member = typeof assignee === 'string' ? memberOf(companyId, assignee) : null
        if (!member) continue
        stuckAskedAt.set(key, clock.nowMs())
        asked += 1
        if (await this.afterFailedTriage(member, { recordId: id, step: TRIAGE_STEP }).catch(() => false)) moved += 1
        await between()
      }
      return moved
    },

    /**
     * 「返事が要る」 (owner decision 2026-12-03, inbox.md "返事が要る"): on a message of 「AI が済ませたもの」 the AI closed as
     * 「返事は要らない」, the member decides a reply is needed — a 返事のお願い for it, made by the member (actor human, note
     * 「返事が要るとしました」, told to nobody), placed like the message, 目安 as its due; in 準備中 when their 自動で進める is
     * on (the AI drafts it, never judging the need again: interaction-closure.ts `actionRefusedByHistory`), else 対応中
     * (their turn at once). The message itself is not moved. Unreadable → the missing record's 404; readable but not
     * the assignee's, or not closed so by the AI (`aiClosedAsNoReply`, the list's own rule) → 409 NOT_AI_NO_REPLY; another
     * version → 409 VERSION_CONFLICT; anything already made from it → 409 ALREADY_MADE (with the 返事のお願い's id only when
     * the member reads it). Checked and made in one transaction: two presses never make two, and a reply of ours that
     * reached the thread since the list (the message's version does not move) is seen.
     */
    needsReply(member: Member, recordId: string, body: unknown): Outcome<InboxNeedsReplyResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const state = (deps.autoRunFor?.(member.companyId, member.userId) ?? true) ? 'preparing' : 'open'
      return deps.transactions.run((): Outcome<InboxNeedsReplyResult> => {
        const found = readable(member, recordId, 'interaction')
        if (!found) return notFound()
        const expected = isObject(body) ? body.expectedVersion : undefined
        if (typeof expected !== 'number' || !Number.isInteger(expected)) return refuse('bad-request', 'expectedVersion が要ります', { code: 'BAD_REQUEST' })
        const cur = fieldsOf(handle, recordId)
        if (cur.fields.assignee !== member.userId) return refuse('conflict', NOT_AI_NO_REPLY.error, { code: NOT_AI_NO_REPLY.code })
        if (cur.version !== expected) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
        // Work made from it as the member sees it — the list's own judgement (message-work.ts), any state, never capped:
        // her 返事のお願い is always hers to read, so one press never makes a second; work only others read changes nothing.
        const made = seenWorkFrom(handle, [found.row], memberReads(member, handle, deps.typeOff ?? (() => false), deps.concerned)).get(recordId) ?? []
        if (made.length > 0) {
          const own = made.find(r => r.type === 'reply_request')
          return refuse('conflict', ALREADY_MADE.error, { code: ALREADY_MADE.code, ...(own ? { replyRequestId: own.id } : {}) })
        }
        const closed = aiClosedAsNoReply({
          state: cur.state, entries: handle.records.ledger(recordId), assignee: member.userId, madeWork: false,
          repliedInThread: () => handle.inbox.messagesOf(recordId).some(m => m.direction === 'out'),
        })
        if (!closed) return refuse('conflict', NOT_AI_NO_REPLY.error, { code: NOT_AI_NO_REPLY.code })
        const base = replyRequestBase(member, handle, found.row, cur.fields)
        const created = deps.writer.create(member.companyId, {
          type: 'reply_request', title: found.row.title,
          ...base.place,
          fields: { assignee: member.userId, occurred_at: base.occurred, due: base.guideline, guideline_due: base.guideline },
          links: base.links,
          actor: { id: member.userId, kind: 'human', source: null }, note: NEEDS_REPLY_NOTE, state, createOnlyState: true,
          // The member pressed it: nobody else to tell (準備中 is the AI's turn; 対応中 is theirs, on their screen now).
          quiet: true,
        })
        if (!created.ok) return refuse('conflict', '返事のお願いを作れませんでした', { code: 'NOT_CREATED', reason: created.reason })
        return ok({ interactionId: recordId, replyRequestId: created.record.id, state, version: created.entry.version })
      })
    },

    /**
     * ［戻す］ on a reply draft the flow put away as out of date (`draft_tidied`, thread-tidy.ts): back to 下書き, as its
     * author. Only the author's own draft of this 連絡 (anyone else, another 連絡's, a missing one: the same 404), only
     * while that put-away is its newest entry at the version the card read, only with its body kept. Nothing is sent.
     */
    restoreDraft(member: Member, interactionId: string, draftId: string, body: unknown): Outcome<InboxDraftRestoreResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      if (!readable(member, interactionId, 'interaction')) return notFound()
      const draft = readable(member, draftId, 'outbound_message')
      if (!draft || handle.outbound.mail(draftId)?.authorId !== member.userId || !draftOfThisContact(handle, draftId, interactionId)) return notFound()
      const expected = isObject(body) ? body.expectedVersion : undefined
      if (typeof expected !== 'number' || !Number.isInteger(expected)) return refuse('bad-request', 'expectedVersion が要ります', { code: 'BAD_REQUEST' })
      return deps.transactions.run((): Outcome<InboxDraftRestoreResult> => {
        const cur = fieldsOf(handle, draftId)
        if (cur.version !== expected) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
        if (cur.state !== 'discarded' || !tidiedAway(handle.records.ledger(draftId), INBOX_ACTIONS.draftTidied, INBOX_ACTOR.id)) {
          return refuse('conflict', NOT_TIDIED.error, { code: NOT_TIDIED.code, version: cur.version })
        }
        const mail = handle.outbound.mail(draftId)
        if (!mail || mail.finishedAt !== null || mail.bodyDeletedAt !== null) return refuse('conflict', DRAFT_GONE.error, { code: DRAFT_GONE.code })
        const r = deps.writer.transition(member.companyId, {
          recordId: draftId, action: INBOX_ACTIONS.draftTidyRestored, expectedVersion: cur.version, to: 'draft',
          actor: { id: member.userId, kind: 'human', source: null }, note: THREAD_TIDY_WORDS.restored, quiet: true,
        })
        if (!r.ok) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
        return ok({ draftId, state: 'draft', version: r.entry.version })
      })
    },

    /**
     * The member's AI after their own reply (owner FB #19, records-ai-inbox `reply-check`): each task
     * made from this message is completed (`done`: the reply finished it; the member is told
     * 「返事をしたので完了にしました」 and may undo it, the entry being their AI's) or keeps a note
     * (`open`: 「返事は済み」). Server-side guard: only on an interaction in 「返事のあとを確かめる」 whose
     * assignee is the member, only the tasks `replyCheckTasks` lists — anything else refuses the
     * whole request before anything is written. Completes, never archives; then the message is
     * handled again.
     */
    replyCheck(member: Member, actor: ServiceActor, recordId: string, body: unknown): Outcome<InboxReplyCheckResult> {
      const handle = handleOf(member.companyId)
      if (!handle.records.settings().enabled) return disabled()
      if (!featureOn(member.companyId)) return featureOff()
      const found = readable(member, recordId, 'interaction')
      if (!found) return notFound()
      const bad = (error: string) => refuse('bad-request', error, { code: 'BAD_REQUEST' })
      if (!isObject(body) || !Array.isArray(body.tasks)) return bad('tasks（タスクごとの判断）が要ります')
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion)) return bad('expectedVersion が要ります')
      if (body.tasks.length > REPLY_CHECK_MAX) return bad(`一度に決められるのは ${REPLY_CHECK_MAX} 件までです`)
      const decisions: Array<{ taskId: string; outcome: 'done' | 'open'; note: string }> = []
      for (const d of body.tasks as unknown[]) {
        if (!isObject(d) || typeof d.taskId !== 'string' || (d.outcome !== 'done' && d.outcome !== 'open')) return bad('tasks の各項目は { taskId, outcome: done | open } です')
        const taskId = d.taskId
        if (decisions.some(x => x.taskId === taskId)) return bad('同じタスクが二度あります')
        decisions.push({ taskId, outcome: d.outcome, note: typeof d.note === 'string' ? oneLine(d.note, INBOX_LIMITS.reason) : '' })
      }
      const cur = fieldsOf(handle, recordId)
      if (cur.state !== 'replied' || cur.fields.assignee !== member.userId) return refuse('conflict', NOT_AI_TURN.error, { code: NOT_AI_TURN.code })
      if (body.expectedVersion !== cur.version) return refuse('conflict', VERSION_CONFLICT.error, { code: VERSION_CONFLICT.code, version: cur.version })
      // A meeting time her reply settled: read only when asked (the row is `reading`); strict, before anything is written.
      const reading = handle.inbox.schedule(recordId)
      let slotRead: ScheduleReading | null = null
      if (reading?.state === 'reading' && reading.userId === member.userId && body.schedule !== undefined) {
        const parsed = parseScheduleReading(body.schedule)
        if ('error' in parsed) return bad(parsed.error)
        slotRead = parsed
      }
      // The guard: the member's own open tasks from this very message — nothing else, checked before any write.
      const eligible = new Map(replyCheckTasks(member, handle, recordId).map(t => [t.id, t]))
      for (const d of decisions) {
        const t = eligible.get(d.taskId)
        if (!t) return refuse('conflict', NOT_FROM_THIS_REPLY.error, { code: NOT_FROM_THIS_REPLY.code })
        if (d.outcome === 'done' && !t.canComplete) return refuse('conflict', NEEDS_CHECK.error, { code: NEEDS_CHECK.code })
      }
      const results: InboxReplyCheckResult['tasks'] = []
      for (const d of decisions) {
        const t = eligible.get(d.taskId)!
        const r = d.outcome === 'done'
          ? deps.writer.transition(member.companyId, {
            recordId: t.id, action: INBOX_ACTIONS.repliedDone, expectedVersion: t.version, to: 'done', actor,
            note: d.note ? `${REPLIED_DONE}（${d.note}）` : REPLIED_DONE,
            // Her own AI did it: she is told (「返事をしたので完了にしました」, with ［元に戻す］).
            notify: [member.userId],
          })
          : deps.writer.transition(member.companyId, {
            recordId: t.id, action: INBOX_ACTIONS.replyNoted, expectedVersion: t.version, to: null, actor,
            note: d.note ? `${REPLY_NOTED}（${d.note}）` : REPLY_NOTED, quiet: true,
          })
        logFailure('reply check task', r)
        results.push({ taskId: t.id, outcome: d.outcome, ok: r.ok, ...(r.ok ? { version: r.entry.version } : {}) })
      }
      const moved = deps.writer.transition(member.companyId, {
        recordId, action: INBOX_ACTIONS.replyChecked, expectedVersion: cur.version, to: 'handled', actor, quiet: true,
      })
      logFailure('reply checked', moved)
      // The meeting time: exactly one unambiguous slot → put on her calendar (pending, then the writer); anything else → nothing.
      let schedule: InboxReplyCheckResult['schedule']
      let pickedMeanwhile = false
      if (moved.ok && reading?.state === 'reading' && reading.userId === member.userId) {
        const at = clock.now()
        // A time read before another reply of hers (`ask` behind the row's): not put — she may have corrected it.
        const stale = slotRead?.outcome === 'one' && slotRead.ask !== reading.asked
        const settled = stale ? { ok: false as const, why: 'unclear' as const }
          : slotRead ? settledSlot(slotRead, { timeZone: DEFAULT_COMPANY_TIME_ZONE, nowMs: Date.parse(at) }) : { ok: false as const, why: 'none' as const }
        if (settled.ok) {
          if (handle.inbox.moveSchedule(recordId, ['reading'], { state: 'pending', startMs: settled.slot.startMs, endMs: settled.slot.endMs, nextTryMs: 0 }, at)) {
            schedule = 'pending'
            deps.onScheduleRead?.(member.companyId, recordId)
          }
        } else if (slotRead?.outcome === 'proposed' && slotRead.ask === reading.asked) {
          // Her reply only offered times: nothing settled, nothing said; the reply that takes their pick may be read.
          if (handle.inbox.moveSchedule(recordId, ['reading'], { state: 'proposed' }, at)) {
            schedule = 'proposed'
            // Their pick came in while this check ran (the 来た連絡 was 「返事のあとを確かめる」, so it did not go back to the
            // AI then): with nothing open about it, it is the AI's to judge now — never left unseen.
            const newest = handle.inbox.messagesOf(recordId).at(-1)
            const now = fieldsOf(handle, recordId)
            if (newest?.direction === 'in' && replyRequestsOf(handle, recordId).length === 0 && now.state === 'handled') {
              const back = deps.writer.transition(member.companyId, {
                recordId, action: INBOX_ACTIONS.continued, expectedVersion: now.version, to: 'received', actor: INBOX_ACTOR, note: '', quiet: true,
              })
              logFailure('continued', back)
              if (back.ok) pickedMeanwhile = true
            }
          }
        } else if (handle.inbox.moveSchedule(recordId, ['reading'], { state: 'skipped' }, at)) {
          schedule = 'skipped'
          // Read but not usable (two candidates, no end, a past or impossible date): her history says so. Nothing settled: silent.
          if (settled.why !== 'none') {
            const now = fieldsOf(handle, recordId)
            logFailure('schedule unread', deps.writer.transition(member.companyId, {
              recordId, action: INBOX_ACTIONS.calendarNoted, expectedVersion: now.version, to: null, actor: INBOX_ACTOR, note: SCHEDULE_WORDS.unread, quiet: true,
            }))
          }
        }
      }
      // Not archived there: the AI completed those tasks (owner: the AI's judgement alone never archives).
      // The member's own close (自分で確かめる, a task they complete) does.
      return ok({ interactionId: recordId, state: pickedMeanwhile ? 'received' : moved.ok ? 'handled' : 'replied', tasks: results, ...(schedule ? { schedule } : {}) })
    },

    /** The settings view (GET /inbox-settings): every member reads them; owners and admins change them. */
    view,

    update(member: Member, body: unknown): Outcome<InboxSettingsView> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', INBOX_SETTINGS_FORBIDDEN)
      const r = parseIntakeSettings(body)
      if ('error' in r) return refuse('bad-request', r.error, { code: 'BAD_SETTINGS' })
      // A shared address's mail is read by its folder's readers: never a private folder (its name never leaks).
      const scopes = handleOf(member.companyId).scopes.listWithRules()
      if (r.value.sharedAddresses.some(s => findPrivateScope(scopes, s.folder))) {
        return refuse('bad-request', '共有の受付アドレスの部署には、非公開のフォルダを選べません', { code: 'BAD_SETTINGS' })
      }
      handleOf(member.companyId).inbox.saveSettings(JSON.stringify(r.value), clock.now(), member.userId)
      return ok(view(member))
    },
  }
}

export type InboxService = ReturnType<typeof createInboxService>
