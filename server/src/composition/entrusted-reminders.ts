/**
 * 任せた催促's wiring (services/mail/entrusted-reminders.ts). Part of the composition root; what is built later in
 * createServices is reached through closures, called only after construction.
 */
import { DEFAULT_COMPANY_TIME_ZONE } from '../../shared/core/calendar'
import type { LedgerValue } from '../../shared/core/record-ledger'
import type { MembershipRepository } from '../ports/memberships'
import type { NotificationRow } from '../ports/notifications'
import type { CoreConnectorsWiring } from './connectors'
import type { CompositionShared } from './shared'
import type { Member } from '../services/access'
import { createEntrustedReminders } from '../services/mail'
import { currentTypes } from '../services/record-index'
import { logError, logId } from '../lib/error-log'

export interface EntrustedRemindersWiringDeps {
  shared: CompositionShared
  memberships: Pick<MembershipRepository, 'listByCompany'>
  /** access.ts's own: null when they are not in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  /** The record as the member reads it now, whole, by the one rule of who does; null: not theirs to read, or only in part. */
  recordOf: (member: Member, recordId: string) => { type: string; fields: Readonly<Record<string, LedgerValue>> } | null
  /** The core role チャットに返す (connector-roles.md). */
  chat: CoreConnectorsWiring['roleProviders']['chatSender']
  /** ACB is told when someone writes to this member there, and takes it in (`onSignal` tells `heard`). */
  chatHeard: (companyId: string, userId: string) => 'yes' | 'no' | 'unsure'
  /** The company lets ACB take in what its members are sent. */
  receivingAllowed: (companyId: string) => boolean
  holidaysOf: (companyId: string) => string[]
  /** Tells the member's apps, and outside ACB, of notices written a moment ago. */
  noticesWritten: (companyId: string, rows: NotificationRow[]) => void
}

export function wireEntrustedReminders(deps: EntrustedRemindersWiringDeps) {
  const { companyData, transactions, clock, ids, accounts } = deps.shared
  const membersOf = (companyId: string) => {
    const userIds = deps.memberships.listByCompany(companyId).map(m => m.user_id)
    const people = accounts.byIds(userIds)
    return userIds.map(userId => ({ userId, name: people.get(userId)?.name ?? null }))
  }

  return createEntrustedReminders({
    companyData, transactions, clock, ids,
    members: membersOf,
    readRecord(companyId, userId, recordId) {
      const member = deps.memberOf(companyId, userId)
      if (member === null) return { is: 'gone' }
      const { records } = companyData.forCompany(companyId)
      // Records turned off: it cannot be told now, and nothing goes out meanwhile.
      if (!records.settings().enabled) return { is: 'unsure' }
      const [row] = records.byIds([recordId])
      const record = !row || row.removedAt !== null ? null : deps.recordOf(member, recordId)
      if (!record) return { is: 'gone' }
      const declared = currentTypes(records).get(record.type)?.definition.fields
      if (!declared) return { is: 'unsure' }
      // `onlyOne`: no type says so yet, so every reminder needs the page to name whose turn it is.
      return { is: 'read', fields: Object.fromEntries(Object.keys(declared).map(name => [name, record.fields[name] ?? null])), onlyOne: false }
    },
    // Records turned off: nothing is taken in meanwhile, and nothing goes out either; it is not the member's choice.
    hears: (companyId, userId) => (!deps.receivingAllowed(companyId) ? 'off' : !companyData.forCompany(companyId).records.settings().enabled ? 'unsure' : deps.chatHeard(companyId, userId)),
    // No per-company zone yet (calendar.md): the one place a setting would replace.
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    holidaysOf: deps.holidaysOf,
    sender: {
      async ready(companyId, userId) {
        const account = await deps.chat.replierAccount(companyId, userId)
        return account.ok ? 'ready' : account.reason === 'unavailable' ? 'unavailable' : 'not-allowed'
      },
      async destination(companyId, from, to) {
        // Whom: a member's id alone; the address asked about is ACB's own record of them.
        const email = deps.memberOf(companyId, to) === null ? null : accounts.byIds([to]).get(to)?.email
        if (!email) return { is: 'none' }
        const found = await deps.chat.findPerson(companyId, from, email)
        return found.ok ? { is: 'found', destination: found.person } : { is: found.reason === 'not-found' ? 'none' : 'unsure' }
      },
      async send(companyId, from, message, options) {
        const r = await deps.chat.reply(companyId, from, message, options)
        return r.ok ? { ok: true, ref: r.channelId ?? null } : { ok: false, kind: r.kind, reason: r.reason }
      },
    },
    tell(companyId, userId, { key }) {
      const row: NotificationRow = {
        id: ids.newId(), userId, kind: 'entrusted_reminder', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: key, createdAt: clock.now(), readAt: null,
      }
      if (companyData.forCompany(companyId).notifications.insert([row]).length === 0) return undefined
      // After the transaction it was written in; one that was taken back has no words then (`noticeText`).
      setImmediate(() => {
        try { deps.noticesWritten(companyId, [row]) } catch (err) { logError('entrusted-reminders', 'a notice was not passed on', err, { company: logId(companyId) }) }
      })
      return undefined
    },
  })
}
