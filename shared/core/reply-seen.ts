/**
 * Was it answered? (owner request 2026-12-16: a 返事のお願い kept showing — 「来た連絡に返事をしていない」, 「あなたの番」 —
 * after the member had replied straight from her own mail or chat service.) The one rule for "the member's own message,
 * seen by ACB, answers what came in", so the inbox ends the 返事のお願い as her 「もう返した」 would (`inbox.md` "Was it
 * answered"). The sources only report what they saw — a message their connector itself names as the member's own, its
 * time, its pointers and recipients — and the service gathers the evidence below; the decision is here. Unknown or
 * ambiguous → not answered (left as it is).
 */

/** The states in which a 返事のお願い is still owed by its assignee: her turn, or her AI drafting the reply. */
export const REPLY_OWED_STATES: readonly string[] = Object.freeze(['open', 'preparing'])

/**
 * What puts a 返事のお願い back in her turn: her 「やり直す」 / 「待つのをやめる」, an undo (that may restore an owed state), the
 * clock's follow-up when 返事の見込み passed. A reply sent before the newest of them answers nothing after it.
 */
export const REPLY_BACK_TO_HER: readonly string[] = Object.freeze(['reopen', 'resume', 'undo', 'wait_over'])

/** The member's own message as her connector reported it (never a From header), and what is known around it. */
export interface OwnMessageSeen {
  /** The member whose connector reported it as her own. */
  replierId: string
  /** When it was sent (ISO). */
  occurredAt: string
  /**
   * ACB sent it, or may have (a send of hers in flight or just made in that place: the connector's copy can come
   * before ACB's own report). Such a reply keeps its own way on — the AI checks what it says, or 「返事を待つ」.
   */
  sentFromAcb: boolean
  /** The source marked it automatic (an auto-reply, an out-of-office): no answer of hers. */
  automated: boolean
  /** How many records it could belong to were found (by its references, or by its thread pointer): one, or nothing is sure. */
  matched: number
  /**
   * A mail: it went (To / CC) to whoever wrote what came in — false also when that is not known (more than one message
   * came in: who wrote the newest is not kept). null: not a mail (a chat message has no addresses).
   */
  reachesSender: boolean | null
  /** Her own mailbox's conversation pointer against the record's: false when they disagree, null when not comparable. */
  threadAgrees: boolean | null
}

/**
 * Whether her message answers the thread of this 来た連絡: not automatic, the one record it can belong to, sent to the
 * sender (a mail), not contradicting the record's conversation, and strictly after everything that came in there as ACB
 * saw it (`incoming`: their times). None seen, a time that does not read, or not later → false: a message written
 * before (or at the same instant as) their newest one cannot be known to answer it.
 */
export function answersThread(reply: OwnMessageSeen, incoming: ReadonlyArray<{ occurredAt: string }>): boolean {
  if (reply.automated || reply.matched !== 1 || reply.reachesSender === false || reply.threadAgrees === false) return false
  const at = Date.parse(reply.occurredAt)
  if (Number.isNaN(at) || incoming.length === 0) return false
  const times = incoming.map(m => Date.parse(m.occurredAt))
  if (times.some(t => Number.isNaN(t))) return false
  return at > Math.max(...times)
}

/** Sent after she was last given it back (`backToHerAt`, null when never); a time that does not read → no. */
function sentAfter(reply: OwnMessageSeen, backToHerAt: string | null): boolean {
  if (backToHerAt === null) return true
  const at = Date.parse(reply.occurredAt)
  const back = Date.parse(backToHerAt)
  return !Number.isNaN(at) && !Number.isNaN(back) && at > back
}

/**
 * Whether her message is plainly no answer to this 返事のお願い, whatever the company's 「社内の誰かが返信したとき」 says: automatic,
 * a mail not to the one who wrote, another conversation, or sent before it was given back to her. Such a message never
 * ends it (the company's 「すぐ終わりにする」 included); at most the AI checks.
 */
export function plainlyNoAnswer(reply: OwnMessageSeen, backToHerAt: string | null): boolean {
  return reply.automated || reply.reachesSender === false || reply.threadAgrees === false || !sentAfter(reply, backToHerAt)
}

/**
 * Whether her message, already known to answer the thread (`answersThread`), ends this 返事のお願い: she sent it outside
 * ACB, it is still owed (`REPLY_OWED_STATES` — never one waiting on them or being checked), she is its assignee and
 * reads it, and it was sent after she last put it back in her turn (`backToHerAt`: the newest `REPLY_BACK_TO_HER`
 * entry, null when none) — a reply that only arrives late never undoes her 「やり直す」. Someone else's reply (a
 * colleague's to her) is never hers: it follows the company's 「社内の誰かが返信したとき」.
 */
export function ownReplyEnds(
  reply: OwnMessageSeen,
  request: { state: string | null; assignee: unknown; readable: boolean; backToHerAt: string | null },
): boolean {
  if (reply.sentFromAcb || !request.readable) return false
  if (request.state === null || !REPLY_OWED_STATES.includes(request.state)) return false
  if (typeof request.assignee !== 'string' || request.assignee === '' || request.assignee !== reply.replierId) return false
  return sentAfter(reply, request.backToHerAt)
}

/**
 * Whether a message with no reference ACB knows (a chat reply in a thread whose root never came in; a mail with no
 * In-Reply-To in the same conversation of her mailbox) is in the thread of this 来た連絡, by its thread pointer alone.
 * Only the member's own record (`personalOwner` and assignee her), whose first message her own connector read
 * (`firstReporterId`: a mailbox's conversation ids are that mailbox's), on the same channel and pointer.
 */
export function inOwnThread(
  reply: { replierId: string; channel: string; threadRef: string | null },
  message: { personalOwner: string | null; assignee: unknown; channel: unknown; threadRef: unknown; firstReporterId: string | null },
): boolean {
  return reply.threadRef !== null && reply.threadRef !== '' && message.threadRef === reply.threadRef
    && message.channel === reply.channel
    && message.personalOwner === reply.replierId && message.assignee === reply.replierId && message.firstReporterId === reply.replierId
}
