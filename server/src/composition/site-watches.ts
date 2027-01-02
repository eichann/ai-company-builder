/** 見守り's wiring (services/site-watches.ts). Part of the composition root. It is handed no sender of any kind. */
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import type { NotificationRow } from '../ports/notifications'
import type { CompositionShared } from './shared'
import type { Member } from '../services/access'
import { createSiteWatches } from '../services/site-watches'
import { logError, logId } from '../lib/error-log'

export interface SiteWatchesWiringDeps {
  shared: CompositionShared
  memberOf: (companyId: string, userId: string) => Member | null
  /** Whether the member reads the record whole now. */
  reads: (member: Member, recordId: string) => boolean
  /** Tells the member's apps, and outside ACB, of notices written a moment ago. */
  noticesWritten: (companyId: string, rows: NotificationRow[]) => void
}

export function wireSiteWatches(deps: SiteWatchesWiringDeps) {
  const { companyData, transactions, clock, ids } = deps.shared
  return createSiteWatches({
    companyData, transactions, clock, ids,
    isMember: (companyId, userId) => deps.memberOf(companyId, userId) !== null,
    recordNow(companyId, userId, recordId) {
      const member = deps.memberOf(companyId, userId)
      if (member === null) return 'gone'
      const { records } = companyData.forCompany(companyId)
      // Records turned off: it cannot be told now, and nothing is ended.
      if (!records.settings().enabled) return 'unsure'
      const [row] = records.byIds([recordId])
      return row && row.removedAt === null && deps.reads(member, recordId) ? 'read' : 'gone'
    },
    // No per-company zone yet: the one place a setting would replace.
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    tell(companyId, userId, key) {
      const row: NotificationRow = {
        id: ids.newId(), userId, kind: 'site_watch', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: key, createdAt: clock.now(), readAt: null,
      }
      if (companyData.forCompany(companyId).notifications.insert([row]).length === 0) return undefined
      // After the transaction it was written in; one that was taken back has no words then.
      setImmediate(() => {
        try { deps.noticesWritten(companyId, [row]) } catch (err) { logError('site-watches', 'a notice was not passed on', err, { company: logId(companyId) }) }
      })
      return undefined
    },
  })
}
