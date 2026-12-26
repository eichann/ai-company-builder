/**
 * An outside service that does not accept its connector's key (a 401): kept until the same key is accepted, so the
 * admin console stops saying 「動いています」 and the owners / admins are told once. A call is never held back for it —
 * the next one that goes through is what ends it — so it is not a `PluginProblem`.
 *
 * A refusal is of one key **value** (`keyStamp`): a key replaced or chosen anew is not the refused one, and an answer to
 * the old value that comes late neither marks nor clears the new one. A busy service, a 5xx or a lost connection says
 * nothing about the key, so only a 401 marks and only a 2xx clears (plugin-connector.ts `attempts`).
 */
import { hasFullAccess, type Member } from '../access'
import { companyNow } from '../../../shared/core/calendar'
import type { NotificationKind } from '../../../shared/types/notifications'
import { logError, logId } from '../../lib/error-log'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { MembershipRepository } from '../../ports/memberships'
import type { PluginInstallRow } from '../../ports/plugins'
import type { Transactions } from '../../ports/transactions'

const KIND: NotificationKind = 'connection_broken'

export interface PluginKeyRefusalDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  memberships: Pick<MembershipRepository, 'listByCompany'>
  /** Which value a company key holds now (never the value), or null: no such key. */
  keyStamp: (companyId: string, keyId: string) => string | null
  timeZoneOf: (companyId: string) => string
  /** The push signal to those told. */
  noticesChanged: (companyId: string, userIds: string[]) => void
}

export function createPluginKeyRefusals(deps: PluginKeyRefusalDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).plugins

  /** Is the key this connector uses now, at the value it has now, the refused one? */
  function standing(companyId: string, connector: Pick<PluginInstallRow, 'pluginId' | 'keyId'>): boolean {
    const refused = repo(companyId).keyRefusal(connector.pluginId)
    return refused !== null && connector.keyId !== null && refused === deps.keyStamp(companyId, connector.keyId)
  }

  return {
    standing,

    /** What an answer said of the key it was sent with. Never fails the call it answers. */
    answered(companyId: string, connectorId: string, stamp: string, accepted: boolean): void {
      try {
        const plugins = repo(companyId)
        const before = plugins.keyRefusal(connectorId)
        if (accepted) {
          if (before === stamp) plugins.setKeyRefusal(connectorId, null)
          return
        }
        if (before === stamp) return
        // An answer to a value replaced meanwhile says nothing of the one in use.
        const install = plugins.install(connectorId)
        if (!install?.keyId || deps.keyStamp(companyId, install.keyId) !== stamp) return
        const nowMs = deps.clock.nowMs()
        const at = new Date(nowMs).toISOString()
        // One a day at most, whatever the service answers in between.
        const key = `${KIND}:${connectorId}:${companyNow(nowMs, deps.timeZoneOf(companyId)).slice(0, 10)}`
        const rows = deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role)).map(m => ({
          id: deps.ids.newId(), userId: m.user_id, kind: KIND, recordId: '', recordVersion: 0, action: '',
          actorId: null, actorKind: null, dedupeKey: key, createdAt: at, readAt: null,
        }))
        const written = deps.transactions.run(() => {
          plugins.setKeyRefusal(connectorId, { stamp, at })
          return new Set(deps.companyData.forCompany(companyId).notifications.insert(rows))
        })
        const told = rows.filter(r => written.has(r.id)).map(r => r.userId)
        if (told.length > 0) deps.noticesChanged(companyId, told)
      } catch (err) {
        logError('plugin-key', 'what a service said of its key could not be kept', err, { company: logId(companyId) })
      }
    },

    /** `connection_broken` for the reader now: the connector it tells of, or null (accepted since, turned off, not an owner / admin). */
    noticeOf(member: Member, dedupeKey: string | null): string | null {
      const connectorId = (dedupeKey ?? '').split(':')[1]
      if (!connectorId || !hasFullAccess(member.role)) return null
      const install = repo(member.companyId).install(connectorId)
      return install?.enabled && standing(member.companyId, install) ? connectorId : null
    },
  }
}

export type PluginKeyRefusals = ReturnType<typeof createPluginKeyRefusals>
