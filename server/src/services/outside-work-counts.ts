/**
 * The outcome counts of outside works (outside-works.md "The outcome counts"; design memo 2026-12-03): how the
 * event-started works made on each company day ended, as they stand now, per kind of work. Read only; owners / admins.
 * Never a person, a subject or a body — and not under the small-group floor (owner decision 2026-12-03): an owner /
 * admin already sees each work with its responsible member in 「外から届く知らせ」, so a count adds nothing about a person.
 * The words are `shared/core/outside-work-outcomes.ts`'s; this only reads the rows and adds them up.
 */
import { outsideWorkOutcome } from '../../shared/core/outside-work-outcomes'
import { DEFAULT_COMPANY_TIME_ZONE, companyNow, companyTimeMs } from '../../shared/core/calendar'
import { OUTSIDE_WORK_DAILY_CAP_MAX } from '../../shared/core/ai-runs'
import type { OutsideWorkCountsView, OutsideWorkOutcomeCounts } from '../../shared/types/outside-works'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import { hasFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import type { PluginService } from './plugins'

export const COUNT_DAYS_DEFAULT = 14
export const COUNT_DAYS_MAX = 31

export interface OutsideWorkCountsDeps {
  companyData: CompanyDataSource
  clock: Clock
  plugins: Pick<PluginService, 'active'>
}

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined)
const DAY_MS = 86_400_000

function add(counts: OutsideWorkOutcomeCounts, outcome: string, reason: string): void {
  const byReason = counts[outcome] ?? (counts[outcome] = {})
  byReason[reason] = (byReason[reason] ?? 0) + 1
}

export function createOutsideWorkCounts(deps: OutsideWorkCountsDeps) {
  const { companyData, clock, plugins } = deps

  return {
    /** GET …/outside-work-counts?days= — owners / admins. */
    async counts(member: Member, daysParam: string | undefined): Promise<Outcome<OutsideWorkCountsView>> {
      if (!hasFullAccess(member.role)) return refuse('forbidden', '外から届いた仕事の数を見るのは、持ち主と管理者だけです')
      const days = daysParam === undefined ? COUNT_DAYS_DEFAULT : /^\d{1,2}$/.test(daysParam) ? Number(daysParam) : NaN
      if (!Number.isInteger(days) || days < 1 || days > COUNT_DAYS_MAX) return refuse('bad-request', `days は 1〜${COUNT_DAYS_MAX} の整数です`)
      // The company days, oldest first: today and the days before it.
      const today = companyNow(clock.nowMs(), DEFAULT_COMPANY_TIME_ZONE).slice(0, 10)
      const todayStart = companyTimeMs(`${today}T00:00`, DEFAULT_COMPANY_TIME_ZONE)
      const dayList = Array.from({ length: days }, (_, i) => companyNow(todayStart - (days - 1 - i) * DAY_MS + DAY_MS / 2, DEFAULT_COMPANY_TIME_ZONE).slice(0, 10))
      const since = new Date(companyTimeMs(`${dayList[0]}T00:00`, DEFAULT_COMPANY_TIME_ZONE)).toISOString()
      const rows = companyData.forCompany(member.companyId).outsideWorks.outcomeFacts(since, days * OUTSIDE_WORK_DAILY_CAP_MAX)
      const kinds = new Map<string, OutsideWorkCountsView['kinds'][number] & { stopCodes: readonly string[] | null }>()
      for (const r of rows) {
        const key = `${r.pluginId}\u0000${r.work}`
        let kind = kinds.get(key)
        if (!kind) {
          // Its label and declared stop codes from the plugin as it runs now (a plugin not running: its name, no stop codes).
          const active = await plugins.active(member.companyId, r.pluginId)
          const declared = active.ok ? own(active.plugin.manifest.works, r.work) : undefined
          kind = { pluginId: r.pluginId, work: r.work, label: declared?.label ?? r.work, total: {}, byDay: {}, stopCodes: declared ? declared.stale.stop : null }
          kinds.set(key, kind)
        }
        const { outcome, reason } = outsideWorkOutcome(r, kind.stopCodes)
        const day = companyNow(Date.parse(r.createdAt), DEFAULT_COMPANY_TIME_ZONE).slice(0, 10)
        add(kind.total, outcome, reason)
        add(kind.byDay[day] ?? (kind.byDay[day] = {}), outcome, reason)
      }
      const out = [...kinds.values()].map(k => ({ pluginId: k.pluginId, work: k.work, label: k.label, total: k.total, byDay: k.byDay })).sort((a, b) => (a.pluginId + a.work < b.pluginId + b.work ? -1 : 1))
      return ok({ days: dayList, kinds: out })
    },
  }
}

export type OutsideWorkCounts = ReturnType<typeof createOutsideWorkCounts>
