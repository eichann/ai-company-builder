/**
 * とまりの数 (the とまり entrance design 2026-11-30 §8-3, piece T16; `notifications.md` "とまりの数"): the members'
 * PCs report a finished company day's counts, the admin reads per-metric day totals. Rules:
 * `shared/core/tomari-counts.ts`; contract `shared/types/tomari-counts.ts`; storage behind the handle's
 * `tomariCounts`.
 *
 * Invariants and what keeps each:
 * - **No text**: a report is parsed strictly (`parseTomariCountReport`): a day and fixed codes with whole numbers,
 *   nothing else (400, nothing written); the table's CHECK refuses a metric that is not code-shaped.
 * - **No per-person figure**: the figures have no member column; the read answers a figure only when
 *   `SMALL_GROUP_FLOOR` (5, `shared/core/small-group-floor.ts`) different members count in it, and a family of metrics that add up
 *   (`TOMARI_COUNT_FAMILIES`) only when all of its figures do, so a hidden part cannot be found by subtracting
 *   (`shownTomariFigures`) — a day with nothing shown is not there at all.
 * - **The reader is not among those counted**: an owner's or admin's report is taken and adds nothing
 *   (`counted: false`), so whoever reads the figures cannot subtract their own numbers from them.
 * - **One report per member and day**: the first is taken, a retry or a second PC adds nothing (`counted: false`),
 *   so `members` really is different members.
 * - **A shown figure never moves**: reports are taken only for `tomariReportDays` (yesterday back 3 days), the admin
 *   reads only `tomariShownDays` (before that), with the server's clock and the company's fixed time zone — the two
 *   windows never overlap, so two reads cannot be subtracted to find one late member's numbers.
 * - **The member's own, this company's**: the report names `member.userId` only; every call goes through
 *   `member.companyId`'s handle.
 * - **Off is nothing**: while the member's 「気づき」 is off (とまり comes with it) a report is refused, nothing written.
 * - **Owners and admins read**: anyone else 403 (design §8-3 「管理者には種類ごとの合計だけ」).
 */
import { companyNow } from '../../shared/core/calendar'
import { addDays } from '../../shared/core/business-days'
import { SMALL_GROUP_FLOOR } from '../../shared/core/small-group-floor'
import {
  parseTomariCountReport, shownTomariFigures, TOMARI_REPORTERS_KEPT_EXTRA_DAYS, tomariReportDays, tomariShownDays,
} from '../../shared/core/tomari-counts'
import type { TomariCountReportAnswer, TomariCountRow, TomariCountsAnswer } from '../../shared/types/tomari-counts'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { hasFullAccess, requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export const TOMARI_COUNTS_FORBIDDEN = 'Only owners and admins can see the tomari counts'
export const BAD_TOMARI_COUNTS = { error: 'とまりの数の形が正しくありません。', code: 'BAD_TOMARI_COUNTS' } as const
/**
 * The report's own condition, not とまり's (audit 12-17 M06): とまり itself is shown by the member's 「とまりを使う」 on their
 * PC (client/shared/tomari-gate.ts), which the server cannot see; its counts are taken only from a member whose
 * 「気づきを出す」 is on. The words say that, never that とまり is off.
 */
export const TOMARI_COUNTS_NOT_TAKEN = { error: 'とまりの数は、「気づきを出す」がオンの人からだけ受け取ります。', code: 'TOMARI_COUNTS_NOT_TAKEN' } as const
export const TOMARI_COUNT_DAY_CLOSED = { error: 'この日のとまりの数は、もう受け付けていません。', code: 'TOMARI_COUNT_DAY_CLOSED' } as const

export interface TomariCountServiceDeps {
  companyData: CompanyDataSource
  clock: Clock
  /** Whether this member's counts are taken: their own switch 「気づき」 (services/work-switches.ts `isOn(…, 'insights')`). */
  countsTaken(companyId: string, userId: string): boolean
  timeZoneOf(companyId: string): string
}

export function createTomariCountService(deps: TomariCountServiceDeps) {
  const today = (companyId: string) => companyNow(deps.clock.nowMs(), deps.timeZoneOf(companyId)).slice(0, 10)

  return {
    /** POST …/me/tomari-counts { day, counts } — one finished company day's counts from the member's PC. */
    report(member: Member, body: unknown): Outcome<TomariCountReportAnswer> {
      const report = parseTomariCountReport(body)
      if (!report) return refuse('bad-request', BAD_TOMARI_COUNTS.error, { code: BAD_TOMARI_COUNTS.code })
      if (!deps.countsTaken(member.companyId, member.userId)) return refuse('conflict', TOMARI_COUNTS_NOT_TAKEN.error, { code: TOMARI_COUNTS_NOT_TAKEN.code })
      const open = tomariReportDays(today(member.companyId))
      if (report.day < open.from || report.day > open.to) {
        return refuse('conflict', TOMARI_COUNT_DAY_CLOSED.error, { code: TOMARI_COUNT_DAY_CLOSED.code })
      }
      // Whoever may read the figures adds nothing to them (they could subtract their own); nothing is written.
      if (hasFullAccess(member.role)) return ok({ counted: false })
      const keepFrom = addDays(open.from, -TOMARI_REPORTERS_KEPT_EXTRA_DAYS)
      const counted = deps.companyData.forCompany(member.companyId).tomariCounts.report(member.userId, report.day, report.counts, keepFrom)
      return ok({ counted })
    },

    /**
     * GET …/tomari-counts — owners and admins: the shown days' figures, each only from 5 members. Never who, never one
     * member's number; a day without any figure from 5 members is left out.
     */
    counts(member: Member): Outcome<TomariCountsAnswer> {
      const allowed = requireFullAccess(member, TOMARI_COUNTS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const { from, to } = tomariShownDays(today(member.companyId))
      const byDay = new Map<string, Array<{ metric: string; count: number; members: number }>>()
      for (const r of deps.companyData.forCompany(member.companyId).tomariCounts.dailyCounts(from, to)) {
        byDay.set(r.day, [...(byDay.get(r.day) ?? []), r])
      }
      const rows: TomariCountRow[] = []
      for (const [day, figures] of byDay) {
        const shown = shownTomariFigures(figures)
        if (shown.reported !== null || Object.keys(shown.counts).length > 0) rows.push({ day, ...shown })
      }
      return ok({ from, to, minMembers: SMALL_GROUP_FLOOR, rows })
    },
  }
}

export type TomariCountService = ReturnType<typeof createTomariCountService>
