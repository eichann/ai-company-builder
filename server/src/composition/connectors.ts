/**
 * Lane A (connectors) wiring: the services this lane adds, built here so the
 * lane does not edit the shared body of src/composition.ts
 * (.claude/rules/server.md "Lane markers"). Like composition.ts, this module
 * may import adapters.
 *
 * - `wireCoreConnectors` (called once from the Google block of composition.ts,
 *   before the core services that use the roles): the core roles
 *   (connector-roles.md) — the role resolver with the admin's choice, Google
 *   registered as a built-in core connector (shared/core/builtin-connectors.ts)
 *   and its role implementations, and the routed role ports the core services
 *   take (calendar, minutes, outbound mail; the inbox later).
 * - `wireConnectorsLane` (the lane's line under `// lane A ▼`): what the lane
 *   adds to `services` — Slack (A3, slack-connector.md: the client, the
 *   connector registered with member-oauth and as the `chat` role's
 *   connector, the events receiver, notice DMs) and 「つないでいるサービス」
 *   with both built-in connectors' switches.
 */
import type Database from 'better-sqlite3'
import { BUILTIN_CONNECTORS } from '../../shared/core/builtin-connectors'
import { SLACK_CALLBACK_PATH, SLACK_HOST, slackEventsPath } from '../../shared/core/slack'
import { nodeHmacSigner, nodeWebhookSigner } from '../adapters/hmac'
import { sqliteSlackData } from '../adapters/sqlite/slack'
import { sqliteWebhookEndpointDirectory } from '../adapters/sqlite/webhooks'
import type { PracticeUpstream } from '../lib/config'
import type { AccountDirectory } from '../ports/accounts'
import type { Clock, IdGenerator } from '../ports/clock'
import type { Transactions } from '../ports/transactions'
import type { CompanyDataSource } from '../ports/company-data'
import type { InboxSource } from '../ports/inbox'
import type { NotificationRow } from '../ports/notifications'
import type { UpstreamClient } from '../ports/upstream'
import type { BrokerVault } from '../services/broker-vault'
import type { MemberOAuth } from '../services/member-oauth'
import { createSlackChat } from '../services/slack-chat'
import { createSlackClient, slackFeaturesOf } from '../services/slack-client'
import { createSlackConnector } from '../services/slack-connector'
import { createSlackEvents, type SlackSignal } from '../services/slack-events'
import { createWebhooks } from '../services/webhooks'
import type { PluginShelf } from '../services/plugins'
import { createSlackNames } from '../services/slack-names'
import { createSlackNotices } from '../services/slack-notices'
import { createThreadService } from '../services/mail'
import type { ConcernedReading } from '../services/record-access'
import { createGoogleSentSamples } from '../services/google-writing'
import { createSlackSentSamples } from '../services/slack-writing'
import { createAcbSends } from '../services/mail'
import { createWritingSamples } from '../services/mail'
import type { ReplySent } from '../services/mail'
import type { ConnectorRoleChoiceRepository } from '../ports/connector-roles'
import { createConnectorRoles } from '../services/connector-roles'
import { createRoleProviders } from '../services/connector-role-providers'
import { createCoreConnectors } from '../services/core-connectors'
import { createGoogleCalendar, createGoogleCalendarWriter } from '../services/google-calendar'
import type { GoogleClient } from '../services/google-client'
import type { GoogleConnector } from '../services/google-connector'
import { createGoogleMail, googleMailInboxSource } from '../services/google-mail'
import { createGoogleMeetings, type GoogleRequester } from '../services/google-meetings'

/**
 * A reply sent from the card (outbound-mail.md "Replies") as the inbox's message: the company's
 * own (`outgoing`), answering the 連絡's own message id — pointers only, never the text.
 */
export function replyAsIncoming(r: ReplySent) {
  return {
    channel: r.channel,
    messageId: r.messageId,
    references: r.references,
    sourceRef: r.sourceRef,
    occurredAt: r.occurredAt,
    from: { address: r.from, memberId: r.userId },
    to: r.to.map(address => ({ address })),
    outgoing: true,
    sentFromAcb: true,
  }
}

export interface CoreConnectorsWiringDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  googleClient: GoogleClient
  googleConnector: GoogleConnector
}

export function wireCoreConnectors(deps: CoreConnectorsWiringDeps) {
  const { companyData, clock, ids, googleClient, googleConnector } = deps
  // The admin's choice per role lives behind the company handle (connectors repository).
  const choices: ConnectorRoleChoiceRepository = {
    choice: (companyId, role) => companyData.forCompany(companyId).connectors.roleChoice(role),
    setChoice: (companyId, role, connectorId, by, at) => companyData.forCompany(companyId).connectors.setRoleChoice(role, connectorId, at, by, ids.newId()),
  }
  const connectorRoles = createConnectorRoles({ choices, clock })

  // Google: a built-in core connector (its code stays where it is: google-*.ts).
  connectorRoles.register({ id: BUILTIN_CONNECTORS.google.id, servings: BUILTIN_CONNECTORS.google.servings, usable: companyId => googleConnector.usable(companyId) })
  const request: GoogleRequester = (companyId, userId, req) => googleClient.request(companyId, userId, req)
  const googleMail = createGoogleMail({ request, companyData })
  const roleProviders = createRoleProviders(connectorRoles, {
    google: {
      calendar: createGoogleCalendar({ request, internalDomain: companyId => companyData.forCompany(companyId).connectors.client()?.domain ?? null }),
      calendarWriter: createGoogleCalendarWriter({
        request,
        client: companyId => {
          const client = companyData.forCompany(companyId).connectors.client()
          return client ? { ...client, readIncomingAllowed: false } : null
        },
      }),
      meetings: createGoogleMeetings(request),
      mailReader: googleMail,
      mailSender: googleMail,
    },
  })

  // The inbox's source per connector (inbox.md "Receiving"): the server clock's poll reads Gmail through it.
  const inboxSources: Record<string, InboxSource> = { [BUILTIN_CONNECTORS.google.id]: googleMailInboxSource(googleMail, () => clock.nowMs()) }

  return { connectorRoles, roleProviders, googleConnector, inboxSources, googleMail }
}

export type CoreConnectorsWiring = ReturnType<typeof wireCoreConnectors>

export interface ConnectorsLaneDeps {
  conn: Database.Database
  /** Who reads an approval request or a draft (services/record-access.ts `CONCERNED_TYPES`): 元のスレッド's record. */
  concerned: ConcernedReading
  /** The words outside ACB for a notice about no record (「ブラウザ操作」 waiting for a sign-in); null: that notice stays inside. */
  recordlessNoticeText?: (companyId: string, row: NotificationRow) => string | null
  core: CoreConnectorsWiring
  companyData: CompanyDataSource
  accounts: AccountDirectory
  clock: Clock
  ids: IdGenerator
  brokerVault: BrokerVault
  /** The server's way out (with staging's practice redirects). */
  upstream: UpstreamClient
  /** Staging's practice upstreams that are on (`ACB_FAKE_SLACK_URL` → service `slack`). */
  practiceList: readonly PracticeUpstream[]
  memberOAuth: MemberOAuth
  isMember(companyId: string, userId: string): boolean
  /** The operator's stop file names this connector (or `*`). */
  operatorStopped(connectorId: string): Promise<boolean>
  /** One AI-action-log line per Slack call (no content). */
  recordCall(companyId: string, userId: string | null, e: { operation: string; host: string; status: number | null; ok: boolean }): void
  publicUrl(): string
  /** The member's own 受信を読む (services/work-switches.ts): Slack's signals only while it is on. */
  readsIncoming(companyId: string, userId: string): boolean
  /** Somebody (`from`, as the chat's own id) wrote in this one-to-one conversation: only that, for 任せた催促 to stop by. */
  wroteInChat(companyId: string, conversation: string, from: string): void
  /** …and their own 来た連絡 too (「画面に出す物」, tasks.md): what Slack's signals ask. */
  takesIncoming(companyId: string, userId: string): boolean
  /** The company's own mail domains (the inbox's, lane B; called after construction only): 身内 by mail. */
  internalDomains(companyId: string): readonly string[]
  /** A member's address or one of the company's domains (the inbox's, lane B; called after construction only). */
  insideAddress(companyId: string, address: string): boolean
  transactions: Transactions
  /** The plugin shelf: webhooks reads a connector's declaration (`events`, `signature`) and its stops. */
  shelf: Pick<PluginShelf, 'find' | 'isStopped'>
}

export function wireConnectorsLane(deps: ConnectorsLaneDeps) {
  const { companyData, accounts, clock, ids, brokerVault, memberOAuth, isMember } = deps
  const slackData = sqliteSlackData(deps.conn)
  const operatorStopped = () => deps.operatorStopped(BUILTIN_CONNECTORS.slack.id)

  // Slack (A3, slack-connector.md): slack-client.ts is the one place that talks to Slack;
  // on staging slack.com may go to the fake Slack (`pnpm fake:slack`).
  const practiceSlack = deps.practiceList.find(u => u.service === 'slack' && u.host === SLACK_HOST)
  const slackClient = createSlackClient({
    companyData, slackData, brokerVault, upstream: deps.upstream, hmac: nodeHmacSigner, clock, isMember, operatorStopped,
    record: deps.recordCall,
    practiceSlack: practiceSlack !== undefined,
    authorizeOrigin: practiceSlack
      ? `${practiceSlack.target.protocol}//${practiceSlack.target.hostname === 'host.docker.internal' ? 'localhost' : practiceSlack.target.hostname}:${practiceSlack.target.port}`
      : `https://${SLACK_HOST}`,
  })
  const slackConnector = createSlackConnector({
    companyData, slackData, brokerVault, slack: slackClient, memberOAuth, accounts, clock, ids, isMember, operatorStopped,
    redirectUri: () => `${deps.publicUrl()}${SLACK_CALLBACK_PATH}`,
    eventsUrl: companyId => `${deps.publicUrl()}${slackEventsPath(companyId)}`,
    practiceSlack: practiceSlack !== undefined,
  })
  // Slack serves the core role チャットの連絡を受け取る・返す (resolved per call, so registering here is in time).
  deps.core.connectorRoles.register(slackConnector.roleConnector())
  // Slack users' names (users.info, a day in memory; never a text): a signal's sender, a thread's people.
  const slackNames = createSlackNames({ slack: slackClient, clock })
  // …and implements it: one thread read on demand, a reply into it (slack-chat.ts; the member's own token).
  deps.core.roleProviders.provide(BUILTIN_CONNECTORS.slack.id, (() => {
    const chat = createSlackChat({ slack: slackClient, companyData, slackData, names: slackNames })
    return { chatReader: chat, chatSender: chat }
  })())

  // Events (POST /api/slack/events/:companyId): signals go to whoever subscribed (lane B's 来た連絡);
  // until then they are dropped. A signal never carries the text.
  const signalListeners: Array<(signal: SlackSignal) => void> = []
  const slackEvents = createSlackEvents({
    companyData, slackData, slack: slackClient, clock, isMember, operatorStopped,
    vaultEnabled: () => brokerVault.status().enabled,
    readsIncoming: deps.takesIncoming,
    onSignal: signal => { for (const listen of signalListeners) listen(signal) },
    onWrote: wrote => deps.wroteInChat(wrote.companyId, wrote.channelId, wrote.senderSlackUserId),
    names: slackNames,
  })

  // 大事な知らせを Slack の DM で (notifications.md `outside`): 「あなたの番」 notices, by the company's bot.
  const slackNotices = createSlackNotices({ companyData, recordlessText: deps.recordlessNoticeText, sendNoticeDm: (companyId, userId, text) => slackConnector.sendNoticeDm(companyId, userId, text) })

  // 「つないでいるサービス」: each built-in connector's own switches (its app's / client's on / off, the operator's stop file).
  const coreConnectors = createCoreConnectors({
    roles: deps.core.connectorRoles,
    switches: {
      google: { state: companyId => deps.core.googleConnector.state(companyId), setEnabled: (member, body) => deps.core.googleConnector.setEnabled(member, body) },
      slack: {
        state: async companyId => {
          const app = slackData.forCompany(companyId).app()
          return { configured: app !== null, enabled: app?.enabled ?? false, operatorStopped: await operatorStopped() }
        },
        setEnabled: (member, body) => slackConnector.setEnabled(member, body),
      },
    },
  })

  const emailOf = (_companyId: string, userId: string) => accounts.byIds([userId]).get(userId)?.email?.toLowerCase() ?? null

  // 「返事の下書きを、わたしの書き方に合わせる」 (shared/core/writing-style.ts): the role capability 本人が送った文を読む.
  // Each connector registers its own reader under its id; the core asks the role, never a service by name.
  // What ACB sent as the member is never one of their samples (writing-style.md "ACB's own sends").
  const acbSends = createAcbSends({ companyData })
  const writingSamples = createWritingSamples({
    roles: deps.core.connectorRoles,
    labelOf: id => Object.values(BUILTIN_CONNECTORS).find(c => c.id === id)?.label ?? id,
  })
  writingSamples.register(BUILTIN_CONNECTORS.google.id, createGoogleSentSamples({
    mail: deps.core.googleMail,
    ready: async (companyId, userId) => (await deps.core.inboxSources[BUILTIN_CONNECTORS.google.id].ready?.(companyId, userId)) === true,
    internalDomains: companyId => deps.internalDomains(companyId),
    emailOf,
    acbSends: acbSends('mail'),
    nowMs: () => clock.nowMs(),
  }))
  // A conversation's key for spreading the choice of samples: an HMAC with a key new at each start, kept in memory
  // only (not a secret, just not a channel id).
  const placeKey = `${ids.newId()}${ids.newId()}`
  writingSamples.register(BUILTIN_CONNECTORS.slack.id, createSlackSentSamples({
    slack: slackClient, companyData, slackData, readsIncoming: deps.readsIncoming, acbSends: acbSends('chat'), nowMs: () => clock.nowMs(),
    names: slackNames,
    placeOf: channel => nodeHmacSigner.sha256Hex(placeKey, channel).slice(0, 16),
    // 自分が送ったメッセージを探す on / off for the member's account (only when granted).
    setOwnHistory: (companyId, userId, on) => {
      const grant = companyData.forCompany(companyId).connectors.grant('slack', userId)
      if (!grant || grant.status !== 'active' || !slackFeaturesOf(grant.scopes).includes('own_history')) return false
      return memberOAuth.setFeatureOff('slack', { companyId, userId, role: 'member' }, 'own_history', !on).ok
    },
  }))

  // The card's 元のスレッド (outbound-mail.md "Replies"): read now through the roles, with the viewer's own permission.
  const threads = createThreadService({
    companyData,
    concerned: deps.concerned,
    mailReader: deps.core.roleProviders.mailReader,
    chatReader: deps.core.roleProviders.chatReader,
    emailOf,
    writingKeyOf: (member, role, thread) => writingSamples.keyForThread(member, role, thread),
    insideAddress: (companyId, address) => deps.insideAddress(companyId, address),
  })

  // Webhooks (webhooks.md): mouths outside services send events to, by their connector's declaration.
  const webhooks = createWebhooks({
    companyData, directory: sqliteWebhookEndpointDirectory(deps.conn), clock, ids, transactions: deps.transactions,
    signer: nodeWebhookSigner, vault: brokerVault, shelf: deps.shelf, publicUrl: deps.publicUrl,
  })

  /**
   * Whether ACB would be told that someone wrote to this member in the chat: the company's app on, and their own permission to
   * read it granted and on. Their 受信を読む is not asked: of who wrote, that alone reaches 任せた催促 (never what), and only it.
   */
  const chatHeard = (companyId: string, userId: string): 'yes' | 'no' | 'unsure' => {
    const grant = companyData.forCompany(companyId).connectors.grant('slack', userId)
    if (!slackData.forCompany(companyId).app()?.enabled || grant?.status !== 'active' || !slackFeaturesOf(grant.scopes).includes('read') || grant.featuresOff.includes('read')) return 'no'
    return brokerVault.status().enabled ? 'yes' : 'unsure'
  }

  return {
    chatHeard,
    connectorRoles: deps.core.connectorRoles,
    webhooks,
    coreConnectors,
    threads,
    writingSamples,
    slackConnector,
    slackEvents,
    /** Lane B subscribes here for Slack's signals (a DM, a mention, an @channel for a member). */
    onSlackSignal(listen: (signal: SlackSignal) => void): void { signalListeners.push(listen) },
    /** The notices service's `outside` hook (composition.ts). */
    noticesOutside: slackNotices.outside,
    /** メールを読む (the role, routed): the inbox (lane B) reads mail through this, never through Gmail. */
    mailReader: deps.core.roleProviders.mailReader,
    /** チャットの連絡を受け取る・返す (the role, routed): the card's thread and its replies (outbound-mail.md "Replies"). */
    chatReader: deps.core.roleProviders.chatReader,
    chatSender: deps.core.roleProviders.chatSender,
  }
}
