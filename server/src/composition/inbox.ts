/**
 * Lane B (the inbox: messages that came in) wiring: the services this lane
 * adds, built here so the lane does not edit the shared body of
 * src/composition.ts (.claude/rules/server.md "Lane markers"). createServices
 * calls this once and spreads what it returns into the services. Like
 * composition.ts, this module may import adapters.
 *
 * Add what the lane needs to InboxLaneDeps and pass it at this lane's one call
 * line in composition.ts.
 */
import type Database from 'better-sqlite3'
import { createReplyContextService } from '../services/mail'
import type { ConnectedNotifier } from '../../shared/core/notification-senders'
import type { TaskSettings } from '../../shared/core/task-settings'
import type { AccountDirectory } from '../ports/accounts'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { InboxSource } from '../ports/inbox'
import type { MembershipRepository } from '../ports/memberships'
import type { Transactions } from '../ports/transactions'
import { createIdentityService } from '../services/identities'
import { createInboxService, type InboxDeps } from '../services/mail'
import { createAcbSends, sentByAcb, ACB_SEND_WINDOW_AFTER_MS, ACB_SEND_WINDOW_BEFORE_MS } from '../services/mail'
import type { IncomingMessage } from '../../shared/types/inbox'
import type { CoreConnectorsWiring } from './connectors'
import { createOperationsDoor, type OperationsDoorDeps } from '../services/operations'
import type { PluginShelf } from '../services/plugins'
import type { SlackSignal } from '../services/slack-events'
import type { RecordEngine, ServiceRecordWriter } from '../services/record-engine'
import { createContactThreads } from '../services/mail'
import { createReplySchedules } from '../services/mail'
import type { CalendarReader, CalendarWriter } from '../ports/calendar'
import type { ConcernedReading } from '../services/record-access'
import type { Role } from '../../shared/core/roles'

/** What 「連絡」1枚 asks of the record engine (built before this lane). */
export type ContactEngine = Pick<RecordEngine, 'actTogether' | 'undoTogether' | 'whoMay'>

export interface InboxLaneDeps {
  conn: Database.Database
  companyData: CompanyDataSource
  transactions: Transactions
  clock: Clock
  ids: IdGenerator
  accounts: AccountDirectory
  memberships: MembershipRepository
  /** The engine's service writer (records.md "Service writer"): the inbox writes interactions and reply requests. */
  serviceRecords: ServiceRecordWriter
  /** The engine's own actions and undo, all or none (「連絡」1枚, inbox.md "One contact"); called only after construction. */
  contactEngine: ContactEngine
  /** Who reads an approval request or a draft (services/record-access.ts `CONCERNED_TYPES`). */
  concerned: ConcernedReading
  roleOf: (companyId: string, userId: string) => Role | null
  taskSettings: (companyId: string) => TaskSettings
  /** 「使う機能」 受信の振り分け・返事のお願い is on (records.md "Features on and off"). */
  inboxOn?: InboxDeps['enabled']
  /** The member's own 来た連絡 / 返事のお願い (「画面に出す物」, tasks.md). */
  takesFor?: InboxDeps['takesFor']
  ownAiMakes?: InboxDeps['ownAiMakes']
  /** Role resolution (connector-roles.md), from lane A. */
  roles?: InboxDeps['roles']
  /** Lane A's hook for Slack's signals (a DM, a mention, an @channel for a member; never the text). */
  onSlackSignal?: (listen: (signal: SlackSignal) => void) => void
  /** Lane A's mail sources by connector id (Gmail): the server clock's poll reads through them. */
  inboxSources?: Record<string, InboxSource>
  /** The core role `mail`'s read: a sent mail's own copy, for its real number. */
  mailReader: CoreConnectorsWiring['roleProviders']['mailReader']
  /** The core role 「予定を読む・入れる」's write (a meeting time her reply settled, on her own calendar). */
  calendarWriter?: CalendarWriter
  /** Her own calendar's taken times, read right before an event is put (with `calendarWriter`). */
  calendarReader?: CalendarReader
  /** Whether ACB may put an event on this member's own calendar now (her grant holds the write permission). */
  calendarWritable?: InboxDeps['calendarWritable']
  /** The business operations' one door (the plugin screen's bridge today): what it reaches, all as the member. */
  bridge: OperationsDoorDeps
  /** Whether the member's own grant of a core connector reads now (notification mails, inbox.md). */
  connectorReadsFor?: InboxDeps['connectorReadsFor']
  /** The member's own 自動で進める (after their own reply: their AI checks the tasks from that message). */
  autoRunFor?: InboxDeps['autoRunFor']
  /** A type's 「使う機能」 off (返事が要る counts work made from a message as 「AI が済ませたもの」 does). */
  typeOff: NonNullable<InboxDeps['typeOff']>
  /** The shelf: an installed connector plugin's declared `notification_senders` (inbox.md). */
  pluginShelf?: Pick<PluginShelf, 'find' | 'isStopped'>
  /** Why a message's original thread does not read now (lane A's thread reading, the member's own permission). */
  threadUnreadable?: InboxDeps['threadUnreadable']
  /** Whether the AI's run on a record stopped (the sweep of stuck messages). */
  stoppedRun?: InboxDeps['stoppedRun']
  /** An answer to a member's mail may start a business's step. */
  replyCame?: InboxDeps['replyCame']
}

/**
 * The notification senders connector plugins declare (`notification_senders`), for the ones the
 * company has installed and on, on the shelf unchanged (its fingerprint) and not stopped by the
 * operator — the same "connected" the plugin's own calls need, minus the key.
 */
export function pluginNotifiersOf(companyData: CompanyDataSource, shelf: Pick<PluginShelf, 'find' | 'isStopped'>) {
  return async (companyId: string): Promise<ConnectedNotifier[]> => {
    const out: ConnectedNotifier[] = []
    for (const install of companyData.forCompany(companyId).plugins.installs()) {
      if (!install.enabled) continue
      const found = shelf.find(companyId, install.pluginId, install.version)
      if (!found || found.fingerprint !== install.fingerprint) continue
      const m = found.pkg.manifest
      if (m.role !== 'connector' || !m.notificationSenders?.length) continue
      if (await shelf.isStopped(install.pluginId, install.version)) continue
      out.push({ service: `plugin:${m.id}`, from: m.notificationSenders, sender: [] })
    }
    return out
  }
}

/** A Slack signal as the inbox's message (chat): ids, pointers and the sender's name only. The member's own message is outgoing. */
export function slackSignalMessage(s: SlackSignal) {
  const own = s.kind === 'own'
  return {
    channel: 'chat' as const,
    messageId: `${s.channelId}:${s.ts}`,
    references: s.threadTs && s.threadTs !== s.ts ? [`${s.channelId}:${s.threadTs}`] : [],
    threadRef: `slack:${s.channelId}:${s.threadTs ?? s.ts}`,
    sourceRef: `slack:${s.channelId}:${s.ts}`,
    occurredAt: new Date(Math.floor(Number(s.ts) * 1000)).toISOString(),
    subject: null,
    from: own ? { address: `slack-member:${s.userId}`, memberId: s.userId } : { address: `slack:${s.senderSlackUserId ?? 'unknown'}`, name: s.senderName ?? null },
    // Her own message: whom it mentions, in the same words as a sender's (`slack:<user>`), so the inbox can tell a reply
    // to the one who wrote from a message to someone else (shared/core/reply-seen.ts `addressedToSender`).
    to: own ? (s.mentions ?? []).map(u => ({ address: `slack:${u}` })) : [{ address: `slack-member:${s.userId}`, memberId: s.userId }],
    cc: [],
    outgoing: own,
  }
}

/**
 * Whether a member's own message the inbox got is (or may be) one ACB sent for her (`InboxDeps.sentByAcb`): Gmail's
 * message and conversation ids and Slack's channel and ts, from the inbox's pointers (`gmail:<id>`, `gmail:<thread>`,
 * `slack:<channel>:<ts>`), against her sends (`acb-sends.ts`). A Message-ID ACB wrote (`<acb.…`) is ACB's too. A pointer
 * of another shape → not known to be ACB's (the reply rule still asks the rest).
 */
export function acbSentFor(companyData: CompanyDataSource, nowMs: () => number) {
  const sends = createAcbSends({ companyData })
  return (companyId: string, userId: string, msg: IncomingMessage): boolean => {
    if (msg.channel === 'email' && /^<acb\./i.test(msg.messageId)) return true
    const atMs = Date.parse(msg.occurredAt)
    const since = Math.min(Number.isFinite(atMs) ? atMs : nowMs(), nowMs()) - ACB_SEND_WINDOW_AFTER_MS - ACB_SEND_WINDOW_BEFORE_MS
    if (msg.channel === 'email') {
      const id = /^gmail:([A-Za-z0-9_-]{1,200})$/.exec(msg.sourceRef)?.[1]
      const place = /^gmail:([A-Za-z0-9_-]{1,200})$/.exec(msg.threadRef ?? '')?.[1] ?? null
      if (!id) return false
      return sentByAcb(sends('mail')(companyId, userId, since), { id, place, atMs: Number.isFinite(atMs) ? atMs : null })
    }
    const m = /^slack:([A-Za-z0-9_-]{1,100}):(\d{1,20}\.\d{1,10})$/.exec(msg.sourceRef)
    if (!m) return false
    return sentByAcb(sends('chat')(companyId, userId, since), { id: m[2], place: m[1], atMs: Number.isFinite(atMs) ? atMs : null })
  }
}

export function wireInboxLane(deps: InboxLaneDeps) {
  // Matching people and companies (名寄せ, identity.md).
  const identities = createIdentityService(deps)
  // A meeting time her reply settled, on her own calendar (inbox.md "A meeting time settled by her reply").
  const replySchedules = deps.calendarWriter && deps.calendarReader
    ? createReplySchedules({ companyData: deps.companyData, writer: deps.serviceRecords, calendar: deps.calendarWriter, busy: deps.calendarReader, clock: deps.clock, enabled: deps.inboxOn })
    : null
  // Messages that came in (来た連絡, inbox.md): connectors call `receive` / register a source.
  const inbox = createInboxService({
    companyData: deps.companyData,
    concerned: deps.concerned,
    clock: deps.clock,
    ids: deps.ids,
    transactions: deps.transactions,
    writer: deps.serviceRecords,
    resolveAddress: (member, address) => identities.resolveAddress(member, address),
    roleOf: deps.roleOf,
    memberAddresses: companyId => {
      const ids = deps.memberships.listByCompany(companyId).map(m => m.user_id)
      const accounts = deps.accounts.byIds(ids)
      return ids.flatMap(userId => {
        const email = accounts.get(userId)?.email
        return email ? [{ userId, email }] : []
      })
    },
    taskSettings: deps.taskSettings,
    enabled: deps.inboxOn,
    takesFor: deps.takesFor,
    ownAiMakes: deps.ownAiMakes,
    roles: deps.roles,
    connectorReadsFor: deps.connectorReadsFor,
    autoRunFor: deps.autoRunFor,
    typeOff: deps.typeOff,
    pluginNotifiers: deps.pluginShelf ? pluginNotifiersOf(deps.companyData, deps.pluginShelf) : undefined,
    threadUnreadable: deps.threadUnreadable,
    stoppedRun: deps.stoppedRun,
    replyCame: deps.replyCame,
    sentMailNumber: async (companyId, userId, providerMessageId) => {
      const copy = await deps.mailReader.getMessage(companyId, userId, providerMessageId)
      return copy.ok ? { ok: true, number: copy.value.messageIdHeader } : copy
    },
    sentByAcb: acbSentFor(deps.companyData, () => deps.clock.nowMs()),
    calendarWritable: replySchedules ? deps.calendarWritable : undefined,
    onScheduleRead: replySchedules ? (companyId, interactionId) => replySchedules.onScheduleRead(companyId, interactionId) : undefined,
  })
  for (const [connectorId, source] of Object.entries(deps.inboxSources ?? {})) inbox.registerSource(connectorId, source)
  // Slack's events (A3): each signal is one incoming chat message for that member.
  deps.onSlackSignal?.(signal => {
    try { inbox.receive(signal.companyId, signal.userId, slackSignalMessage(signal)) } catch { /* never fails Slack's answer */ }
  })
  // The one door of the business operations (services/operations/door.ts; the plugin screen's bridge calls it).
  const operationsDoor = createOperationsDoor(deps.bridge)
  // 「連絡」1枚 (inbox.md "One contact"): the contact and its 返事のお願い read, finished and taken back together.
  const contactThreads = createContactThreads({ companyData: deps.companyData, engine: deps.contactEngine, concerned: deps.concerned })
  // 「返事の下調べ」 (owner decision 2026-12-18): what the AI reads about the counterpart before it drafts a reply.
  const replyContext = createReplyContextService({ companyData: deps.companyData, concerned: deps.concerned, clock: deps.clock })
  return { identities, inbox, operationsDoor, contactThreads, replySchedules, replyContext }
}
