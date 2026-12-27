/**
 * 「確かめて1回押す」 (design memo C, 12/23, rules 1–6 of the owner's 12/23 order): what an AI run prepared while nobody
 * was there is sent by one press of the run's person, slot by slot in the order the step's `sends:` declares. This file
 * is the one copy of the two judgements of that press, so the server's answer and the app's card cannot read them
 * otherwise:
 *
 * - **May this slot go now?** (`slotGate`) By what the slots it rests on became. One that was not sent, may have been
 *   (分からない), or was itself held back holds it (`hold`): nothing goes ahead of what it speaks of, and 分からない is
 *   never sent again. One that waits for someone else's OK makes it wait too (`wait`), a mail as well: a mail that
 *   names no `rests_on` rests on every earlier slot, so a quote attached to it never leaves before the OK on its amount
 *   (whole-picture check 12/24; it replaces the 12/23 exception). A mail that must not wait says `rests_on: []`.
 * - **What happened, in one word** (`pressOutcome`): done, waiting for someone's OK, or stopped (which slot, and why, is
 *   in each slot's own result). `changed` is answered only when the press started nothing. A change not sent because the
 *   presser had put their own values there already (`settled`) leaves nothing to do, so it stops nothing by itself; what
 *   rests on it is held all the same.
 *
 * Pure: no I/O.
 */
import type { PluginStepSend } from './plugin-declaration'
import type { SendState } from './send-outcome'

/**
 * What a slot became: `sent` (送れた), `not-sent` (送れていない), `unknown` (分からない), `waiting` (an OK someone else
 * gives, or a slot resting on one), `held` (not tried: a slot it rests on did not go), `absent` (an optional slot the
 * run left empty).
 */
export type SlotState = SendState | 'waiting' | 'held' | 'absent'

export type SlotGate = 'go' | 'wait' | 'hold'

/** The slots slot `i` rests on: those it names (`[]`: none), else every earlier one. */
export function restsOnOf(slots: readonly PluginStepSend[], i: number): number[] {
  const named = slots[i].restsOn
  if (!named) return slots.slice(0, i).map((_, j) => j)
  return named.map(n => slots.findIndex(s => s.slot === n)).filter(j => j >= 0 && j < i)
}

/** Whether slot `i` may go now, given what each earlier slot became (`before[j]` for j < i). */
export function slotGate(slots: readonly PluginStepSend[], i: number, before: readonly SlotState[]): SlotGate {
  const states = restsOnOf(slots, i).map(j => before[j]).filter(s => s !== 'absent')
  if (states.some(s => s === 'not-sent' || s === 'unknown' || s === 'held')) return 'hold'
  if (states.some(s => s === 'waiting')) return 'wait'
  return 'go'
}

export type PreparedPressOutcome = 'done' | 'waiting' | 'stopped' | 'changed'

/**
 * The press in one word, from what each slot became (`changed` is decided before anything starts). `settled[i]`: slot `i`
 * was not sent and nothing of it is left to do; it is only ever read of a `not-sent` one.
 */
export function pressOutcome(states: readonly SlotState[], settled: readonly boolean[] = []): Exclude<PreparedPressOutcome, 'changed'> {
  // Only these leave nothing open; any other state but `waiting` stops it, so a state this does not name is never 「済み」.
  const open = states.filter((s, i) => !(s === 'sent' || s === 'absent' || (s === 'not-sent' && settled[i] === true)))
  if (open.length === 0) return 'done'
  return open.every(s => s === 'waiting') ? 'waiting' : 'stopped'
}

/**
 * The approval's reason when a person presses what they looked at and no reason is theirs to give: the run's own person on
 * what their run prepared (owner decision D1), and who is shown no reason of the request (`reasonHidden`). Never one to send back with.
 */
export const PRESSED_REASON = '内容を確かめて押しました'
