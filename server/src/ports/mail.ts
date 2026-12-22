/**
 * The core role メールを読む・送る (`mail`, `.claude/rules/connector-roles.md`):
 * reading a member's received mail (`read`) and sending a mail the member
 * confirmed (`send`), always with that member's own permission at the
 * provider. Provider-neutral: Google implements it today
 * (`adapters/google-mail.ts`); the role resolver picks the provider per company
 * (`services/connector-role-providers.ts`).
 *
 * Reading stores nothing and logs no content (no subject, address or body):
 * the caller gets the message now and keeps only what its own rules allow.
 */
import type { SendFailureKind } from '../../shared/core/send-outcome'
import type { MailToSend } from './approved-content'

export interface MailAddress {
  /** Lower case. */
  email: string
  /** The display name as written (may be empty). */
  name: string
}

/** One received message's header facts (no body). */
export interface MailSummary {
  /** The provider's message id (opaque). */
  id: string
  /** The provider's conversation id (opaque). */
  threadId: string
  from: MailAddress | null
  /** The `Sender` header (who sent it on From's behalf, e.g. Google Calendar), when present. */
  sender?: MailAddress | null
  to: MailAddress[]
  cc: MailAddress[]
  subject: string
  /** When the provider received it (ISO 8601), null when unknown. */
  receivedAt: string | null
  /** The `Message-ID` header (`<…>`), null when absent. */
  messageIdHeader: string | null
  /** The `In-Reply-To` header, null when absent. */
  inReplyTo: string | null
  /** The `References` header's message ids (oldest first), when read. */
  references?: string[]
  /** A mailing list / newsletter (List-Id, List-Unsubscribe, Precedence bulk/list, or the provider's promotions / social category). */
  bulk: boolean
  /** Sent by a machine (Auto-Submitted other than `no`, an auto-reply). */
  automated: boolean
}

/** A message with its text (on demand). */
export interface MailMessage extends MailSummary {
  /** Plain text (from text/plain, else HTML with the tags removed), NFC, `\n`. */
  text: string
  /** True when the text was cut at the reader's limit. */
  truncated: boolean
}

/**
 * Why a read gave no answer: not-connected (the member has not allowed it),
 * turned-off (the member turned 受信を読む off), stopped (the company's switch,
 * the operator, no usable connector), choice-needed (two connectors and the
 * admin has not chosen), not-found, unavailable (the provider did not answer).
 */
export type MailReadFailure = 'not-connected' | 'turned-off' | 'stopped' | 'choice-needed' | 'not-found' | 'unavailable'

export type MailRead<T> = { ok: true; value: T } | { ok: false; reason: MailReadFailure }

/**
 * Addresses a list is narrowed to: never empty. An empty filter would mean "no address", and a reader
 * that took it as "no filter" would read the whole mailbox (the member's own mail), so the type refuses it
 * and each reader answers an empty list for one that slips past (`adapters/google-mail.ts`, `google-mail-address-filter.test.ts`).
 */
export type MailAddressFilter = readonly [string, ...string[]]

export interface MailListQuery {
  /** Only messages received at or after this time (ms since the epoch). */
  afterMs: number
  /** Only messages with one of these addresses in From (a reply sent as it), To or Cc. */
  withAddresses?: MailAddressFilter
  /** The previous page's `nextPageToken`. */
  pageToken?: string
  /** At most this many per page (1–50; default 25). */
  max?: number
  /**
   * Which of the member's own messages: `inbox` (received, the default) or `sent` (what they sent,
   * from any device — the inbox notices their own replies: inbox.md "The member's own reply").
   */
  label?: 'inbox' | 'sent'
}

/**
 * A conversation in the member's own mailbox, read on demand (the card's 元のスレッド,
 * `.claude/rules/outbound-mail.md` "Replies"): its messages oldest first, the newest
 * ones at most (`more` when earlier ones were left out). Nothing is kept.
 */
export interface MailThread {
  /** The provider's conversation id (opaque). */
  id: string
  messages: MailMessage[]
  more: boolean
}

export interface MailReader {
  /** The member's own received messages (inbox, newest first; or their sent ones), header facts only. */
  listMessages(companyId: string, userId: string, query: MailListQuery): Promise<MailRead<{ messages: MailSummary[]; nextPageToken: string | null }>>
  /** One of the member's own messages with its text. */
  getMessage(companyId: string, userId: string, messageId: string): Promise<MailRead<MailMessage>>
  /** One conversation of the member's own mailbox with each message's text. */
  getThread(companyId: string, userId: string, threadId: string): Promise<MailRead<MailThread>>
}

/** A send's outcome (never retried by the provider: `unknown` may have been sent). */
export type MailSendResult =
  | { ok: true; status: number; json: unknown }
  | { ok: false; kind: SendFailureKind; reason: string; status?: number; googleReason?: string }

/** Whether the member can send now, and from which account. */
export type MailSenderAccount =
  | { ok: true; account: string }
  /** consent-needed: the member has not allowed sending; turned-off: they turned it off; unavailable: no usable connector. */
  | { ok: false; reason: 'consent-needed' | 'turned-off' | 'unavailable' }

export interface MailSender {
  /** The account a send would go out from (the member's own permission), or why not. */
  senderAccount(companyId: string, userId: string): Promise<MailSenderAccount>
  /**
   * Sends a mail built from approved content only (`services/approved-content.ts` `mailToSend`: an RFC 5322 message,
   * base64url) once; never retried. A reply goes into the member's own conversation (its headers carry In-Reply-To /
   * References); a mail with attachments goes as bytes through the provider's upload way (Gmail's media upload);
   * otherwise exactly the plain send as before.
   */
  /**
   * `beforeSend`: asked right before the message leaves (after the token's refresh, in the same synchronous step as
   * the request); false → nothing is sent (`not-sent`, `call-not-allowed`). outbound-mail.md "A send left half-done".
   */
  send(companyId: string, userId: string, mail: MailToSend, options: { beforeSend: () => boolean }): Promise<MailSendResult>
}

/**
 * Which of the member's conversations left their inbox (archived, trashed, deleted), read with the
 * member's own read permission (inbox.md "Mail archived in the mailbox"). Header facts and labels
 * only, never a text.
 */
export interface MailInboxWatcher {
  /** Where the mailbox's change log stands now (a fresh start for `inboxRemovalsSince`). */
  inboxCursor(companyId: string, userId: string): Promise<MailRead<string>>
  /**
   * The conversations that had a message leave the inbox (or deleted) since `cursor`, and the new
   * cursor; `expired` when the mailbox no longer keeps changes that old (start again).
   */
  inboxRemovalsSince(companyId: string, userId: string, cursor: string): Promise<MailRead<{ cursor: string; threadIds: string[] } | { expired: true }>>
  /** Whether this one message is in the inbox now (a deleted one: false). */
  messageInInbox(companyId: string, userId: string, messageId: string): Promise<MailRead<boolean>>
  /** Whether any message of the conversation is still in the inbox (a deleted one: false). */
  threadInInbox(companyId: string, userId: string, threadId: string): Promise<MailRead<boolean>>
}

/**
 * 済んだメールをアーカイブする (owner decision 2026-11-05): one message taken out of the member's
 * inbox, or put back (`back`), with the member's own permission for it — nothing else. Per message,
 * never the whole conversation: a reply that arrived since ACB last read the mailbox stays in the inbox.
 */
export interface MailArchiver {
  archiveMessage(companyId: string, userId: string, messageId: string, back: boolean): Promise<MailRead<true>>
}
