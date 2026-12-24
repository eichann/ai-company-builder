/**
 * Checked values of what a person approved and what leaves because of it (design 「成果物の版と承認」 2026-12-18).
 * Declared here so the senders' ports can require them; made only by `services/approved-content.ts` (the gate: a cast
 * into one anywhere else is an ESLint error, `shared/guardrails/gates.mjs`). None of them carries the content: the
 * gate keeps it and hands it back only for the value it made, so a copy or a forged one sends nothing.
 */
import type { FixedPayloadOwnerKind } from './fixed-payloads'

declare const approvedMark: unique symbol
/**
 * 承認した中身: one version of one owner's fixed content (`fixed_payloads`) that a person was shown and approved —
 * the sender's own 「この内容で送る」 or an approver's 「承認」. Names the version and its hash; the text stays in the gate.
 */
export interface ApprovedContent {
  readonly [approvedMark]: true
  readonly companyId: string
  readonly ownerKind: FixedPayloadOwnerKind
  readonly ownerId: string
  readonly version: number
  readonly hash: string
}

declare const mailMark: unique symbol
/** A mail built from approved content only (its message and files exactly the approved version's): what `MailSender.send` takes. */
export interface MailToSend {
  readonly [mailMark]: true
  /** The approved version it was built from (for the send row and logs: ids and numbers only). */
  readonly version: number
}

declare const chatReplyMark: unique symbol
/** A chat message built from approved content only (its thread — or, for a first message, its one person — and its text exactly the approved version's): what `ChatSender.reply` takes. */
export interface ChatReplyToSend {
  readonly [chatReplyMark]: true
  readonly version: number
}
