/**
 * Outbound mail's own rows (milestone 4 G8, `.claude/rules/outbound-mail.md`),
 * behind the company handle (`outbound`): every method is limited to the
 * handle's company. The content itself (canonical text + hash per version) is
 * in `fixed_payloads` (owner kind `outbound_message`); the state lives in the
 * company map (record type `outbound_message`).
 */
import type { SendOutcome, SendState } from '../../shared/core/send-outcome'
import type { StoredDraftBasis } from '../../shared/core/reply-context'
import type { MailAttachment, RecipientSource } from '../../shared/core/mail'

export interface OutboundRecipientRow {
  ref: string
  email: string
  name: string | null
  source: RecipientSource
}

/** One draft (= one outbound_message record). */
export interface OutboundMailRow {
  messageId: string
  authorId: string
  /** The member's Google account / ACB email at drafting. */
  fromEmail: string
  /** The meeting the mail is about (column `minutes_id`, named before the type was renamed). */
  meetingId: string | null
  /** The まとまり (a record implementing `bundle`) it is about (column `deal_id`). */
  bundleId: string | null
  createdAt: string
  /** When it became sent / discarded (the retention clock); null while draft / unknown. */
  finishedAt: string | null
  /** When the body was deleted (retention). */
  bodyDeletedAt: string | null
  /** A first chat message: the colleague's member id (kept after the body is gone). Null: a mail, a reply, or made before it was kept. */
  toMember?: string | null
}

/** The recipients of one content version (the canonical text holds the rest). */
export interface OutboundVersionRow {
  messageId: string
  version: number
  to: OutboundRecipientRow[]
  cc: OutboundRecipientRow[]
  /** The PDFs of this version, in order (none for versions made before attachments). */
  attachments?: MailAttachment[]
  /** What the AI looked up for this version (「返事の下調べ」; carried over by an edit that gives none); never sent. */
  basis?: StoredDraftBasis | null
  actorKind: 'human' | 'ai'
  createdAt: string
}

/** A stored attachment of a draft (one per distinct file); `bytes` null once deleted. */
export interface OutboundAttachmentRow {
  messageId: string
  sha256: string
  name: string
  size: number
  bytes: Uint8Array | null
  addedBy: string
  addedAt: string
  bytesDeletedAt: string | null
}

export type OutboundSendOutcome = 'sending' | SendState | 'refused'

/** One send attempt: written BEFORE Gmail is called (the operation record). */
export interface OutboundSendRow {
  id: string
  messageId: string
  version: number
  hash: string
  by: string
  startedAt: string
  outcome: OutboundSendOutcome
  /** A fixed word (Google's short reason code or ours); never content. */
  reason: string | null
  providerMessageId: string | null
  finishedAt: string | null
  /** The draft's source at the send (`shared/core/source-slots.ts` `sourceKey`); null: none, or sent before sources were kept. */
  sourceKey?: string | null
  /** 「それでも送る」's reason, when an earlier send on the same source was shown (≤ 200 characters). */
  resendReason?: string | null
}

export interface OutboundMailRepository {
  insertMail(row: OutboundMailRow): void
  mail(messageId: string): OutboundMailRow | null
  setFinished(messageId: string, at: string | null): void
  /** Ties a mail that names no まとまり yet to one (a mail already tied stays as it is). */
  setBundle(messageId: string, bundleId: string): void
  /** Drafts finished before `before` whose body is not yet deleted. */
  finishedBefore(before: string, limit: number): OutboundMailRow[]
  /**
   * Mails not marked finished whose body is still kept, by message id after `after` (paging): the ones a draft's end
   * reached without the mail service's finish (the inbox putting a reply draft away) are judged by their record.
   */
  unfinishedWithBody(after: string, limit: number): OutboundMailRow[]
  markBodyDeleted(messageId: string, at: string): void

  insertVersion(row: OutboundVersionRow): void
  version(messageId: string, version: number): OutboundVersionRow | null

  /** Keeps a file's bytes for a draft (once per sha256; a row whose bytes were deleted gets them again). */
  putAttachment(row: { messageId: string; sha256: string; name: string; size: number; bytes: Uint8Array; addedBy: string; addedAt: string }): void
  /** A stored file of a draft (with its bytes, null once deleted), or null. */
  attachment(messageId: string, sha256: string): OutboundAttachmentRow | null
  /** A draft's files whose bytes were deleted: each sha256 and when. */
  deletedAttachmentBytes(messageId: string): Array<{ sha256: string; deletedAt: string | null }>
  /** Deletes the bytes of a draft's files, except those named in `keep`; the rows stay. Returns how many. */
  deleteAttachmentBytes(messageId: string, at: string, keep?: readonly string[]): number
  /**
   * Drafts not finished (never sent or discarded), with no send under way, unknown or sent (a send row `sent` before
   * its mail was marked finished — a stop between the two writes), that still
   * keep some file's bytes and whose content has not changed since `before` (no version made at or
   * after it): retention of idle drafts' files (outbound-mail.md "Retention"). By message id after `after` (paging).
   */
  idleDraftsWithFiles(before: string, after: string, limit: number): string[]

  /** Addresses a person typed for this draft (「あなたが入力」). */
  typedRecipients(messageId: string): OutboundRecipientRow[]
  addTypedRecipient(messageId: string, row: OutboundRecipientRow, by: string, at: string): void

  /**
   * Starts a send: inserts the row as `sending` unless another send of the
   * same draft is `sending` or `unknown` (then false, nothing written).
   */
  startSend(row: OutboundSendRow): boolean
  /**
   * Settles a send still `sending` with what the provider's answer says (`sendOutcomeOf`: stored `sent`, `unknown`,
   * `not-sent` when nothing left ACB, `refused` when the provider said no); false when it no longer is (the clock made it
   * `unknown` meanwhile: a late answer changes nothing — outbound-mail.md "A send left half-done"). Throws for `memberSaid`.
   */
  finishSend(id: string, outcome: SendOutcome, reason: string | null, providerMessageId: string | null, at: string): boolean
  /**
   * A member's sends that went out since `since` whose real number is not known yet, newest first
   * (services/mail/sent-numbers.ts); only those the provider gave an id.
   */
  sendsWithoutNumber(userId: string, since: string, limit: number): Array<{ id: string; messageId: string; providerMessageId: string; startedAt: string }>
  /** Keeps the number a sent mail really has; one known already stays. */
  setSentNumber(id: string, number: string): void
  /** The sends whose real number is one of these, with the address each went from. */
  sendsNumbered(numbers: readonly string[]): Array<{ id: string; fromEmail: string }>
  send(id: string): OutboundSendRow | null
  /** The latest send of a draft. */
  lastSend(messageId: string): OutboundSendRow | null
  /**
   * Sends still `sending` that started at or before `before`, oldest first (at most `limit`): a send whose
   * process stopped between the send row and its result (outbound-mail.md "A send left half-done").
   */
  sendingBefore(before: string, limit: number): OutboundSendRow[]
  /** A send left `sending` → `unknown` (reason `interrupted`); false when it is no longer `sending`. Never re-sent. */
  interruptSend(id: string, at: string): boolean
  /** Settles an `unknown` send with what the person said (`memberSaid`): stored `sent` or `not-sent`. Throws for any other outcome. */
  resolveSend(id: string, outcome: SendOutcome, at: string): void
  /**
   * Sends on a source that went out, are going out now or may have gone out (`sent`, `sending`,
   * `unknown`), oldest first: what 「もう送りました」 / 「送ろうとしました」 is judged from (the caller
   * applies the reader). A send settled 「送られていなかった」 (`not-sent`) is not among them.
   */
  sendsForSource(sourceKey: string): OutboundSendRow[]
  /**
   * Which of these mails have a send that went out, is going out or may have gone out (`sent`, `sending`, `unknown`) —
   * the same sends 「もう送りました」 / 「送ろうとしました」 name: such a mail is read at its place, whatever its record's state.
   */
  withStartedSend(messageIds: string[]): string[]
  /**
   * The To / CC addresses of every version of these mails whose send went out, is going out or may have gone out
   * (`sent`, `sending`, `unknown`): who a sent mail's internal parties are (outbound-mail.md "Who reads a sent mail").
   * A mail with no such send is absent.
   */
  startedSendRecipients(messageIds: string[]): Array<{ messageId: string; emails: string[] }>
  /** The 「やりとり」 a mail's send made (`receipt_id`), kept when it is made: that record is read by the mail's rule. */
  setReceipt(messageId: string, receiptId: string): void
  /** Which of these records are a sent mail's 「やりとり」, with that mail. */
  receiptsOf(recordIds: string[]): Array<{ receiptId: string; messageId: string }>
  /**
   * A member's own sends that went out, are going out or may have gone out (`sending`, `sent`, `unknown`) started at
   * or after `since`, oldest first, at most `limit`: what 「わたしの書き方に合わせる」 leaves out of the member's samples
   * (writing-style.md "ACB's own sends"). Pointers only.
   */
  sendsBy(userId: string, since: string, limit: number): OutboundSendRow[]
  /** How many send rows a member started at or after `since`, whatever their outcome: the daily send limit's count. */
  sendsStartedSince(userId: string, since: string): number
  /**
   * Per mail with a send that went out (sent): the lower-case domains of its recipients. Who asks counts only the mails
   * they read (outbound-mail.md "Who reads a sent mail": 「初めての相手」 never tells of a mail kept from them).
   */
  sentDomains(): Array<{ messageId: string; domains: string[] }>
}
