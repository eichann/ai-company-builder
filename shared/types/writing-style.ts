/**
 * API contract of 「返事の下書きを、わたしの書き方に合わせる」 (shared/core/writing-style.ts). The server keeps
 * nothing: it hands a member their own newest sent messages, read now with their own permission, so their PC
 * makes and keeps the summary.
 *
 *   GET /api/companies/:companyId/me/writing-sources                         (session) → WritingSourcesView
 *   GET /api/companies/:companyId/me/writing-sources/:connectorId/samples    (session) → WritingSamplesView
 *     404 WRITING_SOURCE_NOT_FOUND (not a connector serving a role with the capability now),
 *     409 WRITING_SOURCE_NOT_READABLE (no permission / reading turned off), 503 WRITING_SOURCE_UNAVAILABLE
 *   GET /api/companies/:companyId/me/writing-sources/:connectorId/history?after=YYYY-MM-DD&page=N
 *                                                                            (session) → WritingHistoryPage
 *     the member's own messages of the last 3 months, one page (only a connector whose `history` is `on`);
 *     the same 404 / 409 / 503, 409 WRITING_HISTORY_OFF (only the history's permission is missing or off: read the
 *     newest as before), 429 WRITING_SOURCE_BUSY { retryAfterSeconds }, 400 WRITING_HISTORY_BAD
 *   PUT /api/companies/:companyId/me/writing-history { on }                   (session) → WritingSourcesView
 *     the member's history permission of every connector on / off, for their account (owner decision D7)
 *
 * A thread read for a reply (`ThreadView.writing`, shared/types/threads.ts) names which summary fits it.
 */
import type { WritingAudience, WritingSample } from '../core/writing-style'

export interface WritingSourceView {
  /** The connector's id (opaque to the core: the key a summary is kept under). */
  connectorId: string
  /** Its name as people know it. */
  label: string
  /** The member's own permission reads their sent messages now (else nothing is offered for it). */
  readable: boolean
  /**
   * The connector can also read the member's own messages of the last months (additive; absent: it cannot, or an
   * older server): `on` read them, `off` the member turned it off, `not-granted` a permission would have to be added.
   */
  history?: 'on' | 'off' | 'not-granted'
}

export interface WritingSourcesView {
  sources: WritingSourceView[]
}

export interface WritingSamplesView {
  connectorId: string
  /** Newest first, at most `WRITING_SAMPLES_MAX`. */
  samples: WritingSample[]
}

/** One page of the member's own messages (newest first; `place` an opaque key per conversation). */
export interface WritingHistoryPage {
  connectorId: string
  samples: WritingSample[]
  /** The next page to ask for, or null when this was the last one read. */
  next: number | null
  /** How many the connector found in all (null: not said). */
  total: number | null
}

/** Which summary fits a reply into a thread: the connector it goes through and whom it goes to. */
export interface WritingStyleKey {
  connectorId: string
  audience: WritingAudience
}
