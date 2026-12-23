/**
 * One flow, one card (owner decision 2026-12-16, `inbox.md` "One flow, one card"): a Slack thread, a Slack DM
 * conversation and a mail thread are each one flow. What is superseded in a flow is decided here, once, for both
 * channels; the inbox service (`services/mail/inbox.ts`) is the one place that applies it.
 *
 * - **来た連絡**: a newer message from the other side in the same flow joins the card that is still in front of its
 *   owner (`foldTarget`), instead of making a second card; the earlier messages stay in the card's history.
 * - **返事の下書き** (not sent): when the member replied in the flow, or a newer message of theirs came after the one a
 *   draft answers, the draft is out of date (`draftFate`): put away (「古くなったので片付けました」, restorable) — unless a
 *   person touched it (wrote, edited or restored it): then it stays, marked 「古いかも」.
 *
 * Pure: pointers, states and times in, a decision out. Nothing sent is ever touched.
 */

/** What a flow key is made from: an incoming message's pointers (`IncomingMessage`). */
export interface FlowMessage {
  channel: 'email' | 'chat'
  /** Chat: `<channel>:<ts>`; mail: the Message-ID. */
  messageId: string
  /** In-Reply-To / References; a chat thread's root. */
  references?: readonly string[]
  /** The connector's thread pointer: `slack:<channel>:<root ts>`, `gmail:<thread id>` (that mailbox's). */
  threadRef?: string | null
}

/** A recorded 来た連絡's own pointers (its fields). */
export interface FlowRecordFields {
  channel: unknown
  message_id: unknown
  thread_ref: unknown
}

const DM_ID = /^(D[A-Z0-9]{1,40}):/

/** The Slack DM channel a chat message id (`<channel>:<ts>`) is in, or null (a channel, a mail). */
export function dmChannelOf(messageId: unknown): string | null {
  return typeof messageId === 'string' ? DM_ID.exec(messageId)?.[1] ?? null : null
}

/**
 * The flow a message belongs to, or null when it has none ACB can name: a chat message in a DM → the DM; a chat
 * message inside a thread → that thread; a mail with a thread pointer → that conversation (of the mailbox that read it).
 * A chat channel's top-level message has no flow (each one stands alone: a channel is not one conversation).
 */
export function flowKeyOfMessage(msg: FlowMessage): string | null {
  if (msg.channel === 'chat') {
    const dm = dmChannelOf(msg.messageId)
    if (dm) return `chat-dm:${dm}`
    return (msg.references ?? []).length > 0 && typeof msg.threadRef === 'string' && msg.threadRef !== '' ? `chat-thread:${msg.threadRef}` : null
  }
  return typeof msg.threadRef === 'string' && msg.threadRef !== '' ? `mail:${msg.threadRef}` : null
}

/** The flow of a recorded 来た連絡 (its first message's pointers), in the same words as `flowKeyOfMessage`. */
export function flowKeyOfRecord(f: FlowRecordFields): string | null {
  const thread = typeof f.thread_ref === 'string' && f.thread_ref !== '' ? f.thread_ref : null
  if (f.channel === 'chat') {
    const dm = dmChannelOf(f.message_id)
    if (dm) return `chat-dm:${dm}`
    return thread ? `chat-thread:${thread}` : null
  }
  if (f.channel === 'email') return thread ? `mail:${thread}` : null
  return null
}

/** A 来た連絡 a newer message might join, as the service reads it. */
export interface FoldCandidate {
  id: string
  flowKey: string | null
  personalOwner: string | null
  assignee: unknown
  /** Who reported its first message (a mailbox's conversation id is that mailbox's). */
  firstReporterId: string | null
  state: string | null
  /** A 返事のお願い not ended, or a やること not finished, made from it. */
  openWork: boolean
  /** Its newest incoming message's time (ISO). */
  lastIncomingAt: string | null
}

/** States in which a 来た連絡 is still in front of its owner by itself (the AI's turn, 確認待ち, the reply check). */
const IN_FRONT_STATES: readonly string[] = ['received', 'unsure', 'replied']

/**
 * The card a new message of the other side joins, or null (a new card, as before). Only the owner's own record
 * (持ち主だけ, theirs to handle) whose first message her own connector read, in the same flow, and still in front of her
 * — not judged yet, 確認待ち, in the reply check, or with a 返事のお願い / やること open. One that is over (対応済み with
 * nothing open, やることにしなかった) is not joined: the new message is a new card. A message older than the card's newest
 * one (listed late) does not join either: it must not move the card on as if it were their latest word. Of several,
 * the newest.
 */
export function foldTarget(key: string | null, owner: string, reporter: string, at: string, candidates: readonly FoldCandidate[]): string | null {
  if (key === null || owner !== reporter) return null
  const when = Date.parse(at)
  if (!Number.isFinite(when)) return null
  const notOlder = (c: FoldCandidate) => {
    if (c.lastIncomingAt === null) return true
    const last = Date.parse(c.lastIncomingAt)
    return Number.isFinite(last) && when >= last
  }
  const fits = candidates.filter(c => c.flowKey === key && c.personalOwner === owner && c.assignee === owner
    && c.firstReporterId === reporter && c.state !== 'excluded'
    && (IN_FRONT_STATES.includes(c.state ?? '') || c.openWork))
  if (fits.length === 0) return null
  // Only the newest open card of the flow: a message older than it never joins (nor moves on) an older card instead.
  const newest = [...fits].sort((a, b) => (b.lastIncomingAt ?? '').localeCompare(a.lastIncomingAt ?? ''))[0]
  return notOlder(newest) ? newest.id : null
}

/** What happened in the flow. */
export type FlowEvent =
  /** A message of the other side came, at `at` (its own time). */
  | { kind: 'their_message'; at: string }
  /** A member replied in the flow (from ACB or straight from Gmail / Slack): who (`by`), at `at` (the message's time). */
  | { kind: 'our_reply'; at: string; by: string }

/** A reply draft of the flow, as the service reads it. */
export interface DraftFacts {
  state: string | null
  /** A send was started for it (sending / sent / unknown): never touched. */
  hasSend: boolean
  /** A person wrote, edited or restored it (a ledger entry by a human). */
  touchedByHand: boolean
  /** The newest message of the other side the flow had when the draft was made (ISO), or null when none. */
  targetAt: string | null
  /** When the draft was made (its first ledger entry, ISO). */
  madeAt: string
  /** Whose draft it is (the mail's author), null when not known. */
  authorId: string | null
}

export type DraftFate = 'keep' | 'retire' | 'stale'

/**
 * Is this draft out of date after `event`? `retire` — put away, restorable; `stale` — a person's draft: kept, marked
 * 「古いかも」; `keep` — not a draft, a send started, or the message is not newer than what it answers (a time that does
 * not read is not newer).
 */
export function draftFate(d: DraftFacts, event: FlowEvent): DraftFate {
  if (d.state !== 'draft' || d.hasSend) return 'keep'
  const at = Date.parse(event.at)
  if (!Number.isFinite(at)) return 'keep'
  if (event.kind === 'their_message') {
    // None of theirs seen when it was made (she wrote first, a nudge): only a message of theirs written after the draft
    // was made makes it out of date.
    const target = Date.parse(d.targetAt ?? d.madeAt)
    if (!Number.isFinite(target) || !(at > target)) return 'keep'
  } else {
    // Only the draft's own author replying, after the draft was made, makes it out of date: a colleague's mail in the
    // thread, or a reply older than the draft (listed late), leaves it as it is.
    const made = Date.parse(d.madeAt)
    if (d.authorId === null || event.by !== d.authorId || !Number.isFinite(made) || !(at > made)) return 'keep'
  }
  return d.touchedByHand ? 'stale' : 'retire'
}

/** A draft's ledger was written by a person somewhere (made in the card's box, edited, restored): theirs to throw away. */
export function touchedByHand(ledger: ReadonlyArray<{ actorKind: string }>): boolean {
  return ledger.some(e => e.actorKind === 'human')
}

/**
 * Is a kept draft shown as 「古いかも」? Its newest mark (`staleAction`) came after anything a person did to it since (an
 * edit or a restore after the mark means they looked at it again).
 */
export function markedStale(ledger: ReadonlyArray<{ action: string; actorKind: string }>, staleAction: string): boolean {
  for (let i = ledger.length - 1; i >= 0; i--) {
    if (ledger[i].action === staleAction) return true
    if (ledger[i].actorKind === 'human') return false
  }
  return false
}

/** Whether a draft's newest entry is the flow's put-away (`tidiedAction` by the inbox `inboxActorId`): it may come back. */
export function tidiedAway(ledger: ReadonlyArray<{ action: string; actorId: string }>, tidiedAction: string, inboxActorId: string): boolean {
  const last = ledger[ledger.length - 1]
  return !!last && last.action === tidiedAction && last.actorId === inboxActorId
}

/**
 * Is a reply draft one of this 連絡's? A draft that names a 連絡 (its own `interaction` link) belongs to that one only; a
 * draft that names none belongs to the 連絡 whose 返事のお願い prepared it. So a `prepared` link to another 連絡's draft
 * never lets this flow put it away, show it or bring it back.
 */
export function draftOfContact(ownInteractionIds: readonly string[], interactionId: string, preparedHere: boolean): boolean {
  return ownInteractionIds.length > 0 ? ownInteractionIds.includes(interactionId) : preparedHere
}

/** At most this many put-away drafts are offered back on one card. */
export const CONTACT_TIDIED_MAX = 3

/** The newest incoming message the flow had at `madeAt` (seen by then), or null. */
export function targetOf(incoming: ReadonlyArray<{ occurredAt: string; seenAt: string }>, madeAt: string): string | null {
  const seen = incoming.filter(m => m.seenAt <= madeAt).map(m => m.occurredAt).sort()
  return seen[seen.length - 1] ?? null
}

/** The words, one copy (the ledger's notes; the card shows the first two). */
export const THREAD_TIDY_WORDS = Object.freeze({
  retired: '古くなったので片付けました',
  stale: '古いかも（あとから新しいやりとりがありました）',
  restored: '片付けた下書きを戻しました',
  joined: '同じやりとりの新しいメッセージを、この連絡にまとめました',
})
