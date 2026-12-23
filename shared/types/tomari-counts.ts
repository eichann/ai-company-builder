/**
 * Wire shapes of とまりの数 (the とまり entrance design 2026-11-30 §8-3, piece T16; server only — the app's sending is
 * T12). The rules are `shared/core/tomari-counts.ts`.
 *
 *   POST /api/companies/:id/me/tomari-counts   { day, counts } → TomariCountReportAnswer
 *       Session only, the member's own. 400 `BAD_TOMARI_COUNTS` a body that is not exactly a day and fixed codes with
 *       whole numbers (nothing written); 409 `TOMARI_COUNTS_NOT_TAKEN` while the member's 「気づき」 is off (the report's own condition: とまり itself has its own switch on the PC); 409
 *       `TOMARI_COUNT_DAY_CLOSED` a day outside the report window (today, the future, or more than 3 days ago).
 *   GET  /api/companies/:id/tomari-counts                    → TomariCountsAnswer (owners and admins; 403 otherwise)
 *
 * Additive from here on: released apps will send and read these.
 */
import type { TomariCountMetric } from '../core/tomari-counts'

export type { TomariCountMetric }

export interface TomariCountReportAnswer {
  /**
   * False: nothing was added — this member's report for the day was already taken (a retry, or another PC), or the
   * sender is an owner or admin (who reads the figures and so is never counted in them).
   */
  counted: boolean
}

/** One company day's figures, for the admin. Never who, never one member's number. */
export interface TomariCountRow {
  /** Company day, `YYYY-MM-DD`. */
  day: string
  /** Members who sent a report that day; null when fewer than `minMembers` (or none). */
  reported: number | null
  /**
   * Only the metrics whose figure comes from at least `minMembers` members — of a family of metrics that add up, only
   * when all of its figures do (`TOMARI_COUNT_FAMILIES`). A metric left out is fewer, hidden with its family, or none.
   */
  counts: Partial<Record<TomariCountMetric, number>>
}

export interface TomariCountsAnswer {
  /** The company days covered, inclusive: days no report can change any more. */
  from: string
  to: string
  /** A figure from fewer members than this is not answered (5). */
  minMembers: number
  /** By day; a day without any figure from `minMembers` members is left out. */
  rows: TomariCountRow[]
}
