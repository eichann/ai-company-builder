/**
 * API contract of 「任せた仕事」 (shared/core/works.ts). The member's own session only (/api/companies/:companyId): no record
 * token and no run token reaches these — the AI proposes a work as the app's card in the chat, and the member's press
 * hands it over.
 *
 *   GET  /me/works?view=mine|check          the caller's works (mine: theirs, newest first; check: those they check)
 *   GET  /me/works/:workId                  one work: its requester or its checker (anyone else: the one 404)
 *   POST /me/works { WorkInput, confirm? }  → 201 WorkView. `confirm: true` hands it over at once (the chat card's
 *                                           ［任せる］); else a draft for the member to confirm (a phone request)
 *   POST /me/works/:workId/confirm { version, place? }   ［任せる］ on a draft: the requester, at the version shown
 *   POST /me/works/:workId/drop { version }              ［やめる］ on a draft
 *   POST /me/works/:workId/stop                          ［止める］: the requester, from any unfinished state; never resumed
 *   (phone door) works.continue { workId, version, note }   ［続けて頼む］: the requester, while it waits for its check (付録F)
 */
import type { WorkCloudReason, WorkKind, WorkRunPlace, WorkProgress, WorkRunner, WorkSource, WorkState } from '../core/works'

export interface WorkView {
  id: string
  title: string
  goal: string
  /** The folders it may read — shown to its requester only, and only those they still read (`inputsHidden` counts the rest). */
  inputs: string[]
  inputsHidden: number
  doneWhen: string
  due: string | null
  requesterId: string
  checkerId: string
  place: WorkRunPlace
  kind: WorkKind
  source: WorkSource
  /** The conversation it was cut out of (the requester only; null for the checker and for a phone request). */
  conversationId: string | null
  state: WorkState
  runner: WorkRunner | null
  progress: WorkProgress | null
  /** Why the cloud cannot take it now (null: it can). */
  cloud: WorkCloudReason | null
  /** The plain one-liner (§3.1), as the reader should read it. */
  line: string
  /** The reader's own buttons. */
  can: { confirm: boolean; drop: boolean; stop: boolean; followUp: boolean }
  /** Which turn it is on: 1, then one more for each ［続けて頼む］ (クラウド実行 付録F). */
  turn: number
  /**
   * The turns so far, oldest first (the requester's only; empty for the checker and before any follow-up): the member's
   * follow-up (`request`, null for the first turn) and what each turn made. `note`: the one line when the AI read everything
   * again rather than carrying the conversation on (`WORK_FRESH_WORDS`), else null.
   */
  turns: WorkTurnView[]
  /** What the cloud made (クラウド実行): plain text for the requester and the checker, or null. */
  result: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export interface WorkTurnView {
  turn: number
  request: string | null
  result: string | null
  answeredAt: string | null
  note: string | null
}

export interface WorkListAnswer {
  works: WorkView[]
}
