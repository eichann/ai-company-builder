/**
 * API contract of 「任せた仕事」 (shared/core/works.ts). The member's own session only (/api/companies/:companyId): no record
 * token and no run token reaches these — the AI proposes a work as the app's card in the chat, and the member's press
 * hands it over.
 *
 *   GET  /me/works?view=mine|check          the caller's works (mine: theirs, newest first; check: those they check)
 *   GET  /me/works/:workId                  one work: its requester or its checker (anyone else: the one 404)
 *   GET  /me/work-start?kind=&ref=         what may be handed over right now (`WorkStartAnswer`): the only places a screen offers
 *   POST /me/works { WorkInput, confirm? }  → 201 WorkView. `confirm: true` hands it over at once (the chat card's
 *                                           ［任せる］); else a draft for the member to confirm (a phone request)
 *   POST /me/work-withdraw { WorkInput with its ref }    ［やめる］ after a lost answer → the work that press made, or a dropped one
 *                                           in its place (the press, arriving late, makes nothing)
 *   POST /me/works/:workId/confirm { version, place? }   ［任せる］ on a draft: the requester, at the version shown;
 *                                           with `place: 'cloud'` also ［クラウドで始める］ on a waiting work kept for the PC only
 *   POST /me/works/:workId/drop { version }              ［やめる］ on a draft
 *   POST /me/works/:workId/stop                          ［止める］: the requester, from any unfinished state; never resumed
 *   (phone door) works.continue { workId, version, note }   ［続けて頼む］: the requester, while it waits for its check (付録F)
 */
import type { WorkStart, WorkCloudReason, WorkCloudWait, WorkKind, WorkRunPlace, WorkProgress, WorkRunner, WorkSource, WorkState } from '../core/works'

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
  /**
   * Why the cloud did not take it the last time it was offered (a waiting work, its requester only; null otherwise). A stable
   * code (`WORK_CLOUD_WAITS`): its words are `WORK_CLOUD_WAIT_WORDS`, already in `line`. Absent from servers before it.
   */
  cloudWait?: WorkCloudWait | null
  /** The plain one-liner (§3.1), as the reader should read it. */
  line: string
  /** The reader's own buttons. */
  can: {
    confirm: boolean; drop: boolean; stop: boolean
    /** ［クラウドで始める］: it is kept for the PC only, which starts nothing, and the cloud could take it. */
    toCloud: boolean
    /** ［続けて頼む］. */
    followUp: boolean
  }
  /** Which turn it is on: 1, then one more for each ［続けて頼む］ (クラウド実行 付録F). */
  turn: number
  /**
   * The turns so far, oldest first (the requester's only; empty for the checker and before any follow-up): the member's
   * follow-up (`request`, null for the first turn) and what a turn before the present one made (the present one's is `result`).
   */
  turns: WorkTurnView[]
  /** What the cloud made (クラウド実行): plain text for the requester and the checker, or null. */
  result: string | null
  version: number
  createdAt: string
  updatedAt: string
}

/** `GET /me/work-start`. `work`: the one this press (`ref`, the card's id) already made, or null. */
export interface WorkStartAnswer extends WorkStart {
  work: WorkView | null
}

export interface WorkTurnView {
  turn: number
  request: string | null
  result: string | null
}

export interface WorkListAnswer {
  works: WorkView[]
}
