/**
 * An outside service that does not accept its connector's key (a 401): kept until the same key is accepted, so the
 * admin console stops saying 「動いています」 and the owners / admins are told once. A call is never held back for it —
 * the next one that goes through is what ends it — so it is not a `PluginProblem`.
 *
 * A refusal is of one key **value** (`keyStamp`): a key replaced or chosen anew is not the refused one, and an answer to
 * the old value that comes late neither marks nor clears the new one. A busy service, a 5xx or a lost connection says
 * nothing about the key, so only a 401 marks and only a 2xx clears (plugin-connector.ts `attempts`).
 */
import { companyNow } from '../../../shared/core/calendar'
import type { NotificationKind } from '../../../shared/types/notifications'
import { logError, logId } from '../../lib/error-log'
import type { Clock, IdGenerator } from '../../ports/clock'
import type { CompanyDataSource } from '../../ports/company-data'
import type { PluginInstallRow } from '../../ports/plugins'
import type { Transactions } from '../../ports/transactions'

const KIND: NotificationKind = 'connection_broken'

export interface PluginKeyRefusalDeps {
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  /** The members who can put a new key in (owners / admins): the ones told. */
  fullAccessIds: (companyId: string) => string[]
  /** Which value a company key holds now (never the value), or null: no such key. */
  keyStamp: (companyId: string, keyId: string) => string | null
  timeZoneOf: (companyId: string) => string
  /** The push signal to those told. */
  noticesChanged: (companyId: string, userIds: string[]) => void
}

export function createPluginKeyRefusals(deps: PluginKeyRefusalDeps) {
  const repo = (companyId: string) => deps.companyData.forCompany(companyId).plugins

  /** The refusal of the key this connector uses now, at the value it has now; null: not refused. */
  function refusalOf(companyId: string, connector: Pick<PluginInstallRow, 'pluginId' | 'keyId'>): { at: string } | null {
    const refused = repo(companyId).keyRefusal(connector.pluginId)
    return refused !== null && connector.keyId !== null && refused.stamp === deps.keyStamp(companyId, connector.keyId) ? refused : null
  }

  /** The notice of a refusal that began then: one a day at most, whatever the service answers in between. */
  const noticeKey = (companyId: string, connectorId: string, at: string): string =>
    `${KIND}:${connectorId}:${companyNow(Date.parse(at), deps.timeZoneOf(companyId)).slice(0, 10)}`

  return {
    standing: (companyId: string, connector: Pick<PluginInstallRow, 'pluginId' | 'keyId'>): boolean => refusalOf(companyId, connector) !== null,

    /** What an answer said of the key it was sent with. Never fails the call it answers. */
    answered(companyId: string, connectorId: string, stamp: string, accepted: boolean): void {
      try {
        const plugins = repo(companyId)
        const before = plugins.keyRefusal(connectorId)?.stamp ?? null
        if (accepted) {
          if (before === stamp) plugins.setKeyRefusal(connectorId, null)
          return
        }
        if (before === stamp) return
        // An answer to a value replaced meanwhile says nothing of the one in use.
        const install = plugins.install(connectorId)
        if (!install?.keyId || deps.keyStamp(companyId, install.keyId) !== stamp) return
        const at = new Date(deps.clock.nowMs()).toISOString()
        const key = noticeKey(companyId, connectorId, at)
        const rows = deps.fullAccessIds(companyId).map(userId => ({
          id: deps.ids.newId(), userId, kind: KIND, recordId: '', recordVersion: 0, action: '',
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

    /**
     * `connection_broken` for the reader now: the connector it tells of, or null (accepted since, refused anew on a later
     * day — that day's notice tells of it —, turned off, not an owner / admin).
     */
    noticeOf(member: { companyId: string; userId: string }, dedupeKey: string | null): string | null {
      const connectorId = (dedupeKey ?? '').split(':')[1]
      if (!connectorId || !deps.fullAccessIds(member.companyId).includes(member.userId)) return null
      const install = repo(member.companyId).install(connectorId)
      const refused = install?.enabled ? refusalOf(member.companyId, install) : null
      return refused && noticeKey(member.companyId, connectorId, refused.at) === dedupeKey ? connectorId : null
    },
  }
}

export type PluginKeyRefusals = ReturnType<typeof createPluginKeyRefusals>
