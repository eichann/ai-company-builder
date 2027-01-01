// これを外すと起きる事故：確かめた版と別の中身が外へ出る。外への確認が、実際に送る物と別の値を見ていた（#1279）
/**
 * 承認した中身 — the one gate between "a person approved this version" and "this leaves" (design 「成果物の版と承認」
 * 2026-12-18; plan 「穴を書けなくする」 第1期 送信: 承認した物と送る物が同じ, 送る直前に事情が変わっていないか再確認).
 *
 * - `approveShown(fixed, companyId, kind, ownerId, shownHash)` is the only maker of `ApprovedContent`: the hash the person
 *   was shown must be the owner's newest version's and its text still kept (`FixedPayloadService.matches`). The proof
 *   names that version; its text stays here (`approvedText`), bound to the company it was made for.
 * - `mailToSend(approved, …)` / `chatReplyToSend(approved)` are the only makers of what the senders' ports take
 *   (`MailSender.send`, `ChatSender.reply`): the message is built from the approved text alone, and each file's bytes
 *   must be the approved version's (size, sha256, a PDF) — so a sender cannot be handed anything that was not approved.
 *   `openMailToSend` / `openChatReplyToSend` give the adapters the bytes back, only for a value made here.
 * - `reminderToSend(companyData, companyId, claim)`: the one message no person looked at again. A person entrusted it whole
 *   (services/mail/entrusted-reminders.ts); it is made only from that kept text, unchanged (its hash), for a claim that is
 *   being sent right now.
 * - `stillApproved(fixed, approved)` is the check right before it leaves: the owner's newest version is still the
 *   approved one, with its text. Outbound mail refuses edits once its send row is written; this is the last stop for a
 *   road that forgot to (asked by the Google client after the token's refresh, `beforeSend`).
 *
 * The three types may be made only in this file (`shared/guardrails/gates.mjs`): a cast into one elsewhere is an ESLint
 * error. A copy (`{ ...approved }`) or a forged value opens nothing — the content is kept here, not on the value.
 */
import { isSearched, reminderContentOf, renderReminder } from '../../shared/core/entrusted-reminders'
import { chatStartTo, looksLikePdf, type MailAttachment, type MailReplyHeaders } from '../../shared/core/mail'
import type { ApprovedContent, ChatReplyToSend, MailToSend } from '../ports/approved-content'
import type { ChatThreadRef } from '../ports/chat'
import type { CompanyDataSource } from '../ports/company-data'
import type { FixedPayloadOwnerKind } from '../ports/fixed-payloads'
import { hashCanonical, sha256Hex } from '../lib/content-hash'
import { buildMailMessage, gmailRaw } from '../lib/mail-message'
import { isFixedPayloadService, type FixedPayloadService } from './fixed-payloads'

export type { ApprovedContent, ChatReplyToSend, MailToSend }

/** The approved text of each proof made here (and the company it was made for). */
const approvedTexts = new WeakMap<ApprovedContent, string>()
type OpenedMail = Readonly<{ companyId: string; raw: string; threadId: string | null; upload: boolean }>
/** `from`: the one member it may leave as, where what it was made from names them. */
type OpenedReply = Readonly<{ companyId: string; text: string; from?: string } & ({ ref: Readonly<ChatThreadRef>; person?: undefined } | { person: string; ref?: undefined })>
const mails = new WeakMap<MailToSend, OpenedMail>()
const chatReplies = new WeakMap<ChatReplyToSend, OpenedReply>()

/** Versions are read only through the real fixed-content service (`createFixedPayloads`), never a stand-in. */
function realFixed(fixed: unknown): void {
  if (!isFixedPayloadService(fixed)) throw new Error('approved-content: versions are read through createFixedPayloads only')
}

export type ApproveShownResult =
  | { ok: true; approved: ApprovedContent }
  | { ok: false; reason: 'none' | 'bad-hash' | 'changed' | 'body-deleted' }

/**
 * The one way to approved content: `shownHash` is what the person's screen showed, and it must be the owner's newest
 * version's, with its text still kept. Anything else is not approved (the caller answers CONTENT_CHANGED or its own).
 */
export function approveShown(
  fixed: FixedPayloadService, companyId: string, ownerKind: FixedPayloadOwnerKind, ownerId: string, shownHash: unknown,
): ApproveShownResult {
  realFixed(fixed)
  const match = fixed.matches(companyId, ownerKind, ownerId, shownHash)
  if (!match.ok) return match
  const approved = Object.freeze({ companyId, ownerKind, ownerId, version: match.row.version, hash: match.row.hash }) as ApprovedContent
  approvedTexts.set(approved, match.row.canonical)
  return { ok: true, approved }
}

/** The approved text, for the very proof made here and the company it was made for; anything else throws. */
export function approvedText(approved: ApprovedContent, companyId: string): string {
  const text = approvedTexts.get(approved)
  if (text === undefined || approved.companyId !== companyId) throw new Error('approved-content: not approved content made by the gate')
  return text
}

/**
 * Right before it leaves: the owner's newest version is still the approved one (version and hash) and its text is
 * still kept. False → nothing may leave; the person confirms again.
 */
export function stillApproved(fixed: FixedPayloadService, approved: ApprovedContent): boolean {
  realFixed(fixed)
  if (!approvedTexts.has(approved)) return false
  const now = fixed.current(approved.companyId, approved.ownerKind, approved.ownerId)
  return !!now && now.version === approved.version && now.hash === approved.hash && now.canonical !== null
}

/** A mail's approved content (outbound-mail's canonical form). */
export interface ApprovedMail {
  from: string
  to: string[]
  cc: string[]
  subject: string
  body: string
  reply?: MailReplyHeaders
  attachments?: MailAttachment[]
}

export type MailToSendResult =
  | { ok: true; mail: MailToSend; content: ApprovedMail }
  | { ok: false; reason: 'not-a-mail' | 'file-changed' }

/**
 * The message for approved mail content: From, To, Cc, subject, body, reply headers and files exactly as approved.
 * `fileBytes` reads a file's stored bytes by its sha256; each must have the approved size and sha256 (`digest`) and be
 * a PDF, else nothing is made (`file-changed`; the digest is the gate's own). `date` and `messageId` are the transport's
 * own, not content.
 */
export function mailToSend(
  approved: ApprovedContent,
  how: { date: Date; messageId: (from: string) => string; fileBytes: (sha256: string) => Uint8Array | null },
): MailToSendResult {
  if (approved.ownerKind !== 'outbound_message') return { ok: false, reason: 'not-a-mail' }
  const text = approvedText(approved, approved.companyId)
  let content: ApprovedMail
  try { content = JSON.parse(text) as ApprovedMail } catch { return { ok: false, reason: 'not-a-mail' } }
  if (typeof content?.from !== 'string' || !Array.isArray(content.to) || !Array.isArray(content.cc) || typeof content.subject !== 'string' || typeof content.body !== 'string') {
    return { ok: false, reason: 'not-a-mail' }
  }
  const listed = Array.isArray(content.attachments) ? content.attachments : []
  const files: Array<{ name: string; bytes: Uint8Array }> = []
  for (const f of listed) {
    const stored = how.fileBytes(f.sha256)
    // Our own copy, checked and then sent: nothing the caller holds can change it in between.
    const bytes = stored ? stored.slice() : null
    if (!bytes || bytes.byteLength !== f.size || sha256Hex(bytes) !== f.sha256 || !looksLikePdf(bytes)) return { ok: false, reason: 'file-changed' }
    files.push({ name: f.name, bytes })
  }
  const raw = gmailRaw(buildMailMessage({
    from: content.from, to: content.to, cc: content.cc, subject: content.subject, body: content.body, date: how.date,
    messageId: how.messageId(content.from),
    ...(content.reply ? { inReplyTo: content.reply.inReplyTo, references: content.reply.references } : {}),
    ...(files.length > 0 ? { attachments: files } : {}),
  }))
  const mail = Object.freeze({ version: approved.version }) as MailToSend
  // Files go through the upload way (no thread there: only new mails carry files); a reply into its thread.
  mails.set(mail, Object.freeze({ companyId: approved.companyId, raw, threadId: files.length === 0 && content.reply ? content.reply.threadId : null, upload: files.length > 0 }))
  return { ok: true, mail, content }
}

/**
 * For the mail adapter: the message (base64url), its thread and whether it goes as an upload — only for a value made
 * here, and only into the company it was approved in. Frozen: nothing of it can be changed on the way.
 */
export function openMailToSend(mail: MailToSend, companyId: string): OpenedMail {
  const opened = mails.get(mail)
  if (!opened || opened.companyId !== companyId) throw new Error('approved-content: not a mail made from approved content of this company')
  return opened
}

/** A chat reply's approved content (outbound-mail's `chatReplyCanonical`). */
export interface ApprovedChatReply { from: string; thread: { channel: string; ts: string }; body: string }

/** A first message's approved content (`chatStartCanonical`): one person instead of a thread. */
export interface ApprovedChatStart { from: string; to: { person: string; email: string; name: string | null }; body: string }

/** The message for approved chat content: its thread (a reply) or its one person (a first message), and its text, exactly as approved. */
export function chatReplyToSend(approved: ApprovedContent): { ok: true; reply: ChatReplyToSend; content: ApprovedChatReply; start?: undefined } | { ok: true; reply: ChatReplyToSend; content: ApprovedChatStart; start: ApprovedChatStart['to'] } | { ok: false; reason: 'not-a-reply' } {
  if (approved.ownerKind !== 'outbound_message') return { ok: false, reason: 'not-a-reply' }
  const text = approvedText(approved, approved.companyId)
  const start = chatStartTo(text)
  if (start) {
    const content = JSON.parse(text) as ApprovedChatStart
    if (typeof content.from !== 'string' || typeof content.body !== 'string') return { ok: false, reason: 'not-a-reply' }
    const first = Object.freeze({ version: approved.version }) as ChatReplyToSend
    chatReplies.set(first, Object.freeze({ companyId: approved.companyId, person: start.person, text: content.body }))
    return { ok: true, reply: first, content, start }
  }
  let content: ApprovedChatReply
  try { content = JSON.parse(text) as ApprovedChatReply } catch { return { ok: false, reason: 'not-a-reply' } }
  if (typeof content?.from !== 'string' || typeof content.body !== 'string' || typeof content.thread?.channel !== 'string' || typeof content.thread.ts !== 'string') {
    return { ok: false, reason: 'not-a-reply' }
  }
  const reply = Object.freeze({ version: approved.version }) as ChatReplyToSend
  chatReplies.set(reply, Object.freeze({ companyId: approved.companyId, ref: Object.freeze({ channelId: content.thread.channel, threadTs: content.thread.ts }), text: content.body }))
  return { ok: true, reply, content }
}

/** The message of one claim of an entrusted reminder: its person's place and text exactly as entrusted; null when there is no such claim on its way, or what was entrusted is not whole. */
export function reminderToSend(companyData: CompanyDataSource, companyId: string, claim: { reminderId: string; round: number; to: string }): ChatReplyToSend | null {
  const repo = companyData.forCompany(companyId).entrustedReminders
  const kept = repo.byId(claim.reminderId)
  const send = repo.sends(claim.reminderId).find(x => x.round === claim.round && x.to === claim.to)
  if (!kept || kept.content === null || kept.endedAt !== null || hashCanonical(kept.content) !== kept.hash || send?.state !== 'sending') return null
  const content = reminderContentOf(kept.content)
  if (!content) return null
  // Nobody was fixed at the press of a searched one: whom it is for is the claim's person row, their texts the kept ones.
  const people = isSearched(content)
    ? repo.people(claim.reminderId).flatMap(p => (p.destination === null ? [] : [{ member: p.member, name: p.name, destination: p.destination }]))
    : content.people
  const steps = isSearched(content) ? [{ number: null, name: '', asks: 'all' as const, chosen: null, people: [] }] : content.steps
  const text = renderReminder({ texts: content.texts, people, steps }, { step: send.step, member: send.to, nth: send.nth })
  const person = people.find(p => p.member === send.to)?.destination
  if (!text || !person) return null
  const message = Object.freeze({ version: 1 }) as ChatReplyToSend
  chatReplies.set(message, Object.freeze({ companyId, from: kept.userId, person, text }))
  return message
}

/** For the chat adapter: the thread (or the first message's person) and the text — only for a value made here, into its own company and as the member it is of (`userId`: who it would leave as); frozen. */
export function openChatReplyToSend(reply: ChatReplyToSend, companyId: string, userId: string): OpenedReply {
  const opened = chatReplies.get(reply)
  if (!opened || opened.companyId !== companyId) throw new Error('approved-content: not a reply made from approved content of this company')
  if (opened.from !== undefined && opened.from !== userId) throw new Error('approved-content: a reply of another member')
  return opened
}
