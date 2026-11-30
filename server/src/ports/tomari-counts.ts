/**
 * とまりの数 (the とまり entrance design §8-3, T16), behind the company handle (`tomariCounts`): every method is limited
 * to the handle's company. The figures name no member; only `report` takes one, to count each member once a day.
 */
import type { TomariCountMetric } from '../../shared/core/tomari-counts'

/** One company day's figure of one metric (`tomari_daily_counts`): no member in it, only how many count in it. */
export interface TomariDailyCountRow {
  day: string
  /** A metric code, or `reported`. */
  metric: string
  count: number
  /** Different members in this figure (the admin's read answers it only from 5 up). */
  members: number
}

export interface TomariCountRepository {
  /**
   * Take one member's report for a company `day`, in one transaction: first forget who reported for days before
   * `keepFrom` (well before the report window, so a clock stepped back cannot reopen a day), then — only when this member has not reported for `day` yet — add
   * each count (above 0) to its figure with the member counted once, and the member to `reported`. False: already
   * reported; nothing written.
   */
  report(userId: string, day: string, counts: ReadonlyArray<{ metric: TomariCountMetric; count: number }>, keepFrom: string): boolean
  /** The company's figures of the days `from` … `to` (inclusive), by day then metric. No member named. */
  dailyCounts(from: string, to: string): TomariDailyCountRow[]
}
