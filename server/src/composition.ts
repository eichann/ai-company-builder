/**
 * Composition root: the one place that picks the adapters (SQLite, the local
 * repository store, the system clock) and hands them to the services. Routes
 * get their services from here; nothing else imports src/adapters.
 *
 * Built at import time from the process's database connection (src/db),
 * which tests point at a temporary DATA_DIR. Repositories prepare their
 * statements per call, so building them before initDatabase() is safe.
 *
 * Adding a service: wire it in its area's part, composition/<area>.ts — a part takes what it needs as arguments and
 * returns what it made; what is built later comes as a closure, called only after construction. This file keeps the
 * order of the parts and what they hand each other. It takes no new service or adapter of its own (tests/unit/
 * layering.test.ts `STILL_WIRED_IN_THE_ROOT`, a list that only shrinks as the areas move out).
 */
import type Database from 'better-sqlite3'
import { db } from './db'
import { sqliteCompanyRepository } from './adapters/sqlite/companies'
import { sqliteMembershipRepository } from './adapters/sqlite/memberships'
import { sqliteInvitationTokens } from './adapters/sqlite/invitations'
import { sqliteHoldingTicketLookup } from './adapters/sqlite/holding'
import { sqliteComputeConfirmations } from './adapters/sqlite/compute-confirmations'
import { diskHoldingBlobStore } from './adapters/holding-blobs'
import { sqliteCompanyData } from './adapters/sqlite/company-data'
import { sqliteClientActivityRepository } from './adapters/sqlite/client-activity'
import { sqlitePushRejectionRepository } from './adapters/sqlite/push-rejections'
import { sqliteAgentEventRepository, sqliteAgentEventSettingsRepository } from './adapters/sqlite/agent-events'
import { sqliteAgentSandboxRepository } from './adapters/sqlite/agent-sandbox'
import { sqliteAgentBrowserRepository } from './adapters/sqlite/agent-browser'
import { sqliteAgentStopRepository } from './adapters/sqlite/agent-stops'
import { sqliteBrokerTokenRepository, sqliteKeyBrokerRepository } from './adapters/sqlite/key-broker'
import { sqliteTransactions } from './adapters/sqlite/transactions'
import { sqliteRecordContentEraser } from './adapters/sqlite/record-contents'
import { betterAuthAccountDirectory, betterAuthAccountIdByEmail } from './adapters/accounts'
import { localRepoStore } from './adapters/git-repo-store'
import { companyFileViews } from './adapters/company-files'
import { gitBlobAt, gitRecordFileSource, gitRecordFileWriter } from './adapters/record-files'
import { sqliteJobRunSteps } from './adapters/sqlite/job-run-steps'
import type { CloudRunnerStarter } from './ports/cloud-runner'
import { processCompanyLock, randomIds, sha256TokenDigest, systemClock } from './adapters/system'
import { httpsUpstream } from './adapters/upstream-https'
import { practiceUpstream } from './adapters/upstream-practice'
import { timedUpstream } from './adapters/upstream-timed'
import { timeSqliteCalls } from './adapters/sqlite/timing'
import { requestOperations } from './lib/request-log'
import { BROKER_DAY_UTC_OFFSET_MINUTES, BROKER_KEY_CHECK, BROKER_MAX_REQUEST_MB, BROKER_TOKEN_TTL_MINUTES, BROKER_UPSTREAM_TIMEOUT_SECONDS, COMPANY_CREATION_POLICY, HOLDING_DIR, PLUGINS_DIR, PRACTICE_UPSTREAMS, REPOS_DIR, operatorUserIds, publicUrl, pushLimits, type PracticeUpstreams } from './lib/config'
import { statfsDiskSpace } from './adapters/disk-space'
import { createPushLimits } from './services/push-limits'
import type { BrokerCipherState } from './ports/key-broker'
import type { UpstreamClient } from './ports/upstream'
import type { NotificationRow } from './ports/notifications'
import { createAccessPolicy, type Member } from './services/access'
import { createCompanyService } from './services/companies'
import { parseCompanyCreationPolicy, type CompanyCreationPolicy } from './services/company-creation-policy'
import { createInvitationService } from './services/invitations'
import { createClientActivityService } from './services/client-activity'
import { explicitPlaceClientCutoff, sendsExplicitPlace } from './lib/client-version'
import { createPushRejectionRecorder } from './services/push-rejections'
import { createCompanyFolders } from './services/company-folder'
import { createDepartmentService } from './services/departments'
import { createAdminHomeService } from './services/admin-home'
import { createPermissionViewService } from './services/permission-views'
import { createPermissionEditorService } from './services/permission-editor'
import { createPrivateFolderService } from './services/private-folders'
import { createCompanyScopeService } from './services/company-scopes'
import { createAgentEventService } from './services/agent-events'
import { createAgentSandboxService } from './services/agent-sandbox'
import type { BrowserConnectorCatalog } from './ports/browser-plans'
import type { BrowserOpenedListSource } from './ports/browser-lines'
import { createTaskSettingsService } from './services/task-settings'
import { createFeatureService } from './services/features'
import { noticeTurnedOff } from '../shared/core/features'
import { replyTarget, workSwitchPoliciesOf } from '../shared/core/task-settings'
import { FULL_ACCESS_ROLES } from '../shared/core/permissions'
import { createWorkSwitches } from './services/work-switches'
import { createRecordSwitches } from './services/record-switches'
import { createRecordUse } from './services/record-use'
import { createRecordSwitchNotices } from './services/record-switch-notices'
import { createOwnAiMakes, workOfRun } from './services/own-ai-makes'
import { AI_MADE_RECORD_SWITCHES, type RecordSwitch } from '../shared/core/record-switches'
import { slackFeaturesOf } from './services/slack-client'
import { createViewersService } from './services/viewers'
import { createAbsenceService } from './services/absences'
import { createAgentStopService } from './services/agent-stops'
import { createAgentPolicyService } from './services/agent-policy'
import { createSecondOpinionSettingService } from './services/second-opinion-setting'
import { createMailVisibilityService } from './services/mail'
import { createPushChannel } from './services/push-channel'
import { brokerCipherFromEnv } from './composition/broker-cipher'
import { brokerVaultOver } from './composition/broker-vault'
import { createKeyBrokerService } from './services/key-broker'
import { createBrokerTokenService } from './services/broker-tokens'
import { createOwnBrokerKeyService } from './services/own-broker-keys'
import { createBrokerRelay } from './services/broker-relay'
import { createBrokerKeyCheck, type BrokerKeyCheckService } from './services/broker-key-check'
import { createRecordIndexer } from './services/record-index'
import { createRecordService } from './services/records'
import { createTypeRetirement, recordedMigrationRuns } from './services/type-retirement'
import { closedTypeGatedCompanyData } from './services/closed-type-gate'
import type { TypeRetirementReason } from '../shared/core/type-retirement'
import type { TypeMigrationRunShape } from '../shared/core/type-retirement'
import { createBundleKinds } from './services/bundle-kinds'
import { createAffiliationService } from './services/affiliation'
import { createRecordFind } from './services/record-find'
import { createPeopleNames } from './services/people-names'
import { createRecordEngine, type RecordChange } from './services/record-engine'
import { createRecordSignal } from './services/record-signal'
import { companyNow, createNotificationService } from './services/notifications'
import { createAiRunService } from './services/ai-runs'
import { createRunQuestions } from './services/run-questions'
import { createRecordRunSubjects, runSubjectsByKind } from './services/run-subjects'
import { createJobRuns } from './services/job-runs'
import { createRecordSwitchWork } from './services/record-switch-work'
import { setDeclinedNotice } from './services/job-set-watch'
import { createSkillUseService } from './services/skill-uses'
import { createInsightService } from './services/insights'
import { createDecideListService } from './services/decide-list'
import { createTomariCountService } from './services/tomari-counts'
import { createGroupService } from './services/groups'
import { createServerClock } from './services/server-clock'
import { createHoldingTicketService } from './services/holding-tickets'
import { createPrivateHoldingService } from './services/private-holding'
import { createHoldingReviewService } from './services/holding-review'
import { createReaderChangeGate } from './lib/reader-change-gate'
import { createRestorePause } from './services/restore-pause'
import { createSecurityAlertService } from './services/security-alerts'
import { createTaskAcceptance } from './services/task-acceptance'
import { logCode, logError, logId, logWarn } from './lib/error-log'
import { reportUniqueOverlaps } from './lib/unique-key-overlaps'
import { createRecordAiTokenService } from './services/record-ai-tokens'
import { createSheetCopyReach, createSheetCopyService } from './services/sheet-copies'
import { createServiceRecordWriter } from './services/record-engine'
import { createMeetingOutputService } from './services/meeting-outputs'
import { createMinutesReview } from './services/minutes-review'
import { createDecisionService } from './services/decisions'
import { DEFAULT_COMPANY_TIME_ZONE } from '../shared/core/calendar'
import { keyRefusedText } from '../shared/core/outside-words'
import { BUILTIN_CONNECTORS } from '../shared/core/builtin-connectors'
import { createFixedPayloads } from './services/fixed-payloads'
import { googleRelayOffered } from './services/google-relay'
import { createApprovalService } from './services/approvals'
import { createOkWaiverService } from './services/ok-waivers'
import { createApprovalBatches } from './services/approval-batches'
import { createPreparedPress } from './services/prepared-press'
import { concernedReadingOf, createApprovalAccess } from './services/approval-access'
import { createSourceSlots } from './services/source-slots'
import { GOOGLE_SCOPE, googleFeaturesOf } from '../shared/core/google'
import { googleCalendarWritable } from './services/google-calendar'
import { replyAsIncoming, wireConnectorsLane, wireCoreConnectors } from './composition/connectors'
import { wireInboxLane } from './composition/inbox'
import { operationsDoorDeps } from './composition/operations'
import { browserMemberLeft, browserNoticeTexts, wireAgentBrowser, wireBrowser, wireBrowserSkillRequests } from './composition/browser'
import { wirePluginMappingCheck, wirePluginServices, wirePluginsLane } from './composition/plugins'
import { wireCloudRuns, wireMemberRunners, wireWorks } from './composition/works'
import { wireGoogle } from './composition/google'
import { wireEntrustedReminders } from './composition/entrusted-reminders'
import { wireSiteWatches } from './composition/site-watches'
import { wireMeetings } from './composition/meetings'
import { wireOutboundMail } from './composition/outbound-mail'
import { parsePluginRunStep } from './services/plugins'
import { sendsOneMail } from '../shared/core/plugin-declaration'
import { meetsMinimumAppVersion } from '../shared/core/client-version'
import { MAIL_REPLY_APP_VERSION } from '../shared/core/triggers'
import { RUN_QUESTIONS_APP_VERSION } from '../shared/core/run-questions'
import { wireJobOccurrences, wireJobRetry, wireJobs } from './composition/jobs'

/** The relay's day for daily caps (YYYY-MM-DD at BROKER_DAY_UTC_OFFSET_MINUTES, default Japan). */
export function brokerDayOf(ms: number): string {
  return new Date(ms + BROKER_DAY_UTC_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10)
}

/**
 * COMPANY_CREATION_POLICY as configured. An unknown or not-yet-implemented
 * policy stops the server at startup (this module is imported by index.ts)
 * instead of running with a rule nobody chose.
 */
function companyCreationPolicyFromEnv(): CompanyCreationPolicy {
  const parsed = parseCompanyCreationPolicy(COMPANY_CREATION_POLICY)
  if (!parsed.ok) throw new Error(`Refusing to start: ${parsed.error}`)
  return parsed.policy
}

export interface ServiceOptions {
  /** The relay's way out (tests: a fake upstream). */
  upstream?: UpstreamClient
  /** Check keys once when they are saved (default: BROKER_KEY_CHECK). */
  keyCheck?: boolean
  /** Staging's practice upstreams (default: PRACTICE_UPSTREAMS from the environment, lib/config.ts). */
  practiceUpstreams?: PracticeUpstreams
  /** The plugin shelf's folder (default: PLUGINS_DIR). */
  pluginsDir?: string | null
  /** Plugin trust's clock (tests: a fixed time; default the system clock). */
  pluginTrustNow?: () => number
  /** The approved browser connector combinations (default: shared/browser-connectors/approved.json). */
  browserConnectors?: BrowserConnectorCatalog
  /** The opened list of maps and lines (default: shared/browser-connectors/opened.json). */
  browserOpened?: BrowserOpenedListSource
  /**
   * A company's type migration runs (records.md "Retired types"; default: the run table, `record_migration_runs`).
   * Tests: runs that retire a type without a run row.
   */
  typeMigrationRuns?: (companyId: string) => readonly TypeMigrationRunShape[]
  /**
   * Starting a member's own cloud runner (クラウド実行 Level 1, ports/cloud-runner.ts). Absent / null: cloud runs are not set
   * up on this server, and the dispatch reserves nothing (the Cloudflare adapter comes with the runner).
   */
  cloudRunnerStarter?: CloudRunnerStarter | null
}

export function createServices(conn: Database.Database, brokerCipher: BrokerCipherState = brokerCipherFromEnv(), options: ServiceOptions = {}) {
  // The member runners' Worker (クラウド実行; composition/works.ts): not set up, and the dispatch reserves nothing.
  const memberRunners = wireMemberRunners(conn, options.cloudRunnerStarter)
  // Every storage step that can take a private folder away from someone runs inside
  // holdingTickets.track, or throws (lib/reader-change-gate.ts, private-folders.md "Access removed").
  const readerChanges = createReaderChangeGate()
  const repos = {
    companies: sqliteCompanyRepository(conn),
    memberships: sqliteMembershipRepository(conn, readerChanges),
    invitationTokens: sqliteInvitationTokens(conn),
    clientActivity: sqliteClientActivityRepository(conn),
    pushRejections: sqlitePushRejectionRepository(conn),
    agentEvents: sqliteAgentEventRepository(conn),
    agentEventSettings: sqliteAgentEventSettingsRepository(conn),
    agentSandbox: sqliteAgentSandboxRepository(conn),
    agentBrowser: sqliteAgentBrowserRepository(conn),
    agentStops: sqliteAgentStopRepository(conn),
    brokerKeys: sqliteKeyBrokerRepository(conn),
    brokerTokens: sqliteBrokerTokenRepository(conn),
  }
  // The closed-type gate (services/closed-type-gate.ts): every content write of a record of a type a migration keeps
  // 「見るだけ」 is refused by the repository itself. Its answers are set once the retirement is built (below); no
  // record is written before that.
  const closedTypes: { reasonOf: (companyId: string, type: string) => TypeRetirementReason | null; list: (companyId: string) => readonly string[] } = {
    reasonOf: () => null, list: () => [],
  }
  const shared = {
    // Company handles (ports/company-data.ts): services only; routes never get one.
    companyData: closedTypeGatedCompanyData(sqliteCompanyData(conn, { readerChanges }), (c, t) => closedTypes.reasonOf(c, t), c => closedTypes.list(c)),
    accounts: betterAuthAccountDirectory(),
    transactions: sqliteTransactions(conn),
    clock: systemClock,
    ids: randomIds,
  }
  const repoStore = localRepoStore()
  // Holding tickets: whoever stops reading a private folder may hand over what they never sent (private-folders.md "Access removed").
  const holdingTickets = createHoldingTicketService({ ...repos, ...shared, readerChanges })
  // Who reads what changed (a folder's rules, a role, a membership): the rows of records that no longer go to everyone
  // are emptied from the company spreadsheets right after (services/sheet-copies.ts `sweep`, reached once built below;
  // one sweep per company at a time, one more when a change came during it). The server clock sweeps too.
  let sweepSheets: ((companyId: string) => Promise<number>) | null = null
  const sweeping = new Map<string, 'running' | 'again'>()
  const sweepSheetsSoon = (companyId: string) => {
    if (!sweepSheets) return
    if (sweeping.has(companyId)) { sweeping.set(companyId, 'again'); return }
    sweeping.set(companyId, 'running')
    const run = (): void => {
      void sweepSheets!(companyId).catch(err => logWarn('sheet-copy', 'a sweep failed', { company: logId(companyId), error: logCode(err instanceof Error ? err.name : 'error') }))
        .finally(() => {
          if (sweeping.get(companyId) === 'again') { sweeping.set(companyId, 'running'); run() } else sweeping.delete(companyId)
        })
    }
    // After the change is committed (the tracked write may sit inside an outer transaction).
    setImmediate(run)
  }
  const trackReaderChange: typeof holdingTickets.track = (companyId, cause, write) => {
    const r = holdingTickets.track(companyId, cause, write)
    sweepSheetsSoon(companyId)
    return r
  }
  // With a ticket, what their PC never sent is handed over here (private-folders.md "Holding: the member's upload").
  const holdingBlobs = diskHoldingBlobStore(HOLDING_DIR)
  const privateHolding = createPrivateHoldingService({
    ...shared, ticketLookup: sqliteHoldingTicketLookup(conn), blobs: holdingBlobs,
  })
  const privateFolders = createPrivateFolderService({ ...repos, ...shared, repoStore, companyLock: processCompanyLock, trackReaderChange })
  // The folder's managers take what was handed over into the folder, or discard it (private-folders.md "Holding: review").
  const holdingReview = createHoldingReviewService({
    ...shared, blobs: holdingBlobs, companyLock: processCompanyLock,
    canManagePrivateFolder: privateFolders.canManagePrivateFolder,
    memberOf: (companyId, userId) => access.memberOf(companyId, userId),
    // The reviewer exactly as git-http's push snapshot names them for their own push (called after construction).
    pushSnapshot: m => {
      const scopes = shared.companyData.forCompany(m.companyId).scopes
      scopes.ensureCompanyScope(null)
      return {
        pusher: { id: m.userId, role: m.role },
        scopes: scopes.listWithRules(),
        managedFolders: permissionViews.managedFolders(m.companyId, m.userId),
        skillEditing: permissionViews.skillEditing(m.companyId, m.userId),
      }
    },
  })
  // With or without the shared company folder (owner decision 2026-11-07): what needs the repository asks.
  const companyFolders = createCompanyFolders({ companies: repos.companies, companyData: shared.companyData })

  const permissionViews = createPermissionViewService({ ...repos, ...shared })
  const permissionEditor = createPermissionEditorService({
    ...repos,
    ...shared,
    trackReaderChange,
    repoStore,
    companyFolders,
    managedFolders: permissionViews.managedFolders,
  })
  // Every secret sealed under the KEK, re-wrapped together (composition/broker-vault.ts).
  const brokerVault = brokerVaultOver(conn, brokerCipher)
  // Staging only: HubSpot's connections may go to the fake HubSpot (never in production: lib/config.ts).
  const practice = options.practiceUpstreams ?? PRACTICE_UPSTREAMS
  const practiceList = practice.state === 'on' ? practice.upstreams : []
  // Timed for the request log's `ext=` (server.md "Request log").
  const upstream = timedUpstream(practiceUpstream(options.upstream ?? httpsUpstream(), practiceList), requestOperations)
  // The key check needs the company's generic services and exceptions (keyBroker); keyBroker asks it before saving.
  let keyCheck: BrokerKeyCheckService | null = null
  const keyBroker = createKeyBrokerService({
    ...repos, ...shared, brokerVault, brokerDay: () => brokerDayOf(shared.clock.nowMs()),
    // Only the key broker's services (the Google and Slack connections check their own practice values).
    practiceServices: practiceList.filter(u => u.service !== 'google' && u.service !== 'slack').map(u => u.service),
    checkKey: (companyId, service, secret, hosts) => keyCheck!.check(companyId, service, secret, hosts),
    // A connection a plugin manages keeps the relay read-only (plugins.md); bound below.
    managedByPlugin: (companyId, service) => plugins.manages(companyId, service),
    // 「すべての鍵を止める」 stops members' permissions at every OAuth provider too (bound below).
    onStopAll: (companyId, by) => { void memberOAuth.stopAll(companyId, by) },
  })
  keyCheck = createBrokerKeyCheck({ upstream, keyBroker, enabled: options.keyCheck ?? BROKER_KEY_CHECK })
  const agentEvents = createAgentEventService({ ...repos, ...shared, yieldNow: () => new Promise<void>(resolve => setImmediate(resolve)) })
  // The emergency stop (M2) and the push channel that announces policy changes.
  const push = createPushChannel()
  const agentSandbox = createAgentSandboxService({ ...repos, ...shared })
  // 「ブラウザ操作」 (composition/browser.ts): the company's setting, handed to the apps in their policy; its services below.
  const agentBrowser = wireAgentBrowser({ conn, repos, shared, push, siteGrants: () => browserSiteGrants, devices: () => browser.browserDevices.gate })
  const agentStops = createAgentStopService({
    ...repos, ...shared,
    brokerEnabled: () => brokerVault.status().enabled,
    onChange: companyId => agentPolicy.announce(companyId),
  })
  // 「もう一方の AI に聞く」: kept here, handed to the apps in their policy (chat-and-agents.md).
  const secondOpinion = createSecondOpinionSettingService(shared)
  const agentPolicy = createAgentPolicyService({
    agentSandbox, agentBrowser, agentStops, secondOpinion, digest: sha256TokenDigest, push,
    // The member's own level per registered domain (agent-browser.md "Keeping a login on disk"); built below.
    browserLevels: member => browserSiteGrants.levelsFor(member),
  })
  // 「ブラウザ操作」's services (composition/browser.ts), all on `services` as they are.
  const browser = wireBrowser({
    conn, shared, push, agentBrowser, agentStops, agentPolicy, memberships: repos.memberships, hasCompanyFolder: companyFolders.has,
    catalog: options.browserConnectors, opened: options.browserOpened,
    // Built below; called only after construction.
    stepWorkOf: (member, conversationId, recordId, skill) => pluginsLane.pluginSteps.siteWorkFor(member, conversationId, recordId, skill),
    sendRules: {
      stepSkills: (member, conversationId) => pluginsLane.pluginSteps.sends.stepSkills(member, conversationId),
      sentBefore: (member, run, target, listRow) => pluginsLane.pluginSteps.sends.sentBefore(member, run, target, listRow),
    },
    memberOf: (companyId, userId) => access.memberOf(companyId, userId),
    noticesOutside: (companyId, rows) => connectorsLane.noticesOutside(companyId, rows),
  })
  const { browserSiteGrants, browserRuns } = browser
  const brokerTokens = createBrokerTokenService({
    ...repos, ...shared, brokerVault, keyBroker, tokenDigest: sha256TokenDigest, ttlMinutes: BROKER_TOKEN_TTL_MINUTES,
    // With several company keys, the one a plugin's connection uses (bound below).
    connectionKeyId: (companyId, service) => plugins.connectionKeyId(companyId, service),
    // 「本人の許可で中継する」 (google-connector.md "The relay"): Google once the company turned a relay service on.
    personRelaysOffered: companyId => googleRelayOffered(shared.companyData, companyId),
  })

  // The company map (light ontology 4-2): indexed from pushes, off per company by default.
  const recordFiles = gitRecordFileSource()
  // A business plugin's 見られる人 (plugins.md "Who sees its records"; built below, called only after construction).
  const typeAudience = (companyId: string, type: string) => pluginAudiences.typeAudience(companyId, type)
  // Retired types (records.md "Retired types"): a migration keeps its old type 「見るだけ」 from 切替中 on, its new
  // types until it is done (and again after a rollback). The one answer is `typeRetirement.reasonOf`; `typeOff` folds
  // it in, so every writer, list and notice that asks whether a type is 「見るだけ」 covers it too. The runs are the run
  // table's, read on every ask: the operator's command (cli/type-migration.ts) writes them from its own process.
  const typeRetirement = createTypeRetirement({ runsOf: options.typeMigrationRuns ?? recordedMigrationRuns(shared.companyData) })
  const retirementOf = (companyId: string, type: string) => typeRetirement.reasonOf(companyId, type)
  closedTypes.reasonOf = retirementOf
  closedTypes.list = companyId => Object.keys(typeRetirement.retirements(companyId))
  // A retired type's name takes no new definition, the company's file or a plugin's (records.md "Retired names are
  // never used again"): the index reports `retired_type`, a plugin version naming it is a conflict.
  const typeRetired = (companyId: string, type: string) => retirementOf(companyId, type) === 'retired'
  const recordIndexer = createRecordIndexer({ ...shared, recordFiles, hasCompanyFolder: companyFolders.has, typeAudience, retiredType: typeRetired })

  const access = createAccessPolicy(repos.memberships)
  // The state engine (4-3): the only writer of record_state / record_ledger.
  // Notices (知らせ, notifications.md): written at the engine's notify points, pushed as a bare version.
  // Who belongs to a department may decide who writes there (department rules): membership changes take the rule editor's outdated-app guard.
  const taskSettings = createTaskSettingsService({
    ...repos, ...shared, guardWrite: permissionEditor.guardWrite,
    departmentGivesKeys: (companyId, departmentId) => keyBroker.departmentGivesKeys(companyId, departmentId),
  })
  // 「使う機能」 (records.md "Features on and off"): one switch per feature, all on by default. A change
  // tells every member's app to read again (the `records` signal: content-free, notifications.md).
  const readAgain = (companyId: string) => push.notify(companyId, repos.memberships.listByCompany(companyId).map(m => m.user_id), { kind: 'records', version: shared.ids.newToken().slice(0, 32) })
  const features = createFeatureService({
    ...shared,
    changed: readAgain,
  })
  const typeOff = (companyId: string, type: string) => retirementOf(companyId, type) !== null || features.typeOff(companyId, type)
  const featureOn = (feature: 'meetings' | 'inbox' | 'decisions' | 'projects') => (companyId: string) => features.isOn(companyId, feature)
  // 受信を読む follows the inbox feature too: off, it is off for everyone (as the company's own switch),
  // without changing what the company chose for it.
  const settingsWithFeatures = (companyId: string) => {
    const s = taskSettings.settingsOf(companyId)
    return features.isOn(companyId, 'inbox') ? s : { ...s, readIncoming: { ...s.readIncoming, allowed: false } }
  }
  // Each member's own 受信を読む / AI が自動で進める within the company's (自分の設定, tasks.md).
  const readingConnected = (companyId: string, userId: string) => {
    const connectors = shared.companyData.forCompany(companyId).connectors
    const google = connectors.grant('google', userId)
    const slack = connectors.grant('slack', userId)
    return {
      mail: google?.status === 'active' && googleFeaturesOf(google.scopes).includes('inbox'),
      chat: slack?.status === 'active' && slackFeaturesOf(slack.scopes).includes('read') && !slack.featuresOff.includes('read'),
    }
  }
  const workSwitches = createWorkSwitches({
    ...shared,
    settingsOf: settingsWithFeatures,
    readingConnected,
    // The roles are wired below (Google block, Slack in the connectors lane); asked per request only.
    channelsOf: async companyId => {
      const [mail, chat] = await Promise.all([
        coreConnectors.connectorRoles.resolve(companyId, 'mail'),
        coreConnectors.connectorRoles.resolve(companyId, 'chat'),
      ])
      return { mail: mail.ok || mail.reason === 'choice-needed', chat: chat.ok || chat.reason === 'choice-needed' }
    },
  })
  // 「画面に出す物」 (tasks.md "Each member's record switches"): a member's change tells their own apps, the company's everyone's.
  const recordSwitches = createRecordSwitches({
    ...shared,
    memberships: repos.memberships,
    changed: (companyId, userId) => userId === null ? readAgain(companyId)
      : push.notify(companyId, [userId], { kind: 'records', version: shared.ids.newToken().slice(0, 32) }),
    // F20: 「会社が必須にしている仕事なので、オフでも動いています」 next to a switch that is off (built just below).
    requiredKindsFor: (companyId, userId) => recordSwitchWork.requiredKindsFor(companyId, userId),
  })
  /** The member's own 「画面に出す物」 answer, as every service below gets it: does it run by itself. */
  const recordRuns = (companyId: string, userId: string, which: RecordSwitch) => recordSwitches.answer(companyId, userId, which).runs
  const meetingsRunFor = (companyId: string, userId: string) => recordRuns(companyId, userId, 'meetings')
  // F20 (owner decision 2026-12-17): automatic work for a member stops with their switch unless the company requires it —
  // the one judgement every automatic path asks (services/record-switch-work.ts). The shelf is built below (called later).
  const recordSwitchWork = createRecordSwitchWork({ ...shared, runs: recordRuns, shelf: { find: (...a) => pluginShelf.find(...a) } })
  /** A plugin's step the member (or the company) does not let the AI take by itself. */
  const stepSwitchStops = (companyId: string, userId: string, stepKey: string) => recordSwitchWork.stops(companyId, userId, 'tasks', { kind: 'plugin-step', id: stepKey })
  /** Whether the AI goes on by itself for the member: the company's setting, then their own. */
  const autoRunOf = (companyId: string, userId: string) => (!taskSettings.settingsOf(companyId).autoRun.enabled ? 'company-off' as const
    : workSwitches.isOn(companyId, userId, 'autoRun') ? 'on' as const : 'member-off' as const)
  const ownAiMakes = createOwnAiMakes({ companyData: shared.companyData, stops: recordSwitchWork.stops })
  /** A job's やること / 会議 for its responsible person (job-occurrences.ts, job-runs.ts, job-events.ts). */
  const jobStopsFor = (which: RecordSwitch) => (companyId: string, userId: string, jobId: string) =>
    recordSwitchWork.stops(companyId, userId, which, { kind: 'job', id: jobId })
  const readIncoming = {
    allowed: (companyId: string) => settingsWithFeatures(companyId).readIncoming.allowed,
    on: (companyId: string, userId: string) => workSwitches.isOn(companyId, userId, 'readIncoming'),
  }
  // Absence and the delegate (代わりの人, records.md): the ONE resolution of who acts for whom
  // today, handed to my-turn / AI turn, the engine's `who`, approvals and the notices below.
  const absences = createAbsenceService({
    ...repos, ...shared,
    // No per-company zone yet (calendar.md): the one place a setting would replace.
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    delegateCannotRead: (companyId, absenteeId, delegateId, setterId) => notifications.delegateCannotRead(companyId, absenteeId, delegateId, setterId),
  })
  const actsFor = (companyId: string, userId: string) => absences.actsFor(companyId, userId)
  // Who reads an approval request (its people) or a draft (its author): one rule, handed to every road that reads
  // records (record-access.ts `CONCERNED_TYPES`, services/approval-access.ts; security review 2026-12-13 #1).
  const fixedPayloads = createFixedPayloads(shared)
  const approvalAccess = createApprovalAccess({
    companyData: shared.companyData, fixed: fixedPayloads, actsFor,
    managedFolders: (companyId, userId) => permissionViews.managedFolders(companyId, userId),
  })
  // Who reads a sent mail (outbound-mail.md "Who reads a sent mail"): the company's setting, asked at every read.
  const mailVisibility = createMailVisibilityService(shared)
  const concerned = concernedReadingOf(shared.companyData, approvalAccess, {
    visibility: companyId => mailVisibility.levelOf(companyId),
    emailOf: userId => shared.accounts.byIds([userId]).get(userId)?.email ?? null,
  })
  const peopleNames = createPeopleNames({ memberships: repos.memberships, accounts: shared.accounts })
  // The Skill shelf and 自動の仕事 (jobs.md; composition/jobs.ts): definitions and approval (PR 3a);
  // occurrences and the server's operation below (PR 3b).
  // 「任せた仕事」 (shared/core/works.ts): the one record a task cut out of a consultation lives in; the member's session only.
  // The cloud is not offered to works until the dispatch's contract is wired (a work then runs on the PC only). Built below
  // the folders' check it shares with job proposals.
  // The existing folders a member's choice may name (job proposals, 任せた仕事's inputs).
  // Without the shared folder only a department or a place set up inside one (what the listing offers) exists — never any
  // text below a department (`folderExists` answers that, for permission rules): its parent's listing names it.
  const placeExists = async (companyId: string, path: string) => {
    if (companyFolders.has(companyId)) return permissionEditor.folderExists(companyId, path, permissionEditor.privatePlaceOf(companyId, path))
    const cut = path.lastIndexOf('/')
    const names = await permissionEditor.subfolders(companyId, cut < 0 ? '' : path.slice(0, cut))
    return names !== null && names.includes(path.slice(cut + 1))
  }
  const { skillShelf, jobs, jobProposals } = wireJobs({
    repos, shared, hasCompanyFolder: companyFolders.has, permissionViews, push, taskSettings,
    // A shelf Skill's `browser.yaml` changed: who published decides whether it counts as approved (bound late: built above).
    shelfChanged: (member, item, versions) => browser.browserSkills.shelfChanged(member, item, versions),
    // Member proposals (jobs.md "Member proposals"): the existing folders a candidate may name.
    placeExists,
    placeFolders: (companyId, path) => permissionEditor.subfolders(companyId, path),
    // A pause / the company's stop holds the occurrences (jobs.md "Held"); bound late: built below.
    occurrenceHolds: {
      holdDue: (companyId, jobId, code) => jobOccurrences.holdDue(companyId, jobId, code),
      holdPassedSlot: (companyId, jobId, code) => jobOccurrences.holdPassedSlot(companyId, jobId, code),
    },
    // A deliverable place outside (jobs.md): its connector answers; bound late (built below).
    places: { live: (companyId, userId, place) => deliveryPlaces.live(companyId, userId, place) },
    // 「もう一度」 on an owner / admin's occurrence view (jobs.md "「もう一度」"); bound late (built below).
    occurrenceRetry: (member, occ) => jobRetry.viewFor(member, occ),
    // Event-triggered jobs (jobs.md): the states a business plugin runs as 「AI の番」 (never a trigger's); built below.
    aiStepStates: (companyId, type) => pluginsLane.pluginSteps.aiStepStates(companyId, type),
    // 「自動の仕事」's 準備の答え (PR 4): the business plugins' triggered steps; bound late (built below).
    automationSteps: companyId => pluginsLane.pluginSteps.stepJobs.automationSteps(companyId),
    // …and the AI's emergency stop of the person each job runs as (the run's claim asks the same: ai-runs.ts).
    aiStops: member => agentStops.policyFor(member),
  })
  // 「会社で使えるようにする」 (composition/browser.ts): after the Skill shelf it publishes to.
  const browserSkillRequests = wireBrowserSkillRequests({ shared, push, memberships: repos.memberships, agentBrowser, browser, hasCompanyFolder: companyFolders.has, skillShelf })
  const { works, worksSweep } = wireWorks({
    conn, shared, runners: memberRunners, memberships: repos.memberships, companies: repos.companies, placeExists, agentStops,
    recordRuns,
    // Built below; called only after construction.
    memberOf: (companyId, userId) => access.memberOf(companyId, userId),
    serviceRecords: () => serviceRecords, aiRuns: () => aiRuns, cloud: () => cloud,
  })
  const notifications = createNotificationService({
    ...shared,
    concerned,
    jobNoticeOf: (member, jobId) => jobs.noticeJob(member, jobId),
    // 「OK を省く」's digest and stop (services/ok-waivers.ts); bound late: built below.
    okWaiverNoticeOf: (member, dedupeKey) => okWaivers.noticeText(member, dedupeKey),
    ...browserNoticeTexts(browser, browserSkillRequests),
    runQuestionNoticeOf: (member, dedupeKey) => runQuestions.noticeOf(member, dedupeKey),
    stepNotStartedNoticeOf: (member, dedupeKey) => stepArrivals.noticeText(member, dedupeKey),
    reminderNoticeOf: (member, dedupeKey) => entrustedReminders.noticeText(member, dedupeKey),
      watchNoticeOf: (member, dedupeKey) => siteWatches.notice(member, dedupeKey),
    jobOccurrenceNoticeOf: (member, jobId, occurrenceId) => jobs.occurrenceNotice(member, jobId, occurrenceId),
    jobChainStoppedOf: (member, jobId, at) => jobs.chainStopNotice(member, jobId, at),
    jobDayLimitOf: (member, jobId) => jobs.dayLimitNotice(member, jobId),
    jobSetDeclinedOf: (member, jobId, occurrenceId) => setDeclinedNotice(shared.companyData.forCompany(member.companyId), member, jobId, occurrenceId),
    jobAcceptNoticeOf: (member, jobId, version) => jobs.acceptNotice(member, jobId, version),
    jobProposalNoticeOf: (member, proposalId) => jobProposals.proposalNotice(member, proposalId),
    jobProposalReturnedOf: (member, proposalId) => jobProposals.proposalReturned(member, proposalId),
    coverOf: (companyId, userId) => absences.coverOf(companyId, userId),
    managersOf: (companyId, userId) => absences.managersOf(companyId, userId),
    activeAbsences: companyId => absences.activeToday(companyId),
    // 「今日のあなたの番」 (the clock): every member, and whom each covers today (their あなたの番 has those too).
    membersOf: companyId => repos.memberships.listByCompany(companyId).map(m => m.user_id),
    actsFor,
    push: (companyId, userIds) => push.notify(companyId, userIds, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) }),
    // No per-company zone yet (calendar.md): the one place a setting would replace.
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    holidaysOf: companyId => taskSettings.settingsOf(companyId).companyHolidays.map(h => h.date),
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    // 大事な知らせを Slack の DM で (lane A, composition/connectors.ts): called after construction only.
    outside: (companyId, rows, together) => connectorsLane.noticesOutside(companyId, rows, together),
    // A feature turned off writes none of its notices, nor any about its 「見るだけ」 records.
    noticeOff: (companyId, kind, recordType) => noticeTurnedOff(features.of(companyId), kind, recordType) || (recordType !== null && retirementOf(companyId, recordType) !== null),
    // A nudge about such a record is refused in the migration's words (not the feature's).
    typeRetirement: retirementOf,
    // Whether what follows a meeting still has not begun; the plugins lane is built below, asked only after construction.
    stillNotStarted: (member, meetingId) => pluginsLane.pluginSteps.stillNotStarted(member, meetingId),
    // Nor what its recipient turned off for themselves (「画面に出す物」, tasks.md).
    hiddenFrom: createRecordSwitchNotices({ companyData: shared.companyData, hiddenKinds: recordSwitches.hiddenKinds }),
    // A restore's notice names the company's connectors (outside-words.ts); bound late: built below.
    connectorNamesOf: companyId => plugins.connectorNames(companyId),
    // A connector whose key its service refuses, while it still does; built below too.
    keyRefusedNoticeOf: (member, dedupeKey) => {
      const connectorId = plugins.keyRefusedIn(member, dedupeKey)
      return connectorId === null ? null : keyRefusedText(plugins.outsideLabel(member.companyId, connectorId))
    },
    // 「AI が変えました」 says where the AI wrote (outside-words.ts); bound late too.
    outsideLabelOf: (companyId, pluginId) => plugins.outsideLabel(companyId, pluginId),
    // …and the company spreadsheets that already hold that version (sheet-copies.ts); built below, called only after construction.
    sheetsWrittenOf: (companyId, pluginId, recordId, version, fields, memo) => sheetCopies.writtenAt(companyId, pluginId, recordId, version, fields, memo),
    // A refused push's notice says the limits in force (push-check.md "Limits on receiving").
    pushLimits: () => pushLimits(),
  })
  /** The engine's notify: the notices of the people an entry concerns (the push signal is `recordChanged`'s). */
  const notifyRecords = (companyId: string, userIds: string[], change?: RecordChange) => {
    if (!change) return
    try { notifications.recordChange(companyId, userIds, change) } catch (err) { logError('notifications', 'Writing notices failed', err, { company: logId(companyId) }) }
  }
  // The `records` push signal: every connected member who reads the changed record now (records.md, notifications.md).
  const recordChanged = createRecordSignal({ ...shared, concerned, memberships: repos.memberships, push })
  // After a ledger entry: a copy into a company spreadsheet as the entry's actor (services/sheet-copies.ts `follow`),
  // reached once that service is built below (called only after construction).
  let followSheets: ((companyId: string, entry: RecordChange['entry']) => void) | null = null
  // What a sent mail finishes may have waited for this entry (mail/outbound-mail.ts `recordWritten`; built below too).
  let followSentMails: ((companyId: string, change: RecordChange) => void) | null = null
  // A question of a turn the record has left ends with it (services/run-questions.ts `workMoved`; built below too).
  let followQuestions: ((companyId: string, entry: RecordChange['entry']) => void) | null = null
  const recordWritten = (companyId: string, change: RecordChange) => {
    try { followQuestions?.(companyId, change.entry) } catch (err) { logError('records', 'Ending a question of a moved work failed', err, { company: logId(companyId) }) }
    followSheets?.(companyId, change.entry)
    followSentMails?.(companyId, change)
  }
  // Acceptance (引き受け, records.md "Acceptance"): the company's setting decides when a request waits.
  const taskAcceptance = createTaskAcceptance({ ...shared, settingsOf: companyId => taskSettings.settingsOf(companyId) })
  // Which app builds members run (built here: the record engine's 全社 gate asks it; records.md "全社 is a choice").
  const clientActivity = createClientActivityService({ ...repos, ...shared })
  // 業務の関数's confirmed answers: kept by the door's writes, named by a record's 経緯.
  const computeConfirmations = sqliteComputeConfirmations(conn)
  /** The company's clock and its own holidays. */
  const companyDay = (companyId: string) => ({
    now: companyNow(shared.clock.nowMs(), DEFAULT_COMPANY_TIME_ZONE),
    holidays: taskSettings.settingsOf(companyId).companyHolidays.map(h => h.date),
  })
  const recordEngine = createRecordEngine({
    ...shared,
    // The function's name only to who uses its plugin: a reader of the record may be somebody else.
    computedFields: (member, recordId) => computeConfirmations.fieldsOf(member.companyId, recordId).flatMap(r => {
      const label = (pluginUse.uses(member, r.pluginId) ? pluginShelf.find(member.companyId, r.pluginId, r.pluginVersion)?.pkg.manifest.compute?.[r.name]?.label : null) ?? '計算'
      return Object.keys(r.fields).map(field => ({ version: r.targetVersion, field, label }))
    }),
    concerned,
    files: gitRecordFileWriter(),
    // A linked file's version now (record-engine/reviewed-files.ts), for the OK of 「見てもらう」 and an OK request's: git for
    // company files, the looking member's own Google permission for Drive files (the Google connector, built below; called
    // after construction only).
    handedFiles: {
      blobAt: gitBlobAt,
      driveNow: (member, fileId) => googleDrive.versionNow(member, fileId),
    },
    // Is a folder in the company folder? (audit B-M1: a missing one answers like a private one.)
    // Without the shared folder (services/company-folder.ts) the places are the departments (and below them).
    folderExists: async (companyId, path) => {
      if (!companyFolders.has(companyId)) return companyFolders.departmentPlaceOf(companyId, path) !== null
      return repoStore.companyRepoExists(companyId) ? (await repoStore.resolveFolder(companyId, path)) !== null : null
    },
    hasCompanyFolder: companyFolders.has,
    managedFolders: (companyId, userId) => permissionViews.managedFolders(companyId, userId),
    isMember: (companyId, userId) => access.memberOf(companyId, userId) !== null,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    notify: notifyRecords,
    recordChanged,
    recordWritten,
    actsFor,
    autoAccepts: taskAcceptance.autoAccepts,
    // A meeting output's item key → its id: what one reading made is made once (minutes.md).
    tokenDigest: sha256TokenDigest,
    // 「もう返した」 drops the prepared reply drafts (inbox.md; lane B, built below; called after construction only).
    afterAct: (companyId, change) => {
      inboxLane.inbox.afterAct(companyId, change)
      inboxLane.replySchedules?.afterAct(companyId, change)
      // A meeting just read: its 「議事録を確認する」 for the assignee (minutes.md "The review task"; built below).
      minutesReview.afterAct(companyId, change)
      // The checker finished the 「確かめる」 of a 任せた仕事: the work is done.
      works.checkActed(companyId, change)
    },
    // 会議から AI が作るやること: 案として出す / 自動で作る (records.md "Task version 11").
    proposesFromMeeting: companyId => taskSettings.settingsOf(companyId).meetingTasks === 'propose',
    // 返事待ち's default 見込み (records.md "Task version 12"): the company's day and holidays.
    companyDay,
    // A task the AI makes from a message gets a due: the message's deadline, else this 目安 (inbox.md).
    replyGuideline: (companyId, receivedAt) => {
      const s = taskSettings.settingsOf(companyId)
      return replyTarget(receivedAt, s.reply, s.companyHolidays.map(h => h.date)).date
    },
    featureOff: typeOff,
    typeRetirement: retirementOf,
    ownAiMakes,
    typeAudience,
    typePlace: (companyId, type) => plugins.typePlace(companyId, type),
    // 「AI に完了を頼めるようにする」: the member's own switch (records.md "The AI at the member's request").
    aiAskedOn: (companyId, userId) => workSwitches.isOn(companyId, userId, 'aiCompletes'),
    // The execution run's fence at the write (records.md "Execution runs"; built below, called only after construction).
    runFence: (member, run, writing) => aiRuns.writeFence(member, run, writing),
    // 全社 is a choice: nothing given is refused once every active member's app names 全社 explicitly (records.md);
    // never while no released app does (the cutoff unset), whoever is active.
    placeRequired: companyId => explicitPlaceClientCutoff() !== null && clientActivity.activeMembersSupport(companyId, v => sendsExplicitPlace(v)),
  })

  // The engine's entry for the core services of milestone 4 (minutes, approvals, outbound mail,
  // decisions): handed to those services only, never to a route (records.md "Service writer").
  const serviceRecords = createServiceRecordWriter({
    ...shared,
    featureOff: typeOff,
    isMember: (companyId, userId) => access.memberOf(companyId, userId) !== null,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    notify: notifyRecords,
    recordChanged,
    recordWritten,
  })
  const minutesReview = createMinutesReview({ companyData: shared.companyData, writer: serviceRecords, tokenDigest: sha256TokenDigest, runsFor: (c, u) => meetingsRunFor(c, u) && recordRuns(c, u, 'tasks'),
  })
  // The content store's eraser: only the server clock's retention run here (no route; records.md).
  const contentEraser = sqliteRecordContentEraser(conn)
  const decisions = createDecisionService({
    concerned,
    ...shared,
    enabled: featureOn('decisions'),
    ownAiMakes,
    writer: serviceRecords,
    tokenDigest: sha256TokenDigest,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
  })

  // Connector and business plugins (composition/plugins.ts): the shelf, the installs, the connector and what goes through it.
  const { pluginConnector, ...pluginServices } = wirePluginServices({
    shared, repos, pluginsDir: options.pluginsDir !== undefined ? options.pluginsDir : PLUGINS_DIR, upstream, brokerVault, keyBroker, agentStops, agentEvents, features, autoRunOf, concerned,
    memberOf: access.memberOf, managedFolders: (companyId, userId) => permissionViews.managedFolders(companyId, userId),
    typeRetirement: retirementOf, readAgain, notify: notifyRecords, tellTogether: notifications.tellTogether, recordChanged, recordWritten,
    noticesChanged: (companyId, userIds) => push.notify(companyId, userIds, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) }),
    // Built below; called only after construction.
    records: () => records, identities: () => inboxLane.identities, aiRuns: () => aiRuns,
    stepsListening: companyId => stepArrivals.pluginsListening(companyId),
  })
  const { pluginShelf, pluginUse, plugins, pluginAudiences, pluginImport, pluginOperations, outsideWorks, outsidePolls } = pluginServices

  // Approval requests with fixed content (milestone 4 G6, approvals.md): the service writer and the
  // operations' approval seam are handed to it only; its routes take a session (no AI route approves).
  // 出どころ (source-slots.ts): one rule for what work came from, shared by approvals and outbound mail.
  const sourceSlots = createSourceSlots(shared)
  // 見られる人; the plugins lane is built below, asked only after construction.
  const viewers = createViewersService({ ...repos, ...shared, concerned, hasCompanyFolder: companyFolders.has, roleLabel: (companyId, type, role) => pluginsLane.pluginRoles.resolver.labelOnType(companyId, type, role) })
  const approvals = createApprovalService({
    readersOf: viewers.ofRow,
    slots: sourceSlots,
    memberName: (companyId, userId) => (repos.memberships.listByCompany(companyId).some(m => m.user_id === userId) ? shared.accounts.byIds([userId]).get(userId)?.name ?? null : null),
    ...shared,
    writer: serviceRecords,
    fixed: fixedPayloads,
    access: approvalAccess,
    concerned,
    operations: pluginOperations,
    decisions,
    decisionsOn: featureOn('decisions'),
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    admins: companyId => repos.memberships.listByCompany(companyId).filter(m => m.role === 'owner' || m.role === 'admin').map(m => m.user_id),
    managedFolders: (companyId, userId) => permissionViews.managedFolders(companyId, userId),
    actsFor,
    plugin: async (companyId, pluginId) => {
      const r = await plugins.active(companyId, pluginId, { collectingFacts: true })
      return r.ok ? r.plugin : null
    },
    outsideWords: (companyId, pluginId) => plugins.outsideWordsFor(companyId, pluginId),
    // An OK request's action (a type rule's `ok_by`): the engine's plan, and the approved write — the one place an OK is handed to it.
    actions: {
      plan: (m, actor, recordId, action, b) => recordEngine.planAct(m, actor, recordId, action, b),
      act: (m, actor, recordId, action, b, held, approved) => recordEngine.act(m, actor, recordId, action, b, held, approved),
    },
    linkedFiles: recordEngine.linkedFiles,
    requestWords: recordEngine.requestWords,
    typeOwner: (companyId, type) => plugins.typeOwner(companyId, type),
    pluginLabel: (companyId, pluginId) => {
      const install = shared.companyData.forCompany(companyId).plugins.install(pluginId)
      return install ? pluginShelf.find(companyId, pluginId, install.version)?.pkg.manifest.label ?? null : null
    },
  })

  // 「OK を省く」 (design 「承認から自動へ」 12/23): given on the card after an OK or in its list (a session only), counted from
  // the approvals of type rules, judged at every write by the engine (`okWaiverFor`); the clock ends lapsed ones and tells.
  const okWaivers = createOkWaiverService({
    ...shared,
    givesOkOn: (member, recordId, by) => recordEngine.givesOkOn(member, recordId, by),
    okRowOf: (member, recordId, fields) => recordEngine.okRowOf(member, recordId, fields),
    typeOwner: (companyId, type) => plugins.typeOwner(companyId, type),
    pluginLabel: (companyId, pluginId) => {
      const install = shared.companyData.forCompany(companyId).plugins.install(pluginId)
      return install ? pluginShelf.find(companyId, pluginId, install.version)?.pkg.manifest.label ?? null : null
    },
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
  })

  const pluginMappingCheck = wirePluginMappingCheck({ shared, plugins, pluginConnector, memberOf: access.memberOf })

  // Google (composition/google.ts): the one Google client, members' own OAuth permissions, the connector,
  // the relay with the member's own permission, Drive, and a job's deliverable places outside ACB.
  const { googleClient, memberOAuth, googleConnector, googleRelay, googleDrive, googleDriveView, deliveryPlaces, spreadsheetCells } = wireGoogle({
    conn, shared, brokerVault, upstream, practiceList, brokerKeys: repos.brokerKeys, agentEventRows: repos.agentEvents,
    agentEvents, agentStops, pluginShelf, memberOf: access.memberOf, readIncoming, taskSettings, workSwitches, recordEngine,
    dayOf: brokerDayOf, publicUrl,
    // The execution run's fence right before a put leaves (google-drive.md; built below, called only after construction).
    runFence: (member, run) => aiRuns.writeFence(member, run),
  })

  // Copies of records into ACB's own tab of a company spreadsheet (services/sheet-copies.ts), with the actor's own
  // Google permission through the relay (its stops, switch and cap). Called after every ledger entry (`recordWritten` → `follow`).
  const sheetCopies = createSheetCopyService({
    ...shared,
    cells: spreadsheetCells,
    sheetsFor: (companyId, type) => plugins.sheetsFor(companyId, type),
    ...createSheetCopyReach({ companyData: shared.companyData, memberships: repos.memberships, roleOf: (co, u) => access.memberOf(co, u)?.role ?? null, memberOf: (co, u) => access.memberOf(co, u) }),
    runNow: (companyId, runId) => shared.companyData.forCompany(companyId).aiRuns.byId(runId) ?? null,
    keepsSheets: (companyId, userId) => FULL_ACCESS_ROLES.has(access.memberOf(companyId, userId)?.role ?? ''),
    pluginSheets: (companyId, pluginId) => plugins.sheetsOf(companyId, pluginId),
  })
  followSheets = (companyId, entry) => sheetCopies.follow(companyId, entry)
  sweepSheets = companyId => sheetCopies.sweep(companyId)

  // The core roles (connector-roles.md): Google registers as a built-in core connector; the core
  // services below ask a role (予定を読む, 会議の記録を読む, メールを送る), never Google (composition/connectors.ts).
  const coreConnectors = wireCoreConnectors({ ...shared, googleClient, googleConnector })

  // Meetings (composition/meetings.ts): the minutes intake (minutes.md), 「同じ…です」's meeting link, 「今日の予定」 (calendar.md).
  // The member's own grant may put events on their calendar (asked without a call).
  const calendarWritable = (companyId: string, userId: string): boolean => {
    const connectors = shared.companyData.forCompany(companyId).connectors
    const client = connectors.client()
    return googleCalendarWritable(client ? { ...client, readIncomingAllowed: false } : null, connectors.grant('google', userId))
  }
  const { minutes, calendar } = wireMeetings({
    calendarWritable,
    shared, memberships: repos.memberships, serviceRecords, approvals, act: recordEngine.act,
    roleProviders: coreConnectors.roleProviders,
    meetingsOn: featureOn('meetings'),
    projectsOn: featureOn('projects'),
    meetingsRunFor,
    typesNotSuggested: member => pluginUse.typesNotUsed(member),
    // 名寄せ (identity.md): built below with the inbox lane; called only after construction.
    resolveAddress: (member, address) => inboxLane.identities.resolveAddress(member, address),
    afterAction: (member, actor, done) => recordEngine.afterAction(member, actor, done),
    // Built below; called only after construction.
    readingAskedAgain: (companyId, recordId) => aiRuns.askedAgain(companyId, recordId, 'minutes-reading'),
    readingClaimed: (companyId, recordId) => aiRuns.claimedNow(companyId, recordId, 'minutes-reading'),
    holidaysOf: companyId => taskSettings.settingsOf(companyId).companyHolidays.map(h => h.date),
  })

  // Outbound mail (milestone 4 G8, outbound-mail.md; composition/outbound-mail.ts).
  const { outboundMail } = wireOutboundMail({
    corrections: approvals.corrections,
    openBefore: (member, messageId) => preparedPress.openBefore(member, messageId),
    shared, companies: repos.companies, memberships: repos.memberships, memberOf: access.memberOf,
    sourceSlots, serviceRecords, fixedPayloads, minutes, pluginImport, taskSettings,
    roleProviders: coreConnectors.roleProviders,
    inboxOn: featureOn('inbox'),
    // The inbox lane is built below; called only after construction (a draft's view).
    scheduleOnCalendar: (companyId, userId, interactionId, recipients) => inboxLane.inbox.replyTimeWouldBePut(companyId, userId, interactionId, recipients),
    // A record's document for a mail, through the operations' door (all built below; called only after construction).
    documents: {
      typeOf: (member, recordId) => { const r = records.detailNow(member, recordId); return r.ok ? r.value.record.type : null },
      plugins: async companyId => (await pluginsLane.pluginDistribution.pluginsFor(companyId)).filter(p => p.use === 'current').flatMap(p => {
        const found = pluginShelf.find(companyId, p.id, p.version)
        return found ? [{ id: p.id, version: p.version, manifest: found.pkg.manifest }] : []
      }),
      make: (member, plugin, args) => inboxLane.operationsDoor.outboundMail(member, { pluginId: plugin.id, version: plugin.version, args }),
    },
    // A PDF kept in the member's Drive and linked to a mail's case (called only after construction).
    linked: { record: (member, recordId) => records.detailNow(member, recordId), pdf: googleDrive.pdfForMail },
    concerned,
    calendarGrantNow: (companyId, userId) => googleClient.callableNow(companyId, userId, GOOGLE_SCOPE.calendarEventsReadonly),
    mailReadNow: (companyId, userId) => googleClient.callableNow(companyId, userId, GOOGLE_SCOPE.gmailReadonly),
    // A run's step that declares one mail in its `sends:` (as the plugin is installed now, like the set it fills).
    oneMailOfRun: async (companyId, runId) => {
      const run = shared.companyData.forCompany(companyId).aiRuns.byId(runId)
      const bound = run ? parsePluginRunStep(run.step) : null
      if (!run || !bound) return false
      // The answer to one answer.
      if (stepArrivals.replyBound({ companyId, userId: run.userId }, runId)) return true
      return sendsOneMail((await plugins.stepSends(companyId, bound.pluginId).catch(() => null))?.sends(bound.step))
    },
    replyBound: (member, runId) => stepArrivals.replyBound(member, runId),
    readsAnswers: (member, recordId) => stepArrivals.readsAnswers(member, recordId),
    reviewDoneAwaited: (companyId, userId) => jobs.awaitsReviewDone(companyId, userId),
    sentOfRun: (member, runId) => pluginsLane.pluginSteps.pressed(member, { runId }),
    onSent: { tells: (member, id) => pluginsLane.pluginSteps.afterSent(member, id), moves: (member, id) => pluginsLane.pluginSteps.moveSent(member, id) },
  })

  const records = createRecordService({
    ...shared, concerned, indexer: recordIndexer, recordFiles, actsFor, whoMay: (member, recordId, actions) => recordEngine.whoMay(member, recordId, actions),
    shownHistory: (member, recordId) => recordEngine.shownHistory(member, recordId),
    features: companyId => features.of(companyId),
    retirements: companyId => typeRetirement.retirements(companyId),
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    membersOf: companyId => repos.memberships.listByCompany(companyId).flatMap(m => access.memberOf(companyId, m.user_id) ?? []),
    // A run of required work (F20) is not told to hold back the kinds the company requires it to make.
    onlyWhenAsked: (member, runId) => {
      const work = runId ? workOfRun(shared.companyData, member.companyId, runId) : null
      return AI_MADE_RECORD_SWITCHES.filter(s => !recordRuns(member.companyId, member.userId, s)
        && (work === null || recordSwitchWork.stops(member.companyId, member.userId, s, work)))
    },
    // A meeting's reading with nobody present follows the member's own 会議 (「画面に出す物」), unless they pressed ［AI に読ませる］.
    // An answer a business's step is about to read, or reads, is left to it.
    aiTakesUp: (member, record) => minutes.aiTakesUp(member, record) && !stepArrivals.holds(member, record),
    // A 相手 across 案件 (query `actor`): its 名寄せ as the caller sees it (the lane is built below, called only after construction).
    sameActor: (member, ids, leaveOut) => inboxLane.identities.sameActor(member, ids, leaveOut),
  })
  // Execution runs of 「AI の番」 (S10b, records.md "Execution runs"): the server stores and checks; the AI runs on the PC.
  // What a run works on (ports/run-subjects.ts): records only today — a core step by aiTurnOf, a
  // business plugin's step by the plugins lane (bound below in wirePluginsLane).
  const runSubjects = createRecordRunSubjects({
    aiTurnOf: (member, recordId, step) => records.aiTurnOf(member, recordId, step),
    stepEnded: ({ companyId, userId }) => push.notify(companyId, [userId], { kind: 'records', version: shared.ids.newToken().slice(0, 32) }),
    // An unfinished minutes reading goes back to 「届いた」 at once, as the run's doing (the app's step name).
    // A message's judgement that failed because its original is gone goes to its person (inbox.md "When the original is
    // gone"; the lane is built below and called only after construction).
    afterFailedRun: (member, run) => {
      if (run.step === 'minutes-reading') minutes.putBackAfterRun(member, run.recordId, run.id)
      void inboxLane.inbox.afterFailedTriage(member, run).catch(() => logWarn('inbox', 'source gone: check failed'))
    },
  })
  // A PC job's runs (jobs.md "The PC's claim", PR 5a): the occurrence's resolver behind the same port, and its turns.
  const jobRuns = createJobRuns({
    ...shared, concerned, jobs, writer: serviceRecords, tasksStopFor: jobStopsFor('tasks'),
    // A timed plugin step's job (bound late: the step jobs are built below, asked only per claim and call).
    timedSteps: { stepNow: (companyId, definition) => stepJobs.stepNow(companyId, definition), procedureOf: (companyId, definition) => stepJobs.procedureOf(companyId, definition) },
    // クラウド実行 Level 2–3: a run's confirmed steps, and whether the cloud continues an occurrence (bound late: the dispatch
    // is built below, called only after construction).
    steps: sqliteJobRunSteps(conn),
    continuing: (companyId, occurrenceId) => cloud.cloudDispatch.continuing(companyId, occurrenceId),
    // A `new_meetings` check (B PR 5a-2): the meetings the responsible person attended, as minutes knows them.
    meetings: (member, since, until, limit) => minutes.attendedSince(member, since, until, limit),
    // A deliverable place outside: usable at the claim; what the run put there linked to its やること after a done finish.
    places: {
      live: (companyId, userId, place) => deliveryPlaces.live(companyId, userId, place) !== null,
      linkToTask: (member, place, runId, recordId) => deliveryPlaces.linkToTask(member, place, runId, recordId),
      madeFile: (member, place, ref, runIds) => deliveryPlaces.madeFile(member, place, ref, runIds),
    },
    // Bound late: the occurrences' service is built below (called only after construction).
    notices: {
      writeNotice: (companyId, kind, occ) => jobOccurrences.writeNotice(companyId, kind, occ),
      tell: (companyId, userIds) => jobOccurrences.tell(companyId, userIds),
    },
    // Event occurrences run by the PC (stage 4b-1): their conditions and their end, the occurrences' (bound late).
    eventRuns: {
      eventCondition: (handle, occ, absentToo) => jobOccurrences.eventCondition(handle, occ, absentToo),
      endEvent: (companyId, occurrenceId, code) => jobOccurrences.endEvent(companyId, occurrenceId, code),
      eventEnded: (companyId, occ, made, code) => jobOccurrences.eventEnded(companyId, occ, made, code),
    },
  })
  const aiRuns = createAiRunService({
    ...shared, concerned, tokenDigest: sha256TokenDigest, subjects: runSubjectsByKind({
      record: runSubjects, occurrence: jobRuns.subjects, outsideWork: outsideWorks.runSubjects, work: works.runSubjects,
      // Lane C is built below: read only when a run is asked about.
      get stepArrival(): ReturnType<typeof runSubjectsByKind> { return stepArrivals.runSubjects },
    }),
    // The emergency stop: no run with nobody present starts while stopped; a renew is not refused (agent-stop.md).
    aiStops: member => agentStops.policyFor(member),
    // Bound late: built right below (called only after construction).
    continuationOf: (member, runId) => runQuestions.continuationOf(member, runId),
    questionsLeft: (companyId, run) => runQuestions.leftFor(companyId, run),
  })
  // 「人に聞いて続ける」: what a run that waits asked a colleague.
  const runQuestions = createRunQuestions({
    ...shared, waits: aiRuns.waits, memberOf: access.memberOf, actsFor, membersOf: companyId => repos.memberships.listByCompany(companyId).map(m => m.user_id),
    stoodInFor: (companyId, userId, at) => { const c = absences.coverAt(companyId, userId, at); return c?.kind === 'delegate' ? c.delegateId : null },
    workOf: (member, recordId) => { const work = records.detailNow(member, recordId); return work.ok ? { title: work.value.record.title } : null },
    nameOf: userId => shared.accounts.byIds([userId]).get(userId)?.name?.trim() || null,
    appAnswers: (companyId, userId) => RUN_QUESTIONS_APP_VERSION !== null
      && meetsMinimumAppVersion(repos.clientActivity.forCompany(companyId).get(userId)?.client_version, RUN_QUESTIONS_APP_VERSION),
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    holidaysOf: companyId => taskSettings.settingsOf(companyId).companyHolidays.map(h => h.date),
    changed: (companyId, userIds) => push.notify(companyId, userIds, { kind: 'records', version: shared.ids.newToken().slice(0, 32) }),
  })
  followQuestions = runQuestions.workMoved
  // 「もう一度」 of an occurrence (jobs.md, B PR 5b; composition/jobs.ts).
  const { jobRetry } = wireJobRetry({
    shared, jobs, agentStops, aiRuns, taskSettings,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    placeUsable: (companyId, userId, place) => deliveryPlaces.live(companyId, userId, place) !== null,
    // Bound late: the occurrences' service is built below (called only after construction).
    eventCondition: (handle, occ, absentToo) => jobOccurrences.eventCondition(handle, occ, absentToo),
    // Bound late too: the plugins' lane is built below.
    stepRunnable: (companyId, definition) => stepJobs.stepNow(companyId, definition) !== null,
  })

  // The parallel lanes (A connectors, B inbox, C plugins) wire their services in their own files
  // under composition/ (.claude/rules/server.md "Lane markers"); each lane edits
  // only its own call, and the marker lines keep the three calls apart for git.
  // lane A ▼
  // 任せた催促's notice outside ACB: the same words, after ACB's name.
  const reminderOutsideText = (companyId: string, row: NotificationRow) => {
    const text = row.kind === 'entrusted_reminder' ? entrustedReminders.noticeText({ companyId, userId: row.userId }, row.dedupeKey) : null
    return text === null ? null : `ACB：${text}`
  }
  // 見守り's: words of their own for outside, with nothing off the site's screen.
  const watchOutsideText = (companyId: string, row: NotificationRow) => {
    const text = row.kind === 'site_watch' ? siteWatches.notice({ companyId, userId: row.userId }, row.dedupeKey)?.outside ?? null : null
    return text === null ? null : `ACB：${text}`
  }
  const connectorsLane = wireConnectorsLane({
    concerned, recordlessNoticeText: (companyId, row) => browserRuns.loginWaits.outsideText(companyId, row) ?? reminderOutsideText(companyId, row) ?? watchOutsideText(companyId, row),
    conn, core: coreConnectors, ...shared, brokerVault, upstream, practiceList, memberOAuth,
    isMember: (companyId, userId) => access.memberOf(companyId, userId) !== null,
    operatorStopped: connectorId => pluginShelf.isStopped(connectorId, ''),
    shelf: pluginShelf,
    readsIncoming: readIncoming.on,
    // Whoever answers a member is not reminded on their behalf any more; of a message from anybody else nothing is done or kept.
    wroteInChat: (companyId, conversation, from) => entrustedReminders.heard(companyId, conversation, from),
    takesIncoming: (companyId, userId) => readIncoming.on(companyId, userId) && recordRuns(companyId, userId, 'messages'),
    // The inbox (lane B) is built below: called only after construction.
    internalDomains: companyId => inboxLane.inbox.internalDomains(companyId),
    insideAddress: (companyId, address) => inboxLane.inbox.insideAddress(companyId, address),
    recordCall: (companyId, userId, e) => {
      try {
        agentEvents.recordServerEvent(companyId, userId ?? 'acb:slack-bot', {
          agent: 'script',
          tool: `slack:${e.operation.slice(0, 60)}`,
          category: 'broker',
          target: { kind: 'broker', service: 'slack', host: e.host, path: e.operation.slice(0, 200), ...(e.status !== null ? { status: e.status } : {}) },
          decision: 'auto-allowed',
          outcome: e.ok ? 'ok' : 'error',
        })
      } catch {
        logWarn('slack', 'a call could not be recorded')
      }
    },
    publicUrl,
  })
  // A reply sent from the card (A4) is the company's own message in its 連絡's thread: the inbox (lane B,
  // built below; called only after construction) moves the 返事のお願い as for any reply of ours.
  // A reply that settled a meeting time its AI chose from her free time carries it (inbox.md "A meeting time the AI chose
  // for a reply"): the inbox decides whether it counts.
  followSentMails = outboundMail.recordWritten
  outboundMail.onReplySent(reply => { inboxLane.inbox.receiveOwnReply(reply.companyId, reply.userId, replyAsIncoming(reply), reply.schedule) })
  // A new mail sent with 「返事を待つ」 (outbound-mail.md "Waiting for their answer"): the inbox waits for their answer.
  outboundMail.onAwaitingReply(a => { inboxLane.inbox.awaitOwnMessage({ ...a, channel: 'email' }) })
  // A mail went out: the number it really has is read, so their answer is known by it (services/mail/sent-numbers.ts).
  outboundMail.onMailSent((companyId, userId) => { void inboxLane.inbox.readSentNumbers(companyId, userId) })
  // lane B ▼
  const inboxLane = wireInboxLane({
    conn, ...shared, memberships: repos.memberships, serviceRecords, contactEngine: recordEngine, concerned,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    taskSettings: companyId => taskSettings.settingsOf(companyId),
    inboxOn: featureOn('inbox'),
    takesFor: recordSwitches.takesMessages,
    ownAiMakes,
    replyCame: (companyId, reporterId, msg) => stepArrivals.replyCame(companyId, reporterId, msg),
    roles: connectorsLane.connectorRoles,
    onSlackSignal: listen => connectorsLane.onSlackSignal(listen),
    inboxSources: coreConnectors.inboxSources,
    mailReader: coreConnectors.roleProviders.mailReader,
    // 予定を入れる (inbox.md "A meeting time settled by her reply"): her own calendar, her own grant's write permission.
    calendarWriter: coreConnectors.roleProviders.calendarWriter,
    calendarReader: coreConnectors.roleProviders.calendar,
    calendarWritable,
    // Notification mails of connected services (inbox.md): Slack's only for a member whose grant reads.
    connectorReadsFor: (companyId, userId, connectorId) =>
      connectorId === BUILTIN_CONNECTORS.slack.id && readingConnected(companyId, userId).chat && readIncoming.on(companyId, userId),
    // After the member's own reply, tasks from that message are their AI's check only with 自動で進める on (inbox.md).
    autoRunFor: (companyId, userId) => workSwitches.isOn(companyId, userId, 'autoRun'),
    typeOff,
    pluginShelf,
    threadUnreadable: async (member, recordId) => {
      const r = await connectorsLane.threads.thread(member, recordId)
      return r.ok ? r.value.thread.unavailable?.reason ?? null : null
    },
    stoppedRun: (companyId, recordId, step) => aiRuns.stoppedOn(companyId, recordId, step),
    // What the business operations' door reaches (composition/operations.ts).
    bridge: operationsDoorDeps({
      shared, memberOf: access.memberOf, records, recordEngine, approvals, pluginShelf, pluginImport, pluginOperations, sheetCopies, outboundMail,
      peopleNames, works, roleProviders: coreConnectors.roleProviders, computeConfirmations,
      // Lane C is built below: called only after construction.
      pluginsLane: () => pluginsLane,
    }),
  })
  // lane C ▼
  const pluginsLane = wirePluginsLane({
    conn, companyData: shared.companyData, clock: shared.clock, ids: shared.ids, pluginShelf, agentPolicy, recordEngine, approvals, pluginOperations, runSubjects, actsFor,
    usesPlugin: (member, pluginId) => pluginUse.uses(member, pluginId), prepared: approvals.corrections,
    memberOf: access.memberOf, agentStops, isMember: (companyId, userId) => access.memberOf(companyId, userId) !== null,
    managedFolders: (companyId, userId) => permissionViews.managedFolders(companyId, userId),
    hasCompanyFolder: companyFolders.has,
    switchStops: stepSwitchStops,
    arrivals: {
      ids: shared.ids, transactions: shared.transactions, oneStepFrom: records.oneStepFrom, readByAllReaders: records.readByAllReaders, readersOf: records.readersOf, claimRun: aiRuns.claimArrival,
      runsByItself: (companyId, userId, stepKey) => autoRunOf(companyId, userId) === 'on' && !stepSwitchStops(companyId, userId, stepKey),
      tell: (companyId, notices) => { notifications.tellStepNotStarted(companyId, notices) },
      ourNumber: (sendId, from) => outboundMail.numberOf(sendId, from),
      readMail: async (companyId, userId, sourceRef) => {
        const id = inboxLane.inbox.mailAt(sourceRef)
        return id ? coreConnectors.roleProviders.mailReader.getMessage(companyId, userId, id) : { ok: false }
      },
      sentWords: (companyId, messageId, version) => outboundMail.wordsOf(companyId, messageId, version),
      appTakesReplies: (companyId, userId) => meetsMinimumAppVersion(repos.clientActivity.forCompany(companyId).get(userId)?.client_version, MAIL_REPLY_APP_VERSION),
      drafted: (member, interactionId, draftId) => inboxLane.inbox.drafted(member, interactionId, draftId),
    },
    standing: aiRuns.waits.standing,
    pluginsDir: options.pluginsDir !== undefined ? options.pluginsDir : PLUGINS_DIR, publicUrl, pluginTrustNow: options.pluginTrustNow,
    stepJobWrites: { saveStepJob: (...a) => jobs.saveStepJob(...a), retireStepJob: (...a) => jobs.retireStepJob(...a) },
    membersOf: companyId => repos.memberships.listByCompany(companyId).flatMap(m => access.memberOf(companyId, m.user_id) ?? []),
    foldersOf: (companyId, pluginId) => { const p = plugins.businessPlugin(companyId, pluginId); return p.ok ? p.value.folders : [] },
  })
  // lanes ▲
  approvals.useSteps({ callOf: (member, actor) => pluginsLane.pluginSteps.callOf(member, actor), pressed: (member, by) => pluginsLane.pluginSteps.pressed(member, by) })
  plugins.useComputeGate((member, actor, pluginId) => pluginsLane.pluginRunGate.mayCompute(member, actor, pluginId))
  plugins.useProgramGate((member, actor, pluginId) => pluginsLane.pluginRunGate.mayRunProgram(member, actor, pluginId))
  // A business plugin's step started by `when:` (schema 7): its one job, its responsible person chosen by an owner / admin.
  const { stepJobs, arrivals: stepArrivals } = pluginsLane.pluginSteps
  const approvalBatches = createApprovalBatches({
    approvals, settingOf: pluginsLane.pluginMoneyBatches.settingOf, timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
  })
  // 「確かめて1回押す」: what an AI run prepared (its own keyed operations), sent by its person's one press — through the
  // one approve and the one mail send, the mail only after the person's own requests were taken.
  const preparedPress = createPreparedPress({
    companyData: shared.companyData, corrections: approvals.corrections, runs: aiRuns,
    approvals, mail: outboundMail, newClaim: () => shared.ids.newToken().slice(0, 32),
    // The 案 offered beside a set are added by the type's own action, as the presser (every rule of adding one by hand).
    records: { whoMay: (m, id, actions) => recordEngine.whoMay(m, id, actions), act: (m, actor, id, action, b) => recordEngine.act(m, actor, id, action, b) },
    stepToCorrect: (m, recordId, runStep) => pluginsLane.pluginSteps.stepToCorrect(m, recordId, runStep),
    // The step's `sends:` as the plugin is installed now (its version and fingerprint are part of the set's hash).
    plugin: (companyId, pluginId) => plugins.stepSends(companyId, pluginId).catch(() => null),
  })

  // What one meeting's reading made twice: owner/admin list and merge (minutes.md "Outputs made once").
  const meetingOutputs = createMeetingOutputService({
    companyData: shared.companyData, act: (...a) => recordEngine.act(...a),
    members: companyId => repos.memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, role: m.role })),
  })

  // 自動の仕事の回 (jobs.md "The clock" / "The runner"): occurrences and the runner (composition/jobs.ts).
  const { jobOccurrences, jobRunner } = wireJobOccurrences({
    shared, companies: repos.companies, jobs, serviceRecords, push, taskSettings,
    roleOf: (companyId, userId) => access.memberOf(companyId, userId)?.role ?? null,
    placeUsable: (companyId, userId, place) => deliveryPlaces.live(companyId, userId, place) !== null,
    aiStepStates: (companyId, type) => pluginsLane.pluginSteps.aiStepStates(companyId, type),
    meetingsRunFor: (companyId, userId, jobId) => !jobStopsFor('meetings')(companyId, userId, jobId),
    tasksStopFor: jobStopsFor('tasks'),
    lastSeenAt: (companyId, userId) => repos.clientActivity.forCompany(companyId).get(userId)?.last_seen_at ?? null,
    timedSteps: {
      stepNow: (companyId, definition) => stepJobs.stepNow(companyId, definition),
      blockedByCompany: (companyId, definition) => stepJobs.blockedByCompany(companyId, definition),
    },
  })

  // クラウド実行 (composition/works.ts): a cloud job's occurrences and works handed to their members' own runners.
  const cloud = wireCloudRuns({ conn, shared, runners: memberRunners, memberOf: access.memberOf, agentStops, works, aiRuns, jobRuns, minutes, skillShelf, hasCompanyFolder: companyFolders.has })
  // 任せた催促: a member's reminders to colleagues, sent by itself while an outside matter waits (services/mail/entrusted-reminders.ts).
  const entrustedReminders = wireEntrustedReminders({
    shared, memberships: repos.memberships,
    memberOf: access.memberOf,
    recordOf(member, recordId) {
      const read = records.detailNow(member, recordId)
      return read.ok && !read.value.record.reduced ? read.value.record : null
    },
    chat: connectorsLane.chatSender,
    chatHeard: connectorsLane.chatHeard,
    receivingAllowed: companyId => workSwitchPoliciesOf(settingsWithFeatures(companyId)).readIncoming.allowed,
    holidaysOf: companyId => taskSettings.settingsOf(companyId).companyHolidays.map(h => h.date),
    noticesWritten: (companyId, rows) => {
      push.notify(companyId, rows.map(r => r.userId), { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) })
      connectorsLane.noticesOutside(companyId, rows)
    },
  })

  // 見守り: tells the member what came of what they watch; sends nothing to anybody (services/site-watches.ts).
  const siteWatches = wireSiteWatches({
    shared, memberOf: access.memberOf,
    reads(member, recordId) {
      const read = records.detailNow(member, recordId)
      return read.ok && !read.value.record.reduced
    },
    noticesWritten: (companyId, rows) => {
      push.notify(companyId, rows.map(r => r.userId), { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) })
      connectorsLane.noticesOutside(companyId, rows)
    },
  })

  // After a restore (deployment.md "After a restore"): jobs and the AI stopped, owners / admins told. The operator's
  // CLI only (cli/company-archive.ts); no route calls it.
  const restorePause = createRestorePause({
    ...repos, ...shared,
    holdDue: companyId => jobOccurrences.holdDue(companyId, null, 'COMPANY_STOPPED'),
    stopReminders: companyId => entrustedReminders.stopAfterRestore(companyId),
    stopsChanged: companyId => agentPolicy.announce(companyId),
    noticesChanged: (companyId, userIds) => push.notify(companyId, userIds, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) }),
    connectorNamesOf: companyId => plugins.connectorNames(companyId),
  })

  // The limits on receiving a push (push-check.md "Limits on receiving"): git-http asks before it starts git.
  const pushLimitsService = createPushLimits({
    ...repos, ...shared,
    disk: statfsDiskSpace(REPOS_DIR),
    limits: () => pushLimits(),
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    noticesChanged: (companyId, userIds) => push.notify(companyId, userIds, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) }),
  })

  // 「気になる動き」 (security-alerts.md): the clock's sweep, git-http's download counter, sign-in (app.ts).
  const securityAlerts = createSecurityAlertService({
    ...repos, ...shared,
    brokerDay: brokerDayOf,
    timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    userIdOfEmail: betterAuthAccountIdByEmail(),
    companiesOf: userId => repos.memberships.companyIdsOf(userId),
    // The notices' Slack DM (owners / admins who connected Slack), only when the company turned it on.
    sendDm: (companyId, userId, text) => connectorsLane.slackConnector.sendNoticeDm(companyId, userId, text),
  })

  const bundleKinds = createBundleKinds({ companyData: shared.companyData, shelf: pluginShelf, settingsOf: companyId => taskSettings.settingsOf(companyId), projectsOn: featureOn('projects') })
  return {
    cloudRuns: cloud.cloudRuns,
    cloudHandover: cloud.cloudHandover,
    cloudRunnerConnection: cloud.cloudRunnerConnection,
    ...connectorsLane,
    ...inboxLane,
    ...pluginsLane,
    access,
    outboundMail,
    restorePause,
    entrustedReminders,
    siteWatches,
    pushLimits: pushLimitsService,
    googleClient,
    googleConnector,
    googleDrive,
    googleDriveView,
    googleRelay,
    memberOAuth,
    minutes,
    calendar,
    ...pluginServices,
    pluginMappingCheck,
    approvals,
    approvalBatches,
    preparedPress,
    okWaivers,
    runQuestions,
    workStories: records.workStories({ transactions: shared.transactions, writer: serviceRecords, typeOff, invite: recordEngine.invite, companyDay, isMember: (companyId, userId) => access.memberOf(companyId, userId) !== null }),
    // Where a plugin's sheet is copied: the admin's choice, and emptying rows left behind (services/sheet-copies.ts).
    sheetCopies,
    stepJobs,
    stepArrivals,
    fixedPayloads,
    companies: createCompanyService({ ...repos, ...shared, repoStore, trackReaderChange,
      creationPolicy: companyCreationPolicyFromEnv(),
      isOperator: userId => operatorUserIds().has(userId),
      indexRecords: companyId => recordIndexer.schedule(companyId),
      // The responsible person of a scheduled job left or lost rights: the job pauses (jobs.md).
      onMemberLeft: (companyId, userId, actorId) => {
        // Their waiting proposals of a time job are withdrawn first (jobs.md "Member proposals"), so the pause skips them.
        jobProposals.memberLeft(companyId, userId, actorId)
        jobs.memberLeft(companyId, userId, actorId)
        // …and what they had in 「ブラウザ操作」 closes.
        browserMemberLeft(browser, companyId, userId, actorId)
        // …and nothing they entrusted to be sent in their name goes on.
        entrustedReminders.ownerLeft(companyId, userId)
        siteWatches.ownerLeft(companyId, userId)
      },
      onRoleChanged: (companyId, userId, actorId) => jobs.roleChanged(companyId, userId, actorId),
    }),
    /**
     * At start (index.ts): index every company without the shared folder, so a new server build's
     * core types reach them (a company with the folder gets them at its next push). Never rejects.
     */
    indexCompaniesWithoutFolder: () => Promise.all(repos.companies.allIds().filter(id => !companyFolders.has(id)).map(id => recordIndexer.schedule(id))).then(() => undefined),
    invitations: createInvitationService({ ...repos, ...shared, trackReaderChange }),
    departments: createDepartmentService({ ...repos, ...shared, repoStore, companyFolders }),
    taskSettings,
    features,
    recordSwitches,
    recordSwitchWork,
    // 「使う機能」's one choice per kind: its feature and 最初の値 in one transaction (services/record-use.ts).
    recordUse: createRecordUse({ transactions: shared.transactions, features, recordSwitches }),
    workSwitches,
    // 見られる人 for the lists (records.md "Who can see it").
    viewers,
    // The server clock (notifications.md "The server clock"): started once per process by index.ts.
    serverClock: createServerClock({
      // Scheduled jobs (jobs.md): occurrences first for every company, then the runner, not awaited.
      makeOccurrences: companyId => jobOccurrences.makeOccurrences(companyId),
      // Cloud jobs: a short reservation per company, then the starts asked without waiting (services/jobs/cloud-dispatch.ts).
      dispatchCloud: companyId => {
        const made = cloud.cloudDispatch.scan(companyId)
        void cloud.cloudDispatch.startReserved(companyId)
        return made
      },
      startJobRunner: () => { void jobRunner.runOnce() },
      // 「OK を省く」: lapsed waivers end, their givers and the previous day's digests are told (services/ok-waivers.ts).
      okWaiverSweep: companyId => {
        const told = okWaivers.sweep(companyId)
        if (told.length > 0) push.notify(companyId, told, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) })
        return told.length
      },
      reminderSweep: companyId => entrustedReminders.sweep(companyId),
      watchSweep: companyId => siteWatches.sweep(companyId),
      remindQuestions: companyId => runQuestions.remind(companyId),
      ...shared,
      companyIds: () => repos.companies.allIds(),
      writer: serviceRecords,
      // Rows of records that no longer go to everyone, emptied from the company spreadsheets (coalesced per company).
      sheetSweep: companyId => sweepSheetsSoon(companyId),
      notifications,
      startLate: async (companyId, limit) => notifications.tellNotStarted(companyId, await pluginsLane.pluginSteps.startLate(companyId, limit)),
      // The AI's turn runs on the assignee's PC: their own 自動で進める (work-switches.ts).
      autoRunFor: (companyId, assignee) => workSwitches.isOn(companyId, assignee, 'autoRun'),
      timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
      // The content store's retention (records.md "The content store"): reason `retention`, per company.
      expireContent: companyId => contentEraser.eraseExpired(companyId, shared.clock.now()).length,
      // 来た連絡 (inbox.md): connect members who can be read now, then read each one's new mail.
      // First the messages already stuck with their original gone (inbox.md "When the original is gone"): needs no mailbox.
      pollInbox: async (companyId, between) => {
        await inboxLane.inbox.settleStuck(companyId, between).catch(() => logWarn('inbox', 'stuck messages: check failed'))
        // Meeting times her reply settled: retries and the watch for the counterpart's invitation (a few per company).
        await inboxLane.replySchedules?.sweep(companyId).catch(() => logWarn('inbox', 'reply schedules: sweep failed'))
        return inboxLane.inbox.pollCompany(companyId, between)
      },
      // Meetings found on the members' calendars, seen by their attendees (minutes.md).
      pollMeetings: (companyId, between) => minutes.pollCompany(companyId, between),
      // 「気になる動き」 (security-alerts.md): every company, records on or off.
      securitySweep: companyId => securityAlerts.sweep(companyId),
      // Google Drive (google-drive.md): a waiting overwrite's content goes once it expired; old reads go.
      driveSweep: companyId => { googleDrive.sweep(companyId); googleDriveView.sweep(companyId) },
      // A mail / Slack reply left `sending` by a stopped process → unknown, for its person (outbound-mail.md).
      interruptedSends: companyId => outboundMail.settleInterrupted(companyId),
      // Holding tickets past their 30 days (private-folders.md "Access removed"): every company.
      expireHoldingTickets: companyId => holdingTickets.expire(companyId),
      // 「ブラウザ操作」 recordings past their 30 days (agent-browser.md "Recording"): every company.
      expireBrowserRecordings: companyId => browser.browserRecordings.expire(companyId),
      expireBrowserSkillDrafts: companyId => browser.browserSkillDrafts.expire(companyId),
      clearBrowserSkillRequests: companyId => browserSkillRequests.clearClosed(companyId),
      // Received webhook events past their 30 days (webhooks.md), whether new ones arrive or not: every company.
      expireWebhookEvents: companyId => connectorsLane.webhooks.expire(companyId),
      // Received events of a kind of work's `start_on` become works for its responsible member (outside-works.md): no AI.
      // A connector's declared events list, read when due (outside-works.md "Reading the events list"): no AI.
      pollOutsideEvents: companyId => outsidePolls.runDue(companyId),
      routeOutsideEvents: companyId => outsideWorks.routeEvents(companyId),
      // The same events start a plugin's steps too, each on its own rows, and so does all of a record's own being over
      // (step-arrivals.ts): no AI here either.
      sweepStepArrivals: companyId => stepArrivals.sweep(companyId),
      // The holding place's retention (private-folders.md "Holding: the member's upload"): every company.
      // First a take-in a stopped process left halfway is settled (private-folders.md "Holding: review").
      sweepHolding: async companyId => { await holdingReview.settleStale(companyId); return privateHolding.sweep(companyId) },
      yieldNow: () => new Promise<void>(resolve => setImmediate(resolve)),
    }),
    permissionViews,
    securityAlerts,
    // The admin console's home (server.md "Admin home").
    adminHome: createAdminHomeService({
      ...repos, ...shared,
      overview: m => permissionViews.overview(m),
      hasCompanyFolder: companyFolders.has,
      googleUsable: companyId => googleConnector.usable(companyId),
      meetingDuplicates: m => { const r = meetingOutputs.duplicates(m); return r.ok ? r.value.groups.length : null },
      securityAlerts: m => securityAlerts.forHome(m),
      holding: m => holdingReview.attention(m),
      withoutDepartment: taskSettings.withoutDepartment,
      markWithoutDepartmentOk: taskSettings.markWithoutDepartmentOk,
      stoppedPlugins: async m => {
        const r = await plugins.list(m)
        if (!r.ok) return []
        return r.value.plugins.filter(p => p.install?.enabled && p.install.problem)
          .map(p => ({ id: p.id, label: p.versions.at(-1)?.label ?? p.id, problem: p.install!.problem as string }))
      },
    }),
    permissionEditor,
    // The holding place, the member's upload (private-folders.md "Holding: the member's upload").
    privateHolding,
    privateFolders,
    holdingReview,
    companyFolders,
    agentEvents,
    agentSandbox,
    agentBrowser,
    ...browser,
    browserSkillRequests,
    agentStops,
    agentPolicy,
    secondOpinion,
    mailVisibility,
    push,
    brokerVault,
    keyBroker,
    brokerTokens,
    brokerRelay: createBrokerRelay({
      brokerTokens,
      brokerVault,
      keyBroker,
      upstream,
      brokerKeys: repos.brokerKeys,
      record: agentEvents.recordServerEvent,
      dayOf: brokerDayOf,
      nowMs: () => shared.clock.nowMs(),
      maxRequestBytes: BROKER_MAX_REQUEST_MB * 1024 * 1024,
      headersTimeoutMs: BROKER_UPSTREAM_TIMEOUT_SECONDS * 1000,
      aiStops: who => agentStops.policyFor(who),
      managedConnection: (companyId, userId, service, host) => plugins.relayPolicy(companyId, userId, service, host),
      personRelays: service => (service === 'google' ? googleRelay.relay : null),
    }),
    ownBrokerKeys: createOwnBrokerKeyService({ ...repos, ...shared, brokerVault, keyBroker }),
    clientActivity,
    pushRejections: createPushRejectionRecorder(repos),
    companyFiles: companyFileViews(shared.companyData),
    /** git-http's push snapshot, private-folder lookups and orphan checks, for a member. */
    companyScopes: createCompanyScopeService(shared),
    records,
    // 束ねる種類 (records.md "Bundle kinds"): what each department makes, and the core kind's name.
    bundleKinds,
    // 所属 in place of the department tab (tasks.md "Each member's affiliation").
    affiliation: createAffiliationService({ companyData: shared.companyData, bundleKinds: member => bundleKinds.kinds(member) }),
    // The names behind person ids in the AI's record answers (records.md "Typed tools in the app").
    // 探す (records.md "探す"): records found by words, with department, mine, 案件 and summaries.
    recordFind: createRecordFind({ companyData: shared.companyData, concerned, sameActor: (member, ids, leaveOut) => inboxLane.identities.sameActor(member, ids, leaveOut) }),
    peopleNames,
    absences,
    aiRuns,
    recordEngine,
    // A 業務の関数's answer on its way into a record the member's AI writes (routes/record-ai-computed.ts): the door's entrance for it.
    computedInto: inboxLane.operationsDoor.aiRecords,
    // Which company Skill a consultation used (records.md "Which Skill").
    skillUses: createSkillUseService(shared),
    // 気づき, the watch (notifications.md "気づき"): read only toward records; the member's own switch.
    insights: createInsightService({
      concerned,
      ...shared,
      insightsOn: (companyId, userId) => workSwitches.isOn(companyId, userId, 'insights'),
      settingsOf: companyId => taskSettings.settingsOf(companyId),
      timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
      absentToday: (companyId, userId) => absences.coverOf(companyId, userId) !== null,
      typeOff,
      namesOf: (member, ids) => peopleNames.namesIn(member, ids),
    }),
    // 「決めること」 of the new inbox (decide-list.md): read only, the member's own.
    decideList: createDecideListService({
      ...shared, actsFor, typeOff, concerned,
      askedMeetings: member => {
        const r = minutes.bundleQuestions(member)
        return new Set(r.ok ? r.value.questions.map(q => q.recordId) : [])
      },
    }),
    // とまりの数 (notifications.md "とまりの数"): per-metric day totals only, taken from members whose 「気づき」 is on.
    tomariCounts: createTomariCountService({
      ...shared,
      countsTaken: (companyId, userId) => workSwitches.isOn(companyId, userId, 'insights'),
      timeZoneOf: () => DEFAULT_COMPANY_TIME_ZONE,
    }),
    // The Skill shelf of a company without the shared folder (plugins.md "The Skill shelf").
    skillShelf,
    // 「管理する人に頼む」 (approvals.md "Skills asked to be shared"): the shelf's checks of a 公開のお願い, then an approval.
    skillAsks: {
      async ask(member: Member, body: unknown) {
        const checked = skillShelf.checkSkillAsk(member, body)
        return checked.ok ? approvals.requestSkillShare(member, checked.value) : checked
      },
      files: (member: Member, approvalId: string) => approvals.skillFiles(member, approvalId),
      approve: (member: Member, approvalId: string, body: unknown) => approvals.approve(member, approvalId, body, { skillShare: true }),
      mayPlace: (member: Member, approvalId: string) => approvals.skillMayPlace(member, approvalId),
      placed: (member: Member, approvalId: string, body: unknown) => approvals.skillPlaced(member, approvalId, body),
      mine: (member: Member) => approvals.mySkillAsks(member),
    },
    // 見える人のまとまり (server.md "Groups"): owners/admins keep them; rules name them.
    groups: createGroupService({ ...repos, ...shared }),
    // 「任せた仕事」 (built above).
    works,
    worksSweep,
    jobs,
    jobProposals,
    jobRuns,
    jobRetry,
    // The clock's part of scheduled jobs (jobs.md "The clock"): reached by the server clock; named here for the tests.
    jobOccurrences,
    notifications,
    decisions,
    meetingOutputs,
    recordAiTokens: createRecordAiTokenService({
      ...shared, tokenDigest: sha256TokenDigest, memberOf: access.memberOf, aiStops: member => agentStops.policyFor(member), runs: aiRuns,
    }),
    accounts: shared.accounts,
    repoStore,
    // At start: every company's `unique` keys made again from the records' values (an older server, which does not keep
    // them, may have run). Never stops the server: records sharing a key are said to the operator (ids and counts only).
    uniqueKeysAtStart: () => {
      for (const id of repos.companies.allIds()) {
        try {
          shared.transactions.run(() => reportUniqueOverlaps(id, shared.companyData.forCompany(id).records.rebuildUniqueKeys()))
        } catch (error: unknown) {
          logError('records', 'unique keys of a company could not be made again at start', error)
        }
      }
    },
  }
}

export type Services = ReturnType<typeof createServices>

// Every SQLite connection of the process reports its time for the request log's `db=` (server.md "Request log").
timeSqliteCalls(requestOperations)

export const services: Services = createServices(db)
