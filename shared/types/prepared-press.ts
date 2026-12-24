/**
 * 「確かめて1回押す」: what an AI run prepared, and its one press (server/src/services/prepared-press.ts, rules
 * shared/core/prepared-press.ts). The run's own person only, with their session (an AI's token reaches no such route).
 *
 *   GET  /prepared-sets?record=<id>       → { runId: string | null } (the member's own latest run there that prepares a set)
 *   GET  /ai-runs/:runId/prepared         → { prepared: PreparedSetView }
 *   POST /ai-runs/:runId/prepared/press   { hash, slots: [{ slot, hash }], attachmentsShown?, awaitReply? } → { press: PressAnswer }
 *
 * `hash` is the whole set's (its step's declaration, each slot's kind, what fills it and that thing's own content hash,
 * in the declared order): any slot added or changed after it was shown starts nothing (`changed`). Fields are only ever
 * added: an older app ignores what it does not know.
 */
import type { PreparedPressOutcome, SlotState } from '../core/prepared-press'

export interface PreparedSlotView {
  slot: string
  kind: 'mail' | 'operation'
  /** What fills it (a mail draft's id, an approval request's id); null when the slot is optional and empty. */
  id: string | null
  /** The content hash of what fills it (its card's); the press sends it back for this slot. Null when empty. */
  hash: string | null
  /** What it is now: `sent` / `not-sent` / `unknown` once decided, `waiting` for someone else's OK, `ready` to go, `absent`. */
  state: SlotState | 'ready'
  /**
   * Why an empty mail slot is empty, when it is not simply that nothing was prepared: `several` — the meeting has more than
   * one mail of the member's that could go here, so none is taken (each is sent from its own card). Absent otherwise (and
   * from an older server).
   */
  absentWhy?: 'several'
}

export interface PreparedSetView {
  runId: string
  /**
   * `ready` — the run finished and every slot is filled as declared and readable: it may be pressed.
   * `preparing` — the run is still working. `stopped` — the run stopped before it finished (a person looks first).
   * `incomplete` — a slot is missing, filled twice, or filled by something its step does not declare: ask again.
   */
  readiness: 'ready' | 'preparing' | 'stopped' | 'incomplete'
  /** The hash the press carries back. */
  hash: string
  slots: PreparedSlotView[]
  /**
   * A press under way, and when the set may be pressed again if it never finishes (`pressAgainAt`, ISO): the slots say
   * what already went. Null when none is (or its time ran out: press again). Also on a 409 PRESS_IN_PROGRESS.
   */
  pressing?: { pressAgainAt: string } | null
}

export interface PressSlotResult {
  slot: string
  kind: 'mail' | 'operation'
  id: string | null
  state: SlotState
  /** The refusal's code when it was refused (CONTENT_CHANGED, NOT_PENDING, a mail's own codes…), else null. */
  code: string | null
  /** When it did not go (`not-sent`): the refusal's own words for the member (the mail's or the request's). Added later. */
  error?: string
}

export interface PressAnswer {
  outcome: PreparedPressOutcome
  slots: PressSlotResult[]
}
