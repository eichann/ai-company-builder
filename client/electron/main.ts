// The composition root: creates the services in dependency order, wires each
// feature (electron/features/<domain>), owns the windows and the app lifecycle.
import { AgentInteractions } from './agent-interactions'
import { getCodexStatus } from './agents/codex'
import { registerVoiceInput } from './voice-input'
import { app, BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron'
import path from 'path'
import os from 'node:os'
import fs, { existsSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { fileURLToPath } from 'url'

import { startChatServer } from './chat-server'
import { createMessageBoxSyncDialog } from './sync/message-box-dialog'
import { createCompanyFilesApi } from './company-files/api'
import { createRecordsApi } from './records/api'
import { BUILD_INFO, installServerFetchIdentity } from './client-identity'
import { createWriteAccessStore } from './write-access-store'
import { AllowedRoots } from './allowed-roots'
import { typedIpc } from './ipc/registrar'
import { createConfigStore } from './services/config-store'
import { createApiKeyStore } from './services/api-key-store'
import { createShellEnvironment } from './services/shell-env'
import { configureAgentEnv } from './agents/agent-env'
import { readCliVersionOutput } from './agents/codex-version'
import { spawnAgentProcess } from './agents/process'
import { stopHostProcess } from './host-process'
import { createClaudeCli } from './services/claude-cli'
import { createClaudeSignIn } from './services/claude-sign-in'
import { applyBlinkSettings, closeAppSessionExits, createAppPages, createBroadcastPort, createChatWindowHost, createMainWindowHost, createMessageBoxHost, desktopShell, guardEverySession, keepAwake, personAtApp, receiveAppLinks, secretBox, registerLocalFileScheme, serveLocalFiles, startDownloadsIn } from './electron-adapter'
import { createDocViewShell, createDrivePlayerShell, createPdfPagesShell } from './doc-view'
import { createDocFrames } from './features/doc-frames/protocol'
import { createDocViews } from './features/doc-frames/views'
import { createDrivePlayers } from './features/doc-frames/players'
import { registerDocViewsIpc } from './features/doc-frames/ipc'
import { createManualSite } from './features/manual/site'
import { registerManualIpc } from './features/manual/ipc'
import { readSparseConfig } from './sync/sparse'
import { originRefusal } from './sync/remote'
import { diskFiles, registerChatWindowsIpc } from './features/chat-windows/ipc'
import { registerHiddenStarts, type HiddenStarts } from './features/chat/hidden-starts'
import type { ChatWindowStatus } from '../shared/chat-windows'
import { createSession } from './services/session'
import { createMyCompanies, legacyOwnerIsMe, ownerFolderName } from './account-scope'
import { createInFlightReads } from './services/in-flight-reads'
import { createPushSignalFanout } from './services/push-signal-fanout'
import { createTurnReads } from './services/turn-reads'
import { createCalendarTodayReads } from './services/calendar-today-reads'
import { registerAuthIpc } from './features/auth/ipc'
import { createSignInEnded } from './features/auth/sign-in-ended'
import { wireChatHistory } from './features/chat-history/wire'
import type { ConsultationUse } from './features/chat-history/auto-archive'
import { tomariConsultationUse } from './features/tomari/archive-use'
import { createToolApprovals, registerAgentInteractionsIpc } from './features/agent-interactions/ipc'
import { requestFromOwner } from './features/agent-interactions/owner'
import { wireAgentControl } from './features/agent-control/wire'
import { wirePluginTrust } from './features/plugins/trust-wire'
import { registerSettingsIpc } from './features/settings/ipc'
import { registerServerAddressIpc } from './features/settings/server-address-ipc'
import { createServerChangeConfirm } from './services/server-address'
import { registerAppLinkIpc } from './features/app-link/ipc'
import { registerAppUpdateIpc } from './features/app-update/ipc'
import { APP_LINK_SCHEME, appLinkInArgs } from './features/app-link/link'
import { registerEnvIpc } from './features/env/ipc'
import { registerBackupsIpc } from './features/backups/ipc'
import { registerFsIpc } from './features/fs/ipc'
import { createPageSaver, registerReplyPagesIpc } from './features/reply-pages/ipc'
import { wireSync, PRIVATE_HELD_DIR } from './features/sync/wire'
import { isolateCheckoutFor } from './sync/private-sync'
import { createAccountFolders } from './services/account-folders'
import { createBrowserPcFirst } from './browser-request/pc-first'
import { createChatServerConfig } from './features/chat/server-config'
import { companyCloneAmong, companyRootRefusal, type CompanyRootCheckDeps } from './features/fs/company-roots'
import { createOwnWordsMarks } from './features/chat/own-words'
import { registerOwnWordsIpc } from './features/chat/own-words-ipc'
import { createRelayMouth, type RelayTargets } from './features/relay/mouth'
import { createMadeFiles } from './features/chat/made-files'
import { registerRelayCardIpc, registerRelayIpc } from './features/relay/ipc'
import { registerSkillsIpc } from './features/skills/ipc'
import { createShelfClient } from './features/skill-shelf/client'
import { registerSkillShelfIpc } from './features/skill-shelf/ipc'
import { registerSkillAskIpc } from './features/skill-shelf/asks'
import { companyFileOf } from './sync/private-folders'
import { setLocalPrivateSkill } from './sync/local-ignores'
import { createSkillShelfStore } from './features/skill-shelf/store'
import { skillIsShared } from './features/skills/shared-check'
import { registerCompanySetupIpc } from './features/company-setup/ipc'
import { registerDownloadChoicesIpc } from './features/download-choices/ipc'
import { wirePrivateFolders } from './features/private-folders/wire'
import type { PrivateFolderGuards } from './features/private-folders/guards'
import { wireKeyBroker } from './features/broker/wire'
import { registerShellIpc } from './features/shell/ipc'
import { openAllowedLink } from './external-url'
import { registerGoogleIpc } from './features/google/ipc'
import { createDrivePicking, driveFileViewUrl } from './features/google/drive'
import { driveFolderSharingText, drivePickRefusedText } from '../../shared/core/google-drive'
import { createCalendarApi, registerCalendarIpc } from './features/calendar/ipc'
import { calendarUpcomingProvider } from './features/calendar/tool'
import { registerTasksIpc } from './features/tasks/ipc'
import { registerPluginOperationsIpc } from './features/plugin-operations/ipc'
import { createRecordViewsApi, registerRecordViewsIpc } from './features/record-views/ipc'
import { registerRecordsTableIpc } from './features/records-table/ipc'
import { registerAfterMeetingIpc } from './features/after-meeting/ipc'
import { registerApprovalsIpc } from './features/approvals/ipc'
import { registerAbsencesIpc } from './features/absences/ipc'
import { registerJobsIpc } from './features/jobs/ipc'
import { registerJobProposalsIpc } from './features/jobs/proposals'
import { registerWorksIpc } from './features/works/ipc'
import { createJobRepeatAsks, registerJobRepeatAsksIpc } from './features/jobs/repeat-asks'
import { registerWorkSwitchesIpc } from './features/work-switches/ipc'
import { registerRecordSwitchesIpc } from './features/record-switches/ipc'
import { registerViewersIpc } from './features/viewers/ipc'
import { createMinutesChecker } from './features/minutes/checker'
import { registerMinutesIpc } from './features/minutes/ipc'
import { createMeetingsApi } from './features/minutes/meetings'
import { createAiTurnClaims } from './features/ai-turns/claims'
import { gitCheckPoint, gitFetchMark, newFilesByGit, newFilesByTime } from './features/ai-turns/job-runs'
import { createSetWatchFs } from './features/ai-turns/set-watch-run'
import { createRunRegistry } from './records/runs'
import { registerAiTurnsIpc } from './features/ai-turns/ipc'
import { createNotificationsWatcher } from './features/notifications/watcher'
import { createBrowserLook } from './features/browser/look'
import { createSeenOnSite } from './features/browser/seen'
import { createConfirmedPlaces } from './features/browser/seen-confirmed'
import { registerSeenOnSiteIpc } from './features/browser/seen-ipc'
import { createReminderLooks, entrustedReminderOf, reminderLooksHttp } from './features/browser/reminder-looks'
import { createDecideWatch } from './features/inbox/decide-watch'
import type { DesktopTarget } from '../shared/notifications-app'
import { createDecideReads } from './services/decide-reads'
import { registerNotificationsIpc } from './features/notifications/ipc'
import { fileGatherStore, fileShownStore } from './features/notifications/shown-store'
import { createAiWriteKeeper } from './features/backups/ai-write-keeper'
import { createOutboundMailApi, registerOutboundMailIpc } from './features/outbound-mail/ipc'
import { originOfFile } from './private-origin'
import { createMadePdfs } from './features/outbound-mail/made-pdfs'
import { createDocPdf, createDocUnchanged, createPagePdf } from './features/doc-frames/pdf'
import type { AppLifecycle } from './features/ports'
import { createSignOut } from './services/sign-out'
import { createAppGit } from './services/app-git'
import { createWorkingFolders, withoutWorkingFolders } from './services/working-folders'
import { createMyAffiliationReader } from './services/my-affiliation'
import { createSkillUseReporter } from './services/skill-use-reporter'
import type { StoppableTurns } from './services/agent-stop'
import type { ChatTurns } from './chat-turns'
// Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
import { registerSlackIpc } from './features/slack/ipc'
import { createRemindersHttp } from './features/reminders/api'
import { createReminderDesk } from './features/reminders/desk'
import { registerRemindersIpc } from './features/reminders/ipc'
import { registerCloudRunnerIpc } from './features/cloud-runner/ipc'
import { registerThreadsIpc } from './features/threads/ipc'
import { createPluginBridgeApi, registerPluginBridgeIpc } from './features/plugins/bridge-ipc'
import { fieldsOfRecordAnswer } from '../shared/screen-events'
import { createPluginRuns } from './features/plugin-steps/runs'
import { createPluginDocuments } from './features/plugins/documents'
import { createParagraphRewrites, registerParagraphRewritesIpc } from './features/plugins/paragraph-rewrites'
import { createPluginFileServer } from './features/plugins/protocol'
import { registerPluginScreensIpc } from './features/plugins/screens'
import { servePluginFiles } from './electron-adapter'
import { createWritingSourcesApi, createWritingStyles } from './features/writing-style/service'
import { createWritingSummarizer } from './features/writing-style/summarize'
import { registerWritingStyleIpc } from './features/writing-style/ipc'
// lane A ▲
// lane B ▼
import { createTomariSettings } from './features/tomari/settings'
import { registerTomariIpc } from './features/tomari/ipc'
import { registerContactIpc } from './features/inbox/contact-ipc'
import { registerDecideIpc } from './features/inbox/decide-ipc'
import { registerInsightsIpc } from './features/insights/ipc'
import { createInsightsWatch } from './features/insights/watch'
import { createInsightTuning } from './features/insights/tuning'
import { createInsightsDesktop, fileInsightsNotifiedStore } from './features/insights/desktop'
import { createPrivateMarksStore } from './private-marks-store'
import { createTomariStore, type TomariMemberStore } from './features/tomari/store'
import { createTomariSession, tomariConversationId } from './features/tomari/session'
import { fileChatAttentionStore, registerChatAttentionIpc } from './features/chat-attention/ipc'
import { registerTomariConversationIpc } from './features/tomari/conversation-ipc'
import { tomariTurnNarrowing } from './features/tomari/turn'
import { companyRoleFromServer, createTomariGate } from './features/tomari/gate'
import { tomariRequestsProvider } from './features/tomari/tools'
import { tomariConsultationsProvider } from './features/tomari/consultations-tool'
import { readValidMemo } from './consultations/service'
import { createTomariAsked } from './features/tomari/asked'
import { registerTomariAskedIpc } from './features/tomari/asked-ipc'
import { createTomariMemos } from './features/tomari/memo'
import { topicRecordTitle } from '../shared/consultation-topics'
import { createTomariRelay } from './features/tomari/relay'
import { createTomariHandoffs, type TomariHandoffs } from './features/tomari/handoff'
import { createTomariMade } from './features/tomari/made'
import { notDownloadedFolders } from './sync/not-downloaded'
import { readPrivateScopesCache } from './sync/private-folders'
import { createTomariHandedCards } from './features/tomari/handed-cards'
import { createTomariDesktop, createTomariOnScreen, fileTomariNotifiedStore } from './features/tomari/desktop'
import { createTomariReview } from './features/tomari/review'
import { registerTomariReviewIpc } from './features/tomari/review-ipc'
import { registerTomariHandoffIpc } from './features/tomari/handoff-ipc'
import { insightsListProvider } from './features/insights/tool'
import { tomariAgentRefusal } from '../shared/tomari-tools'
import { AGENTS } from '../shared/agents/registry'
import { createPrivateMarkBook } from './private-mark'
import { lastAnswerOf } from './features/tomari/handed-results-tool'
// lane B ▲
// lane C ▼
import { createBrowserWindowShell } from './browser-window'
import { startRefusingProxy } from './browser-window-guards'
import { createBrowserController } from './features/browser/controller'
import { createKeptLogins, turnEnclosesKeptLogins } from './features/browser/kept-logins'
import { sandboxPlatform } from '../shared/agents/sandbox-policy'
import { removeLeftoverBrowserPartitions } from './features/browser/leftovers'
import { isMainFrameSender, registerBrowserIpc } from './features/browser/ipc'
import { bundledAssetHosts, bundledLoginHelpers, wireBrowserPlans } from './features/browser/wire'
import { developerAssetHostsOn } from '../shared/browser-operation'
import { createFreshBeforeTurn, createRegisteredPcSwitch } from './features/browser/ai-switch'
import { createBrowserDevice, createBrowserDeviceKey } from './features/browser/device'
import { registerBrowserDeviceIpc } from './features/browser/device-ipc'
import { createBrowserRecordings, createBrowserRecordingsHttp, type BrowserRecordingSettled } from './features/browser/recording'
import { createBrowserSkillDraftsHttp } from './features/browser/skill-drafts'
import { registerBrowserRecordingIpc } from './features/browser/recording-ipc'
import { createCompanySkill, registerCompanySkillIpc } from './features/browser/show/company-skill'
import { createShowExample, registerShowExampleIpc } from './features/browser/show/example'
import { createBrowserAccess, fileAskedCards, registerBrowserAccessIpc } from './features/browser/access'
import { createRunQuestionsHttp, registerRunQuestionsIpc } from './features/run-questions/ipc'
import { HELD_SEND_WORDS } from '../shared/browser-show/example-card'
import { lstepConnector } from '../connectors/lstep'
import { lstepReadLines } from '../connector-maps/lstep'
import { LINES as LSTEP_LINES } from '../browser-lines/lstep'
import { wireBrowserInspections } from './features/browser/inspect'
import { wireBrowserWriteLines } from './features/browser/write-lines'
import { wireBrowserBrowse } from './features/browser/browse'
import { browserOperatorToolset } from '../shared/browser-operator-toolsets'
import { readCsvTable } from '../shared/browser-csv'
import { wireBrowserWork } from './features/browser/work'
import { createReceiveStore } from './features/browser/receive-file'
import { createCarriedValues, workWithCarried } from './features/browser/carried-values'
import { createRunAttachments } from './features/browser/attach-files'
import { createPrivateFoldersApi } from './private-folders-api'
import { createPendingEnds } from './features/browser/pending-ends'
import { createLoginWaits } from './features/browser/login-wait'
import { registerBrowserListIpc, startListFromFile } from './features/browser/list-ipc'
import { createMemberGiven } from './features/browser/member-given'
import { createBrowserListStore } from './features/browser/list-store'
import { wireBrowserLists, type KeptList } from './features/browser/list-work'
import { skillStepsHereOrShared } from './features/browser/skill-steps'
import { createBrowserLinesHttp } from './features/browser/lines-api'
import { createBrowserBlockedHttp } from './features/browser/blocked-api'
import { createBrowserRunRecords } from './features/browser/run-records'
import { browserOperatorOf } from './agents/registry'
import { browserAiStopped } from '../../shared/core/browser-operation'
import { createProcedureReader } from './features/ai-turns/procedures'
import { createMadeFilesReader, createPersonStepBinder, registerPluginStepsIpc } from './features/plugin-steps/ipc'
import { createStepWriteAreas } from './features/plugin-steps/write-areas'
import { registerAppCommandsIpc } from './features/app-commands/ipc'
import { createStartupTimeline } from './services/startup-timeline'
import { appLog, logError, logInfo, logId, safeLog } from './app-log'
import { stopHostProcessesAtQuit } from './host-process'
// lane C ▲

// The always-on startup timeline (services/startup-timeline.ts, shared/startup-timeline.ts): a timestamp per phase
// and every IPC call answered until the startup settled, by name; one `[startup] …` line per startup, in the log and
// in <userData>/startup-timeline.log. Names, milliseconds and counts only.
const startup = createStartupTimeline({
  now: () => performance.now(),
  originEpochMs: performance.timeOrigin,
  version: BUILD_INFO.semver,
  file: () => path.join(app.getPath('userData'), 'startup-timeline.log'),
  log: appLog,
})
startup.mark('main.imported')

// Every channel below is checked against the IPC contract (shared/ipc-contract.ts).
const ipc = typedIpc<IpcMainInvokeEvent, IpcMainEvent>(ipcMain, { active: startup.active, now: () => performance.now(), call: startup.call })
// Quit hooks for the features, run in the order they were added, behind one listener per event: a dozen features stop
// something on quit, and one `app` listener each set off Node's MaxListenersExceededWarning (staging 2026-11-29). One
// hook that throws never keeps the others from stopping their work or saving.
const quitHooks = { before: [] as Array<() => void>, will: [] as Array<() => void> }
const runQuitHooks = (hooks: Array<() => void>) => () => {
  for (const hook of hooks) {
    try { hook() } catch (error) { logError('quit', 'a quit hook failed', error) }
  }
}
app.on('before-quit', runQuitHooks(quitHooks.before))
// Last, after every save: it may take a moment (Windows only), and nothing is asked any more.
app.on('will-quit', () => { runQuitHooks(quitHooks.will)(); stopHostProcessesAtQuit() })
const lifecycle: AppLifecycle = {
  beforeQuit: fn => { quitHooks.before.push(fn) },
  willQuit: fn => { quitHooks.will.push(fn) },
}
// Signing out: each part says where it is made what it stops, closes or forgets of the person (services/sign-out.ts).
const { on: onSignOut, run: runSignOut } = createSignOut()

// Allowed directory roots for file system access control
// Paths are added when the user selects a directory via dialog or sets up a
// company folder. A path must be inside one by name AND by its real location
// (symbolic links resolved): ./allowed-roots.ts.
const allowedRoots = new AllowedRoots()
// No company folder stays reachable through the file IPC (features/fs/company-roots.ts).
onSignOut.closeFolders(() => allowedRoots.clear())

// ESM equivalent of __dirname
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const userDataDir = () => app.getPath('userData')

// Settings (<userData>/config.json), the environment for spawned processes,
// and the member's Claude Code CLI (electron/services/).
const config = createConfigStore(() => path.join(userDataDir(), 'config.json'))
// The API key, encrypted by the OS keychain; decrypted only here in main where it is used.
const apiKey = createApiKeyStore(config, secretBox, message => appLog.log(message))
const shellEnv = createShellEnvironment()
// Every AI process gets an allowlisted environment plus the member's own
// pass-through names (agents/agent-env.ts).
configureAgentEnv({ passthroughNames: () => config.load().agentEnvPassthrough ?? [], serverUrl: () => config.serverUrl() })
const claudeCli = createClaudeCli()

// The page and web preferences every app window shares (electron-adapter.ts).
const appPages = createAppPages(__dirname)
// Set once the consultation windows exist (below): they go with the main window.
let closeChatWindowsWithMain = () => {}
let onMainPageGone = () => {}
// Set once 気づき's watch exists (below): the main window's focus is one of its moments to read.
let onMainWindowFocus = () => {}
// Set once sync is wired (below): closing the window waits for a running sync.
let syncBeforeClose: { isRunning(): boolean; whenIdle(): Promise<void>; resumeAutomaticRuns(): void } | null = null
// 「本人の頼み」 (features/chat/own-words.ts): the person's real presses on the app's windows, and the one-turn marks.
const ownWordsMarks = createOwnWordsMarks()
const windowInput = { seen: ownWordsMarks.noteInput, gone: ownWordsMarks.forgetWindow }
// The main window; closing it first lets the renderer save every open tab.
const mainWindowHost = createMainWindowHost({
  input: windowInput,
  webPreferences: appPages.webPreferences,
  page: appPages.page,
  load: win => appPages.load(win),
  askClose: window => window.send('app:closeRequested'),
  docbaseCookie: () => config.load().docbaseCookie,
  onClosed: () => closeChatWindowsWithMain(),
  sync: () => syncBeforeClose,
  onFocus: () => onMainWindowFocus(),
  // A reload or a renderer that died: the consultations started behind the shown one went with the page.
  onPageGone: () => onMainPageGone(),
})
// Events to the window (features/ports.ts WindowPort).
const appWindow = mainWindowHost.port
const hasInstanceLock = app.requestSingleInstanceLock()
if (!hasInstanceLock) app.quit()
app.on('second-instance', () => { mainWindowHost.focus() })
// The server address from an invitation's 「アプリを開く」 (features/app-link): offered only,
// the member confirms it on the server screen. Focus the window on every link.
// Every change of this computer's server is asked in main's own dialog naming the address
// (services/server-address.ts; audit 2026-12-05 High #3): the renderer only proposes.
const confirmServerChange = createServerChangeConfirm(createMessageBoxHost(mainWindowHost.window))
const saveServerUrl = (origin: string): void => {
  const current = config.load()
  current.serverUrl = origin
  config.save(current)
}
const appLinks = registerAppLinkIpc(ipc, {
  currentServer: () => config.serverUrl(),
  saveServer: saveServerUrl,
  confirm: confirmServerChange,
  log: safeLog,
})
receiveAppLinks(APP_LINK_SCHEME, raw => { appLinks.offer(raw); mainWindowHost.focus() }, appLinkInArgs)

// Chat server info (shared between app.whenReady and IPC handler)
let chatServerInfo: { port: number; authToken: string } | null = null
// Running chat turns (automatic sync waits while the AI works); set once the server started.
let chatTurns: ({ runningCount(): number; isBusy(appSessionId: string): boolean; steerRelay: ChatTurns['steerRelay']; abortAll: ChatTurns['abortAll'] } & StoppableTurns) | null = null
// One that began while the server was being told, or whose person was replaced without a sign-out.
onSignOut.stopWork(() => chatTurns?.abortAll('signed-out'))

// No page may make the resolver look up a name (DNS prefetch), app-wide; before the first renderer
// (electron-adapter.ts applyBlinkSettings, plugin-frame.md "What leaves the computer").
applyBlinkSettings()
// local-file:// (images etc. from the company folder); the scheme must be
// registered before app.whenReady().
registerLocalFileScheme()
// Web permissions: only what the app's own page uses (permission-policy.ts),
// on every session, before any window exists.
guardEverySession(appPages.page())
// What a page's CSP does not hold on the app's session (WebRTC; DNS prefetch is applyBlinkSettings' above): closed before any window exists
// (app-session-exits.ts, plugin-frame.md "What leaves the computer"). A plugin's screen is served only once closed.
const appSessionExitsClosed = closeAppSessionExits({ refusingProxy: startRefusingProxy })

lifecycle.beforeQuit(() => mainWindowHost.quitting())
// The main window's answer to app:closeRequested (only that window may answer).
ipc.handle('app:closeResponse', (event, answer: 'ack' | 'close' | 'stay') => mainWindowHost.answerClose(event.sender.id, answer))

// IPC handler for renderer to request chat server info on demand
ipc.handle('chat-server:getInfo', () => chatServerInfo)
// The main window's renderer reports its startup marks once; that ends the startup's timeline.
ipc.handle('startup:report', (event, report) => {
  if (mainWindowHost.isWindow(event.sender.id)) startup.rendererReported(report)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  // A document being printed has a window nobody sees or can focus (doc-view.ts): it is not the app being open.
  if (!BrowserWindow.getAllWindows().some(win => win.isFocusable())) mainWindowHost.open()
})

// 「別ウィンドウで開く」: consultations in windows of their own (features/chat-windows).
const chatWindowShell = createChatWindowHost({
  input: windowInput,
  webPreferences: appPages.webPreferences,
  page: appPages.page,
  load: win => appPages.load(win, { window: 'chat' }),
  bounds: {
    load: () => config.load().chatWindowBounds,
    save: bounds => {
      const current = config.load()
      const { x, y, width, height } = bounds
      current.chatWindowBounds = { x, y, width, height }
      config.save(current)
    },
  },
})
// Quitting closes every window without asking (as for the main window's own running turns).
lifecycle.beforeQuit(() => chatWindowShell.quitting())
// Consultations started behind the shown one (hidden-starts.ts, below) are followed into a window of their own.
let startsInWindows: Pick<HiddenStarts, 'windowStatus' | 'windowClosed'> | null = null
// A consultation とまり handed a request to, shown in a window of its own that とまり did not start (set below, T12).
let handedInWindows: ((companyId: string, sessionId: string, status: ChatWindowStatus) => void) | null = null
const chatWindows = registerChatWindowsIpc(ipc, {
  host: chatWindowShell.host,
  paths: allowedRoots,
  isMainWindow: senderId => mainWindowHost.isWindow(senderId),
  mainWindow: mainWindowHost.port,
  focusMainWindow: () => mainWindowHost.focus(),
  files: diskFiles,
  // A consultation started behind the shown one and moved to a window of its own is followed there.
  onWindowStatus: (context, status) => {
    startsInWindows?.windowStatus(context.companyId, context.sessionId, status)
    handedInWindows?.(context.companyId, context.sessionId, status)
  },
  onWindowClosed: context => startsInWindows?.windowClosed(context.companyId, context.sessionId),
})
// Another account must not find this one's consultations on screen.
onSignOut.forget(() => chatWindows.closeAll())
// Consultations main asks the main window to start behind the shown one (とまり's hand-offs, T7): 「AI の番」's opener.
const hiddenStarts = registerHiddenStarts(ipc, {
  send: request => {
    if (!mainWindowHost.window()) return false
    mainWindowHost.port.send('chat:hiddenStart', request)
    return true
  },
  fromMainWindow: (event, companyId) => chatWindows.showsConsultation(event, companyId, null),
  inOwnWindow: sessionId => chatWindows.windowForSession(sessionId) !== undefined,
  later: (ms, fn) => { setTimeout(fn, ms).unref?.() },
})
startsInWindows = hiddenStarts
// Their status shows only in the main window's list, so they close with it; so do the consultations started behind it.
closeChatWindowsWithMain = () => {
  chatWindows.closeAll()
  hiddenStarts.mainWindowClosed()
}
onMainPageGone = () => hiddenStarts.mainWindowClosed()
// A mark only for a window that shows the consultation, at a press the shell saw on it.
registerOwnWordsIpc(ipc, { marks: ownWordsMarks, showsConsultation: (event, companyId, sessionId) => chatWindows.showsConsultation(event, companyId, sessionId) })
/** The window showing a consultation: its own window when it has one, else the main window. */
function webContentsForSession(appSessionId?: string): WebContents | undefined {
  const windowId = appSessionId ? chatWindows.windowForSession(appSessionId) : undefined
  if (windowId !== undefined) return chatWindowShell.webContents(windowId)
  return mainWindowHost.window()?.webContents
}
function webContentsById(id: number): WebContents | undefined {
  if (mainWindowHost.isWindow(id)) return mainWindowHost.window()?.webContents
  return chatWindowShell.webContents(id)
}
// The app's commands the consultation AI may run (the middle's tabs): only in the main window.
const appCommands = registerAppCommandsIpc(ipc, {
  mainWindowId: () => mainWindowHost.window()?.webContents.id,
  mainWindow: mainWindowHost.port,
  inOwnWindow: sessionId => chatWindows.windowForSession(sessionId) !== undefined,
})
// Conversation events reach every window that may show a conversation.
const conversationWindows = createBroadcastPort(() => [mainWindowHost.window(), ...chatWindowShell.windows()])

registerEnvIpc(ipc, { paths: allowedRoots })
// 「Claude にログインする」 starts the member's own `claude auth login`; the CLI keeps the login.
const claudeSignIn = createClaudeSignIn({
  cliPath: () => claudeCli.status().cliPath,
  env: () => shellEnv.env(),
  readVersion: async (cli, env) => (await readCliVersionOutput(cli, env)) ?? '',
  // quiet: the CLI's sign-in output is never logged.
  spawn: (cli, args, env, cwd) => spawnAgentProcess({ command: cli, args, env, cwd, quiet: true }),
  kill: (child, signal) => stopHostProcess(child as ReturnType<typeof spawnAgentProcess>, signal),
  openExternal: url => desktopShell.openExternal(url),
})
lifecycle.beforeQuit(() => claudeSignIn.stop())
registerSettingsIpc(ipc, { config, apiKey, claudeCli, claudeSignIn, paths: allowedRoots, codexStatus: () => getCodexStatus(shellEnv.env()) })
// The typed address (first-run 「招待のメールが見当たらないとき」): checked, asked, the old server left, then saved.
registerServerAddressIpc(ipc, {
  currentServer: () => config.serverUrl(),
  saveServer: saveServerUrl,
  confirm: confirmServerChange,
  leaveServer: () => leaveServerHere(),
})

// A question belongs to the window that showed its conversation when it was asked (its owner).
const agentInteractions = new AgentInteractions((owner, event, request) => {
  const target = webContentsById(owner)
  if (target && !target.isDestroyed()) target.send(`agent-interaction:${event}`, request)
})

// Server API URL - read from config.json (set during first-launch setup) with env fallback
const getServerApiUrl = (): string => config.serverUrl()
// Every fetch() to the server's origin carries X-ACB-Client-Version /
// X-ACB-Client-Platform, so the server knows which build each member runs.
// A refusal of this build as too old (features/app-update) reaches the window once, from whichever call met it.
const appUpdate = registerAppUpdateIpc(ipc, getServerApiUrl)
// The member's session with the server (cookies, in memory only).
const session = createSession()
// The server ended this sign-in while the app is open: 「ログインが切れました」 over the screen (features/auth).
const signInEnded = createSignInEnded({ session, serverUrl: getServerApiUrl, tell: ended => appWindow.send('auth:ended', ended) })
installServerFetchIdentity(getServerApiUrl, globalThis, (info, origin) => appUpdate.required(info, origin, shown => appWindow.send('appUpdate:required', shown)),
  cookie => void signInEnded.refused(cookie))
logInfo('client-identity', 'build', { version: logId(BUILD_INFO.version), built: logId(BUILD_INFO.builtAt) })

// Reads asked at the same moment share one request (services/in-flight-reads.ts; ipc-and-main-process.md
// "Shared reads"): per server × session (a sign-in or sign-out is another one) × company × question.
const inFlightReads = createInFlightReads(() => `${getServerApiUrl()}\n${session.cookies().join('; ')}`)
// 「あなたの番」 / 「AI の番」 for the task list, the title bar's watcher and the received minutes.
const turnReads = createTurnReads({ baseUrl: getServerApiUrl, cookies: session.cookies, reads: inFlightReads })
// The push channel's records / notifications signals of one company, handled once per burst (at most
// SIGNAL_WINDOW_MS later; the change itself is marked at once). Never the stop policy: its own path in agent-control.
const SIGNAL_WINDOW_MS = 250
let recordsSignal: (companyId: string) => void = () => {}
let noticesSignal: (companyId: string) => void = () => {}
const pushSignals = createPushSignalFanout({
  windowMs: SIGNAL_WINDOW_MS,
  changed: companyId => inFlightReads.changed(companyId),
  records: companyId => recordsSignal(companyId),
  noticesOnly: companyId => noticesSignal(companyId),
})
lifecycle.beforeQuit(() => pushSignals.stop())
// Signals still waiting were this account's.
onSignOut.forget(() => pushSignals.stop())

// The AI policy, the emergency stop (M2) and the AI action log (M1): features/agent-control.
const agentControl = wireAgentControl({
  serverUrl: getServerApiUrl, session, userDataDir, home: os.homedir(), turns: () => chatTurns, lifecycle,
  onRecords: companyId => pushSignals.records(companyId),
  onNotifications: companyId => pushSignals.notifications(companyId),
  onPluginsChanged: companyId => appWindow.send('plugins:changed', { companyId }),
  // Plugin trust P2: the signed lists, kept under <userData>/trust; nothing enforced yet (plugin-trust.md).
  pluginTrust: wirePluginTrust({ userDataDir, serverUrl: getServerApiUrl, session, packaged: app.isPackaged }),
})
onSignOut.forget(() => agentControl.signedOut())
// 「議事録が届きました」 (features/minutes): checked with the session here, only while Google may read minutes.
const minutes = createMinutesChecker({
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  onChanged: companyId => appWindow.send('minutes:changed', { companyId }),
  // Found without a signal (a check, the timer, a press): the task list hears it once.
  onAiTurnChanged: companyId => appWindow.send('records:changed', { companyId }),
  aiTurn: turnReads,
  changed: companyId => inFlightReads.changed(companyId),
  watchSignals: companyId => agentControl.watchSignals(companyId),
})
lifecycle.beforeQuit(() => minutes.stop())
onSignOut.forget(() => minutes.stop())
registerMinutesIpc(ipc, minutes, createMeetingsApi({
  baseUrl: getServerApiUrl, cookies: session.cookies,
  // ［AI に読ませる］ accepted: the runner's queue (received minutes) is read again at once.
  onReadRequested: companyId => minutes.recheck(companyId),
}))
// 気づき (features/insights, notifications.md "気づき in the app"): read with the session here for the company the
// title bar watches — when it comes on screen, the window's focus, the 30-minute review window and when the title
// bar's look found a change — never on every look; nothing while the member's switch is off.
// 気づき's Mac notification (features/insights/desktop.ts): the member's day limit (default 2), once per insight on this PC, no title or name
// (the lock screen shows it); a click opens 受け箱, whose top is 「気づき」.
// The member's own tuning of 気づき per company, kept on this PC only (features/insights/tuning.ts): sent with each read.
const insightTuning = createInsightTuning({ config, userId: session.userId })
const insightsDesktop = createInsightsDesktop({
  notify: (title, body, companyId) => desktopShell.notify(title, body, () => {
    mainWindowHost.focus()
    appWindow.send('notifications:openTasks', { companyId })
  }),
  store: fileInsightsNotifiedStore(path.join(userDataDir(), 'insights-notified.json')),
  perDay: companyId => insightTuning.get(companyId)?.desktopPerDay,
})
const insights = createInsightsWatch({
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  onChanged: companyId => appWindow.send('insights:changed', { companyId }),
  // A review's new ones: one Mac notification when the server allows it (insightsDesktop above).
  onReviewed: (companyId, reviewed) => insightsDesktop.reviewed(companyId, reviewed),
  tuningOf: companyId => insightTuning.input(companyId),
})
onMainWindowFocus = () => insights.focus()
lifecycle.beforeQuit(() => insights.stop())
onSignOut.forget(() => insights.stop())
// The title bar's 「あなたの番」 and bell (features/notifications): read with the session here; a Mac
// notification only for an approval request, a new item in あなたの番 or a fresh notice the server marks (E-27).
// A click brings the window forward and opens what the notification is about: 受け箱, a record's card beside it, or just the app.
const notifyAndOpen = (title: string, body: string, click: { companyId: string; target: DesktopTarget }) => desktopShell.notify(title, body, () => {
  mainWindowHost.focus()
  if (click.target !== 'app') appWindow.send('notifications:openTasks', { companyId: click.companyId, ...(click.target === 'tasks' ? {} : click.target === 'first' ? { first: true } : click.target) })
})
// 「決めること」 of the new 受け箱 (notifications.md "The new 受け箱"): read through the shared reads, on the notices watcher's
// own moments (`onLook` below) for the company whose switch is on; no clock of its own.
const decideReads = createDecideReads({ baseUrl: getServerApiUrl, cookies: session.cookies, reads: inFlightReads })
const decideWatch = createDecideWatch({
  reads: decideReads,
  onChanged: companyId => appWindow.send('inbox:decideChanged', { companyId }),
})
lifecycle.beforeQuit(() => decideWatch.stop())
onSignOut.forget(() => decideWatch.stop())
const notices = createNotificationsWatcher({
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  onLook: companyId => decideWatch.look(companyId),
  sets: companyId => decideWatch.sets(companyId),
  onChanged: companyId => appWindow.send('notifications:changed', { companyId }),
  // 「あなたの番」 changed and no records signal had told the task list: it hears it once (records:changed).
  onTurnChanged: companyId => appWindow.send('records:changed', { companyId }),
  myTurn: turnReads,
  watchSignals: companyId => agentControl.watchSignals(companyId),
  onWatch: companyId => insights.watch(companyId),
  onChangeFound: companyId => insights.noticesChanged(companyId),
  desktopNotify: notifyAndOpen,
  shownNotices: fileShownStore(path.join(userDataDir(), 'notices-shown.json')),
  gathered: fileGatherStore(path.join(userDataDir(), 'notices-gathered.json')),
  userId: session.userId,
})
// The task list re-reads on records signals (others' changes reaching this member; one burst = once), and
// at once when the member's own AI wrote a record here (recordsChangedHere, given to the chat below). A
// `notifications` signal alone only re-reads the title bar (it tells the list itself when 「あなたの番」 changed).
recordsSignal = companyId => { minutes.recordsSignal(companyId); notices.signal(companyId, true); appWindow.send('records:changed', { companyId }) }
noticesSignal = companyId => notices.signal(companyId)
const recordsChangedHere = (companyId: string) => {
  inFlightReads.changed(companyId)
  notices.signal(companyId, true)
  appWindow.send('records:changed', { companyId })
}
lifecycle.beforeQuit(() => notices.stop())
onSignOut.forget(() => notices.stop())
registerNotificationsIpc(ipc, notices)

// Local chat history and hand-off memos (features/chat-history).
// What keeps a consultation from being put away (features/chat-history/auto-archive.ts), known once the AI turns, 「伝える」
// and とまり are wired below: nothing is put away before.
let archiveUse: ConsultationUse | null = null
startup.mark('main.servicesWired')
let historyLoads = 0
// The companies the signed-in account belongs to (electron/account-scope.ts): what a screen's company id is checked
// against (the history below, the company folders in fs). Not known (offline): the history opens, as before.
const myCompanies = createMyCompanies({ serverUrl: getServerApiUrl, cookies: session.cookies, userId: session.userId, generation: session.generation })
const chatHistory = wireChatHistory(ipc, {
  // Not known offline = allowed; not known because the sign-in changed while asking = refused.
  mayOpen: async companyId => {
    const at = session.generation()
    const mine = session.userId() !== null ? await myCompanies.isMine(companyId) : false
    return session.generation() === at && mine !== false
  },
  generation: () => session.generation(),
  mayOpenNow: companyId => session.userId() !== null && myCompanies.knownNow(companyId) !== false,
  userDataDir: userDataDir(),
  shellEnv,
  claudeCli,
  aiAllowed: () => agentControl.stop.oneShotAiAllowed(),
  windows: conversationWindows,
  onHandoffChanged: (companyId, sessionId) => conversationWindows.send('handoff:changed', { companyId, sessionId }),
  lifecycle,
  // The first company's history read from disk is a phase of its own on the startup timeline.
  consultationUse: () => archiveUse,
  quiet: () => (chatTurns?.runningCount() ?? 0) === 0,
  onHistoryLoaded: (ms, sessions) => {
    if (historyLoads++ === 0) startup.mark('chatHistory.loaded', sessions)
    startup.call('chatHistory.load', ms)
  },
})
startup.mark('main.chatHistoryWired')

// Per-folder write access of the signed-in member (shared/write-access.ts).
// The renderer asks when it opens a company and gets writeAccess:changed
// broadcasts after that; the chat refreshes it per turn, sync after success.
const writeAccessStore = createWriteAccessStore({
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  onChange: (companyId, access) => appWindow.send('writeAccess:changed', { companyId, access }),
})
onSignOut.forget(() => writeAccessStore.clear())
// The key broker's tokens, the member's own keys and skills' tools (features/broker).
const { tokens: brokerTokens } = wireKeyBroker(ipc, { serverUrl: getServerApiUrl, session, paths: allowedRoots })
onSignOut.forget(() => brokerTokens.clear())
// Links in the member's browser (http / https / mailto, a connector's declared app link: external-url.ts).
registerShellIpc(ipc, { shell: desktopShell })
// 「Google で許可」 (features/google): the session stays here; the sign-in page opens in the browser.
const googleApi = registerGoogleIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, shell: desktopShell })
// Google Drive (google-drive.md): the person picks in Google Picker in their own browser (a one-time pick
// ticket; Google needs a signed-in browser); the session stays here and waits for the result.
const drivePicking = createDrivePicking({ baseUrl: getServerApiUrl, cookies: session.cookies, openBrowser: url => desktopShell.openExternal(url), google: googleApi })
// ACB's own players over a document's Google Drive videos (doc-frame.md "ACB's player over Drive embeds
// (plan 4)"): their own session; the bytes relayed from the server's stream route with the member's
// session (Range forwarded), the one video picked in the member's browser first when the server says so.
const drivePlayers = createDrivePlayers({
  shell: server => createDrivePlayerShell(server),
  stream: (companyId, fileId, range, signal) => fetch(`${getServerApiUrl()}/api/companies/${encodeURIComponent(companyId)}/me/google/drive/view/${encodeURIComponent(fileId)}`, {
    redirect: 'error', signal, headers: { Cookie: session.cookies().join('; '), ...(range ? { Range: range } : {}) },
  }),
  pick: async (companyId, fileId, signal) => {
    const r = await drivePicking.pick(companyId, 'files', signal, { fileIds: [fileId], purpose: 'view' })
    if (!r.ok) return { ok: false, reason: r.reason === 'cancelled' || r.reason === 'timed-out' ? r.reason : 'other', message: r.message }
    return r.picks.some(p => p.id === fileId) ? { ok: true, kept: true } : { ok: true, kept: false, notKept: drivePickRefusedText(r.refused, r.refusedWhy) ?? undefined }
  },
  openExternal: url => desktopShell.openExternal(url),
  notify: (_windowId, event) => appWindow.send('docView:event', event),
})
lifecycle.beforeQuit(() => drivePlayers.closeAll())
// Their streams are aborted.
onSignOut.forget(() => drivePlayers.closeAll())
// 「今日の予定」 (features/calendar): the member's own meetings today, read by the server with the session here.
// Asked once when the task list and 「確かめること」 ask at the same moment.
const calendarApi = createCalendarApi({ baseUrl: getServerApiUrl, cookies: session.cookies })
const calendarToday = createCalendarTodayReads({ reads: inFlightReads, read: calendarApi.today })
registerCalendarIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, today: calendarToday.today })
// The chat card's 「変更前の値を書き戻す」: the person's own action, with the session (never the AI's token).
registerPluginOperationsIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// Search hits, the record card and a file's 「つながっているもの」 (features/record-views).
registerRecordViewsIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
registerRecordsTableIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// 「会議のあと」 (4b-4 PR6-A): the run's files on this PC and the card's mark; removable with its feature folder.
registerAfterMeetingIpc(ipc, {
  paths: allowedRoots, baseUrl: getServerApiUrl, cookies: session.cookies,
  recordsRoot: () => path.join(userDataDir(), 'job-set-runs'), marksRoot: () => path.join(userDataDir(), 'after-meeting'),
})
// The chat's approval card: approving is the person's own act, with the session (no AI route approves).
registerApprovalsIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// Settings → 「不在と代わりの人」 (features/absences): the member's own absences, with the session.
registerAbsencesIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// Member proposals (features/jobs/proposals): the chat card's 「これで管理者に出す」 is the member's own press, with the
// session — no chat-server route, AI tool or record token reaches it (jobs.md "Member proposals").
registerJobProposalsIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// 「任せた仕事」 (features/works): the 「任せる案」 card's ［任せる］ is the member's own press, with the session only.
registerWorksIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// 「毎週同じ時間にやりましょうか？」 (features/jobs/repeat-asks): this PC's count of the Skills a member's AI used, never sent anywhere.
const jobRepeatAsks = createJobRepeatAsks({ file: () => path.join(userDataDir(), 'job-repeat-asks.json'), userId: session.userId, home: os.homedir(), log: safeLog })
registerJobRepeatAsksIpc(ipc, jobRepeatAsks)
// Settings → 「自動の仕事」 (features/jobs): the jobs the member is responsible for, with the session.
registerJobsIpc(ipc, {
  baseUrl: getServerApiUrl, cookies: session.cookies,
  // A job's deliverable place outside (jobs.md): Google's kind is a Drive folder the member picks in Google Picker.
  choosePlace: async (companyId, place) => {
    if (place.connector !== 'google' || place.kind !== 'drive_folder') return { ok: false, message: 'このアプリでは、この置き先を選べません。アプリを新しくしてください。' }
    const picked = await drivePicking.pick(companyId, 'folder')
    if (!picked.ok) return { ok: false, message: picked.message }
    const folder = picked.picks.find(p => p.kind === 'folder')
    if (!folder) return { ok: false, message: drivePickRefusedText(picked.refused, picked.refusedWhy) ?? '選んだフォルダを使えませんでした（追加できる権限のあるフォルダを選んでください）。' }
    // A folder seen outside the company (or not known): the job's AI could never put there — said now, not at its first run.
    // The server's put still decides (DRIVE_FOLDER_SHARED_OUTSIDE).
    const outside = driveFolderSharingText(folder.sharing, 'job')
    return outside ? { ok: false, message: outside } : { ok: true, ref: folder.id }
  },
})
// AI に任せること → 「受信を読む」「AI が自動で進める」 (features/work-switches): the member's own, with the session.
// 「気づき」 as the server answers it here: turned on → read now; off → nothing more is read (features/insights).
registerRecordSwitchesIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
registerWorkSwitchesIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, onSwitches: (companyId, switches) => insights.memberSwitch(companyId, switches.insights?.on) })
// 見られる人 for the lists (features/viewers): with the session.
registerViewersIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// The chat AI's read-only company files (company-files/): the session stays
// here in the main process; answers are cached briefly per member.
const companyFilesApi = createCompanyFilesApi({ baseUrl: getServerApiUrl, cookies: session.cookies, log: appLog })
onSignOut.forget(() => companyFilesApi.clear())
// Execution runs (S10b): which consultation runs which claimed 「AI の番」; its record tokens are bound to the run.
const aiRunRegistry = createRunRegistry()
// Working folders of companies without the shared company folder (client/shared/company-folder.ts):
// registered by companySetup:openWorkingFolder; no git ever runs in one (services/working-folders.ts).
const workingFolders = createWorkingFolders()
// The app's git (binary, credentials, guarded configuration: services/app-git.ts), refusing working folders.
const appGit = withoutWorkingFolders(createAppGit({ token: session.gitToken, serverUrl: getServerApiUrl, appGitDir: () => path.join(userDataDir(), 'git') }), workingFolders)
// The company's Skills, rules and AI instructions in a working folder (features/skill-shelf): fetched
// when the folder opens and, at most every few minutes, when the AI policy answers.
let skillShelfChanged: (root: string) => void = () => {}
const shelfClient = createShelfClient({ baseUrl: getServerApiUrl, cookies: session.cookies })
const skillShelf = createSkillShelfStore({
  dir: () => path.join(userDataDir(), 'skill-shelf'),
  userId: session.userId,
  client: shelfClient,
  onChanged: (companyId, root) => {
    skillShelfChanged(root)
    appWindow.send('skillShelf:changed', { companyId })
  },
})
agentControl.policy.onPolicy(companyId => skillShelf.poll(companyId))
// Which Skill a consultation used (records.md "Which Skill"): folder name + git tree id (the shelf's version in a working folder), read-only git, never a blob fetched.
const skillUses = createSkillUseReporter({
  baseUrl: getServerApiUrl, cookies: session.cookies, home: os.homedir(), log: appLog,
  git: (root, args) => appGit.create(root, { GIT_NO_LAZY_FETCH: '1' }).raw(args),
  shelfVersion: (root, rel) => (workingFolders.has(root) ? skillShelf.versionOf(root, rel) : undefined),
})
// A job's run whose token call says the run is over stops its AI (stage 4b-2, jobs.md "Fail closed"): the AI-turn claims
// are made below (they need this API); bound once they exist, long before any turn runs.
let jobRunRefused: (companyId: string, conversationId: string, runId: string, status: number, code: string | undefined) => void = () => {}
const recordsApi = createRecordsApi({
  baseUrl: getServerApiUrl, cookies: session.cookies, userId: session.userId, generation: session.generation, log: appLog, runOf: aiRunRegistry.runOf,
  beforeWrite: conversationId => skillUses.settled(conversationId),
  onRunRefused: (companyId, conversationId, run, status, code) => jobRunRefused(companyId, conversationId, run.id, status, code),
})
// 「AI の番」 run automatically (features/ai-turns): the hidden consultation runs in the main
// window; main claims the server's execution run and the record by its version, and settles it afterwards.
// A business plugin's step's pinned procedure (plugin-steps.md): the package C2 keeps, or the company Skill's tree.
const readPluginProcedure = createProcedureReader({
  folderOf: (companyId, pluginId, version) => agentControl.pluginPackages.folderOf(companyId, pluginId, version),
  git: (gitRoot, args) => appGit.create(gitRoot, { GIT_NO_LAZY_FETCH: '1' }).raw(args),
})
// git for a job's new-files check (no lazy fetch: what is not here is not looked at).
const jobGit = (cwd: string, args: string[]) => appGit.create(cwd, { GIT_NO_LAZY_FETCH: '1' }).raw(args)
const aiTurnClaims = createAiTurnClaims({
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  records: recordsApi,
  agent: () => config.authMode(),
  windowOpen: () => { const win = mainWindowHost.window(); return !!win && !win.isDestroyed() },
  aiAllowed: () => agentControl.stop.oneShotAiAllowed(),
  // No person present: an AI turn starts only on a stop policy the server confirmed recently (agent-stop.md).
  stopPolicyConfirmed: companyId => agentControl.stop.stopPolicyConfirmed(companyId),
  runs: aiRunRegistry,
  // This app instance (per launch): the server's claim holder.
  deviceId: `app-${randomUUID()}`,
  // Another PC (or a person) moved the record on: read the notices again rather than in 10 minutes.
  recordMovedOn: companyId => minutes.recheck(companyId),
  readProcedure: readPluginProcedure,
  // 自動の仕事 on this PC (jobs.md "The app's runner"): a shelf Skill's pinned version, checked; new files of a
  // place (a working folder by time, the shared folder by git's history); its AI stopped before the time runs out.
  jobs: {
    // A held run keeps the PC from sleeping (the display may still sleep); its release is the runner's, once.
    keepAwake,
    readShelfSkill: async (companyId, item, skill, version) => {
      const got = await shelfClient.content(companyId, { id: item, kind: 'skill', name: skill, department: null, version })
      const file = got.ok ? got.files.find(f => f.path === 'SKILL.md') : undefined
      return file ? Buffer.from(file.bytes).toString('utf8') : null
    },
    fetchMark: async (companyRoot, place) => {
      if (!companyRoot) return null
      const root = allowedRoots.validate(companyRoot)
      return workingFolders.has(root) ? null : gitFetchMark(jobGit, root, place)
    },
    checkPoint: async (companyRoot, place, mark) => {
      if (!companyRoot) return null
      const root = allowedRoots.validate(companyRoot)
      return workingFolders.has(root) ? { commit: null } : gitCheckPoint(jobGit, root, place, mark)
    },
    newFiles: async (companyRoot, place, window) => {
      if (!companyRoot) return null
      const root = allowedRoots.validate(companyRoot)
      if (workingFolders.has(root)) return newFilesByTime(root, place, window.since, window.until, window.offset)
      return window.upto ? newFilesByGit(jobGit, root, place, { since: window.since, sinceCommit: window.sinceCommit, upto: window.upto }) : null
    },
    stopTurn: (conversationId, reason = 'job-ended') => { chatTurns?.abort(info => info.appSessionId === conversationId, reason) },
    // A set watch (4b-4 PR5): the pinned Skills' copy and the PC records in the app's data, never the company folder.
    setWatch: createSetWatchFs({
      git: jobGit,
      gitBlob: (root, sha) => appGit.create(root, { GIT_NO_LAZY_FETCH: '1' }).binaryCatFile(['blob', sha]),
      copiesRoot: () => path.join(userDataDir(), 'job-skill-copies'),
      recordsRoot: () => path.join(userDataDir(), 'job-set-runs'),
    }),
  },
})

// 「伝える」 (features/relay, chat-and-agents.md "Passing words to another consultation"): the one mouth. Targets are this
// company's consultations in the history on this PC, never one a run of this app is in; offers go to the window that
// shows the target (else the main window, which opens it). とまり's 「伝える」 (features/tomari/relay.ts) takes `relayMouth`.
const relayTargets: RelayTargets = {
  consultations: companyId => {
    // Live consultations only: words are never passed into one put away (archive memo, decision 3).
    try { return chatHistory.history.list(companyId).map(s => ({ id: s.id, title: s.title })) } catch { return null }
  },
  automatic: (_companyId, sessionId) => aiTurnClaims.runsConversation(sessionId),
  hasMessage: (companyId, sessionId, messageId) => {
    // Read from the archive too (never brought back by it): a delivered message stays delivered after it is put away.
    try { return chatHistory.history.get(companyId, sessionId)?.messages.some(m => m.id === messageId) ?? false } catch { return false }
  },
}
// Which consultation made a company file, in this run (features/chat/made-files.ts): the chat server tells it; ③ reads it.
const madeFiles = createMadeFiles()
const relayMouth = createRelayMouth({
  targets: relayTargets,
  // Words the member asked とまり to tell a consultation go into its running turn (owner 2026-12-17 A; relay.ts).
  steer: { steer: async (companyId, sessionId, text, mark) => (chatTurns ? (await chatTurns.steerRelay(sessionId, companyId, text, mark)).status : 'unavailable') },
  port: {
    offer: offer => {
      const contents = webContentsForSession(offer.sessionId)
      if (!contents || contents.isDestroyed()) return false
      contents.send('relay:offer', offer)
      return true
    },
    withdraw: relayId => conversationWindows.send('relay:withdrawn', { relayId }),
  },
})
registerRelayIpc(ipc, { mouth: relayMouth, showsConsultation: (event, companyId, sessionId) => chatWindows.showsConsultation(event, companyId, sessionId) })
// Its runs are let go: renewed on, they would stay 「進めています」 for the same person signing in again.
onSignOut.forget(() => aiTurnClaims.signedOut())
jobRunRefused = aiTurnClaims.runRefused
registerAiTurnsIpc(ipc, {
  claims: aiTurnClaims,
  isMainWindow: senderId => mainWindowHost.isWindow(senderId),
  paths: allowedRoots,
})
// Lanes (ipc-and-main-process.md "Lane markers"): one line per feature, `register<Feature>Ipc(ipc, { … })`
// or `wire<Feature>(ipc, { … })` from features/<feature>/, right under your lane's ▼.
// lane A ▼
const slackApi = registerSlackIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, shell: desktopShell })
registerCloudRunnerIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, shell: desktopShell })
registerThreadsIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies })
// A plugin's screen (plugin-frame.md): acb-plugin:// from the verified packages only, and its bridge.
const pluginFiles = createPluginFileServer({ packages: { keptPackage: (id, version, companyId) => agentControl.pluginPackages.keptPackage(id, version, companyId) } })
servePluginFiles(pluginFiles, appSessionExitsClosed)
// The four slots' screens (A6): only verified packages the company lists now.
registerPluginScreensIpc(ipc, {
  listed: async companyId => (agentControl.policy.get(companyId) ?? await agentControl.policy.refresh(companyId, { timeoutMs: 5_000 }))?.plugins ?? null,
  settled: () => agentControl.pluginPackages.idle(),
  declaration: (companyId, ref) => pluginFiles.declaration(companyId, ref),
  isMainWindow: senderId => mainWindowHost.isWindow(senderId),
})
// 「返事の下書きを、わたしの書き方に合わせる」: summaries of the member's own sent messages, kept on this PC per account and company.
const writingStyles = createWritingStyles({
  dir: () => path.join(userDataDir(), 'writing-style'),
  userId: session.userId,
  session: session.cookies,
  server: createWritingSourcesApi({ baseUrl: getServerApiUrl, cookies: session.cookies }),
  summarize: createWritingSummarizer({
    settings: () => ({ authMode: config.authMode(), apiKey: apiKey.read() }),
    claudeInstalled: claudeCli.isInstalled, getCli: claudeCli.path, getEnv: shellEnv.env,
    cwd: () => path.join(userDataDir(), 'writing-style-work'),
  }),
  aiAllowed: () => agentControl.stop.oneShotAiAllowed(),
})
// One still reading this account's messages (or summarizing them) stops at once.
onSignOut.forget(() => writingStyles.signedOut())
registerWritingStyleIpc(ipc, writingStyles)
// lane A ▲
// lane B ▼
// とまり's settings on this PC, per account (T14); T10's session reads `tomariSettings` for its turns.
const tomariSettings = createTomariSettings({ config, userId: session.userId })
registerContactIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, changed: companyId => inFlightReads.changed(companyId) })
// The new 受け箱's 「決めること」 (features/inbox/decide-watch.ts): read on the title bar's watcher's moments, only while the switch is on.
registerDecideIpc(ipc, decideWatch, decideReads, { isMainWindow: senderId => mainWindowHost.isWindow(senderId) })
registerInsightsIpc(ipc, insights, insightTuning)
// とまり (features/tomari): its own file per account × company on this PC (T2), and its one conversation in the chat (T10).
// Who sees とまり (owner decision 2026-11-30: every member of the company, with their own 「とまりを使う」 on — 「気づき」
// is not asked): the one gate every とまり part asks (tomari:shown).
const tomariGate = createTomariGate({
  role: companyId => companyRoleFromServer(getServerApiUrl(), session.cookies(), companyId),
  tomariOn: () => tomariSettings.enabled(),
  // The role is kept a minute per member × company; sign-in and sign-out forget it (below, registerAuthIpc).
  userId: session.userId,
})
onSignOut.forget(() => tomariGate.forget())
// Set once とまり's Mac notification exists (below): a state change may be one (T15).
let tomariTurnMayNotify: (companyId: string) => void = () => {}
const tomariStore = createTomariStore({
  dir: () => path.join(userDataDir(), 'tomari'), userId: session.userId, session: session.cookies,
  // A request, a relay or the memo changed: the screen reads 「頼んだこと」 again (T12), and a request that became
  // 「あなたの番です」 may be one Mac notification (T15).
  stateChanged: companyId => {
    appWindow.send('tomari:changed', { companyId })
    tomariTurnMayNotify(companyId)
  },
})
// What keeps a consultation from being put away (chat history, above): each fact from the part that owns it.
archiveUse = {
  shownInWindow: sessionId => chatWindows.windowForSession(sessionId) !== undefined,
  aiTurnRuns: sessionId => aiTurnClaims.runsConversation(sessionId),
  // Before the chat server started nothing runs in a consultation; unknown then counts as busy.
  turnBusy: sessionId => chatTurns ? chatTurns.isBusy(sessionId) : true,
  ...tomariConsultationUse(companyId => tomariStore.read(companyId)),
  relayWaiting: (companyId, sessionId) => relayMouth.waitsFor(companyId, sessionId),
}
// The company whose とまり conversation the main window's chat shows (tomari:onScreen), for the member who said so; a page
// that went or a closed window forgets it.
const tomariOnScreen = createTomariOnScreen({ userId: session.userId, focused: () => mainWindowHost.isFocused() })
const pageGoneBeforeTomari = onMainPageGone
onMainPageGone = () => { pageGoneBeforeTomari(); tomariOnScreen.clear() }
const closedBeforeTomari = closeChatWindowsWithMain
closeChatWindowsWithMain = () => { closedBeforeTomari(); tomariOnScreen.clear() }
// とまり's Mac notification (T15, features/tomari/desktop.ts): when a 「頼んだこと」 became 「あなたの番です」, no title, ≤ 3 a
// company day, 9:00–18:00 of a business day, never while とまり is in front of the member; a click opens 受け箱.
const tomariDesktop = createTomariDesktop({
  userId: session.userId,
  shown: companyId => tomariGate.shown(companyId),
  requests: companyId => tomariStore.read(companyId)?.state.requests ?? null,
  onScreen: companyId => tomariOnScreen.is(companyId),
  notify: (title, body, companyId) => desktopShell.notify(title, body, () => {
    mainWindowHost.focus()
    appWindow.send('notifications:openTasks', { companyId })
  }),
  store: fileTomariNotifiedStore(path.join(userDataDir(), 'tomari-notified.json')),
})
tomariTurnMayNotify = companyId => { void tomariDesktop.changed(companyId) }
// Live or put away, without reading an archived body when the archive's index is read (many requests list titles).
const consultationTitle = (companyId: string, sessionId: string) => chatHistory.history.titleOf(companyId, sessionId)
/** The hand-offs' 「全部終わった」 lines (set once the queue below is made; 「頼んだこと」 is read only after start-up). */
let tomariGroupsDue: ((handle: TomariMemberStore) => void) | null = null
/** A press on a group's finishing (stage 2a; set once the queue below is made). */
let tomariPressFinish: TomariHandoffs['pressFinish'] | null = null
const tomariConversationOf = (companyId: string) => { const userId = session.userId(); return userId ? tomariConversationId(userId, companyId) : null }
// 「とまりのメモ」 at fixed times: the member's agent as a tool-less one-shot; record titles read with the session never stay.
const tomariRecordReads = createRecordViewsApi({ baseUrl: getServerApiUrl, cookies: session.cookies })
const tomariMemos = createTomariMemos({
  settings: () => ({ authMode: config.authMode(), apiKey: apiKey.read() }),
  claudeInstalled: claudeCli.isInstalled, getCli: claudeCli.path, getEnv: shellEnv.env,
  cwd: () => path.join(userDataDir(), 'tomari-memo-work'),
  aiAllowed: () => agentControl.stop.oneShotAiAllowed(),
  titles: async (companyId, ids) => {
    const answer = await tomariRecordReads.topics(companyId, ids)
    return answer.success ? Object.fromEntries(Object.entries(answer.topics).map(([id, topic]) => [id, topicRecordTitle(topic)])) : null
  },
  changed: companyId => appWindow.send('tomari:changed', { companyId }),
})
// 「頼んだこと」 above the inbox (T12): from とまり's file where the gate shows とまり; its settle cards' count; 「閉じた時刻」 (④).
const tomariAsked = createTomariAsked({
  store: tomariStore, shown: companyId => tomariGate.shown(companyId), conversationIdOf: tomariConversationOf, consultationTitle,
  makeMemo: (handle, reason) => { void tomariMemos.make(handle, reason) },
  // A group's 「全部終わった」 line the app could not put in before it stopped goes in when とまり is read again.
  groupsDue: handle => { tomariGroupsDue?.(handle) },
  pressFinish: (handle, groupId, action, seen) => tomariPressFinish?.(handle, groupId, action, seen) ?? { ok: false, reason: 'refused' },
})
lifecycle.beforeQuit(() => tomariAsked.closing())
const tomariSession = createTomariSession({
  store: tomariStore,
  userId: session.userId,
  // The one gate (a member of the company with 「とまりを使う」 on), and only on an agent that can run it with とまり's tools alone (T5).
  // Its `answer` tells a role not read now (the screen asks again) from a definite no.
  shown: companyId => tomariGate.answer(companyId),
  agentRefusal: () => tomariAgentRefusal(AGENTS[config.authMode()].capabilities),
  // 「とまりが覚え直すまでの長さ」 (T14) goes to T3 for とまり's turns only.
  compaction: agent => tomariSettings.forTurn(agent),
  changed: companyId => appWindow.send('tomari:changed', { companyId }),
  saved: (handle, messages) => tomariAsked.conversationSaved(handle, messages),
  // 「渡した仕事の今」 (stage 1): a handed consultation's title and what it asks, from this PC's history.
  consultation: (companyId, sessionId) => chatHistory.history.get(companyId, sessionId),
})
// 「とまりを使う」 off closes とまり's conversation in main too (no turn, read or save from a screen still holding its id).
registerTomariIpc(ipc, tomariSettings, { switchedOff: () => tomariSession.closeAll() })
// The chat's Mac notification and badge (chat UI memo 2026-12-16 item 3): a click brings the main window forward.
registerChatAttentionIpc(ipc, {
  isMainWindow: senderId => mainWindowHost.isWindow(senderId),
  store: fileChatAttentionStore(path.join(userDataDir(), 'chat-attention.json')),
  notify: notice => desktopShell.notify(notice.title, notice.body, () => mainWindowHost.focus()),
  setBadge: count => desktopShell.setBadgeCount(count),
})
registerTomariConversationIpc(ipc, {
  session: tomariSession, gate: tomariGate, isMainWindow: senderId => mainWindowHost.isWindow(senderId),
  onScreen: companyId => tomariOnScreen.set(companyId),
})
// とまり's 「伝える」 (T6): the mouth with とまり's file; its card's presses only from とまり's conversation while the gate shows it.
const tomariRelay = createTomariRelay({
  mouth: relayMouth, store: tomariStore, shown: companyId => tomariGate.shown(companyId), consultationTitle,
  isTomari: (conversationId, companyId) => {
    const userId = session.userId()
    return !!userId && tomariSession.isTomari(conversationId) && tomariConversationId(userId, companyId) === conversationId
  },
  changed: (companyId, relayId) => appWindow.send('relay:changed', { companyId, relayId }),
  tomariConversation: tomariConversationOf,
})
// What handed consultations made (stage 2b): recorded by the app when it happens (the chat's new files, the Drive tool's
// puts), checked again (company folder, links, left out, private folders read now) whenever shown or opened.
let tomariPrivateReads: Pick<PrivateFolderGuards, 'readableFresh'> | null = null
const tomariMade = createTomariMade({
  store: tomariStore, shown: companyId => tomariGate.shown(companyId),
  // The private folders the member reads now: the server's answer got now, never an earlier one (set once those guards
  // are made below; until then: not known).
  readableNow: async companyId => tomariPrivateReads?.readableFresh(companyId, 3_000),
  notDownloaded: root => notDownloadedFolders(root),
  // A registered company folder, and this company's own checkout (its private scopes' record names the company; a
  // working folder without one has no private folders): never another company's folder with this company's records.
  companyRoot: (companyId, root) => {
    const r = allowedRoots.rootOf(root)
    if (r === null || r !== path.resolve(root)) return null
    const scopes = readPrivateScopesCache(r)
    return !scopes || scopes.companyId === companyId ? r : null
  },
  openPath: abs => desktopShell.openPath(abs),
  openCloud: async fileId => { const url = driveFileViewUrl(fileId); if (!url) return false; await desktopShell.openExternal(url); return true },
})
registerTomariAskedIpc(ipc, {
  asked: tomariAsked, relay: tomariRelay, redeem: (markIds, target) => ownWordsMarks.redeem(markIds, target), isMainWindow: senderId => mainWindowHost.isWindow(senderId),
  made: tomariMade, conversationIdOf: tomariConversationOf, shown: companyId => tomariGate.shown(companyId),
  // The cards handed consultations show (stage 2c): read from their history each time; mirrorable kinds drawn in とまり's list.
  handedCards: createTomariHandedCards({ store: tomariStore, shown: companyId => tomariGate.shown(companyId), consultation: (c, id) => chatHistory.history.get(c, id) }),
})
registerRelayCardIpc(ipc, {
  cards: tomariRelay,
  redeem: (markIds, target) => ownWordsMarks.redeem(markIds, target),
  showsConsultation: (event, companyId, sessionId) => chatWindows.showsConsultation(event, companyId, sessionId),
})
// とまり's hand-offs to consultations started behind the shown one (T7), only where とまり is shown (the gate).
// The private-read mark kept with each consultation (restart, closed tab; とまり's hand-offs named after 「全部忘れる」).
const privateMarks = createPrivateMarksStore({ dir: () => path.join(userDataDir(), 'private-marks'), userId: session.userId })
// とまり's group of a finishing keeps whether a member consultation read a private folder: this run's memory, the mark
// kept on this PC (an earlier run's too) and とまり's own finishing, asked in one place (private-mark.ts).
const tomariPrivateMarks = createPrivateMarkBook({
  kept: privateMarks,
  finishing: (_companyId, conversationId) => tomariStore.finishingAnywhere(conversationId)?.readPrivate ?? false,
})
const tomariHandoffs = createTomariHandoffs({
  store: tomariStore,
  starts: hiddenStarts,
  handedTo: (companyId, conversationId) => {
    const userId = session.userId()
    if (!userId) throw new Error('nobody signed in')
    privateMarks.addSource(companyId, conversationId, tomariConversationId(userId, companyId))
  },
  changed: companyId => appWindow.send('tomari:changed', { companyId }),
  finished: handle => { void tomariMemos.make(handle, 'handoffFinished') },
  every: (ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer) },
  // A start given up on whose AI began late is stopped the way the chat's stop does (never an ad-hoc kill).
  stopWork: (_companyId, conversationId) => chatTurns?.abort(info => info.appSessionId === conversationId, 'handoff-given-up') ?? 0,
  // A turn of とまり may still add to its group: no 「全部終わった」 line while one is prepared or runs.
  busy: handle => chatTurns?.isBusy(tomariConversationId(handle.userId, handle.companyId)) ?? false,
  // A group's finishing (stage 2a): its materials read now from this PC's history (title, last answer), whether one read a
  // private folder in this run (I16c), and whether the member's agent can be held to a folder without a shell (D-N5).
  material: (companyId, sessionId) => {
    const consultation = chatHistory.history.get(companyId, sessionId)
    return consultation ? { title: consultation.title ?? null, answer: lastAnswerOf(consultation)?.text ?? null } : null
  },
  readPrivate: (companyId, conversationId) => tomariPrivateMarks.saysRead(companyId, conversationId),
  enforceable: () => AGENTS[config.authMode()].capabilities.dropsOwnTools,
})
tomariGroupsDue = handle => { tomariHandoffs.groupsDue(handle) }
tomariPressFinish = (handle, groupId, action, seen) => tomariHandoffs.pressFinish(handle, groupId, action, seen)
handedInWindows = (companyId, sessionId, status) => {
  const handle = tomariStore.forSignedIn(companyId)
  if (!handle) return
  void tomariGate.shown(companyId).then(shown => {
    if (shown) tomariHandoffs.observe(handle, sessionId, { state: status.state, ...(status.kind ? { kind: status.kind } : {}) })
  }, () => {})
}
registerTomariHandoffIpc(ipc, { handoffs: tomariHandoffs, store: tomariStore, shown: companyId => tomariGate.shown(companyId), fromMainWindow: (event, companyId) => chatWindows.showsConsultation(event, companyId, null) })
// ③ After ［レビュー完了］ (T13): 「AI に直してもらう」 to the consultation that made the document (this run's `madeFiles`)
// through the relay mouth, else to a new one (T7); only where とまり is shown, only with the press's mark.
const tomariReview = createTomariReview({
  store: tomariStore, mouth: relayMouth, targets: relayTargets, handoffs: tomariHandoffs,
  shown: companyId => tomariGate.shown(companyId), tomariConversation: tomariConversationOf,
  makerOf: (companyId, document) => madeFiles.makerOf(companyId, document), consultationTitle,
  changed: companyId => appWindow.send('tomari:changed', { companyId }),
})
registerTomariReviewIpc(ipc, { review: tomariReview, redeem: (markIds, target) => ownWordsMarks.redeem(markIds, target), isMainWindow: senderId => mainWindowHost.isWindow(senderId) })
// とまり's turn in the chat (T5's narrowing): its tools, its reads (気づき, 「頼んだこと」), 「伝える」 and its session (T10);
// and the consultations it handed work to (T8).
const tomariNarrowing = tomariTurnNarrowing({
  isTomari: tomariSession.isTomari,
  // T8 (D7): a consultation とまり handed work to asks another person only through the 「頼む案」 card.
  isHanded: conversationId => tomariStore.startedByTomariAnywhere(conversationId),
  // Stage 2a (D-N5): a finishing started without a press is held to its folder, with no shell.
  isHeldFinishing: conversationId => tomariStore.finishingAnywhere(conversationId)?.enforced ?? false,
  reads: companyId => [
    insightsListProvider({ insights: c => insights.refreshNow(c) })(companyId),
    tomariRequestsProvider({ store: tomariStore, consultationTitle })(companyId),
    // 「あの件どうなった？」 (memo 62): the 件's consultation, found on demand (とまり follows only what it handed on).
    // Consultations put away count (archive memo P2): live and archived together, then today's order.
    tomariConsultationsProvider({ summaries: c => chatHistory.history.summariesWithArchived(c), summariesReady: c => chatHistory.history.archiveReady(c) })(companyId),
    // U3 (N10): the member's own calendar, ≤ 14 days, with the session; never `/me/calendar/today`.
    calendarUpcomingProvider({ upcoming: calendarApi.upcoming, account: session.userId })(companyId),
  ],
  relay: { relay: tomariRelay, store: tomariStore, consultationTitle },
  handoff: { store: tomariStore, handoffs: tomariHandoffs, shown: c => tomariGate.shown(c), summaries: c => chatHistory.history.summariesWithArchived(c), summariesReady: c => chatHistory.history.archiveReady(c) },
  // Stage 0-C (D-O7): the results of the consultations とまり handed on, by id, in a budget apart from search_consultations'.
  handedResults: {
    store: tomariStore, consultation: (c, id) => chatHistory.history.get(c, id),
    memo: async (c, s) => (await readValidMemo(chatHistory.handoffStore, c, s))?.markdown,
  },
  prepare: (request, agent) => tomariSession.prepare(request, agent),
  inputMessages: (conversationId, messages) => tomariSession.inputMessages(conversationId, messages),
  safetyRefused: conversationId => tomariSession.safetyRefused(conversationId),
})
// lane B ▲
// lane C ▼
registerPluginStepsIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, readProcedure: readPluginProcedure, paths: allowedRoots, isWorkingFolder: root => workingFolders.has(root) })
// Where a step's run or consultation may write: its deliverable folder (plugin-steps.md).
const stepWriteAreas = createStepWriteAreas({ baseUrl: getServerApiUrl, cookies: session.cookies, automatic: conversationId => aiTurnClaims.pluginStepWriteArea(conversationId) })
const bindPersonStep = createPersonStepBinder({ baseUrl: getServerApiUrl, cookies: session.cookies })
// A plugin screen's bridge (features/plugins/bridge-ipc.ts), and its runs (features/plugin-steps/runs.ts): the person's
// step, started from the screen as their own consultation behind the shown one; the screen follows its AI and answers it.
const pluginBridgeDeps = {
  baseUrl: getServerApiUrl, cookies: session.cookies, isMainWindow: (senderId: number) => mainWindowHost.isWindow(senderId),
  keeps: (id: string, version: string, companyId: string) => agentControl.pluginPackages.keptPackage(id, version, companyId) !== null,
}
const runMails = createOutboundMailApi({ baseUrl: getServerApiUrl, cookies: session.cookies, timeoutMs: 15_000 })
const pluginRuns = createPluginRuns({
  door: createPluginBridgeApi(pluginBridgeDeps).relay,
  // A package's procedure (a company Skill's needs the company folder, which a screen does not hand: not found).
  readProcedure: (companyId, pin, file) => readPluginProcedure(companyId, pin, file, null),
  bind: async (companyId, conversationId, step) => {
    const bound = await bindPersonStep(companyId, conversationId, step)
    stepWriteAreas.forget(companyId, conversationId)
    return bound
  },
  hidden: hiddenStarts,
  stopTurn: conversationId => { chatTurns?.abort(info => info.appSessionId === conversationId, 'run-stopped') },
  answerChoices: (conversationId, answers) => agentInteractions.answerChoices(conversationId, answers),
  account: () => { const userId = session.userId(); return userId ? { userId, generation: session.generation() } : null },
  // A run's mail draft, read with the person's session as the inbox's card reads it: its state closes the run's confirm.
  mailState: async (companyId, draftId) => {
    const r = await runMails.get(companyId, draftId)
    if (r.success) return r.draft ? r.draft.state : null
    // Not the person's to read any more (deleted, or out of their reach): the confirm closes as stale. Offline: unknown.
    return r.code === 'MAIL_NOT_FOUND' ? 'gone' : null
  },
})
// The approval banner, unasked in a step that works by itself behind a plugin's screen (features/agent-interactions).
// The send stays unguarded, as it always was: a destroyed window rejects the approval.
const toolApprovals = createToolApprovals(request => webContentsForSession(request.appSessionId)?.send('tool-approval-request', request), id => pluginRuns.worksAlone(id))
registerAgentInteractionsIpc(ipc, { interactions: agentInteractions, approvals: toolApprovals })
// A screen's `documents.read` (係 C3): the company's own clone on this PC, known from the clone itself (company-roots.ts).
const cloneFacts = {
  originOf: async folder => (await appGit.create(folder).raw(['config', '--local', '--get', 'remote.origin.url']).catch(() => '')).trim() || null,
  serverUrl: getServerApiUrl,
  originRefusal: folder => originRefusal(appGit.originVerdict(folder)),
} satisfies Partial<CompanyRootCheckDeps>
const companyRootOf = (companyId: string) => companyCloneAmong(cloneFacts, companyId, allowedRoots)
// 「段落の書き換え案」: the consultation's AI proposes a paragraph of what a step made; the member's press on the card rewrites it.
const paragraphRewrites = createParagraphRewrites({
  madeFiles: createMadeFilesReader({ baseUrl: getServerApiUrl, cookies: session.cookies }),
  rootOf: companyRootOf,
  paths: allowedRoots,
  memberId: () => session.userId(),
})
registerParagraphRewritesIpc(ipc, paragraphRewrites)
const pluginDocuments = createPluginDocuments({
  door: createPluginBridgeApi(pluginBridgeDeps).relay,
  rootOf: companyRootOf,
  tidy: paragraphRewrites.tidy,
})
// The same bridge, for main's own question about a plugin screen's reads (the chat server's screen marks).
const screenPluginBridge = createPluginBridgeApi({ ...pluginBridgeDeps, timeoutMs: 5_000 })
// 「ブラウザ操作」 (agent-browser.md "The app's window"): the member opens a site the company allowed in a
// window of its own and logs in there; the AI is not connected yet. Only a valid policy answer opens anything.
// Its login lives in memory, or is kept on this PC only next to enclosed AI turns (agent-browser.md "Keeping a login on
// disk"): any other browser session an earlier build kept on disk goes first; kept ones are judged from the policy.
removeLeftoverBrowserPartitions(userDataDir())
const lstep = lstepConnector()
// A write run's stand-ins (design 「ブラウザの添付」 12-23): main's own folder, emptied at start (a run cut by a crash
// leaves none behind); the window puts nothing but a stand-in from here into a page.
const browserStandInRoot = () => path.join(userDataDir(), 'browser-attach')
try { fs.rmSync(browserStandInRoot(), { recursive: true, force: true }) } catch { /* emptied at the next start */ }
const browserShell = createBrowserWindowShell({
  standInRoot: browserStandInRoot, appWindow: mainWindowHost.window,
  notify: (title, words) => desktopShell.notify(title, words, () => mainWindowHost.focus()),
  // Over the held window itself, where the person just pressed; Return and Esc are the one that sends nothing.
  askSend: (win, about, signal) => dialog.showMessageBox(win, {
    type: 'question', message: HELD_SEND_WORDS.message(about.pressed), detail: HELD_SEND_WORDS.detail(about), buttons: [HELD_SEND_WORDS.stop, HELD_SEND_WORDS.once],
    defaultId: 0, cancelId: 0, noLink: true, signal,
  }).then(r => r.response === 1),
})
const browserPartitionsDir = () => path.join(userDataDir(), 'Partitions')
const keptLogins = createKeptLogins({
  partitionsDir: browserPartitionsDir,
  clearSession: partition => browserShell.clearPartition(partition),
  platformEncloses: sandboxPlatform(process.platform),
  // Never where a company folder is (sync or an enclosed turn would read it there).
  insideCompanyFolder: p => allowedRoots.touches(p),
})
const browser = createBrowserController({
  shell: browserShell,
  kept: keptLogins,
  turnEnclosesKept: turn => turnEnclosesKeptLogins(browserPartitionsDir(), turn),
  // Where a domain's pages load parts from and what its login needs: the company's 「詳しい設定」 of that domain
  // (in the policy); a domain it set nothing for falls back, until step ⑦, to the bundled declaration's, when this
  // build carries it and the approved list approves it. Never the company's free text on the site — a developer
  // setting, honoured only by a development build started with ACB_BROWSER_DEVELOPER_ASSET_HOSTS=1.
  assetHostsOf: bundledAssetHosts([lstep.declaration]),
  loginHelpersOf: bundledLoginHelpers([lstep.declaration]),
  developerAssetHosts: developerAssetHostsOn({ packaged: app.isPackaged }, process.env),
  userId: session.userId,
  onChanged: companyId => appWindow.send('browser:changed', { companyId }),
  // What a window refused that the company's 「詳しい設定」 could add, for an owner / admin to decide (never added by itself).
  reportBlocked: createBrowserBlockedHttp({ baseUrl: getServerApiUrl, cookies: session.cookies }),
})
// The one file at a time a site hands out to a run lies here while it arrives and is read (receive-file.ts): emptied as the app starts.
// In the app's data folder like the kept logins, so what keeps an AI turn from reading those keeps it from reading this.
const personsDownloads = app.getPath('downloads')
const receiveStore = createReceiveStore({ root: path.join(userDataDir(), 'browser-received'), enclosed: browser.enclosedOnly, mine: hasInstanceLock })
if (receiveStore.first) startDownloadsIn(receiveStore.first)
lifecycle.willQuit(() => receiveStore.clear())
onSignOut.forget(() => receiveStore.clear())
// This account's site logins (「ブラウザ操作」).
onSignOut.forget(() => browser.signedOut())
agentControl.policy.onPolicy((companyId, policy) => browser.policyAnswered(companyId, policy))
agentControl.policy.onRefreshFailed((companyId, detail) => browser.policyFailed(companyId, detail))
registerBrowserIpc(ipc, {
  browser,
  // The main window's own page only: not a consultation window, not a frame inside the page.
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  refresh: companyId => agentControl.policy.refresh(companyId),
  watch: companyId => agentControl.watchSignals(companyId),
})
// Its plans (agent-browser.md "The card, the IPC and the request tool"): the card's IPC, the runner behind
// ［任せる］ and the request tool's factory. Reading a site, the operator and sending ask the switch (below).
// This PC's registration (agent-browser.md "This PC's registration", D4): the PC's key only in the OS keychain
// (safeStorage through `secretBox`), sent only in the header of the PC routes and the plans' gated steps.
const browserDeviceKey = createBrowserDeviceKey({ box: secretBox, dir: userDataDir, server: getServerApiUrl, log: safeLog })
const browserDevice = createBrowserDevice({ key: browserDeviceKey, baseUrl: getServerApiUrl, cookies: session.cookies, userId: session.userId, computerName: () => os.hostname() })
onSignOut.forget(() => browserDevice.clear())
registerBrowserDeviceIpc(ipc, { device: browserDevice, fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)) })
agentControl.policy.onPolicy(companyId => browserDevice.refresh(companyId))
// On only while this PC is registered and enabled for the signed-in member (D5: nothing on this PC turns it on by itself).
const browserAiSwitch = createRegisteredPcSwitch({ registered: () => browserDevice.enabledHere() })
// 「記録する」 (agent-browser.md "Recording"): the member records the work once in the site's window and sends it to the
// company. In main's memory only; it needs this PC allowed (the switch above) and the site in the policy; this PC's key
// goes only on the send.
// Where a recording's end goes: the consultation's waiting 「やって見せてください」, bound once it is built (just below).
let recordingSettled: (companyId: string, outcome: BrowserRecordingSettled, startedBy: string | null) => void = () => {}
let cardsChanged: (companyId: string) => void = () => {}
const browserRecordings = createBrowserRecordings({
  windows: browser,
  userId: session.userId,
  mayRecord: browserAiSwitch,
  api: createBrowserRecordingsHttp({ baseUrl: getServerApiUrl, cookies: session.cookies, deviceKey: browserDeviceKey.header }),
  changed: companyId => { appWindow.send('browser:changed', { companyId }); cardsChanged(companyId) },
  settled: (companyId, outcome, startedBy) => recordingSettled(companyId, outcome, startedBy),
})
onSignOut.forget(() => browserRecordings.clear())
registerBrowserRecordingIpc(ipc, { recordings: browserRecordings, fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)) })
// 「手順ができました」 → ［会社で使えるようにする］ (features/browser/show): the AI draws the card, the person presses it from any
// window showing a consultation of that company; the member's session only.
const browserSkillDraftsHttp = createBrowserSkillDraftsHttp({ baseUrl: getServerApiUrl, cookies: session.cookies })
const companySkill = createCompanySkill({
  baseUrl: getServerApiUrl, cookies: session.cookies, draft: (companyId, draftId) => browserSkillDraftsHttp.get(companyId, draftId),
  newId: () => randomUUID(), now: () => new Date().toISOString(),
})
registerCompanySkillIpc(ipc, { companySkill, showsConsultation: (event, companyId, conversationId) => chatWindows.showsConsultation(event, companyId, conversationId) })
// 「やって見せてください」 (features/browser/show): the AI draws the card and waits; the person shows the work in the site's
// window and sends it from the card; the recording is the one Settings shows (one per member and company).
const showExample = createShowExample({
  readiness: (companyId, host) => browserDevice.readinessAnswer(companyId, host),
  askAdmins: (companyId, host) => browserDevice.askAdmins(companyId, host),
  sites: companyId => browser.sites(companyId).sites.map(s => s.host), recordings: browserRecordings,
  newId: () => randomUUID(), now: () => new Date().toISOString(),
})
recordingSettled = (companyId, outcome, startedBy) => showExample.settled(companyId, outcome, startedBy)
cardsChanged = registerShowExampleIpc(ipc, { showExample, showsConsultation: (event, companyId, conversationId) => chatWindows.showsConsultation(event, companyId, conversationId) }).changed
// 「サイトを使えるようにする」 (features/browser/access.ts): the AI draws the card, the person asks, an owner / admin decides.
const browserAccess = createBrowserAccess({
  baseUrl: getServerApiUrl, cookies: session.cookies, userId: session.userId, pc: browserDevice,
  usable: companyId => Promise.all([agentControl.policy.refresh(companyId, { timeoutMs: 5_000 }), browserDevice.view(companyId)]),
  kept: fileAskedCards(() => path.join(userDataDir(), 'browser-access-asked.json')),
  newId: () => randomUUID(), now: () => new Date().toISOString(),
})
registerBrowserAccessIpc(ipc, {
  access: browserAccess, fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  showsConsultation: (event, companyId, conversationId) => chatWindows.showsConsultation(event, companyId, conversationId),
})
registerRunQuestionsIpc(ipc, {
  // Whichever 受け箱 the member has, what they pressed is gone from it, the やること list and the notices at once.
  ...createRunQuestionsHttp({ baseUrl: getServerApiUrl, cookies: session.cookies, pressed: companyId => {
    notices.signal(companyId, true)
    appWindow.send('records:changed', { companyId })
  } }),
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
})
const browserPlans = wireBrowserPlans(ipc, {
  aiSwitch: browserAiSwitch,
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  deviceKey: browserDeviceKey.header,
  userId: session.userId,
  userDataDir,
  windows: browser,
  stopped: companyId => browserAiStopped(agentControl.policy.stop(companyId)),
  connectors: { declarations: [lstep.declaration], checkers: lstep.checkers, readers: lstep.readers },
  operator: () => browserOperatorOf(config.authMode()),
  cliPath: () => claudeCli.path(),
  parentEnv: () => shellEnv.env(),
})
agentControl.policy.onPolicy((companyId, policy) => browserPlans.context.policyAnswered(companyId, policy.browser))
agentControl.policy.onRefreshFailed(() => browserPlans.context.advance())
lifecycle.beforeQuit(() => browserPlans.context.quitting())
onSignOut.forget(() => browserPlans.context.advance())
// Its read task on a registered domain (agent-browser.md "The operator's window tools"): the chat's `browser_browse`, the
// operator acting in the member's own window (reading only), the server's gate, lock and run log; the card through the
// inspection card's IPC. The same switch, context and busy windows as the plans.
// Ends of the operator's and frames runs the server did not hear (a network drop): retried until heard or the run's own
// time is over, and sent again before this member's next browser task (agent-browser.md "Letting a domain go").
const browserPendingEnds = createPendingEnds()
onSignOut.forget(() => browserPendingEnds.clear())
// Values read off a site, held for the same consultation's next write task (carried-values.ts).
const browserCarried = createCarriedValues()
onSignOut.forget(() => browserCarried.clear())
const browserRunsHttp = createBrowserLinesHttp({ baseUrl: getServerApiUrl, cookies: session.cookies, deviceKey: browserDeviceKey.header })
// A run stopped at a sign-in while the member is away from ACB: the server tells them outside ACB, once (login-wait.ts).
const browserLoginWaits = createLoginWaits({ userId: session.userId, person: personAtApp, tell: browserRunsHttp.runLoginWait })
onSignOut.forget(() => browserLoginWaits.clear())
const browserBrowses = wireBrowserBrowse({
  carried: browserCarried,
  aiSwitch: browserAiSwitch,
  userId: session.userId,
  context: browserPlans.context,
  stopped: companyId => browserAiStopped(agentControl.policy.stop(companyId)),
  window: (companyId, host) => browser.browseWindow(companyId, host),
  registered: (companyId, host) => browser.siteNow(companyId, host) !== null,
  // A window closed meanwhile opens again by itself while this app run holds the login (agent-browser.md "The window a run needs").
  openWindow: (companyId, host, signal) => browser.windowForRun(companyId, host, signal),
  api: browserLoginWaits.watching(browserRunsHttp),
  operator: () => browserOperatorOf(config.authMode()),
  cliPath: () => claudeCli.path(),
  parentEnv: () => shellEnv.env(),
  busyWindows: browserPlans.busyWindows,
  pendingEnds: browserPendingEnds,
  // This PC's tool set for the operator (Settings → ブラウザ操作; agent-browser.md "The operator's tool sets").
  toolset: () => browserOperatorToolset(config.load().browserOperatorToolset),
})
onSignOut.forget(() => browserBrowses.clear())
// What a site shows of a record's thing (features/browser/seen.ts): ［状況を見る］ on its card, and the looks at the times of a
// 催促 the member entrusted. One page, in a hidden window that can write nothing, never beside the site's own window.
const seenOnSite = createSeenOnSite({
  records: recordsApi,
  agent: () => config.authMode(),
  capture: scope => browserPlans.context.capture(scope),
  confirmed: createConfirmedPlaces(() => path.join(userDataDir(), 'seen-places'), () => {
    const userId = session.userId()
    return userId ? { folder: createHash('sha256').update(JSON.stringify([getServerApiUrl(), userId])).digest('hex').slice(0, 32), userId } : null
  }),
  look: createBrowserLook({
    aiSwitch: browserAiSwitch,
    userId: session.userId,
    context: browserPlans.context,
    stopped: companyId => browserAiStopped(agentControl.policy.stop(companyId)),
    registered: (companyId, host) => browser.siteNow(companyId, host) !== null,
    openPage: (companyId, host, at, signal) => browser.lookWindow(companyId, host, at, signal),
    windowOpen: (companyId, host) => browser.windowOpen(companyId, host),
    api: browserRunsHttp,
    operator: () => browserOperatorOf(config.authMode()),
    cliPath: () => claudeCli.path(),
    parentEnv: () => shellEnv.env(),
    busyWindows: browserPlans.busyWindows,
    pendingEnds: browserPendingEnds,
  }),
})
registerSeenOnSiteIpc(ipc, {
  seen: seenOnSite,
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  refresh: companyId => agentControl.policy.refresh(companyId),
})
// 任せた催促 (features/reminders/desk.ts): offered beside a request's one press, followed on its record. The server sends them, as
// the member, through the one chat service there is; the permission is asked for in its own page.
let remindersChanged: (companyId: string) => void = () => {}
const reminderDesk = createReminderDesk({
  http: createRemindersHttp({ baseUrl: getServerApiUrl, cookies: session.cookies }),
  userId: session.userId,
  service: {
    name: 'Slack',
    offered: async companyId => { const s = await slackApi.status(companyId); return s.success && s.data.available },
    // Both at once where nothing is allowed yet: one trip to the browser, as the row says.
    allow: async (companyId, needs) => { const r = await slackApi.connect(companyId, needs === 'send' ? ['reply', 'read'] : ['read']); return r.success ? null : r.error },
  },
  changed: companyId => remindersChanged(companyId),
})
onSignOut.forget(() => reminderDesk.clear())
registerRemindersIpc(ipc, { desk: reminderDesk, fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)) })
const reminderLooks = createReminderLooks({
  api: {
    ...reminderLooksHttp({ baseUrl: getServerApiUrl, cookies: session.cookies }),
    // Through the desk: one entrusted before its thing had a number is given it there, and is looked at from then on.
    list: async companyId => (await reminderDesk.list(companyId))?.flatMap(r => entrustedReminderOf(r) ?? []) ?? null,
  },
  look: ask => seenOnSite.look(ask),
  mayRun: async companyId => agentControl.stop.oneShotAiAllowed() && await agentControl.stop.stopPolicyConfirmed(companyId),
  userId: session.userId,
  tell: (companyId, reminder, words) => notifyAndOpen('催促のための確かめ', words, { companyId, target: { recordId: reminder.recordId } }),
})
remindersChanged = companyId => reminderLooks.changed(companyId)
agentControl.policy.onPolicy(companyId => reminderLooks.know(companyId))
lifecycle.beforeQuit(() => reminderLooks.stop())
// Its write task on a registered domain (agent-browser.md "Writes within frames, in the app", step ⑤b): the chat's
// `browser_work`, the server's frames run (a company Skill's approved declaration, or the plan the member approves on the
// card), the operator in the member's window with every page write held and sent once. The card through the write card's IPC.
const browserPrivateFolders = createPrivateFoldersApi({ baseUrl: getServerApiUrl, cookies: session.cookies })
// The files a write run sends: read from the company folder, how many may read a private folder's file from the server.
const browserAttachments = (companyId: string, companyRoot: string | null) => {
  fs.mkdirSync(browserStandInRoot(), { recursive: true, mode: 0o700 })
  return createRunAttachments({
    companyRoot, tempRoot: browserStandInRoot(),
    // A file the member picked in a connected service: the server copies it with their own permission.
    picked: (id, signal) => drivePicking.attachCopy(companyId, id, signal),
    readers: async () => {
      const mine = await browserPrivateFolders.mine(companyId)
      return mine.success ? mine.folders.map(f => ({ path: f.path, viewerCount: f.viewerCount })) : null
    },
  })
}
// The tables a member gives by their own hand, beside what the AI says of them.
const memberGiven = createMemberGiven({ files: browserAttachments, readTable: readCsvTable, makerOf: madeFiles.makerOf })
onSignOut.forget(() => memberGiven.clear())
const browserWorks = wireBrowserWork({
  reminders: reminderDesk,
  carried: browserCarried,
  aiSwitch: browserAiSwitch,
  userId: session.userId,
  context: browserPlans.context,
  stopped: companyId => browserAiStopped(agentControl.policy.stop(companyId)),
  window: (companyId, host) => browser.browseWindow(companyId, host),
  reader: (companyId, host) => browser.previewWindow(companyId, host),
  registered: (companyId, host) => browser.siteNow(companyId, host) !== null,
  openWindow: (companyId, host, signal) => browser.windowForRun(companyId, host, signal),
  api: browserLoginWaits.watching(browserRunsHttp),
  operator: () => browserOperatorOf(config.authMode()),
  cliPath: () => claudeCli.path(),
  parentEnv: () => shellEnv.env(),
  // A Skill's steps from the member's own company folder, or the server's when this PC has none yet (the name is a valid Skill name; every path through the allowed roots).
  skillSteps: (companyId, companyRoot, skill) => skillStepsHereOrShared({ validate: p => allowedRoots.validate(p), files: companyFilesApi }, companyId, companyRoot, skill),
  // The member's own draft's steps as the server holds them (checked against the start's seal, as a Skill's).
  draftRead: async (companyId, draftId) => {
    const a = await browserSkillDraftsHttp.get(companyId, draftId)
    return a.kind === 'ok' ? a.value : null
  },
  busyWindows: browserPlans.busyWindows,
  pendingEnds: browserPendingEnds,
  toolset: () => browserOperatorToolset(config.load().browserOperatorToolset),
  // A card began or stopped waiting for the member: 受け箱 and a business plugin's screen read the list again.
  onWaiting: companyId => appWindow.send('browserLines:waitingChanged', { companyId }),
  attachments: browserAttachments,
})
onSignOut.forget(() => browserWorks.clear())
// The same input for each row of a table (list-work.ts): each row one run of the write task above; its card's IPC beside it.
// How far a list went is kept on this PC only, sealed by the OS keychain.
const browserListStore = createBrowserListStore<KeptList>({ box: secretBox, dir: () => path.join(userDataDir(), 'browser-lists') })
const browserLists = wireBrowserLists({
  server: getServerApiUrl,
  userId: session.userId,
  work: input => browserWorks.work(input),
  api: browserRunsHttp,
  store: browserListStore,
  changed: companyId => appWindow.send('browserLines:waitingChanged', { companyId }),
})
onSignOut.forget(() => browserLists.clear())
registerBrowserListIpc(ipc, {
  lists: browserLists,
  showsConsultation: (event, companyId, conversationId) => chatWindows.showsConsultation(event, companyId, conversationId),
  openSite: (companyId, host) => browser.open(companyId, host),
})
// Its read-only inspection (agent-browser.md "The inspection in the chat"): the chat's `browser_inspect`, the read runner
// over the member's own window and the card's IPC — the same switch and context as the plans; the site's map and lines are
// handed in here only (architecture-boundaries.test.ts).
const lstepLines = lstepReadLines()
const browserInspections = wireBrowserInspections(ipc, {
  aiSwitch: browserAiSwitch,
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  deviceKey: browserDeviceKey.header,
  userId: session.userId,
  context: browserPlans.context,
  stopped: companyId => browserAiStopped(agentControl.policy.stop(companyId)),
  window: (companyId, host) => browser.previewWindow(companyId, host),
  openWindow: (companyId, host, signal) => browser.windowForRun(companyId, host, signal),
  siteLevel: (companyId, host) => browser.siteNow(companyId, host)?.level ?? null,
  sites: [{ map: lstepLines.map, readers: lstepLines.readers, addresses: lstepLines.addresses, account: lstepLines.account }],
  lines: LSTEP_LINES,
  declarations: [lstep.declaration],
  // An operator run's card (`bo_…`) is the browse wiring's (above), or a write task's stopped preview (the work wiring's).
  runCard: (userId, companyId, runId) => browserBrowses.card(userId, companyId, runId) ?? browserWorks.previewCard(userId, companyId, runId),
})
onSignOut.forget(() => browserInspections.clear())
// Its writes on the new path (agent-browser.md "Writing on the new path"): the chat's `browser_write` proposes, the member
// confirms each value and presses ［任せる］ on the card, the write runner writes in order. No site has writers yet (they
// come with the owner's test write, PR 7), so every line that writes is refused before anything is read.
const browserWrites = wireBrowserWriteLines(ipc, {
  aiSwitch: browserAiSwitch,
  // A write card is pressed only from a window showing its consultation: the chat windows' registry and its one rule.
  cardWindows: chatWindows,
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
  deviceKey: browserDeviceKey.header,
  userId: session.userId,
  context: browserPlans.context,
  stopped: companyId => browserAiStopped(agentControl.policy.stop(companyId)),
  siteLevel: (companyId, host) => browser.siteNow(companyId, host)?.level ?? null,
  windows: browser,
  records: createBrowserRunRecords(path.join(userDataDir(), 'browser-runs', 'line-records.json')),
  busyWindows: browserPlans.busyWindows,
  sites: [{ map: lstepLines.map, readers: lstepLines.readers, addresses: lstepLines.addresses, account: lstepLines.account, writers: {} }],
  lines: LSTEP_LINES,
  declarations: [lstep.declaration],
  // A write run's card (`bf_…`) is the work wiring's (above).
  frameCards: {
    card: (companyId, runId) => browserWorks.card(companyId, runId),
    approve: (companyId, runId, planHash) => browserWorks.approve(companyId, runId, planHash),
    cancel: (companyId, runId) => browserWorks.cancel(companyId, runId),
    confirm: (companyId, runId, answer) => browserWorks.confirm(companyId, runId, answer),
    allow: (companyId, runId, allow) => browserWorks.allow(companyId, runId, allow),
    press: (companyId, runId, seq, pressed, choice) => browserWorks.press(companyId, runId, seq, pressed, choice),
    reminder: (companyId, runId, act) => browserWorks.reminder(companyId, runId, act),
    placeOf: (companyId, runId) => browserWorks.placeOf(companyId, runId),
    waiting: companyId => [...browserWorks.waiting(companyId), ...browserLists.waiting(companyId)],
  },
  // A stopped card's ［そのまま進める］／［やめる］ (a `bo_` or `bf_` card) is the work wiring's too.
  stopCards: {
    decide: (companyId, cardId, choice) => {
      const place = browserWorks.decidePlace(companyId, cardId)
      if (place) browserLoginWaits.answered(companyId, place.conversationId)
      return browserWorks.decide(companyId, cardId, choice)
    },
    placeOf: (companyId, cardId) => browserWorks.decidePlace(companyId, cardId),
  },
})
onSignOut.forget(() => browserWrites.clear())
// lane C ▲

// 所属 (tasks.md "Each member's affiliation"): one reader for the screen (IPC) and the chat's instruction texts; what it
// kept is the signed-in member's alone.
const myAffiliation = createMyAffiliationReader({ session, serverUrl: getServerApiUrl })
onSignOut.forget(() => myAffiliation.forget())
// The account the allowed roots were opened for (cleared when another one signs in).
let rootsOwner: string | null = null
onSignOut.closeFolders(() => { rootsOwner = null })
// The signed-in account's email (/api/me), for telling whether an older app's files were this account's
// (account-scope.ts `legacyOwnerIsMe`); null signed out.
let signedInEmail: string | null = null
onSignOut.closeFolders(() => { signedInEmail = null })
const currentOwner = () => { const id = session.userId(); return id ? ownerFolderName(getServerApiUrl(), id) : null }
// The working folders each account chose (companies without the shared folder: features/fs/company-roots.ts).
const accountFolders = createAccountFolders(() => path.join(userDataDir(), 'account-folders'))
/**
 * Before a folder becomes reachable as the signed-in account's (opened again, set up, picked in the dialog): what an
 * older app or another account left in it is settled first, before anything rewrites its git identity (Codex review
 * 2026-12-13 #1 #3 #7). The folder's identity says whether an older app's files were this account's
 * (`legacyOwnerIsMe`); another account's private folders and backups go out of the company folder
 * (`isolateCheckoutFor`); the company's history from before the update is handed over or set aside. False: the sign-in
 * changed meanwhile.
 */
async function beforeOpening(companyId: string | null, folder: string): Promise<boolean> {
  const at = session.generation()
  const owner = currentOwner()
  // Nobody signed in: nobody to hand anything to (and every root goes at the next sign-in).
  if (!owner) return true
  const hasGit = existsSync(path.join(folder, '.git'))
  const recorded = hasGit ? (await appGit.create(folder).raw(['config', '--local', '--get', 'user.email']).catch(() => '')).trim() : null
  if (session.generation() !== at) return false
  // A folder without git says nothing about whose it was: the history from before the update is the account's that
  // used this computer before it (services/account-folders.ts `usedBeforeUpdate`; Codex review 2026-12-13 round 2 #4).
  const sameAccount = hasGit ? legacyOwnerIsMe(recorded, signedInEmail) : accountFolders.usedBeforeUpdate(owner)
  if (hasGit) {
    await isolateCheckoutFor({ createGit: appGit.create, log: safeLog, now: () => new Date(), heldRoot: path.join(userDataDir(), PRIVATE_HELD_DIR) }, folder, owner, sameAccount)
  }
  if (companyId) chatHistory.legacyFound(companyId, sameAccount)
  return session.generation() === at
}

/** How long a sign-out that stopped an AI waits for the page to save the reply (a save on this PC takes a few ms). */
const STOPPED_REPLY_SAVE_MS = 500
const auth = registerAuthIpc(ipc, {
  session,
  signInEnded,
  serverUrl: getServerApiUrl,
  // Its pages save a stopped reply, with the words that say why, only while this sign-in holds.
  onLeaving: async () => { if (chatTurns?.abortAll('signed-out')) await new Promise(resolve => setTimeout(resolve, STOPPED_REPLY_SAVE_MS)) },
  onSignedOut: runSignOut,
  onSignedIn: (userId, email) => {
    signedInEmail = email
    // Everything of the history is this account's from now on (features/chat-history/wire.ts).
    const owner = ownerFolderName(getServerApiUrl(), userId)
    // The first account after the update is the one this computer was used by before it (services/account-folders.ts).
    accountFolders.claimUpdate(owner)
    chatHistory.signedIn(owner)
    // Another account than the folders were opened for: none of them stays reachable.
    // Nor does an AI of the person before go on; the same person signing in again keeps theirs.
    if (rootsOwner !== owner) { chatTurns?.abortAll('signed-out'); allowedRoots.clear(); rootsOwner = owner }
    myAffiliation.forget()
    tomariGate.forget()
    writingStyles.signedOut()
    agentControl.eventSender.sessionStarted()
    browser.signedIn(userId)
    browserPlans.context.advance()
  },
})

// Before another server is saved (features/settings/server-address-ipc.ts): sign out of the old
// one exactly as auth:signOut does — its cookies, git's token (read from the session), the broker's
// and records' tokens, site logins, watchers and everything onSignedOut forgets — and then show the
// app's page afresh, so nothing on screen belongs to the old server. Called only after the member
// confirmed in main's dialog; the reload runs once the new address is saved (right after this).
async function leaveServerHere(): Promise<void> {
  await auth.signOut()
  setImmediate(() => {
    const win = mainWindowHost.window()
    if (win && !win.isDestroyed()) win.webContents.reload()
  })
}

// The sync button, automatic sync and the history views (features/sync, features/git-history).
const { gitSync, activity: syncActivity } = wireSync(ipc, {
  paths: allowedRoots,
  appGit,
  userDataDir,
  dialog: createMessageBoxSyncDialog(createMessageBoxHost(mainWindowHost.window)),
  serverUrl: getServerApiUrl,
  session,
  writeAccess: writeAccessStore,
  aiRunning: () => (chatTurns?.runningCount() ?? 0) > 0,
  config,
  apiKey: apiKey.read,
  claudeCli,
  shellEnv,
  aiAllowed: () => agentControl.stop.oneShotAiAllowed(),
  workingFolders,
})
startup.mark('main.syncWired')
syncBeforeClose = gitSync

// Private folders: the 「新しいフォルダ…」 dialog, the lock icons and the guards
// the chat and the file operations ask (features/private-folders).
const privateFolderGuards = wirePrivateFolders(ipc, { serverUrl: getServerApiUrl, session, paths: allowedRoots, pathChecker: gitSync.pathChecker, activity: syncActivity })
tomariPrivateReads = privateFolderGuards

// Skills (features/skills).
const skills = registerSkillsIpc(ipc, {
  paths: allowedRoots,
  isShared: (rootPath, relFolder) => skillIsShared(appGit.create(rootPath, { GIT_NO_LAZY_FETCH: '1' }), relFolder),
  skillRefusal: (absPath, options) => privateFolderGuards.skillRefusal(absPath, options),
  isWorkingFolder: rootPath => workingFolders.has(rootPath),
  shelfMark: (rootPath, rel) => (workingFolders.has(rootPath) ? skillShelf.markOf(rootPath, rel) : undefined),
  shelfMayPublish: (rootPath, rel) => (workingFolders.has(rootPath) ? skillShelf.mayPublish(rootPath, rel) : undefined),
  shelfRuleClashes: rootPath => (workingFolders.has(rootPath) ? skillShelf.ruleClashes(rootPath) : []),
  shelfRequest: (rootPath, rel) => (workingFolders.has(rootPath) ? skillShelf.requestOf(rootPath, rel) : undefined),
  shelfBackup: (rootPath, rel) => (workingFolders.has(rootPath) ? skillShelf.latestBackup(rootPath, rel) !== null : undefined),
})
skillShelfChanged = root => skills.invalidateRoot(root)
registerSkillShelfIpc(ipc, { paths: allowedRoots, isWorkingFolder: rootPath => workingFolders.has(rootPath), store: skillShelf, client: shelfClient, shell: desktopShell })
// 「管理する人に頼む」 in a company with the shared folder (approvals.md "Skills asked to be shared").
registerSkillAskIpc(ipc, {
  paths: allowedRoots,
  isWorkingFolder: rootPath => workingFolders.has(rootPath),
  companyOf: rootPath => {
    const where = companyFileOf(path.join(rootPath, '.claude'))
    return where && path.resolve(where.root) === path.resolve(rootPath) ? where.companyId : null
  },
  shareRefusal: absPath => privateFolderGuards.skillRefusal(absPath, { sharing: true }),
  makeShared: (rootPath, rel) => { setLocalPrivateSkill(rootPath, rel, false) },
  baseUrl: getServerApiUrl,
  cookies: session.cookies,
})

// The company folder on disk (features/fs): file tree, editor, watchers.
// Whether a folder is the signed-in account's folder of a company: opening a remembered company folder
// (fs:openCompanyFolder) and where a consultation's AI works (features/chat/place.ts) ask the same.
const companyRoots: CompanyRootCheckDeps = {
  isMine: companyId => myCompanies.isMine(companyId),
  folderKind: async companyId => {
    const res = await fetch(`${getServerApiUrl()}/api/companies/${encodeURIComponent(companyId)}`, { headers: { Cookie: session.cookies().join('; ') }, redirect: 'error' })
    const body = res.ok ? await res.json() as { data?: { folderKind?: unknown } } | null : null
    return typeof body?.data?.folderKind === 'string' ? body.data.folderKind : null
  },
  ...cloneFacts,
  chosenBefore: (companyId, folder) => {
    const owner = currentOwner()
    if (owner === null) return false
    if (accountFolders.chose(owner, companyId, folder)) return true
    // The update: the account that used this computer before it keeps its folders — unless another one chose it since.
    if (!accountFolders.usedBeforeUpdate(owner) || accountFolders.chosenByAnother(owner, folder)) return false
    accountFolders.remember(owner, companyId, folder)
    return true
  },
}
const files = registerFsIpc(ipc, {
  paths: allowedRoots,
  shell: desktopShell,
  window: appWindow,
  writeRefusal: absPath => privateFolderGuards.writeRefusal(absPath),
  reservedRefusal: absPath => privateFolderGuards.reservedRefusal(absPath),
  // A skill the AI (or anything else) created, changed or removed is scanned
  // afresh by the next skills:list.
  onFileChanges: changes => skills.invalidateForChanges(changes),
  // A remembered company folder opened again: the signed-in account's company and that company's folder only.
  companyRoots,
  beforeExposing: beforeOpening,
  generation: () => session.generation(),
})
lifecycle.beforeQuit(() => files.closeWatchers())
// A rich reply kept as a page in the member's 今日のフォルダ (features/reply-pages): main alone builds its path.
registerReplyPagesIpc(ipc, {
  paths: allowedRoots,
  writeRefusal: absPath => privateFolderGuards.writeRefusal(absPath),
  consultationTitle: (companyId, sessionId) => chatHistory.history.titleOf(companyId, sessionId),
})
const savePage = createPageSaver({ paths: allowedRoots, writeRefusal: absPath => privateFolderGuards.writeRefusal(absPath) })
registerPluginBridgeIpc(ipc, {
  ...pluginBridgeDeps,
  runs: (companyId, plugin, op, args, pressed) => pluginRuns.handle(companyId, plugin, op, args, pressed),
  documents: (companyId, plugin, args) => pluginDocuments.read(companyId, plugin, args),
  // A screen's documents.make: kept where a kept reply goes, by the same rules.
  savePage: (rootPath, todayFolder, title, html) => savePage(rootPath, todayFolder, () => title, html),
  // A record's outside page, in the member's browser, through the guard shell:openExternal uses (bridge-ipc.ts: https only).
  openExternal: async url => {
    const opened = await openAllowedLink(u => desktopShell.openExternal(u), url)
    if (!opened.success) throw new Error('refused')
  },
})

// Setting a company folder up, and what this computer downloads
// (features/company-setup, features/download-choices).
registerCompanySetupIpc(ipc, {
  paths: allowedRoots, appGit, session, serverUrl: getServerApiUrl, userDataDir, home: () => app.getPath('home'), workingFolders,
  onWorkingFolder: (companyId, folder) => void skillShelf.attach(companyId, folder),
  workingFolderTaken: (companyId, folder) => skillShelf.takenByAnother(companyId, folder),
  myAffiliation: myAffiliation.read,
  beforeOpening: (companyId, folder) => beforeOpening(companyId, folder),
  onWorkingFolderChosen: (companyId, folder) => { const owner = currentOwner(); if (owner) accountFolders.remember(owner, companyId, folder) },
  generation: () => session.generation(),
})
registerDownloadChoicesIpc(ipc, { paths: allowedRoots, appGit, session, serverUrl: getServerApiUrl, privateFolders: gitSync, activity: syncActivity })

registerBackupsIpc(ipc, { paths: allowedRoots, shell: desktopShell, writeRefusal: absPath => privateFolderGuards.writeRefusal(absPath) })

// The HTML viewer (doc-frame.md): each document in a view of its own on the document session, which
// alone serves acb-doc:// — only that document's folder, granted to that view and revoked with it.
const docFrames = createDocFrames({ paths: allowedRoots, notDownloaded: root => readSparseConfig(root).excluded })
const docViewShell = createDocViewShell({ serve: request => docFrames.serve(request) })
// 「この資料を PDF に」, and a mail draft's PDFs made that way: opening the draft makes a changed document's again.
const docPdf = createDocPdf({ frames: docFrames, shell: docViewShell })
// A record's document for a mail: a page the server filled, printed here.
const pagePdf = createPagePdf({ frames: docFrames, shell: docViewShell, tempDir: () => app.getPath('temp') })
const madePdfs = createMadePdfs({
  file: () => path.join(userDataDir(), 'made-pdfs.json'),
  docPdf,
  unchanged: createDocUnchanged(docFrames),
  originOf: async (companyId, file) => {
    const root = allowedRoots.rootOf(file)
    if (!root) return 'unknown'
    const privates = workingFolders.has(root) ? [] : await privateFolderGuards.readableFresh(companyId, 3000) ?? null
    return originOfFile(root, path.relative(root, file), privates)
  },
})
// The chat's mail card: drafts edited and sent by the person, with the session.
registerOutboundMailIpc(ipc, { baseUrl: getServerApiUrl, cookies: session.cookies, shell: desktopShell, madePdfs, pagePdf, pdfPages: createPdfPagesShell() })
// The task list (features/tasks): read and changed with the session here; the server decides who may.
registerTasksIpc(ipc, {
  baseUrl: getServerApiUrl, cookies: session.cookies,
  turns: turnReads,
  changed: companyId => inFlightReads.changed(companyId),
  filesRefused: (companyId, shown) => madePdfs.refusal(companyId, shown),
  // Tag suggestions: a Haiku model through the company's key (the broker's relay), text only.
  tagSuggest: { brokerEnv: request => brokerTokens.envFor(request), aiAllowed: () => agentControl.stop.oneShotAiAllowed() },
  // 「Google Drive のファイルをつなぐ」 (every company, owner decision 2026-11-13): the Picker flow the AI's tool uses.
  // A pick for linking offers every file type (owner decision 2026-11-14: Word, Excel, images… 「AI では中身を読めません」);
  // what was picked but not kept is said (how many, why), never dropped silently.
  pickDriveFiles: async (companyId, fileIds, signal) => {
    const r = await drivePicking.pick(companyId, 'files', signal, { fileIds, purpose: 'link' })
    if (!r.ok) return { ok: false, ended: r.reason === 'cancelled' || r.reason === 'timed-out' ? r.reason : null, message: r.message }
    const notUsable = drivePickRefusedText(r.refused, r.refusedWhy)
    return { ok: true, files: r.picks.filter(p => p.kind === 'file').map(p => ({ id: p.id, name: p.name })), ...(notUsable ? { notUsable } : {}) }
  },
  // …offered first from the member's own picked / put files (their names, the member's own).
  driveChoices: async companyId => (await drivePicking.ownFiles(companyId)).map(f => ({ id: f.id, name: f.name, source: f.source })),
})
// Views open in the main window only (the IPC's sender check), so their events go to it.
const docViews = createDocViews({
  frames: docFrames,
  shell: docViewShell,
  notify: (_windowId, event) => appWindow.send('docView:event', event),
  players: drivePlayers,
})
registerDocViewsIpc(ipc, {
  frames: docFrames,
  views: docViews,
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  openExternal: url => desktopShell.openExternal(url),
})
// The user manual (files-and-editor.md "The user manual"): this computer's copy of the server's /manual/,
// shown through the same document views (a grant for that copy alone) and written only outside company folders.
registerManualIpc(ipc, {
  site: createManualSite({ serverUrl: getServerApiUrl, cookies: session.cookies, cacheRoot: path.join(userDataDir(), 'manual') }),
  views: docViews,
  fromMainWindow: event => isMainFrameSender(event, id => mainWindowHost.isWindow(id)),
  chooseFolder: options => desktopShell.selectSavePath(options),
  defaultFolder: () => personsDownloads,
  insideCompanyFolder: target => allowedRoots.touches(target),
})

// Startup runs last, once every store and service above is initialised: the
// chat server config below captures them, and keeping the use after the
// declaration makes no-use-before-define (TDZ) hold by construction.
startup.mark('main.wired')
app.whenReady().then(async () => {
  if (!hasInstanceLock) return
  startup.mark('app.ready')
  startup.armCap()
  registerVoiceInput(claudeCli.path, shellEnv.env, () => ({ authMode: config.authMode(), apiKey: apiKey.read() }), () => agentControl.stop.oneShotAiAllowed())
  serveLocalFiles(allowedRoots)
  // Start embedded Hono chat server
  try {
    const serverConfig = createChatServerConfig({
      config,
      // 所属 decides whose department instruction texts a working folder's turn gets (owner decision 2026-12-12).
      myAffiliation: myAffiliation.read,
      narrowing: tomariNarrowing,
      // Which consultation made a file (③), and — for a consultation とまり handed on — its 「作ったもの」 (stage 2b).
      madeFiles: { note: (companyId, conversationId, companyPath) => { madeFiles.note(companyId, conversationId, companyPath); tomariMade.fileMade(companyId, conversationId, companyPath) } },
      driveMade: (companyId, conversationId, put) => tomariMade.cloudMade(companyId, conversationId, put),
      paragraphRewrites,
      recordMade: (companyId, conversationId, recordId) => tomariMade.recordMade(companyId, conversationId, recordId),
      cardShown: (conversationId, part) => pluginRuns.cardShown(conversationId, part),
      aiWriteKeeper: createAiWriteKeeper({ paths: allowedRoots }),
      apiKey: apiKey.read,
      claudeCli,
      // A turn Anthropic refused for its login makes the sign-in card ask to sign in again (and 「AI の番」 wait).
      claudeLogin: claudeSignIn,
      shellEnv,
      history: chatHistory.history,
      handoffStore: chatHistory.handoffStore,
      handoffs: chatHistory.handoffs,
      chatHistory: chatHistory.events,
      writeAccess: writeAccessStore,
      privateFolders: privateFolderGuards,
      companyFiles: companyFilesApi,
      records: recordsApi,
      recordsChanged: recordsChangedHere,
      memberId: session.userId,
      docPdf,
      madePdfs,
      pagePdf,
      skillUses,
      jobRepeatAsks,
      toolApprovals,
      cancelChoicePrompts: appSessionId => agentInteractions.cancelConversation(appSessionId),
      // A run's AI's tool calls reach its plugin's screen as fixed words too (features/plugin-steps/runs.ts).
      agentEvents: {
        record: event => { agentControl.events.record(event); pluginRuns.toolEvent(event) },
        turnEnded: () => agentControl.events.turnEnded(),
        recent: () => agentControl.events.recent(),
        paths: () => agentControl.events.paths(),
      },
      agentPolicy: agentControl.policy,
      browserPlans,
      browserInspections,
      browserBrowses: {
        available: browserBrowses.available,
        domains: companyId => browser.sites(companyId).sites.map(s => s.host),
        browse: input => browserBrowses.browse(input),
      },
      browserWorks: {
        available: browserWorks.available, work: workWithCarried(browserWorks.work, browserCarried, session.userId),
        carriedValue: (companyId, conversationId, n) => browserCarried.find({ userId: session.userId() ?? '', companyId, conversationId }, n),
        said: memberGiven.said,
        list: startListFromFile({ lists: browserLists, files: browserAttachments, readTable: readCsvTable, makerOf: madeFiles.makerOf, given: memberGiven }),
        keepAnswers: (companyId, conversationId, answers) => browserCarried.keepAnswers({ userId: session.userId() ?? '', companyId, conversationId }, answers),
      },
      // The member's own Skill drafts from their own recordings (agent-browser.md "A Skill's draft from a recording"):
      // the session only, beside `browser_work`.
      browserSkillDrafts: { available: browserWorks.available, ...browserSkillDraftsHttp, offer: input => companySkill.offer(input), askExample: input => showExample.offer(input) },
      browserSiteAsk: { available: companyId => agentControl.policy.get(companyId)?.browser?.mode === 'on', offer: input => browserAccess.offer(input) },
      browserWrites,
      agentStop: agentControl.stop,
      // This PC made usable while the app was open: the next turn has the browser tools (gap 22 of 12/23).
      browserFreshBeforeTurn: createFreshBeforeTurn({ on: browserAiSwitch, hasKey: () => browserDeviceKey.header() !== null, ask: companyId => browserDevice.view(companyId) }),
      // Not usable yet: the tools are offered all the same, and a call stops with the one next thing for the person.
      browserPc: createBrowserPcFirst({
        sites: browser.usableHosts, enabledFor: browserDevice.enabledFor,
        state: async companyId => (await browserDevice.view(companyId)).state, now: () => new Date().toISOString(),
      }),
      serverUrl: getServerApiUrl,
      brokerTokens,
      drivePicking,
      writingStyle: companyId => writingStyles.forTurn(companyId),
      paths: allowedRoots,
      // Where each turn works: a registered root that is this account's folder of the company (features/chat/place.ts).
      companyFolderRefusal: (companyId, folder) => companyRootRefusal(companyRoots, companyId, folder).then(refusal => refusal?.error ?? null),
      generation: () => session.generation(),
      // A run's question is shown on its plugin's screen too (features/plugin-steps/runs.ts); the chat's card is the same one.
      requestInteraction: (request, appSessionId, signal) => pluginRuns.interaction(request, appSessionId, signal,
        s => requestFromOwner(agentInteractions, webContentsForSession(appSessionId), request, appSessionId, s)),
      runAppCommand: appCommands.run,
      // A scheduled job's run reports its one やること here (jobs.md).
      jobReport: conversationId => aiTurnClaims.jobReporter(conversationId),
      jobStep: conversationId => aiTurnClaims.jobStepper(conversationId),
      runTools: conversationId => aiTurnClaims.runTools(conversationId),
      // An outside work's run: the work its two tools reach (outside-works.md).
      outsideWork: conversationId => aiTurnClaims.outsideWorkOf(conversationId),
      // …and the only place its drive_put may read a file from (its deliverable area).
      jobWriteArea: conversationId => aiTurnClaims.jobWriteArea(conversationId),
      // …a set watch's run folder and judgement (4b-4 PR5), and the minutes its quotes are checked against.
      jobSetTools: conversationId => aiTurnClaims.jobSetTools(conversationId),
      // …and whether its grant puts into a place outside (only then does its turn ask that connector anything).
      jobDelivery: conversationId => aiTurnClaims.jobDelivery(conversationId),
      jobMinutesRead: (conversationId, recordId, text, docVersion) => aiTurnClaims.jobMinutesRead(conversationId, recordId, text, docVersion),
      runBound: (companyId, conversationId) => aiRunRegistry.runOf(companyId, conversationId) !== null,
      workingFolders,
      skillShelf,
      // Every AI turn: a site login kept on this PC goes first unless the turn is enclosed (agent-browser.md).
      beforeAiTurn: turn => browser.beforeAiTurn(turn),
    })
    // A business plugin's step run: only its step's tools (plugin-steps.md), from the claim main holds.
    const result = await startChatServer({
      ...serverConfig,
      // The screen's marks (screen-events.ts): what the screen's plugin reads of a record, asked of the server as that plugin.
      pluginRecordRead: async (companyId, plugin, recordId) => {
        const answer = await screenPluginBridge.call(companyId, { id: plugin.pluginId, version: plugin.version }, 'records.get', { recordId })
        return answer.ok ? fieldsOfRecordAnswer(answer.data, recordId) : null
      },
      // 「本人の頼み」: a turn's own words only through a mark main issued at the person's press, used once.
      redeemOwnWords: (markIds, target) => ownWordsMarks.redeem(markIds, target),
      pluginStepTools: (conversationId, step) => aiTurnClaims.pluginStepTools(conversationId, step) ?? aiTurnClaims.jobTools(conversationId, step)
        ?? aiTurnClaims.outsideWorkTools(conversationId, step),
      // A person step's consultation: its AI's plugin power is that step's (plugin-steps.md).
      bindPluginStep: async (companyId, conversationId, step) => {
        const bound = await bindPersonStep(companyId, conversationId, step)
        stepWriteAreas.forget(companyId, conversationId)
        return bound
      },
      // The member wrote in a finishing とまり started without a press: from this turn on it is an ordinary handed
      // consultation (owner 2026-12-04 夜). Only a turn with their own words (relayed or app-sent never).
      ownWordsTurn: (companyId, conversationId) => {
        const handle = tomariStore.forSignedIn(companyId)
        if (handle) tomariHandoffs.memberSpoke(handle, conversationId)
      },
      keepAwake,
      // A turn of とまり ended: its groups' 「全部終わった」 lines that are due now go in (stage 1).
      turnEnded: (conversationId, said) => {
        pluginRuns.turnEnded(conversationId)
        aiTurnClaims.turnEnded(conversationId, said)
        const companyId = tomariSession.companyOf(conversationId)
        const handle = companyId ? tomariStore.forSignedIn(companyId) : null
        if (handle) tomariHandoffs.groupsDue(handle)
      },
      // A step's run or consultation writes only inside its deliverable folder (plugin-steps.md).
      // A scheduled job's run writes only where its grant says, or nowhere (jobs.md).
      // とまり's finishing (stage 2a, I16c): made from consultations that read a private folder, it carries that mark.
      // Not knowable (とまり's file did not read): not carried — that file being broken must not touch every consultation.
      carriesPrivateReads: (_companyId, conversationId) => {
        try { return tomariStore.finishingAnywhere(conversationId)?.readPrivate ?? false } catch { return false }
      },
      // Words とまり put into a consultation (hand-off, 「伝える」) and the handed ones' words in とまり's 「渡した仕事の今」:
      // their private-read mark comes along (chat-server.ts `wordsFrom`; a throw counts as words from one not known).
      wordsFrom: (companyId, conversationId, messages) => tomariSession.wordsFrom(companyId, conversationId, messages),
      privateMarks,
      stepWriteArea: (companyId, conversationId) => {
        // とまり's finishing started without a press (stage 2a, D-N5): only inside its folder, or nowhere when it writes
        // no files. Not knowable: no area (its turn still has no shell: turn.ts counts that as held).
        let finishing: { folder: string | null; enforced: boolean } | null = null
        try { finishing = tomariStore.finishingAnywhere(conversationId) } catch { finishing = null }
        // Its file reads stay in the company folder too (`reads: ['']`): outside text it was made from cannot send it to ~/.ssh.
        if (finishing?.enforced) return Promise.resolve(finishing.folder ? { within: finishing.folder, reads: [''] } : { nowhere: true as const, reads: [''] })
        const job = aiTurnClaims.jobWriteArea(conversationId)
        // An outside work's run writes nowhere on this PC (its one draft goes through the work's route).
        if (!job && aiTurnClaims.outsideWorkOf(conversationId)) return Promise.resolve({ nowhere: true as const, reads: [] })
        return job ? Promise.resolve(job) : stepWriteAreas.areaOf(companyId, conversationId)
      },
    })
    chatServerInfo = { port: result.port, authToken: result.authToken }
    chatTurns = result.turns
    startup.mark('chatServer.started')
  } catch (err) {
    logError('chat-server', 'failed to start', err)
  }

  mainWindowHost.open()
  startup.mark('window.opened')

  // Send chat server info to renderer once window is ready
  const mainWindow = mainWindowHost.window()
  mainWindow?.webContents.once('did-finish-load', () => startup.mark('window.loaded'))
  if (mainWindow && chatServerInfo) {
    mainWindow.webContents.on('did-finish-load', () => {
      mainWindow.webContents.send('chat-server:info', chatServerInfo)
    })
  }
})
