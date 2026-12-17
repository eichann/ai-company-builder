/**
 * Wire shapes of 気づき, the watch (orchestrator design 2026-11-28 §3-8; stage 0 PR 0-2: server only, no
 * screen yet). Session only, the member's own; a record token or a run token is never one (401).
 * The rules are `shared/core/insights.ts`, the words `shared/core/insight-words.ts`.
 *
 *   GET  /api/companies/:id/me/insights?tuning=<JSON>   → InsightsAnswer (writes nothing)
 *   POST /api/companies/:id/me/insights-review { tuning? } → InsightsAnswer (the review: puts the new ones at the head)
 *       `tuning`: the member's own `InsightTuningInput` from their app (never stored here); 400 `BAD_INSIGHT_TUNING`
 *       when `readInsightTuning` refuses it (out of bounds, unknown keys).
 *   POST /api/companies/:id/me/insights/:key/snooze    { until: 'tomorrow' | 'next_week' } → InsightMarkAnswer
 *   POST /api/companies/:id/me/insights/:key/dismiss   { reason?: InsightDismissReason }   → InsightMarkAnswer
 *   POST /api/companies/:id/me/insights/:key/checked   (no body)                           → InsightMarkAnswer
 *       確認した: put away as 要らない is, no reason, counted apart (`INSIGHT_CHECKED_REASON`)
 *   POST /api/companies/:id/me/insights/:key/acted     { action: InsightActedAction }      → InsightMarkAnswer
 *   POST /api/companies/:id/me/insights-mute           { kind, on }                        → InsightMuteAnswer
 *       400 a bad body or key; 404 `INSIGHT_NOT_FOUND` a key whose record the member does not read
 *       (another company's, someone's owner-only record, a missing one: one answer); 409 `INSIGHTS_OFF`
 *       while the member's switch 「気づき」 is off.
 *   GET  /api/companies/:id/insight-counts                → InsightCountsAnswer (owners and admins; 403 otherwise)
 *
 * Additive from here on: released apps will read these.
 */
import type { Insight, InsightActedAction, InsightCoverage, InsightDismissReason, InsightKind, InsightSnooze } from '../core/insights'
import type { InsightWords } from '../core/insight-words'

export type { InsightActedAction, InsightCoverage, InsightDismissReason, InsightKind, InsightSnooze }

/** One insight as the panel shows it. */
export interface InsightItem extends Insight {
  /** Among the head's cards (else under 「ほかに N 件」). */
  head: boolean
  /** The card's two lines, built now with the title and names the member reads. */
  words: InsightWords
}

export interface InsightsAnswer {
  /**
   * The watch runs for this member now: their switch 「気づき」 is on and the company keeps records.
   * False → everything else is empty (nothing was read).
   */
  available: boolean
  /** Company time `YYYY-MM-DDTHH:MM` of the check ('' when not available). */
  checkedAt: string
  /** Why the list may be short (`INSIGHT_COVERAGE_WORDS`): empty = everything was looked at. */
  coverage: InsightCoverage[]
  /** What the panel shows now, in order. */
  items: InsightItem[]
  /** Insights found but waiting for the next review (見直し) to be added. */
  pending: number
  /**
   * The review (見直し, `POST …/insights-review`): `due` — one is due now (a GET only says so; its additions are in
   * `pending`); `fresh` — put at the head by this review; `desktop` — a Mac notification may be shown for them.
   */
  review: { due: boolean; fresh: string[]; desktop: boolean }
  /** Kinds the member turned off (「この種類は出さない」). */
  mutedKinds: InsightKind[]
  /**
   * The kinds this read looked for (the member's tuning: those on). Additive: an older server answers none — the app
   * then reads the kinds on by default.
   */
  watching?: InsightKind[]
}

export interface InsightMarkAnswer {
  key: string
  state: 'snoozed' | 'dismissed' | 'acted'
  /** 後回し: when it comes back (ISO instant); null otherwise. */
  snoozeUntil: string | null
}

export interface InsightMuteAnswer {
  mutedKinds: InsightKind[]
}

/**
 * One company day's figures of one kind, for the admin (design §8, D9 「種類ごとの合計だけ」). Never who, never how
 * many members. Each figure on its own needs `minMembers` different members, else it is null — the same for none and
 * for 1–4; a day and kind with no figure from `minMembers` members is not in the answer at all.
 */
export interface InsightCountRow {
  /** Company day, `YYYY-MM-DD`. */
  day: string
  kind: InsightKind
  /** Put at the head by a review. */
  surfaced: number | null
  /** A card's button pressed (opened what it pointed to). */
  acted: number | null
  /** 後回し. */
  snoozed: number | null
  /** 要らない. */
  dismissed: number | null
  /** 確認した (seen and handled; not negative feedback). Additive: an older server answers none. */
  checked?: number | null
}

export interface InsightCountsAnswer {
  /** The company days covered, inclusive: days that are over (yesterday back). */
  from: string
  to: string
  /** A figure from fewer members than this is null; a day and kind with none is left out (5). */
  minMembers: number
  /** By day, then kind. */
  rows: InsightCountRow[]
}
