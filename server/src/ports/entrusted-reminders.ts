/**
 * 任せた催促 (shared/core/entrusted-reminders.ts, services/mail/entrusted-reminders.ts): what a member entrusted, whole
 * and never rewritten, and what became of each round. Bound to one company (the company handle).
 */
import type { SendFailureKind } from '../../shared/core/send-outcome'
import type { ChatReplyToSend } from './approved-content'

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
  texts: number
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

export interface ReminderRoundRow {
  round: number
  from: string
  until: string
  state: 'waiting' | 'over'
  /** Why the last look reminded nobody, or not everybody. A fixed word. */
  reason: string | null
}

/** One shown person in one step. */
export interface ReminderPersonRow {
  step: number
  member: string
  /** As last seen; `unread`: it was their turn, and the last look could not tell. */
  turn: 'on' | 'unread' | 'off'
  since: string | null
  /** How many times it came to them: sent back, it is their turn anew. */
  turnNo: number
  quietAt: string | null
  quietWhy: string | null
  /** Only of one added after the press (`addPerson`): null for one who was shown. */
  name: string | null
  destination: string | null
}

export interface ReminderSendRow {
  round: number
  to: string
  step: number
  /** Which of their turns in this step it was in (`ReminderPersonRow.turnNo`). */
  turnNo: number
  /** Which of the texts it was to them in that turn (1…). */
  nth: number
  /** `sending` (the one right to send it, taken by being made) → its end, once. */
  state: 'sending' | 'sent' | 'not_sent' | 'unknown'
  reason: string | null
  lookId: string
  claimedAt: string
  settledAt: string | null
  /** The conversation it went into, as the service that carried it names it (opaque): an answer there stops the next. */
  sentRef: string | null
}

export interface EntrustedReminderRepository {
  /** With its rounds and people; false when this press was kept before, or the record has a reminder in force (nothing written). */
  insert(row: Pick<EntrustedReminderRow, 'id' | 'userId' | 'pressId' | 'recordId' | 'hash' | 'subject' | 'entrustedAt'> & { content: string; texts: number },
    rounds: Array<{ from: string; until: string }>, people: Array<{ step: number; member: string }>): boolean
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
  /** Why this look reminded nobody, or not everybody (null: everybody), on a round still waiting. */
  holdRound(id: string, round: number, reason: string | null): void
  /** One whom a searched page waits for and nobody saw before; nothing changes for one kept already. */
  addPerson(id: string, person: { step: number; member: string; name: string | null; destination: string }): void
  /** One added that way is reached somewhere else now: their turn begins again at `since`, so they are told and waited for anew. False: the same place. */
  moved(id: string, member: string, destination: string, since: string): boolean
  /** The last look told whose turn it is: these, and nobody else. One whose turn went on keeps when it began. */
  seeTurns(id: string, now: Array<{ step: number; member: string; since: string }>): void
  /** The last look could not tell. */
  turnsUnread(id: string): void
  /** Nothing more to this person, in any step; false when it was so already. */
  quiet(id: string, person: { step: number; member: string }, why: string, at: string): boolean
  people(id: string): ReminderPersonRow[]
  /** In force, with one sent into this conversation (`sentRef`). */
  sentInto(conversation: string): EntrustedReminderRow[]
  sends(id: string): ReminderSendRow[]
  /** The one right to send to this person in this round, while it is in force and the round is waiting; false: taken, or not. */
  claimSend(id: string, send: { round: number; to: string; step: number; turnNo: number; nth: number; lookId: string; at: string }): boolean
  /** `sending` → its end; false when it no longer is (a late answer changes nothing). */
  settleSend(id: string, round: number, to: string, end: { state: 'sent' | 'not_sent' | 'unknown'; reason: string | null; sentRef: string | null; at: string }): boolean
  /** The round is over, once. `reason` null: nothing to say of it. */
  roundOver(id: string, round: number, reason: string | null, at: string): boolean
  /** Ends it, once. */
  end(id: string, reason: string, said: string | null, at: string): boolean
  /** Sends still on their way since before `before`, their reminder ended or not. */
  sendingBefore(before: string, limit: number): Array<{ id: string; round: number; to: string }>
  /** One about this record, or about the same thing outside, went or may have gone to `to` at or after `since`; `but`: not that one. */
  remindedSince(about: { recordId: string; subject: string | null }, to: string, since: string, but?: { id: string; round: number }): boolean
  /** The newest one of a member's own reminders about this record that went, is going or may have gone to `to`. */
  lastTo(userId: string, recordId: string, to: string): (Pick<ReminderSendRow, 'round' | 'claimedAt' | 'settledAt'> & { id: string; state: 'sending' | 'sent' | 'unknown' }) | null
  /** Clears the texts, and what was looked at, of those ended before `before`; how many. */
  clearContent(before: string, at: string): number
}

/** Sends a reminder as the member who entrusted it. Whom: a member's id only, so there is no way to name anybody outside. */
export interface ReminderSender {
  /** May it send for this member now? `not-allowed`: they took the permission back. */
  ready(companyId: string, userId: string): Promise<'ready' | 'not-allowed' | 'unavailable'>
  /** Where it would reach this member, in its own terms: the same words as long as it is the same place. `none`: nowhere. */
  destination(companyId: string, from: string, to: string): Promise<{ is: 'found'; destination: string } | { is: 'none' } | { is: 'unsure' }>
  /** As the member, once, never retried. `message`: made by the gate from what was entrusted (its place and text). `beforeSend`: asked right before it leaves, no await in between; false → nothing leaves (`not-sent`). `ref`: the conversation it went into. */
  send(companyId: string, from: string, message: ChatReplyToSend, options: { beforeSend: () => boolean }): Promise<{ ok: true; ref: string | null } | { ok: false; kind: SendFailureKind; reason: string }>
}
