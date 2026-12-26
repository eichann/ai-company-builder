/**
 * 「確かめて1回押す」: what an AI run prepared, and its one press (server/src/services/prepared-press.ts, rules
 * shared/core/prepared-press.ts). The run's own person only, with their session (an AI's token reaches no such route).
 *
 *   GET  /prepared-sets?record=<id>       → { runId: string | null } (the member's own latest run there that prepares a set)
 *   GET  /ai-runs/:runId/prepared         → { prepared: PreparedSetView }
 *   POST /ai-runs/:runId/prepared/press   { hash, slots: [{ slot, hash }], attachmentsShown?, awaitReply?, correctionShown?, adopt?: [{ id, version }] }
 *                                         → { press: PressAnswer }
 *   POST /ai-runs/:runId/correct          { deviceId, conversationId } → { run, step } 「直す」: starts the run that corrects the set, or goes on with it; `step`: what it runs (its procedure and tools)
 *   POST /ai-runs/:runId/stop-correcting  → { run } ［やめる］: the correction ends where it is; its set is what there is to press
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
  /** A request the member's own correction asked for: what it was first based on (its quote) may no longer say its values. */
  corrected?: true
  /**
   * A slot `ready` in the order, whose own files stop it: a press now is refused before anything of the set starts, with
   * these words (a file's copy is gone, its record gives another document). Added later: an older app shows the refusal.
   */
  blocked?: { code: string; error: string }
}

export interface PreparedSetView {
  runId: string
  /** The run's step (`<plugin>__<step>`): what a correction of this set runs. Absent from a server without 「直す」 for the app. */
  step?: string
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
  /**
   * This set corrects an earlier one (「直す」): everything that changed, compared by the server (never the AI's own word),
   * and what is said not to be corrected. Its press must say these were shown (`correctionShown: true`). Absent otherwise.
   */
  correction?: PreparedCorrection
  /** The run that corrects this set, when there is one: this set is never pressed again. */
  correctedBy?: string
  /**
   * The 案 (proposals) still to add of the meeting the run's record came from, that the member may add now (added later;
   * absent from an older server). Not part of `hash`: an 案 changed meanwhile never stops the set's sends.
   */
  proposals?: PreparedProposalView[]
}

/** One thing that changed. `before` null: it was not there; `after` null: it is no longer there. */
export interface PreparedChange {
  slot: string
  kind: 'mail' | 'operation'
  /** What it is, in the member's words (「金額」「件名」「添付」). */
  label: string
  before: string | null
  after: string | null
}

export interface PreparedCorrection {
  /** The run whose set it corrects. */
  of: string
  /** Whether an AI is at work on it now, on any PC: false once it ended, and when it was left halfway. Absent from an older server. */
  working?: boolean
  changes: PreparedChange[]
  /** The other records the correction wrote (title; null: one the member does not read now). */
  others: Array<{ title: string | null }>
  /** 「直っていない所」, in the order to show; a correction stopped before its end always says so first. */
  left: string[]
}

/** An 案 offered beside a set: what it would become, as the member would add it on its own card. */
export interface PreparedProposalView {
  id: string
  /** The version the press adds it at (`adopt: [{ id, version }]`). */
  version: number
  title: string
  /** The member it would be for, or null. */
  assignee: string | null
  /** `YYYY-MM-DD`, or null. */
  due: string | null
}

/**
 * What became of an 案 kept ticked: `added` by this press; `already` a やること before it (an earlier press, someone else);
 * `not-added` with the refusal's words (changed since it was shown, put away, not the member's to add).
 */
export interface PressProposalResult {
  id: string
  state: 'added' | 'already' | 'not-added'
  error?: string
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
  /** Only of a change not sent because its fields had changed since it was prepared, by the presser or to the same values. Added later. */
  overtaken?: PressOvertaken
}

/** What became of each field of a change overtaken since it was prepared, by label: nothing of the change itself was sent. */
export interface PressOvertaken {
  /** The presser's own later value is there. */
  mine: string[]
  /** The very value the change would have written is there already. */
  same: string[]
  /** Neither: still to be decided. Empty: nothing is left of the change. */
  left: string[]
}

export interface PressAnswer {
  outcome: PreparedPressOutcome
  slots: PressSlotResult[]
  /** Each 案 the press was asked to add, in the order asked (only when some were). Added later. */
  adopted?: PressProposalResult[]
}
