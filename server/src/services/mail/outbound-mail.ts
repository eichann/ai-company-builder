/**
 * Outbound mail (「お礼メール」, milestone 4 G8, `.claude/rules/outbound-mail.md`;
 * design 節目4 §1-6, §3-5, §3-7, §4-2 … §4-5, §9 q8 / q9).
 *
 * - **Verified recipients only.** A draft names its recipients by an opaque
 *   `ref`; a ref resolves only to an address found, fresh, in one of the
 *   draft's sources: the meeting's calendar attendees outside the company's
 *   domain (`meetingAttendees`), the outside system's contacts of the まとまり
 *   (a 案件's contacts in its outside system: a declared read through the plugin connector,
 *   for members in its read scope who may read it), ACB members (CC), and
 *   addresses a person typed on the
 *   screen for this draft (「あなたが入力」, session only). An address the AI
 *   wrote that is in none of these is never offered: the AI passes refs only.
 * - **Versions.** Every change is a new version: its canonical content
 *   (`mailContentCanonical`, From = the member's ACB / Google email) and hash
 *   in `fixed_payloads` (owner kind `outbound_message`), its recipients (ref,
 *   address, name, source) in `outbound_mail_versions`; the record holds
 *   `payload_hash` / `payload_version` / `subject`.
 * - **Sending is a person's, with their session** (no AI route, no admin key,
 *   nothing automatic): the author, the hash of the version on screen equal to
 *   the current one, every recipient still at its source right now (calendar
 *   and the contacts read again; unreadable → nothing sent), the member's Google
 *   permission to send, then the send row is written BEFORE Gmail is called,
 *   once, never retried. A lost answer or a 5xx is `unknown` until the person
 *   says whether it was sent.
 * - **Retention** (§9 q9): the body (the canonical text) is deleted 30 days
 *   after sent / discarded; the hash, recipients, subject and Gmail id stay.
 * - **Attachments** (plan §14-1): up to 3 PDFs on a new mail, part of the fixed
 *   content by name, size and sha256; the bytes are kept here behind the
 *   company handle, re-read and checked against the version before the send,
 *   and deleted with the body.
 *
 * Never logged: subjects, bodies, addresses (only ids and fixed words).
 */
import { unfilledLeftText } from '../../../shared/core/unfilled-marks'
import { DEFAULT_COMPANY_TIME_ZONE, companyNow, companyTimeMs } from '../../../shared/core/calendar'
import { CLOCK_ACTOR, MAIL_SENT_ACTOR, MINUTES_REVIEW_KIND, PROPOSALS, proposalOf, TASK_KIND_FIELD } from '../../../shared/core/core-types'
import { CONTENT_HASH_RE } from '../../../shared/core/fixed-content'
import {
  ATTACHMENT_LIMITS, attachmentListProblems, attachmentRecordOf, carefulOrigin, isAttachmentOrigin, looksLikePdf, sameRecordDocument, sanitizeAttachmentName, SHA256_HEX_RE, type AttachmentRecord, type MailAttachment,
  awaitReplyDefault, awaitReplyUntilProblem, awaitReplyWaitUntil,
  chatReplyCanonical, chatReplyProblems, chatStartCanonical, chatStartTo, countLinks, emailDomain, isExternalAddress, mailContentCanonical, mailContentProblems, MAIL_LIMITS,
  MESSAGE_ID_RE, normalizeEmail, REPLY_REFERENCES_MAX, type MailReplyHeaders, type RecipientSource,
  ALREADY_SENT_OLD_APP_TEXT, alreadySentHiddenText, alreadySentText, CONTACTS_SOURCE, earlierToSameText, RESEND_REASON_MAX, resendReasonOf, triedToSendText,
  canonicalMailText, mailLines,
} from '../../../shared/core/mail'
import { sourceKey, type Source } from '../../../shared/core/source-slots'
import { MEETING_TYPE } from '../../../shared/core/minutes'
import { memberSaid, provenNotSent, sendOutcomeOf } from '../../../shared/core/send-outcome'
import { CHAT_NOT_SHOWN_TEXT, CHAT_START_WORDS, earlierNotShownText, namesWhomShown, OUTBOUND_CHANNEL_WORDS, type EarlierToSame } from '../../../shared/core/outbound-words'
import type { LedgerEntry, LedgerValue } from '../../../shared/core/record-ledger'
import { RECORD_ID_RE } from '../../../shared/core/records'
import type { MailAfterSent, MailAlreadySent, MailAttachmentView, MailRecipientsView, MailRecipientView, MailSendAnswer, OutboundMailState, OutboundMailView, RecordDocument } from '../../../shared/types/outbound-mail'
import type { FilledDocument } from '../../../shared/types/plugin-bridge-answers'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { ChatSender, ChatSendResult } from '../../ports/chat'
import type { MailReader, MailReadFailure, MailSendResult, MailSender, MailThread } from '../../ports/mail'
import type { CompanyDataSource } from '../../ports/company-data'
import type { OutboundMailRow, OutboundRecipientRow, OutboundSendRow } from '../../ports/outbound-mail'
import type { RecordRow } from '../../ports/records'
import type { NotPromise, Transactions } from '../../ports/transactions'
import type { FixedPayloadService } from '../fixed-payloads'
import { approvedText, approveShown, chatReplyToSend, mailToSend, stillApproved, type ApprovedContent } from '../approved-content'
import { logError, logId, logCode } from '../../lib/error-log'
import type { Member } from '../access'
import { ok, refuse, type Outcome, type Refusal } from '../outcome'
import { VAULT_UNAVAILABLE } from '../../ports/secret-cipher'
import { NOT_SENT_VAULT_TEXT } from '../../../shared/core/vault-words'
import { primed, recordReader, type ConcernedReading } from '../record-access'
import { actorGone, credentialGone, listReadsSources, placeOfRow, restrictedPlaceOf, type ActorInput, type RecordChange, type ServicePlace, type ServiceRecordWriter, type ServiceWriteFailed } from '../record-engine'
import { currentTypes } from '../record-index'
import { RECORDS_DISABLED } from '../records'
import { findMeetingOutput } from '../meeting-outputs'
import { MEETING_OUTPUT_REUSED_NOTE } from '../../../shared/core/meeting-outputs'
import { createSourceSlots, type SourceSlots } from '../source-slots'
import { fieldsOf, mailThreadIdOf, replyPointerOf, type ThreadPointer } from './threads'
import { writerKey } from './writer-key'
import { implementsInterface } from '../../../shared/core/record-types'
import { draftScheduleSlot, parseDraftSchedule, type DraftSchedule } from '../../../shared/core/reply-schedule'
import { parseDraftBasis, type StoredDraftBasis } from '../../../shared/core/reply-context'
import { createReplyContextService } from './reply-context'
import { attachLinkedFile, type LinkedFilesDeps } from './linked-files'
import { documentAsked, documentFileName, type DocumentPlugin } from './record-documents'
import { ourMessageId } from './sent-numbers'
import type { Role } from '../../../shared/core/roles'
import type { PressLine } from '../../../shared/core/run-correction'

/** How long a sent / discarded mail's body stays on the server (§9 q9); its files' bytes go with it. */
export const MAIL_BODY_RETENTION_DAYS = 30
/** At most this many of the member's own mails about one まとまり are listed for a plugin screen. */
export const OWN_MAILS_ABOUT_MAX = 20
/** A draft's record in one of these has ended (the type's final states): its body goes `MAIL_BODY_RETENTION_DAYS` later. */
export const ENDED_STATES: ReadonlySet<string> = new Set(['sent', 'discarded'])
/** When a record now in `state` moved into it (its newest entry into that state from another), or null when `state` is no ending. */
export function endedAtOf(ledger: readonly LedgerEntry[], state: string | null): string | null {
  if (state === null || !ENDED_STATES.has(state)) return null
  for (let i = ledger.length - 1; i >= 0; i--) {
    const e = ledger[i]
    if (e.toState === state && e.fromState !== state) return e.at
  }
  return null
}
/**
 * How long the files' bytes of a draft nobody changed stay on the server (owner decision 2026-12-14,
 * audit 2026-12-05 中12: no size quota, but no copy kept forever). Counted from the draft's last
 * version — attaching, taking off or editing makes a new one; a sent / discarded mail follows
 * `MAIL_BODY_RETENTION_DAYS` instead.
 */
export const MAIL_DRAFT_FILE_RETENTION_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000
const CLEANUP_CHUNK = 500
/**
 * A send still `sending` this long after it started was cut off by a stopped process (a crash, a restart, a restore)
 * between its send row and its result: the server clock makes it `unknown` so the person can say whether it left
 * (outbound-mail.md "A send left half-done"). Far above any live send (each Google / Slack call waits ≤ 30 s for its
 * answer's start); a late answer after it is never a resend and the person still decides.
 */
export const SEND_INTERRUPTED_AFTER_MS = 15 * 60_000
/** The 経緯 note of a send the clock found cut off. */
export const SEND_INTERRUPTED_NOTE = '送っている途中でサーバーが止まったため、届いたか分かりません'

/** A draft is seen by no more people than its sources; its author is not among them (a source changed meanwhile). */
const MAIL_NARROWER_PLACE_REFUSED = 'この下書きは、元の仕事を見られる人だけに見えるように作ります。あなたはその中に入っていないため作れません。'
/** A list-only draft that also comes from a record some of that list cannot read (names neither). */
const MAIL_LIST_WIDER_REFUSED = '元の仕事の中に、この下書きを見る人たちの一部が見られないものがあるため、下書きを作れません。何についてのメールかを見直してください。'
/** To the AI of a run an answer started: its draft is the reply to that answer, to those the first mail went to. */
const NOT_THIS_REPLY_TEXT = 'この仕事で作れるのは、届いた返信への返事の下書きだけです。会議・やること・ほかの連絡は指定しないでください。'
const BEYOND_REPLY_TEXT = 'この宛先には送れません。返事の宛先は、はじめのメールを送った相手の中だけです。人が足した宛先がある下書きは、そのままにしてください。'
export const MAIL_NOT_FOUND = { error: 'メールの下書きが見つかりません', code: 'MAIL_NOT_FOUND' }
export const MAIL_UNKNOWN_TEXT = OUTBOUND_CHANNEL_WORDS.email.unknown
/**
 * A send of a version with files from an app that did not show them (a released app knows no
 * attachments: it echoes the hash but never lists the files). Said so that such an app's card,
 * which shows the server's sentence as is, tells the person what to do.
 */
export const ATTACHMENTS_NOT_SHOWN_TEXT = 'このメールにはファイル（PDF）が付いていますが、お使いのアプリでは表示できません。アプリを新しくして、付いているファイルを確かめてから送ってください。何も送っていません。'
/**
 * The daily send limit reached (outbound-mail.md "Daily send limit"): how many sends were started today — every attempt
 * counts, one that did not go out too (audit 2026-12-17 H07), so it never says they were all sent — and when it opens again.
 */
const dailyLimitText = (startedToday: number) => `今日は ${startedToday} 回送ろうとしました（届かなかったものも数えます）。1日に送れる回数を超えるため、明日 0:00 からまた送れます。何も送っていません。`
/**
 * Why a file's bytes are gone, by the rule that took them (shown on the card, the download and the send; the AI reads it
 * too): deleted while the mail had not ended or before the ended mail's 30 days were over (`endedAt` null, or the deletion
 * earlier than 30 days after it — only the idle draft's rule deletes then) → the idle draft's rule; else the ended mail's,
 * sent or discarded.
 */
const FILE_GONE_AFTER_SENT_TEXT = 'このファイルは、送ってから30日たったためサーバーから消しました（Gmail の送信済みには残っています）。'
const FILE_GONE_AFTER_DISCARD_TEXT = 'このファイルは、下書きを捨ててから30日たったためサーバーから消しました。'
const FILE_GONE_IDLE_DRAFT_TEXT = `このファイルは、下書きが${MAIL_DRAFT_FILE_RETENTION_DAYS}日変わらなかったためサーバーから消しました。送るときは、もう一度付けてください。`
function fileGoneText(endedAt: string | null, state: string, deletedAt: string | null): string {
  if (endedAt === null || (deletedAt !== null && Date.parse(deletedAt) < Date.parse(endedAt) + MAIL_BODY_RETENTION_DAYS * DAY_MS)) return FILE_GONE_IDLE_DRAFT_TEXT
  return state === 'sent' ? FILE_GONE_AFTER_SENT_TEXT : FILE_GONE_AFTER_DISCARD_TEXT
}
const ATTACHMENT_CHANGED_TEXT = '付いているファイルが、確かめたときのものと違っています。もう一度確かめてください。何も送っていません。'
/** The message could not be built from the confirmed version (a storage read failed): nothing left. */
const SEND_NOT_BUILT_TEXT = '送る準備ができませんでした。何も送っていません。もう一度押してください。'
const MAIL_UNAVAILABLE = 'いまは Google でメールを送れません（止められているか、つながりません）。何も送っていません。'
const MAIL_TURNED_OFF = '「メールを送る」をオフにしています。アプリの「設定」→「Google」でオンにしてから、もう一度押してください。何も送っていません。'
/** Why `collect` could not read a source, where waiting may not help. */
interface ReadStops {
  thread?: MailReadFailure
  calendarNotAllowed?: true
}
/** A reply's thread that waiting will not bring back. Null: temporary (`not-connected`: only while the permission still holds). */
const THREAD_STOP_TEXTS: Record<Exclude<MailReadFailure, 'not-connected'>, string | null> = {
  'turned-off': '返事の宛先を確かめるには「受信を読む」が要ります。「設定」の「AI に任せること」で「受信を読む」をオンにしてから、もう一度送ってください。何も送っていません。',
  stopped: 'メールを読むことが止まっているため、返事の宛先を確かめられず送れません。管理者に相談してください。何も送っていません。',
  'choice-needed': 'どのサービスでメールを読むかを管理者が選ぶまで、返事の宛先を確かめられず送れません。何も送っていません。',
  'not-found': '返事をする元のメールが見つからないため（あなたのメールボックスにないか、消されています）、宛先を確かめられず送れません。何も送っていません。',
  unavailable: null,
}
const THREAD_CONSENT_TEXT = '返事の宛先を確かめるには、Google で「受信を読む」の許可が要ります。「設定」→「Google」の［受信を読む許可も足す］を押してから、もう一度送ってください。何も送っていません。'
const CALENDAR_CONSENT_TEXT = '宛先を確かめるには、Google で「予定と議事録を読む」の許可が要ります。許可してから、もう一度送ってください。何も送っていません。'
/**
 * A recipient's source could not be read, so nothing is sent: says the permission the member lacks (and asks the app
 * for it, `needsGoogleConsent`), or what else waiting will not fix, else names the sources that failed.
 */
function unverifiable(failed: readonly RecipientSource[], stops: ReadStops, mayReadMail: boolean, contactSources: string[]): Refusal {
  const code = 'RECIPIENTS_UNVERIFIABLE'
  const thread = failed.includes('thread') ? stops.thread : undefined
  if (thread === 'not-connected' && !mayReadMail) return refuse('conflict', THREAD_CONSENT_TEXT, { code, needsGoogleConsent: 'inbox' })
  const stopped = thread && thread !== 'not-connected' ? THREAD_STOP_TEXTS[thread] : null
  if (stopped) return refuse('conflict', stopped, { code })
  if (failed.includes('calendar') && stops.calendarNotAllowed) return refuse('conflict', CALENDAR_CONSENT_TEXT, { code, needsGoogleConsent: 'minutes' })
  const names = [...new Set(failed.flatMap(s => s === 'calendar' ? ['カレンダー']
    : s === 'thread' ? ['返事をするメール']
      : s === CONTACTS_SOURCE && contactSources.length > 0 ? contactSources : ['連絡先']))]
  return refuse('conflict', `いまは宛先の出どころ（${names.join('・')}）を読めず、宛先を確かめられないため送れません。少し待ってから、もう一度送ってください。`, { code })
}
const recipientGoneText = (contactSources: string[]) =>
  `宛先の中に、もう出どころ（${['カレンダーの参加者', ...contactSources.map(s => `${s} の連絡先`)].join('・')}など）にない人がいます。宛先を直してから、もう一度確かめてください。`

export type { MailSendResult }

/** Fixed content (services/fixed-payloads.ts, shared with approvals): mail is owner kind `outbound_message`. */
/** The real service (`createFixedPayloads`): the approved-content gate reads versions only through it. */
export type MailPayloadStore = FixedPayloadService
/** A run's edit refused: the draft's words are a person's (`wordsBy`). Told to the AI. */
const PERSON_WORDS_KEPT_TEXT =
  'この下書きの件名・本文・宛先は本人が直したものなので、何も変えていません。今回のファイルも付けていません。ファイルや調べたことを付けるときは、件名・本文・宛先を渡さず、添付と調べたことだけで、もう一度呼んでください。直したいところは、本人に伝えてください。 / The subject, body and recipients of this draft were written by the person: nothing was changed, and this call\'s files were not attached either. To attach files or a basis, call again with only those (no subject, body or recipients). Tell the person what you would change.'
const KIND = 'outbound_message' as const
const SET_FIRST_TEXT = '先に確かめる物があります。一緒に用意されたものを、もとのやることや案件の「AI が用意したものを、まとめて送ります」から確かめてください。何も送っていません。'

/** One answer for a record not there, not theirs to read, and a plugin turned off: none of them is told apart. */
const NO_DOCUMENT = () => refuse('not-found', 'この記録から作れる資料が見つかりません。記録と、資料を作る道具が使えるかを確かめてください。', { code: 'DOCUMENT_NOT_FOUND' })
const RECORD_CHANGED_TEXT = '元の仕事の内容が変わったため、まだ送っていません。付いているファイルを確かめてから、もう一度押してください。新しい PDF にならないときは、ファイルを外すと、メールだけを送れます。'

export interface OutboundMailDeps {
  /** 「直す」 (prepared-press.ts): nothing of a set being corrected is sent. */
  corrections: {
    sendRefusal(companyId: string, kind: 'mail', messageId: string): Refusal | null
    /** The run, then each run it corrects: a correction's one mail is the one they made. */
    chainOf(companyId: string, runId: string): string[]
    /** The request that stands for this one now (a correction asks anew in its place). */
    standsFor(companyId: string, approvalId: string): string
  }
  /** The record whose set has something to be looked at before this message (prepared-press.ts `openBefore`); null: none. */
  openBefore?: (member: Member, messageId: string) => Promise<{ recordId: string; approver?: string | null } | null>
  companyData: CompanyDataSource
  clock: Clock
  /**
   * How many sends one member may start per company day (lib/config.ts `mailDailySendLimit`, outbound-mail.md "Daily
   * send limit"). Required: a wiring that forgets it does not compile.
   */
  dailySendLimit: number
  /** The company's time zone (the day the limit counts); absent → `DEFAULT_COMPANY_TIME_ZONE` (Japan). */
  timeZoneOf?: (companyId: string) => string
  ids: IdGenerator
  transactions: Transactions
  writer: ServiceRecordWriter
  /** A member's role (null: not a member) — who on a draft's list reads its other sources. */
  roleOf: (companyId: string, userId: string) => Role | null
  payloads: MailPayloadStore
  /**
   * 「使う機能」 受信の振り分け・返事のお願い is on for the company (records.md "Features on and off"):
   * 「返事を待つ」 needs the inbox to see their answer, so it is offered only then. Absent → on.
   */
  inboxOn?: (companyId: string) => boolean
  /**
   * Whether her reply to this 来た連絡, sent now, would put its meeting time on her calendar (the inbox's
   * `replyTimeWouldBePut`; audit H04: the card promises the calendar only then). Absent → no (fails closed).
   */
  scheduleOnCalendar?: (companyId: string, userId: string, interactionId: string, recipients: readonly string[]) => boolean
  /** sha256 hex of a text (the refs; not a secret). */
  digest: (text: string) => string
  /** What a file linked to a mail's case is read with (linked-files.ts); absent → none can be attached. */
  linked?: LinkedFilesDeps
  /** How a record's document is made now; absent → none can be attached or sent. */
  documents?: {
    /** The type of a record the member reads now; null: none to read. */
    typeOf(member: Member, recordId: string): string | null
    /** The plugins the company uses now. */
    plugins(companyId: string): Promise<DocumentPlugin[]>
    /** A plugin's document of a record, for the member as they are now (`compute.document`). */
    make(member: Member, plugin: { id: string; version: string }, args: { recordId: string; document: string }): Promise<Outcome<{ value: unknown }>>
  }
  /** sha256 hex of bytes (an attachment's fingerprint); without it no file can be attached. */
  digestBytes?: (bytes: Uint8Array) => string
  /** The company's members with their ACB email and display name. */
  members: (companyId: string) => Array<{ userId: string; email: string; name: string | null }>
  /**
   * Whether a job of the member waits for their 「議事録を確認する」 to be done by them (a set watch's `review_done` line,
   * job-set-watch.ts `awaitsReviewDone`): then the app never finishes it (the app's row is no event; the job would not start).
   * Absent: taken as yes.
   */
  reviewDoneAwaited?: (companyId: string, userId: string) => boolean
  /** The member's own mail or reply, drafted in the run `runId`, went out: their press on what that run brought (plugin-steps.ts `pressed`). */
  sentOfRun?: (member: Member, runId: string) => void
  /** What a mail's going out moves (a plugin step's `on_sent`): told on its card, and done once it is sent (plugin-steps.ts). Absent: nothing. */
  onSent?: { tells: (member: Member, messageId: string) => MailAfterSent | null; moves: (member: Member, messageId: string) => Promise<void> }
  /**
   * The meeting's calendar attendees, re-read from Google now; null when they cannot be read (minutes, G7),
   * 'not-allowed' when that is for want of the member's own permission. `still`: the
   * right they were read with, asked again synchronously after every later await (minutes.ts `attendsNow`).
   */
  meetingAttendees: (companyId: string, userId: string, meetingId: string) => Promise<{ attendees: Array<{ email: string; name: string | null; organizer: boolean }>; still: () => boolean } | 'not-allowed' | null>
  /**
   * The まとまり's contacts in its outside system, read now through the plugin connector (plugin-import.ts `recordContacts`);
   * `still` as for the attendees.
   */
  /**
   * Whether the AI run `runId` works a step that declares exactly one mail to send (its `sends:`): what it drafts is that
   * one mail, so a draft it makes again revises its own earlier one. Absent, or false: every draft is a mail of its own.
   */
  oneMailOfRun?: (companyId: string, runId: string) => Promise<boolean>
  /**
   * What a draft of the AI run `runId` is held to, when an answer to a mail started that run (services/plugins/step-arrivals.ts):
   * the message it answers, and only those the first mail went to. Null: no such run.
   */
  replyBound?: (member: Member, runId: string) => { interactionId: string; bundleId: string; messageId: string; only: ReadonlySet<string> } | null
  /** Whether the answer to a mail its author sends about this record starts a step of theirs (said on the draft before it is sent). */
  readsAnswers?: (member: Member, recordId: string) => boolean
  bundleContacts: (member: Member, bundleId: string) => Promise<{ ok: true; contacts: Array<{ email: string | null; name: string | null }>; still: () => boolean } | { ok: false; reason: string }>
  /** The display names of the company's connectors that can provide contacts (`plugins.contactProviders`); absent → none. */
  contactSources?: (companyId: string) => string[]
  /** The core role メールを送る (connector-roles.md): the member's own permission at the company's mail connector; never retried. */
  mail: MailSender
  /** メールを読む (the role): a reply's thread — its recipients (source `thread`) and its In-Reply-To / References. */
  mailReader?: Pick<MailReader, 'getThread' | 'getMessage'>
  /**
   * Whether the member's own permission to read their mail still holds now (no await): a thread's recipients are
   * offered, drafted and sent to only while it does, like the calendar's (`collect`'s rights). Absent → never.
   */
  mailReadNow?: (companyId: string, userId: string) => boolean
  /** チャットに返す (the role): a Slack reply, the member's own permission; never retried. */
  chat?: ChatSender
  /** Every company (the retention run opens each one's handle). */
  companyIds: () => string[]
  /** The company's own holidays (`YYYY-MM-DD`): 「返事を待つ」's default day counts business days. */
  holidaysOf?: (companyId: string) => string[]
  /** 出どころ (services/source-slots.ts): a draft's source and the earlier sends on it the sender may see (default: over `companyData`). */
  slots?: SourceSlots
  /**
   * The one rule of concerned records (approval-access.ts `concernedReadingOf`): how the sender reads an earlier send on
   * the same source — named (all of it, or 「送ったことだけ」) or not at all (当事者だけ: the anonymous sentence).
   * Absent → every earlier send is anonymous (the narrowest).
   */
  concerned?: ConcernedReading
}

/** A new mail sent with 「返事を待つ」 ticked: the inbox starts waiting for their answer (outbound-mail.md "Waiting for their answer"). */
export interface SentAwaitingReply {
  companyId: string
  userId: string
  /** The interaction recorded for the sent mail. */
  interactionId: string
  /** Our Message-ID (what their reply references). */
  messageId: string
  sourceRef: string
  occurredAt: string
  /** `wait_until`: the picked day's morning. */
  waitUntil: string
  title: string
  waitingOn: string
  to: string | null
  taskId: string | null
}

/** A reply that left (a person's confirmed send, or 「送られていた」): the inbox hears it as the company's own message in the thread. */
export interface ReplySent {
  companyId: string
  userId: string
  interactionId: string
  channel: 'email' | 'chat'
  /** This message's id in the inbox's terms (mail: its Message-ID; chat: `<channel>:<ts>`). */
  messageId: string
  sourceRef: string
  /** The 連絡's own message id (the inbox finds its interaction by it). */
  references: string[]
  occurredAt: string
  from: string
  /** Who the reply was sent to (mail: the verified recipients; chat: none) — so the inbox knows it answered the sender. */
  to: string[]
  /**
   * The meeting time the sent version settles, as its AI chose it from her free time (inbox.md "A meeting time the AI
   * chose for a reply"); null when that version is a person's (she edited it), a proposal, or none was given.
   */
  schedule: DraftSchedule | null
}

/** What the AI is told when it drafted again the one mail of its run (`runsOwnDraft`). */
const RUN_DRAFT_REVISED_NOTE =
  'この手順のメールは1通です。前に作った下書きを、今回の内容に直しました（新しくは作っていません）。 / This step sends one mail: your earlier draft was revised to this content; nothing new was made.'
const RUN_DRAFT_THERE_TEXT =
  'この手順のメールは1通です。下書きはもう1つ作ってあるので、新しくは作っていません。 / This step sends one mail and its draft is there already: nothing new was made.'
const RUN_DRAFT_KEPT_TEXT =
  'この手順のメールは1通です。前の下書きは本人が直しているので、そのまま残しました（上書きも、ファイルを付けることも、新しく作ることもしていません）。このメールはこれで用意できています。作り直さず、残りの作業を続けて終えてください。 / This step sends one mail and its draft was edited by the person: it was kept as it is; nothing was written over, attached or made. The mail is ready as it is: do not make it again; go on with the rest of the work and finish it.'
/** …when its draft was edited by the person: their words are theirs. */
const CORRECTION_KEPT_TEXT =
  'このメールは本人が自分で直しているので、AI は変えていません。直っていない所として本人に伝えてください。 / The person edited this mail: it was kept as it is. Report it as not corrected.'
/** …and when it would make another mail beside the set's one. */
const RUN_MAIL_IS_THERE_TEXT =
  'この直しのメールは、前に作った下書き（draftId）です。新しくは作っていません。その下書きを直してください。 / The mail to correct is the draft already there (draftId): nothing new was made. Update that draft.'
/** What the AI of a correction (「直す」) is told when the set's mail was sent, or may have been. */
const RUN_MAIL_GONE_TEXT =
  'この手順のメールは、もう送ったか、送れたか分からない状態なので、この直しでは変えられません。何も作っていません。直っていない所として本人に伝えてください。 / Already sent, or it may have been: this correction cannot change it. Nothing was made; report it as not corrected.'
/** The same for a first message to a colleague (`chatRedraft`): one unsent draft per やること and colleague. */
const CHAT_DRAFT_REVISED_NOTE =
  '同じ件で同じ相手への下書きがあったので、それを今回の内容に直しました（新しくは作っていません）。 / Your unsent draft to this colleague on the same matter was revised to this content; nothing new was made.'
const chatDraftKeptText = (id: string) =>
  `同じ件で同じ相手への下書きがもうあり、本人が書いたか直しているので、変えていません（新しくも作っていません）。そのことを伝え、作り直さないでください。 / A draft to this colleague on the same matter is already there and holds the person's own words: it was kept as it is and nothing new was made. Say so; do not make it again (mail_draft_show with id ${id} puts its card here).`
const CHAT_DRAFT_SENT_TEXT =
  'この手順で作った下書きは、もう送ったか、送れたか分からない状態です。同じ相手へもう1通は作っていません。作り直さず、残りの作業を続けてください。 / The message this run drafted to this colleague was already sent, or may have been: no second one was made. Do not make it again; go on with the rest.'
/** Told when the files of before came off with the new words (an app that does not attach after: `filesAfter`). */
const RUN_DRAFT_FILES_OFF_NOTE = ' 前に付けたファイルは外したので、付けるものは今回の attachments で付けてください。 / Its earlier files were taken off: attach what it needs with this call\'s attachments.'
/** `bundleContacts`' answer for a まとまり tied to no outside record (plugin-import.ts `recordContacts`). */
const NOT_LINKED = 'not-linked'
const CHAT_PERSON_GONE_TEXT = 'この相手には、いま Slack で送れません（会社のメンバーでなくなったか、Slack で見つかりません）。何も送っていません。'
const CHAT_REPLY_TITLE = 'Slack の返事'
const CHAT_UNKNOWN_TEXT = OUTBOUND_CHANNEL_WORDS.slack.unknown
const SLACK_CONSENT = 'Slack で送るには、Slack の「返事を送る許可」が要ります（設定 → Slack）。何も送っていません。'
const SLACK_TURNED_OFF = 'Slack の「返事を送る」の許可をオフにしています。アプリの「設定」→「Slack」でオンにしてから、もう一度押してください。何も送っていません。'
const SLACK_UNAVAILABLE = 'いまは Slack で送れません（止められているか、つながりません）。何も送っていません。'

const bad = (error: string, code = 'BAD_REQUEST', extra: Record<string, unknown> = {}) => refuse('bad-request', error, { code, ...extra })
const ATTACHMENT_NOT_FOUND = () => refuse('not-found', 'このファイルは下書きに付いていません。', { code: 'ATTACHMENT_NOT_FOUND' })
/** The longest base64 text of a file within the limit (4 characters per 3 bytes). */
const MAX_BASE64 = Math.ceil(ATTACHMENT_LIMITS.totalBytes / 3) * 4
/** The largest request body an attachment upload may be (the base64 plus the name and version). */
export const ATTACHMENT_BODY_MAX = MAX_BASE64 + 64 * 1024
// A plain character class (no grouped repetition: V8 would run out of stack on a 13 MB text).
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** The bytes of a strict base64 text (standard alphabet, padded), or null. */
function base64Bytes(raw: unknown): Uint8Array | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BASE64 || raw.length % 4 !== 0 || !BASE64_RE.test(raw)) return null
  return new Uint8Array(Buffer.from(raw, 'base64'))
}
/** A message at the chat service (a reply there, or one to a colleague), not a mail. */
const isChat = (fields: Record<string, LedgerValue>) => fields.channel === 'slack'
const notFound = () => refuse('not-found', MAIL_NOT_FOUND.error, { code: MAIL_NOT_FOUND.code })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const REF_RE = /^r[0-9a-f]{24}$/

function refList(raw: unknown, max: number, name: string): string[] | Refusal {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > max || !raw.every(r => typeof r === 'string' && REF_RE.test(r))) {
    return bad(`${name}: a list of recipient refs from mail_recipients (at most ${max})`)
  }
  return raw as string[]
}

/** A refusal of the service writer inside a transaction: thrown to roll the content back, answered as the refusal. */
class WriteFailed extends Error {
  constructor(readonly result: ServiceWriteFailed) { super(result.reason) }
}

export function createOutboundMailService(deps: OutboundMailDeps) {
  const { companyData, writer } = deps
  const slots = deps.slots ?? createSourceSlots({ companyData })
  // 「返事の下調べ」 (owner decision 2026-12-18): what an AI draft is checked against, read for its member as they are now.
  const replyContext = createReplyContextService({ companyData, concerned: deps.concerned, clock: deps.clock })

  /**
   * The server's check of every AI draft, on every way one is made or changed (a new mail, a reply in a mail thread, a
   * Slack reply, a new version): its words (`text`: the subject and body the AI gives) must not copy a company record's
   * text, nor name a record, that the look-up of what it is about holds (`about`: its 連絡, やること, meeting, まとまり) —
   * else 400 `DRAFT_COPIES_RECORD`, nothing written. The basis the AI gives is kept with the version (sources only refs
   * that look-up answered); none given → the version before's (`carried`). A person's draft is theirs: not checked, and a
   * basis in a person's request is ignored.
   */
  function draftBasisFor(member: Member, actor: ActorInput, about: ReadonlyArray<string | null>, text: string, rawBasis: unknown, carried: StoredDraftBasis | null): Outcome<StoredDraftBasis | null> {
    if (actor.kind !== 'ai') return ok(carried)
    const basis = parseDraftBasis(rawBasis)
    if (basis !== null && 'error' in basis) return bad(basis.error, 'MAIL_INVALID')
    const checked = replyContext.checkDraft(member, about.filter((id): id is string => id !== null), text, basis)
    if (!checked.ok) return checked
    return ok(checked.value ?? carried)
  }
  /** The words of a request the check reads (only what it gives: an edit of the recipients alone changes no words). */
  const wordsOf = (body: Record<string, unknown>) => [body.subject, body.body].filter((v): v is string => typeof v === 'string').join('\n')

  /** All or nothing: the fixed content, the record and the rows. */
  function tryWrite<T>(fn: () => NotPromise<T>): T | ServiceWriteFailed {
    try {
      return deps.transactions.run(fn)
    } catch (e) {
      if (e instanceof WriteFailed) return e.result
      throw e
    }
  }

  const refOf = (scope: string, source: RecipientSource, email: string) => `r${deps.digest(`${scope}\n${source}\n${email}`).slice(0, 24)}`
  /**
   * An address at its source: how a draft's recipient is found among the ones offered now. Not its ref: refs carry what
   * the mail is about, and a draft tied to a まとまり later (`linkReused`) keeps the refs its version was made with.
   */
  const atSource = (r: Pick<OutboundRecipientRow, 'source' | 'email'>) => `${r.source}|${r.email}`
  // A reply's 連絡 is part of its context (a draft without one keeps the scope — and the refs — it always had).
  const contextScope = (userId: string, meetingId: string | null, bundleId: string | null, interactionId: string | null = null) =>
    `${userId}|${meetingId ?? ''}|${bundleId ?? ''}${interactionId ? `|${interactionId}` : ''}`
  const replyListeners: Array<(r: ReplySent) => void> = []
  const awaitListeners: Array<(a: SentAwaitingReply) => void> = []
  const sentListeners: Array<(companyId: string, userId: string) => void> = []

  /** The やること a draft was made for: its own `task` link, else a task that links it as what its AI prepared. */
  function taskOf(companyId: string, messageId: string): string | null {
    const records = companyData.forCompany(companyId).records
    const own = records.linksFrom([messageId]).find(l => l.name === 'task' && l.targetId)?.targetId
    if (own) return own
    const preparedBy = records.linksTo([messageId]).filter(l => l.name === 'prepared').map(l => l.sourceId)
    return records.byIds(preparedBy).find(r => r.type === 'task' && r.removedAt === null)?.id ?? null
  }

  /** 「返事を待つ」 is offered for a new mail (not a reply in a thread, not Slack) while the inbox feature is on. */
  const offersAwait = (companyId: string, messageId: string, fields: Record<string, LedgerValue>) =>
    !isChat(fields) && interactionOf(companyId, messageId) === null && (deps.inboxOn?.(companyId) ?? true)

  /** What a draft is about, for the draft check: its 連絡, やること, meeting and まとまり. */
  const aboutOf = (companyId: string, mail: OutboundMailRow) => [interactionOf(companyId, mail.messageId), taskOf(companyId, mail.messageId), mail.meetingId, mail.bundleId]

  /** The 連絡 a draft answers (its `interaction` link), or null. */
  const interactionOf = (companyId: string, messageId: string): string | null =>
    companyData.forCompany(companyId).records.linksFrom([messageId]).find(l => l.name === 'interaction')?.targetId ?? null

  /** The 連絡's thread pointer and its own message id. */
  function pointerOf(companyId: string, interactionId: string): { pointer: ThreadPointer | null; messageId: string | null } {
    const handle = companyData.forCompany(companyId)
    const { fields } = fieldsOf(handle, interactionId)
    // A Slack DM flow's reply goes under its newest message (inbox.md "One flow, one card").
    return { pointer: replyPointerOf(handle, interactionId, fields), messageId: typeof fields.message_id === 'string' ? fields.message_id : null }
  }

  /** The reply's mail thread in the member's own mailbox, read now (null: cannot be read). */
  async function mailThreadOf(member: Member, interactionId: string, unread?: (why: MailReadFailure) => void): Promise<MailThread | null> {
    const reader = deps.mailReader
    const { pointer } = pointerOf(member.companyId, interactionId)
    if (!reader || pointer?.kind !== 'mail') return null
    try {
      const id = await mailThreadIdOf(reader, member, pointer)
      if (!id.ok) { unread?.(id.reason); return null }
      const t = await reader.getThread(member.companyId, member.userId, id.threadId)
      if (!t.ok) unread?.(t.reason)
      return t.ok ? t.value : null
    } catch (err) {
      logError('outbound-mail', 'thread could not be read', err)
      return null
    }
  }

  /** In-Reply-To / References of a reply: the thread's newest message (or the one given) and its ids (well-formed ones only). */
  function replyHeadersOf(thread: MailThread, to: string | null = null): MailReplyHeaders | null {
    // `to`: the one message its writer read — a newer one that came meanwhile is not what it answers.
    const upTo = to === null ? thread.messages.length - 1 : thread.messages.findIndex(m => m.messageIdHeader === to)
    const ids = thread.messages.slice(0, upTo + 1).map(m => m.messageIdHeader).filter((m): m is string => m !== null && MESSAGE_ID_RE.test(m))
    if (ids.length === 0) return null
    return { threadId: thread.id, inReplyTo: ids[ids.length - 1], references: ids.slice(-REPLY_REFERENCES_MAX) }
  }

  function enabled(companyId: string): Refusal | null {
    return companyData.forCompany(companyId).records.settings().enabled
      ? null : refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
  }

  /**
   * A record the member may read, of `kind`: a meeting (type `meeting`) or a まとまり
   * (any type implementing `bundle`), or null.
   */
  function readable(member: Member, id: unknown, kind: 'meeting' | 'bundle' | 'interaction' | 'task'): RecordRow | null {
    if (typeof id !== 'string' || !RECORD_ID_RE.test(id)) return null
    const handle = companyData.forCompany(member.companyId)
    const row = handle.records.byIds([id])[0]
    if (!row || row.removedAt !== null) return null
    const fits = kind === 'meeting'
      ? row.type === MEETING_TYPE
      : kind === 'interaction' || kind === 'task'
        ? row.type === kind
        : implementsInterface(currentTypes(handle.records).get(row.type)?.definition, 'bundle')
    if (!fits) return null
    return recordReader(member, handle.scopes.listWithRules(), deps.concerned).record(row) ? row : null
  }

  /** The company's own domains: the Google Workspace domain, else the author's. */
  function internalDomains(companyId: string, from: string): string[] {
    const google = companyData.forCompany(companyId).connectors.client()?.domain
    return google ? [google, emailDomain(from)] : [emailDomain(from)]
  }

  /**
   * Every verified recipient of a draft context, read fresh from the sources
   * in `need` (default all). A source that cannot be read is reported and offers nothing.
   */
  async function collect(
    member: Member, ctx: Ctx,
    need: ReadonlySet<RecipientSource> | null = null,
    stops: ReadStops = {},
  ): Promise<{ recipients: OutboundRecipientRow[]; unreadable: RecipientSource[]; thread: MailThread | null; still: (chosen: readonly OutboundRecipientRow[]) => boolean }> {
    const scope = contextScope(member.userId, ctx.meetingId, ctx.bundleId, ctx.interactionId)
    const out: OutboundRecipientRow[] = []
    const unreadable: RecipientSource[] = []
    const seen = new Set<string>()
    const add = (source: RecipientSource, rawEmail: string | null, name: string | null, refScope = scope) => {
      const email = normalizeEmail(rawEmail)
      if (!email || seen.has(`${source}|${email}`)) return
      seen.add(`${source}|${email}`)
      out.push({ ref: refOf(refScope, source, email), email, name: name ? name.normalize('NFC').slice(0, 100) : null, source })
    }
    const wants = (s: RecipientSource) => need === null || need.has(s)
    // Each outside source hands back the right it was read with (`still`); every one is asked again after the last
    // await below, so a source whose right was taken away while another was read offers nothing (authorization review
    // follow-up: re-checked after every await).
    const rights: Array<{ source: RecipientSource; still: () => boolean }> = []
    if (ctx.meetingId && wants('calendar')) {
      let got: Awaited<ReturnType<OutboundMailDeps['meetingAttendees']>> = null
      try { got = await deps.meetingAttendees(member.companyId, member.userId, ctx.meetingId) } catch (err) { logError('outbound-mail', 'calendar attendees could not be read', err) }
      if (got === null || got === 'not-allowed') {
        unreadable.push('calendar')
        if (got === 'not-allowed') stops.calendarNotAllowed = true
      } else {
        rights.push({ source: 'calendar', still: got.still })
        const internal = internalDomains(member.companyId, ctx.from)
        for (const a of got.attendees) if (normalizeEmail(a.email) && isExternalAddress(normalizeEmail(a.email)!, internal)) add('calendar', a.email, a.name)
      }
    }
    // The まとまり has no contact to offer: read, with none (or not tied to an outside record at all) — not unreadable.
    let noContacts = false
    // Read for the calendar's too (a send checking only those): whether it has none decides what else is offered.
    if (ctx.bundleId && (wants(CONTACTS_SOURCE) || wants('calendar'))) {
      let r: Awaited<ReturnType<OutboundMailDeps['bundleContacts']>>
      try { r = await deps.bundleContacts(member, ctx.bundleId) } catch (err) { logError('outbound-mail', 'contacts could not be read', err); r = { ok: false, reason: 'error' } }
      if (!r.ok) {
        if (wants(CONTACTS_SOURCE)) unreadable.push(CONTACTS_SOURCE)
        noContacts = r.reason === NOT_LINKED
      } else {
        noContacts = !r.contacts.some(c => normalizeEmail(c.email))
        if (wants(CONTACTS_SOURCE)) {
          rights.push({ source: CONTACTS_SOURCE, still: r.still })
          for (const c of r.contacts) add(CONTACTS_SOURCE, c.email, c.name)
        }
      }
    }
    // A reply: everyone on the thread in the member's own mailbox, read now (the member left out).
    let thread: MailThread | null = null
    if (ctx.interactionId && wants('thread')) {
      thread = await mailThreadOf(member, ctx.interactionId, why => { stops.thread = why })
      if (thread === null) unreadable.push('thread')
      else {
        rights.push({ source: 'thread', still: () => deps.mailReadNow?.(member.companyId, member.userId) ?? false })
        for (const m of thread.messages) {
          for (const a of [...(m.from ? [m.from] : []), ...m.to, ...m.cc]) if (normalizeEmail(a.email) !== ctx.from) add('thread', a.email, a.name || null)
        }
      }
    }
    // The company's members and the typed addresses are read after the last await (authorization review follow-up
    // round 3: a member removed while the thread was looked up was still offered).
    // A まとまり with no contact: the meeting attendees the member already wrote to about it (their own sent mails, the
    // thank-you too), as the calendar's — what they were. Only offered: the new mail names no meeting, so it is never
    // counted as that meeting's thank-you (its one-send guard is untouched).
    if (ctx.bundleId && noContacts && wants('calendar')) {
      for (const sent of service.ownMailsAbout(member, ctx.bundleId)) {
        if (sent.state !== 'sent') continue
        for (const r of [...sent.to, ...sent.cc]) if (r.source === 'calendar') add('calendar', r.email, r.name)
      }
    }
    if (wants('member')) {
      for (const m of deps.members(member.companyId)) if (m.userId !== member.userId) add('member', m.email, m.name)
    }
    if (ctx.messageId && wants('typed')) {
      for (const t of companyData.forCompany(member.companyId).outbound.typedRecipients(ctx.messageId)) add('typed', t.email, t.name, `typed|${ctx.messageId}`)
    }
    const lost = new Set(rights.filter(r => !r.still()).map(r => r.source))
    const recipients = out.filter(r => !lost.has(r.source) && mayGetIt(ctx, r))
    return { recipients, unreadable: lost.size === 0 ? unreadable : [...unreadable, ...lost], thread, still: chosen => recipientsStill(member, chosen, rights) }
  }

  /**
   * The rights `collect`'s recipients were read with, asked again now with no await (authorization review follow-up
   * round 3): the member still a member, every outside source's right (`still`), and every company member offered still
   * one. The one copy a later step asks — a draft's write after its awaits, a send right before it leaves.
   */
  function recipientsStill(member: Member, recipients: readonly OutboundRecipientRow[], rights: ReadonlyArray<{ source: RecipientSource; still: () => boolean }>): boolean {
    if (deps.roleOf(member.companyId, member.userId) === null) return false
    const sources = new Set(recipients.map(r => r.source))
    if (rights.some(r => sources.has(r.source) && !r.still())) return false
    if (!sources.has('member')) return true
    const members = new Set(deps.members(member.companyId).filter(m => m.userId !== member.userId).map(m => normalizeEmail(m.email)))
    return recipients.every(r => r.source !== 'member' || members.has(r.email))
  }

  /**
   * After a draft's awaits (its recipients' sources, the thread), before it is written: the AI's token (`actorGone`),
   * the member's role and the rights its recipients were read with (`still`), each asked again with no await. The
   * member as they are now, or the refusal (authorization review follow-up round 3: the token was read before them).
   */
  function draftAfterAwait(member: Member, actor: ActorInput, still: () => boolean): Member | Refusal {
    if (actorGone(actor)) return credentialGone()
    const role = deps.roleOf(member.companyId, member.userId)
    if (role === null) return notFound()
    if (!still()) return refuse('conflict', recipientGoneText(deps.contactSources?.(member.companyId) ?? []), { code: 'RECIPIENT_GONE' })
    return { ...member, role }
  }

  interface Ctx { meetingId: string | null; bundleId: string | null; interactionId: string | null; messageId: string | null; from: string; only?: ReadonlySet<string> }
  /** Whether a recipient is one this draft may have at all (`replyBound`; anyone offered, for any other). */
  const mayGetIt = (ctx: Ctx, r: OutboundRecipientRow): boolean => !ctx.only || ctx.only.has(r.email)
  const boundOf = (member: Member, runId: string | null | undefined) => (runId ? deps.replyBound?.(member, runId) ?? null : null)
  /** What a draft of such a run is about is the server's to say: another message, record or a chat is refused (null). */
  function aboutBound(bound: NonNullable<ReturnType<typeof boundOf>>, body: Record<string, unknown>): Record<string, unknown> | null {
    const same = (['interactionId', 'bundleId'] as const).every(k => body[k] === undefined || body[k] === null || body[k] === bound[k])
    const other = (['meetingId', 'taskId', 'toMember'] as const).some(k => body[k] !== undefined && body[k] !== null)
    return same && !other ? { ...body, interactionId: bound.interactionId, bundleId: bound.bundleId } : null
  }
  const draftCtx = (companyId: string, mail: OutboundMailRow): Ctx => ({
    meetingId: mail.meetingId, bundleId: mail.bundleId, interactionId: interactionOf(companyId, mail.messageId), messageId: mail.messageId, from: mail.fromEmail,
  })

  /**
   * The domains of the sends this member reads in full (「初めての相手」): a mail the company's setting keeps from them
   * is not counted, so the mark never tells of it (outbound-mail.md "Who reads a sent mail").
   */
  function sentDomainsFor(asked: Member): Set<string> {
    const handle = companyData.forCompany(asked.companyId)
    const byMail = handle.outbound.sentDomains()
    if (byMail.length === 0) return new Set()
    // The role read now (authorization review follow-up round 3): a caller that awaited may hold the role of before.
    const role = deps.roleOf(asked.companyId, asked.userId)
    if (role === null) return new Set()
    const reader = recordReader({ ...asked, role }, handle.scopes.listWithRules(), deps.concerned)
    const rows = primed(reader, handle.records.byIds(byMail.map(m => m.messageId)))
    const reads = new Set(rows.filter(r => r.removedAt === null && reader.record(r)).map(r => r.id))
    return new Set(byMail.filter(m => reads.has(m.messageId)).flatMap(m => m.domains))
  }

  function viewOf(asked: Member, mail: OutboundMailRow, recordId: string): OutboundMailView | null {
    // The one place a draft is shown: for the member as they are now (a send, a reply or a late answer awaited before
    // it; Codex follow-up rounds 1–2) — removed → nothing.
    const role = deps.roleOf(asked.companyId, asked.userId)
    if (role === null) return null
    const member: Member = { ...asked, role }
    const companyId = member.companyId
    const handle = companyData.forCompany(companyId)
    const s = handle.records.states([recordId])[0]
    if (!s) return null
    let fields: Record<string, LedgerValue> = {}
    try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { fields = {} }
    const version = typeof fields.payload_version === 'number' ? fields.payload_version : 1
    const v = handle.outbound.version(mail.messageId, version)
    const payload = deps.payloads.current(companyId, KIND, mail.messageId)
    if (!v || !payload || payload.version !== version) return null
    let body: string | null = null
    let subject = typeof fields.subject === 'string' ? fields.subject : ''
    if (payload.canonical !== null) {
      try {
        const c = JSON.parse(payload.canonical) as { subject?: unknown; body?: unknown }
        if (typeof c.subject === 'string') subject = c.subject
        if (typeof c.body === 'string') body = c.body
      } catch { /* shown without a body */ }
    }
    const schedule = scheduleIn(payload.canonical)
    const start = chatStartTo(payload.canonical)
    const sentDomains = sentDomainsFor(member)
    const internal = internalDomains(companyId, mail.fromEmail)
    const shown = (r: OutboundRecipientRow): MailRecipientView => ({
      ...r, firstTime: isExternalAddress(r.email, internal) && !sentDomains.has(emailDomain(r.email)),
    })
    return {
      id: mail.messageId,
      state: s.state as OutboundMailState,
      version,
      hash: payload.hash,
      channel: isChat(fields) ? 'slack' : 'email',
      interactionId: interactionOf(companyId, mail.messageId),
      from: mail.fromEmail,
      byMe: mail.authorId === member.userId,
      // A first chat message's colleague: kept in its fixed content (gone with the body), not among the mail's addresses —
      // a chat is no mail to their domain (`sentDomains`), and nobody reads the record for being its recipient.
      to: start ? [{ ref: refOf(`chat|${mail.messageId}`, 'member', start.email), email: start.email, name: start.name, source: 'member', firstTime: false }] : v.to.map(shown),
      cc: v.cc.map(shown),
      subject,
      body,
      bodyDeleted: body === null,
      ...(s.state === 'draft' && !isChat(fields) && mail.bundleId && deps.readsAnswers?.(member, mail.bundleId) ? { answerRead: true as const } : {}),
      linkCount: body === null ? 0 : countLinks(body),
      meetingId: mail.meetingId,
      bundleId: mail.bundleId,
      sentAt: typeof fields.sent_at === 'string' ? fields.sent_at : null,
      providerMessageId: typeof fields.provider_message_id === 'string' ? fields.provider_message_id : null,
      lastChangedBy: v.actorKind,
      wordsBy: wordsBy(companyId, mail.messageId, version),
      updatedAt: s.updatedAt,
      attachments: attachmentViews(companyId, member.userId, mail, s.state ?? '', v.attachments ?? []),
      // What the AI looked up (「調べたこと」): its author's alone, read again for them now; an AI version that kept none says so.
      // Never once the body is gone (retention; a version an older build cleaned keeps its column, but it is not shown).
      ...(mail.authorId === member.userId && mail.bodyDeletedAt === null && body !== null && (v.basis || (v.actorKind === 'ai' && !start)) ? { basis: replyContext.basisView(member, v.basis ?? null) } : {}),
      ...(schedule ? { schedule } : {}),
      ...(mail.authorId === member.userId && !isChat(fields) && s.state !== 'discarded' ? toldAfterSent(member, mail.messageId) : {}),
      ...(s.state === 'draft' && mail.authorId === member.userId ? shownEarlier(earlierToSame(member, mail)) : {}),
      // Only her own draft, only with a time the rule still takes now: whether sending it would put it on her calendar (audit H04).
      ...(schedule && s.state === 'draft' && mail.authorId === member.userId ? {
        scheduleOnCalendar: (() => {
          const interactionId = interactionOf(companyId, mail.messageId)
          if (interactionId === null) return false
          if (!draftScheduleSlot(schedule, { timeZone: DEFAULT_COMPANY_TIME_ZONE, nowMs: deps.clock.nowMs() }).ok) return false
          const recipients = [...v.to, ...v.cc].map(r => r.email)
          return deps.scheduleOnCalendar?.(companyId, member.userId, interactionId, recipients) ?? false
        })(),
      } : {}),
      ...(offersAwait(companyId, mail.messageId, fields) ? {
        awaitReply: {
          expected: fields.expects_reply === true,
          defaultUntil: awaitReplyDefault(new Date(deps.clock.nowMs()), deps.holidaysOf?.(companyId) ?? []),
          chosenUntil: typeof fields.reply_wait_until === 'string' ? fields.reply_wait_until : null,
        },
      } : {}),
    }
  }

  /**
   * When the mail ended (sent or discarded), or null while it has not: the mail service's own finish (`finished_at`), else
   * — a draft another writer ended, the inbox putting a reply draft away — its record's move into the ending state it is in
   * now (`endedAtOf`).
   */
  function endedAt(companyId: string, mail: OutboundMailRow, state: string | null): string | null {
    return mail.finishedAt ?? endedAtOf(companyData.forCompany(companyId).records.ledger(mail.messageId), state)
  }

  /**
   * A version's files as shown to `userId`: name, size, sha256 and whether the bytes were deleted (retention). Where a file
   * came from (`origin`) is its author's alone: others who open the sent mail learn nothing of a folder only some read.
   */
  function attachmentViews(companyId: string, userId: string, mail: OutboundMailRow, state: string, list: readonly MailAttachment[]): MailAttachmentView[] {
    if (list.length === 0) return []
    const deleted = new Map(companyData.forCompany(companyId).outbound.deletedAttachmentBytes(mail.messageId).map(r => [r.sha256, r.deletedAt]))
    const originOf = (a: MailAttachment): Pick<MailAttachmentView, 'origin' | 'record'> => {
      if (mail.authorId !== userId) return {}
      const { words, ...record } = a.record ?? {} as Partial<NonNullable<MailAttachment['record']>>
      return { ...(a.origin ? { origin: a.origin } : {}), ...(a.record ? { record: { ...record as AttachmentRecord, ...(state === 'draft' && words !== a.record.digest ? { changed: true } : {}) } } : {}) }
    }
    return list.map(a => deleted.has(a.sha256)
      ? { name: a.name, size: a.size, sha256: a.sha256, ...originOf(a), bytesDeleted: true, bytesDeletedText: fileGoneText(endedAt(companyId, mail, state), state, deleted.get(a.sha256) ?? null) }
      : { name: a.name, size: a.size, sha256: a.sha256, ...originOf(a), bytesDeleted: false })
  }

  /** The member's own draft (the author only; anyone else, another company's id or a missing one: the same 404). */
  function ownDraft(member: Member, messageId: unknown): { mail: OutboundMailRow; state: string; recordVersion: number; fields: Record<string, LedgerValue> } | null {
    if (typeof messageId !== 'string' || !RECORD_ID_RE.test(messageId) || !messageId.startsWith('outbound_message-')) return null
    const handle = companyData.forCompany(member.companyId)
    const mail = handle.outbound.mail(messageId)
    if (!mail || mail.authorId !== member.userId) return null
    const s = handle.records.states([messageId])[0]
    if (!s || s.state === null) return null
    let fields: Record<string, LedgerValue> = {}
    try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { fields = {} }
    return { mail, state: s.state, recordVersion: s.version, fields }
  }

  /**
   * A mail the member may open read-only (GET /outbound/:id, its attachments): their own draft, or a mail whose send
   * started that they read **in full** by the company's 「送ったメールを見られる人」 (outbound-mail.md "Who reads a sent
   * mail": the sender and the To / CC members under 当事者だけ, the place's readers under 案件のメンバー全員). The same
   * rule as every other road (`deps.concerned`); a draft stays its author's alone (the rule says so), a stub reader
   * opens nothing. Every write keeps `ownDraft`.
   */
  function openable(member: Member, messageId: unknown): ReturnType<typeof ownDraft> {
    const own = ownDraft(member, messageId)
    if (own || !deps.concerned || typeof messageId !== 'string' || !RECORD_ID_RE.test(messageId) || !messageId.startsWith('outbound_message-')) return own
    const handle = companyData.forCompany(member.companyId)
    const mail = handle.outbound.mail(messageId)
    const row = mail ? handle.records.byIds([messageId])[0] : undefined
    if (!mail || !row || row.removedAt !== null || !recordReader(member, handle.scopes.listWithRules(), deps.concerned).record(row)) return null
    const s = handle.records.states([messageId])[0]
    if (!s || s.state === null || s.state === 'draft') return null
    let fields: Record<string, LedgerValue> = {}
    try { fields = JSON.parse(s.fields) as Record<string, LedgerValue> } catch { fields = {} }
    return { mail, state: s.state, recordVersion: s.version, fields }
  }

  function draftAnswer(member: Member, mail: OutboundMailRow): Outcome<{ draft: OutboundMailView }> {
    const view = viewOf(member, mail, mail.messageId)
    return view ? ok({ draft: view }) : notFound()
  }

  /** The member's ACB email (the From of their mail), or null. */
  function fromOf(member: Member): string | null {
    const me = deps.members(member.companyId).find(m => m.userId === member.userId)
    return me ? normalizeEmail(me.email) : null
  }

  /**
   * The draft context from a request: a meeting, a まとまり and/or the 来た連絡 it answers, each one the
   * member may read (a meeting's or 連絡's まとまり is taken along; an owner-only 連絡 is its owner's only).
   */
  function contextOf(member: Member, body: Record<string, unknown>): { meetingId: string | null; bundleId: string | null; interactionId: string | null; taskId: string | null; meeting: RecordRow | null; bundle: RecordRow | null; interaction: RecordRow | null; task: RecordRow | null } | Refusal {
    const given = (v: unknown) => v !== undefined && v !== null
    const meeting = given(body.meetingId) ? readable(member, body.meetingId, 'meeting') : null
    if (given(body.meetingId) && !meeting) return refuse('not-found', '会議が見つかりません', { code: 'RECORD_NOT_FOUND' })
    const interaction = given(body.interactionId) ? readable(member, body.interactionId, 'interaction') : null
    if (given(body.interactionId) && !interaction) return refuse('not-found', '返事をする連絡が見つかりません', { code: 'RECORD_NOT_FOUND' })
    // The やること the mail is for (the consultation's task): its まとまり is taken along; a reply waits there too.
    const task = given(body.taskId) ? readable(member, body.taskId, 'task') : null
    if (given(body.taskId) && !task) return refuse('not-found', 'やることが見つかりません', { code: 'RECORD_NOT_FOUND' })
    let bundle = given(body.bundleId) ? readable(member, body.bundleId, 'bundle') : null
    if (given(body.bundleId) && !bundle) return refuse('not-found', 'まとまり（案件など）が見つかりません', { code: 'RECORD_NOT_FOUND' })
    for (const from of [meeting, interaction, task]) {
      if (bundle || !from) continue
      const linked = companyData.forCompany(member.companyId).records.linksFrom([from.id]).find(l => l.name === 'bundle')
      bundle = linked?.targetId ? readable(member, linked.targetId, 'bundle') : null
    }
    if (!meeting && !bundle && !interaction && !task) return bad('meetingId, bundleId, interactionId or taskId: the meeting, まとまり, 連絡 or やること the mail is about', 'MAIL_CONTEXT_REQUIRED')
    return { meetingId: meeting?.id ?? null, bundleId: bundle?.id ?? null, interactionId: interaction?.id ?? null, taskId: task?.id ?? null, meeting, bundle, interaction, task }
  }

  /** The meeting time a version's fixed content settles (`MailContent.schedule`), or none. */
  function scheduleIn(canonical: string | null): DraftSchedule | null {
    if (canonical === null) return null
    try {
      const s = (JSON.parse(canonical) as { schedule?: unknown }).schedule
      if (s === undefined) return null
      const parsed = parseDraftSchedule(s)
      return 'error' in parsed ? null : parsed
    } catch { return null }
  }

  /** The drafting AI's mark 「返事が来るはず」 (absent = no; an older app never sends it). */
  function expectsReplyOf(body: Record<string, unknown>): boolean | Refusal | undefined {
    if (body.expectsReply === undefined) return undefined
    return typeof body.expectsReply === 'boolean' ? body.expectsReply : bad('expectsReply: true when the mail asks something the other side should answer')
  }

  /**
   * The meeting time the drafting AI chose for a reply (`calendar_free_slots`' `chosen`): only the AI's, only on a reply to
   * a 連絡, a time the settled-slot rule takes now (`draftScheduleSlot`); absent / null = none (proposals carry none).
   */
  function draftScheduleOf(body: Record<string, unknown>, actor: ActorInput, isReply: boolean): DraftSchedule | null | Refusal {
    if (body.schedule === undefined || body.schedule === null) return null
    if (actor.kind !== 'ai') return bad('schedule: only the drafting AI gives the meeting time it chose', 'MAIL_INVALID')
    if (!isReply) return bad('schedule: only a reply to a 連絡 settles a meeting time', 'MAIL_INVALID')
    const parsed = parseDraftSchedule(body.schedule)
    if ('error' in parsed) return bad(parsed.error, 'MAIL_INVALID')
    const slot = draftScheduleSlot(parsed, { timeZone: DEFAULT_COMPANY_TIME_ZONE, nowMs: deps.clock.nowMs() })
    if (!slot.ok) return bad(`schedule: この日時は予定に入れられません（${slot.why}）。calendar_free_slots で選び直してください`, 'MAIL_INVALID')
    return parsed
  }

  /** Resolve refs: from `known` first (kept from the current version), else from fresh sources (read once, lazily). */
  async function resolveRefs(
    member: Member, refs: { to: string[]; cc: string[] }, known: OutboundRecipientRow[],
    ctx: Ctx,
  ): Promise<{ to: OutboundRecipientRow[]; cc: OutboundRecipientRow[]; still: () => boolean } | Refusal> {
    const byRef = new Map(known.map(r => [r.ref, r]))
    // The chosen recipients' rights, asked again later (`recipientsStill`): kept ones (checked when their version was
    // made) for the company's membership, fresh ones with the rights they were read with.
    let rightsOf: (chosen: readonly OutboundRecipientRow[]) => boolean = chosen => recipientsStill(member, chosen, [])
    if ([...refs.to, ...refs.cc].some(r => !byRef.has(r))) {
      const fresh = await collect(member, ctx)
      for (const r of fresh.recipients) if (!byRef.has(r.ref)) byRef.set(r.ref, r)
      rightsOf = fresh.still
    }
    const missing = [...refs.to, ...refs.cc].filter(r => !byRef.has(r))
    if (missing.length > 0) {
      return bad('この宛先は、確かめた宛先の中にありません。宛先は mail_recipients で示されたものから選んでください（アドレスを直接は書けません）。', 'RECIPIENT_NOT_OFFERED', { refs: missing })
    }
    const to = refs.to.map(r => byRef.get(r)!)
    const cc = refs.cc.map(r => byRef.get(r)!)
    // Asked of kept ones too: a person may have added someone to the draft.
    const beyond = [...to, ...cc].filter(r => !mayGetIt(ctx, r))
    if (beyond.length > 0) return bad(BEYOND_REPLY_TEXT, 'RECIPIENT_NOT_OFFERED', { refs: beyond.map(r => r.ref) })
    return { to, cc, still: () => rightsOf([...to, ...cc]) }
  }

  function contentCheck(from: string, to: OutboundRecipientRow[], cc: OutboundRecipientRow[], subject: unknown, body: unknown, reply?: MailReplyHeaders, attachments: readonly MailAttachment[] = [], schedule: DraftSchedule | null = null): { canonical: string; subject: string } | Refusal {
    if (typeof subject !== 'string' || typeof body !== 'string') return bad('subject and body: text', 'MAIL_INVALID')
    const content = { from, to: to.map(r => r.email), cc: cc.map(r => r.email), subject, body, ...(reply ? { reply } : {}), attachments, schedule }
    const problems = mailContentProblems(content)
    if (problems.length > 0) return bad(problems[0], 'MAIL_INVALID', { problems })
    return { canonical: mailContentCanonical(content), subject: subject.normalize('NFC') }
  }

  /** The record's title: the subject, kept within the record title's limit. */
  const titleOf = (subject: string) => (subject.trim() === '' ? '（件名なし）' : subject.trim().slice(0, 200))

  function writeFailed(r: { reason: string }): Refusal {
    if (r.reason === 'stale') return refuse('conflict', 'ほかの変更が先にありました。もう一度読み込んでください。', { code: 'VERSION_CONFLICT' })
    if (r.reason === 'records-off') return refuse('not-found', RECORDS_DISABLED.error, { code: RECORDS_DISABLED.code })
    if (r.reason === 'assignee-cannot-read') return refuse('bad-request', 'この場所の記録として下書きを作れません。', { code: 'MAIL_PLACE_REFUSED' })
    return refuse('conflict', '下書きを保存できませんでした。', { code: 'MAIL_NOT_SAVED', reason: r.reason })
  }

  /**
   * The draft's source (outbound-mail.md "One send per source"): a follow-up round, else its
   * meeting, its 連絡 (thread); none — a mail of a まとまり only, or of nothing — → exempt, sent as
   * before (owner decision: one deal carries many different mails).
   */
  const sourceOfDraft = (companyId: string, mail: OutboundMailRow): Source | null =>
    slots.sourceOfRecord(companyId, mail.messageId, { meeting: mail.meetingId })


  /**
   * The first send on `source` by anyone that the member may see: they read the source and that
   * mail's record (the one reader, never what they cannot see). One that went (or is going) out
   * comes before one whose result is unknown (owner decision 2026-11-24: an unknown send counts,
   * in its own words 「送ろうとしました（届いたか分かりません）」, at the time it was started). Null
   * when there is none they may be told of. Whether one exists is told by place (`heldBy`); who sent it, when and its
   * ［開く］ only when the sender reads that mail (all of it or 「送ったことだけ」) — else the anonymous answer.
   */
  function earlierSend(member: Member, source: Source, ownId: string): MailAlreadySent | null {
    const rows = unanswered(member.companyId, source, companyData.forCompany(member.companyId).outbound.sendsForSource(sourceKey(source)).filter(r => r.messageId !== ownId))
    const seen = slots.heldBy(member, source, rows.map(r => ({ recordId: r.messageId, by: r.by, ...toldOf(r) })))
    const first = seen.find(c => !c.unknown) ?? seen[0]
    if (!first) return null
    // The mail itself may be its parties' alone (当事者だけ, outbound-mail.md "Who reads a sent mail"): then the sender is
    // still stopped — a mail on this source exists at a place they read — but told nothing of who, when or what.
    const handle = companyData.forCompany(member.companyId)
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const named = seen.filter(c => { const r = handle.records.byIds([c.recordId])[0]; return !!r && (reader.record(r) || reader.stub(r)) })
    if (named.length === 0) return { messageId: null, by: null, byName: null, at: null, kind: source.kind, message: alreadySentHiddenText(source.kind), hidden: true }
    const shown = named.find(c => !c.unknown) ?? named[0]
    return namedSend(member, source, shown)
  }

  /**
   * The sends on `source` that still stand in the way of another. On a thread, a send is done with once someone it was
   * written to (the To of the version sent; not Cc, not the sender) wrote into that 連絡 after it: the next reply answers
   * something new. Anyone else's mail, one from before the send, one that came by itself (an automatic reply) or one whose
   * writer was not kept (chat, old rows) changes nothing, and a send still going always counts. A meeting's and a follow-up's sends are never done with.
   */
  function unanswered(companyId: string, source: Source, sends: OutboundSendRow[]): OutboundSendRow[] {
    if (source.kind !== 'thread') return sends
    const { outbound, inbox } = companyData.forCompany(companyId)
    const incoming = inbox.messagesOf(source.id).filter(m => m.direction === 'in')
    return sends.filter(send => {
      if (send.outcome === 'sending') return true
      const own = normalizeEmail(outbound.mail(send.messageId)?.fromEmail)
      const addressees = (outbound.version(send.messageId, send.version)?.to ?? []).filter(r => normalizeEmail(r.email) !== own)
      const written = new Set(addressees.map(r => writerKey(r.email)))
      const sentAt = Date.parse(send.startedAt)
      return !incoming.some(m => !m.automatic && !!m.fromDigest && written.has(m.fromDigest) && Date.parse(m.occurredAt) > sentAt)
    })
  }

  /** What is told of a send that started: whether nobody knows it went, and when it was sent — not when someone answered 「送られていた」 for it. */
  function toldOf(r: OutboundSendRow): { at: string; unknown: boolean } {
    const unknown = r.outcome === 'unknown'
    return { at: unknown || r.reason === 'resolved-by-person' ? r.startedAt : (r.finishedAt ?? r.startedAt), unknown }
  }

  function namedSend(member: Member, source: Source, first: { recordId: string; by: string; at: string; unknown: boolean }): MailAlreadySent {
    const name = first.by === member.userId ? null : (deps.members(member.companyId).find(m => m.userId === first.by)?.name ?? '')
    return {
      messageId: first.recordId, by: first.by, byName: name || null, at: first.at, kind: source.kind,
      message: first.unknown ? triedToSendText(source.kind, name, first.at) : alreadySentText(source.kind, name, first.at),
      ...(first.unknown ? { unknown: true as const } : {}),
    }
  }

  /**
   * One send per source, checked in the same synchronous stretch as the send row that claims it
   * (no other request runs in between, so two people pressing at once cannot both pass). An
   * earlier send the sender may see stops it with 409 `ALREADY_SENT_FOR_SOURCE` unless they gave
   * a reason (「それでも送る」). Every app gets the 409 — one released before this sends no reason,
   * so it shows the sentence with 「アプリを新しくして」 and nothing is sent twice silently.
   */
  function sourceGate(member: Member, mail: OutboundMailRow, resendReason: string | null): { key: string | null; reason: string | null } | Refusal {
    const source = sourceOfDraft(member.companyId, mail)
    if (!source) return { key: null, reason: null }
    const earlier = earlierSend(member, source, mail.messageId)
    if (earlier && !resendReason) {
      return refuse('conflict', `${earlier.message}。${ALREADY_SENT_OLD_APP_TEXT}`, { code: 'ALREADY_SENT_FOR_SOURCE', alreadySent: earlier })
    }
    return { key: sourceKey(source), reason: earlier ? resendReason : null }
  }

  /** The first messages to `toMember` about a やること, or about a まとまり and no やること: newest first, whoever wrote them. */
  function chatStartsLike(companyId: string, about: { taskId: string | null; bundleId: string | null }, toMember: string): OutboundMailRow[] {
    const { records, outbound } = companyData.forCompany(companyId)
    const [name, target] = about.taskId !== null ? ['task', about.taskId] : ['bundle', about.bundleId]
    if (target === null) return []
    const ids = new Set(records.linksTo([target]).filter(l => l.name === name && l.sourceId.startsWith('outbound_message-')).map(l => l.sourceId))
    return [...ids]
      .flatMap(id => { const m = outbound.mail(id); return m && m.toMember === toMember && (about.taskId !== null || taskOf(companyId, id) === null) ? [m] : [] })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.messageId < b.messageId ? 1 : -1))
  }

  /**
   * The newest message that went, is going or may have gone to the same colleague about the same やること, told to the author
   * of `mail`: their own, a round of their own 任せた催促 about it included, and others' only when they read that mail in full
   * (`openable`) — of any other nothing is said, not even that there is one. A まとまり alone tells of none (one 案件 carries many different matters).
   */
  function earlierToSame(member: Member, mail: OutboundMailRow): EarlierToSame | null {
    const taskId = mail.toMember ? taskOf(member.companyId, mail.messageId) : null
    if (!mail.toMember || taskId === null) return null
    const { outbound, entrustedReminders } = companyData.forCompany(member.companyId)
    const others = chatStartsLike(member.companyId, { taskId, bundleId: null }, mail.toMember).map(m => m.messageId).filter(id => id !== mail.messageId)
    const went = outbound.withStartedSend(others).flatMap(id => { const sent = openable(member, id) ? outbound.lastSend(id) : null; return sent ? [sent] : [] })
    const last = went.length > 0 ? went.reduce((a, b) => (b.startedAt > a.startedAt ? b : a)) : null
    const reminded = entrustedReminders.lastTo(member.userId, taskId, mail.toMember)
    if (reminded && (last === null || reminded.claimedAt > last.startedAt)) {
      const unknown = reminded.state === 'unknown'
      const at = unknown ? reminded.claimedAt : (reminded.settledAt ?? reminded.claimedAt)
      // What it is opened by is the やること: a round has no record of its own.
      return { sendId: `${reminded.id}:${reminded.round}`, messageId: taskId, message: earlierToSameText(null, at, unknown) }
    }
    if (last === null) return null
    const { at, unknown } = toldOf(last)
    const who = last.by === member.userId ? null : (deps.members(member.companyId).find(m => m.userId === last.by)?.name ?? '')
    return { sendId: last.id, messageId: last.messageId, message: earlierToSameText(who, at, unknown) }
  }
  const shownEarlier = (earlier: EarlierToSame | null) => (earlier ? { earlierToSame: earlier } : {})

  /** The ledger's note of a send that went out after an earlier one on its source was shown. */
  const resendNote = (reason: string | null | undefined) => (reason ? `同じ件で先に送られたメールがありましたが、それでも送りました。理由：${reason}` : null)

  /**
   * A send of this draft was accepted: its row is `sending`, or it went or may have gone (`sent`,
   * `unknown`) — the rows `startSend` counts as busy. From then on the content is fixed: no edit,
   * no file change (SEND-1). Null when none was. A discard is refused only while `sending`
   * (`discard`): a record left 「下書き」 beside a `sent` / `unknown` row (its move failed) can
   * still be put away, so the refusal points there.
   */
  function acceptedSend(companyId: string, messageId: string): Refusal | null {
    const outcome = companyData.forCompany(companyId).outbound.lastSend(messageId)?.outcome
    if (outcome === 'sending') return refuse('conflict', 'いま送っている途中なので、直したり捨てたりできません。', { code: 'SEND_IN_PROGRESS' })
    if (outcome === 'sent' || outcome === 'unknown') {
      return refuse('conflict', '送信を受け付けたので、もう直せません。片付けるときは「捨てる」を押してください（送ったものは取り消されません）。', { code: 'NOT_DRAFT', state: outcome })
    }
    return null
  }

  /**
   * The send row, claimed only for the draft exactly as the person confirmed it (SEND-1). The
   * checks before it await the sender's account and the recipients' sources, and meanwhile the
   * draft can be edited or discarded; so here — one transaction with the source gate and the send
   * row, no await — it is read again: still a draft (else 409 `NOT_DRAFT`), still the version and
   * hash on screen (else 409 `CONTENT_CHANGED`); nothing is sent otherwise. Once the row is
   * written, edits are refused (`acceptedSend`, checked inside their own transaction) and a
   * discard while it is `sending`. The record's version read here is the one the send's result moves.
   */
  /** Today in the company's time: where it began and where it ends (UTC ISO), for the daily send limit. */
  function companyDay(companyId: string): { start: string; end: string } {
    const zone = deps.timeZoneOf?.(companyId) ?? DEFAULT_COMPANY_TIME_ZONE
    const today = companyNow(deps.clock.nowMs(), zone).slice(0, 10)
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10)
    return { start: new Date(companyTimeMs(`${today}T00:00`, zone)).toISOString(), end: new Date(companyTimeMs(`${tomorrow}T00:00`, zone)).toISOString() }
  }

  function claimSend(
    member: Member, messageId: string, version: number, hash: string, resendReason: string | null, busyText: string, earlierGiven?: unknown,
  ): { sendId: string; gate: { key: string | null; reason: string | null }; recordVersion: number } | Refusal {
    return deps.transactions.run(() => {
      const now = ownDraft(member, messageId)
      if (!now) return notFound()
      if (now.state !== 'draft') return refuse('conflict', 'この下書きはもう送ったか、捨てたか、結果を確かめている途中です。', { code: 'NOT_DRAFT', state: now.state })
      // Asked in the send's own transaction: a correction that began while something was awaited holds it too.
      const correcting = deps.corrections.sendRefusal(member.companyId, 'mail', messageId)
      if (correcting) return correcting
      const payload = deps.payloads.current(member.companyId, KIND, messageId)
      // The content itself still there (retention may have erased it meanwhile: the hash stays, the body is gone).
      if (!payload || payload.canonical === null) return notFound()
      if (now.fields.payload_version !== version || now.fields.payload_hash !== hash || payload.version !== version || payload.hash !== hash) {
        const view = viewOf(member, now.mail, messageId)
        return refuse('conflict', '内容が変わりました。もう一度確かめてください。', { code: 'CONTENT_CHANGED', ...(view ? { draft: view } : {}) })
      }
      // The earlier message to this colleague the card showed is still the newest one, read in the transaction that claims
      // this send: of two drafts pressed one after the other, the second stops once with the first on its card.
      const unseen = earlierNotShownText(earlierToSame(member, now.mail), earlierGiven)
      if (unseen !== null) {
        const view = viewOf(member, now.mail, messageId)
        return refuse('conflict', unseen, { code: 'EARLIER_SEND_NOT_SHOWN', ...(view ? { draft: view } : {}) })
      }
      const gate = sourceGate(member, now.mail, resendReason)
      if ('ok' in gate) return gate
      // A second press while this draft's send is live answers as before (startSend below is what holds it), not as the limit.
      const live = companyData.forCompany(member.companyId).outbound.lastSend(messageId)?.outcome
      if (live === 'sending' || live === 'sent' || live === 'unknown') return refuse('conflict', busyText, { code: 'SEND_IN_PROGRESS' })
      // The daily send limit, counted from the stored send rows in this same transaction (a restart or two sends at
      // once change nothing): every send — mail or Slack reply — goes through here.
      const day = companyDay(member.companyId)
      const sentToday = companyData.forCompany(member.companyId).outbound.sendsStartedSince(member.userId, day.start)
      if (sentToday >= deps.dailySendLimit) {
        return refuse('rate-limited', dailyLimitText(sentToday), {
          code: 'DAILY_SEND_LIMIT', limit: deps.dailySendLimit, sentToday, resetsAt: day.end,
          retryAfterSeconds: Math.max(1, Math.ceil((Date.parse(day.end) - deps.clock.nowMs()) / 1000)),
        })
      }
      const sendId = deps.ids.newId()
      if (!companyData.forCompany(member.companyId).outbound.startSend({
        id: sendId, messageId, version, hash, by: member.userId, startedAt: deps.clock.now(), outcome: 'sending', reason: null, providerMessageId: null, finishedAt: null, sourceKey: gate.key, resendReason: gate.reason,
      })) {
        return refuse('conflict', busyText, { code: 'SEND_IN_PROGRESS' })
      }
      return { sendId, gate, recordVersion: now.recordVersion }
    })
  }

  /** What comes first in its set, with the person it waits for by name (the company's own members only). */
  async function firstOf(member: Member, messageId: string): Promise<NonNullable<OutboundMailView['first']> | null> {
    const first = await deps.openBefore?.(member, messageId)
    if (!first) return null
    const { recordId, approver } = first
    return { recordId, ...(approver === undefined ? {} : { waitsFor: deps.members(member.companyId).find(m => m.userId === approver)?.name ?? null }) }
  }

  /**
   * The messages whose send is being checked now, before it has a row (its recipients and permission are looked up
   * outside): a draft read meanwhile is on its way too. Of this process alone, as the send is: one that stops sends nothing.
   */
  const underWay = new Map<string, number>()
  async function send(member: Member, messageId: unknown, rawBody: unknown): Promise<Outcome<MailSendAnswer>> {
    const id = String(messageId)
    underWay.set(id, (underWay.get(id) ?? 0) + 1)
    try { return await sendStep(member, messageId, rawBody) } finally {
      const left = underWay.get(id)! - 1
      if (left > 0) underWay.set(id, left); else underWay.delete(id)
    }
  }

  async function sendStep(member: Member, messageId: unknown, rawBody: unknown): Promise<Outcome<MailSendAnswer>> {
    const off = enabled(member.companyId)
    if (off) return off
    const d = ownDraft(member, messageId)
    if (!d) return notFound()
    const body = isObj(rawBody) ? rawBody : {}
    if (typeof body.hash !== 'string' || !CONTENT_HASH_RE.test(body.hash)) return bad('hash: the content hash shown on the screen')
    // 「それでも送る」's reason (an app that knows no such step sends none).
    const resendGiven = body.resendReason !== undefined && body.resendReason !== null
    const resendReason = resendGiven ? resendReasonOf(body.resendReason) : null
    if (resendGiven && !resendReason) return bad(`理由は ${RESEND_REASON_MAX} 文字までの1行で書いてください。`, 'RESEND_REASON_INVALID')
    // 「返事を待つ」 (a new mail only): the day the member picked, checked before anything leaves.
    let waitDay: string | null = null
    if (body.awaitReply !== undefined && body.awaitReply !== null && body.awaitReply !== false) {
      if (!offersAwait(member.companyId, d.mail.messageId, d.fields)) return bad('返事を待つのは、新しく送るメールだけです（返事は元の連絡の「返事のお願い」が待ちます）。', 'AWAIT_REPLY_NOT_OFFERED')
      const until = isObj(body.awaitReply) ? body.awaitReply.until : undefined
      const problem = awaitReplyUntilProblem(until, new Date(deps.clock.nowMs()))
      if (problem) return bad(problem, 'AWAIT_REPLY_DATE')
      waitDay = until as string
    }
    if (d.state !== 'draft') return refuse('conflict', 'この下書きはもう送ったか、捨てたか、結果を確かめている途中です。', { code: 'NOT_DRAFT', state: d.state })
    const handle = companyData.forCompany(member.companyId)
    const version = typeof d.fields.payload_version === 'number' ? d.fields.payload_version : 0
    const payload = deps.payloads.current(member.companyId, KIND, d.mail.messageId)
    const v = handle.outbound.version(d.mail.messageId, version)
    if (!payload || !v || payload.canonical === null || payload.version !== version) return notFound()
    // 1. The content on screen is the content now (one character's difference is another hash).
    if (payload.hash !== body.hash || d.fields.payload_hash !== body.hash) {
      const view = viewOf(member, d.mail, d.mail.messageId)
      return refuse('conflict', '内容が変わりました。もう一度確かめてください。', { code: 'CONTENT_CHANGED', ...(view ? { draft: view } : {}) })
    }
    // What the person confirmed, as the one checked value the senders take (approved-content.ts): only this version leaves.
    const shown = approveShown(deps.payloads, member.companyId, KIND, d.mail.messageId, body.hash)
    if (!shown.ok || shown.approved.version !== version) return refuse('conflict', '内容が変わりました。もう一度確かめてください。', { code: 'CONTENT_CHANGED' })
    const approved = shown.approved
    // Mail and chat alike, before anything is looked up outside.
    const first = await firstOf(member, d.mail.messageId)
    if (first) {
      const view = viewOf(member, d.mail, d.mail.messageId)
      return refuse('conflict', SET_FIRST_TEXT, { code: 'SET_FIRST', ...(view ? { draft: { ...view, first } } : {}) })
    }
    if (isChat(d.fields)) return chatSendStep(member, d, approved, resendReason, body)
    let content: { from: string; to: string[]; cc: string[]; subject: string; body: string; reply?: MailReplyHeaders; attachments?: MailAttachment[] }
    try { content = JSON.parse(approvedText(approved, member.companyId)) as typeof content } catch { return notFound() }
    // A place marked as not known yet never goes unless the person said to leave it, for this very content (the hash above).
    // (shared/core/unfilled-marks.ts: whoever wrote the mark.)
    const unfilled = unfilledLeftText(content.subject, content.body)
    if (unfilled !== null && body.leaveUnfilled !== true) return refuse('conflict', unfilled, { code: 'UNFILLED_LEFT' })
    // Files go only when the person was shown each one: the request names them (an app that knows no
    // attachments echoes the hash, which the server made, but cannot name files it never showed).
    const files = Array.isArray(content.attachments) ? content.attachments : []
    if (files.length > 0) {
      const shown = Array.isArray(body.attachmentsShown) ? body.attachmentsShown : null
      if (!shown || shown.length !== files.length || !files.every(f => shown.includes(f.sha256))) {
        return refuse('conflict', ATTACHMENTS_NOT_SHOWN_TEXT, { code: 'ATTACHMENTS_NOT_SHOWN' })
      }
    }
    // 2. The member's permission to send mail (the role メールを送る), from the account the draft names.
    const sender = await deps.mail.senderAccount(member.companyId, member.userId)
    if (!sender.ok && sender.reason === 'consent-needed') {
      return refuse('conflict', 'メールを送るには、Google で「メールを送る許可」が要ります。', { code: 'GOOGLE_CONSENT_NEEDED', needsGoogleConsent: 'mail' })
    }
    if (!sender.ok && sender.reason === 'turned-off') return refuse('conflict', MAIL_TURNED_OFF, { code: 'GOOGLE_FEATURE_OFF', feature: 'mail' })
    if (!sender.ok) return refuse('unavailable', MAIL_UNAVAILABLE, { code: 'GOOGLE_UNAVAILABLE', reason: 'no-connector' })
    const fromAccount = normalizeEmail(sender.account)
    if (fromAccount === null || fromAccount !== normalizeEmail(content.from)) {
      return refuse('conflict', '差出人の Google アカウントが下書きと違います。下書きを作り直してください。', { code: 'FROM_CHANGED' })
    }
    // 3. Every recipient is still at its source right now.
    const all = [...v.to, ...v.cc]
    const need = new Set(all.map(r => r.source))
    const stops: ReadStops = {}
    const fresh = await collect(member, draftCtx(member.companyId, d.mail), need, stops)
    const contactSources = deps.contactSources?.(member.companyId) ?? []
    const failed = fresh.unreadable.filter(s => all.some(r => r.source === s))
    if (failed.length > 0) return unverifiable(failed, stops, deps.mailReadNow?.(member.companyId, member.userId) ?? false, contactSources)
    const now = new Set(fresh.recipients.map(atSource))
    const gone = all.filter(r => !now.has(atSource(r))).map(r => r.ref)
    if (gone.length > 0) {
      return refuse('conflict', recipientGoneText(contactSources), { code: 'RECIPIENT_GONE', goneRefs: gone })
    }
    // 4. Its files, else nothing leaves. (Checked here for the answers before any send row; the message itself is built by
    // the gate, which checks the bytes again.)
    const filesNotReady = await filesRefusal(member, d, v.attachments ?? [])
    if (filesNotReady) return filesNotReady
    // 5. The draft still as confirmed, one send per source, then the operation record, before
    // anything leaves (one send at a time; never twice) — one transaction, no await in between.
    const claim = claimSend(member, d.mail.messageId, version, body.hash, resendReason, 'このメールはいま送っている途中か、すでに送られています。')
    if ('ok' in claim) return claim
    const { sendId, gate, recordVersion } = claim
    // 6. Gmail, once (a reply: into the member's own conversation, with the thread's ids; files: the upload way) — the
    // message built by the gate from the approved version alone, its files' bytes checked against it once more.
    // Built before Gmail is called: a failure here sent nothing, so the send row is settled `not-sent` (never `unknown`).
    let built: ReturnType<typeof mailToSend>
    try {
      built = mailToSend(approved, {
        date: new Date(deps.clock.nowMs()), messageId: from => ourMessageId(sendId, from),
        fileBytes: sha256 => handle.outbound.attachment(d.mail.messageId, sha256)?.bytes ?? null,
      })
    } catch (err) {
      logError('outbound-mail', 'approved mail could not be built', err, { message: logId(d.mail.messageId) })
      built = { ok: false, reason: 'not-a-mail' }
    }
    if (!built.ok) {
      // Files changed between the check above and the claim (nothing reads them in between today), or a stored version
      // that is no mail: nothing leaves.
      const fileChanged = built.reason === 'file-changed'
      logError('outbound-mail', fileChanged ? 'approved mail not built: a file changed' : 'approved mail not built: not a mail', undefined, { message: logId(d.mail.messageId) })
      if (!handle.outbound.finishSend(sendId, sendOutcomeOf({ ok: false, kind: 'not-sent' }), built.reason, null, deps.clock.now())) return lateAnswer(member, d.mail, MAIL_UNKNOWN_TEXT)
      return fileChanged
        ? refuse('conflict', ATTACHMENT_CHANGED_TEXT, { code: 'ATTACHMENT_CHANGED' })
        : refuse('unavailable', SEND_NOT_BUILT_TEXT, { code: 'SEND_NOT_BUILT' })
    }
    const mail = built.mail
    let result: MailSendResult
    let recipientsLost = false
    let approvalLost = false
    try {
      // Right before it leaves (after any token refresh): still this send's `sending` row — not made `unknown` by the
      // clock meanwhile (outbound-mail.md "A send left half-done"), so a cut-off send is never sent after all.
      // Still the approved version (approved-content.ts `stillApproved`): a road that changed the content meanwhile sends nothing.
      // And the rights the recipients were verified with (step 3) and the sender's membership (`recipientsStill`): a
      // right taken away while the token refreshed sends nothing (authorization review follow-up round 3).
      const stillSending = () => {
        if (!(handle.outbound.lastSend(d.mail.messageId)?.id === sendId && handle.outbound.lastSend(d.mail.messageId)?.outcome === 'sending')) return false
        if (!stillApproved(deps.payloads, approved)) {
          approvalLost = true
          return false
        }
        if (fresh.still(all)) return true
        recipientsLost = true
        return false
      }
      const options = { beforeSend: stillSending }
      result = await deps.mail.send(member.companyId, member.userId, mail, options)
    } catch (err) {
      // Whether it left is not known (the build cannot fail for a stored version; a throw in the call can be after sending).
      logError('outbound-mail', 'send threw', err, { message: logId(d.mail.messageId) })
      result = { ok: false, kind: 'unknown', reason: 'error' }
    }
    const at = deps.clock.now()
    const actor = { id: member.userId, kind: 'human' as const, source: null }
    if (result.ok) {
      const gmailId = isObj(result.json) && typeof result.json.id === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(result.json.id) ? result.json.id : null
      if (!handle.outbound.finishSend(sendId, sendOutcomeOf(result), null, gmailId, at)) return lateAnswer(member, d.mail, MAIL_UNKNOWN_TEXT)
      const threadId = isObj(result.json) && typeof result.json.threadId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(result.json.threadId) ? result.json.threadId : null
      const answer = await movedOn(member, d.mail, finishSent(member, d.mail, recordVersion, at, gmailId, content.to.concat(content.cc), actor, sendId, { threadId, waitDay }, resendNote(gate.reason)))
      // Everything of the send is settled and answered: what is told here can neither delay nor fail it.
      for (const listen of sentListeners) {
        try { listen(member.companyId, member.userId) } catch (err) { logError('outbound-mail', 'sent listener failed', err) }
      }
      return answer
    }
    // Only a send known not to have left stays a draft; anything else may have reached them (#1279).
    const outcome = sendOutcomeOf(result)
    if (provenNotSent(outcome)) {
      if (!handle.outbound.finishSend(sendId, outcome, result.googleReason ?? result.reason, null, at)) return lateAnswer(member, d.mail, MAIL_UNKNOWN_TEXT)
      if (result.kind === 'not-sent' && approvalLost) {
        const view = viewOf(member, d.mail, d.mail.messageId)
        return refuse('conflict', '内容が変わりました。もう一度確かめてください。', { code: 'CONTENT_CHANGED', ...(view ? { draft: view } : {}) })
      }
      if (result.kind === 'not-sent' && recipientsLost) return refuse('conflict', recipientGoneText(contactSources), { code: 'RECIPIENT_GONE', goneRefs: [] })
      if (result.kind === 'not-sent' && ['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted'].includes(result.reason)) {
        return refuse('conflict', 'メールを送るには、Google で「メールを送る許可」が要ります。', { code: 'GOOGLE_CONSENT_NEEDED', needsGoogleConsent: 'mail' })
      }
      if (result.kind === 'not-sent' && result.reason === 'feature-off') return refuse('conflict', MAIL_TURNED_OFF, { code: 'GOOGLE_FEATURE_OFF', feature: 'mail' })
      if (result.kind === 'not-sent') return refuse('unavailable', result.reason === VAULT_UNAVAILABLE ? NOT_SENT_VAULT_TEXT : MAIL_UNAVAILABLE, { code: 'GOOGLE_UNAVAILABLE', reason: result.reason })
      return refuse('conflict', 'Gmail が受け付けませんでした。何も送っていません。', { code: 'SEND_REFUSED', ...(result.googleReason ? { googleReason: result.googleReason } : {}) })
    }
    // A lost answer or a 5xx: it may have been sent. Never re-sent; the person checks Gmail.
    if (!handle.outbound.finishSend(sendId, outcome, result.googleReason ?? result.reason, null, at)) return lateAnswer(member, d.mail, MAIL_UNKNOWN_TEXT)
    // The choice is kept: 「送られていた」 later starts the waiting as a confirmed send would.
    const moved = writer.transition(member.companyId, {
      recordId: d.mail.messageId, action: 'send_unknown', expectedVersion: recordVersion, to: 'unknown', actor, ...(waitDay ? { fields: { reply_wait_until: waitDay } } : {}),
      ...(gate.reason ? { note: resendNote(gate.reason)! } : {}),
    })
    if (!moved.ok) logError('outbound-mail', 'unknown state not recorded', undefined, { message: logId(d.mail.messageId), reason: logCode(moved.reason) })
    const view = viewOf(member, d.mail, d.mail.messageId)
    return view ? ok({ outcome: 'unknown', draft: view, message: MAIL_UNKNOWN_TEXT }) : notFound()
  }

  /**
   * Why a draft may not go with these files (null: it may) — the one check of them, asked by its own send and by the press of
   * a set before anything of the set starts. A file made from a record: the document made again now is the one attached. Each file
   * read again from storage: exactly the bytes the version names (size and sha256).
   */
  async function filesRefusal(member: Member, d: { mail: OutboundMailRow; state: string }, files: readonly MailAttachment[]): Promise<Refusal | null> {
    const otherDocument = await recordFilesMoved(member, files)
    if (otherDocument) return otherDocument
    const { outbound } = companyData.forCompany(member.companyId)
    for (const f of files) {
      const row = outbound.attachment(d.mail.messageId, f.sha256)
      const bytes = row?.bytes ?? null
      // Deleted by retention (an idle draft's files): said so, not as a changed file.
      if (row && !bytes) return refuse('conflict', `${fileGoneText(endedAt(member.companyId, d.mail, d.state), d.state, row.bytesDeletedAt)}何も送っていません。`, { code: 'ATTACHMENT_GONE' })
      if (!bytes || !deps.digestBytes || bytes.byteLength !== f.size || deps.digestBytes(bytes) !== f.sha256 || !looksLikePdf(bytes)) {
        logError('outbound-mail', 'attachment does not match its version', undefined, { message: logId(d.mail.messageId) })
        return refuse('conflict', ATTACHMENT_CHANGED_TEXT, { code: 'ATTACHMENT_CHANGED' })
      }
    }
    return null
  }

  /** Why a mail with these files may not go: one's record gives another document now, or none; null when all are as attached. */
  async function recordFilesMoved(member: Member, files: readonly MailAttachment[]): Promise<Refusal | null> {
    for (const { name, record } of files) {
      if (!record) continue
      const now = await documentNow(member, record)
      if (!now.ok) return refuse('conflict', `「${name}」を、元の仕事から作り直せないため、まだ送っていません。${now.body.error}ファイルを外すと、メールだけを送れます。`, { code: 'DOCUMENT_NOT_MADE' })
      if (now.value.record.digest !== record.digest) return refuse('conflict', RECORD_CHANGED_TEXT, { code: 'DOCUMENT_CHANGED' })
    }
    return null
  }
  /** One of a record's documents as it is now, for the member. */
  async function recordDocument(member: Member, { recordId, document, plugin }: { recordId: string; document?: string; plugin?: string }): Promise<Outcome<RecordDocument>> {
    const type = deps.documents?.typeOf(member, recordId) ?? null
    const found = deps.documents && type !== null ? documentAsked(await deps.documents.plugins(member.companyId), type, { document, plugin }) : null
    if (!deps.documents || found === null) return NO_DOCUMENT()
    if ('choose' in found) return bad(`どの資料かを document で選んでください：${found.choose}`, 'DOCUMENT_CHOOSE')
    const made = await deps.documents.make(member, found.plugin, { recordId, document: found.name })
    // That refusal tells nothing apart: said in this feature's own words.
    if (!made.ok) return made.kind === 'forbidden' ? NO_DOCUMENT() : made
    const filled = made.value.value as FilledDocument
    const name = documentFileName(filled.name)
    return ok({ record: { id: recordId, plugin: found.plugin.id, document: found.name, digest: deps.digest(`${name}\n${filled.html}`) }, name, html: filled.html })
  }
  const documentNow = (member: Member, { id, plugin, document }: AttachmentRecord) => recordDocument(member, { recordId: id, plugin, document })

  /**
   * The files of a version whose words are written now. A person wrote them with the card before them: beside the document
   * attached. An AI may have changed only the tone, so its words stay beside the earlier document, unless it names the
   * document it read (`documentsRead`) and that is the one of now. `moved`: file → the document of now, for words still older.
   */
  async function besideWords(member: Member, actor: ActorInput, files: readonly MailAttachment[], read: unknown): Promise<{ files: MailAttachment[]; moved: Map<string, string> }> {
    const moved = new Map<string, string>()
    return { moved, files: await Promise.all(files.map(async f => {
      if (!f.record) return f
      if (actor.kind !== 'ai') return { ...f, record: { ...f.record, words: f.record.digest } }
      const now = await documentNow(member, f.record)
      if (!now.ok || now.value.record.digest === f.record.words) return f
      const { digest } = now.value.record
      if (Array.isArray(read) && read.includes(digest)) return { ...f, record: { ...f.record, words: digest } }
      moved.set(f.sha256, digest)
      return f
    })) }
  }

  /**
   * A mail went out: the proposals (案, core-types `PROPOSALS`) it was prepared for ask for nothing any more, so each is
   * put away with why. Only its author's own, still a proposal, and only once everything prepared for it has been sent.
   * A やること someone took on is theirs to finish. The mail is sent whatever happens here: a proposal that could not be
   * put away stays, with its 「要らない」; one put away too much comes back with 「戻す」.
   */
  function putProposalsAway(companyId: string, mail: OutboundMailRow): void {
    try {
      const handle = companyData.forCompany(companyId)
      const { records } = handle
      const stateOf = (id: string) => records.states([id])[0]?.state ?? null
      const sources = records.linksTo([mail.messageId]).filter(l => l.name === 'prepared').map(l => l.sourceId)
      for (const row of records.byIds([...new Set(sources)])) {
        const proposal = Object.prototype.hasOwnProperty.call(PROPOSALS, row.type) ? PROPOSALS[row.type] : undefined
        const now = records.states([row.id])[0]
        if (!proposal || !now || row.removedAt !== null || now.state !== proposal.state) continue
        if (fieldsOf(handle, row.id).fields.assignee !== mail.authorId) continue
        const prepared = records.linksFrom([row.id]).filter(l => l.name === 'prepared')
        if (!prepared.every(l => l.targetId !== null && l.targetId.startsWith('outbound_message-') && stateOf(l.targetId) === 'sent')) continue
        const away = writer.transition(companyId, {
          recordId: row.id, action: 'dismiss', expectedVersion: now.version, to: 'dismissed', quiet: true,
          note: '用意していたメールを送ったので、しまいました', actor: MAIL_SENT_ACTOR,
        })
        if (!away.ok) logError('outbound-mail', 'proposal not put away', undefined, { message: logId(mail.messageId), reason: logCode(away.reason) })
      }
    } catch (err) { logError('outbound-mail', 'proposals not put away', err, { message: logId(mail.messageId) }) }
  }

  /** The やること states a sent mail may finish (not yet done, not waiting for a check or someone's acceptance). */
  const FINISHABLE = new Set(['todo', 'in_progress', 'waiting'])
  /**
   * What a やること's run prepared is all carried out: every `prepared` link and every mail drafted for it (its `task` link,
   * as `taskOf` reads it) a mail that was sent or an approval that was approved (carried out), at least one mail among them.
   * Anything else prepared (another kind, gone, still open) keeps it.
   */
  function preparedAllDone(companyId: string, recordId: string): boolean {
    const { records } = companyData.forCompany(companyId)
    const ids = [
      ...records.linksFrom([recordId]).filter(l => l.name === 'prepared').map(l => l.targetId),
      ...records.linksTo([recordId]).filter(l => l.name === 'task').map(l => l.sourceId),
    ].map(id => (id === null ? null : deps.corrections.standsFor(companyId, id)))
    if (ids.length === 0 || ids.some(id => id === null)) return false
    const rows = new Map(records.byIds(ids as string[]).map(r => [r.id, r]))
    const states = new Map(records.states(ids as string[]).map(st => [st.recordId, st.state]))
    let mails = 0
    for (const id of ids as string[]) {
      const row = rows.get(id)
      if (!row || row.removedAt !== null) return false
      const done = row.type === KIND ? states.get(id) === 'sent' : row.type === 'approval' && states.get(id) === 'approved'
      if (!done) return false
      if (row.type === KIND) mails++
    }
    return mails > 0
  }

  /**
   * A mail went out (its send confirmed: the record is `sent`): the work it finished is done, so its person presses nothing
   * more (owner decisions 2026-12-24, 押しを4回に ⑤). Each is put done by the app (`MAIL_SENT_ACTOR`) and comes back with
   * 「やり直す」 from the やること's screen. The mail is sent whatever happens here.
   * - The やること an AI run made for this mail (it links the mail as `prepared`, or the same run drafted the mail for it:
   *   `taskId`, when the step made the やること first): made by the run, never written by a person since (their own work is
   *   theirs to finish), the mail's author its assignee, not waiting for a check (「確かめてから」), its run finished, and
   *   every mail it prepared sent. A mail of unknown outcome is not sent: the やること stays. A nudge (催促) finishes nothing.
   * Judged from what is there now, so it is asked again when the last thing it waited for comes after the mail
   * (`recordWritten`): the approval it also prepared, once approved.
   */
  function finishPreparedWork(companyId: string, mail: OutboundMailRow): void {
    try {
      const handle = companyData.forCompany(companyId)
      const { records } = handle
      const stateOf = (id: string) => records.states([id])[0]?.state ?? null
      const awaitsReply = typeof fieldsOf(handle, mail.messageId).fields.reply_wait_until === 'string'
      // The やること the mail was made for — never by a nudge: a nudge asks for what the やること waits for, it does not finish it.
      // - one that links it as `prepared` (what its run prepared);
      // - the one its own `task` link names (drafted with `taskId`) only when the same run made both: a mail drafted in a
      //   consultation about the やること, or by another run, is about it, not the end of it (independent review of #1758).
      //   Not a send that waits for an answer (返事を待つ), nor a やること that is waiting: what it waits for is still to come.
      const nudge = sourceOfDraft(companyId, mail)?.kind === 'follow-up'
      const prepared = new Set(nudge ? [] : records.linksTo([mail.messageId]).filter(l => l.name === 'prepared').map(l => l.sourceId))
      const mailRun = records.ledger(mail.messageId)[0]?.runId ?? null
      const named = nudge || awaitsReply || mailRun === null ? [] : records.linksFrom([mail.messageId]).filter(l => l.name === 'task' && l.targetId).map(l => l.targetId as string)
      for (const row of records.byIds([...new Set([...prepared, ...named])])) {
        if (row.type !== 'task' || row.removedAt !== null) continue
        const fields = finishable(companyId, row.id)
        if (!fields || fields.assignee !== mail.authorId || fields[TASK_KIND_FIELD] !== undefined && fields[TASK_KIND_FIELD] !== null) continue
        const ledger = records.ledger(row.id)
        const run = ledger[0]?.runId ?? null
        if (!run || ledger[0].actorKind !== 'ai' || ledger.some(e => e.actorKind === 'human')) continue
        if (!prepared.has(row.id) && (run !== mailRun || stateOf(row.id) === 'waiting')) continue
        // Its run not finished (working, or stopped for a person and may go on): its last mail may be still to come.
        const runNow = handle.aiRuns.byId(run)
        if (runNow && runNow.state !== 'done') continue
        if (!preparedAllDone(companyId, row.id)) continue
        finishByApp(companyId, row.id, '用意していたメールを送ったので、完了にしました')
      }
    } catch (err) { logError('outbound-mail', 'work not finished', err, { message: logId(mail.messageId) }) }
  }

  function tellRun(member: Member, mail: OutboundMailRow): void {
    const runId = companyData.forCompany(member.companyId).records.ledger(mail.messageId)[0]?.runId
    if (runId) deps.sentOfRun?.(member, runId)
  }

  const toldAfterSent = (member: Member, messageId: string): Pick<OutboundMailView, 'afterSent'> => {
    const afterSent = deps.onSent?.tells(member, messageId)
    return afterSent ? { afterSent } : {}
  }
  /** Its last act once a mail is `sent`: the record it moves, then the mail as it reads after that. The send's own answer never changes. */
  async function movedOn(member: Member, mail: OutboundMailRow, answer: Outcome<MailSendAnswer>): Promise<Outcome<MailSendAnswer>> {
    if (!answer.ok || !deps.onSent) return answer
    await deps.onSent.moves(member, mail.messageId)
    const draft = viewOf(member, mail, mail.messageId)
    return draft ? ok({ ...answer.value, draft }) : answer
  }

  /** The fields of a やること the app may finish now, or null. */
  function finishable(companyId: string, taskId: string): Record<string, LedgerValue> | null {
    const handle = companyData.forCompany(companyId)
    const { fields } = fieldsOf(handle, taskId)
    const state = handle.records.states([taskId])[0]?.state ?? null
    return state !== null && FINISHABLE.has(state) && fields.when_done !== 'check' ? fields : null
  }

  function finishByApp(companyId: string, taskId: string, note: string): void {
    const now = companyData.forCompany(companyId).records.states([taskId])[0]
    if (!now) return
    const finished = writer.transition(companyId, { recordId: taskId, action: 'complete', expectedVersion: now.version, to: 'done', quiet: true, note, actor: MAIL_SENT_ACTOR })
    if (!finished.ok) logError('outbound-mail', 'work not finished', undefined, { task: logId(taskId), reason: logCode(finished.reason) })
  }

  /**
   * 「議事録を確認する」 of a meeting is done (owner decision 2026-12-24, replacing 11/2's 「人が自分で終える」) once its person's
   * mail of that meeting to someone outside is sent and no proposal (案) of the meeting is left to add or put away, whichever
   * came last. Never while a job of theirs waits for them to finish it (`reviewDoneAwaited`), nor one the app finished
   * before and somebody brought back (「やり直す」): then they finish it.
   */
  function finishReview(companyId: string, meetingId: string): void {
    try {
      const { records, outbound } = companyData.forCompany(companyId)
      const stateOf = (id: string) => records.states([id])[0]?.state ?? null
      const proposal = PROPOSALS.task
      if (!proposal) return
      const links = records.linksTo([meetingId]).filter(l => l.name === proposal.origin)
      const about = records.byIds([...new Set(links.map(l => l.sourceId))]).filter(r => r.removedAt === null)
      const tasks = about.filter(r => r.type === 'task')
      // A proposal still there is the person's to add or put away: the review stays.
      if (tasks.some(r => stateOf(r.id) === proposal.state)) return
      const reviews = tasks.map(r => ({ id: r.id, fields: finishable(companyId, r.id) })).filter(r => r.fields?.[TASK_KIND_FIELD] === MINUTES_REVIEW_KIND)
      if (reviews.length === 0) return
      // The thank-yous: to someone outside the company (a mail among members thanks nobody for a meeting), no reply in a thread.
      const sent = about.filter(r => r.type === KIND && stateOf(r.id) === 'sent' && interactionOf(companyId, r.id) === null).map(r => r.id)
      const ours = new Set(deps.members(companyId).map(m => normalizeEmail(m.email)).filter(e => e !== null))
      const thankedBy = new Set(outbound.startedSendRecipients(sent)
        .filter(m => m.emails.some(e => { const n = normalizeEmail(e); return n !== null && !ours.has(n) }))
        .map(m => outbound.mail(m.messageId)?.authorId))
      for (const { id, fields } of reviews) {
        const person = fields?.assignee
        if (typeof person !== 'string' || !thankedBy.has(person)) continue
        if (deps.reviewDoneAwaited?.(companyId, person) ?? true) continue
        if (records.ledger(id).some(e => e.actorId === MAIL_SENT_ACTOR.id && e.action === 'complete')) continue
        finishByApp(companyId, id, 'この会議のお礼を送り、案も残っていないので、確認も終わりにしました')
      }
    } catch (err) { logError('outbound-mail', 'review not finished', err, { meeting: logId(meetingId) }) }
  }

  /**
   * Any record was written (the engine's `recordWritten`): what a sent mail finishes may have waited for this one — the
   * last proposal of its meeting added or put away, or the approval prepared with it approved. The same rules as at the
   * send, asked again.
   */
  function recordWritten(companyId: string, change: RecordChange): void {
    try {
      const { recordId, fromState, toState } = change.entry
      const { records, outbound } = companyData.forCompany(companyId)
      const proposal = proposalOf(change.type)
      if (proposal && fromState === proposal.state && toState !== proposal.state) {
        for (const l of records.linksFrom([recordId])) if (l.name === proposal.origin && l.targetId) finishReview(companyId, l.targetId)
      }
      if (change.type === 'approval' && toState === 'approved' && fromState !== toState) {
        const tasks = [...records.linksTo([recordId]).filter(l => l.name === 'prepared').map(l => l.sourceId), ...records.linksFrom([recordId]).filter(l => l.name === 'task').map(l => l.targetId)]
          .filter((id): id is string => id !== null)
        const mails = [...records.linksFrom(tasks).filter(l => l.name === 'prepared').map(l => l.targetId), ...records.linksTo(tasks).filter(l => l.name === 'task').map(l => l.sourceId)]
        for (const id of new Set(mails)) {
          const mail = id !== null && records.states([id])[0]?.state === 'sent' ? outbound.mail(id) : null
          if (mail) finishPreparedWork(companyId, mail)
        }
      }
    } catch (err) { logError('outbound-mail', 'work not looked at again', err, { record: logId(change.entry.recordId) }) }
  }

  /** The record → sent, the retention clock, and the 「やりとり」 on its まとまり (design §1-6 step 19). */
  function finishSent(
    member: Member, mail: OutboundMailRow, recordVersion: number, at: string, gmailId: string | null, recipients: string[], actor: { id: string; kind: 'human'; source: null }, sendId: string | null,
    awaiting: { threadId: string | null; waitDay: string | null }, note: string | null = null,
  ): Outcome<MailSendAnswer> {
    const handle = companyData.forCompany(member.companyId)
    const moved = writer.transition(member.companyId, {
      recordId: mail.messageId, action: 'send', expectedVersion: recordVersion, to: 'sent', actor, ...(note ? { note } : {}),
      fields: { sent_at: at, ...(gmailId ? { provider_message_id: gmailId } : {}), ...(awaiting.waitDay ? { reply_wait_until: awaiting.waitDay } : {}) },
    })
    if (!moved.ok) logError('outbound-mail', 'sent state not recorded', undefined, { message: logId(mail.messageId), reason: logCode(moved.reason) })
    else {
      putProposalsAway(member.companyId, mail)
      finishPreparedWork(member.companyId, mail)
      if (mail.meetingId) finishReview(member.companyId, mail.meetingId)
      tellRun(member, mail)
    }
    handle.outbound.setFinished(mail.messageId, at)
    dropUnsentFiles(member.companyId, mail.messageId, at)
    const interactionId = interactionOf(member.companyId, mail.messageId)
    const ownId = sendId ? ourMessageId(sendId, mail.fromEmail) : null
    // A reply belongs to its 連絡's thread (one interaction per thread, inbox.md): the inbox hears it; no new receipt.
    if (interactionId) tellReplySent(member, interactionId, mail.messageId, 'email', ownId, gmailId ? `gmail:${gmailId}` : null, at, mail.fromEmail, recipients)
    else {
      const waiting = awaiting.waitDay && ownId ? { messageId: ownId, threadId: awaiting.threadId } : null
      const receipt = recordInteraction(member, mail, at, gmailId, recipients, waiting)
      if (receipt && ownId && awaiting.waitDay) tellAwaiting(member, mail, receipt, ownId, gmailId, at, awaiting.waitDay)
    }
    const view = viewOf(member, mail, mail.messageId)
    return view ? ok({ outcome: 'sent', draft: view }) : notFound()
  }

  /**
   * A draft that left 「下書き」 (sent or discarded) keeps the bytes of its last version's files only
   * (until retention); the bytes of files taken off earlier go now — nothing will send them.
   */
  function dropUnsentFiles(companyId: string, messageId: string, at: string): void {
    const outbound = companyData.forCompany(companyId).outbound
    const s = companyData.forCompany(companyId).records.states([messageId])[0]
    let version = 0
    try { version = Number((JSON.parse(s?.fields ?? '{}') as { payload_version?: unknown }).payload_version) || 0 } catch { version = 0 }
    const keep = outbound.version(messageId, version)?.attachments?.map(a => a.sha256) ?? []
    outbound.deleteAttachmentBytes(messageId, at, keep)
  }

  /** The meeting time the content that went out settles (its fixed content; only its AI gives one). */
  function sentSchedule(companyId: string, outboundId: string): DraftSchedule | null {
    return scheduleIn(deps.payloads.current(companyId, KIND, outboundId)?.canonical ?? null)
  }

  function tellReplySent(member: Member, interactionId: string, outboundId: string, channel: 'email' | 'chat', messageId: string | null, sourceRef: string | null, at: string, from: string, to: string[] = []) {
    const own = pointerOf(member.companyId, interactionId).messageId
    if (!own || !messageId) return
    const reply: ReplySent = {
      companyId: member.companyId, userId: member.userId, interactionId, channel, messageId, sourceRef: sourceRef ?? `acb:${messageId}`, references: [own], occurredAt: at, from, to,
      schedule: sentSchedule(member.companyId, outboundId),
    }
    for (const listen of replyListeners) {
      try { listen(reply) } catch (err) { logError('outbound-mail', 'reply listener failed', err) }
    }
  }

  /** 「この内容で送る」 of a Slack reply or a first message to a colleague: the member's permission to reply, the send row first, one post. */
  async function chatSendStep(member: Member, d: NonNullable<ReturnType<typeof ownDraft>>, approved: ApprovedContent, resendReason: string | null, given: Record<string, unknown>): Promise<Outcome<MailSendAnswer>> {
    const handle = companyData.forCompany(member.companyId)
    // The reply built by the gate from the approved version alone (its thread and text).
    const built = chatReplyToSend(approved)
    if (!built.ok) return notFound()
    const { content, start } = built
    const unknownText = start ? CHAT_START_WORDS.unknown : CHAT_UNKNOWN_TEXT
    // An app that knows no first message shows no name on it: the press must say whom it was shown.
    if (start && !namesWhomShown(given.recipientsShown, start.email)) {
      return refuse('conflict', CHAT_NOT_SHOWN_TEXT, { code: 'RECIPIENT_NOT_SHOWN' })
    }
    // As for a mail.
    const unfilled = unfilledLeftText(content.body)
    if (unfilled !== null && given.leaveUnfilled !== true) return refuse('conflict', unfilled, { code: 'UNFILLED_LEFT' })
    if (!deps.chat) return chatRefused('unavailable')
    const account = await deps.chat.replierAccount(member.companyId, member.userId)
    if (!account.ok) return chatRefused(account.reason)
    if (normalizeEmail(account.account) !== normalizeEmail(content.from)) {
      return refuse('conflict', 'Slack の許可が下書きを作ったときと違うアカウントのものです。下書きを作り直してください。', { code: 'FROM_CHANGED' })
    }
    const personGone = () => refuse('conflict', CHAT_PERSON_GONE_TEXT, { code: 'RECIPIENT_GONE' })
    const stillColleague = () => !start || deps.members(member.companyId).some(m => normalizeEmail(m.email) === start.email)
    if (start) {
      // The colleague is a member now, and the very person the draft was fixed to.
      if (!stillColleague()) return personGone()
      const found = await deps.chat.findPerson(member.companyId, member.userId, start.email)
      if (!found.ok && found.reason !== 'not-found') return chatRefused(found.reason)
      if (!found.ok || found.person !== start.person || !stillColleague()) return personGone()
    }
    // The draft still as confirmed, one message per source (the same gate as a mail), then the send
    // row — one transaction, no await in between.
    const claim = claimSend(member, d.mail.messageId, approved.version, approved.hash, resendReason, 'このメッセージはいま送っている途中か、すでに送られています。', given.earlierShown)
    if ('ok' in claim) return claim
    const { sendId, gate, recordVersion } = claim
    let result: ChatSendResult
    let approvalLost = false
    try {
      // Right before it leaves (after the mentions are looked up and the token opened): still this send's `sending` row and
      // still the approved version (approved-content.ts `stillApproved`), else nothing is posted.
      const stillPosting = () => {
        if (!(handle.outbound.lastSend(d.mail.messageId)?.id === sendId && handle.outbound.lastSend(d.mail.messageId)?.outcome === 'sending')) return false
        if (!stillColleague()) return false
        if (stillApproved(deps.payloads, approved)) return true
        approvalLost = true
        return false
      }
      result = await deps.chat.reply(member.companyId, member.userId, built.reply, { beforeSend: stillPosting })
    } catch (err) {
      logError('outbound-mail', 'chat reply threw', err, { message: logId(d.mail.messageId) })
      result = { ok: false, kind: 'unknown', reason: 'error' }
    }
    const at = deps.clock.now()
    const actor = { id: member.userId, kind: 'human' as const, source: null }
    if (result.ok) {
      if (!handle.outbound.finishSend(sendId, sendOutcomeOf(result), null, result.ts, at)) return lateAnswer(member, d.mail, unknownText)
      const ref = built.start === undefined ? { channelId: built.content.thread.channel, threadTs: built.content.thread.ts } : { channelId: result.channelId ?? '', threadTs: '' }
      return finishChatSent(member, d.mail, recordVersion, at, result.ts, ref, actor, resendNote(gate.reason))
    }
    // Only a reply known not to have been posted stays a draft; anything else may be in the thread (#1279).
    const outcome = sendOutcomeOf(result)
    if (provenNotSent(outcome)) {
      if (!handle.outbound.finishSend(sendId, outcome, result.reason, null, at)) return lateAnswer(member, d.mail, unknownText)
      if (result.kind === 'not-sent' && !stillColleague()) return personGone()
      if (result.kind === 'not-sent' && approvalLost) {
        const view = viewOf(member, d.mail, d.mail.messageId)
        return refuse('conflict', '内容が変わりました。もう一度確かめてください。', { code: 'CONTENT_CHANGED', ...(view ? { draft: view } : {}) })
      }
      if (result.kind === 'not-sent' && ['no-grant', 'grant-revoked', 'grant-stopped', 'scope-not-granted'].includes(result.reason)) {
        return refuse('conflict', SLACK_CONSENT, { code: 'SLACK_CONSENT_NEEDED', needsSlackConsent: 'reply' })
      }
      if (result.kind === 'not-sent' && result.reason === 'feature-off') return refuse('conflict', SLACK_TURNED_OFF, { code: 'SLACK_FEATURE_OFF', feature: 'reply' })
      if (result.kind === 'not-sent') return refuse('unavailable', result.reason === VAULT_UNAVAILABLE ? NOT_SENT_VAULT_TEXT : SLACK_UNAVAILABLE, { code: 'SLACK_UNAVAILABLE', reason: result.reason })
      return refuse('conflict', 'Slack が受け付けませんでした。何も送っていません。', { code: 'SEND_REFUSED' })
    }
    // A lost answer or a 5xx: it may have been posted. Never re-sent; the person looks at the thread.
    if (!handle.outbound.finishSend(sendId, outcome, result.reason, null, at)) return lateAnswer(member, d.mail, unknownText)
    const moved = writer.transition(member.companyId, { recordId: d.mail.messageId, action: 'send_unknown', expectedVersion: recordVersion, to: 'unknown', actor, ...(gate.reason ? { note: resendNote(gate.reason)! } : {}) })
    if (!moved.ok) logError('outbound-mail', 'unknown state not recorded', undefined, { message: logId(d.mail.messageId), reason: logCode(moved.reason) })
    const view = viewOf(member, d.mail, d.mail.messageId)
    return view ? ok({ outcome: 'unknown', draft: view, message: unknownText }) : notFound()
  }

  /**
   * The answer came after the clock had made this send `unknown` (outbound-mail.md "A send left half-done"): nothing
   * more is done — no state, no receipt, no waiting; the person decides with 送られていた／送られていなかった.
   */
  function lateAnswer(member: Member, mail: OutboundMailRow, message: string): Outcome<MailSendAnswer> {
    logError('outbound-mail', 'answer came after the send was made unknown', undefined, { message: logId(mail.messageId) })
    const view = viewOf(member, mail, mail.messageId)
    return view ? ok({ outcome: 'unknown', draft: view, message }) : notFound()
  }

  function finishChatSent(member: Member, mail: OutboundMailRow, recordVersion: number, at: string, ts: string | null, ref: { channelId: string; threadTs: string }, actor: { id: string; kind: 'human'; source: null }, note: string | null = null): Outcome<MailSendAnswer> {
    const moved = writer.transition(member.companyId, {
      recordId: mail.messageId, action: 'send', expectedVersion: recordVersion, to: 'sent', actor, ...(note ? { note } : {}),
      // A first message (no thread before it) keeps the one-to-one conversation it opened, as its own root.
      fields: { sent_at: at, ...(ts ? { provider_message_id: ts } : {}), ...(ts && ref.channelId && !ref.threadTs ? { slack_thread: `${ref.channelId}:${ts}` } : {}) },
    })
    if (!moved.ok) logError('outbound-mail', 'sent state not recorded', undefined, { message: logId(mail.messageId), reason: logCode(moved.reason) })
    else {
      putProposalsAway(member.companyId, mail)
      tellRun(member, mail)
    }
    companyData.forCompany(member.companyId).outbound.setFinished(mail.messageId, at)
    const interactionId = interactionOf(member.companyId, mail.messageId)
    if (interactionId && ts) tellReplySent(member, interactionId, mail.messageId, 'chat', `${ref.channelId}:${ts}`, `slack:${ref.channelId}:${ts}`, at, mail.fromEmail)
    const view = viewOf(member, mail, mail.messageId)
    return view ? ok({ outcome: 'sent', draft: view }) : notFound()
  }

  /**
   * The まとまり's 相手 (the first record it links to whose type implements `actor` and that
   * the sender reads), as a link of the interaction: one they cannot read does not exist for them
   * (records.md "No leaks").
   */
  function counterpartLink(member: Member, bundleId: string): { counterpart?: string[] } {
    const handle = companyData.forCompany(member.companyId)
    const records = handle.records
    const types = currentTypes(records)
    const reader = recordReader(member, handle.scopes.listWithRules(), deps.concerned)
    const targets = records.linksFrom([bundleId]).map(l => l.targetId).filter((t): t is string => !!t)
    const found = records.byIds(targets).find(r => r.removedAt === null && implementsInterface(types.get(r.type)?.definition, 'actor') && reader.record(r))
    return found ? { counterpart: [found.id] } : {}
  }

  /** The subject a draft's record holds now. */
  function subjectOf(companyId: string, messageId: string): string {
    const s = companyData.forCompany(companyId).records.states([messageId])[0]
    try { return String((JSON.parse(s?.fields ?? '{}') as { subject?: unknown }).subject ?? '') } catch { return '' }
  }

  /**
   * The 「やりとり」 of a sent new mail. With `waiting` (「返事を待つ」 ticked) it also keeps our
   * Message-ID and the Gmail thread (their reply finds it), is placed like the mail itself and is
   * the sender's, already handled (nobody's turn; a reply after the waiting ended is judged again by
   * their AI, inbox.md). Either way it is placed like the mail itself (its まとまり's folder, else its
   * meeting's / 連絡's / やること's place; owner-only and members-only kept, records.md "Members-only
   * records"): the receipt says what was sent, so it is never wider than the mail (audit B-M2).
   */
  function recordInteraction(member: Member, mail: OutboundMailRow, at: string, gmailId: string | null, recipients: string[], waiting: { messageId: string; threadId: string | null } | null = null): string | null {
    const handle = companyData.forCompany(member.companyId)
    const bundle = mail.bundleId ? handle.records.byIds([mail.bundleId])[0] : undefined
    const subject = subjectOf(member.companyId, mail.messageId)
    const domains = [...new Set(recipients.map(emailDomain))].join(', ').slice(0, 500)
    const own = handle.records.byIds([mail.messageId])[0]
    // Without its own record the mail's place is not known: no receipt rather than a guessed one.
    if (!own) { logError('outbound-mail', 'interaction not recorded', undefined, { message: logId(mail.messageId), reason: logCode('no-record') }); return null }
    // Always where the mail itself is (its まとまり's, else its meeting's, 連絡's or やること's place):
    // never wider than the mail — a department task's mail outside any まとまり is not company-wide (audit B-M2).
    const place = placeOfRow(own)
    // The receipt and its tie to the mail in one transaction: a receipt is never readable at its place alone, not even
    // after a crash between the two (the startup backfill, `migrateMailVisibility`, catches one an older build made).
    let made: ReturnType<typeof writer.create>
    try {
      made = tryWrite(() => {
        const r = writer.create(member.companyId, {
          type: 'interaction', title: titleOf(subject), summary: subject.slice(0, 300), ...place,
          fields: {
            occurred_at: at, channel: 'email', counterpart_text: domains, source_ref: gmailId ? `gmail:${gmailId}` : null, needs_reply: false,
            ...(waiting ? { message_id: waiting.messageId, thread_ref: waiting.threadId ? `gmail:${waiting.threadId}` : null, assignee: member.userId } : {}),
          },
          links: bundle ? { bundle: [bundle.id], ...counterpartLink(member, bundle.id) } : {},
          actor: { id: member.userId, kind: 'human', source: null },
          ...(waiting ? { state: 'handled', quiet: true } : {}),
        })
        if (!r.ok) throw new WriteFailed(r)
        // It says what was sent: read by the mail's rule from now on (outbound-mail.md "Who reads a sent mail").
        handle.outbound.setReceipt(mail.messageId, r.record.id)
        return r
      })
    } catch (err) {
      // The mail went out: its send is not undone by a receipt that could not be written (neither half was).
      logError('outbound-mail', 'interaction not recorded', err, { message: logId(mail.messageId), reason: logCode('tie-failed') })
      return null
    }
    if (!made.ok) { logError('outbound-mail', 'interaction not recorded', undefined, { message: logId(mail.messageId), reason: logCode(made.reason) }); return null }
    return made.record.id
  }

  /** 「返事を待つ」: the inbox starts waiting for their answer in that thread (never throws). */
  function tellAwaiting(member: Member, mail: OutboundMailRow, interactionId: string, messageId: string, gmailId: string | null, at: string, waitDay: string) {
    const handle = companyData.forCompany(member.companyId)
    const payload = deps.payloads.current(member.companyId, KIND, mail.messageId)
    const v = payload ? handle.outbound.version(mail.messageId, payload.version) : null
    const first = v?.to[0] ?? null
    // 「〇〇さんからの返事」: a name when the source gave one, else the domain (no address on a shared record).
    const waitingOn = first ? (first.name ? `${first.name}さんからの返事` : `${emailDomain(first.email)} の方からの返事`) : '相手からの返事'
    const event: SentAwaitingReply = {
      companyId: member.companyId, userId: member.userId, interactionId, messageId, sourceRef: gmailId ? `gmail:${gmailId}` : `acb:${messageId}`,
      occurredAt: at, waitUntil: awaitReplyWaitUntil(waitDay), title: titleOf(subjectOf(member.companyId, mail.messageId)), waitingOn, to: first?.email ?? null,
      taskId: taskOf(member.companyId, mail.messageId),
    }
    for (const listen of awaitListeners) {
      try { listen(event) } catch (err) { logError('outbound-mail', 'await listener failed', err) }
    }
  }

  /**
   * Who may see the draft's record: when its 連絡, meeting, やること or まとまり is owner-only or
   * members-only, no more people than see it (`restrictedPlaceOf`: the owner's, the list — with several,
   * who is on all of them), whatever folder the others have (the mail carries their content; a folder
   * would widen it — a まとまり shown to its owner or a list only included, records.md "Other records made
   * for a まとまり"); else the まとまり's / meeting's / 連絡's / やること's folder. `refused`: the author is
   * not among them (only when a record changed meanwhile).
   */
  function placeOf(member: Member, ctx: { meeting: RecordRow | null; bundle: RecordRow | null; interaction: RecordRow | null; task?: RecordRow | null }): ServicePlace | 'refused' {
    const restricted = restrictedPlaceOf([ctx.interaction, ctx.meeting, ctx.task, ctx.bundle], member.userId)
    if (restricted !== null) return restricted
    return { folder: ctx.bundle?.folder ?? ctx.meeting?.folder ?? ctx.interaction?.folder ?? ctx.task?.folder ?? null }
  }

  /** Two places are one when these are the same. */
  const placeKey = (p: { folder?: string | null; personalOwner?: string; members?: readonly string[]; memberSets?: readonly { type: string; id: string }[]; audience?: { id: string } }) => JSON.stringify([
    p.folder || null, p.personalOwner ?? null, p.members ? [...p.members].sort() : null, (p.memberSets ?? []).map(s => `${s.type}:${s.id}`).sort(), p.audience?.id ?? null,
  ])

  /** The draft's place, or the one refusal when the author is not among the people who see its sources. */
  function draftPlace(member: Member, ctx: Parameters<typeof placeOf>[1]): ServicePlace | Refusal {
    const place = placeOf(member, ctx)
    if (place === 'refused') return refuse('bad-request', MAIL_NARROWER_PLACE_REFUSED, { code: 'MAIL_PLACE_REFUSED' })
    // A list, and another source placed by a folder (an 経理部 やること): everyone on the list must read it too.
    const scopes = companyData.forCompany(member.companyId).scopes.listWithRules()
    if (!listReadsSources(member.companyId, scopes, u => deps.roleOf(member.companyId, u), place, [ctx.interaction, ctx.meeting, ctx.task, ctx.bundle])) {
      return refuse('bad-request', MAIL_LIST_WIDER_REFUSED, { code: 'MAIL_PLACE_REFUSED' })
    }
    return place
  }

  /**
   * Whom a draft written again may at most be read by: who would read one made now from the same sources; its author alone
   * where none could be made (a list wider than a source, a source the author no longer reads).
   */
  function noWiderNow(member: Member, messageId: string): ServicePlace {
    const { records } = companyData.forCompany(member.companyId)
    const links = records.linksFrom([messageId])
    const live = new Set(records.byIds(links.flatMap(l => (l.targetId ? [l.targetId] : []))).filter(r => r.removedAt === null).map(r => r.id))
    let unread = false
    const source = (name: 'meeting' | 'bundle' | 'interaction' | 'task') => {
      const id = links.find(l => l.name === name && l.targetId !== null && live.has(l.targetId))?.targetId
      const row = id ? readable(member, id, name) : null
      if (id && !row) unread = true
      return row
    }
    const ctx = { meeting: source('meeting'), bundle: source('bundle'), interaction: source('interaction'), task: source('task') }
    const place = draftPlace(member, ctx)
    return unread || 'ok' in place ? { personalOwner: member.userId } : place
  }

  const linksOf = (ctx: { meetingId: string | null; bundleId: string | null; interactionId: string | null; taskId?: string | null }) => ({
    ...(ctx.bundleId ? { bundle: [ctx.bundleId] } : {}),
    ...(ctx.meetingId ? { meeting: [ctx.meetingId] } : {}),
    ...(ctx.interactionId ? { interaction: [ctx.interactionId] } : {}),
    ...(ctx.taskId ? { task: [ctx.taskId] } : {}),
  })

  function chatCheck(from: string, ref: { channelId: string; threadTs: string }, body: unknown, schedule: DraftSchedule | null = null): { canonical: string } | Refusal {
    if (typeof body !== 'string') return bad('body: text', 'MAIL_INVALID')
    const problems = chatReplyProblems({ body })
    if (problems.length > 0) return bad(problems[0], 'MAIL_INVALID', { problems })
    return { canonical: chatReplyCanonical({ from, channelId: ref.channelId, threadTs: ref.threadTs, body, schedule }) }
  }

  function chatStartCheck(from: string, to: { person: string; email: string; name: string | null }, body: unknown): { canonical: string } | Refusal {
    if (typeof body !== 'string') return bad('body: text', 'MAIL_INVALID')
    const problems = chatReplyProblems({ body })
    if (problems.length > 0) return bad(problems[0], 'MAIL_INVALID', { problems })
    return { canonical: chatStartCanonical({ from, to, body }) }
  }

  /** The member's chat permission is missing, turned off, or the chat cannot be used now: the one answer of a draft and a send. */
  function chatRefused(reason: 'consent-needed' | 'turned-off' | 'unavailable'): Refusal {
    if (reason === 'consent-needed') return refuse('conflict', SLACK_CONSENT, { code: 'SLACK_CONSENT_NEEDED', needsSlackConsent: 'reply' })
    if (reason === 'turned-off') return refuse('conflict', SLACK_TURNED_OFF, { code: 'SLACK_FEATURE_OFF', feature: 'reply' })
    return refuse('unavailable', SLACK_UNAVAILABLE, { code: 'SLACK_UNAVAILABLE', reason: 'no-connector' })
  }

  /**
   * A first message to one colleague (`toMember`: another member of the company, never an address): about a やること or a
   * まとまり, the person at the chat service found by the colleague's company address and fixed with the text. The AI may
   * draft it; only the member's own press sends it.
   */
  async function createChatStart(asked: Member, actor: ActorInput, body: Record<string, unknown>, ctx: Exclude<ReturnType<typeof contextOf>, Refusal>): Promise<Outcome<{ draft: OutboundMailView; reused?: true; note?: string }>> {
    const given = (v: unknown) => Array.isArray(v) && v.length > 0
    if (given(body.toRefs) || given(body.ccRefs)) return bad('Slack で送る相手は、メンバー1人だけです。', 'MAIL_INVALID')
    if (ctx.interactionId || ctx.meetingId) return bad('新しい Slack は、やることかまとまり（案件など）について送ります。', 'MAIL_INVALID')
    const colleague = () => deps.members(asked.companyId).find(m => m.userId === body.toMember && m.userId !== asked.userId)
    const to = colleague()
    const email = to ? normalizeEmail(to.email) : null
    if (!to || !email) return bad('Slack で送れるのは、会社のほかのメンバー1人だけです。', 'CHAT_PERSON_REFUSED')
    const from = fromOf(asked)
    if (!from) return notFound()
    const text = chatStartCheck(from, { person: '', email, name: to.name }, body.body)
    if ('ok' in text) return text
    if (!deps.chat) return chatRefused('unavailable')
    const found = await deps.chat.findPerson(asked.companyId, asked.userId, email)
    if (!found.ok && found.reason !== 'not-found') return chatRefused(found.reason)
    if (!found.ok) return refuse('conflict', 'この相手は、会社のメールアドレスで Slack に見つかりません。', { code: 'CHAT_PERSON_NOT_FOUND' })
    // After the await, everything as it is now (as for a mail).
    const member = draftAfterAwait(asked, actor, () => true)
    if ('ok' in member) return member
    if (normalizeEmail(colleague()?.email ?? '') !== email) return bad('Slack で送れるのは、会社のほかのメンバー1人だけです。', 'CHAT_PERSON_REFUSED')
    const now = contextOf(member, body)
    if ('ok' in now) return now
    if (now.bundleId !== ctx.bundleId || now.taskId !== ctx.taskId) return notFound()
    const checked = chatStartCheck(from, { person: found.person, email, name: to.name }, body.body)
    if ('ok' in checked) return checked
    const basis = draftBasisFor(member, actor, [now.taskId, now.bundleId], wordsOf(body), body.basis, null)
    if (!basis.ok) return basis
    // Looked for and written in one transaction: two calls at once make one draft, the later one revising the earlier.
    return deps.transactions.run((): Outcome<{ draft: OutboundMailView; reused?: true; note?: string }> => {
      const before = chatRedraft(member, actor, now, to.userId)
      if (before === null) return insertChatDraft(member, actor, now, from, CHAT_START_WORDS.title(to.name), checked.canonical, {}, basis.value, to.userId)
      if ('ok' in before) return before
      const revised = newVersion(member, actor, before, Number(before.fields.payload_version ?? 0), checked.canonical, '', [], [], {}, { list: [] }, basis.value)
      return revised.ok ? ok({ ...revised.value, reused: true as const, note: CHAT_DRAFT_REVISED_NOTE }) : revised
    })
  }

  /**
   * What an AI's first message to a colleague does to the ones before it on the same matter: its unsent draft to revise, a
   * refusal, or null (a new draft; a person's own always is). The same matter: the やること, whichever turn drafts; with a
   * まとまり only, what this very run made (one 案件 carries many matters). Never over a person's words, and no second one
   * after the run's own went (asked again in a consultation, a new one is made: its card shows the earlier).
   */
  function chatRedraft(member: Member, actor: ActorInput, now: { taskId: string | null; bundleId: string | null }, toMember: string): NonNullable<ReturnType<typeof ownDraft>> | Refusal | null {
    if (actor.kind !== 'ai') return null
    const { records } = companyData.forCompany(member.companyId)
    const chain = actor.runId ? deps.corrections.chainOf(member.companyId, actor.runId) : []
    // Written by this run, made or revised: a draft taken over from a consultation or another run is its one message too.
    const ofRun = (id: string) => records.ledger(id).some(e => chain.includes(e.runId ?? ''))
    const mine = chatStartsLike(member.companyId, now, toMember)
      .filter(m => now.taskId !== null || ofRun(m.messageId))
      .flatMap(m => { const d = ownDraft(member, m.messageId); return d && d.state !== 'discarded' ? [d] : [] })
    const accepted = (d: { mail: OutboundMailRow }) => acceptedSend(member.companyId, d.mail.messageId)
    if (mine.some(d => ofRun(d.mail.messageId) && (d.state !== 'draft' || accepted(d) !== null))) return refuse('conflict', CHAT_DRAFT_SENT_TEXT, { code: 'RUN_MESSAGE_SENT' })
    const draft = mine.find(d => d.state === 'draft')
    if (!draft) return null
    const going = accepted(draft)
    // On its way it may still come back a draft; one that went leaves nothing to revise.
    if (going) return going.body.code === 'SEND_IN_PROGRESS' ? going : null
    return touchedByPerson(member.companyId, draft.mail.messageId, Number(draft.fields.payload_version ?? 0)) ? refuse('conflict', chatDraftKeptText(draft.mail.messageId), { code: 'RUN_DRAFT_KEPT' }) : draft
  }

  /** A Slack reply's draft: no recipients, no subject; the thread fixed with it. */
  async function createChatReply(member: Member, actor: ActorInput, body: Record<string, unknown>, ctx: Exclude<ReturnType<typeof contextOf>, Refusal>, ref: Extract<ThreadPointer, { kind: 'chat' }>): Promise<Outcome<{ draft: OutboundMailView }>> {
    const given = (v: unknown) => Array.isArray(v) && v.length > 0
    if (given(body.toRefs) || given(body.ccRefs)) return bad('Slack への返事には宛先がありません（スレッドに返します）。', 'MAIL_INVALID')
    const from = fromOf(member)
    if (!from) return notFound()
    const schedule = draftScheduleOf(body, actor, true)
    if (schedule !== null && 'ok' in schedule) return schedule
    const checked = chatCheck(from, ref, body.body, schedule)
    if ('ok' in checked) return checked
    const basis = draftBasisFor(member, actor, [ctx.interactionId, ctx.taskId, ctx.meetingId, ctx.bundleId], wordsOf(body), body.basis, null)
    if (!basis.ok) return basis
    return insertChatDraft(member, actor, ctx, from, CHAT_REPLY_TITLE, checked.canonical, { slack_thread: `${ref.channelId}:${ref.threadTs}` }, basis.value)
  }

  /** A chat draft (a reply or a first message) written: its fixed content, its record and its rows, all or nothing. */
  function insertChatDraft(
    member: Member, actor: ActorInput, ctx: Exclude<ReturnType<typeof contextOf>, Refusal>, from: string, title: string, canonical: string,
    extra: Record<string, LedgerValue>, basis: StoredDraftBasis | null, toMember: string | null = null,
  ): Outcome<{ draft: OutboundMailView }> {
    const messageId = `outbound_message-${deps.ids.newToken().slice(0, 16)}`
    const at = deps.clock.now()
    const handle = companyData.forCompany(member.companyId)
    const mail: OutboundMailRow = { messageId, authorId: member.userId, fromEmail: from, meetingId: ctx.meetingId, bundleId: ctx.bundleId, createdAt: at, finishedAt: null, bodyDeletedAt: null, toMember }
    const place = draftPlace(member, ctx)
    if ('ok' in place) return place
    const made = tryWrite(() => {
      const fixed = deps.payloads.fix(member.companyId, KIND, messageId, canonical)
      if (!fixed || fixed.version !== 1) throw new WriteFailed({ ok: false, reason: 'exists' })
      const r = writer.create(member.companyId, {
        type: 'outbound_message', id: messageId, title,
        ...place,
        fields: { requested_by: member.userId, assignee: member.userId, subject: '', payload_hash: fixed.hash, payload_version: 1, channel: 'slack', ...extra },
        links: linksOf(ctx),
        actor: { id: member.userId, ...actor, source: actor.source ?? null },
      })
      if (!r.ok) throw new WriteFailed(r)
      handle.outbound.insertMail(mail)
      handle.outbound.insertVersion({ messageId, version: 1, to: [], cc: [], basis, actorKind: actor.kind, createdAt: at })
      return r
    })
    if (!made.ok) return writeFailed(made)
    return draftAnswer(member, mail)
  }

  /**
   * The member's own mail of a meeting, found again when it is asked for once the meeting belongs to a まとまり: tied to that
   * まとまり, so its screen shows the mail instead of saying there is none. Only the まとまり the meeting itself is linked to
   * (a person's choice), never another one the AI names. `now` is what the member reads now (`contextOf`), and the mail
   * is theirs. Nobody sees the mail who did not before: its place stays, and it is not tied when a new mail about the same
   * would be placed elsewhere (the まとまり is seen by fewer people), nor to a second まとまり. A
   * send under way or not known is left alone (its result is written on the record version it started from).
   * Returns the row as it is afterwards; a tie that cannot be written leaves the mail as it was.
   */
  function linkReused(member: Member, actor: ActorInput, mail: OutboundMailRow, now: Parameters<typeof placeOf>[1]): OutboundMailRow {
    const { bundle } = now
    if (!bundle || mail.bundleId !== null || mail.authorId !== member.userId) return mail
    const handle = companyData.forCompany(member.companyId)
    if (!mail.meetingId || !handle.records.linksFrom([mail.meetingId]).some(l => l.name === 'bundle' && l.targetId === bundle.id)) return mail
    const own = ownDraft(member, mail.messageId)
    const row = handle.records.byIds([mail.messageId]).find(r => r.removedAt === null)
    if (!own || !row || !(own.state === 'sent' || (own.state === 'draft' && acceptedSend(member.companyId, mail.messageId) === null))) return mail
    // Only one that stands where a new mail about the same would be made now (`draftPlace`, never wider than what it is
    // about), or that its author alone sees.
    const place = draftPlace(member, now)
    if ('ok' in place || (row.personalOwner !== member.userId && placeKey(placeOfRow(row)) !== placeKey(place))) return mail
    const tied = tryWrite(() => {
      const r = writer.transition(member.companyId, {
        recordId: mail.messageId, action: 'edit', expectedVersion: own.recordVersion, to: null, quiet: true,
        links: { bundle: [bundle.id] }, actor: { id: member.userId, ...actor, source: actor.source ?? null },
      })
      if (!r.ok) throw new WriteFailed(r)
      handle.outbound.setBundle(mail.messageId, bundle.id)
      return r
    })
    return tied.ok ? handle.outbound.mail(mail.messageId) ?? mail : mail
  }

  /** A new version of a draft: the content, the record's fields and the recipients, all or nothing. */
  /**
   * Who wrote a draft's words as they are at `latest` (subject, body, recipients): the author of the newest version whose
   * words differ from the version before it — one that only attached files or kept a basis is passed over. A version whose
   * text retention cleared counts as a change (nothing to compare with). The one rule: the view's `wordsBy` and the run's
   * refusal to write over a person's words (`update`) read it.
   */
  function wordsBy(companyId: string, messageId: string, latest: number): 'human' | 'ai' {
    const outbound = companyData.forCompany(companyId).outbound
    const wordsAt = (v: number): string | null => {
      const text = deps.payloads.at(companyId, KIND, messageId, v)?.canonical ?? null
      if (text === null) return null
      try {
        const c = JSON.parse(text) as { to?: unknown; cc?: unknown; subject?: unknown; body?: unknown }
        return JSON.stringify([c.to ?? null, c.cc ?? null, c.subject ?? null, c.body ?? null])
      } catch { return null }
    }
    let here = wordsAt(latest)
    for (let v = latest; v > 1; v--) {
      const before = wordsAt(v - 1)
      if (here === null || before === null || here !== before) return outbound.version(messageId, v)?.actorKind ?? 'human'
      here = before
    }
    return outbound.version(messageId, 1)?.actorKind ?? 'human'
  }

  function newVersion(
    member: Member, actor: ActorInput, d: NonNullable<ReturnType<typeof ownDraft>>, version: number, canonical: string, subject: string, to: OutboundRecipientRow[], cc: OutboundRecipientRow[],
    extra: Record<string, LedgerValue> = {}, files: { list: readonly MailAttachment[]; store?: () => void; writtenBy?: ActorInput['kind'] } = { list: [] }, basis: StoredDraftBasis | null = null,
  ): Outcome<{ draft: OutboundMailView }> {
    const handle = companyData.forCompany(member.companyId)
    const next = version + 1
    const at = deps.clock.now()
    let accepted: Refusal | null = null
    const moved = tryWrite(() => {
      // A send accepted since this edit began (its checks may have awaited the sources): the content stays as sent (SEND-1).
      accepted = acceptedSend(member.companyId, d.mail.messageId)
      if (accepted) throw new WriteFailed({ ok: false, reason: 'stale' })
      const fixed = deps.payloads.fix(member.companyId, KIND, d.mail.messageId, canonical)
      if (!fixed || fixed.version !== next) throw new WriteFailed({ ok: false, reason: 'stale' })
      const edit: Parameters<typeof writer.transition>[1] = {
        recordId: d.mail.messageId, action: 'edit', expectedVersion: d.recordVersion, to: null,
        fields: { subject, payload_hash: fixed.hash, payload_version: next, ...extra }, actor: { id: member.userId, ...actor, source: actor.source ?? null },
      }
      const placed = writer.transition(member.companyId, { ...edit, noWiderThan: noWiderNow(member, d.mail.messageId) })
      // Standing where its author does not read by place: the words are still theirs to correct, and it stays there.
      const r = !placed.ok && placed.reason === 'bad-place' ? writer.transition(member.companyId, edit) : placed
      if (!r.ok) throw new WriteFailed(r)
      // A new file's bytes with the version that names it (all or nothing).
      files.store?.()
      handle.outbound.insertVersion({ messageId: d.mail.messageId, version: next, to, cc, attachments: [...files.list], basis, actorKind: files.writtenBy ?? actor.kind, createdAt: at })
      return r
    })
    if (accepted) return accepted
    if (!moved.ok) return writeFailed(moved)
    return draftAnswer(member, d.mail)
  }

  /**
   * A new version with another list of files (`change` returns it, null = nothing to change, or
   * 'not-found'): the same checks and transaction as any edit; the recipients, subject and body
   * stay as they are.
   */
  function changeFiles(
    member: Member, actor: ActorInput, d: NonNullable<ReturnType<typeof ownDraft>>, expectedVersion: number,
    change: (list: readonly MailAttachment[]) => { list: MailAttachment[]; store?: (handle: ReturnType<CompanyDataSource['forCompany']>) => void; swapped?: true } | null | 'not-found',
  ): Outcome<{ draft: OutboundMailView }> {
    if (d.state !== 'draft') return refuse('conflict', 'この下書きはもう直せません。', { code: 'NOT_DRAFT', state: d.state })
    const handle = companyData.forCompany(member.companyId)
    const accepted = acceptedSend(member.companyId, d.mail.messageId)
    if (accepted) return accepted
    const version = typeof d.fields.payload_version === 'number' ? d.fields.payload_version : 0
    if (expectedVersion !== version) return refuse('conflict', 'ほかの変更が先にありました。もう一度読み込んでください。', { code: 'VERSION_CONFLICT', version })
    const current = handle.outbound.version(d.mail.messageId, version)
    const payload = deps.payloads.current(member.companyId, KIND, d.mail.messageId)
    if (!current || !payload || payload.canonical === null || payload.version !== version) return notFound()
    let old: { subject: string; body: string; reply?: MailReplyHeaders }
    try { old = JSON.parse(payload.canonical) as typeof old } catch { return notFound() }
    const next = change(current.attachments ?? [])
    if (next === 'not-found') return ATTACHMENT_NOT_FOUND()
    if (next === null) return draftAnswer(member, d.mail)
    const problems = attachmentListProblems(next.list)
    if (problems.length > 0) return bad(problems[0], 'ATTACHMENT_INVALID', { problems })
    const checked = contentCheck(d.mail.fromEmail, current.to, current.cc, old.subject, old.body, old.reply, next.list)
    if ('ok' in checked) return checked
    return newVersion(member, actor, d, version, checked.canonical, checked.subject, current.to, current.cc, {}, {
      list: next.list, ...(next.store ? { store: () => next.store!(handle) } : {}),
      // The app put a file's newer PDF in its place: the person changed nothing, so an AI's version stays the AI's, with its
      // notes on the card. (A swap by the AI is always the AI's; the record's history names who asked.)
      ...(next.swapped && actor.kind === 'human' ? { writtenBy: current.actorKind } : {}),
    }, current.basis ?? null)
  }

  /**
   * An AI run that drafts again the one mail its step sends (it was retried, or wrote it anew): the draft this run made
   * (created — a draft it only revised, like the meeting's thank-you made by the reading, is never taken), the member's,
   * still a draft, about the same meeting, まとまり, 連絡 and やること — and only that one. Null: make a new draft as always (no run, a step that sends more than one mail or none, nothing of the run's, or
   * more than one: a thank-you and a proposal are never made one).
   */
  async function runsOwnDraft(member: Member, actor: ActorInput, ctx: { meetingId: string | null; bundleId: string | null; interactionId: string | null; taskId: string | null }): Promise<string | Refusal | null> {
    if (actor.kind !== 'ai' || !actor.runId || !deps.oneMailOfRun) return null
    const runId = actor.runId
    const chain = deps.corrections.chainOf(member.companyId, runId)
    const handle = companyData.forCompany(member.companyId)
    const about = [ctx.interactionId, ctx.taskId, ctx.meetingId, ctx.bundleId]
    // Made by this run: its keyed write named it, and the draft's first entry is the run's (a mail the create only
    // returned — the meeting's thank-you made before, `findMeetingOutput` — is another's).
    // A Slack message is never that mail, whatever it is about.
    const mine = () => [...new Set(chain.flatMap(id => handle.aiRuns.operations(id)).flatMap(o => (o.kind === 'mail-draft' && o.refKind === 'outbound' && o.refId ? [o.refId] : [])))]
      .filter(id => chain.includes(handle.records.ledger(id)[0]?.runId ?? ''))
      .flatMap(id => { const d = ownDraft(member, id); return d && d.state !== 'discarded' && !isChat(d.fields) ? [d] : [] })
    const before = mine()
    // 「直す」: the set has one mail — never a second one beside it (said to be about something else), nor after it went.
    const correcting = chain.length > 1
    const elsewhere = before.length === 1 && aboutOf(member.companyId, before[0].mail).some((v, i) => v !== about[i])
    if (before.length !== 1 || (!correcting && (before[0].state !== 'draft' || elsewhere))) return null
    if (!(await deps.oneMailOfRun(member.companyId, runId))) return null
    if (correcting && before[0].state !== 'draft') return refuse('conflict', RUN_MAIL_GONE_TEXT, { code: 'CORRECTION_TOO_LATE' })
    if (correcting && elsewhere) return refuse('conflict', RUN_MAIL_IS_THERE_TEXT, { code: 'CORRECTION_SAME_MAIL', draftId: before[0].mail.messageId })
    // Read again after the await: still the run's one draft.
    const now = mine()
    return now.length === 1 && now[0].mail.messageId === before[0].mail.messageId && now[0].state === 'draft' ? now[0].mail.messageId : null
  }

  /** Whether a person wrote any version of a draft (their words are never written over by their AI's draft made again). */
  // Any version by a person, not only words (`wordsBy`, #1750): a file a person attached would be lost when the run drafts again.
  function touchedByPerson(companyId: string, messageId: string, latest: number): boolean {
    const outbound = companyData.forCompany(companyId).outbound
    for (let v = 1; v <= latest; v++) if (outbound.version(messageId, v)?.actorKind === 'human') return true
    return false
  }

  const service = {
    /** Why the member's own draft may not go with the files it has now; null: it may, or it is no draft of theirs (its send says so). */
    async filesRefusal(member: Member, messageId: string): Promise<Refusal | null> {
      const d = ownDraft(member, messageId)
      if (!d || d.state !== 'draft' || typeof d.fields.payload_version !== 'number') return null
      const files = companyData.forCompany(member.companyId).outbound.version(messageId, d.fields.payload_version)?.attachments ?? []
      return filesRefusal(member, d, files)
    },

    /**
     * What the member's own mail says now, or said at `asOf` (its newest version by then), line by line: what a correction
     * (「直す」, prepared-press.ts) is compared by. A version whose text retention cleared says nothing.
     */
    lines(member: Member, messageId: string, asOf: string | null): PressLine[] {
      const d = ownDraft(member, messageId)
      if (!d) return []
      const { outbound } = companyData.forCompany(member.companyId)
      let version = typeof d.fields.payload_version === 'number' ? d.fields.payload_version : 1
      while (asOf !== null && version > 1 && (outbound.version(messageId, version)?.createdAt ?? '') > asOf) version--
      const row = outbound.version(messageId, version)
      const text = deps.payloads.at(member.companyId, KIND, messageId, version)?.canonical ?? null
      if (!row || text === null) return []
      return mailLines({ canonical: text, schedule: scheduleIn(text), to: row.to, cc: row.cc, files: row.attachments ?? [] })
    },

    /** The number (Message-ID) ACB gives a send. */
    numberOf: ourMessageId,

    /** The words of one version of a mail as it went out; null once retention cleared them. For a step an answer to it started. */
    wordsOf(companyId: string, messageId: string, version: number): string | null {
      try {
        const c = JSON.parse(deps.payloads.at(companyId, KIND, messageId, version)?.canonical ?? '') as { body?: unknown }
        return typeof c.body === 'string' ? c.body : null
      } catch { return null }
    },

    /** Verified recipients of a context (POST /outbound-recipients; the AI's mail_recipients). */
    async recipients(member: Member, rawBody: unknown, runId: string | null = null): Promise<Outcome<MailRecipientsView>> {
      const off = enabled(member.companyId)
      if (off) return off
      const bound = boundOf(member, runId)
      const given = isObj(rawBody) ? rawBody : {}
      const asked = bound ? aboutBound(bound, given) : given
      if (!asked) return refuse('forbidden', NOT_THIS_REPLY_TEXT, { code: 'NOT_IN_STEP' })
      const ctx = contextOf(member, asked)
      if ('ok' in ctx) return ctx
      const from = fromOf(member)
      if (!from) return notFound()
      const got = await collect(member, { meetingId: ctx.meetingId, bundleId: ctx.bundleId, interactionId: ctx.interactionId, messageId: null, from, ...(bound ? { only: bound.only } : {}) })
      // The outside sources were awaited: the context is read again for the member as they are now (second authorization
      // review #3, Codex round 1); one they no longer read, or a member removed, gets the ordinary missing answer.
      const role = deps.roleOf(member.companyId, member.userId)
      if (role === null) return notFound()
      const again = contextOf({ ...member, role }, asked)
      if ('ok' in again) return again
      if (again.meetingId !== ctx.meetingId || again.bundleId !== ctx.bundleId || again.interactionId !== ctx.interactionId) return notFound()
      const sent = sentDomainsFor(member)
      const internal = internalDomains(member.companyId, from)
      return ok({
        recipients: got.recipients.map(r => ({ ...r, firstTime: isExternalAddress(r.email, internal) && !sent.has(emailDomain(r.email)) })),
        unreadable: got.unreadable,
      })
    },

    /** The candidates of an existing draft, typed ones included (GET /outbound/:id/recipients). */
    async draftRecipients(member: Member, messageId: unknown): Promise<Outcome<MailRecipientsView>> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      const got = await collect(member, draftCtx(member.companyId, d.mail))
      // The sources were awaited: the member, the draft and what it is about are read again as they are now (authorization
      // review follow-up, as `recipients` does); anything no longer theirs gets the ordinary missing answer.
      const role = deps.roleOf(member.companyId, member.userId)
      if (role === null) return notFound()
      const now = { ...member, role }
      const still = ownDraft(now, messageId)
      if (!still || still.mail.meetingId !== d.mail.meetingId || still.mail.bundleId !== d.mail.bundleId) return notFound()
      // The draft itself is placed by what it is about (a task-only draft names nothing else): it must be read now too.
      const handle = companyData.forCompany(member.companyId)
      const draftRow = handle.records.byIds([d.mail.messageId])[0]
      if (!draftRow || draftRow.removedAt !== null || !recordReader(now, handle.scopes.listWithRules(), deps.concerned).record(draftRow)) return notFound()
      const about = { meetingId: d.mail.meetingId, bundleId: d.mail.bundleId, interactionId: interactionOf(member.companyId, d.mail.messageId) }
      if ((about.meetingId || about.bundleId || about.interactionId) && 'ok' in contextOf(now, about)) return notFound()
      const sent = sentDomainsFor(now)
      const internal = internalDomains(member.companyId, d.mail.fromEmail)
      // The ones on the draft keep the ref it names them by: the form's ticks are found by it.
      const version = handle.outbound.version(d.mail.messageId, Number(still.fields.payload_version ?? 0))
      const kept = new Map([...(version?.to ?? []), ...(version?.cc ?? [])].map(r => [atSource(r), r.ref]))
      return ok({
        recipients: got.recipients.map(r => ({ ...r, ref: kept.get(atSource(r)) ?? r.ref, firstTime: isExternalAddress(r.email, internal) && !sent.has(emailDomain(r.email)) })),
        unreadable: got.unreadable,
      })
    },

    /** A new draft (person or their AI): POST /outbound. */
    async create(asked: Member, actor: ActorInput, rawBody: unknown): Promise<Outcome<{ draft: OutboundMailView; reused?: true; note?: string; alreadySent?: MailAlreadySent }>> {
      const off = enabled(asked.companyId)
      if (off) return off
      const bound = actor.kind === 'ai' ? boundOf(asked, actor.runId) : null
      const said = isObj(rawBody) ? rawBody : {}
      const body = bound ? aboutBound(bound, said) : said
      if (!body) return refuse('forbidden', NOT_THIS_REPLY_TEXT, { code: 'NOT_IN_STEP' })
      const ctx = contextOf(asked, body)
      if ('ok' in ctx) return ctx
      if (body.toMember !== undefined && body.toMember !== null) return createChatStart(asked, actor, body, ctx)
      // A reply answers its 連絡 in the same thread: Slack → a reply in the thread; mail → a reply in the member's own conversation.
      const pointer = ctx.interactionId ? pointerOf(asked.companyId, ctx.interactionId).pointer : null
      if (ctx.interactionId && !pointer) return refuse('conflict', 'この連絡には、返事をするスレッドがありません。', { code: 'THREAD_UNKNOWN' })
      if (pointer?.kind === 'chat') return createChatReply(asked, actor, body, ctx, pointer)
      const expects = expectsReplyOf(body)
      if (expects !== undefined && typeof expects !== 'boolean') return expects
      const schedule = draftScheduleOf(body, actor, ctx.interactionId !== null)
      if (schedule !== null && 'ok' in schedule) return schedule
      // The run's one mail drafted again: its earlier draft is that mail — revised (the AI's own words), or kept as it is
      // when a person wrote on it. Never a second draft the set could not send as one.
      const redraft = await runsOwnDraft(asked, actor, ctx)
      if (redraft !== null && typeof redraft !== 'string') return redraft
      if (redraft) {
        const d = ownDraft(asked, redraft)!
        const version = typeof d.fields.payload_version === 'number' ? d.fields.payload_version : 0
        // A refusal, so an app attaches nothing after it (it adds the files only to a draft it was given).
        // (A correction's too: its AI says it was not corrected.)
        const correcting = !!actor.runId && deps.corrections.chainOf(asked.companyId, actor.runId).length > 1
        if (touchedByPerson(asked.companyId, redraft, version)) return refuse('conflict', correcting ? CORRECTION_KEPT_TEXT : RUN_DRAFT_KEPT_TEXT, { code: 'RUN_DRAFT_KEPT' })
        // This call says the whole mail. An app that attaches its files after it and then takes off the ones it did not
        // name (`filesAfter`: it adds first, so a failed upload leaves the files of before) keeps them; for any other the
        // files of before come off with the new words, in the same version (a document made again is another file:
        // kept, the mail would carry both). Refused: nothing changed, the files stay.
        const filesAfter = body.filesAfter === true
        const given: Record<string, unknown> = { expectedVersion: version }
        for (const k of ['toRefs', 'ccRefs', 'subject', 'body', 'expectsReply', 'schedule', 'basis', 'documentsRead'] as const) if (body[k] !== undefined) given[k] = body[k]
        const revised = await service.update(asked, actor, redraft, given, !filesAfter)
        return revised.ok ? ok({ ...revised.value, reused: true as const, note: filesAfter ? RUN_DRAFT_REVISED_NOTE : `${RUN_DRAFT_REVISED_NOTE}${RUN_DRAFT_FILES_OFF_NOTE}`, ...(filesAfter ? { replaceFiles: true as const } : {}) }) : revised
      }
      const to = refList(body.toRefs, MAIL_LIMITS.to, 'toRefs')
      if (!Array.isArray(to)) return to
      const cc = refList(body.ccRefs, MAIL_LIMITS.cc, 'ccRefs')
      if (!Array.isArray(cc)) return cc
      const from = fromOf(asked)
      if (!from) return notFound()
      const resolved = await resolveRefs(asked, { to, cc }, [], { meetingId: ctx.meetingId, bundleId: ctx.bundleId, interactionId: ctx.interactionId, messageId: null, from, ...(bound ? { only: bound.only } : {}) })
      if ('ok' in resolved) return resolved
      let reply: MailReplyHeaders | undefined
      if (ctx.interactionId) {
        const thread = await mailThreadOf(asked, ctx.interactionId)
        reply = thread ? replyHeadersOf(thread, bound?.messageId ?? null) ?? undefined : undefined
        if (!reply) return refuse('conflict', 'いまは返事をするメールのスレッドを読めません。少し待ってから、もう一度作ってください。', { code: 'THREAD_UNREADABLE' })
      }
      // Everything after the awaits is decided for the member (and their AI's token) as they are now: the token, the
      // role, the recipients' rights, and what the mail is about read again (authorization review follow-up round 3).
      const member = draftAfterAwait(asked, actor, resolved.still)
      if ('ok' in member) return member
      const again = contextOf(member, body)
      if ('ok' in again) return again
      if (again.meetingId !== ctx.meetingId || again.bundleId !== ctx.bundleId || again.interactionId !== ctx.interactionId || again.taskId !== ctx.taskId) return notFound()
      const checked = contentCheck(from, resolved.to, resolved.cc, body.subject, body.body, reply, [], schedule)
      if ('ok' in checked) return checked
      const basis = draftBasisFor(member, actor, [again.interactionId, again.taskId, again.meetingId, again.bundleId], wordsOf(body), body.basis, null)
      if (!basis.ok) return basis
      const handle = companyData.forCompany(member.companyId)
      // A meeting's mail made once (minutes.md "Outputs made once"): the member's own draft of this meeting with
      // the same subject, not discarded, is the answer. Checked here, in the stretch that writes, so two calls make one.
      if (ctx.meetingId && !ctx.interactionId) {
        const mine = (r: RecordRow) => handle.outbound.mail(r.id)?.authorId === member.userId && handle.records.states([r.id])[0]?.state !== 'discarded'
        const same = findMeetingOutput(handle.records, mine, { type: 'outbound_message', meetingId: ctx.meetingId, title: titleOf(checked.subject) })
        const sameMail = same ? handle.outbound.mail(same.id) : null
        if (sameMail) {
          const answer = draftAnswer(member, linkReused(member, actor, sameMail, again))
          return answer.ok ? ok({ ...answer.value, reused: true as const, note: MEETING_OUTPUT_REUSED_NOTE }) : answer
        }
      }
      // Two calls of such a run at once: both found no draft before they waited; here, in the stretch that writes, the second finds it.
      if (bound && actor.runId && handle.records.madeByRuns([actor.runId], 20).some(id => ownDraft(member, id)?.state === 'draft')) return refuse('conflict', RUN_DRAFT_THERE_TEXT, { code: 'RUN_DRAFT_KEPT' })
      const messageId = `outbound_message-${deps.ids.newToken().slice(0, 16)}`
      const at = deps.clock.now()
      // The content (its hash goes into the record), the record and the rows: all or nothing.
      const mail: OutboundMailRow = { messageId, authorId: member.userId, fromEmail: from, meetingId: ctx.meetingId, bundleId: ctx.bundleId, createdAt: at, finishedAt: null, bodyDeletedAt: null }
      // Placed by what the mail is about as it is now (`again`), not as first read: its place may have narrowed meanwhile.
      const place = draftPlace(member, again)
      if ('ok' in place) return place
      const made = tryWrite(() => {
        const fixed = deps.payloads.fix(member.companyId, KIND, messageId, checked.canonical)
        if (!fixed || fixed.version !== 1) throw new WriteFailed({ ok: false, reason: 'exists' })
        const hash = fixed.hash
        const r = writer.create(member.companyId, {
        type: 'outbound_message', id: messageId, title: titleOf(checked.subject),
        ...place,
        fields: {
          requested_by: member.userId, assignee: member.userId, subject: checked.subject, payload_hash: hash, payload_version: 1, channel: 'email',
          // The AI's mark only for a new mail (a reply's waiting is its 返事のお願い's).
          ...(expects === true && !ctx.interactionId ? { expects_reply: true } : {}),
        },
        links: linksOf(ctx),
        actor: { id: member.userId, ...actor, source: actor.source ?? null },
        })
        if (!r.ok) throw new WriteFailed(r)
        handle.outbound.insertMail(mail)
        handle.outbound.insertVersion({ messageId, version: 1, to: resolved.to, cc: resolved.cc, basis: basis.value, actorKind: actor.kind, createdAt: at })
        return r
      })
      if (!made.ok) return writeFailed(made)
      const answer = draftAnswer(member, mail)
      // The AI is not stopped from drafting; it is told when a mail on the same source already went
      // out (only one the member may see), so it can say so (outbound-mail.md "One send per source").
      const source = answer.ok ? sourceOfDraft(member.companyId, mail) : null
      const earlier = source ? earlierSend(member, source, messageId) : null
      return answer.ok && earlier ? ok({ ...answer.value, alreadySent: earlier }) : answer
    },

    /** GET /outbound/:id — the author's draft, or a sent mail the member reads in full (`openable`). */
    get(member: Member, messageId: unknown): Outcome<{ draft: OutboundMailView }> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = openable(member, messageId)
      return d ? draftAnswer(member, d.mail) : notFound()
    },

    /** The same for a screen, saying too what its own card must wait for (`first`): the send's own rule (`sendStep`). */
    async shown(member: Member, messageId: unknown): Promise<Outcome<{ draft: OutboundMailView }>> {
      const r = service.get(member, messageId)
      if (!r.ok || r.value.draft.state !== 'draft' || r.value.draft.byMe === false) return r
      const id = r.value.draft.id
      const first = await firstOf(member, id)
      // Read after the wait above: a send that began or ended meanwhile is told as it is now.
      const now = service.get(member, messageId)
      if (!now.ok || now.value.draft.state !== 'draft') return now
      const sending = underWay.has(id) || companyData.forCompany(member.companyId).outbound.lastSend(id)?.outcome === 'sending'
      return ok({ draft: { ...now.value.draft, ...(first ? { first } : {}), ...(sending ? { sending: true as const } : {}) } })
    },

    /**
     * The member's own mails about a まとまり — drafts and the ones whose send started, not those thrown away — newest
     * first, at most `OWN_MAILS_ABOUT_MAX` (a plugin screen's `records.mails`). Their author's alone: a colleague's sent
     * mail is not here, whoever may read it. A mail that names no まとまり of its own is about the one its meeting belongs to:
     * a thank-you drafted as the minutes were read is here from the moment the meeting is linked, and leaves with it. Read,
     * never written, so nobody else's view and nothing on the deal changes. Mine first, then sorted and cut, so another's mail never moves what is shown.
     * The caller has checked that the member reads the record now; nothing here is awaited.
     */
    ownMailsAbout(member: Member, bundleId: string): OutboundMailView[] {
      if (enabled(member.companyId)) return []
      const handle = companyData.forCompany(member.companyId)
      const mailsOn = (name: string, targets: string[]) => handle.records.linksTo(targets).filter(l => l.name === name && l.sourceId.startsWith('outbound_message-')).map(l => l.sourceId)
      const meetings = new Set(handle.records.linksTo([bundleId]).filter(l => l.name === 'bundle' && readable(member, l.sourceId, 'meeting')).map(l => l.sourceId))
      const ids = [...new Set([...mailsOn('bundle', [bundleId]), ...mailsOn('meeting', [...meetings])])]
      const isAbout = (mail: OutboundMailRow) => mail.bundleId === bundleId || (mail.bundleId === null && mail.meetingId !== null && meetings.has(mail.meetingId))
      const live = new Set(handle.records.byIds(ids).filter(r => r.removedAt === null).map(r => r.id))
      const views = ids.flatMap(id => {
        const d = live.has(id) ? ownDraft(member, id) : null
        const view = d && d.state !== 'discarded' && isAbout(d.mail) ? viewOf(member, d.mail, id) : null
        return view ? [view] : []
      })
      return views.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? 1 : -1)).slice(0, OWN_MAILS_ABOUT_MAX)
    },

    /** A new version (person or their AI): PUT /outbound/:id { expectedVersion, toRefs?, ccRefs?, subject?, body? }. */
    /**
     * PUT /outbound/:id (person or their AI). `dropFiles` (the create's own, never a route's): the run's one mail drafted
     * again — its files of before come off in the same version as its new words.
     */
    async update(member: Member, actor: ActorInput, messageId: unknown, rawBody: unknown, dropFiles = false): Promise<Outcome<{ draft: OutboundMailView }>> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      const body = isObj(rawBody) ? rawBody : {}
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion)) return bad('expectedVersion: the version you read')
      const toRefs = body.toRefs === undefined ? null : refList(body.toRefs, MAIL_LIMITS.to, 'toRefs')
      if (toRefs !== null && !Array.isArray(toRefs)) return toRefs
      const ccRefs = body.ccRefs === undefined ? null : refList(body.ccRefs, MAIL_LIMITS.cc, 'ccRefs')
      if (ccRefs !== null && !Array.isArray(ccRefs)) return ccRefs
      const expects = expectsReplyOf(body)
      if (expects !== undefined && typeof expects !== 'boolean') return expects
      const schedule = draftScheduleOf(body, actor, interactionOf(member.companyId, d.mail.messageId) !== null)
      if (schedule !== null && 'ok' in schedule) return schedule
      if (d.state !== 'draft') return refuse('conflict', 'この下書きはもう直せません。', { code: 'NOT_DRAFT', state: d.state })
      const handle = companyData.forCompany(member.companyId)
      const accepted = acceptedSend(member.companyId, d.mail.messageId)
      if (accepted) return accepted
      const version = typeof d.fields.payload_version === 'number' ? d.fields.payload_version : 0
      if (body.expectedVersion !== version) return refuse('conflict', 'ほかの変更が先にありました。もう一度読み込んでください。', { code: 'VERSION_CONFLICT', version })
      const current = handle.outbound.version(d.mail.messageId, version)
      const payload = deps.payloads.current(member.companyId, KIND, d.mail.messageId)
      if (!current || !payload || payload.canonical === null || payload.version !== version) return notFound()
      let old: { subject: string; body: string; reply?: MailReplyHeaders; from?: string; thread?: { channel: string; ts: string } }
      try { old = JSON.parse(payload.canonical) as typeof old } catch { return notFound() }
      // A run (nobody there) never writes over words a person wrote: their files and basis it may still give. A person's own
      // AI in a consultation may (they asked it to).
      const sameRefs = (given: string[] | null, now: OutboundRecipientRow[]) => given === null || (given.length === now.length && given.every((r, i) => r === now[i].ref))
      const changesWords = (['subject', 'body'] as const).some(k => typeof body[k] === 'string' && canonicalMailText(body[k]) !== old[k])
        || !sameRefs(toRefs, current.to) || !sameRefs(ccRefs, current.cc)
      if (actor.kind === 'ai' && actor.runId && changesWords && wordsBy(member.companyId, d.mail.messageId, version) === 'human') {
        return refuse('conflict', PERSON_WORDS_KEPT_TEXT, { code: 'PERSON_WORDS_KEPT' })
      }
      if (isChat(d.fields)) {
        if ((toRefs?.length ?? 0) > 0 || (ccRefs?.length ?? 0) > 0) return bad('Slack への返事には宛先がありません（スレッドに返します）。', 'MAIL_INVALID')
        const start = chatStartTo(payload.canonical)
        if (!old.from || (!old.thread && !start)) return notFound()
        // A version settles a meeting time only when given with it: a person's edit (or the AI's without one) settles none.
        // A first message keeps the colleague it was drafted for.
        const chatChecked = start ? chatStartCheck(old.from, start, body.body ?? old.body) : chatCheck(old.from, { channelId: old.thread!.channel, threadTs: old.thread!.ts }, body.body ?? old.body, schedule)
        if ('ok' in chatChecked) return chatChecked
        const chatBasis = draftBasisFor(member, actor, aboutOf(member.companyId, d.mail), wordsOf(body), body.basis, current.basis ?? null)
        if (!chatBasis.ok) return chatBasis
        return newVersion(member, actor, d, version, chatChecked.canonical, '', [], [], {}, { list: [] }, chatBasis.value)
      }
      const bound = actor.kind === 'ai' ? boundOf(member, actor.runId) : null
      // The card sends the subject and the body with every save: only words that differ are written now.
      const rewritten = (['subject', 'body'] as const).some(k => typeof body[k] === 'string' && canonicalMailText(body[k]) !== old[k])
      const { files: kept, moved } = dropFiles ? { files: [] as MailAttachment[], moved: new Map<string, string>() }
        : !rewritten ? { files: current.attachments ?? [], moved: new Map<string, string>() } : await besideWords(member, actor, current.attachments ?? [], body.documentsRead)
      const resolved = await resolveRefs(member, { to: toRefs ?? current.to.map(r => r.ref), cc: ccRefs ?? current.cc.map(r => r.ref) },
        [...current.to, ...current.cc, ...handle.outbound.typedRecipients(d.mail.messageId)],
        { ...draftCtx(member.companyId, d.mail), ...(bound ? { only: bound.only } : {}) })
      if ('ok' in resolved) return resolved
      // After the sources' awaits: the token, the role, the recipients' rights and the draft itself, as they are now.
      const now = draftAfterAwait(member, actor, resolved.still)
      if ('ok' in now) return now
      if (!ownDraft(now, messageId)) return notFound()
      // A reply keeps the thread it was drafted for, every edit the files attached (the hash covers both).
      const checked = contentCheck(d.mail.fromEmail, resolved.to, resolved.cc, body.subject ?? old.subject, body.body ?? old.body, old.reply, kept, schedule)
      if ('ok' in checked) return checked
      const mark: Record<string, LedgerValue> = expects !== undefined && offersAwait(member.companyId, d.mail.messageId, d.fields) ? { expects_reply: expects } : {}
      // Checked for the member as they are now (after the sources' awaits).
      const basis = draftBasisFor(now, actor, aboutOf(member.companyId, d.mail), wordsOf(body), body.basis, current.basis ?? null)
      if (!basis.ok) return basis
      const made = newVersion(now, actor, d, version, checked.canonical, checked.subject, resolved.to, resolved.cc, mark, { list: kept }, basis.value)
      if (!made.ok || moved.size === 0) return made
      // Told to the AI that wrote: its words are older than the record.
      const { draft } = made.value
      return ok({ ...made.value, draft: { ...draft, attachments: (draft.attachments ?? []).map(a => (a.record && moved.has(a.sha256) ? { ...a, record: { ...a.record, now: moved.get(a.sha256)! } } : a)) } })
    },

    /**
     * A PDF attached (person or their AI): POST /outbound/:id/attachments { expectedVersion, name,
     * contentBase64, origin?, record?, replaces? } → a new version whose fixed content names the file (name, size, sha256).
     * The same bytes attached already change nothing — unless retention deleted them: then they
     * are kept again with a new version (so the idle clock starts over).
     */
    attach(member: Member, actor: ActorInput, messageId: unknown, rawBody: unknown): Outcome<{ draft: OutboundMailView }> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      const body = isObj(rawBody) ? rawBody : {}
      if (typeof body.expectedVersion !== 'number' || !Number.isInteger(body.expectedVersion)) return bad('expectedVersion: the version you read')
      const name = sanitizeAttachmentName(body.name)
      if (!name) return bad('ファイルの名前は「.pdf」で終わる名前にしてください（120 文字まで）。', 'ATTACHMENT_INVALID')
      if (body.origin !== undefined && !isAttachmentOrigin(body.origin)) return bad('origin: private or unknown', 'ATTACHMENT_INVALID')
      const origin = body.origin
      if (body.replaces !== undefined && (typeof body.replaces !== 'string' || !SHA256_HEX_RE.test(body.replaces))) return bad('replaces: the sha256 of a file of this draft', 'ATTACHMENT_INVALID')
      const replaces = body.replaces
      const record = body.record === undefined ? null : attachmentRecordOf(body.record)
      if (body.record !== undefined && !record) return bad('record: what `ask` on this route answered', 'ATTACHMENT_INVALID')
      const bytes = base64Bytes(body.contentBase64)
      if (!bytes) return bad('ファイルの中身を読めませんでした（10 MB までの PDF だけ付けられます）。', 'ATTACHMENT_INVALID')
      if (!looksLikePdf(bytes)) return bad('付けられるのは PDF のファイルだけです。', 'ATTACHMENT_INVALID')
      if (isChat(d.fields) || interactionOf(member.companyId, d.mail.messageId) !== null) {
        return bad('ファイルを付けられるのは、新しく送るメールだけです（返事や Slack には付けられません）。', 'ATTACHMENT_NOT_HERE')
      }
      if (!deps.digestBytes) return refuse('unavailable', 'いまはファイルを付けられません。', { code: 'ATTACHMENTS_UNAVAILABLE' })
      const sha256 = deps.digestBytes(bytes)
      const store = (handle: ReturnType<CompanyDataSource['forCompany']>) => handle.outbound.putAttachment({ messageId: d.mail.messageId, sha256, name, size: bytes.byteLength, bytes, addedBy: member.userId, addedAt: deps.clock.now() })
      return changeFiles(member, actor, d, body.expectedVersion, list => {
        const there = list.find(a => a.sha256 === sha256)
        // In the place of another of its files, in the one new version: no version holds both, or neither.
        if (replaces !== undefined && replaces !== sha256) {
          const old = list.find(a => a.sha256 === replaces)
          if (!old) return 'not-found'
          // The same document made again: the mail's words were still written beside the earlier one.
          const words = record && old.record && sameRecordDocument(old.record, record) ? old.record.words : record?.digest
          const file = { name, size: bytes.byteLength, sha256, ...(origin ? { origin } : {}), ...(record && words ? { record: { ...record, words } } : {}) }
          if (!there) return { list: list.map(a => (a.sha256 === replaces ? file : a)), store, swapped: true }
          const said = carefulOrigin(there.origin, origin)
          return { list: list.filter(a => a.sha256 !== replaces).map(a => (a === there && said ? { ...a, origin: said } : a)), store, swapped: true }
        }
        if (there) {
          // The same bytes, now known to come from a private folder: a new version says so (never less careful than before).
          const said = carefulOrigin(there.origin, origin)
          const kept = companyData.forCompany(member.companyId).outbound.attachment(d.mail.messageId, sha256)?.bytes
          // The same picture of another page: what it was made from is said anew, beside the same words.
          const of = record && there.record && sameRecordDocument(there.record, record) && there.record.digest !== record.digest ? { record: { ...record, words: there.record.words } } : null
          return kept && said === there.origin && !of ? null : { list: list.map(a => (a === there ? { ...a, ...(said ? { origin: said } : {}), ...of } : a)), store }
        }
        return { list: [...list, { name, size: bytes.byteLength, sha256, ...(origin ? { origin } : {}), ...(record ? { record: { ...record, words: record.digest } } : {}) }], store }
      })
    },

    /**
     * A record's document asked for this draft (person or their AI): POST /outbound/:id/attachments { ask: { recordId,
     * document?, plugin? } } → the page as the record is now. The app prints it and attaches the PDF with `record`.
     */
    async askDocument(member: Member, messageId: unknown, rawAsk: unknown): Promise<Outcome<{ draft: OutboundMailView; page: RecordDocument }>> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      if (d.state !== 'draft') return refuse('conflict', 'この下書きはもう直せません。', { code: 'NOT_DRAFT', state: d.state })
      const { recordId, document, plugin } = isObj(rawAsk) ? rawAsk : {}
      if (typeof recordId !== 'string' || !RECORD_ID_RE.test(recordId)) return bad('recordId: a record')
      if ([document, plugin].some(v => v !== undefined && typeof v !== 'string')) return bad('document, plugin: names')
      const page = await recordDocument(member, { recordId, document: document as string | undefined, plugin: plugin as string | undefined })
      if (!page.ok) return page
      const view = viewOf(member, d.mail, d.mail.messageId)
      return view ? ok({ draft: view, page: page.value }) : notFound()
    },

    /** A file taken off (person or their AI): DELETE /outbound/:id/attachments/:sha256?expectedVersion=N → a new version without it. */
    detach(member: Member, actor: ActorInput, messageId: unknown, sha256: unknown, expectedVersion: unknown): Outcome<{ draft: OutboundMailView }> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      const expected = typeof expectedVersion === 'string' && /^[1-9][0-9]{0,8}$/.test(expectedVersion) ? Number(expectedVersion) : expectedVersion
      if (typeof expected !== 'number' || !Number.isInteger(expected)) return bad('expectedVersion: the version you read')
      if (typeof sha256 !== 'string' || !SHA256_HEX_RE.test(sha256)) return ATTACHMENT_NOT_FOUND()
      return changeFiles(member, actor, d, expected, list => {
        if (!list.some(a => a.sha256 === sha256)) return 'not-found'
        return { list: list.filter(a => a.sha256 !== sha256) }
      })
    },

    /**
     * The bytes of a file of the version as it is now (GET /outbound/:id/attachments/:sha256, a
     * person's session only): the person opens exactly what will be sent.
     */
    attachmentFile(member: Member, messageId: unknown, sha256: unknown): Outcome<{ name: string; bytes: Uint8Array }> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = openable(member, messageId)
      if (!d) return notFound()
      if (typeof sha256 !== 'string' || !SHA256_HEX_RE.test(sha256)) return ATTACHMENT_NOT_FOUND()
      const handle = companyData.forCompany(member.companyId)
      const version = typeof d.fields.payload_version === 'number' ? d.fields.payload_version : 0
      const named = handle.outbound.version(d.mail.messageId, version)?.attachments?.find(a => a.sha256 === sha256)
      if (!named) return ATTACHMENT_NOT_FOUND()
      const row = handle.outbound.attachment(d.mail.messageId, sha256)
      if (!row?.bytes) return refuse('gone', fileGoneText(endedAt(member.companyId, d.mail, d.state), d.state, row?.bytesDeletedAt ?? null), { code: 'ATTACHMENT_GONE' })
      return ok({ name: named.name, bytes: row.bytes })
    },

    /** A person types an address (「あなたが入力」): POST /outbound/:id/recipients { email, name? }. Session only. */
    addTyped(member: Member, messageId: unknown, rawBody: unknown): Outcome<{ recipient: MailRecipientView; draft: OutboundMailView }> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      const body = isObj(rawBody) ? rawBody : {}
      const email = normalizeEmail(body.email)
      if (!email) return bad('メールアドレスの形が正しくありません。', 'BAD_ADDRESS')
      const name = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.normalize('NFC').trim().slice(0, 100) : null
      if (name !== null && /[\r\n<>"]/.test(name)) return bad('名前に使えない文字が入っています。', 'BAD_ADDRESS')
      if (d.state !== 'draft') return refuse('conflict', 'この下書きはもう直せません。', { code: 'NOT_DRAFT', state: d.state })
      const handle = companyData.forCompany(member.companyId)
      if (handle.outbound.typedRecipients(d.mail.messageId).length >= 50) return bad('入力できる宛先は 50 件までです。', 'TOO_MANY')
      const row: OutboundRecipientRow = { ref: refOf(`typed|${d.mail.messageId}`, 'typed', email), email, name, source: 'typed' }
      handle.outbound.addTypedRecipient(d.mail.messageId, row, member.userId, deps.clock.now())
      const view = viewOf(member, d.mail, d.mail.messageId)
      if (!view) return notFound()
      const sent = sentDomainsFor(member)
      return ok({ recipient: { ...row, firstTime: isExternalAddress(email, internalDomains(member.companyId, d.mail.fromEmail)) && !sent.has(emailDomain(email)) }, draft: view })
    },

    /** 「この内容で送る」: POST /outbound/:id/send { hash }. A person's session only (no AI route exists). */
    send,
    recordWritten,

    /** Who hears a reply that left (the inbox: the company's own message in the thread). Bound once at wiring. */
    onReplySent(listen: (reply: ReplySent) => void): void { replyListeners.push(listen) },

    /** Who starts waiting for their answer to a new mail sent with 「返事を待つ」 (the inbox). Bound once at wiring. */
    onAwaitingReply(listen: (a: SentAwaitingReply) => void): void { awaitListeners.push(listen) },

    /** Who is told that a member's mail went out, after all of it is settled (its real number is read then). Bound once at wiring. */
    onMailSent(listen: (companyId: string, userId: string) => void): void { sentListeners.push(listen) },

    /** After an unknown send: POST /outbound/:id/resolve { sent }. sent → `sent`; not sent → back to `draft` (sending again needs この内容で送る again). */
    async resolve(member: Member, messageId: unknown, rawBody: unknown): Promise<Outcome<{ draft: OutboundMailView }>> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      const body = isObj(rawBody) ? rawBody : {}
      if (typeof body.sent !== 'boolean') return bad('sent: true (it went out: Gmail\'s sent mail or the Slack thread has it) or false')
      if (d.state !== 'unknown') return refuse('conflict', 'この下書きは、結果を確かめる状態ではありません。', { code: 'NOT_UNKNOWN', state: d.state })
      const handle = companyData.forCompany(member.companyId)
      const last = handle.outbound.lastSend(d.mail.messageId)
      const at = deps.clock.now()
      const actor = { id: member.userId, kind: 'human' as const, source: null }
      if (body.sent) {
        if (last?.outcome === 'unknown') handle.outbound.resolveSend(last.id, memberSaid(true), at)
        let to: string[] = []
        const v = last ? handle.outbound.version(d.mail.messageId, last.version) : null
        if (v) to = [...v.to, ...v.cc].map(r => r.email)
        const r = isChat(d.fields)
          ? finishChatSent(member, d.mail, d.recordVersion, at, null, { channelId: '', threadTs: '' }, actor, resendNote(last?.resendReason))
          : await movedOn(member, d.mail, finishSent(member, d.mail, d.recordVersion, at, null, to, actor, last?.id ?? null, {
            threadId: null, waitDay: typeof d.fields.reply_wait_until === 'string' ? d.fields.reply_wait_until : null,
          }, resendNote(last?.resendReason)))
        return r.ok ? ok({ draft: r.value.draft }) : r
      }
      // Not sent: the 「返事を待つ」 of that try is chosen again at the next この内容で送る.
      const moved = writer.transition(member.companyId, {
        recordId: d.mail.messageId, action: 'not_sent', expectedVersion: d.recordVersion, to: 'draft', actor,
        ...(typeof d.fields.reply_wait_until === 'string' ? { fields: { reply_wait_until: null } } : {}),
      })
      if (!moved.ok) return writeFailed(moved)
      if (last?.outcome === 'unknown') handle.outbound.resolveSend(last.id, memberSaid(false), at)
      return draftAnswer(member, d.mail)
    },

    /** 「捨てる」: POST /outbound/:id/discard. A person only. */
    discard(member: Member, messageId: unknown): Outcome<{ draft: OutboundMailView }> {
      const off = enabled(member.companyId)
      if (off) return off
      const d = ownDraft(member, messageId)
      if (!d) return notFound()
      if (d.state !== 'draft' && d.state !== 'unknown') return refuse('conflict', 'この下書きは捨てられません。', { code: 'NOT_DRAFT', state: d.state })
      const handle = companyData.forCompany(member.companyId)
      // Not while a send is going out. A draft beside a `sent` / `unknown` row (its record's move failed) may be put
      // away: nothing is sent again, and the row keeps that it went or may have gone.
      if (handle.outbound.lastSend(d.mail.messageId)?.outcome === 'sending') return refuse('conflict', 'いま送っている途中なので、直したり捨てたりできません。', { code: 'SEND_IN_PROGRESS' })
      const moved = writer.transition(member.companyId, { recordId: d.mail.messageId, action: 'discard', expectedVersion: d.recordVersion, to: 'discarded', actor: { id: member.userId, kind: 'human', source: null } })
      if (!moved.ok) return writeFailed(moved)
      const at = deps.clock.now()
      handle.outbound.setFinished(d.mail.messageId, at)
      dropUnsentFiles(member.companyId, d.mail.messageId, at)
      return draftAnswer(member, d.mail)
    },

    /**
     * The server clock (outbound-mail.md "A send left half-done"): each send of this company left `sending` for
     * longer than `SEND_INTERRUPTED_AFTER_MS` → `unknown`, its record `draft` → `unknown` (action `send_unknown`,
     * the clock as actor) — so the person's 「送られていた／送られていなかった」 (`resolve`) applies. Nothing is
     * sent or re-sent. The record first, then the send row: a stop in between is finished by the next run.
     * Returns the sends settled.
     */
    settleInterrupted(companyId: string): number {
      const handle = companyData.forCompany(companyId)
      if (!handle.records.settings().enabled) return 0
      const cutoff = new Date(deps.clock.nowMs() - SEND_INTERRUPTED_AFTER_MS).toISOString()
      let settled = 0
      const waiting = new Map<string, number>()
      for (const send of handle.outbound.sendingBefore(cutoff, CLEANUP_CHUNK)) {
        const s = handle.records.states([send.messageId])[0]
        if (s && s.state === 'draft') {
          const moved = writer.transition(companyId, {
            recordId: send.messageId, action: 'send_unknown', expectedVersion: s.version, to: 'unknown', actor: { ...CLOCK_ACTOR }, note: SEND_INTERRUPTED_NOTE,
          })
          // Someone changed it meanwhile, or the feature is off: the next run looks again (one log line per reason and pass).
          if (!moved.ok) { waiting.set(moved.reason, (waiting.get(moved.reason) ?? 0) + 1); continue }
        }
        // Moved now, already `unknown`, or a record that is gone / no longer a draft (nobody can answer for it): the row
        // leaves `sending` either way, so it is never looked at again and newer ones are always reached.
        if (handle.outbound.interruptSend(send.id, deps.clock.now())) settled++
      }
      for (const [reason, count] of waiting) logError('outbound-mail', 'interrupted sends not moved to unknown yet', undefined, { companyId: logId(companyId), reason: logCode(reason), count })
      return settled
    },

    /**
     * Retention (§9 q9): the body of every mail sent or discarded more than
     * 30 days ago is deleted, with its files' bytes; and the files' bytes of
     * every draft unchanged for 90 days (`MAIL_DRAFT_FILE_RETENTION_DAYS`) —
     * company by company through each one's handle. The hash, recipients,
     * subject, Gmail id and the files' names, sizes and sha256 stay. A second
     * run finds nothing more to do.
     */
    cleanupBodies(): { deleted: number; draftFiles: number } {
      const cutoff = new Date(deps.clock.nowMs() - MAIL_BODY_RETENTION_DAYS * DAY_MS).toISOString()
      const idleCutoff = new Date(deps.clock.nowMs() - MAIL_DRAFT_FILE_RETENTION_DAYS * DAY_MS).toISOString()
      const at = deps.clock.now()
      let deleted = 0
      let draftFiles = 0
      for (const companyId of deps.companyIds()) {
        const outbound = companyData.forCompany(companyId).outbound
        // `still`: asked again inside the transaction (another process may have brought the draft back since it was read).
        const clear = (messageId: string, still: () => boolean = () => true) => {
          const done = deps.transactions.run(() => {
            if (!still()) return false
            deps.payloads.clearBodies(companyId, KIND, [messageId])
            // The files' bytes go with the body; their names, sizes and sha256 stay in the versions.
            outbound.deleteAttachmentBytes(messageId, at)
            outbound.markBodyDeleted(messageId, at)
            return true
          })
          if (done) deleted++
        }
        for (;;) {
          const due = outbound.finishedBefore(cutoff, CLEANUP_CHUNK)
          for (const m of due) clear(m.messageId)
          if (due.length < CLEANUP_CHUNK) break
        }
        // A draft that ended without the mail service's finish — the inbox put it away (「もう返した」, her reply seen in
        // the thread, the flow moved on) or any other writer: its record is in an ending state (`ENDED_STATES`) and its move
        // into it starts the clock (`endedAtOf`: a later write that changes no state does not; a draft brought back is a
        // draft again and kept). Every way a draft ends is a record transition, so this covers them all — also the drafts
        // ended before this rule, with no clean-up step.
        const records = companyData.forCompany(companyId).records
        const states = (ids: string[]) => new Map(records.states(ids).map(r => [r.recordId, r.state]))
        const endedBefore = (messageId: string, state: string | null) => {
          // The state first: a draft still open costs no ledger read.
          if (state === null || !ENDED_STATES.has(state)) return false
          const ended = endedAtOf(records.ledger(messageId), state)
          return ended !== null && ended < cutoff
        }
        for (let after = ''; ;) {
          const page = outbound.unfinishedWithBody(after, CLEANUP_CHUNK)
          const now = states(page.map(m => m.messageId))
          for (const m of page) {
            if (endedBefore(m.messageId, now.get(m.messageId) ?? null)) {
              clear(m.messageId, () => endedBefore(m.messageId, states([m.messageId]).get(m.messageId) ?? null))
            }
          }
          if (page.length < CLEANUP_CHUNK) break
          after = page[page.length - 1].messageId
        }
        // Rows are per draft (company, message, sha256): the same file in another draft is that draft's own copy, judged by its own clock.
        // A draft that ended is not idle while its body is kept: its files go with its body, 30 days after it ended (above),
        // as a discarded one's. One whose body is gone some other way (an operator's erasure) is idle again: nothing else
        // would ever take its files.
        for (let after = ''; ;) {
          const idle = outbound.idleDraftsWithFiles(idleCutoff, after, CLEANUP_CHUNK)
          const now = states(idle)
          for (const messageId of idle) {
            const state = now.get(messageId) ?? null
            const waitsForBody = state !== null && ENDED_STATES.has(state) && outbound.mail(messageId)?.bodyDeletedAt === null
            if (!waitsForBody) draftFiles += outbound.deleteAttachmentBytes(messageId, at)
          }
          if (idle.length < CLEANUP_CHUNK) break
          after = idle[idle.length - 1]
        }
      }
      return { deleted, draftFiles }
    },
  }
  return {
    ...service,
    /**
     * A PDF linked to the mail's case and kept outside, attached by the member's AI in a consultation: POST
     * /outbound/:id/attachments { linked, expectedVersion, replaces? } → the new version and the file's sha256 (rules: linked-files.ts).
     */
    async attachLinked(asked: Member, actor: ActorInput, messageId: unknown, body: { linked: unknown; expectedVersion?: unknown; replaces?: unknown }, signal?: AbortSignal): Promise<Outcome<{ draft: OutboundMailView; attached: string }>> {
      return attachLinkedFile(deps.linked, asked, actor, member => service.get(member, messageId), body,
        (member, file) => service.attach(member, actor, messageId, { ...file, expectedVersion: body.expectedVersion, replaces: body.replaces }), signal)
    },
  }
}

export type OutboundMailService = ReturnType<typeof createOutboundMailService>
