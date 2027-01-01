// window.electronAPI: the renderer's only way into the main process. Every
// method is typed from the IPC contract (shared/ipc-contract.ts): `invoke`,
// `send`, `sendSync` and `subscribe` below accept only channels listed there,
// with their argument and result types, and `api` must implement the whole
// `ElectronAPI`. Methods name their arguments (no `...args`), so what each one
// forwards stays visible (tests/ipc-harness records it).
import type { CalendarEntry } from '../shared/calendar-entry'
import type { ChatAttentionReport } from '../shared/chat-attention'
import type {
  ElectronAPI, EventChannel, EventPayload, InvokeArgs, InvokeChannel, InvokeResult,
  SendArgs, SendChannel, SyncArgs, SyncChannel, SyncResult,
} from '../shared/ipc-contract'
import type { VoiceInputAPI } from '../shared/voice-input'
import type { CalendarTodayOptions } from '../shared/calendar'
import type { ChatMetadataPatch, ChatSaveReceipt, ChatSession } from '../shared/chat-history'
import type { HandoffCompletion } from '../shared/handoff'
import type { StartupRendererReport } from '../shared/startup-timeline'
import type { EditorEditsReason } from '../shared/editor-disk-state'
import type { AgentInteractionResponse } from '../shared/agent-interaction'
import type { PermissionMode } from '../shared/permission-mode'
import type { ClaudeModelId } from '../shared/agents/registry'
import type { CreatePrivateFolderRequest, SetPrivateFolderMembersRequest } from '../shared/private-folder-ui'
import type { GoogleFeature, GoogleRelayService } from '../shared/google'
import type { MailAwaitReply, MailDraftEdit, MailReplyInput } from '../shared/outbound-mail'
import type { OkWaiverGrantInput } from '../shared/approvals'
import type { AbsenceAddInput } from '../shared/absences'
import type { SetWatchChoice } from '../shared/job-proposals'
import type { WorkAct } from '../shared/work-proposals'
import type { JobCandidateInput } from '../../shared/core/job-proposals'
import type { RecordsTableQuery } from '../shared/records-table'
import type { AfterMeetingChange } from '../shared/after-meeting'
import type { DocViewBounds } from '../shared/doc-frame'
import type { DocViewReview } from '../shared/doc-review-frame'
import type { WorkSwitch } from '../shared/work-switches'
import type { RecordSwitch, RecordSwitchValue } from '../shared/record-switches'
import type { ViewersQuery } from '../shared/viewers'
import type { InviteSet, LinkBundleOptions } from '../shared/minutes-app'
import type { MeetingAutoReadMode } from '../../shared/core/minutes'
import type { ArchiveCursor, BundleCreateInput, PreparedPressInput, RecordLinkInput, TaskActInput, TaskCreateInput, TaskDriveLinkOptions, TaskListOptions, TypedFileTarget } from '../shared/tasks'
import type { DroppedThing } from '../shared/link-drop'
import type { AutoSyncMode, AutoSyncRendererState } from '../shared/auto-sync'
import type { ChatWindowOpenRequest, ChatWindowStatus } from '../shared/chat-windows'
import type { AppCommandAnswer } from '../shared/app-commands'
import type { ReplyPageConsultation } from '../shared/reply-pages'
// Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
import type { SlackFeature } from '../shared/slack'
import type { PluginPackageRef } from '../shared/plugin-bridge'
import type { BridgeDocumentsMakeArgs } from '../shared/plugin-bridge-ops'
import type { WritingAudience, WritingStyle } from '../../shared/core/writing-style'
// lane A ▲
// lane B ▼
import type { TomariSettingsChange } from '../shared/tomari-settings'
import type { ContactFinishRequest, ContactUndoRequest } from '../shared/contact-card'
import type { InsightMarkInput } from '../shared/insights'
import type { InsightTuning } from '../../shared/core/insights'
// lane B ▲
// lane C ▼
import type { BrowserConfirmResult } from '../shared/browser-plans'
import type { ReminderCardAct, ReminderChoice } from '../shared/reminder-views'
import type { BrowserRecordingEdit } from '../shared/browser-recorder'
import type { ShowExampleCall } from '../shared/browser-show/example-card'
import type { BrowserAccessAskCall } from '../shared/browser-access'
import type { RunQuestionPress } from '../shared/run-questions'
import type { StoryPress } from '../shared/work-story-card'
// lane C ▲
// Use require for CommonJS compatibility in Electron preload
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer, webUtils } = require('electron')

const invoke = <C extends InvokeChannel>(channel: C, ...args: InvokeArgs<C>): Promise<InvokeResult<C>> =>
  ipcRenderer.invoke(channel, ...args)
const send = <C extends SendChannel>(channel: C, ...args: SendArgs<C>): void => {
  ipcRenderer.send(channel, ...args)
}
const sendSync = <C extends SyncChannel>(channel: C, ...args: SyncArgs<C>): SyncResult<C> =>
  ipcRenderer.sendSync(channel, ...args)
type Subscriber = (...payload: unknown[]) => void
/** Each channel's subscribers, behind one ipcRenderer listener while any is there. */
const subscribers = new Map<string, { listener: (_event: unknown, ...payload: unknown[]) => void; callbacks: Set<Subscriber> }>()

/**
 * Listen to a main → renderer event; returns the unsubscribe. Every open consultation tab stays mounted and listens
 * (chat history, hand-off memo, voice, questions and approvals), so ~30 tabs meant ~30 ipcRenderer listeners per
 * channel and Node's MaxListenersExceededWarning (staging 2026-11-29) though each was removed with its tab. One
 * ipcRenderer listener per channel fans out to them instead, and goes when the last one unsubscribes.
 */
function subscribe<C extends EventChannel>(channel: C, callback: (...payload: EventPayload<C>) => void): () => void {
  let entry = subscribers.get(channel)
  if (!entry) {
    const callbacks = new Set<Subscriber>()
    const listener = (_event: unknown, ...payload: unknown[]) => {
      // A copy: a callback may unsubscribe (or subscribe) while the event is handed out.
      for (const each of [...callbacks]) {
        // One failing subscriber never keeps the event from the others; its error is still reported.
        try { each(...payload) } catch (error) { setTimeout(() => { throw error }) }
      }
    }
    entry = { listener, callbacks }
    subscribers.set(channel, entry)
    ipcRenderer.on(channel, listener)
  }
  // Its own function, so one callback subscribed twice is two subscriptions.
  const own: Subscriber = (...payload) => callback(...(payload as EventPayload<C>))
  const { callbacks, listener } = entry
  callbacks.add(own)
  return () => {
    if (!callbacks.delete(own) || callbacks.size > 0) return
    subscribers.delete(channel)
    ipcRenderer.removeListener(channel, listener)
  }
}

type GitFileStatus = 'added' | 'modified' | 'deleted'

const voiceInput: VoiceInputAPI = {
  capabilities: () => invoke('voice:capabilities'),
  devices: () => invoke('voice:devices'),
  start: (id: string, deviceId?: string) => invoke('voice:start', id, deviceId),
  stop: (id: string) => invoke('voice:stop', id),
  cancel: (id: string) => invoke('voice:cancel', id),
  getPrompt: () => invoke('voice:getPrompt'),
  setPrompt: (instructions: string) => invoke('voice:setPrompt', instructions),
  resetPrompt: () => invoke('voice:resetPrompt'),
  onEvent: callback => subscribe('voice:event', callback),
}

const api: ElectronAPI = {
  voiceInput,
  // Authentication
  signUp: (email: string, password: string, name?: string) =>
    invoke('auth:signUp', email, password, name),
  signIn: (email: string, password: string, server: string) =>
    invoke('auth:signIn', email, password, server),
  signInAgain: (email: string, password: string, server: string) =>
    invoke('auth:signInAgain', email, password, server),
  isSignInEnded: () => invoke('auth:isEnded'),
  onSignInEnded: callback => subscribe('auth:ended', callback),
  signOut: () => invoke('auth:signOut'),
  getSession: () => invoke('auth:getSession'),

  // Companies API
  getCompanies: () => invoke('api:getCompanies'),
  createCompany: (name: string) => invoke('api:createCompany', name),

  // Departments API
  getDepartments: (companyId: string) => invoke('api:getDepartments', companyId),

  // File system operations
  selectDirectory: () => invoke('dialog:selectDirectory'),
  registerAllowedRoot: (path: string) => invoke('fs:registerAllowedRoot', path),
  openCompanyFolder: (companyId: string, folder: string) => invoke('fs:openCompanyFolder', companyId, folder),
  readDirectory: (path: string) => invoke('fs:readDirectory', path),
  readDirectoryTree: (path: string, maxDepth?: number) => invoke('fs:readDirectoryTree', path, maxDepth ?? 2),
  readFile: (path: string) => invoke('fs:readFile', path),
  readFileBinary: (path: string) => invoke('fs:readFileBinary', path),
  openVideo: (path: string) => invoke('fs:openVideo', path),
  openDocument: (path: string) => invoke('fs:openDocument', path),
  openDocumentPreview: (path: string) => invoke('preview:open', path),
  openDocView: (filePath: string, companyId?: string) => invoke('docView:open', filePath, companyId),
  closeDocView: (viewId: number, keepPlace?: boolean) => invoke('docView:close', viewId, keepPlace),
  setDocViewBounds: (viewId: number, bounds: DocViewBounds | null) => invoke('docView:setBounds', viewId, bounds),
  setDocViewZoom: (viewId: number, factor: number) => invoke('docView:setZoom', viewId, factor),
  reloadDocView: (viewId: number) => invoke('docView:reload', viewId),
  setDocViewReview: (viewId: number, review: DocViewReview | null) => invoke('docView:review', viewId, review),
  findDocViewQuote: (viewId: number, index: number) => invoke('docView:findQuote', viewId, index),
  openDocViewDriveVideo: (viewId: number, index: number) => invoke('docView:openDriveVideo', viewId, index),
  playDocViewDriveVideo: (viewId: number, index: number) => invoke('docView:playDriveVideo', viewId, index),
  playDocViewLinkedVideo: (viewId: number, videoLink: number) => invoke('docView:playLinkedVideo', viewId, videoLink),
  onDocViewEvent: callback => subscribe('docView:event', callback),
  openManual: (pageId: string, anchor: string | null) => invoke('manual:open', pageId, anchor),
  exportManual: () => invoke('manual:export'),
  writeFile: (path: string, content: string) => invoke('fs:writeFile', path, content),
  createFile: (path: string, content: string) => invoke('fs:createFile', path, content),
  backupBeforeOverwrite: (rootPath: string, filePath: string) =>
    invoke('editor:backupBeforeOverwrite', rootPath, filePath),
  backupEdits: (rootPath: string, filePath: string, content: string, reason?: EditorEditsReason) =>
    invoke('editor:backupEdits', rootPath, filePath, content, reason),
  saveDocumentImage: (documentPath: string, bytes: ArrayBuffer) => invoke('editor:saveImage', documentPath, bytes),
  createDirectory: (path: string) => invoke('fs:createDirectory', path),
  exists: (path: string) => invoke('fs:exists', path),

  // Extended file system operations
  deleteItem: (path: string) => invoke('fs:delete', path),
  renameItem: (oldPath: string, newPath: string) => invoke('fs:rename', oldPath, newPath),
  moveItem: (sourcePath: string, destPath: string) => invoke('fs:move', sourcePath, destPath),
  // The one way main reads a file outside the company folder (a Finder drop, copied in). Where that file lies comes
  // only from Electron, for a File the OS handed the page — never a path the page names (audit 2026-12-05 #2: a script
  // in the page copied ~/.ssh in, then read the copy). A path string, a File made in the page or anything else
  // sends nothing (Electron throws for what is not a File, answers '' for one with no place on disk).
  copyFromExternal: (file: File, destPath: string) => {
    let sourcePath = ''
    try { sourcePath = webUtils.getPathForFile(file) } catch { sourcePath = '' }
    if (!sourcePath) return Promise.resolve({ success: false, error: 'アプリの外からドラッグしたファイルではないため、取り込めません。' })
    return invoke('fs:copyFromExternal', sourcePath, destPath)
  },
  copyItem: (sourcePath: string, destPath: string) => invoke('fs:copy', sourcePath, destPath),
  getStats: (path: string) => invoke('fs:stat', path),

  // Native drag to external apps
  startDrag: (filePath: string) => send('fs:startDrag', filePath),

  // File watching: one recursive watcher per open company folder (opened by
  // SkillCentricLayout when the company opens). Everything else subscribes.
  watchCompany: (rootPath: string) => invoke('fs:watch', rootPath),
  unwatchCompany: (rootPath: string) => invoke('fs:unwatch', rootPath),
  onFileChange: callback => subscribe('fs:changes', changes => {
    for (const change of changes) callback(change)
  }),
  /** The same events, one call per batch (sent at most every ~100 ms). */
  onFileChanges: callback => subscribe('fs:changes', callback),

  // Git operations
  gitSync: (repoPath: string, companyId: string, commitMessage: string) =>
    invoke('git:sync', repoPath, companyId, commitMessage),
  // 「自動で受け取る」 / 「自動で送る」 (the renderer's timer; main decides whether it may run now).
  gitAutoSync: (repoPath: string, companyId: string, mode: AutoSyncMode, state: AutoSyncRendererState) =>
    invoke('git:autoSync', repoPath, companyId, mode, state),
  // Per-folder write access (閲覧のみ badges); refreshed by sync and the chat.
  getWriteAccess: (companyId: string, refresh?: boolean) =>
    invoke('writeAccess:get', companyId, refresh),
  onWriteAccessChanged: callback => subscribe('writeAccess:changed', callback),
  // Private folders (lock icons, 「新しいフォルダ…」 dialog). Human-only: no chat tool.
  getMyPrivateFolders: (companyId: string) => invoke('privateFolders:mine', companyId),
  getPrivateFolderCreateContext: (companyId: string, parentPath: string) =>
    invoke('privateFolders:createContext', companyId, parentPath),
  createPrivateFolder: (companyId: string, input: CreatePrivateFolderRequest) =>
    invoke('privateFolders:create', companyId, input),
  getPrivateFolderMembers: (companyId: string, scopeId: string) => invoke('privateFolders:members', companyId, scopeId),
  setPrivateFolderMembers: (companyId: string, scopeId: string, input: SetPrivateFolderMembersRequest) =>
    invoke('privateFolders:setMembers', companyId, scopeId, input),
  // The member's own API keys (「自分の鍵」): last 4 only ever comes back.
  listOwnBrokerKeys: (companyId: string) => invoke('brokerKeys:list', companyId),
  saveOwnBrokerKey: (companyId: string, service: string, secret: string, displayName?: string) =>
    invoke('brokerKeys:save', companyId, service, secret, displayName),
  deleteOwnBrokerKey: (companyId: string, service: string) => invoke('brokerKeys:delete', companyId, service),
  moveEnvKeyToServer: (companyId: string, rootPath: string, name: string) => invoke('brokerKeys:moveFromEnv', companyId, rootPath, name),
  getGoogleStatus: (companyId: string) => invoke('google:status', companyId),
  connectGoogle: (companyId: string, features: GoogleFeature[]) => invoke('google:connect', companyId, features),
  disconnectGoogle: (companyId: string) => invoke('google:disconnect', companyId),
  undoPluginOperation: (companyId: string, pluginId: string, operationId: string, conversationId?: string) =>
    invoke('pluginOperations:undo', companyId, pluginId, operationId, conversationId),
  reconcilePluginOperation: (companyId: string, pluginId: string, operationId: string) => invoke('pluginOperations:reconcile', companyId, pluginId, operationId),
  getApproval: (companyId: string, approvalId: string) => invoke('approvals:get', companyId, approvalId),
  approveApproval: (companyId: string, approvalId: string, hash: string, reason: string, join: string | null) => invoke('approvals:approve', companyId, approvalId, hash, reason, join),
  sendBackApproval: (companyId: string, approvalId: string, reason: string) => invoke('approvals:sendBack', companyId, approvalId, reason),
  withdrawApproval: (companyId: string, approvalId: string) => invoke('approvals:withdraw', companyId, approvalId),
  sameAsApproval: (companyId: string, approvalId: string, recordId: string, linkMeeting: boolean) => invoke('approvals:sameAs', companyId, approvalId, recordId, linkMeeting),
  getOkWaivers: (companyId: string) => invoke('okWaivers:list', companyId),
  grantOkWaiver: (companyId: string, input: OkWaiverGrantInput) => invoke('okWaivers:grant', companyId, input),
  declineOkWaiver: (companyId: string, type: string, rule: string) => invoke('okWaivers:decline', companyId, type, rule),
  endOkWaiver: (companyId: string, waiverId: string) => invoke('okWaivers:end', companyId, waiverId),
  stopAllOkWaivers: (companyId: string) => invoke('okWaivers:stopAll', companyId),
  getAbsences: (companyId: string) => invoke('absences:get', companyId),
  addAbsence: (companyId: string, input: AbsenceAddInput) => invoke('absences:add', companyId, input),
  removeAbsence: (companyId: string, absenceId: string) => invoke('absences:remove', companyId, absenceId),
  getMyJobs: (companyId: string) => invoke('jobs:mine', companyId),
  listJobTurns: (companyId: string) => invoke('aiTurns:jobTurns', companyId),
  listContinuableJobRuns: (companyId: string) => invoke('aiTurns:jobContinuable', companyId),
  handJobRunToCloud: (companyId: string, occurrenceId: string) => invoke('aiTurns:jobHandOver', companyId, occurrenceId),
  listOutsideWorkTurns: (companyId: string) => invoke('aiTurns:outsideWorkTurns', companyId),
  acceptJob: (companyId: string, jobId: string, version: number, fingerprint: string) => invoke('jobs:accept', companyId, jobId, version, fingerprint),
  pauseJob: (companyId: string, jobId: string) => invoke('jobs:pause', companyId, jobId),
  resumeJob: (companyId: string, jobId: string) => invoke('jobs:resume', companyId, jobId),
  getWatchChoices: (companyId: string, text: string) => invoke('jobs:watchChoices', companyId, text),
  rewatchJob: (companyId: string, jobId: string, version: number, recordId: string) => invoke('jobs:rewatch', companyId, jobId, version, recordId),
  getMyJobOccurrences: (companyId: string) => invoke('jobs:occurrences', companyId),
  getMyOutsideWorks: (companyId: string) => invoke('jobs:outsideWorks', companyId),
  closeOutsideWork: (companyId: string, workId: string) => invoke('jobs:closeOutsideWork', companyId, workId),
  retryJobOccurrence: (companyId: string, jobId: string, occurrenceId: string) => invoke('jobs:retryOccurrence', companyId, jobId, occurrenceId),
  reconcileJobOccurrence: (companyId: string, jobId: string, occurrenceId: string, key: string, done: boolean, seen?: string) => invoke('jobs:reconcileOccurrence', companyId, jobId, occurrenceId, key, done, seen),
  sendJobFeedback: (companyId: string, occurrenceId: string, kind: string) => invoke('jobs:feedback', companyId, occurrenceId, kind),
  getJobCandidate: (companyId: string, candidateId: string) => invoke('jobProposals:candidate', companyId, candidateId),
  submitJobProposal: (companyId: string, candidateId: string, fingerprint: string) => invoke('jobProposals:submit', companyId, candidateId, fingerprint),
  getMyJobProposals: (companyId: string) => invoke('jobProposals:mine', companyId),
  withdrawJobProposal: (companyId: string, proposalId: string) => invoke('jobProposals:withdraw', companyId, proposalId),
  discardJobCandidate: (companyId: string, candidateId: string) => invoke('jobProposals:discard', companyId, candidateId),
  createWork: (companyId: string, input: unknown) => invoke('works:create', companyId, input),
  getWorkStart: (companyId: string, kind: string, ref: string) => invoke('works:start', companyId, kind, ref),
  withdrawWork: (companyId: string, input: unknown) => invoke('works:withdraw', companyId, input),
  actOnWork: (companyId: string, workId: string, act: WorkAct, version: number) => invoke('works:act', companyId, workId, act, version),
  reviseJobCandidate: (companyId: string, candidateId: string, fingerprint: string, input: JobCandidateInput) => invoke('jobProposals:revise', companyId, candidateId, fingerprint, input),
  getSetWatchSkills: (companyId: string) => invoke('jobProposals:setWatchSkills', companyId),
  createSetWatchCandidate: (companyId: string, choice: SetWatchChoice) => invoke('jobProposals:createSetWatch', companyId, choice),
  getJobRepeatAsk: (companyId: string) => invoke('jobRepeatAsks:get', companyId),
  setJobRepeatAsk: (companyId: string, on: boolean) => invoke('jobRepeatAsks:set', companyId, on),
  getWorkSwitches: (companyId: string) => invoke('workSwitches:get', companyId),
  setWorkSwitch: (companyId: string, which: WorkSwitch, on: boolean) => invoke('workSwitches:set', companyId, which, on),
  getRecordSwitches: (companyId: string) => invoke('recordSwitches:get', companyId),
  setRecordSwitch: (companyId: string, which: RecordSwitch, value: RecordSwitchValue) => invoke('recordSwitches:set', companyId, which, value),
  getViewers: (companyId: string, query: ViewersQuery) => invoke('viewers:get', companyId, query),
  canMembersOpen: (companyId: string, companyPath: string, userIds: string[]) => invoke('viewers:canOpen', companyId, companyPath, userIds),
  recreatePluginOperation: (companyId: string, pluginId: string, operationId: string, confirm: boolean, conversationId?: string) =>
    invoke('pluginOperations:recreate', companyId, pluginId, operationId, confirm, conversationId),
  getCalendarToday: (companyId: string, options?: CalendarTodayOptions) => invoke('calendar:today', companyId, options),
  checkCalendarEntry: (companyId: string, entryId: string, entry: CalendarEntry) => invoke('calendar:checkEntry', companyId, entryId, entry),
  putCalendarEntry: (companyId: string, entryId: string, entry: CalendarEntry) => invoke('calendar:putEntry', companyId, entryId, entry),
  removeCalendarEntry: (companyId: string, entryId: string) => invoke('calendar:removeEntry', companyId, entryId),
  getTaskList: (companyId: string, options?: TaskListOptions) => invoke('tasks:list', companyId, options),
  getArchivedTasks: (companyId: string, cursor: ArchiveCursor) => invoke('tasks:archived', companyId, cursor),
  createTask: (companyId: string, input: TaskCreateInput) => invoke('tasks:create', companyId, input),
  actOnTask: (companyId: string, recordId: string, input: TaskActInput) => invoke('tasks:act', companyId, recordId, input),
  getTaskCard: (companyId: string, recordId: string) => invoke('tasks:card', companyId, recordId),
  getBundleChoices: (companyId: string, text?: string) => invoke('tasks:bundles', companyId, text),
  getTaskProposals: (companyId: string, meetingId: string) => invoke('tasks:proposals', companyId, meetingId),
  getBundleKinds: (companyId: string) => invoke('tasks:bundleKinds', companyId),
  linkFileToTask: (companyId: string, recordId: string, companyPath: string, expectedVersion: number) => invoke('tasks:linkFile', companyId, recordId, companyPath, expectedVersion),
  unlinkFileFromTask: (companyId: string, recordId: string, companyPath: string, expectedVersion: number) => invoke('tasks:unlinkFile', companyId, recordId, companyPath, expectedVersion),
  unlinkTargetFromTask: (companyId: string, recordId: string, target: TypedFileTarget, expectedVersion: number) => invoke('tasks:unlinkTarget', companyId, recordId, target, expectedVersion),
  linkDriveFilesToTask: (companyId: string, recordId: string, expectedVersion: number, options?: TaskDriveLinkOptions) => invoke('tasks:linkDriveFiles', companyId, recordId, expectedVersion, options),
  getTaskDriveChoices: (companyId: string) => invoke('tasks:driveChoices', companyId),
  shareTask: (companyId: string, recordId: string, folder: string, expectedVersion: number) => invoke('tasks:share', companyId, recordId, folder, expectedVersion),
  shareTaskToCompany: (companyId: string, recordId: string, expectedVersion: number) => invoke('tasks:shareCompany', companyId, recordId, expectedVersion),
  shareTaskToBundle: (companyId: string, recordId: string, expectedVersion: number) => invoke('tasks:shareToBundle', companyId, recordId, expectedVersion),
  makeBundlePrivate: (companyId: string, recordId: string, folder: string, expectedVersion: number) => invoke('tasks:makeBundlePrivate', companyId, recordId, folder, expectedVersion),
  makeBundlePrivatePlan: (companyId: string, recordId: string) => invoke('tasks:makeBundlePrivatePlan', companyId, recordId),
  suggestTaskTags: (companyId: string, title: string, tagsInUse: string[]) => invoke('tasks:suggestTags', companyId, title, tagsInUse),
  retryTaskRun: (companyId: string, runId: string) => invoke('tasks:retryRun', companyId, runId),
  getPreparedSet: (companyId: string, recordId: string) => invoke('tasks:preparedSet', companyId, recordId),
  pressPreparedSet: (companyId: string, runId: string, input: PreparedPressInput) => invoke('tasks:pressPreparedSet', companyId, runId, input),
  reconcileTaskRun: (companyId: string, runId: string, key: string, done: boolean, seen?: string) => invoke('tasks:reconcile', companyId, runId, key, done, seen),
  createBundle: (companyId: string, input: BundleCreateInput) => invoke('tasks:createBundle', companyId, input),
  linkRecordToRecord: (companyId: string, recordId: string, input: RecordLinkInput) => invoke('tasks:linkRecord', companyId, recordId, input),
  unlinkRecordFromRecord: (companyId: string, recordId: string, input: RecordLinkInput) => invoke('tasks:unlinkRecord', companyId, recordId, input),
  dropLinkOnRecord: (companyId: string, targetId: string, dropped: DroppedThing, link?: string) => invoke('tasks:dropLink', companyId, targetId, dropped, link),
  undoTaskAction: (companyId: string, recordId: string, version: number, expectedVersion: number) => invoke('tasks:undo', companyId, recordId, version, expectedVersion),
  watchMinutes: (companyId: string | null) => invoke('minutes:watch', companyId),
  checkMinutes: (companyId: string) => invoke('minutes:check', companyId),
  getMinutesNotices: (companyId: string) => invoke('minutes:notices', companyId),
  skipMinutes: (companyId: string, minutesId: string) => invoke('minutes:skip', companyId, minutesId),
  linkMinutesBundle: (companyId: string, minutesId: string, bundleId: string, opts?: LinkBundleOptions) => invoke('minutes:linkBundle', companyId, minutesId, bundleId, opts),
  declineMinutesBundle: (companyId: string, minutesId: string) => invoke('minutes:noBundle', companyId, minutesId),
  getMeetingBundleQuestion: (companyId: string, minutesId: string) => invoke('minutes:bundleQuestion', companyId, minutesId),
  getMeetingArrivals: (companyId: string) => invoke('minutes:arrivals', companyId),
  getMeetingCardState: (companyId: string, meetingId: string) => invoke('minutes:meeting', companyId, meetingId),
  requestMeetingReading: (companyId: string, meetingId: string, expectedVersion: number) => invoke('minutes:requestReading', companyId, meetingId, expectedVersion),
  getMeetingFindings: (companyId: string, meetingId: string) => invoke('minutes:findings', companyId, meetingId),
  meetingAfter: (companyId: string, meetingId: string, start: boolean) => invoke('minutes:after', companyId, meetingId, start),
  pressMeetingFindings: (companyId: string, meetingId: string, press, version: string, finding: string) => invoke('minutes:pressFindings', companyId, meetingId, press, version, finding),
  skipMeetingReading: (companyId: string, meetingId: string, expectedVersion: number) => invoke('minutes:skipReading', companyId, meetingId, expectedVersion),
  setMeetingAutoSeries: (companyId: string, meetingId: string, auto: boolean | null) => invoke('minutes:autoSeries', companyId, meetingId, auto),
  getMeetingAutoRead: (companyId: string) => invoke('minutes:autoRead', companyId),
  setMeetingAutoRead: (companyId: string, mode: MeetingAutoReadMode) => invoke('minutes:setAutoRead', companyId, mode),
  inviteToRecord: (companyId: string, recordId: string, memberIds: string[], expectedVersion: number, sets?: InviteSet[]) => invoke('minutes:invite', companyId, recordId, memberIds, expectedVersion, sets),
  getInviteChoices: (companyId: string, recordId: string) => invoke('minutes:inviteChoices', companyId, recordId),
  onMinutesChanged: callback => subscribe('minutes:changed', callback),
  getAutoTurnSettings: (companyId: string) => invoke('aiTurns:settings', companyId),
  getAiTurnStopConfirmed: (companyId: string) => invoke('aiTurns:stopConfirmed', companyId),
  claimAiTurn: (companyId: string, recordId: string, expectedVersion: number, conversationId: string, companyRoot?: string, correction?: { words: string; run: string | null }, siteWindows?: string[]) => invoke('aiTurns:claim', companyId, recordId, expectedVersion, conversationId, companyRoot, correction, siteWindows),
  stopCorrection: (companyId: string, key: string, runId: string | null) => invoke('aiTurns:stopCorrection', companyId, key, runId),
  settleAiTurn: (companyId: string, recordId: string) => invoke('aiTurns:settle', companyId, recordId),
  retryAiTurn: (companyId: string, recordId: string) => invoke('aiTurns:retry', companyId, recordId),
  watchNotifications: (companyId: string | null) => invoke('notifications:watch', companyId),
  getNotificationsState: (companyId: string) => invoke('notifications:state', companyId),
  refreshNotifications: (companyId: string) => invoke('notifications:refresh', companyId),
  markNotificationsRead: (companyId: string, ids: string[] | 'all') => invoke('notifications:markRead', companyId, ids),
  getNotificationSettings: (companyId: string) => invoke('notifications:settings', companyId),
  setNotificationSetting: (companyId: string, kind: string, on: boolean) => invoke('notifications:setSetting', companyId, kind, on),
  sendNudge: (companyId: string, recordId: string, to: string) => invoke('notifications:nudge', companyId, recordId, to),
  onNotificationsChanged: callback => subscribe('notifications:changed', callback),
  onNotificationsOpenTasks: callback => subscribe('notifications:openTasks', callback),
  onRecordsChanged: callback => subscribe('records:changed', callback),
  searchRecords: (companyId: string, text: string) => invoke('recordViews:search', companyId, text),
  findRecords: (companyId: string, text: string, today: string) => invoke('recordViews:find', companyId, text, today),
  findRecordsHome: (companyId: string, today: string, from: string, to: string) => invoke('recordViews:findHome', companyId, today, from, to),
  getRecordCard: (companyId: string, recordId: string) => invoke('recordViews:card', companyId, recordId),
  getConsultationTopics: (companyId: string, recordIds: string[]) => invoke('recordViews:topics', companyId, recordIds),
  lookOnSite: (companyId: string, recordId: string, field: string) => invoke('seenOnSite:look', companyId, recordId, field),
  keepSeenOnSite: (companyId: string, id: string) => invoke('seenOnSite:keep', companyId, id),
  getRecordLineage: (companyId: string, recordId: string) => invoke('recordViews:lineage', companyId, recordId),
  getRecordsTablePage: (companyId: string, query: RecordsTableQuery) => invoke('recordsTable:page', companyId, query),
  readAfterMeeting: (companyId: string, rootPath: string, occurrenceId: string) => invoke('afterMeeting:read', companyId, rootPath, occurrenceId),
  noteAfterMeeting: (companyId: string, rootPath: string, occurrenceId: string, change: AfterMeetingChange) => invoke('afterMeeting:note', companyId, rootPath, occurrenceId, change),
  getRecordsForFile: (companyId: string, companyPath: string) => invoke('recordViews:forFile', companyId, companyPath),
  getOutboundMail: (companyId: string, messageId: string) => invoke('outboundMail:get', companyId, messageId),
  getOutboundMailRecipients: (companyId: string, messageId: string) => invoke('outboundMail:recipients', companyId, messageId),
  updateOutboundMail: (companyId: string, messageId: string, edit: MailDraftEdit, conversationId?: string) => invoke('outboundMail:update', companyId, messageId, edit, conversationId),
  addOutboundMailRecipient: (companyId: string, messageId: string, email: string, name?: string) => invoke('outboundMail:addRecipient', companyId, messageId, email, name),
  sendOutboundMail: (companyId: string, messageId: string, hash: string, awaitReply?: MailAwaitReply | null, attachmentsShown?: string[] | null, resendReason?: string | null, leaveUnfilled?: boolean, asOfShown?: string[] | null, recipientsShown?: string[] | null, earlierShown?: string | null) => invoke('outboundMail:send', companyId, messageId, hash, awaitReply, attachmentsShown, resendReason, leaveUnfilled, asOfShown, recipientsShown, earlierShown),

  resolveOutboundMail: (companyId: string, messageId: string, sent: boolean) => invoke('outboundMail:resolve', companyId, messageId, sent),
  discardOutboundMail: (companyId: string, messageId: string) => invoke('outboundMail:discard', companyId, messageId),
  openOutboundMailAttachment: (companyId: string, messageId: string, sha256: string) => invoke('outboundMail:openAttachment', companyId, messageId, sha256),
  readOutboundMailAttachmentPages: (companyId: string, messageId: string, sha256: string) => invoke('outboundMail:attachmentPages', companyId, messageId, sha256),
  removeOutboundMailAttachment: (companyId: string, messageId: string, sha256: string, expectedVersion: number) => invoke('outboundMail:removeAttachment', companyId, messageId, sha256, expectedVersion),
  getReplyRecipients: (companyId: string, interactionId: string) => invoke('outboundMail:replyRecipients', companyId, interactionId),
  createReplyDraft: (companyId: string, interactionId: string, reply: MailReplyInput) => invoke('outboundMail:createReply', companyId, interactionId, reply),
  gitPreview: (repoPath: string) =>
    invoke('git:preview', repoPath),
  gitGenerateSummary: (repoPath: string) =>
    invoke('git:generateSummary', repoPath),
  gitRevertFile: (repoPath: string, filePath: string, fileStatus: GitFileStatus) =>
    invoke('git:revertFile', repoPath, filePath, fileStatus),
  gitFileDiff: (repoPath: string, filePath: string, fileStatus: GitFileStatus) =>
    invoke('git:fileDiff', repoPath, filePath, fileStatus),
  gitCommitFileDiff: (repoPath: string, commitHash: string, filePath: string) =>
    invoke('git:commitFileDiff', repoPath, commitHash, filePath),
  gitListFiles: (repoPath: string, folderPath: string) =>
    invoke('git:listFiles', repoPath, folderPath),
  gitUnsharedLargeFiles: (repoPath: string) =>
    invoke('git:unsharedLargeFiles', repoPath),
  gitGrep: (repoPath: string, query: string, folderPath: string) =>
    invoke('git:grep', repoPath, query, folderPath),
  gitLog: (repoPath: string, folderPath: string, limit?: number) =>
    invoke('git:log', repoPath, folderPath, limit),
  gitSetupCompanyRemote: (repoPath: string, companyId: string, selectedPaths?: string[]) =>
    invoke('git:setupCompanyRemote', repoPath, companyId, selectedPaths),
  gitInspectCompanyFolder: (folder: string, companyId: string) =>
    invoke('git:inspectCompanyFolder', folder, companyId),
  getMyDepartments: (companyId: string) => invoke('companySetup:myDepartments', companyId),
  getMyAffiliation: (companyId: string) => invoke('companySetup:myAffiliation', companyId),
  getDefaultParentFolder: () => invoke('companySetup:defaultParentFolder'),
  openWorkingFolder: (folder: string, companyId: string) => invoke('companySetup:openWorkingFolder', folder, companyId),
  onSetupProgress: callback => subscribe('setup:progress', callback),

  // Sparse checkout
  sparseGetExclusions: (repoPath: string) =>
    invoke('git:sparseGetExclusions', repoPath),
  sparseSetExclusions: (repoPath: string, excluded: string[]) =>
    invoke('git:sparseSetExclusions', repoPath, excluded),
  sparseUncommittedChanges: (repoPath: string, folders: string[]) =>
    invoke('git:sparseUncommittedChanges', repoPath, folders),
  folderSizes: (repoPath: string, companyId: string, folder: string, measure: string[]) =>
    invoke('git:folderSizes', repoPath, companyId, folder, measure),
  /** The 「『…』というフォルダ名は使えません」 sentence when a path would write into a private folder the member cannot read (else null). */
  reservedPathRefusal: (targetPath: string) =>
    invoke('privateFolders:reservedPathRefusal', targetPath),
  onSparseProgress: callback => subscribe('sparse:progress', callback),
  gitBinaryStatus: () =>
    invoke('git:getBinaryStatus'),

  // Backup operations
  backupList: (repoPath: string) =>
    invoke('backup:list', repoPath),
  backupRestore: (repoPath: string, backupId: string, filePath: string) =>
    invoke('backup:restore', repoPath, backupId, filePath),
  backupOpenFolder: (backupPath: string) =>
    invoke('backup:openFolder', backupPath),

  // Environment variables (.env file): status only, never values
  getEnvStatus: (rootPath: string) => invoke('env:status', rootPath),
  updateEnv: (rootPath: string, changes: Record<string, string | null>) => invoke('env:update', rootPath, changes),

  // Skills
  listSkills: (rootPath: string, departmentFolder: string, departmentId: string, departmentName?: string, options?: { force?: boolean }) =>
    invoke('skills:list', rootPath, departmentFolder, departmentId, departmentName, options),
  publishSkill: (rootPath: string, skillRelativePath: string) =>
    invoke('skills:publish', rootPath, skillRelativePath),
  makeSkillPrivate: (rootPath: string, skillRelativePath: string) =>
    invoke('skills:makePrivate', rootPath, skillRelativePath),
  toggleSkillNurturing: (skillMdPath: string, makeNurturing: boolean) =>
    invoke('skills:toggleNurturing', skillMdPath, makeNurturing),

  // Opening a link in the member's browser
  openExternal: (url: string) =>
    invoke('shell:openExternal', url),

  // Config operations
  getApiKeyStatus: () => invoke('config:getApiKeyStatus'),
  setApiKey: (apiKey: string) => invoke('config:setApiKey', apiKey),
  hasApiKey: () => invoke('config:hasApiKey'),
  getCodexStatus: () => invoke('codex:status'),
  getAuthMode: () => invoke('config:getAuthMode'),
  setAuthMode: (mode: 'claude-code' | 'codex' | 'api-key') => invoke('config:setAuthMode', mode),
  getClaudeCodeStatus: (root?: string) => invoke('config:getClaudeCodeStatus', root),
  startClaudeSignIn: (root?: string) => invoke('claudeSignIn:start', root),
  cancelClaudeSignIn: () => invoke('claudeSignIn:cancel'),
  openClaudeSignInPage: () => invoke('claudeSignIn:openPage'),
  getPermissionMode: () => invoke('config:getPermissionMode'),
  setPermissionMode: (mode: PermissionMode) =>
    invoke('config:setPermissionMode', mode),
  getHelperModel: () => invoke('config:getHelperModel'),
  setHelperModel: (model: ClaudeModelId) => invoke('config:setHelperModel', model),

  // Server URL config
  getServerUrl: () => invoke('config:getServerUrl'),
  setServerUrl: (url: string) => invoke('config:setServerUrl', url),
  validateServerUrl: (url: string) => invoke('config:validateServerUrl', url),
  getAppLinkServerOffer: () => invoke('appLink:serverOffer'),
  acceptAppLinkServer: (shown: string) => invoke('appLink:acceptServer', shown),
  dismissAppLinkServer: () => invoke('appLink:dismissServer'),
  getAppUpdateRequired: () => invoke('appUpdate:state'),
  onAppUpdateRequired: callback => subscribe('appUpdate:required', callback),
  getAgentEnvPassthrough: () => invoke('config:getAgentEnvPassthrough'),
  setAgentEnvPassthrough: (names: string[]) => invoke('config:setAgentEnvPassthrough', names),

  onAgentInteraction: callback => subscribe('agent-interaction:request', callback),
  onAgentInteractionClosed: callback => subscribe('agent-interaction:closed', callback),
  getAgentInteractions: () => invoke('agent-interaction:list'),
  respondAgentInteraction: (id: string, response: AgentInteractionResponse) => invoke('agent-interaction:respond', id, response),

  // Tool approval
  onToolApprovalRequest: callback => subscribe('tool-approval-request', callback),
  respondToolApproval: (toolUseId: string, approved: boolean) =>
    invoke('tool-approval-response', toolUseId, approved),

  getHandoff: (company: string, id: string) => invoke('handoff:get', company, id),
  updateHandoff: (company: string, id: string) => invoke('handoff:update', company, id),
  completeHandoffTurn: (company: string, id: string, receipt: HandoffCompletion) => invoke('handoff:complete', company, id, receipt),
  onHandoffChanged: callback => subscribe('handoff:changed', callback),
  // Chat history
  // Session lists use summaries (no message bodies); body search runs in the main process.
  getChatSessionSummaries: (companyId: string) =>
    invoke('chatHistory:getSummaries', companyId),
  searchChatSessions: (companyId: string, query: string) =>
    invoke('chatHistory:search', companyId, query),
  getChatSession: (companyId: string, sessionId: string) =>
    invoke('chatHistory:getSession', companyId, sessionId),
  saveChatSession: (companyId: string, session: ChatSession) =>
    invoke('chatHistory:saveSession', companyId, session),
  flushChatSession: (companyId: string, session: ChatSession) => {
    const response = sendSync('chatHistory:flushSession', companyId, session)
    if (response.error) throw new Error(response.error)
    // Main sets `result` whenever `error` is absent (an empty message cannot occur in practice).
    return response.result as ChatSaveReceipt
  },
  patchChatSession: (companyId: string, sessionId: string, patch: ChatMetadataPatch) =>
    invoke('chatHistory:patchSession', companyId, sessionId, patch),
  deleteChatSession: (companyId: string, sessionId: string) =>
    invoke('chatHistory:deleteSession', companyId, sessionId),
  archiveChatSessions: (companyId: string, sessionIds: string[]) =>
    invoke('chatHistory:archive', companyId, sessionIds),
  searchArchivedChatSessions: (companyId: string, query: string) =>
    invoke('chatHistory:searchArchived', companyId, query),
  getArchivedChatSessionsAbout: (companyId: string, recordIds: string[]) =>
    invoke('chatHistory:archivedAbout', companyId, recordIds),
  getArchivedChatSessions: (companyId: string, options: { limit: number; linked?: boolean }) =>
    invoke('chatHistory:archivedList', companyId, options),
  restoreChatSession: (companyId: string, sessionId: string) =>
    invoke('chatHistory:restore', companyId, sessionId),
  getPreviousChatVersions: (companyId: string) =>
    invoke('chatHistory:previousVersions', companyId),
  restorePreviousChatVersion: (companyId: string, key: string) =>
    invoke('chatHistory:restorePrevious', companyId, key),
  deleteChatSessionIfBlank: (companyId: string, sessionId: string) =>
    invoke('chatHistory:deleteIfBlank', companyId, sessionId),
  reportHeldChatSessions: (companyId: string, page: string, pane: string, sessionIds: string[]) =>
    send('chatHistory:holding', companyId, page, pane, sessionIds),
  // Subscribe to chat history change broadcasts (multi-tab sync). Returns unsubscribe.
  onChatHistoryChanged: callback => subscribe('chatHistory:changed', callback),

  // Chat server info (for useChat transport)
  getChatServerInfo: () => invoke('chat-server:getInfo'),
  markOwnWords: (companyId: string, conversationId: string, text: string) => invoke('chat:markOwnWords', companyId, conversationId, text),
  beginRelay: (relayId: string, companyId: string, sessionId: string) => invoke('relay:begin', relayId, companyId, sessionId),
  requeueRelay: (relayId: string, companyId: string, sessionId: string) => invoke('relay:requeue', relayId, companyId, sessionId),
  settleRelay: (relayId: string, companyId: string, sessionId: string, outcome: 'delivered' | 'failed' | 'unsure') => invoke('relay:settle', relayId, companyId, sessionId, outcome),
  onRelayOffer: callback => subscribe('relay:offer', callback),
  onRelayWithdrawn: callback => subscribe('relay:withdrawn', callback),
  getRelayCards: (companyId: string, sourceSessionId: string, relayIds: string[]) => invoke('relay:cards', companyId, sourceSessionId, relayIds),
  pressRelayCard: (relayId: string, companyId: string, sourceSessionId: string, markId: string) => invoke('relay:press', relayId, companyId, sourceSessionId, markId),
  withdrawRelayCard: (relayId: string, companyId: string, sourceSessionId: string) => invoke('relay:withdraw', relayId, companyId, sourceSessionId),
  onRelayChanged: callback => subscribe('relay:changed', callback),
  claimHiddenStart: (startId: string, conversationId: string) => invoke('chat:hiddenClaim', startId, conversationId),
  reportHiddenStatus: (startId: string, status: ChatWindowStatus | 'closed') => invoke('chat:hiddenStatus', startId, status),
  onHiddenStart: callback => subscribe('chat:hiddenStart', callback),
  onChatServerInfo: callback => subscribe('chat-server:info', callback),

  // Consultations in windows of their own
  openChatWindow: (sessionId: string, request: ChatWindowOpenRequest) => invoke('chatWindow:open', sessionId, request),
  focusChatWindow: (sessionId: string) => invoke('chatWindow:focus', sessionId),
  listChatWindows: () => invoke('chatWindow:list'),
  closeChatWindows: () => invoke('chatWindow:closeAll'),
  onChatWindowsChanged: callback => subscribe('chatWindow:changed', callback),
  getChatWindowContext: () => invoke('chatWindow:getContext'),
  reportChatWindowStatus: (status: ChatWindowStatus) => invoke('chatWindow:reportStatus', status),
  openFileInMainWindow: (filePath: string) => invoke('chatWindow:openFile', filePath),
  onFileRequestedFromChatWindow: callback => subscribe('chatWindow:fileRequested', callback),
  onCloseRequested: callback => subscribe('app:closeRequested', callback),
  answerCloseRequest: (answer: 'ack' | 'close' | 'stay') => invoke('app:closeResponse', answer),
  onAppCommandRequest: callback => subscribe('appCommand:request', callback),
  answerAppCommand: (requestId: string, answer: AppCommandAnswer) => invoke('appCommand:respond', requestId, answer),
  saveReplyPage: (rootPath: string, todayFolder: string, consultation: ReplyPageConsultation, html: string) => invoke('replyPage:save', rootPath, todayFolder, consultation, html),
  reportStartup: (report: StartupRendererReport) => invoke('startup:report', report),
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  getCloudRunnerStatus: (companyId: string) => invoke('cloudRunner:status', companyId),
  connectCloudRunner: (companyId: string) => invoke('cloudRunner:connect', companyId),
  disconnectCloudRunner: (companyId: string) => invoke('cloudRunner:disconnect', companyId),
  getSlackStatus: (companyId: string) => invoke('slack:status', companyId),
  connectSlack: (companyId: string, features: SlackFeature[]) => invoke('slack:connect', companyId, features),
  startConsent: (companyId: string, provider: string, feature: string) => invoke('consent:start', companyId, provider, feature),
  disconnectSlack: (companyId: string) => invoke('slack:disconnect', companyId),
  setSlackFeature: (companyId: string, feature: SlackFeature, on: boolean) => invoke('slack:setFeature', companyId, feature, on),
  connectGoogleAll: (companyId: string) => invoke('google:connectAll', companyId),
  markGoogleSeen: (companyId: string) => invoke('google:markSeen', companyId),
  getGoogleRelay: (companyId: string) => invoke('google:relay', companyId),
  setGoogleRelay: (companyId: string, on: boolean, service?: GoogleRelayService) => invoke('google:setRelay', companyId, on, service),
  setGoogleArchive: (companyId: string, on: boolean) => invoke('google:setArchive', companyId, on),
  decideDriveOverwrite: (companyId: string, confirmationId: string, action: 'confirm' | 'decline', trust?: boolean) => invoke('google:decideDriveOverwrite', companyId, confirmationId, action, trust),
  markSlackSeen: (companyId: string) => invoke('slack:markSeen', companyId),
  getRecordThread: (companyId: string, recordId: string) => invoke('threads:get', companyId, recordId),
  callPluginBridge: (companyId: string, plugin: PluginPackageRef, op: string, args: unknown, pressed?: true) => invoke('plugins:bridge', companyId, plugin, op, args, pressed),
  openPluginOutside: (companyId: string, plugin: PluginPackageRef, recordId: string) => invoke('plugins:openOutside', companyId, plugin, recordId),
  makePluginDocument: (companyId: string, plugin: PluginPackageRef, args: BridgeDocumentsMakeArgs, rootPath: string, todayFolder: string) => invoke('plugins:makeDocument', companyId, plugin, args, rootPath, todayFolder),
  getPluginScreens: (companyId: string) => invoke('plugins:screens', companyId),
  onPluginsChanged: callback => subscribe('plugins:changed', callback),
  publishSkillToCompany: (rootPath: string, skillPath: string, expectedVersion: string | null, leaveOutOutputs: boolean) => invoke('skillShelf:publish', rootPath, skillPath, expectedVersion, leaveOutOutputs),
  editCompanySkillLocally: (rootPath: string, skillPath: string) => invoke('skillShelf:editLocally', rootPath, skillPath),
  restoreCompanySkill: (rootPath: string, skillPath: string) => invoke('skillShelf:restoreCompany', rootPath, skillPath),
  requestCompanySkill: (rootPath: string, skillPath: string, leaveOutOutputs: boolean) => invoke('skillShelf:requestPublish', rootPath, skillPath, leaveOutOutputs),
  skillAskState: (rootPath: string, skillPath: string) => invoke('skillAsk:state', rootPath, skillPath),
  askManagerForSkill: (rootPath: string, skillPath: string) => invoke('skillAsk:ask', rootPath, skillPath),
  placeAskedSkill: (rootPath: string, approvalId: string, hash: string, reason: string) => invoke('skillAsk:place', rootPath, approvalId, hash, reason),
  openCompanySkillBackup: (rootPath: string, skillPath: string) => invoke('skillShelf:openBackup', rootPath, skillPath),
  onSkillShelfChanged: callback => subscribe('skillShelf:changed', callback),
  stopDrivePick: (companyId: string) => invoke('tasks:cancelDrivePick', companyId),
  setGoogleDrive: (companyId: string, on: boolean) => invoke('google:setDrive', companyId, on),
  getDriveTrustedFolders: (companyId: string) => invoke('google:driveTrustedFolders', companyId),
  untrustDriveFolder: (companyId: string, folderId: string) => invoke('google:untrustDriveFolder', companyId, folderId),
  getWritingStyle: (companyId: string) => invoke('writingStyle:status', companyId),
  setWritingStyleEnabled: (companyId: string, on: boolean) => invoke('writingStyle:setEnabled', companyId, on),
  rebuildWritingStyle: (companyId: string) => invoke('writingStyle:rebuild', companyId),
  updateWritingStyle: (companyId: string, connectorId: string, audience: WritingAudience, style: WritingStyle) => invoke('writingStyle:update', companyId, connectorId, audience, style),
  removeWritingStyle: (companyId: string, connectorId?: string | null, audience?: WritingAudience | null) => invoke('writingStyle:remove', companyId, connectorId, audience),
  // lane A ▲
  // lane B ▼
  getHandedConsultations: (companyId: string) => invoke('tomari:handedConsultations', companyId),
  observeTomariHandoff: (companyId: string, sessionId: string, status: Pick<ChatWindowStatus, 'state' | 'kind'>) => invoke('tomari:observeHandoff', companyId, sessionId, status),
  getTomariSettings: () => invoke('tomari:settings'),
  setTomariSettings: (change: TomariSettingsChange) => invoke('tomari:setSettings', change),
  getContact: (companyId: string, recordId: string) => invoke('inbox:contact', companyId, recordId),
  finishContact: (companyId: string, interactionId: string, input: ContactFinishRequest) => invoke('inbox:finishContact', companyId, interactionId, input),
  undoContactFinish: (companyId: string, interactionId: string, input: ContactUndoRequest) => invoke('inbox:undoContact', companyId, interactionId, input),
  getContactArchived: (companyId: string, interactionId: string, afterVersion: number) => invoke('inbox:contactArchived', companyId, interactionId, afterVersion),
  restoreContactDraft: (companyId: string, interactionId: string, draftId: string, expectedVersion: number) => invoke('inbox:restoreDraft', companyId, interactionId, draftId, expectedVersion),
  getInsightsState: (companyId: string) => invoke('insights:state', companyId),
  refreshInsights: (companyId: string) => invoke('insights:refresh', companyId),
  markInsight: (companyId: string, key: string, input: InsightMarkInput) => invoke('insights:mark', companyId, key, input),
  getInsightTuning: (companyId: string) => invoke('insights:tuning', companyId),
  setInsightTuning: (companyId: string, tuning: InsightTuning) => invoke('insights:setTuning', companyId, tuning),
  onInsightsChanged: callback => subscribe('insights:changed', callback),
  isTomariShown: (companyId: string) => invoke('tomari:shown', companyId),
  openTomari: (companyId: string) => invoke('tomari:open', companyId),
  setTomariOnScreen: (companyId: string | null) => invoke('tomari:onScreen', companyId),
  reportChatAttention: (companyId: string, report: ChatAttentionReport) => invoke('chatAttention:report', companyId, report),
  getTomariSession: (companyId: string, conversationId: string) => invoke('tomari:getSession', companyId, conversationId),
  saveTomariSession: (companyId: string, session: ChatSession) => invoke('tomari:saveSession', companyId, session),
  flushTomariSession: (companyId: string, session: ChatSession) => {
    const response = sendSync('tomari:flushSession', companyId, session)
    if (response.error) throw new Error(response.error)
    return response.result as ChatSaveReceipt
  },
  getTomariView: (companyId: string) => invoke('tomari:view', companyId),
  setTomariMemoLine: (companyId: string, lineId: string, text: string) => invoke('tomari:setMemoLine', companyId, lineId, text),
  forgetTomariMemoLine: (companyId: string, lineId: string) => invoke('tomari:forgetMemoLine', companyId, lineId),
  forgetAllTomari: (companyId: string, conversationId: string) => invoke('tomari:forgetAll', companyId, conversationId),
  continueTomari: (companyId: string, conversationId: string) => invoke('tomari:continue', companyId, conversationId),
  onTomariChanged: callback => subscribe('tomari:changed', callback),
  getTomariAsked: (companyId: string) => invoke('tomari:asked', companyId),
  answerTomariAsked: (companyId: string, requestId: string, words: string, markId: string) => invoke('tomari:answer', companyId, requestId, words, markId),
  askTomariSummary: (companyId: string, groupId: string, markId: string) => invoke('tomari:askSummary', companyId, groupId, markId),
  getTomariHandedCards: (companyId: string) => invoke('tomari:handedCards', companyId),
  getTomariMade: (companyId: string, root: string) => invoke('tomari:made', companyId, root),
  openTomariMade: (companyId: string, root: string, requestId: string, itemId: string, markId: string) => invoke('tomari:openMade', companyId, root, requestId, itemId, markId),
  pressTomariFinish: (companyId: string, groupId: string, action: 'start' | 'cancel', seen: string[], markId: string) => invoke('tomari:finish', companyId, groupId, action, seen, markId),
  tomariCardAnswered: (companyId: string, cardId: string) => invoke('tomari:cardAnswered', companyId, cardId),
  tomariClearAsked: (companyId: string, requestId: string) => invoke('tomari:clearAsked', companyId, requestId),
  getTomariReviewTarget: (companyId: string, document: string) => invoke('tomari:reviewTarget', companyId, document),
  handTomariReview: (companyId: string, document: string, words: string, markId: string) => invoke('tomari:reviewHandOff', companyId, document, words, markId),
  watchDecide: (companyId: string | null, handed?: boolean) => invoke('inbox:decideWatch', companyId, handed),
  getDecideState: (companyId: string) => invoke('inbox:decide', companyId),
  getDecideAiDone: (companyId: string) => invoke('inbox:decideAiDone', companyId),
  markNeedsReply: (companyId: string, recordId: string, expectedVersion: number) => invoke('inbox:needsReply', companyId, recordId, expectedVersion),
  onDecideChanged: callback => subscribe('inbox:decideChanged', callback),
  // lane B ▲
  // lane C ▼
  getBrowserSites: (companyId: string) => invoke('browser:sites', companyId),
  openBrowserSite: (companyId: string, host: string) => invoke('browser:open', companyId, host),
  clearBrowserLogin: (companyId: string, host: string) => invoke('browser:clearLogin', companyId, host),
  onBrowserChanged: callback => subscribe('browser:changed', callback),
  listBrowserPlans: (companyId: string) => invoke('browserPlans:list', companyId),
  getBrowserPlan: (companyId: string, planId: string) => invoke('browserPlans:get', companyId, planId),
  runBrowserPlan: (companyId: string, planId: string, contentHash: string) => invoke('browserPlans:run', companyId, planId, contentHash),
  cancelBrowserPlan: (companyId: string, planId: string) => invoke('browserPlans:cancel', companyId, planId),
  confirmBrowserExecution: (companyId: string, executionId: string, result: BrowserConfirmResult) => invoke('browserPlans:confirm', companyId, executionId, result),
  getBrowserInspection: (companyId: string, planId: string) => invoke('browserLines:card', companyId, planId),
  getBrowserWriteCard: (companyId: string, cardId: string) => invoke('browserLines:writeCard', companyId, cardId),
  confirmBrowserWriteValue: (companyId: string, cardId: string, name: string) => invoke('browserLines:confirmValue', companyId, cardId, name),
  runBrowserWrite: (companyId: string, cardId: string, contentHash: string) => invoke('browserLines:runWrite', companyId, cardId, contentHash),
  confirmBrowserWrite: (companyId: string, cardId: string, result: 'done' | 'not_done') => invoke('browserLines:confirmWrite', companyId, cardId, result),
  cancelBrowserWrite: (companyId: string, cardId: string) => invoke('browserLines:cancelWrite', companyId, cardId),
  allowBrowserWrite: (companyId: string, cardId: string, seq: number, allow: boolean) => invoke('browserLines:allowWrite', companyId, cardId, seq, allow),
  pressBrowserWrite: (companyId: string, cardId: string, seq: number, pressed: boolean, choice?: ReminderChoice) => invoke('browserLines:pressWrite', companyId, cardId, seq, pressed, choice),
  actOnCardReminder: (companyId: string, cardId: string, act: ReminderCardAct) => invoke('browserLines:reminder', companyId, cardId, act),
  getRecordReminders: (companyId: string, recordId: string) => invoke('reminders:onRecord', companyId, recordId),
  getChaseCard: (companyId: string, cardId: string) => invoke('reminders:chaseCard', companyId, cardId),
  actOnRecordReminder: (companyId: string, recordId: string, act: ReminderCardAct) => invoke('reminders:act', companyId, recordId, act),
  listWaitingBrowserCards: (companyId: string) => invoke('browserLines:waiting', companyId),
  onWaitingBrowserCardsChanged: callback => subscribe('browserLines:waitingChanged', callback),
  decideBrowserStop: (companyId: string, cardId: string, choice: 'proceed' | 'stop' | 'login' | 'returned' | 'signedIn' | { answer: string }) => invoke('browserLines:decide', companyId, cardId, choice),
  getOperatorQuestion: (companyId: string, conversationId: string) => invoke('browserLines:question', companyId, conversationId),
  replyToOperator: (companyId: string, conversationId: string, id: string, text: string) => invoke('browserLines:reply', companyId, conversationId, id, text),
  getBrowserList: (companyId: string, cardId: string) => invoke('browserLists:card', companyId, cardId),
  actBrowserList: (companyId: string, cardId: string, action) => invoke('browserLists:act', companyId, cardId, action),
  getBrowserPc: (companyId: string) => invoke('browserDevice:get', companyId),
  registerBrowserPc: (companyId: string, label: string) => invoke('browserDevice:register', companyId, label),
  withdrawBrowserPc: (companyId: string) => invoke('browserDevice:withdraw', companyId),
  getBrowserSiteReadiness: (companyId: string, host: string) => invoke('browserDevice:readiness', companyId, host),
  askAdminsForBrowserSite: (companyId: string, host: string) => invoke('browserDevice:ask', companyId, host),
  getBrowserRecording: (companyId: string) => invoke('browserRecording:get', companyId),
  startBrowserRecording: (companyId: string, host: string) => invoke('browserRecording:start', companyId, host),
  stopBrowserRecording: (companyId: string) => invoke('browserRecording:stop', companyId),
  editBrowserRecording: (companyId: string, change: BrowserRecordingEdit) => invoke('browserRecording:edit', companyId, change),
  sendBrowserRecording: (companyId: string) => invoke('browserRecording:send', companyId),
  discardBrowserRecording: (companyId: string) => invoke('browserRecording:discard', companyId),
  makeCompanySkill: (companyId: string, draftId: string, version: string, conversationId?: string | null) => invoke('browserShow:makeCompanySkill', companyId, draftId, version, conversationId ?? null),
  companySkillState: (companyId: string, draftId: string, version: string, conversationId?: string | null) => invoke('browserShow:companySkillState', companyId, draftId, version, conversationId ?? null),
  showExample: (companyId: string, conversationId: string | null, call: ShowExampleCall) => invoke('browserShow:example', companyId, conversationId, call),
  myBrowserAccess: (companyId: string, conversationId: string | null, call: BrowserAccessAskCall) => invoke('browserAccess:mine', companyId, conversationId, call),
  decideBrowserAccess: (companyId: string, requestId: string, press: { kind: 'read' } | { kind: 'approve'; seen: string } | { kind: 'decline' }) => invoke('browserAccess:decide', companyId, requestId, press),
  browserAccessConsultation: (companyId: string, requestId: string) => invoke('browserAccess:consultation', companyId, requestId),
  myRunQuestions: (companyId: string) => invoke('runQuestions:mine', companyId),
  workStoryCard: (companyId: string, storyId: string, press: StoryPress) => invoke('workStory:card', companyId, storyId, press),
  runQuestion: (companyId: string, questionId: string, press: RunQuestionPress) => invoke('runQuestions:card', companyId, questionId, press),
  listPluginStepTurns: (companyId: string) => invoke('aiTurns:pluginTurns', companyId),
  listPersonSteps: (companyId: string, recordId: string) => invoke('pluginSteps:onRecord', companyId, recordId),
  startPersonStep: (companyId: string, recordId: string, pluginId: string, step: string, companyRoot?: string) => invoke('pluginSteps:start', companyId, recordId, pluginId, step, companyRoot),
  readStepDeliverables: (companyId: string, recordId: string) => invoke('pluginSteps:deliverables', companyId, recordId),
  rewriteParagraph: (companyId: string, cardId: string) => invoke('documents:rewriteParagraph', companyId, cardId),
  undoParagraph: (companyId: string, cardId: string) => invoke('documents:undoParagraph', companyId, cardId),
  readStepContinuation: (companyId: string, recordId: string) => invoke('pluginSteps:continuation', companyId, recordId),
  continueStep: (companyId: string, recordId: string, companyRoot?: string) => invoke('pluginSteps:continue', companyId, recordId, companyRoot),
  // lane C ▲
}

// The renderer types window.electronAPI itself (src/shared/ipc/electron-api.ts).
contextBridge.exposeInMainWorld('electronAPI', api)

export {}
