/**
 * API contract of outbound mail (milestone 4 G8, `.claude/rules/outbound-mail.md`;
 * design 節目4 §1-6, §3-5, §4-2 … §4-5). Mounted at /api/companies/:companyId
 * (a person's session) and /api/records-ai (their AI's record token).
 *
 * Session (the member's own screens):
 *   POST /outbound-recipients               { meetingId?, bundleId? } → MailRecipientsView
 *   POST /outbound                          MailDraftInput → 201 { draft: OutboundMailView }
 *   GET  /outbound/:messageId               → { draft: OutboundMailView }
 *   PUT  /outbound/:messageId               MailDraftChange → { draft }
 *   GET  /outbound/:messageId/recipients    → MailRecipientsView (the draft's sources, typed ones included)
 *   POST /outbound/:messageId/recipients    { email, name? } → { recipient, draft } (「あなたが入力」, a person only)
 *   POST /outbound/:messageId/attachments   MailAttachInput → { draft } (a new version with the PDF attached)
 *                                           { ask: { recordId, document?, plugin? } } → { draft, page: RecordDocument } (nothing attached yet)
 *   DELETE /outbound/:messageId/attachments/:sha256?expectedVersion=N → { draft } (a new version without it)
 *   GET  /outbound/:messageId/attachments/:sha256 → the PDF's bytes (a person only: what will be sent)
 *   POST /outbound/:messageId/send          { hash, awaitReply?, attachmentsShown?, recipientsShown?, earlierShown? } → MailSendAnswer (a person only)
 *   POST /outbound/:messageId/resolve       { sent: boolean } → { draft }    (after an unknown send; a person only)
 *   POST /outbound/:messageId/discard       {} → { draft }                   (a person only)
 *
 * Record token (the member's AI): POST /outbound-recipients (read), POST /outbound
 * (act), GET /outbound/:messageId (read), PUT /outbound/:messageId (act), POST and DELETE
 * /outbound/:messageId/attachments… (act: the AI attaches the PDF a company Skill wrote). There is
 * no send, resolve, discard, typed address or attachment download for the AI: no route exists.
 *
 * Attachments (plan §14-1 「承認した送信を中身の版に固定」, outbound-mail.md "Attachments"): a new mail
 * (not a reply, not Slack) may carry up to 3 PDFs, 10 MB together; each is part of the fixed
 * content (name, size, sha256), so attaching or removing one is a new version and a changed file
 * makes the send stop with CONTENT_CHANGED. A send of a version with files must name them in
 * `attachmentsShown` (the sha256 of each file the person was shown): an app that cannot show
 * files cannot send them unseen (ATTACHMENTS_NOT_SHOWN). Codes: ATTACHMENT_INVALID (400, `problems`),
 * ATTACHMENT_NOT_HERE (400: a reply or a Slack reply), ATTACHMENT_NOT_FOUND (404),
 * ATTACHMENT_GONE (410 on download, 409 on send: the bytes were deleted 30 days after sending,
 * or 90 days after a draft last changed), ATTACHMENT_CHANGED (409: the
 * stored file no longer matches; nothing sent), ATTACHMENTS_NOT_SHOWN (409).
 *
 * Refusal codes: MAIL_NOT_FOUND (404, also another company's / another member's
 * draft), RECIPIENT_NOT_OFFERED (400: a ref not from a source), MAIL_INVALID (400,
 * `problems`), VERSION_CONFLICT (409), NOT_DRAFT (409), CONTENT_CHANGED (409, with
 * `draft`), RECIPIENTS_UNVERIFIABLE (409; `needsGoogleConsent: 'inbox' | 'minutes'` when a permission is what is
 * missing), RECIPIENT_GONE (409, `goneRefs`),
 * GOOGLE_CONSENT_NEEDED (409, `needsGoogleConsent: 'mail'`), GOOGLE_UNAVAILABLE (503),
 * SEND_REFUSED (409), SEND_IN_PROGRESS (409), RECORDS_DISABLED (404).
 *
 * Replies (A4, outbound-mail.md "Replies"): a draft with `interactionId` answers that
 * 来た連絡 in its own thread — mail: a reply in the member's own Gmail conversation
 * (recipients from the thread: source `thread`); Slack (`channel: 'slack'`): a reply
 * in the thread as the member, body only. Codes: THREAD_UNKNOWN (409: the 連絡 has no
 * thread to answer), THREAD_UNREADABLE (409: the thread cannot be read now),
 * SLACK_CONSENT_NEEDED (409, `needsSlackConsent: 'reply'`), SLACK_FEATURE_OFF (409),
 * SLACK_UNAVAILABLE (503).
 *
 * Waiting for their answer (owner decision 2026-11-03, outbound-mail.md "Waiting for their
 * answer"): a new mail (not a reply, not Slack) may be sent with `awaitReply: { until }` (a day,
 * `YYYY-MM-DD`): after the send the server makes a 返事のお願い in 返事待ち until that day's morning.
 * The view's `awaitReply` offers it (absent: not offered). Codes: AWAIT_REPLY_NOT_OFFERED (400),
 * AWAIT_REPLY_DATE (400). An app that sends only `{ hash }` waits for nothing (as before).
 */
import type { AttachmentOrigin, AttachmentRecord, RecipientSource, VerifiedRecipient } from '../core/mail'
import type { SourceKind } from '../core/source-slots'
import type { DraftBasisView } from '../core/reply-context'
import type { EarlierToSame, OutboundChannel, OutboundMailState } from '../core/outbound-words'

/** The states and where it goes (a mail, or a reply in a Slack thread): one list with their words, `core/outbound-words.ts`. */
export type { OutboundChannel, OutboundMailState }

export interface MailRecipientView extends VerifiedRecipient {
  /** An address outside the company's domain that no earlier sent mail of the company went to (「この宛先に送るのは初めてです」). */
  firstTime: boolean
}

/** What sending a mail moves (a plugin step's `on_sent`): the record's title, the action's name, and the state it goes to (null: it has no name to show). */
export interface MailAfterSent { record: string; action: string; state: string | null }

export interface OutboundMailView {
  /** The outbound_message record id. */
  id: string
  state: OutboundMailState
  /** The content's version (1, 2, …): every change makes a new one. */
  version: number
  /** A draft whose answer a step of its business reads (`when: { mail_reply }`): said before it is sent. Absent otherwise. */
  answerRead?: true
  /** `sha256:<hex>` of this version's canonical content; the send carries it back. */
  hash: string
  /** email: a mail (Gmail); slack: a reply in a Slack thread (no recipients, no subject). */
  channel: OutboundChannel
  /** The 来た連絡 (interaction) it answers in its own thread, else null. */
  interactionId: string | null
  /** The member's Google account (their ACB email); for Slack, the address their Slack permission is for. */
  from: string
  /**
   * The member asking made it (its author). False for a colleague's sent mail they read in full (`GET /outbound/:id`):
   * the AI is never told that such a mail is the member's own. The server always says it; absent only on a card stored
   * before it did: the AI then takes it as not the member's, the card as theirs (every card stored before was the
   * author's own consultation's, and the server refuses anyone else's 送られていた／送られていなかった anyway).
   */
  byMe?: boolean
  to: MailRecipientView[]
  cc: MailRecipientView[]
  subject: string
  /** Null once deleted (30 days after sent / discarded). */
  body: string | null
  bodyDeleted: boolean
  /** Links in the body (「本文にリンクが N つあります」). */
  linkCount: number
  meetingId: string | null
  bundleId: string | null
  sentAt: string | null
  /** Gmail's message id / the Slack message's ts (only after a confirmed send). */
  providerMessageId: string | null
  /** The member wrote it on the screen, or their AI (the latest version's author). */
  lastChangedBy: 'human' | 'ai'
  /**
   * Its author's draft in a set (prepared-press.ts) with something to be looked at before it: the record whose card has them
   * all. The server refuses its send meanwhile (`SET_FIRST`). Absent: nothing before it, or an older server.
   */
  first?: {
    recordId: string
    /** Only someone else's OK is left: their name (the first of several), or null when no one person is asked. Absent: something of the member's own. */
    waitsFor?: string | null
  }
  /**
   * Its author's mail alone: the record its sending moves. On a mail already `sent`, that it did **not** move: the member
   * presses the action themselves. Absent: it moves nothing, it moved, or an older server.
   */
  afterSent?: MailAfterSent
  /** Its author's draft with a send under way now (being checked, or sending): never pressable until that send is settled. Absent: none, or an older server. */
  sending?: true
  /**
   * Who wrote its words as they are now — subject, body, recipients: the author of the latest version that changed them (a
   * version that only attached files or kept a basis changes none). Absent from an older server.
   */
  wordsBy?: 'human' | 'ai'
  updatedAt: string
  /**
   * 「返事を待つ」 at この内容で送る — only for a new mail (absent for a reply, a Slack reply, or from an
   * older server). `expected`: the drafting AI marked it as expecting an answer (pre-ticked);
   * `defaultUntil`: the third business day from now (`YYYY-MM-DD`); `chosenUntil`: the day chosen
   * when it was sent (null: not waited for).
   */
  awaitReply?: { expected: boolean; defaultUntil: string; chosenUntil: string | null }
  /** The PDFs attached to this version, in order (empty: none; absent from an older server). */
  attachments?: MailAttachmentView[]
  /**
   * What the AI looked up before writing it (「返事の下調べ」, the card's one line 「調べたこと：…」): its author's alone,
   * each source read again for them now. Absent: a person's own draft, someone else's mail, or an older server.
   */
  basis?: DraftBasisView
  /**
   * The meeting time this reply settles, as its AI chose it (inbox.md "A meeting time the AI chose for a reply"): put on
   * the member's calendar once she sends this very version. Absent: none (also from an older server).
   */
  schedule?: { date: string; start: string; end: string }
  /**
   * Whether sending this reply now would put `schedule` on her calendar (audit H04): her reply answers an open 返事のお願い of
   * hers, her 自動で進める is on, ACB may write her calendar, and no time was put for this 連絡 before (inbox.md "A meeting
   * time settled by her reply"). Only on the author's own draft with a `schedule`; absent = no (also from an older server):
   * the card then never promises the calendar.
   */
  scheduleOnCalendar?: boolean
  /**
   * The author's own draft of a first message to a colleague, about a やること: the newest message on it that already went
   * (or may have gone) to that colleague, among the member's own and the ones they read in full. Absent: none they may be
   * told of. The send says which it was shown (`earlierShown`: its `sendId`, null for none); another one by then: 409
   * `EARLIER_SEND_NOT_SHOWN` with the draft as it is now, nothing sent.
   */
  earlierToSame?: EarlierToSame
}

/** A PDF attached to a version (the fixed content names it; `bytesDeleted` after retention). */
export interface MailAttachmentView {
  name: string
  size: number
  sha256: string
  /** True once the bytes were deleted (30 days after sent / discarded, or 90 days after a draft last changed); the name and size stay. */
  bytesDeleted: boolean
  /** With `bytesDeleted`: why, in plain Japanese (the card and the AI show it as is). Absent from an older server. */
  bytesDeletedText?: string
  /** The file came from a folder only some members read (`private`), or the app could not tell (`unknown`). Never a name. */
  origin?: AttachmentOrigin
  /**
   * Made from a record (its author's alone to know): at the send the server makes the document again and refuses when it
   * is another one (409 `DOCUMENT_CHANGED`). `changed` (a draft only): it is not the one the mail's words were written beside.
   * `now`: only in the answer to an AI's change of words that are older than the record: the digest of the document of now.
   * `notRenewed`: said by the app, never by the server: the record changed and no new PDF could be made.
   */
  record?: AttachmentRecord & { changed?: true; now?: string; notRenewed?: true }
  /**
   * Said by the app on the computer that made this PDF from a document, never by the server: when it was made,
   * `remade` when it was made again because the document changed, and `asOf` when the document has changed or gone since and a new PDF could not be made (it is as of that time).
   * `unfilled`: how many places marked 「要確認」 it still shows.
   */
  made?: { at: string; remade?: true; asOf?: true; unfilled?: number }
}

export interface MailRecipientsView {
  recipients: MailRecipientView[]
  /** Sources that could not be read just now (their addresses are not offered): calendar / hubspot. */
  unreadable: RecipientSource[]
}

export interface MailDraftInput {
  /** The meeting (会議) the mail is about. */
  meetingId?: string
  /** The まとまり (any type implementing `bundle`: a 案件…) it is about; a meeting's own is taken along. */
  bundleId?: string
  /** The 来た連絡 it answers in its own thread (its まとまり is taken along); its channel decides mail or Slack. */
  interactionId?: string
  /** The やること it is for (a consultation about a task): its まとまり is taken along; a waited answer links to it. */
  taskId?: string
  /** The drafting AI's mark: the mail asks something the other side should answer (pre-ticks 「返事を待つ」). */
  expectsReply?: boolean
  /**
   * A first Slack message to this one colleague (a member's user id) instead of a mail: with `taskId` and / or `bundleId`,
   * a body, no subject or refs. The view is `channel: 'slack'` with the colleague as its one `to`. Its send must name them in
   * `recipientsShown` (their address): an app that cannot show whom it goes to cannot send it (409 `RECIPIENT_NOT_SHOWN`).
   * Codes: `CHAT_PERSON_NOT_FOUND` (409: not on the company's Slack), `CHAT_PERSON_REFUSED` (400: oneself, or not a member).
   */
  toMember?: string
  /** Mail only (a Slack reply has no recipients). */
  toRefs: string[]
  ccRefs?: string[]
  subject: string
  body: string
}

export interface MailDraftChange {
  /** The version the change is made on (`OutboundMailView.version`). */
  expectedVersion: number
  toRefs?: string[]
  ccRefs?: string[]
  subject?: string
  body?: string
  expectsReply?: boolean
  /** An AI's only, with `subject` / `body`: the digests of the records' documents it read again before writing these words. */
  documentsRead?: string[]
}

/** 「この内容で送る」's body. */
export interface MailSendInput {
  hash: string
  /** 「返事を待つ」 ticked: the day to notice silence (`YYYY-MM-DD`, today … 180 days). A new mail only. */
  awaitReply?: { until: string }
  /** The sha256 of every file attached to the version shown (required, exactly, when it has files). */
  attachmentsShown?: string[]
  /**
   * 「それでも送る」: the person's reason (1–200 characters) after the card showed an earlier send on
   * the same source (409 `ALREADY_SENT_FOR_SOURCE`); kept in the ledger and the send row.
   */
  resendReason?: string
  /**
   * The person's second yes: send although the text still holds a place marked as not known yet (「（要確認：…）」 and
   * forms near it: `marksLeft`, shared/core/unfilled-marks.ts). Without it such a text is refused (409 `UNFILLED_LEFT`), from every app version.
   */
  leaveUnfilled?: true
}

/**
 * An earlier send on the same source that the person may see (409 `ALREADY_SENT_FOR_SOURCE`, and
 * a new draft's answer): the other mail's record id (［開く］ opens its record card), who and when,
 * the source's kind and the sentence 「この会議のお礼メールは〇〇さんが MM/DD HH:MM に送りました」
 * (for a send whose result is unknown: 「…送ろうとしました（届いたか分かりません）」).
 */
export interface MailAlreadySent {
  /**
   * null (with `by`, `at` null and `hidden: true`) when that mail is its parties' alone (当事者だけ, outbound-mail.md
   * "Who reads a sent mail"): the sender is stopped all the same, told only `message` (`alreadySentHiddenText`), and
   * nothing opens. Released apps read such an answer as none and show `error` (the sentence) as is.
   */
  messageId: string | null
  by: string | null
  byName: string | null
  at: string | null
  kind: SourceKind
  message: string
  /** The earlier mail is not shown to this sender (see `messageId`). Absent otherwise. */
  hidden?: true
  /**
   * True when nobody knows whether that send went out (`unknown`, 「届いたか分かりません」): `message`
   * then says 「…送ろうとしました（届いたか分かりません）」. Absent when it went (or is going) out.
   * Additive: released apps show `message` / `error` as is.
   */
  unknown?: true
}

/** Attaching a PDF: POST /outbound/:messageId/attachments (JSON; the bytes as base64). */
export interface MailAttachInput {
  /** The version the change is made on (`OutboundMailView.version`). */
  expectedVersion: number
  /** The file name (a path's last segment is taken; it must end in `.pdf`). */
  name: string
  /** The file's bytes, base64 (standard alphabet); they must start with `%PDF-`. */
  contentBase64: string
  /** Where the app took the file from (absent: a folder the whole company reads, or an older app). */
  origin?: AttachmentOrigin
  /** The record's document this PDF was printed from, as `RecordDocument.record` gave it. */
  record?: AttachmentRecord
  /** The sha256 of a file of the draft whose place this one takes, in the same new version. */
  replaces?: string
}

/**
 * A record's document as it is now, asked for a draft (`ask`): the app prints it, then attaches the PDF with `record`.
 * `document`: its name or its label; left out when the record has one only.
 */
export interface RecordDocument {
  record: AttachmentRecord
  /** The file name the PDF gets. */
  name: string
  /** The filled page (plugin-documents-declaration.ts): no script, nothing loaded from outside. */
  html: string
}

export type MailSendAnswer =
  | { outcome: 'sent'; draft: OutboundMailView }
  /** Sent, but the answer was lost: 「届いたか分かりません。…を確かめてください」. Never re-sent. */
  | { outcome: 'unknown'; draft: OutboundMailView; message: string }
