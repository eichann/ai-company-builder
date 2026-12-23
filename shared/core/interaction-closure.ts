/**
 * How one of the member's incoming messages was closed, read from its own ledger (inbox.md "返事が要る"): the one copy of
 * "the AI closed it as 「返事は要らない」 by itself", used by 「AI が済ませたもの」 (`decide-list.ts` `aiDoneOf`, the list)
 * and by the server's 「返事が要る」 (`services/mail/inbox.ts` `needsReply`, the write), so the list never offers the button on
 * a message the write would refuse and the write never trusts the list. And the one history rule that keeps the AI from
 * undoing a person's 「返事が要る」 (`actionRefusedByHistory`, consulted by the record engine).
 *
 * Pure (imports only sibling core modules: server/tests/unit/core-purity.test.ts). The caller decides visibility and
 * hands in only what it read.
 */
import { CLOCK_ACTOR, INBOX_ACTIONS, WAIT_OVER_ACTION } from './core-types'
import type { ActorKind } from './record-ledger'

/** The message's state after the AI's judgement 「返事は要らない」 (also its `reply` / `task` outcomes: told apart below). */
const HANDLED = 'handled'
const REPLY_REQUEST_TYPE = 'reply_request'

/**
 * What made from a message means a person or the AI took it on (a task, a 返事のお願い naming it as its もとの連絡 by the
 * `interaction` link): then it was not closed as 「返事は要らない」 alone. Any state, dropped included — a 返事のお願い taken
 * back stays work made from it (its card's 「やり直す」 is the way back).
 */
export const WORK_FROM_MESSAGE_TYPES: readonly string[] = ['task', REPLY_REQUEST_TYPE]

/** One ledger row of the message, as much as the rule reads. */
export interface ClosureEntry {
  version: number
  action: string
  fromState: string | null
  toState: string | null
  actorKind: ActorKind
  /** The member at whose request their AI wrote it (records.md "The AI at the member's request"). */
  askedBy?: string | null
  at: string
}

export interface ClosureFacts {
  /** The message's state now. */
  state: string | null
  /** Its ledger rows, any order (sorted here): at least the newest ones up to the entry that closed it. */
  entries: ReadonlyArray<ClosureEntry>
  /** Whose message it is (`assignee`): their own AI at their request is not 「by itself」. */
  assignee: string | null
  /** Work was made from it (`WORK_FROM_MESSAGE_TYPES`). */
  madeWork: boolean
  /** Any message of ours is in its thread (an `out` row): someone of ours dealt with it. Asked last (a read). */
  repliedInThread: () => boolean
}

/**
 * When the AI closed this message as 「返事は要らない」 by itself; null otherwise. It holds when the message is 対応済み,
 * its newest move into 対応済み is the AI's judgement (`judge`, actor kind `ai`) not at its owner's request, nothing was
 * made from it (a `task` judgement made a task, a `reply` judgement a 返事のお願い) and no message of ours is in the thread
 * (a `reply` judgement over an answered thread). `needs_reply` alone cannot tell these apart. Never the member's own close
 * (済んだ, 自分で確かめる), the mailbox's archive, a reply check.
 */
export function aiClosedAsNoReply(f: ClosureFacts): { at: string } | null {
  if (f.state !== HANDLED) return null
  const into = [...f.entries].sort((a, b) => b.version - a.version).find(e => e.toState === HANDLED && e.fromState !== HANDLED)
  if (!into || (f.assignee !== null && into.askedBy === f.assignee)) return null
  if (into.actorKind !== 'ai' || into.action !== INBOX_ACTIONS.judged) return null
  if (f.madeWork || f.repliedInThread()) return null
  return { at: into.at }
}

/** A ledger row as the history rule reads it (oldest → newest). */
export interface HistoryEntry {
  action: string
  actorId: string
  actorKind: ActorKind
}

/**
 * A core action refused by what the record's history says, though its state allows it (the engine answers as for a wrong
 * state, by hand or by the AI). One rule today:
 *
 * - `reply_request.ai_close` in its **first** 準備中 when a person made it (its create entry's actor is human): a person
 *   decided a reply is needed (「返事が要る」), and the AI's first turn is the draft — it may hand it over early
 *   (`hand_over`), never end it unasked. Later (a reply in the thread put it in 確かめ中, or the clock's `wait_over` put
 *   it back in 準備中 for a nudge) it is any 返事のお願い again. Only 「返事が要る」 makes one so today: the AI's judgement
 *   makes it with the AI as the actor, and a mail we sent first starts in 返事待ち (its 準備中 always after a `wait_over`).
 */
export function actionRefusedByHistory(type: string, action: string, state: string | null, ledger: () => ReadonlyArray<HistoryEntry>): boolean {
  if (type !== REPLY_REQUEST_TYPE || action !== 'ai_close' || state !== 'preparing') return false
  const entries = ledger()
  const made = entries.find(e => e.action === 'create')
  if (!made || made.actorKind !== 'human') return false
  return !entries.some(e => e.action === WAIT_OVER_ACTION && e.actorId === CLOCK_ACTOR.id)
}
