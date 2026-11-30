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
 *   `TOMARI_COUNTS_MIN_MEMBERS` (5) different members count in it — a day with none such is not there at all.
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
import {
  isTomariCountMetric, parseTomariCountReport, TOMARI_COUNTS_MIN_MEMBERS, TOMARI_REPORTED, tomariReportDays, tomariShownDays,
} from '../../shared/core/tomari-counts'
import type { TomariCountReportAnswer, TomariCountRow, TomariCountsAnswer } from '../../shared/types/tomari-counts'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'

export const TOMARI_COUNTS_FORBIDDEN = 'Only owners and admins can see the tomari counts'
export const BAD_TOMARI_COUNTS = { error: 'とまりの数の形が正しくありません。', code: 'BAD_TOMARI_COUNTS' } as const
export const TOMARI_OFF = { error: 'とまりはいまオフになっています。設定で「気づきを出す」をオンにすると使えます。', code: 'TOMARI_OFF' } as const
export const TOMARI_COUNT_DAY_CLOSED = { error: 'この日のとまりの数は、もう受け付けていません。', code: 'TOMARI_COUNT_DAY_CLOSED' } as const

export interface TomariCountServiceDeps {
  companyData: CompanyDataSource
  clock: Clock
  /** The member's own switch 「気づき」 (services/work-switches.ts `isOn(…, 'insights')`): とまり comes with it. */
  tomariOn(companyId: string, userId: string): boolean
  timeZoneOf(companyId: string): string
}

export function createTomariCountService(deps: TomariCountServiceDeps) {
  const today = (companyId: string) => companyNow(deps.clock.nowMs(), deps.timeZoneOf(companyId)).slice(0, 10)

  return {
    /** POST …/me/tomari-counts { day, counts } — one finished company day's counts from the member's PC. */
    report(member: Member, body: unknown): Outcome<TomariCountReportAnswer> {
      const report = parseTomariCountReport(body)
      if (!report) return refuse('bad-request', BAD_TOMARI_COUNTS.error, { code: BAD_TOMARI_COUNTS.code })
      if (!deps.tomariOn(member.companyId, member.userId)) return refuse('conflict', TOMARI_OFF.error, { code: TOMARI_OFF.code })
      const open = tomariReportDays(today(member.companyId))
      if (report.day < open.from || report.day > open.to) {
        return refuse('conflict', TOMARI_COUNT_DAY_CLOSED.error, { code: TOMARI_COUNT_DAY_CLOSED.code })
      }
      const counted = deps.companyData.forCompany(member.companyId).tomariCounts.report(member.userId, report.day, report.counts, open.from)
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
      const rows = new Map<string, TomariCountRow>()
      for (const r of deps.companyData.forCompany(member.companyId).tomariCounts.dailyCounts(from, to)) {
        if (r.members < TOMARI_COUNTS_MIN_MEMBERS) continue
        if (r.metric !== TOMARI_REPORTED && !isTomariCountMetric(r.metric)) continue
        const row = rows.get(r.day) ?? { day: r.day, reported: null, counts: {} }
        if (r.metric === TOMARI_REPORTED) row.reported = r.count
        else if (isTomariCountMetric(r.metric)) row.counts[r.metric] = r.count
        rows.set(r.day, row)
      }
      return ok({ from, to, minMembers: TOMARI_COUNTS_MIN_MEMBERS, rows: [...rows.values()] })
    },
  }
}

export type TomariCountService = ReturnType<typeof createTomariCountService>
