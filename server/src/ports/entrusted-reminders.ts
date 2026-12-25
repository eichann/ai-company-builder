/**
 * 任せた催促 (shared/core/entrusted-reminders.ts, services/mail/entrusted-reminders.ts): what a member entrusted, whole
 * and never rewritten, and what became of each round. Bound to one company (the company handle).
 */
import type { SendFailureKind } from '../../shared/core/send-outcome'

export interface EntrustedReminderRow {
  id: string
  userId: string
  /** The press that made it (the app's own id for it): the same press again makes nothing. */
  pressId: string
  recordId: string
  /** What was shown (`reminderCanonical`); null once its text was cleared. */
  content: string | null
  hash: string
  rounds: number
  /** What is looked at outside: set once. */
  subject: string | null
  entrustedAt: string
  /** The newest look and when it began (the server's clock); `lookAnswered`: its one answer was taken. */
  lookId: string | null
  lookStartedAt: string | null
  lookAnswered: boolean
  endedAt: string | null
  endReason: string | null
  /** How the business called that end; null once the texts were cleared. */
  endSaid: string | null
}

/** `waiting` → `sending` (the one right to send it, taken once) → `sent` / `not_sent` / `unknown`; or `waiting` → `skipped`. */
export type ReminderRoundState = 'waiting' | 'sending' | 'sent' | 'not_sent' | 'unknown' | 'skipped'

export interface ReminderRoundRow {
  round: number
  from: string
  until: string
  state: ReminderRoundState
  /** `waiting`: why the last look sent nothing; ended: why it ended so. A fixed word. */
  reason: string | null
  /** Whom it goes / went to, and the look that let it. */
  to: string | null
  lookId: string | null
  claimedAt: string | null
  settledAt: string | null
  /** The message's id at the service that carried it (opaque). */
  sentRef: string | null
}

export interface EntrustedReminderRepository {
  /** With its rounds; false when this press was kept before, or the record has a reminder in force (nothing written). */
  insert(row: Pick<EntrustedReminderRow, 'id' | 'userId' | 'pressId' | 'recordId' | 'hash' | 'subject' | 'entrustedAt'> & { content: string }, rounds: Array<{ from: string; until: string }>): boolean
  byId(id: string): EntrustedReminderRow | null
  byPress(userId: string, pressId: string): EntrustedReminderRow | null
  /** In force, by id after `after` (paging). */
  live(after: string, limit: number): EntrustedReminderRow[]
  /** A member's own, newest first: every one in force, and those ended at or after `endedSince`. */
  recentOf(userId: string, endedSince: string): EntrustedReminderRow[]
  /** A member's own in force. */
  liveOf(userId: string): EntrustedReminderRow[]
  rounds(id: string): ReminderRoundRow[]
  /** Once, while in force. */
  setSubject(id: string, subject: string): boolean
  startLook(id: string, lookId: string, at: string): boolean
  /** The newest look's one answer; false when it is not the newest, or was answered. */
  takeAnswer(id: string, lookId: string): boolean
  /** Why this look sent nothing, on a round still waiting. */
  holdRound(id: string, round: number, reason: string): void
  /** The right to send a round, taken once: `waiting` → `sending`. */
  claimRound(id: string, round: number, by: { to: string; lookId: string; at: string }): boolean
  /** `sending` → its end; false when it no longer is (a late answer changes nothing). */
  settleRound(id: string, round: number, end: { state: 'sent' | 'not_sent' | 'unknown'; reason: string | null; sentRef: string | null; at: string }): boolean
  skipRound(id: string, round: number, reason: string, at: string): boolean
  /** Ends it, once. */
  end(id: string, reason: string, said: string | null, at: string): boolean
  /** Rounds still `sending` since before `before`, their reminder ended or not. */
  sendingBefore(before: string, limit: number): Array<{ id: string; round: number }>
  /** A round about this record, or about the same thing outside, went or may have gone to `to` at or after `since`. */
  remindedSince(about: { recordId: string; subject: string | null }, to: string, since: string): boolean
  /** Clears the texts, and what was looked at, of those ended before `before`; how many. */
  clearContent(before: string, at: string): number
}

/** Sends a reminder as the member who entrusted it. Whom: a member's id only, so there is no way to name anybody outside. */
export interface ReminderSender {
  /** May it send for this member now? `not-allowed`: they took the permission back. */
  ready(companyId: string, userId: string): Promise<'ready' | 'not-allowed' | 'unavailable'>
  /** Where it would reach this member, in its own terms: the same words as long as it is the same place. `none`: nowhere. */
  destination(companyId: string, from: string, to: string): Promise<{ is: 'found'; destination: string } | { is: 'none' } | { is: 'unsure' }>
  /** To that very destination and nowhere else, once, never retried. `beforeSend`: asked right before it leaves, no await in between; false → nothing leaves (`not-sent`). */
  send(message: { companyId: string; from: string; to: string; destination: string; body: string }, options: { beforeSend: () => boolean }): Promise<{ ok: true; ref: string | null } | { ok: false; kind: SendFailureKind; reason: string }>
}
