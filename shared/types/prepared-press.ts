/**
 * 「確かめて1回押す」: what an AI run prepared, and its one press (server/src/services/prepared-press.ts, rules
 * shared/core/prepared-press.ts). The run's own person only, with their session (an AI's token reaches no such route).
 *
 *   GET  /ai-runs/:runId/prepared         → { prepared: PreparedSetView }
 *   POST /ai-runs/:runId/prepared/press   { items: [{ id, hash, attachmentsShown?, awaitReply? }] } → { press: PressAnswer }
 *
 * The items are exactly the set's (every request and mail the run made or reused), each with the hash the card showed;
 * any other list, or a hash not the newest, starts nothing (`changed`). Fields are only ever added: an older app
 * ignores what it does not know.
 */
import type { PressOutcome } from '../core/prepared-press'
import type { SendState } from '../core/send-outcome'

export interface PreparedItemView {
  kind: 'approval' | 'mail'
  id: string
  /** The fixed content's hash the press must carry back (an approval's, a draft's newest version's). */
  hash: string
  /** Its state now: an approval's (pending, approved, …) or a mail's (draft, sent, unknown, discarded). */
  state: string
  /** An approval the viewer approves themselves (false: it waits for someone else and does not hold the mail). */
  mine: boolean
}

export interface PreparedSetView {
  runId: string
  /**
   * `ready` — the run finished and every item is readable: it may be pressed.
   * `preparing` — the run is still working. `stopped` — the run stopped before it finished (a person looks first).
   * `incomplete` — what one of its steps made is not known: ask the AI to prepare again.
   */
  readiness: 'ready' | 'preparing' | 'stopped' | 'incomplete'
  items: PreparedItemView[]
}

export interface PressItemResult {
  kind: 'approval' | 'mail'
  id: string
  /** 送れた / 送れていない / 分からない as recorded; null for an approval left to someone else, or a mail not tried. */
  send: SendState | null
  /** The refusal's code when it was refused (CONTENT_CHANGED, NOT_PENDING, a mail's own codes…), else null. */
  code: string | null
}

export interface PressAnswer {
  outcome: PressOutcome
  items: PressItemResult[]
}
