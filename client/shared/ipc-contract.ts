// The IPC contract between the renderer and the main process: every channel,
// what it takes and what it answers, in one place.
//
//  - IpcInvokeChannels  renderer → main, ipcRenderer.invoke ↔ ipcMain.handle
//  - IpcSendChannels    renderer → main, ipcRenderer.send ↔ ipcMain.on
//  - IpcSyncChannels    renderer → main, ipcRenderer.sendSync ↔ ipcMain.on
//                       (the listener sets event.returnValue)
//  - IpcEventChannels   main → renderer, webContents.send ↔ ipcRenderer.on
//  - ElectronAPI        window.electronAPI as preload.ts exposes it, its
//                       methods typed from the channels above
//
// Both ends are checked against it at compile time: preload.ts builds
// `window.electronAPI` as an `ElectronAPI` through typed `invoke` / `send`
// helpers, and the main process registers handlers through a typed registrar
// (electron/ipc/registrar.ts), so a handler's parameters and result must
// match its channel here. tests/ipc-contract.test.ts checks at run time that
// every channel here has exactly one handler and one preload caller, and
// nothing else exists. To add a channel: .claude/rules/ipc-and-main-process.md.
//
// Types only: nothing here runs, and nothing here depends on Electron, Node
// or React — a different shell (Tauri) implements the same contract.

import type { ChaseCardState } from './chase-card'
import type { ConsentStartResult } from './consent-need'
import type { CalendarEntry, CalendarEntryAnswer, CalendarEntryCheck, CalendarEntryWrite } from './calendar-entry'
import type { FileText } from './file-text'
import type { ChatAttentionReport } from './chat-attention'
import type { HandoffCompletion, HandoffView } from './handoff'
import type { AgentInteractionRequest, AgentInteractionResponse } from './agent-interaction'
import type { ChatWindowContext, ChatWindowFileRequest, ChatWindowInfo, ChatWindowOpenFileResult, ChatWindowOpenRequest, ChatWindowOpenResult, ChatWindowStatus, ChatWindowsChange, HiddenStartRequest } from './chat-windows'
import type { AuthMode, CodexStatus } from './agent'
import type { ClaudeModelId } from './agents/registry'
import type { MyAffiliationAnswer } from '../../shared/types/task-settings'
import type { StartupRendererReport } from './startup-timeline'
import type { AppUpdateRequired } from './app-update'
import type { ClaudeSignIn, ClaudeSignInResult } from './claude-sign-in'
import type { VoiceCapabilities, VoiceDeviceList, VoiceEvent, VoiceInputAPI } from './voice-input'
import type { VoicePromptSettings } from './voice-prompt'
import type { ArchivedList, ArchivedSearchResult, ChatHistoryChange, ChatMetadataPatch, ChatSaveReceipt, ChatSession, ChatSessionSummary } from './chat-history'
import type { RelayOffer } from './relay'
import type { RelayCardAnswer, RelayCardStatus } from './relay-card'
import type { PermissionMode } from './permission-mode'
import type { EditorEditsReason } from './editor-disk-state'
import type { DocumentImageResult } from './document-images'
import type { WriteAccess } from './write-access'
import type { EnvVarStatus } from './env-file'
import type { AutoSyncMode, AutoSyncRendererState, AutoSyncResult } from './auto-sync'
import type { CreatePrivateFolderRequest, CreatePrivateFolderResult, MyPrivateFolder, PrivateFolderCreateContext, PrivateFolderMembersResult, SetPrivateFolderMembersRequest } from './private-folder-ui'
import type { OwnKeyMoveResult, OwnKeysResult } from './broker-keys'
import type { GoogleConnectResult, GoogleFeature, GoogleStatusResult } from './google'
import type { PluginOperationResult } from './plugin-operations'
import type { ApprovalResult, OkWaiverActResult, OkWaiverGrantInput, OkWaiverListResult } from './approvals'
import type { AbsenceAddInput, AbsenceAddResult, AbsenceRemoveResult, AbsencesResult } from './absences'
import type { JobActionResult, JobFeedbackResult, MyJobOccurrencesResult, MyJobsResult, MyOutsideWorksResult, WatchChoicesResult } from './jobs'
import type { JobCandidateDiscardResult, JobCandidateResult, JobCandidateReviseResult, JobProposalResult, MyJobProposalsResult, SetWatchCandidateResult, SetWatchChoice, SetWatchSkillsResult } from './job-proposals'
import type { JobRepeatAskSetting } from './job-repeat-asks'
import type { QueuedJobTurn } from './ai-turn-steps/job'
import type { QueuedOutsideWork } from './ai-turn-steps/outside-work'
import type { WorkSwitch, WorkSwitchesResult } from './work-switches'
import type { RecordSwitch, RecordSwitchesResult, RecordSwitchValue } from './record-switches'
import type { CanOpenResult, ViewersQuery, ViewersResult } from './viewers'
import type { InviteSet, MeetingFindingsPressKind, MeetingFindingsResult, MeetingAfterResult, MeetingArrivalsResult, MeetingAutoReadResult, MeetingBundleQuestionResult, MeetingCardStateResult, MeetingInviteChoicesResult, MeetingInviteResult, MeetingPressResult, MinutesActionResult, MinutesNoticesResult, LinkBundleOptions } from './minutes-app'
import type { MeetingAutoReadMode } from '../../shared/core/minutes'
import type { JobCandidateInput } from '../../shared/core/job-proposals'
import type { WorkAct, WorkCreateResult, WorkStartResult, WorkWithdrawResult } from './work-proposals'
import type { NoticesActionResult, NoticesState } from './notifications-app'
import type { NudgeOutcome } from './nudge-proposals'
import type { FindHomeResult, FindResult, MakePrivatePlanResult, RecordCardResult, RecordListResult } from './record-views'
import type { RecordsTablePage, RecordsTableQuery } from './records-table'
import type { AfterMeetingChange, AfterMeetingNoteResult, AfterMeetingRead } from './after-meeting'
import type { ConsultationTopicsResult } from './consultation-topics'
import type { RecordLineage } from './record-lineage'
import type { CalendarTodayOptions, CalendarTodayResult } from './calendar'
import type { ArchiveCursor, ArchivedTasksResult, BundleChoicesResult, PreparedPressInput, PreparedPressResult, PreparedSetResult, BundleCreateInput, BundleKindsAnswer, RecordLinkInput, TaskActInput, TaskCreateInput, TaskDriveChoice, TaskDriveLinkOptions, TaskDriveLinkResult, TaskListOptions, TaskListResult, TaskProposalsResult, TaskWriteResult, TypedFileTarget } from './tasks'
import type { DroppedThing, DropLinkResult } from './link-drop'
import type { TagSuggestions } from './tag-suggest'
import type { TaskCardResult } from './task-card'
import type { AiTurnClaimResult, AiTurnSettleResult, StopCorrectionResult, AutoTurnSettings } from './ai-turns'
import type { MailAttachmentOpenResult, MailAttachmentPagesResult, MailAwaitReply, MailDraftEdit, MailReplyInput, OutboundMailResult } from './outbound-mail'
import type { AppCommandAnswer, AppCommandRequest } from './app-commands'
import type { CompanyFolderKind } from './company-folder'
import type { DocViewBounds, DocViewEvent, DocViewOpenResult } from './doc-frame'
import type { DocQuoteFound, DocViewReview } from './doc-review-frame'
import type { ManualExportResult, ManualOpenResult } from './manual'
import type { DocumentPreviewResult } from './document-preview'
import type { ReplyPageConsultation, ReplyPageSaveResult } from './reply-pages'
// Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
// lane A ▼
import type { GoogleRelayResult, GoogleRelayService } from './google'
import type { DriveOverwriteDecisionResult, DriveTrustedFoldersResult, DriveUntrustResult } from './drive-overwrite'
import type { SlackConnectResult, SlackFeature, SlackStatusResult } from './slack'
import type { CloudRunnerConnectResult, CloudRunnerDisconnectResult, CloudRunnerStatusResult } from './cloud-runner'
import type { RecordThreadResult } from './threads'
import type { BridgeDocumentsMakeArgs, PluginBridgeAnswer, PluginDocumentMade } from './plugin-bridge-ops'
import type { PluginPackageRef } from './plugin-bridge'
import type { PluginScreensResult } from './plugin-screens'
import type { WritingStyleResult } from './writing-style'
import type { WritingAudience, WritingStyle } from '../../shared/core/writing-style'
// lane A ▲
// lane B ▼
import type { TomariSettingsChange, TomariSettingsView } from './tomari-settings'
import type { ContactArchivedResult, ContactFinishAnswer, ContactFinishRequest, ContactReadResult, ContactUndoAnswer, ContactUndoRequest, DraftRestoreAnswer } from './contact-card'
import type { InsightMarkInput, InsightMarkResult, InsightsState } from './insights'
import type { InsightTuning } from '../../shared/core/insights'
import type { TomariOpenResult, TomariScreenView } from './tomari-screen'
import type { TomariAnswerResult, TomariAskedView, TomariFinishPressResult, TomariSummaryAsk } from './tomari-asked'
import type { TomariMadeOpenResult, TomariMadeShown } from './tomari-made'
import type { TomariHandedCards } from './tomari-handed-cards'
import type { TomariReviewResult, TomariReviewTarget } from './tomari-review'
import type { AiDoneState, DecideState, NeedsReplyAnswer } from './decide-inbox'
import type { RunQuestionPress, RunQuestionResult } from './run-questions'
import type { StoryCardResult, StoryPress } from './work-story-card'
import type { MemberQuestions } from '../../shared/types/run-questions'
// lane B ▲
// lane C ▼
import type { ReminderCardAct, ReminderChoice, ReminderOnRecord } from './reminder-views'
import type { SeenOutcome } from './seen-on-site'
import type { BrowserActionResult, BrowserSitesResult } from './browser-operation'
import type { BrowserConfirmResult, BrowserPlanActAnswer, BrowserPlanGetResult, BrowserPlanListResult, BrowserPlanRunAnswer } from './browser-plans'
import type { BrowserInspectionGetResult } from './browser-inspection'
import type { BrowserWriteGetResult } from './browser-line-writes'
import type { BrowserWaitingListResult } from './browser-waiting-cards'
import type { OperatorQuestion } from './browser-stop-answer'
import type { BrowserListAction, BrowserListResult } from './browser-list-card'
import type { BrowserAskResult, BrowserPcResult, BrowserSiteReadinessView } from './browser-device'
import type { BrowserRecordingEdit, BrowserRecordingResult } from './browser-recorder'
import type { CompanySkillPressResult, CompanySkillState } from './browser-show/company-skill-card'
import type { ShowExampleCall } from './browser-show/example-card'
import type { BrowserAccessAskCall, BrowserAccessDecideResult, BrowserAccessPressResult } from './browser-access'
import type { SkillShelfMark, SkillShelfRequestInfo, SkillShelfRestoreResult, SkillShelfSendResult } from './skill-shelf'
import type { SkillAskResult, SkillAskState, SkillPlaceResult } from './skill-asks'
import type { PluginStepButton, PluginStepContinuation, PluginStepContinueResult, PluginStepStartResult, QueuedPluginStep } from './ai-turn-steps/plugin'
import type { StepDeliverablesView } from './step-deliverables'
import type { ParagraphRewriteOutcome } from './paragraph-proposals'
import type { FullPath } from './pc-path'
// lane C ▲

// ---------------------------------------------------------------------------
// Payload types
// ---------------------------------------------------------------------------

export type GitFileStatus = 'added' | 'modified' | 'deleted'

export interface AuthUser {
  id: string
  email: string
  name: string | null
  image: string | null
  emailVerified: boolean
  /**
   * May this account create a company (GET /api/me; the check POST /api/companies makes)?
   * Absent from an older server: offered, and the server still refuses.
   */
  canCreateCompany?: boolean
}

/** Sign-in / sign-up: whether it worked. The server's answer (it holds the session token) stays in main. */
export interface AuthResult {
  success: boolean
  error?: string
}

export interface SessionResult {
  success: boolean
  user: AuthUser | null
}

export interface CompanyInfo {
  id: string
  name: string
  slug: string
  ownerId: string
  repoPath: string | null
  role: string
  createdAt: string
  updatedAt: string
  /** With the shared company folder or without (client/shared/company-folder.ts); absent from an older server = `git`. */
  folderKind?: CompanyFolderKind
}

export interface CompaniesResult {
  success: boolean
  data?: CompanyInfo[]
  error?: string
}

export interface CompanyResult {
  success: boolean
  data?: CompanyInfo
  error?: string
}

export interface DepartmentInfo {
  id: string
  companyId: string
  parentId: string | null
  name: string
  nameEn: string | null
  folder: string
  icon: string
  color: string
  description: string | null
  sortOrder: number
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface DepartmentsResult {
  success: boolean
  data?: DepartmentInfo[]
  error?: string
}

/** A success flag and, on failure, why. */
export interface SimpleResult {
  success: boolean
  error?: string
}

/**
 * A file operation that creates something at a name (new file, rename, move,
 * copy). `name_taken`: something is already there and was left untouched;
 * `error` is then a plain Japanese sentence for the member.
 */
export interface FileOpResult extends SimpleResult {
  /** `refused`: `error` is the sentence to show as it is (a skill file the member may not change, …). */
  code?: 'name_taken' | 'refused'
}

/**
 * The API key as the renderer may see it: never the key itself
 * (electron/services/api-key-store.ts keeps it encrypted, main decrypts it
 * only where it is used).
 */
export interface ApiKeyStatus {
  set: boolean
  /** The key's last four characters, to recognise it. */
  last4?: string
  /** False: this computer cannot encrypt it (no keychain), so a new key cannot be saved. */
  encryptionAvailable: boolean
  /** A key from an older version left in plain text that could not be encrypted here: not used; save it again. */
  storedInPlainText?: boolean
  /** A stored key this computer cannot decrypt (copied settings, reset keychain): enter it again. */
  unreadable?: boolean
}

export interface DirectoryEntry { name: string; isDirectory: boolean; path: FullPath }
/** `children` down to the requested depth (absent below it, and for files). */
export interface DirectoryTreeNode extends DirectoryEntry { children?: DirectoryTreeNode[] }

export interface FileStats { isDirectory: boolean; isFile: boolean; size: number; mtime: string; ctime: string }

/** A watcher event (electron/company-watcher.ts FileChange). */
export interface FileChangeEvent { type: string; path: FullPath }

export interface EditorBackupResult {
  success: boolean
  backupPath?: string
  skipped?: 'missing' | 'outside-company' | 'internal'
  error?: string
}

/** The company .env as the renderer sees it: per name set / last four characters, never a value. */
export interface EnvStatusResult {
  success: boolean
  vars?: Record<string, EnvVarStatus>
  error?: string
}

/**
 * Why a sync (or an automatic send) stopped. Read by released apps' notices
 * (src/features/sync/model.ts) and the automatic-sync stop list. Every value
 * sync produces is named here (editors complete them); a new one is added here.
 */
export type SyncErrorType =
  | 'network' | 'auth' | 'conflict' | 'locked' | 'push_failed' | 'protected_config' | 'write_denied'
  | 'personal_path' | 'local_only_path' | 'reserved_path' | 'needs_member' | 'file_open' | 'unknown'
  // One push over the server's size limit (push-check.md "Limits on receiving"): sending it again changes nothing.
  | 'push_too_large'
  // Older or newer apps may send others; readers treat an unknown one as a plain failure.
  | (string & Record<never, never>)

export interface GitResult {
  success: boolean
  error?: string
  message?: string
  remoteUrl?: string
  pushFailed?: boolean
  // Sync-specific fields
  hadConflicts?: boolean
  conflictFiles?: string[]
  // Subset of conflictFiles the server had deleted; sync followed the deletion
  // instead of overwriting with a server version that no longer exists.
  deletedConflictFiles?: string[]
  backupPath?: string
  restoredFolders?: string[]
  ignoredLargeFiles?: string[]
  // Nested repos detected during this sync and excluded on this computer only
  // (.git/info/exclude; never the shared .gitignore)
  excludedNestedRepos?: string[]
  // Files of such a folder that a teammate shared at the same path: this
  // computer's versions were copied to nestedRepoBackupPath before the pull
  nestedRepoBackupFiles?: string[]
  nestedRepoBackupPath?: string
  errorType?: SyncErrorType
  // file_open: files a teammate changed that another app (Excel…) has open here; nothing was replaced
  openFiles?: string[]
  secretDetected?: boolean
  // Agent-execution config paths (.claude/settings.json, .mcp.json, ...) the
  // server refused because only an owner/admin may change them
  protectedFiles?: string[]
  // Protected paths sync put back to the server's version (member's copy in
  // protectedBackupPath)
  restoredProtectedFiles?: string[]
  protectedBackupPath?: string
  // Paths the server refused because the member may not edit their folder
  writeDeniedFiles?: string[]
  // Write-denied paths sync put back to the server's version (member's copy
  // in writeDeniedBackupPath)
  restoredWriteDeniedFiles?: string[]
  writeDeniedBackupPath?: string
  // .personal/ paths the server refused (never shared, for anyone)
  personalFiles?: string[]
  // .personal/ paths sync untracked so the rest could be shared (kept on disk)
  untrackedPersonalFiles?: string[]
  // Files created inside a folder not downloaded on this computer: not
  // shared, moved to outsideCheckoutBackupPath (.backups/<ts>_outside_checkout)
  outsideCheckoutFiles?: string[]
  outsideCheckoutBackupPath?: string
  // Files in a folder named like a private folder: not shared, moved to
  // reservedPathBackupPath (.backups/<ts>_reserved_path)
  reservedPathFiles?: string[]
  reservedPathBackupPath?: string
  // Large files kept on this computer that a teammate shared at the same
  // path: this computer's versions were copied to largeFileBackupPath
  largeFileBackupFiles?: string[]
  largeFileBackupPath?: string
  // On disk when an operation an earlier sync left half-way was cleaned up:
  // copied to recoveryBackupPath (.backups/<ts>_before_recovery)
  recoveredFiles?: string[]
  recoveryBackupPath?: string
  // Private folders deleted because the member may no longer read them (no backup)
  lostPrivateFolders?: string[]
  // Private folders made public; unsynced edits are in madePublicBackupPath
  madePublicFolders?: string[]
  madePublicBackupPath?: string
  // Private folders whose place held something else: moved to movedAsideBackupPath first
  movedAsideFolders?: string[]
  movedAsideBackupPath?: string
  // One entry per readable private folder this sync handled
  privateFolders?: Array<{ path: string; success: boolean; setAside?: boolean; backupPath?: string }>
}

export interface GitPreviewResult {
  success: boolean
  hasChanges: boolean
  changes: { added: string[]; modified: string[]; deleted: string[] }
  totalCount: number
  error?: string
}

export interface GitFileDiffResult {
  success: boolean
  diff: string
  isNewFile?: boolean
  isDeletedFile?: boolean
  error?: string
}

export interface GitCommitFileDiffResult {
  success: boolean
  diff: string
  error?: string
}

export interface GitListFilesResult {
  success: boolean
  files: string[]
  truncated?: boolean
  error?: string
}

// Fixed string, A–Z case-insensitive; ≤20 matches per file, ≤500 in all
// (`truncated`); `text` is cut around the match, `column` = its start.
export interface GitGrepResult {
  success: boolean
  results: Array<{ file: string; line: number; text: string; column?: number }>
  truncated?: boolean
  timedOut?: boolean
  /** A newer search from this window replaced this one. */
  cancelled?: boolean
  error?: string
}

export interface GitLogResult {
  success: boolean
  commits: Array<{
    hash: string
    hashShort: string
    message: string
    author: string
    date: string
  }>
  error?: string
}

/** electron/sync/company-folder.ts (CompanyFolderDecision) */
export type CompanyFolderDecisionView =
  | { action: 'firstSetup' | 'existingClone' | 'uploadExisting' }
  | { action: 'refuse'; reason: 'otherRemote' | 'unrelatedRepo' | 'notEmpty' | 'notKnown'; message: string }

export interface InspectCompanyFolderResult {
  success: boolean
  decision?: CompanyFolderDecisionView
  error?: string
}

/** Bytes arriving in .git/objects/pack while a download runs. */
export interface DownloadProgress { repoPath: string; receivedBytes: number }

export interface SparseExclusionsResult { success: boolean; excluded: string[]; error?: string }
export interface SparseSetExclusionsResult { success: boolean; enabled?: boolean; excluded?: string[]; error?: string; offline?: boolean }
export interface SparseUncommittedChangesResult { success: boolean; files: string[]; error?: string }

/** git:folderSizes — one level of the folder tree with sizes (electron/sync/folder-sizes.ts). */
export type FolderSizesResponse =
  | {
      success: true
      path: string
      size: number | null
      folders: Array<{ name: string; path: string; size: number | null; files: number | null; hasChildren: boolean; private?: boolean }>
      measured: Record<string, number | null>
      offline: boolean
    }
  | { success: false; error: string }

export interface GitBinaryStatus { bundled: boolean; binary: string }

export interface BackupInfo {
  id: string
  timestamp: string
  reason: string
  files: string[]
  path: string
}

export interface BackupListResult {
  success: boolean
  backups: BackupInfo[]
  error?: string
}

export interface BackupRestoreResult {
  success: boolean
  message?: string
  error?: string
  /** The backup folder holding what was there before the restore (none when nothing was there). */
  keptPath?: string
}

export interface ToolInfo {
  name: string
  displayName: string
  path: string
  hasPackageJson: boolean
  startCommand?: string
}

export interface SkillInfo {
  id: string
  name: string
  description: string
  departmentId: string
  skillPath: FullPath
  group?: string
  isPrivate?: boolean
  isNurturing?: boolean
  /** A company without the shared folder: delivered by the company, or the member's own beside a delivered one. */
  shelf?: SkillShelfMark
  /** A company without the shared folder: may the member publish this Skill to the company (the server's answer; it still decides)? */
  shelfPublish?: boolean
  /** A company without the shared folder: is 「会社に出してほしいと頼む」 offered, and the member's latest request for it. */
  shelfRequest?: SkillShelfRequestInfo
  /** A company without the shared folder: a copy 「会社の版に戻す」 kept of this Skill is there (「控えを開く」). */
  shelfBackup?: boolean
  files: {
    skillMd: FullPath
    rules?: FullPath[]
    references?: FullPath[]
    scripts?: FullPath[]
    tools?: ToolInfo[]
  }
}

export interface SkillsResult {
  success: boolean
  skills: SkillInfo[]
  /** A company without the shared folder: delivered rule files not placed (the member has a file of that name). */
  ruleClashes?: string[]
  error?: string
}


export interface ClaudeCodeStatus {
  available: boolean
  authenticated: boolean
  cliPath: string | null
  version: string | null
  error: string | null
  checkedAt: number
  /** What the CLI's own `auth status` says (claude-sign-in.ts); absent when not installed. */
  signIn?: ClaudeSignIn
  /** The CLI is new enough for the app to start its sign-in. */
  signInSupported?: boolean
  /** Windows, and no sign of Git for Windows, which Claude Code runs its commands with (claude-cli.ts). Absent: there, or not needed. */
  gitMissing?: true
}

export interface ServerUrlValidation { valid: boolean; error?: string; serverName?: string; version?: string }

export interface ToolApprovalRequest {
  toolUseId: string
  toolName: string
  toolInput: Record<string, unknown>
  appSessionId?: string
  reason?: string
}

export type PrivateFoldersFailure = { success: false; offline: boolean; error: string }

export interface ChatServerInfo { port: number; authToken: string }

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

/** renderer → main: ipcRenderer.invoke(channel, ...args) answers `result`. */
export interface IpcInvokeChannels {
  // Voice input (electron/voice-input.ts)
  'voice:capabilities': { args: []; result: VoiceCapabilities }
  'voice:devices': { args: []; result: VoiceDeviceList }
  'voice:start': { args: [requestId: string, deviceId?: string]; result: void }
  'voice:stop': { args: [requestId: string]; result: void }
  'voice:cancel': { args: [requestId: string]; result: void }
  'voice:getPrompt': { args: []; result: VoicePromptSettings }
  'voice:setPrompt': { args: [instructions: string]; result: VoicePromptSettings }
  'voice:resetPrompt': { args: []; result: VoicePromptSettings }

  // Authentication and the server's API (the session stays in the main process)
  'auth:signUp': { args: [email: string, password: string, name?: string]; result: AuthResult }
  // server: the address the screen showed; main signs in only when it is still this computer's server.
  'auth:signIn': { args: [email: string, password: string, server: string]; result: AuthResult }
  // The same person again, over the screen, after the server ended their sign-in; another person's is refused.
  'auth:signInAgain': { args: [email: string, password: string, server: string]; result: AuthResult }
  /** Has the server ended this computer's sign-in (a window that loaded after `auth:ended`)? */
  'auth:isEnded': { args: []; result: boolean }
  'auth:signOut': { args: []; result: SimpleResult }
  'auth:getSession': { args: []; result: SessionResult }
  'api:getCompanies': { args: []; result: CompaniesResult }
  'api:createCompany': { args: [name: string]; result: CompanyResult }
  'api:getDepartments': { args: [companyId: string]; result: DepartmentsResult }

  // File system (every path is checked against the allowed roots)
  'dialog:selectDirectory': { args: []; result: FullPath | null }
  'fs:registerAllowedRoot': { args: [path: string]; result: { success: boolean } }
  /** A remembered company folder opened again: the signed-in account's company, and that company's folder only. */
  /** `notKnown`: git could not say whose folder it is (busy, not started): it is not known to be gone or another's. */
  'fs:openCompanyFolder': { args: [companyId: string, folder: string]; result: { success: boolean; error?: string; notKnown?: boolean } }
  'fs:readDirectory': { args: [path: string]; result: DirectoryEntry[] }
  'fs:readDirectoryTree': { args: [path: string, maxDepth: number]; result: DirectoryTreeNode[] }
  'fs:readFile': { args: [path: string]; result: FileText }
  'fs:readFileBinary': { args: [path: string]; result: ArrayBuffer | null }
  /**
   * 「ほかのアプリで開く」 for a video the editor cannot play (files-and-editor.md "Videos"): a `.mp4` /
   * `.mov` regular file inside the allowed roots, handed to the OS's own app; nothing else.
   */
  'fs:openVideo': { args: [path: string]; result: SimpleResult }
  'fs:openDocument': { args: [path: string]; result: SimpleResult }
  /** A Word or Excel file of the company folder drawn to be read (features/document-preview); nothing is written. */
  'preview:open': { args: [path: string]; result: DocumentPreviewResult }
  /**
   * The HTML viewer (doc-frame.md): a view of its own showing the document, on the document session,
   * with a grant for the document's folder; the renderer gets only the view's id. Main window only.
   */
  'docView:open': { args: [filePath: string, companyId?: string]; result: DocViewOpenResult }
  /**
   * The view closes; its grant is revoked. `keepPlace` (the member left it for 中身): main keeps where
   * its document was scrolled and puts it back on its next open in this window (never sent here).
   */
  'docView:close': { args: [viewId: number, keepPlace?: boolean]; result: void }
  /** Place the view over the tab's content area (CSS px of the app page) and show it; null hides and mutes it. */
  'docView:setBounds': { args: [viewId: number, bounds: DocViewBounds | null]; result: void }
  /** The document's own zoom factor (kept within `DOC_ZOOM_STEPS`). */
  'docView:setZoom': { args: [viewId: number, factor: number]; result: void }
  /** Load the document again (its file changed on disk). */
  'docView:reload': { args: [viewId: number]; result: void }
  /**
   * Reviewing the document (doc-frame.md "Review in the document view"): whether the view reports the
   * member's selections, and the comments' marks it draws (quoted text only); null: neither.
   */
  'docView:review': { args: [viewId: number, review: DocViewReview | null]; result: void }
  /** Scroll to the review's `index`-th mark and make it flash: shown, there but hidden now, or not there. */
  'docView:findQuote': { args: [viewId: number, index: number]; result: DocQuoteFound }
  /**
   * Open the view's `index`-th Google Drive video (as `driveVideos` counted them) in the member's browser:
   * main opens Drive's own page for the id it read from the document; nothing is loaded into the view.
   */
  'docView:openDriveVideo': { args: [viewId: number, index: number]; result: void }
  /** ACB's own player over the document plays its index-th Drive video (doc-frame.md "ACB's player over Drive embeds (plan 4)"). */
  'docView:playDriveVideo': { args: [viewId: number, index: number]; result: void }
  /** ACB's own player over the document plays the Drive link the member pressed (`videoLink` of the link event). */
  'docView:playLinkedVideo': { args: [viewId: number, videoLink: number]; result: void }
  /**
   * The user manual (files-and-editor.md "The user manual"): its page (and heading) in a document view
   * of its own, from this computer's copy of the server's manual (refreshed first when the server
   * answers). Then placed, zoomed and closed as any document view. Main window only.
   */
  'manual:open': { args: [pageId: string, anchor: string | null]; result: ManualOpenResult }
  /** Write the manual (pages and pictures) to a new folder the member chooses in a save dialog. Main window only. */
  'manual:export': { args: []; result: ManualExportResult }
  'fs:writeFile': { args: [path: string, content: string]; result: boolean }
  'fs:createFile': { args: [path: string, content: string]; result: FileOpResult }
  'editor:backupBeforeOverwrite': { args: [rootPath: string, filePath: string]; result: EditorBackupResult }
  /**
   * Keep a tab's unsaved edits of `filePath` (the text given) before they are dropped:
   * ［届いた版を採用］ (`editor_edits`, also when `reason` is left out) or ［保存せずに進む］ (`editor_left_unsaved`).
   */
  'editor:backupEdits': { args: [rootPath: string, filePath: string, content: string, reason?: EditorEditsReason]; result: EditorBackupResult }
  /**
   * Keep an image pasted or dropped into the Markdown document `documentPath` beside it
   * (`images/<date-time>.<kind>`, never replacing a file; client/shared/document-images.ts). Main
   * names and places it and decides the kind from the bytes; the answer is the address to write.
   */
  'editor:saveImage': { args: [documentPath: string, bytes: ArrayBuffer]; result: DocumentImageResult }
  'fs:createDirectory': { args: [path: string]; result: boolean }
  'fs:exists': { args: [path: string]; result: boolean }
  'fs:delete': { args: [path: string]; result: FileOpResult }
  'fs:rename': { args: [oldPath: string, newPath: string]; result: FileOpResult & { newPath?: FullPath } }
  'fs:move': { args: [sourcePath: string, destPath: string]; result: FileOpResult }
  /**
   * A Finder drop, copied in (the original is never touched): main checks the destination like any
   * write and the source against the drop rule (`client/shared/file-drop.ts`: type, 20 MB, a video 100 MB).
   */
  'fs:copyFromExternal': { args: [sourcePath: string, destPath: string]; result: FileOpResult }
  'fs:copy': { args: [sourcePath: string, destPath: string]; result: FileOpResult }
  'fs:stat': { args: [path: string]; result: { success: boolean; data?: FileStats } }
  'fs:watch': { args: [rootPath: string]; result: SimpleResult }
  'fs:unwatch': { args: [rootPath: string]; result: SimpleResult }

  // Git
  'git:sync': { args: [repoPath: string, companyId: string, commitMessage: string]; result: GitResult }
  'git:autoSync': { args: [repoPath: string, companyId: string, mode: AutoSyncMode, state: AutoSyncRendererState]; result: AutoSyncResult<GitResult> }
  'writeAccess:get': { args: [companyId: string, refresh?: boolean]; result: WriteAccess | null }
  'privateFolders:mine': { args: [companyId: string]; result: { success: true; folders: MyPrivateFolder[] } | PrivateFoldersFailure }
  'privateFolders:createContext': { args: [companyId: string, parentPath: string]; result: { success: true; context: PrivateFolderCreateContext } | PrivateFoldersFailure }
  'privateFolders:create': { args: [companyId: string, input: CreatePrivateFolderRequest]; result: CreatePrivateFolderResult }
  'privateFolders:members': { args: [companyId: string, scopeId: string]; result: PrivateFolderMembersResult }
  'privateFolders:setMembers': { args: [companyId: string, scopeId: string, input: SetPrivateFolderMembersRequest]; result: PrivateFolderMembersResult }
  // The member's own API keys (「自分の鍵」): the value goes in once, never comes back.
  'brokerKeys:list': { args: [companyId: string]; result: OwnKeysResult }
  'brokerKeys:save': { args: [companyId: string, service: string, secret: string, displayName?: string]; result: OwnKeysResult }
  'brokerKeys:delete': { args: [companyId: string, service: string]; result: OwnKeysResult }
  /** Moves a built-in service's key from the company folder's .env to the server (removed locally only after the server kept it). */
  'brokerKeys:moveFromEnv': { args: [companyId: string, rootPath: string, name: string]; result: OwnKeyMoveResult }
  // The Google connection (「Google で許可」): the app holds no token; the sign-in URL stays in main.
  'google:status': { args: [companyId: string]; result: GoogleStatusResult }
  /** Opens Google's sign-in page in the system browser (the URL never comes back). */
  'google:connect': { args: [companyId: string, features: GoogleFeature[]]; result: GoogleConnectResult }
  /** 「許可をやめる」 (revoked at Google too). */
  'google:disconnect': { args: [companyId: string]; result: GoogleStatusResult }
  // The chat card of an outside system's write (a connector's): the person's own actions, with their session.
  /** 「変更前の値を書き戻す」 (a person's action; the consultation is informational provenance). */
  'pluginOperations:undo': { args: [companyId: string, pluginId: string, operationId: string, conversationId?: string]; result: PluginOperationResult }
  'pluginOperations:reconcile': { args: [companyId: string, pluginId: string, operationId: string]; result: PluginOperationResult }
  // The chat's approval card (承認のお願い): read and act with the member's session (no AI route approves).
  'approvals:get': { args: [companyId: string, approvalId: string]; result: ApprovalResult }
  /** 「承認」: the reason and the hash of the content the card shows. */
  'approvals:approve': { args: [companyId: string, approvalId: string, hash: string, reason: string, join: string | null]; result: ApprovalResult }
  'approvals:sendBack': { args: [companyId: string, approvalId: string, reason: string]; result: ApprovalResult }
  'approvals:withdraw': { args: [companyId: string, approvalId: string]; result: ApprovalResult }
  /** 「これと同じ…です（作らない）」: a create is the same as this existing record (and, when asked, the meeting belongs to it). */
  'approvals:sameAs': { args: [companyId: string, approvalId: string, recordId: string, linkMeeting: boolean]; result: ApprovalResult }
  // 「OK を省く」: the card after an OK and the list 「OK を省いている決まり」, with the session (never the AI's).
  'okWaivers:list': { args: [companyId: string]; result: OkWaiverListResult }
  'okWaivers:grant': { args: [companyId: string, input: OkWaiverGrantInput]; result: OkWaiverActResult }
  'okWaivers:decline': { args: [companyId: string, type: string, rule: string]; result: OkWaiverActResult }
  'okWaivers:end': { args: [companyId: string, waiverId: string]; result: OkWaiverActResult }
  'okWaivers:stopAll': { args: [companyId: string]; result: OkWaiverActResult }
  // Settings → 「不在と代わりの人」: the member's own absences, read and changed with their session.
  /** The member's view (absences, whom they cover today) and the company's members for the picker. */
  'absences:get': { args: [companyId: string]; result: AbsencesResult }
  'absences:add': { args: [companyId: string, input: AbsenceAddInput]; result: AbsenceAddResult }
  'absences:remove': { args: [companyId: string, absenceId: string]; result: AbsenceRemoveResult }
  // Settings → 「自動の仕事」: the scheduled jobs the member is responsible for, with their session (jobs.md).
  /** The member's jobs: what waits for their 「受け取る」 and whether they run it. */
  'jobs:mine': { args: [companyId: string]; result: MyJobsResult }
  /** The member's scheduled jobs' occurrences this app can run now (B PR 5a-2, jobs.md); main remembers them for the claim. Main window only. */
  'aiTurns:jobTurns': { args: [companyId: string]; result: QueuedJobTurn[] }
  'aiTurns:jobContinuable': { args: [companyId: string]; result: Array<{ jobId: string; occurrenceId: string }> }
  'aiTurns:jobHandOver': { args: [companyId: string, occurrenceId: string]; result: { ok: true } | { ok: false; reason: string } }
  'aiTurns:outsideWorkTurns': { args: [companyId: string]; result: QueuedOutsideWork[] }
  /** Accept the version shown (its fingerprint: the server refuses another). */
  'jobs:accept': { args: [companyId: string, jobId: string, version: number, fingerprint: string]; result: JobActionResult }
  'jobs:pause': { args: [companyId: string, jobId: string]; result: JobActionResult }
  'jobs:resume': { args: [companyId: string, jobId: string]; result: JobActionResult }
  /** Stage 4a ①: the member's open やること they may watch next (searched by name), for a stopped event job. */
  'jobs:watchChoices': { args: [companyId: string, text: string]; result: WatchChoicesResult }
  /** Stage 4a ①: watch this やること next (the member's own press: a new version they approve and accept at once). */
  'jobs:rewatch': { args: [companyId: string, jobId: string, version: number, recordId: string]; result: JobActionResult }
  /** Stage 4b-2 (D11): the event occurrences this PC's AI ran for the member, with what their rights let them press. */
  'jobs:occurrences': { args: [companyId: string]; result: MyJobOccurrencesResult }
  'jobs:outsideWorks': { args: [companyId: string]; result: MyOutsideWorksResult }
  'jobs:closeOutsideWork': { args: [companyId: string, workId: string]; result: JobActionResult }
  /** 「もう一度」 on one of them (the server decides). */
  'jobs:retryOccurrence': { args: [companyId: string, jobId: string, occurrenceId: string]; result: JobActionResult }
  /** 「後始末」: whether its run's outside operation was made (never starts it again). */
  'jobs:reconcileOccurrence': { args: [companyId: string, jobId: string, occurrenceId: string, key: string, done: boolean, seen?: string]; result: JobActionResult }
  'jobs:feedback': { args: [companyId: string, occurrenceId: string, kind: string]; result: JobFeedbackResult }
  // Member proposals (jobs.md "Member proposals" "The app (PR C)"): the chat card and 「自動の仕事」, with the member's session only.
  /** The candidate the card shows (and its proposal once submitted); null: gone or withheld. */
  'jobProposals:candidate': { args: [companyId: string, candidateId: string]; result: JobCandidateResult }
  /** 「これで管理者に出す」: the member's own press, with the candidate and the fingerprint shown. No AI path reaches it. */
  'jobProposals:submit': { args: [companyId: string, candidateId: string, fingerprint: string]; result: JobProposalResult }
  /** The member's proposals with their states. */
  'jobProposals:mine': { args: [companyId: string]; result: MyJobProposalsResult }
  /** 「取り下げる」 while it waits. */
  'jobProposals:withdraw': { args: [companyId: string, proposalId: string]; result: JobProposalResult }
  /** 「やめる」: the candidate not submitted yet is discarded on the server (the member's own press). */
  'jobProposals:discard': { args: [companyId: string, candidateId: string]; result: JobCandidateDiscardResult }
  'jobProposals:revise': { args: [companyId: string, candidateId: string, fingerprint: string, input: JobCandidateInput]; result: JobCandidateReviseResult }
  /** 「見張りを足す」 (4b-4 PR6b): the department Skills the member reads, with whether each can run a set watch. */
  'jobProposals:setWatchSkills': { args: [companyId: string]; result: SetWatchSkillsResult }
  /** 「見張りを足す」: a set watch's candidate from the member's choices (the server builds the rest), shown before 「管理者に出す」. */
  'jobProposals:createSetWatch': { args: [companyId: string, choice: SetWatchChoice]; result: SetWatchCandidateResult }
  // 「任せた仕事」 (shared/core/works.ts): the 「任せる案」 card's ［任せる］, the member's own press with their session only.
  /** What the card may offer now, and the work it already made (`GET /me/work-start`). */
  'works:start': { args: [companyId: string, kind: string, ref: string]; result: WorkStartResult }
  /** ［やめる］ after a press whose answer never came: the work it made, or the server's word that there is none. */
  'works:withdraw': { args: [companyId: string, input: unknown]; result: WorkWithdrawResult }
  /** ［止める］ / ［クラウドで始める］ on the work the card made: the member's own press. */
  'works:act': { args: [companyId: string, workId: string, act: WorkAct, version: number]; result: WorkCreateResult }
  /** Makes the one 任せた仕事 from the card as shown and the place chosen (`POST /me/works`, handed over at once). */
  'works:create': { args: [companyId: string, input: unknown]; result: WorkCreateResult }
  // 「AI から自動の仕事を提案してもらう」 (jobs.md "Asking after repeats (PR D)"): this PC's own setting per member and company.
  /** Whether the AI may ask once, after the same Skill was used on 3 days, to make it a time job. */
  'jobRepeatAsks:get': { args: [companyId: string]; result: JobRepeatAskSetting }
  /** Turn it on / off (off: nothing is counted or asked). */
  'jobRepeatAsks:set': { args: [companyId: string, on: boolean]; result: JobRepeatAskSetting }
  // AI に任せること → 「受信を読む」「AI が自動で進める」: the member's own switches, with their session.
  /** The member's switches (+ the company's 使ってよいか / 初めの値). */
  'workSwitches:get': { args: [companyId: string]; result: WorkSwitchesResult }
  /** Turn one on / off (a switch the company does not allow cannot be turned on: `WORK_SWITCH_COMPANY_OFF`). */
  'workSwitches:set': { args: [companyId: string, which: WorkSwitch, on: boolean]; result: WorkSwitchesResult }
  // 「画面に出す物」: the member's own record switches, with their session (an older server: `unsupported`).
  'recordSwitches:get': { args: [companyId: string]; result: RecordSwitchesResult }
  'recordSwitches:set': { args: [companyId: string, which: RecordSwitch, value: RecordSwitchValue]; result: RecordSwitchesResult }
  // 見られる人 for the lists: the phrase per record id / company path, with the member's session.
  'viewers:get': { args: [companyId: string, query: ViewersQuery]; result: ViewersResult }
  'viewers:canOpen': { args: [companyId: string, companyPath: string, userIds: string[]]; result: CanOpenResult }
  /** 「もう一度作る」 for a create the outside system did not show (a person only); without `confirm` the server answers its warning. */
  'pluginOperations:recreate': { args: [companyId: string, pluginId: string, operationId: string, confirm: boolean, conversationId?: string]; result: PluginOperationResult }
  // 「今日の予定」 (calendar.md): the member's own meetings today, read by the server now (nothing stored).
  /** Not being able to read the calendar is an empty list with a reason (`data.reason`), not a failure. */
  'calendar:today': { args: [companyId: string, options?: CalendarTodayOptions]; result: CalendarTodayResult }
  // A consultation's proposed event (calendar-entry.ts): only the member's press on the card puts it (their session).
  'calendar:checkEntry': { args: [companyId: string, entryId: string, entry: CalendarEntry]; result: CalendarEntryAnswer<CalendarEntryCheck> }
  'calendar:putEntry': { args: [companyId: string, entryId: string, entry: CalendarEntry]; result: CalendarEntryAnswer<CalendarEntryWrite> }
  'calendar:removeEntry': { args: [companyId: string, entryId: string]; result: CalendarEntryAnswer<CalendarEntryWrite> }
  // The task list (tasks.ts): read and changed with the member's session in main; the server decides who may.
  'tasks:list': { args: [companyId: string, options?: TaskListOptions]; result: TaskListResult }
  /** The folded 「アーカイブ」: archived tasks, newest first, 20 per call from `cursor` (start: 0 / 0). */
  'tasks:archived': { args: [companyId: string, cursor: ArchiveCursor]; result: ArchivedTasksResult }
  /** The list's one line: a task of the member's own (only they see it). */
  'tasks:create': { args: [companyId: string, input: TaskCreateInput]; result: TaskWriteResult }
  'tasks:act': { args: [companyId: string, recordId: string, input: TaskActInput]; result: TaskWriteResult }
  /** One task's card: what the AI prepared, what the member can do, 経緯, its runs waiting for a person. */
  'tasks:card': { args: [companyId: string, recordId: string]; result: TaskCardResult }
  /** The unfinished まとまり the member reads (for 「どのまとまりの会議ですか？」). */
  'tasks:bundles': { args: [companyId: string, text?: string]; result: BundleChoicesResult }
  /** The AI's proposals (案) from a meeting, proposed and put away (records.md "Task version 11"). */
  'tasks:proposals': { args: [companyId: string, meetingId: string]; result: TaskProposalsResult }
  'tasks:bundleKinds': { args: [companyId: string]; result: BundleKindsAnswer }
  /** A company file or folder linked to a task (`companyPath`: inside the company folder, e.g. `営業/見積.xlsx`). */
  'tasks:linkFile': { args: [companyId: string, recordId: string, companyPath: string, expectedVersion: number]; result: TaskWriteResult }
  'tasks:unlinkFile': { args: [companyId: string, recordId: string, companyPath: string, expectedVersion: number]; result: TaskWriteResult }
  /** A Drive file (every company) or a file of the member's PC (without the shared folder) taken off a task. */
  'tasks:unlinkTarget': { args: [companyId: string, recordId: string, target: TypedFileTarget, expectedVersion: number]; result: TaskWriteResult }
  /**
   * 「Google Drive のファイルをつなぐ」: Google Picker, then each picked file linked to the task.
   * `options` (optional, added 2026-11-09): `chosen` = files from `tasks:driveChoices`, linked without the
   * Picker; `fileIds` = a pasted / dropped Drive link's files, shown first in the Picker.
   */
  'tasks:linkDriveFiles': { args: [companyId: string, recordId: string, expectedVersion: number, options?: TaskDriveLinkOptions]; result: TaskDriveLinkResult }
  /** The member's own Drive files to offer before the Picker (their live picks and their AI's puts), newest first. */
  'tasks:driveChoices': { args: [companyId: string]; result: TaskDriveChoice[] }
  /** 「もう一度」 on a run held for a person. */
  /** 「部署に出す」: an owner-only task shown to a department folder's readers (never undone). */
  'tasks:share': { args: [companyId: string, recordId: string, folder: string, expectedVersion: number]; result: TaskWriteResult }
  'tasks:shareCompany': { args: [companyId: string, recordId: string, expectedVersion: number]; result: TaskWriteResult }
  'tasks:shareToBundle': { args: [companyId: string, recordId: string, expectedVersion: number]; result: TaskWriteResult }
  /** 「非公開にする」: a public 案件・プロジェクト into its own new private folder (records.md "Making a 案件・プロジェクト private"). */
  'tasks:makeBundlePrivate': { args: [companyId: string, recordId: string, folder: string, expectedVersion: number]; result: TaskWriteResult }
  /** …asked again right before the private folder is made (nothing is made when it would be refused). */
  'tasks:makeBundlePrivatePlan': { args: [companyId: string, recordId: string]; result: MakePrivatePlanResult }
  /** Tags in use that fit a title (AI through the company's key, else local matching); only suggestions. */
  'tasks:suggestTags': { args: [companyId: string, title: string, tagsInUse: string[]]; result: TagSuggestions }
  'tasks:retryRun': { args: [companyId: string, runId: string]; result: TaskWriteResult }
  'tasks:preparedSet': { args: [companyId: string, recordId: string]; result: PreparedSetResult }
  'tasks:pressPreparedSet': { args: [companyId: string, runId: string, input: PreparedPressInput]; result: PreparedPressResult }
  /** What the member found in the outside system about an operation whose result was unknown. */
  'tasks:reconcile': { args: [companyId: string, runId: string, key: string, done: boolean, seen?: string]; result: TaskWriteResult }
  /** 「取り消す」 right after the member's own action: the ledger's undo of that version (the server checks the actor and later changes). */
  /** A link between records set later (a `one` link such as bundle is replaced) or taken off; the server decides. */
  /** 「新しい〇〇にする」: a new 案件・プロジェクト of the department's kind, the member its 責任者 (the server decides). */
  'tasks:createBundle': { args: [companyId: string, input: BundleCreateInput]; result: TaskWriteResult }
  'tasks:linkRecord': { args: [companyId: string, recordId: string, input: RecordLinkInput]; result: TaskWriteResult }
  'tasks:unlinkRecord': { args: [companyId: string, recordId: string, input: RecordLinkInput]; result: TaskWriteResult }
  'tasks:undo': { args: [companyId: string, recordId: string, version: number, expectedVersion: number]; result: TaskWriteResult }
  /** Something dropped on a record's 「つながっているもの」 or list row (a record, a file, a folder) linked to it; `link` answers a choice. */
  'tasks:dropLink': { args: [companyId: string, targetId: string, dropped: DroppedThing, link?: string]; result: DropLinkResult }
  // 「議事録が届きました」 (minutes): checked with the member's session in main; the app never holds minutes text.
  /** The company the member works in now (null: none); starts the 10-minute check while Google may read minutes. */
  'minutes:watch': { args: [companyId: string | null]; result: void }
  /** 「議事録を確かめる」. */
  'minutes:check': { args: [companyId: string]; result: MinutesActionResult }
  'minutes:notices': { args: [companyId: string]; result: MinutesNoticesResult }
  /** 「今は読まない」. */
  'minutes:skip': { args: [companyId: string, minutesId: string]; result: MinutesActionResult }
  /** 「どの案件の議事録ですか？」: link the chosen deal (nothing is written to the outside system). */
  'minutes:linkBundle': { args: [companyId: string, minutesId: string, bundleId: string, opts?: LinkBundleOptions]; result: MinutesActionResult }
  /** 「まとまりはない（社内の会議など）」: the question closed for good (the person's choice, no AI turn). */
  'minutes:noBundle': { args: [companyId: string, minutesId: string]; result: MinutesActionResult }
  /** The meeting card's question: may a まとまり be chosen, was 「まとまりはない」 chosen. */
  'minutes:bundleQuestion': { args: [companyId: string, minutesId: string]; result: MeetingBundleQuestionResult }
  // Meetings for their attendees (minutes.md): the task list's 「議事録が届きました」 and the meeting card.
  /** The member's meetings of the last 3 days (`available` false: an older server, no banner). */
  'minutes:arrivals': { args: [companyId: string]; result: MeetingArrivalsResult }
  /** One meeting for its card: where its reading stands and, once read, its summary and decisions. */
  'minutes:meeting': { args: [companyId: string, meetingId: string]; result: MeetingCardStateResult }
  /** ［AI に読ませる］: the AI's turn on this member's PC. */
  'minutes:requestReading': { args: [companyId: string, meetingId: string, expectedVersion: number]; result: MeetingPressResult }
  /** ［読まない］ (取り消す: tasks:undo of that entry). */
  'minutes:skipReading': { args: [companyId: string, meetingId: string, expectedVersion: number]; result: MeetingPressResult }
  /** 「この定例は次から自動で読む」 (true) / 「次から自動で読まない」 (false): the member's own choice. */
  'minutes:autoSeries': { args: [companyId: string, meetingId: string, auto: boolean | null]; result: MinutesActionResult }
  'minutes:autoRead': { args: [companyId: string]; result: MeetingAutoReadResult }
  'minutes:setAutoRead': { args: [companyId: string, mode: MeetingAutoReadMode]; result: MeetingAutoReadResult }
  /** ［招待する］: members — and groups / departments (`sets`) — added to a members-only record's list (never undone). */
  'minutes:invite': { args: [companyId: string, recordId: string, memberIds: string[], expectedVersion: number, sets?: InviteSet[]]; result: MeetingInviteResult }
  /** What ［招待する］ may offer besides people, and the groups / departments on the list now. */
  'minutes:inviteChoices': { args: [companyId: string, recordId: string]; result: MeetingInviteChoicesResult }
  /** 「会議で分かったこと」 of a read meeting: what this member is shown (null: nothing). */
  'minutes:findings': { args: [companyId: string, meetingId: string]; result: MeetingFindingsResult }
  /** Whether what follows a read meeting has not begun; `start`: begin it (［もう一度］; the server begins it once). */
  'minutes:after': { args: [companyId: string, meetingId: string, start: boolean]; result: MeetingAfterResult }
  /** Hiding one or all (`finding`: an id or 'all') from the meeting's people, and putting back what the member hid; answers the list after. */
  'minutes:pressFindings': { args: [companyId: string, meetingId: string, press: MeetingFindingsPressKind, version: string, finding: string]; result: MeetingFindingsResult }
  // 「AI の番」 run automatically in the main window (ai-turns.md): main claims and settles, never runs the AI.
  'aiTurns:settings': { args: [companyId: string]; result: AutoTurnSettings }
  /** The company's stop policy is confirmed by the server recently: without it no AI turn starts by itself (agent-stop.md). */
  'aiTurns:stopConfirmed': { args: [companyId: string]; result: boolean }
  /** Take the record's AI turn for this hidden consultation (its first AI action at this version; one PC wins). `siteWindows`: the sites whose open window the member pressed to let this run use. */
  'aiTurns:claim': { args: [companyId: string, recordId: string, expectedVersion: number, conversationId: string, companyRoot?: string, correction?: { words: string; run: string | null }, siteWindows?: string[]]; result: AiTurnClaimResult }
  /** ［直すのをやめる］: `key` is the ask's `fix:<run id>`, `runId` the open correction as the card read it (null: none yet). */
  'aiTurns:stopCorrection': { args: [companyId: string, key: string, runId: string | null]; result: StopCorrectionResult }
  /** After the automatic turn: done / failed / still in progress → put back to 「AI の番」. */
  'aiTurns:settle': { args: [companyId: string, recordId: string]; result: AiTurnSettleResult }
  /** 「もう一度」: give the record's execution run the server holds for a person back to the AI (S10b). */
  'aiTurns:retry': { args: [companyId: string, recordId: string]; result: { ok: boolean } }
  // The title bar's 「あなたの番」 and bell (notifications.md): read with the member's session in main.
  /** The company on screen (null: none); starts the 5-minute check. */
  'notifications:watch': { args: [companyId: string | null]; result: void }
  'notifications:state': { args: [companyId: string]; result: NoticesState }
  /** Read the company on screen again now and answer that look (the inbox learnt that what it shows is older than the server's). */
  'notifications:refresh': { args: [companyId: string]; result: NoticesState }
  'notifications:markRead': { args: [companyId: string, ids: string[] | 'all']; result: NoticesActionResult }
  'notifications:settings': { args: [companyId: string]; result: { success: true; kinds: Record<string, boolean> } | { success: false; error: string } }
  'notifications:setSetting': { args: [companyId: string, kind: string, on: boolean]; result: NoticesActionResult }
  // 「知らせる案」's ［知らせる］ (nudge-proposals.ts, notifications.md "A colleague's nudge"): the member's own press, session only.
  'notifications:nudge': { args: [companyId: string, recordId: string, to: string]; result: NudgeOutcome }
  // What the app shows of records (record-views.ts), read with the session in main.
  'recordViews:search': { args: [companyId: string, text: string]; result: RecordListResult }
  'recordViews:find': { args: [companyId: string, text: string, today: string]; result: FindResult }
  'recordViews:findHome': { args: [companyId: string, today: string, from: string, to: string]; result: FindHomeResult }
  'recordViews:card': { args: [companyId: string, recordId: string]; result: RecordCardResult }
  /** companyPath: the file's path inside the company folder (`営業部/見積.md`), not a local path. */
  'recordViews:forFile': { args: [companyId: string, companyPath: string]; result: RecordListResult }
  /** The やること / 案件 of the member's AI consultations (topic record ids); unreadable → null. */
  'recordViews:topics': { args: [companyId: string, recordIds: string[]]; result: ConsultationTopicsResult }
  /** ［状況を見る］: the record's one page on its site looked at in a hidden window, read only (main window only). */
  'seenOnSite:look': { args: [companyId: string, recordId: string, field: string]; result: SeenOutcome }
  /** The member saw the place and pressed: kept once, as shown. */
  'seenOnSite:keep': { args: [companyId: string, id: string]; result: SeenOutcome }
  'recordViews:lineage': { args: [companyId: string, recordId: string]; result: RecordLineage }
  /** 「記録の一覧」: one page of one kind (records-table.ts; the server answers only what the member reads). */
  'recordsTable:page': { args: [companyId: string, query: RecordsTableQuery]; result: RecordsTablePage }
  /** 「会議のあと」 (4b-4 PR6-A, after-meeting.ts): the run's files on this PC and the card's own mark. */
  'afterMeeting:read': { args: [companyId: string, rootPath: string, occurrenceId: string]; result: AfterMeetingRead }
  'afterMeeting:note': { args: [companyId: string, rootPath: string, occurrenceId: string, change: AfterMeetingChange]; result: AfterMeetingNoteResult }
  // The chat's mail card (outbound-mail.md): the person's own actions, with the session in main.
  'outboundMail:get': { args: [companyId: string, messageId: string]; result: OutboundMailResult }
  'outboundMail:recipients': { args: [companyId: string, messageId: string]; result: OutboundMailResult }
  'outboundMail:update': { args: [companyId: string, messageId: string, edit: MailDraftEdit, conversationId?: string]; result: OutboundMailResult }
  'outboundMail:addRecipient': { args: [companyId: string, messageId: string, email: string, name?: string]; result: OutboundMailResult }
  'outboundMail:send': { args: [companyId: string, messageId: string, hash: string, awaitReply?: MailAwaitReply | null, attachmentsShown?: string[] | null, resendReason?: string | null, leaveUnfilled?: boolean, asOfShown?: string[] | null, recipientsShown?: string[] | null, earlierShown?: string | null]; result: OutboundMailResult }

  'outboundMail:openAttachment': { args: [companyId: string, messageId: string, sha256: string]; result: MailAttachmentOpenResult }
  'outboundMail:attachmentPages': { args: [companyId: string, messageId: string, sha256: string]; result: MailAttachmentPagesResult }
  'outboundMail:removeAttachment': { args: [companyId: string, messageId: string, sha256: string, expectedVersion: number]; result: OutboundMailResult }
  'outboundMail:resolve': { args: [companyId: string, messageId: string, sent: boolean]; result: OutboundMailResult }
  'outboundMail:discard': { args: [companyId: string, messageId: string]; result: OutboundMailResult }
  /** A 連絡's card (inbox.md "The message and the reply on the card"): the thread's people, and a reply the member wrote. */
  'outboundMail:replyRecipients': { args: [companyId: string, interactionId: string]; result: OutboundMailResult }
  'outboundMail:createReply': { args: [companyId: string, interactionId: string, reply: MailReplyInput]; result: OutboundMailResult }
  'git:preview': { args: [repoPath: string]; result: GitPreviewResult }
  'git:generateSummary': { args: [repoPath: string]; result: { success: boolean; summary: string | null } }
  'git:revertFile': { args: [repoPath: string, filePath: string, fileStatus: GitFileStatus]; result: SimpleResult }
  'git:fileDiff': { args: [repoPath: string, filePath: string, fileStatus: GitFileStatus]; result: GitFileDiffResult }
  'git:commitFileDiff': { args: [repoPath: string, commitHash: string, filePath: string]; result: GitCommitFileDiffResult }
  // folderPath '' = the whole company (electron/git-search.ts)
  'git:listFiles': { args: [repoPath: string, folderPath: string]; result: GitListFilesResult }
  'git:unsharedLargeFiles': { args: [repoPath: string]; result: { success: boolean; files: string[] } }
  'git:grep': { args: [repoPath: string, query: string, folderPath: string]; result: GitGrepResult }
  // folderPath: a folder or one file (「前の版」); inside a private folder, read from its own repository
  'git:log': { args: [repoPath: string, folderPath: string, limit?: number]; result: GitLogResult }
  'git:setupCompanyRemote': { args: [repoPath: string, companyId: string, selectedPaths?: string[]]; result: GitResult & { refused?: boolean } }
  'git:inspectCompanyFolder': { args: [folder: string, companyId: string]; result: InspectCompanyFolderResult }
  // A member's first time without choices (features/company-setup): 所属 and the default folder
  'companySetup:myDepartments': { args: [companyId: string]; result: { success: boolean; departmentIds?: string[] } }
  /** 所属 and what it decides in place of the department tab (tasks.md "Each member's affiliation"); `unreadable` is never 全社. */
  'companySetup:myAffiliation': { args: [companyId: string]; result: MyAffiliationAnswer }
  'companySetup:defaultParentFolder': { args: []; result: { success: boolean; folder?: FullPath } }
  /** A company without the shared folder: its working folder on this PC (created with the department folders; no git). */
  'companySetup:openWorkingFolder': { args: [folder: string, companyId: string]; result: { success: boolean; error?: string } }
  'git:sparseGetExclusions': { args: [repoPath: string]; result: SparseExclusionsResult }
  'git:sparseSetExclusions': { args: [repoPath: string, excluded: string[]]; result: SparseSetExclusionsResult }
  'git:sparseUncommittedChanges': { args: [repoPath: string, folders: string[]]; result: SparseUncommittedChangesResult }
  'git:folderSizes': { args: [repoPath: string, companyId: string, folder: string, measure: string[]]; result: FolderSizesResponse }
  /** The 「『…』というフォルダ名は使えません」 sentence when a path would write into a private folder the member cannot read (else null). */
  'privateFolders:reservedPathRefusal': { args: [targetPath: string]; result: string | null }
  'git:getBinaryStatus': { args: []; result: GitBinaryStatus }

  // Backups
  'backup:list': { args: [repoPath: string]; result: BackupListResult }
  'backup:restore': { args: [repoPath: string, backupId: string, filePath: string]; result: BackupRestoreResult }
  'backup:openFolder': { args: [backupPath: string]; result: SimpleResult }

  // Environment variables (.env file)
  'env:status': { args: [rootPath: string]; result: EnvStatusResult }
  /** A string sets or replaces that name (empty removes it), null removes it; other names stay. */
  'env:update': { args: [rootPath: string, changes: Record<string, string | null>]; result: SimpleResult }

  // Skills and their tools (web apps)
  'skills:list': { args: [rootPath: string, departmentFolder: string, departmentId: string, departmentName?: string, options?: { force?: boolean }]; result: SkillsResult }
  'skills:publish': { args: [rootPath: string, skillRelativePath: string]; result: FileOpResult }
  'skills:makePrivate': { args: [rootPath: string, skillRelativePath: string]; result: SimpleResult & { code?: 'already_shared' } }
  'skills:toggleNurturing': { args: [skillMdPath: string, makeNurturing: boolean]; result: FileOpResult }
  'skillShelf:publish': { args: [rootPath: string, skillPath: string, expectedVersion: string | null, leaveOutOutputs: boolean]; result: SkillShelfSendResult }
  'skillShelf:editLocally': { args: [rootPath: string, skillPath: string]; result: SimpleResult }
  'skillShelf:restoreCompany': { args: [rootPath: string, skillPath: string]; result: SkillShelfRestoreResult }
  'skillShelf:requestPublish': { args: [rootPath: string, skillPath: string, leaveOutOutputs: boolean]; result: SkillShelfSendResult }
  // 「管理する人に頼む」 (a company with the shared folder; approvals.md "Skills asked to be shared")
  'skillAsk:state': { args: [rootPath: string, skillPath: string]; result: SkillAskState }
  'skillAsk:ask': { args: [rootPath: string, skillPath: string]; result: SkillAskResult }
  'skillAsk:place': { args: [rootPath: string, approvalId: string, hash: string, reason: string]; result: SkillPlaceResult }
  'skillShelf:openBackup': { args: [rootPath: string, skillPath: string]; result: SimpleResult }
  'shell:openExternal': { args: [url: string]; result: SimpleResult }

  // Settings
  'config:getApiKeyStatus': { args: []; result: ApiKeyStatus }
  'config:setApiKey': { args: [apiKey: string]; result: SimpleResult }
  'config:hasApiKey': { args: []; result: boolean }
  'codex:status': { args: []; result: CodexStatus }
  'config:getAuthMode': { args: []; result: AuthMode }
  'config:setAuthMode': { args: [mode: AuthMode]; result: boolean }
  'config:getClaudeCodeStatus': { args: [root?: string]; result: ClaudeCodeStatus }
  'claudeSignIn:start': { args: [root?: string]; result: ClaudeSignInResult }
  'claudeSignIn:cancel': { args: []; result: boolean }
  'claudeSignIn:openPage': { args: []; result: boolean }
  'config:getPermissionMode': { args: []; result: PermissionMode }
  'config:setPermissionMode': { args: [mode: PermissionMode]; result: boolean }
  // The helper jobs' model (「裏で働くAIのモデル」), this computer only
  'config:getHelperModel': { args: []; result: ClaudeModelId }
  'config:setHelperModel': { args: [model: ClaudeModelId]; result: boolean }
  'config:getServerUrl': { args: []; result: string | null }
  // Main checks the address and asks the member in its own dialog before it changes (settings/server-address-ipc.ts)
  'config:setServerUrl': { args: [url: string]; result: SimpleResult }
  'config:validateServerUrl': { args: [url: string]; result: ServerUrlValidation }
  // The server address from an invitation's 「アプリを開く」 link (features/app-link): offered, shown, accepted by the member
  'appLink:serverOffer': { args: []; result: { server: string } | null }
  'appLink:acceptServer': { args: [shown: string]; result: SimpleResult }
  'appLink:dismissServer': { args: []; result: void }
  // The server refused this build as older than its minimum (features/app-update): null until it did
  'appUpdate:state': { args: []; result: AppUpdateRequired | null }
  // Extra environment variable names passed to AI processes (agents/agent-env.ts), this computer only
  'config:getAgentEnvPassthrough': { args: []; result: string[] }
  'config:setAgentEnvPassthrough': { args: [names: string[]]; result: { names: string[]; invalid: string[]; denied: string[] } }

  // Chat: choice prompts, tool approvals, hand-offs, history, the chat server
  'agent-interaction:list': { args: []; result: AgentInteractionRequest[] }
  'agent-interaction:respond': { args: [id: string, response: AgentInteractionResponse]; result: boolean }
  'tool-approval-response': { args: [toolUseId: string, approved: boolean]; result: boolean }
  'handoff:get': { args: [company: string, id: string]; result: HandoffView }
  'handoff:update': { args: [company: string, id: string]; result: void }
  'handoff:complete': { args: [company: string, id: string, receipt: HandoffCompletion]; result: void }
  // Session lists use summaries (no message bodies); body search runs in the main process.
  'chatHistory:getSummaries': { args: [companyId: string]; result: ChatSessionSummary[] }
  'chatHistory:search': { args: [companyId: string, query: string]; result: string[] }
  'chatHistory:getSession': { args: [companyId: string, sessionId: string]; result: ChatSession | null }
  'chatHistory:saveSession': { args: [companyId: string, session: ChatSession]; result: ChatSaveReceipt }
  'chatHistory:patchSession': { args: [companyId: string, sessionId: string, patch: ChatMetadataPatch]; result: ChatSession | null }
  'chatHistory:deleteSession': { args: [companyId: string, sessionId: string]; result: boolean }
  /** Puts these consultations away (「しまう」): the ids put away (a pinned one, one with a draft or a running one stays). */
  'chatHistory:archive': { args: [companyId: string, sessionIds: string[]]; result: string[] }
  /** The archived consultations matching the words (newest first, ≤ 50); null when a newer search from the same page replaced it. */
  'chatHistory:searchArchived': { args: [companyId: string, query: string]; result: ArchivedSearchResult | null }
  /** The archived consultations linked to these records (main topic or another link), newest first. */
  'chatHistory:archivedAbout': { args: [companyId: string, recordIds: string[]]; result: ChatSessionSummary[] }
  /** 「しまったもの（N件）」: the newest put away (`linked`: only those linked to a record), how many, the last sweep's notice. */
  'chatHistory:archivedList': { args: [companyId: string, options: { limit: number; linked?: boolean }]; result: ArchivedList }
  /** ［戻す］: back to the live list without opening it. */
  'chatHistory:restore': { args: [companyId: string, sessionId: string]; result: 'restored' | 'active' | 'missing' | 'deleted' }
  /** Copies kept aside (「（前の版）」): a key to bring each back by and its summary. */
  'chatHistory:previousVersions': { args: [companyId: string]; result: Array<{ key: string; summary: ChatSessionSummary }> }
  /** A copy kept aside back to the list as a consultation of its own; its new id (null when gone). */
  'chatHistory:restorePrevious': { args: [companyId: string, key: string]; result: string | null }
  /** Deletes a conversation only when its live copy is blank (never one put away). */
  'chatHistory:deleteIfBlank': { args: [companyId: string, sessionId: string]; result: 'deleted' | 'kept' | 'absent' }
  'chat-server:getInfo': { args: []; result: ChatServerInfo | null }
  // 「本人の頼み」 (shared/own-words.ts): a mark for the words sent at the person's real press on this window, or null.
  'chat:markOwnWords': { args: [companyId: string, conversationId: string, text: string]; result: { mark: string | null } }
  // 「伝える」 (shared/relay.ts): the target consultation's tab, from a window that shows it — right before it sends
  // (main writes 「送るところ」 first; ok false = do not send), a send refused as busy, how it went.
  'relay:begin': { args: [relayId: string, companyId: string, sessionId: string]; result: { ok: boolean; wait?: true } }
  'relay:requeue': { args: [relayId: string, companyId: string, sessionId: string]; result: { ok: boolean } }
  'relay:settle': { args: [relayId: string, companyId: string, sessionId: string, outcome: 'delivered' | 'failed' | 'unsure']; result: { ok: boolean } }
  // The 「伝える」 card (shared/relay-card.ts), from a window that shows the conversation the words come from: its relays
  // now, ［伝える］ with the mark of the person's press (main sends only the words and target it holds), ［やめる］／［取り消す］.
  'relay:cards': { args: [companyId: string, sourceSessionId: string, relayIds: string[]]; result: Record<string, RelayCardStatus> | null }
  'relay:press': { args: [relayId: string, companyId: string, sourceSessionId: string, markId: string]; result: RelayCardAnswer }
  'relay:withdraw': { args: [relayId: string, companyId: string, sourceSessionId: string]; result: RelayCardAnswer }
  // A consultation main asked the main window to start behind the shown one (features/chat/hidden-starts.ts): its tab
  // claims once with its conversation id (the first message, or null), then reports its status until it is closed.
  'chat:hiddenClaim': { args: [startId: string, conversationId: string]; result: { message: string; topicRecordId?: string } | null }
  'chat:hiddenStatus': { args: [startId: string, status: ChatWindowStatus | 'closed']; result: boolean }
  // 「別ウィンドウで開く」 (shared/chat-windows.ts): open / focus / list / closeAll from the main
  // window only; getContext / reportStatus / openFile from a consultation's own window only.
  'chatWindow:open': { args: [sessionId: string, request: ChatWindowOpenRequest]; result: ChatWindowOpenResult }
  'chatWindow:focus': { args: [sessionId: string]; result: boolean }
  'chatWindow:list': { args: []; result: ChatWindowInfo[] }
  'chatWindow:closeAll': { args: []; result: void }
  'chatWindow:getContext': { args: []; result: ChatWindowContext | null }
  'chatWindow:reportStatus': { args: [status: ChatWindowStatus]; result: boolean }
  // A file link in a consultation's window: opened in the main window's editor (a file in its company folder only).
  'chatWindow:openFile': { args: [filePath: string]; result: ChatWindowOpenFileResult }
  /** The main window's answer to app:closeRequested: `ack` at once, then `close` or `stay`. */
  'app:closeResponse': { args: [answer: 'ack' | 'close' | 'stay']; result: void }
  /** The main window's answer to appCommand:request (only the window asked may answer). */
  'appCommand:respond': { args: [requestId: string, answer: AppCommandAnswer]; result: void }
  /** A rich reply kept as a page in the member's 今日のフォルダ's ページ/ (features/reply-pages): main builds the path. */
  'replyPage:save': { args: [rootPath: string, todayFolder: string, consultation: ReplyPageConsultation, html: string]; result: ReplyPageSaveResult }
  /** The main window's startup marks, once (shared/startup-timeline.ts): names, epoch ms and counts only. */
  'startup:report': { args: [report: StartupRendererReport]; result: void }
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // 「クラウドで動かす」 (client/shared/cloud-runner.ts): the member's own subscription on their cloud runner; the login and the
  // runner's one-time page stay out of the app (main opens the page in the browser).
  'cloudRunner:status': { args: [companyId: string]; result: CloudRunnerStatusResult }
  /** Opens the runner's connect page in the system browser (the URL never comes back). */
  'cloudRunner:connect': { args: [companyId: string]; result: CloudRunnerConnectResult }
  /** ［つながりを切る］: the runner removes the member's login (`removed` only once it confirmed). */
  'cloudRunner:disconnect': { args: [companyId: string]; result: CloudRunnerDisconnectResult }
  // The Slack connection (「Slack で許可」, slack-connector.md): the app holds no token; the sign-in URL stays in main.
  'slack:status': { args: [companyId: string]; result: SlackStatusResult }
  /** Opens Slack's sign-in page in the system browser (the URL never comes back). */
  'slack:connect': { args: [companyId: string, features: SlackFeature[]]; result: SlackConnectResult }
  /** The chat's 「ブラウザで許可する」: one service's consent for one permission a refusal named; main holds the list. */
  'consent:start': { args: [companyId: string, provider: string, feature: string]; result: ConsentStartResult }
  /** 「許可をやめる」 (revoked at Slack too). */
  'slack:disconnect': { args: [companyId: string]; result: SlackStatusResult }
  /** The member turns an allowed feature off / on (大事な知らせを DM で受け取る). */
  'slack:setFeature': { args: [companyId: string, feature: SlackFeature, on: boolean]; result: SlackStatusResult }
  // 「仕事の道具をつなぐ」 (google-connector.md "One consent"): one Google consent for what the
  // company offers (the sign-in URL stays in main), and 「あとで」 per service.
  'google:connectAll': { args: [companyId: string]; result: GoogleConnectResult }
  'google:markSeen': { args: [companyId: string]; result: GoogleStatusResult }
  // 「スプレッドシート（ドキュメント）を中継で使う」 (google-connector.md "The relay"): the member's view and own records;
  // 「やめる」 / back on of one relay service (`sheets` when absent: apps before U2').
  'google:relay': { args: [companyId: string]; result: GoogleRelayResult }
  'google:setRelay': { args: [companyId: string, on: boolean, service?: GoogleRelayService]; result: GoogleRelayResult }
  // 「済んだメールを Gmail でもアーカイブする」 (google-connector.md "Archiving in Gmail"): the member's own switch, back on without a consent.
  'google:setArchive': { args: [companyId: string, on: boolean]; result: GoogleStatusResult }
  // The card's 「上書きする」 / 「やめる」 for a Google document someone else edited (google-drive.md "Continuing a document people edited").
  'google:decideDriveOverwrite': { args: [companyId: string, confirmationId: string, action: 'confirm' | 'decline', trust?: boolean]; result: DriveOverwriteDecisionResult }
  'slack:markSeen': { args: [companyId: string]; result: SlackStatusResult }
  // The card's 元のスレッド (outbound-mail.md "Replies"): read now on the server with the member's own permission.
  'threads:get': { args: [companyId: string, recordId: string]; result: RecordThreadResult }
  // One call a plugin's screen made on its bridge (plugin-frame.md): the host names the plugin, main adds the session.
  'plugins:bridge': { args: [companyId: string, plugin: PluginPackageRef, op: string, args: unknown, pressed?: true]; result: PluginBridgeAnswer }
  // A screen's ui.open { target: 'outside' }: main asks the server for the record's outside page and opens it (no URL comes back).
  'plugins:openOutside': { args: [companyId: string, plugin: PluginPackageRef, recordId: string]; result: PluginBridgeAnswer }
  // A screen's documents.make: main asks the server for the filled page and keeps it in the member's 今日のフォルダ (`path` on this PC).
  'plugins:makeDocument': { args: [companyId: string, plugin: PluginPackageRef, args: BridgeDocumentsMakeArgs, rootPath: string, todayFolder: string]; result: PluginDocumentMade }
  /** The screens of the plugins the company lists now and this app keeps, verified (A6, plugin-frame.md). */
  'plugins:screens': { args: [companyId: string]; result: PluginScreensResult }
  // The card's ［やめる］ while Google's chooser is open for 「Google Drive のファイルをつなぐ」 (google-drive.md): stops waiting, closes the ticket.
  'tasks:cancelDrivePick': { args: [companyId: string]; result: { stopped: boolean } }
  // 設定 →「Google」→「Drive で選んだものを読む・置く」: the member's own switch, back on without a consent (member-oauth.md).
  'google:setDrive': { args: [companyId: string, on: boolean]; result: GoogleStatusResult }
  'google:driveTrustedFolders': { args: [companyId: string]; result: DriveTrustedFoldersResult }
  'google:untrustDriveFolder': { args: [companyId: string, folderId: string]; result: DriveUntrustResult }
  // 「返事の下書きを、わたしの書き方に合わせる」 (features/writing-style): the check and the member's own summaries on this PC.
  'writingStyle:status': { args: [companyId: string]; result: WritingStyleResult }
  'writingStyle:setEnabled': { args: [companyId: string, on: boolean]; result: WritingStyleResult }
  'writingStyle:rebuild': { args: [companyId: string]; result: WritingStyleResult }
  'writingStyle:update': { args: [companyId: string, connectorId: string, audience: WritingAudience, style: WritingStyle]; result: WritingStyleResult }
  'writingStyle:remove': { args: [companyId: string, connectorId?: string | null, audience?: WritingAudience | null]; result: WritingStyleResult }
  // lane A ▲
  // lane B ▼
  /** ⑥ 「とまりから」: the consultations とまり started for the member signed in now (ids only; main window only). */
  'tomari:handedConsultations': { args: [companyId: string]; result: string[] }
  /** Today's status (no words) of a consultation とまり handed a request to, open in a tab とまり did not start (T12). */
  'tomari:observeHandoff': { args: [companyId: string, sessionId: string, status: Pick<ChatWindowStatus, 'state' | 'kind'>]; result: boolean }
  // とまり's settings on this PC, the member's own (tomari-settings.ts; null = nobody signed in, or a change refused).
  'tomari:settings': { args: []; result: TomariSettingsView | null }
  'tomari:setSettings': { args: [change: TomariSettingsChange]; result: TomariSettingsView | null }
  // 「連絡」1枚 (inbox.md "One contact"): the contact as the member reads it, its ［返した］/［済んだ］ and their ［取り消す］ — both records or neither.
  'inbox:contact': { args: [companyId: string, recordId: string]; result: ContactReadResult }
  'inbox:finishContact': { args: [companyId: string, interactionId: string, input: ContactFinishRequest]; result: ContactFinishAnswer }
  'inbox:undoContact': { args: [companyId: string, interactionId: string, input: ContactUndoRequest]; result: ContactUndoAnswer }
  // After that ［取り消す］: whether the mail stays archived in Gmail (ACB's archive note after the finish's entry `afterVersion`).
  'inbox:contactArchived': { args: [companyId: string, interactionId: string, afterVersion: number]; result: ContactArchivedResult }
  // ［戻す］ of a reply draft the flow put away as out of date (inbox.md "One flow, one card").
  'inbox:restoreDraft': { args: [companyId: string, interactionId: string, draftId: string, expectedVersion: number]; result: DraftRestoreAnswer }
  // 気づき (notifications.md "気づき in the app"): what main read for the company on screen, and a card's press.
  'insights:state': { args: [companyId: string]; result: InsightsState }
  /** The panel asks: read now when the answer is older than a minute, then answer it (another company: nothing). */
  'insights:refresh': { args: [companyId: string]; result: InsightsState }
  'insights:mark': { args: [companyId: string, key: string, input: InsightMarkInput]; result: InsightMarkResult }
  /** The member's own tuning of 気づき for this company on this PC (the defaults when none); null = nobody signed in. */
  'insights:tuning': { args: [companyId: string]; result: InsightTuning | null }
  /** Keep a whole tuning (`readInsightTuning` decides; refused → null, nothing kept), then 気づき is read again with it. */
  'insights:setTuning': { args: [companyId: string, tuning: InsightTuning]; result: InsightTuning | null }
  // とまり's one conversation (tomari-screen.ts, features/tomari/conversation-ipc.ts): the signed-in member's own, main
  // window only; kept in とまり's file, never in the chat history. null = refused (not this member's, the line is gone).
  /** Whether anything of とまり shows for the member in this company (a member of it with 「とまりを使う」 on). */
  'tomari:shown': { args: [companyId: string]; result: boolean }
  'tomari:open': { args: [companyId: string]; result: TomariOpenResult }
  /** とまり's conversation is the one shown in the main window's chat now (`companyId`), or none (null): T15's 「開いている間は鳴らさない」. */
  'tomari:onScreen': { args: [companyId: string | null]; result: void }
  /** The chat's Mac notification and badge (chat UI memo 2026-12-16 item 3, `chat-attention.ts`): ids only, main window only. */
  'chatAttention:report': { args: [companyId: string, report: ChatAttentionReport]; result: void }
  'tomari:getSession': { args: [companyId: string, conversationId: string]; result: ChatSession | null }
  'tomari:saveSession': { args: [companyId: string, session: ChatSession]; result: ChatSaveReceipt }
  'tomari:view': { args: [companyId: string]; result: TomariScreenView | null }
  'tomari:setMemoLine': { args: [companyId: string, lineId: string, text: string]; result: TomariScreenView | null }
  'tomari:forgetMemoLine': { args: [companyId: string, lineId: string]; result: TomariScreenView | null }
  'tomari:forgetAll': { args: [companyId: string, conversationId: string]; result: TomariScreenView | null }
  /** ［続ける］ after 止まりました: the next turn is a new AI session given the memo (the screen then sends again). */
  'tomari:continue': { args: [companyId: string, conversationId: string]; result: boolean }
  // 「頼んだこと」 above the inbox (tomari-asked.ts, features/tomari/asked-ipc.ts): main window only; null = とまり not shown.
  'tomari:asked': { args: [companyId: string]; result: TomariAskedView | null }
  /** ① ［伝える］ on a 「あなたの番です」 row: the words, with the press's mark made in とまり's conversation for them. */
  'tomari:answer': { args: [companyId: string, requestId: string, words: string, markId: string]; result: TomariAnswerResult }
  'tomari:askSummary': { args: [companyId: string, groupId: string, markId: string]; result: TomariSummaryAsk }
  'tomari:handedCards': { args: [companyId: string]; result: Record<string, TomariHandedCards> }
  'tomari:made': { args: [companyId: string, root: string]; result: Record<string, TomariMadeShown> }
  'tomari:openMade': { args: [companyId: string, root: string, requestId: string, itemId: string, markId: string]; result: TomariMadeOpenResult }
  'tomari:finish': { args: [companyId: string, groupId: string, action: 'start' | 'cancel', seen: string[], markId: string]; result: TomariFinishPressResult }
  /** A settle card in とまり's conversation was pressed or declined (its 「まだ押していないカード」 is no more). */
  'tomari:cardAnswered': { args: [companyId: string, cardId: string]; result: boolean }
  /** A 済みました 「頼んだこと」 the member put away (［確認した］, or opened it): it leaves the list (false: not 済みました now). */
  'tomari:clearAsked': { args: [companyId: string, requestId: string]; result: boolean }
  // ③ The choice after ［レビュー完了］ (tomari-review.ts, features/tomari/review-ipc.ts): main window only; null = とまり not shown.
  'tomari:reviewTarget': { args: [companyId: string, document: string]; result: TomariReviewTarget | null }
  /** 「AI に直してもらう」: exactly these words, with the press's mark made in とまり's conversation for them. */
  'tomari:reviewHandOff': { args: [companyId: string, document: string, words: string, markId: string]; result: TomariReviewResult }
  // The new 受け箱's 「決めること」 (notifications.md "The new 受け箱"): the company whose switch is on (null: off), and what main holds.
  'inbox:decideWatch': { args: [companyId: string | null, handed?: boolean]; result: void }
  'inbox:decide': { args: [companyId: string]; result: DecideState }
  /** 「AI が済ませたもの」 of the company whose switch is on, read now (`none` hides it). */
  'inbox:decideAiDone': { args: [companyId: string]; result: AiDoneState }
  /** 「返事が要る」 on a row of 「AI が済ませたもの」: a 返事のお願い for that message, at the version listed (the server decides). */
  'inbox:needsReply': { args: [companyId: string, recordId: string, expectedVersion: number]; result: NeedsReplyAnswer }
  // lane B ▲
  // lane C ▼
  /** 「ブラウザ操作」: the member's sites now (empty when off, unknown or unreadable; main window only). */
  'browser:sites': { args: [companyId: string]; result: BrowserSitesResult }
  /** 「開いてログインする」: the site's window, only for a site of the current policy (main window only). */
  'browser:open': { args: [companyId: string, host: string]; result: BrowserActionResult }
  /** 「ログインを消す」: the site's window closes and its login is cleared (main window only). */
  'browser:clearLogin': { args: [companyId: string, host: string]; result: BrowserActionResult }
  /** 「ブラウザ操作」's plans: the member's own still waiting (main window only; agent-browser.md "The card, the IPC and the request tool"). */
  'browserPlans:list': { args: [companyId: string]; result: BrowserPlanListResult }
  /** One plan's card: the server's fixed view + whether ［任せる］ can be pressed on this PC (main window only). */
  'browserPlans:get': { args: [companyId: string, planId: string]; result: BrowserPlanGetResult }
  /** ［任せる］: approve the shown hash + claim + run, on this PC, in one press (main window only). */
  'browserPlans:run': { args: [companyId: string, planId: string, contentHash: string]; result: BrowserPlanRunAnswer }
  /** ［やめる］ (main window only). */
  'browserPlans:cancel': { args: [companyId: string, planId: string]; result: BrowserPlanActAnswer }
  /** ［済んでいた］［されていなかった］ on a result nobody knows (main window only). */
  'browserPlans:confirm': { args: [companyId: string, executionId: string, result: BrowserConfirmResult]; result: BrowserPlanActAnswer }
  /** One read-only inspection's card, as main holds it in memory for the signed-in member (main window only; agent-browser.md "The inspection in the chat"). */
  'browserLines:card': { args: [companyId: string, planId: string]; result: BrowserInspectionGetResult }
  'browserLines:writeCard': { args: [companyId: string, cardId: string]; result: BrowserWriteGetResult }
  'browserLines:confirmValue': { args: [companyId: string, cardId: string, name: string]; result: BrowserWriteGetResult }
  'browserLines:runWrite': { args: [companyId: string, cardId: string, contentHash: string]; result: BrowserWriteGetResult }
  'browserLines:confirmWrite': { args: [companyId: string, cardId: string, result: 'done' | 'not_done']; result: BrowserWriteGetResult }
  'browserLines:cancelWrite': { args: [companyId: string, cardId: string]; result: BrowserWriteGetResult }
  /** ［書いてよい］／［書かない］ about a write outside the run's promise (agent-browser.md "The run's promise"; a window showing its consultation). */
  'browserLines:allowWrite': { args: [companyId: string, cardId: string, seq: number, allow: boolean]; result: BrowserWriteGetResult }
  'browserLines:pressWrite': { args: [companyId: string, cardId: string, seq: number, pressed: boolean, choice?: ReminderChoice]; result: BrowserWriteGetResult }
  /** 催促 beside the request on its card: changed, allowed, entrusted afterwards or stopped (a window showing its consultation). */
  'browserLines:reminder': { args: [companyId: string, cardId: string, act: ReminderCardAct]; result: BrowserWriteGetResult }
  /** 「任せた催促」 of a record: the member's own alone; [] also from a server that has none. */
  'reminders:onRecord': { args: [companyId: string, recordId: string]; result: ReminderOnRecord[] }
  /** The chase card's state (main window only): null when what it held is gone, or it is another account's. */
  'reminders:chaseCard': { args: [companyId: string, cardId: string]; result: ChaseCardState | null }
  /** ［催促を止める］／［続ける］ and a correction before it (main window only): null when done, else why not, in words. */
  'reminders:act': { args: [companyId: string, recordId: string, act: ReminderCardAct]; result: string | null }
  /** The member's 「ブラウザ操作」 cards that wait for them now (受け箱, a business plugin's screen); the main window only. */
  'browserLines:waiting': { args: [companyId: string]; result: BrowserWaitingListResult }
  /** A list's card (the same input for many rows), and what the member does on it: a window showing its consultation only. */
  'browserLists:card': { args: [companyId: string, cardId: string]; result: BrowserListResult }
  'browserLists:act': { args: [companyId: string, cardId: string, action: BrowserListAction]; result: BrowserListResult }
  /** ［そのまま進める］／［やめる］ on a stopped card that asks to decide: its fixed answer, kept in main (agent-browser.md "The stopped card's answer"). */
  'browserLines:decide': { args: [companyId: string, cardId: string, choice: 'proceed' | 'stop' | 'login' | 'returned' | 'signedIn' | { answer: string }]; result: { ok: true } | { ok: false; message: string; waiting?: true } }
  /** The question of an operator still at work in this consultation, or null (a window showing the consultation reads it while the AI works). */
  'browserLines:question': { args: [companyId: string, conversationId: string]; result: OperatorQuestion | null }
  /** The person's reply to it, by the question's id: straight to that operator, kept in main's memory only. */
  'browserLines:reply': { args: [companyId: string, conversationId: string, id: string, text: string]; result: { ok: true } | { ok: false; message: string } }
  /** Settings › 「この PC」: this PC's registration state and the member's usable combinations — never the PC's key (main window only; agent-browser.md "This PC's registration"). */
  'browserDevice:get': { args: [companyId: string]; result: BrowserPcResult }
  /** 「この PC を登録する」: main makes the key (OS keychain) and registers it; answers the new state only. */
  'browserDevice:register': { args: [companyId: string, label: string]; result: BrowserPcResult }
  /** 「取り下げる」 / 「この PC での利用をやめる」. */
  'browserDevice:withdraw': { args: [companyId: string]; result: BrowserPcResult }
  'browserDevice:readiness': { args: [companyId: string, host: string]; result: BrowserSiteReadinessView }
  'browserDevice:ask': { args: [companyId: string, host: string]; result: BrowserAskResult }
  /** Settings › 「記録する」: the member's recording in this company — lines in their kept form, never a value (main window only; agent-browser.md "Recording"). */
  'browserRecording:get': { args: [companyId: string]; result: BrowserRecordingResult }
  /** 「記録する」 on a site of the current policy: its window opens and is observed. */
  'browserRecording:start': { args: [companyId: string, host: string]; result: BrowserRecordingResult }
  /** 「記録を止める」. */
  'browserRecording:stop': { args: [companyId: string]; result: BrowserRecordingResult }
  /** Before sending: ［消す］ a line, ［伏せる］ a word everywhere, remove another host. */
  'browserRecording:edit': { args: [companyId: string, change: BrowserRecordingEdit]; result: BrowserRecordingResult }
  /** ［送る］: to the company (the server checks it again). */
  'browserRecording:send': { args: [companyId: string]; result: BrowserRecordingResult }
  /** ［捨てる］. */
  'browserRecording:discard': { args: [companyId: string]; result: BrowserRecordingResult }
  /** 「手順ができました」's ［会社で使えるようにする］: the person's press on their own draft at that version (features/browser/show). */
  'browserShow:makeCompanySkill': { args: [companyId: string, draftId: string, version: string, conversationId?: string | null]; result: CompanySkillPressResult }
  /** The card drawn again: its request's state (the member's own requests only). */
  'browserShow:companySkillState': { args: [companyId: string, draftId: string, version: string, conversationId?: string | null]; result: CompanySkillState }
  /** 「やって見せてください」's presses: the member's recording in this company, from the window showing that consultation. */
  'browserShow:example': { args: [companyId: string, conversationId: string | null, call: ShowExampleCall]; result: BrowserRecordingResult }
  /** 「サイトを使えるようにする」 (shared/browser-access.ts): the asker's card, from the window showing that consultation. */
  'browserAccess:mine': { args: [companyId: string, conversationId: string | null, call: BrowserAccessAskCall]; result: BrowserAccessPressResult }
  /** An owner / admin's card of a request: read, or pressed on what they read (the main window only; the server decides who may). */
  'browserAccess:decide': { args: [companyId: string, requestId: string, press: { kind: 'read' } | { kind: 'approve'; seen: string } | { kind: 'decline' }]; result: BrowserAccessDecideResult }
  /** The consultation a request was asked from on this PC (null: not known here). */
  'browserAccess:consultation': { args: [companyId: string, requestId: string]; result: string | null }
  /** The member's questions now, theirs to answer and their works' (null: not read). */
  'runQuestions:mine': { args: [companyId: string]; result: MemberQuestions | null }
  /** 「人に聞いて続ける」 (shared/run-questions.ts): one question read, or pressed by the person before the main window; the server decides. */
  'runQuestions:card': { args: [companyId: string, questionId: string, press: RunQuestionPress]; result: RunQuestionResult }
  /** A 「仕事の説明」 (shared/work-story-card.ts): read, or pressed by the person before the main window; the server decides. */
  'workStory:card': { args: [companyId: string, storyId: string, press: StoryPress]; result: StoryCardResult }
  /** The member's records at a business plugin's ai_turn step (C5, plugin-steps.md); main remembers them for the claim. */
  'aiTurns:pluginTurns': { args: [companyId: string]; result: QueuedPluginStep[] }
  /** The `start: person` steps at a record's state (its card's buttons). */
  'pluginSteps:onRecord': { args: [companyId: string, recordId: string]; result: PluginStepButton[] }
  /** A person starts a step: the server pins the work's procedure; main answers the consultation's first message. */
  'pluginSteps:start': { args: [companyId: string, recordId: string, pluginId: string, step: string, companyRoot?: string]; result: PluginStepStartResult }
  /** 「続きをする」: where an automatic run of a person's step prepared something (a deal or its やること), or null. */
  'pluginSteps:continuation': { args: [companyId: string, recordId: string]; result: PluginStepContinuation | null }
  /** 「続きをする」 pressed: the person's consultation of that step, with what the automatic run left. */
  'pluginSteps:continue': { args: [companyId: string, recordId: string, companyRoot?: string]; result: PluginStepContinueResult }
  /** What a step made for a record (its やること's 確かめる点, files, mail draft) for the record's card. */
  'pluginSteps:deliverables': { args: [companyId: string, recordId: string]; result: StepDeliverablesView | 'unread' | null }
  /** 「段落の書き換え案」's ［この段落を書き換える］ / ［元に戻す］: the card's id only (main holds what it stands for). */
  'documents:rewriteParagraph': { args: [companyId: string, cardId: string]; result: ParagraphRewriteOutcome }
  'documents:undoParagraph': { args: [companyId: string, cardId: string]; result: ParagraphRewriteOutcome }
  // lane C ▲
}

/** renderer → main, fire and forget: ipcRenderer.send(channel, ...args). */
export interface IpcSendChannels {
  // Native drag to external apps (browser, Finder, Slack, …)
  'fs:startDrag': { args: [filePath: string] }
  // Which consultations a chat pane's tabs hold now (never put away meanwhile): page id (new on each load), pane id, ids.
  'chatHistory:holding': { args: [companyId: string, page: string, pane: string, sessionIds: string[]] }
}

/** renderer → main, blocking: ipcRenderer.sendSync(channel, ...args) returns `result` (event.returnValue). */
export interface IpcSyncChannels {
  // Used only during unload, when an asynchronous renderer request cannot be awaited.
  'chatHistory:flushSession': { args: [companyId: string, session: ChatSession]; result: { result: ChatSaveReceipt; error?: undefined } | { error: string; result?: undefined } }
  // The same for とまり's conversation (tomari:saveSession).
  'tomari:flushSession': { args: [companyId: string, session: ChatSession]; result: { result: ChatSaveReceipt; error?: undefined } | { error: string; result?: undefined } }
}

/** main → renderer: webContents.send(channel, ...payload). */
export interface IpcEventChannels {
  'voice:event': [event: VoiceEvent]
  // One batch per ~100 ms from the company watcher.
  'fs:changes': [changes: FileChangeEvent[]]
  /** One of the main window's document views: a link the member pressed in it, or the view went by itself. */
  'docView:event': [event: DocViewEvent]
  'writeAccess:changed': [data: { companyId: string; access: WriteAccess }]
  /** The received minutes of this company may have changed: re-read them (`minutes:notices`). */
  'minutes:changed': [data: { companyId: string }]
  /** The server refused this build as older than its minimum: show 「アプリを新しくしてください」 (once per run). */
  'appUpdate:required': [info: AppUpdateRequired]
  /** The server ended the sign-in (true), or it was made again or signed out of (false). */
  'auth:ended': [ended: boolean]
  /** 「あなたの番」 or the notices of this company may have changed: re-read them (`notifications:state`). */
  'notifications:changed': [data: { companyId: string }]
  /**
   * A record this member may see may have changed in this company — their own AI wrote one
   * (instant, in this app) or the push channel's `records` signal came: re-read the task list.
   * No content: the list asks the server again (tasks-ui.md).
   */
  'records:changed': [data: { companyId: string }]
  /** A Mac notification was clicked: show 受け箱 (the morning's 「今日のあなたの番」), `first` with what waits first in it, a record's card, or an AI's question. */
  'notifications:openTasks': [data: { companyId: string; recordId?: string; questionId?: string; first?: true }]
  'setup:progress': [data: DownloadProgress]
  'sparse:progress': [data: DownloadProgress]
  'agent-interaction:request': [request: AgentInteractionRequest]
  'agent-interaction:closed': [request: AgentInteractionRequest]
  'tool-approval-request': [data: ToolApprovalRequest]
  'handoff:changed': [scope: { companyId: string; sessionId: string }]
  'chatHistory:changed': [data: ChatHistoryChange]
  'chat-server:info': [info: ChatServerInfo]
  'chatWindow:changed': [change: ChatWindowsChange]
  // 「伝える」: words for a consultation this window shows (or, in the main window, one to open), and one taken back.
  'relay:offer': [offer: RelayOffer]
  'relay:withdrawn': [withdrawn: { relayId: string }]
  // A card's relay changed (its card reads again; ids only).
  'relay:changed': [change: { companyId: string; relayId: string }]
  /** To the main window only: start a consultation behind the shown one (its main chat pane claims it, `chat:hiddenClaim`). */
  'chat:hiddenStart': [request: HiddenStartRequest]
  // To the main window only: a consultation's window asked to open this file (checked by main).
  'chatWindow:fileRequested': [request: ChatWindowFileRequest]
  /** The member closes the main window or quits: save the open tabs first, then answer app:closeResponse. */
  'app:closeRequested': []
  /** To the main window only: the consultation AI runs one of the app's commands (shared/app-commands.ts). */
  'appCommand:request': [request: AppCommandRequest]
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  /** The plugin packages a company lists and this app keeps changed: ask `plugins:screens` again. */
  'plugins:changed': [change: { companyId: string }]
  'skillShelf:changed': [change: { companyId: string }]
  // lane A ▲
  // lane B ▼
  /** 気づき of this company may have changed: re-read it (`insights:state`). */
  'insights:changed': [data: { companyId: string }]
  /** とまり of this company changed outside the screen (「ここで覚え直しました」, a 「頼んだこと」): re-read it (`tomari:view`, `tomari:asked`). */
  'tomari:changed': [data: { companyId: string }]
  /** 「決めること」 of this company may have changed: re-read it (`inbox:decide`). */
  'inbox:decideChanged': [data: { companyId: string }]
  // lane B ▲
  // lane C ▼
  /** The member's 「ブラウザ操作」 sites of a company may have changed: ask `browser:sites` again. */
  'browser:changed': [change: { companyId: string }]
  /** A 「ブラウザ操作」 card of the company began or stopped waiting for the member (`browserLines:waiting` lists them). */
  'browserLines:waitingChanged': [change: { companyId: string }]
  // lane C ▲
}

export type InvokeChannel = keyof IpcInvokeChannels
export type InvokeArgs<C extends InvokeChannel> = IpcInvokeChannels[C]['args']
export type InvokeResult<C extends InvokeChannel> = IpcInvokeChannels[C]['result']
export type SendChannel = keyof IpcSendChannels
export type SendArgs<C extends SendChannel> = IpcSendChannels[C]['args']
export type SyncChannel = keyof IpcSyncChannels
export type SyncArgs<C extends SyncChannel> = IpcSyncChannels[C]['args']
export type SyncResult<C extends SyncChannel> = IpcSyncChannels[C]['result']
export type EventChannel = keyof IpcEventChannels
export type EventPayload<C extends EventChannel> = IpcEventChannels[C]

// ---------------------------------------------------------------------------
// window.electronAPI
// ---------------------------------------------------------------------------

/** A preload method that forwards its arguments to `C` unchanged. */
type Invoke<C extends InvokeChannel> = (...args: InvokeArgs<C>) => Promise<InvokeResult<C>>
/** `on…(callback)`: subscribe to an event, returns the unsubscribe. */
type Subscribe<C extends EventChannel> = (callback: (...payload: EventPayload<C>) => void) => () => void

export interface ElectronAPI {
  voiceInput: VoiceInputAPI

  // Authentication
  signUp: Invoke<'auth:signUp'>
  signIn: Invoke<'auth:signIn'>
  signInAgain: Invoke<'auth:signInAgain'>
  isSignInEnded: Invoke<'auth:isEnded'>
  onSignInEnded: Subscribe<'auth:ended'>
  signOut: Invoke<'auth:signOut'>
  getSession: Invoke<'auth:getSession'>

  // Companies API
  getCompanies: Invoke<'api:getCompanies'>
  createCompany: Invoke<'api:createCompany'>

  // Departments API
  getDepartments: Invoke<'api:getDepartments'>

  // File system
  selectDirectory: Invoke<'dialog:selectDirectory'>
  registerAllowedRoot: Invoke<'fs:registerAllowedRoot'>
  openCompanyFolder: Invoke<'fs:openCompanyFolder'>
  readDirectory: Invoke<'fs:readDirectory'>
  /** maxDepth defaults to 2. */
  readDirectoryTree: (path: string, maxDepth?: number) => Promise<InvokeResult<'fs:readDirectoryTree'>>
  readFile: Invoke<'fs:readFile'>
  readFileBinary: Invoke<'fs:readFileBinary'>
  openVideo: Invoke<'fs:openVideo'>
  openDocument: Invoke<'fs:openDocument'>
  openDocumentPreview: Invoke<'preview:open'>
  openDocView: Invoke<'docView:open'>
  closeDocView: Invoke<'docView:close'>
  setDocViewBounds: Invoke<'docView:setBounds'>
  setDocViewZoom: Invoke<'docView:setZoom'>
  reloadDocView: Invoke<'docView:reload'>
  setDocViewReview: Invoke<'docView:review'>
  findDocViewQuote: Invoke<'docView:findQuote'>
  openDocViewDriveVideo: Invoke<'docView:openDriveVideo'>
  playDocViewDriveVideo: Invoke<'docView:playDriveVideo'>
  playDocViewLinkedVideo: Invoke<'docView:playLinkedVideo'>
  onDocViewEvent: Subscribe<'docView:event'>
  openManual: Invoke<'manual:open'>
  exportManual: Invoke<'manual:export'>
  writeFile: Invoke<'fs:writeFile'>
  /** Never replaces an existing file (`code: 'name_taken'`). */
  createFile: Invoke<'fs:createFile'>
  /** Keep the disk version before the editor overwrites a file changed elsewhere (.backups/<ts>_editor_overwrite/). */
  backupBeforeOverwrite: Invoke<'editor:backupBeforeOverwrite'>
  /** Keep the tab's unsaved edits before they are dropped for the version that arrived (.backups/<ts>_editor_edits/). */
  backupEdits: Invoke<'editor:backupEdits'>
  /** Keep a pasted or dropped image beside a document (`images/`); the address to write, or why not. */
  saveDocumentImage: Invoke<'editor:saveImage'>
  createDirectory: Invoke<'fs:createDirectory'>
  exists: Invoke<'fs:exists'>

  // Extended file system operations
  deleteItem: Invoke<'fs:delete'>
  renameItem: Invoke<'fs:rename'>
  moveItem: Invoke<'fs:move'>
  /**
   * Copies a file the member dropped from Finder into the company folder. Takes the dropped File, not a path:
   * preload asks Electron where it lies, so a script in the page cannot name a file elsewhere on the computer
   * (audit 2026-12-05 #2); anything else answers `success: false` without reaching main.
   */
  copyFromExternal: (file: File, destPath: string) => Promise<FileOpResult>
  copyItem: Invoke<'fs:copy'>
  getStats: Invoke<'fs:stat'>

  // Native drag to external apps
  startDrag: (...args: SendArgs<'fs:startDrag'>) => void

  // File watching: one recursive watcher per open company folder (opened by
  // SkillCentricLayout when the company opens). Everything else subscribes.
  watchCompany: Invoke<'fs:watch'>
  unwatchCompany: Invoke<'fs:unwatch'>
  /** One call per change. */
  onFileChange: (callback: (data: FileChangeEvent) => void) => () => void
  /** The same events, one call per batch (sent at most every ~100 ms). */
  onFileChanges: Subscribe<'fs:changes'>

  // Environment variables
  getEnvStatus: Invoke<'env:status'>
  updateEnv: Invoke<'env:update'>

  // Skills
  listSkills: Invoke<'skills:list'>
  publishSkill: Invoke<'skills:publish'>
  makeSkillPrivate: Invoke<'skills:makePrivate'>
  toggleSkillNurturing: Invoke<'skills:toggleNurturing'>

  // Opening a link in the member's browser
  openExternal: Invoke<'shell:openExternal'>

  // Config
  getApiKeyStatus: Invoke<'config:getApiKeyStatus'>
  setApiKey: Invoke<'config:setApiKey'>
  hasApiKey: Invoke<'config:hasApiKey'>
  getCodexStatus: Invoke<'codex:status'>
  getAuthMode: Invoke<'config:getAuthMode'>
  setAuthMode: Invoke<'config:setAuthMode'>
  getClaudeCodeStatus: Invoke<'config:getClaudeCodeStatus'>
  startClaudeSignIn: Invoke<'claudeSignIn:start'>
  cancelClaudeSignIn: Invoke<'claudeSignIn:cancel'>
  openClaudeSignInPage: Invoke<'claudeSignIn:openPage'>
  getPermissionMode: Invoke<'config:getPermissionMode'>
  setPermissionMode: Invoke<'config:setPermissionMode'>
  getHelperModel: Invoke<'config:getHelperModel'>
  setHelperModel: Invoke<'config:setHelperModel'>

  // Server URL config
  getServerUrl: Invoke<'config:getServerUrl'>
  setServerUrl: Invoke<'config:setServerUrl'>
  validateServerUrl: Invoke<'config:validateServerUrl'>
  getAppLinkServerOffer: Invoke<'appLink:serverOffer'>
  acceptAppLinkServer: Invoke<'appLink:acceptServer'>
  dismissAppLinkServer: Invoke<'appLink:dismissServer'>
  getAppUpdateRequired: Invoke<'appUpdate:state'>
  onAppUpdateRequired: Subscribe<'appUpdate:required'>
  getAgentEnvPassthrough: Invoke<'config:getAgentEnvPassthrough'>
  setAgentEnvPassthrough: Invoke<'config:setAgentEnvPassthrough'>

  onAgentInteraction: Subscribe<'agent-interaction:request'>
  onAgentInteractionClosed: Subscribe<'agent-interaction:closed'>
  getAgentInteractions: Invoke<'agent-interaction:list'>
  respondAgentInteraction: Invoke<'agent-interaction:respond'>

  // Tool approval
  onToolApprovalRequest: Subscribe<'tool-approval-request'>
  respondToolApproval: Invoke<'tool-approval-response'>

  getHandoff: Invoke<'handoff:get'>
  updateHandoff: Invoke<'handoff:update'>
  completeHandoffTurn: Invoke<'handoff:complete'>
  onHandoffChanged: Subscribe<'handoff:changed'>

  // Chat history
  getChatSessionSummaries: Invoke<'chatHistory:getSummaries'>
  searchChatSessions: Invoke<'chatHistory:search'>
  getChatSession: Invoke<'chatHistory:getSession'>
  saveChatSession: Invoke<'chatHistory:saveSession'>
  /** Synchronous (page unload); throws the main process's error. */
  flushChatSession: (...args: SyncArgs<'chatHistory:flushSession'>) => ChatSaveReceipt
  patchChatSession: Invoke<'chatHistory:patchSession'>
  deleteChatSession: Invoke<'chatHistory:deleteSession'>
  archiveChatSessions: Invoke<'chatHistory:archive'>
  searchArchivedChatSessions: Invoke<'chatHistory:searchArchived'>
  getArchivedChatSessionsAbout: Invoke<'chatHistory:archivedAbout'>
  getArchivedChatSessions: Invoke<'chatHistory:archivedList'>
  restoreChatSession: Invoke<'chatHistory:restore'>
  getPreviousChatVersions: Invoke<'chatHistory:previousVersions'>
  restorePreviousChatVersion: Invoke<'chatHistory:restorePrevious'>
  deleteChatSessionIfBlank: Invoke<'chatHistory:deleteIfBlank'>
  reportHeldChatSessions: (...args: SendArgs<'chatHistory:holding'>) => void
  /** Change broadcasts (multi-tab sync). */
  onChatHistoryChanged: Subscribe<'chatHistory:changed'>

  // Git
  gitSync: Invoke<'git:sync'>
  gitAutoSync: Invoke<'git:autoSync'>
  /** Per-folder write access (閲覧のみ badges); refreshed by sync and the chat. */
  getWriteAccess: Invoke<'writeAccess:get'>
  onWriteAccessChanged: Subscribe<'writeAccess:changed'>
  // Private folders (lock icons, 「新しいフォルダ…」 dialog). Human-only: no chat tool.
  getMyPrivateFolders: Invoke<'privateFolders:mine'>
  getPrivateFolderCreateContext: Invoke<'privateFolders:createContext'>
  createPrivateFolder: Invoke<'privateFolders:create'>
  getPrivateFolderMembers: Invoke<'privateFolders:members'>
  setPrivateFolderMembers: Invoke<'privateFolders:setMembers'>
  // The member's own API keys (「自分の鍵」): last 4 only ever comes back.
  listOwnBrokerKeys: Invoke<'brokerKeys:list'>
  saveOwnBrokerKey: Invoke<'brokerKeys:save'>
  deleteOwnBrokerKey: Invoke<'brokerKeys:delete'>
  moveEnvKeyToServer: Invoke<'brokerKeys:moveFromEnv'>
  // The Google connection (設定 → Google): the member's view only, never a token or the sign-in URL.
  getGoogleStatus: Invoke<'google:status'>
  connectGoogle: Invoke<'google:connect'>
  disconnectGoogle: Invoke<'google:disconnect'>
  // The chat card of an outside system's write: the person's own actions (never the AI's).
  undoPluginOperation: Invoke<'pluginOperations:undo'>
  reconcilePluginOperation: Invoke<'pluginOperations:reconcile'>
  // The chat's approval card: the person's own acts (never the AI's).
  getApproval: Invoke<'approvals:get'>
  approveApproval: Invoke<'approvals:approve'>
  sendBackApproval: Invoke<'approvals:sendBack'>
  withdrawApproval: Invoke<'approvals:withdraw'>
  sameAsApproval: Invoke<'approvals:sameAs'>
  // 「OK を省く」: the person's own presses (never the AI's).
  getOkWaivers: Invoke<'okWaivers:list'>
  grantOkWaiver: Invoke<'okWaivers:grant'>
  declineOkWaiver: Invoke<'okWaivers:decline'>
  endOkWaiver: Invoke<'okWaivers:end'>
  stopAllOkWaivers: Invoke<'okWaivers:stopAll'>
  // Settings → 「不在と代わりの人」.
  getAbsences: Invoke<'absences:get'>
  addAbsence: Invoke<'absences:add'>
  removeAbsence: Invoke<'absences:remove'>
  getMyJobs: Invoke<'jobs:mine'>
  listJobTurns: Invoke<'aiTurns:jobTurns'>
  listContinuableJobRuns: Invoke<'aiTurns:jobContinuable'>
  handJobRunToCloud: Invoke<'aiTurns:jobHandOver'>
  listOutsideWorkTurns: Invoke<'aiTurns:outsideWorkTurns'>
  acceptJob: Invoke<'jobs:accept'>
  pauseJob: Invoke<'jobs:pause'>
  resumeJob: Invoke<'jobs:resume'>
  getWatchChoices: Invoke<'jobs:watchChoices'>
  rewatchJob: Invoke<'jobs:rewatch'>
  getMyJobOccurrences: Invoke<'jobs:occurrences'>
  getMyOutsideWorks: Invoke<'jobs:outsideWorks'>
  closeOutsideWork: Invoke<'jobs:closeOutsideWork'>
  retryJobOccurrence: Invoke<'jobs:retryOccurrence'>
  reconcileJobOccurrence: Invoke<'jobs:reconcileOccurrence'>
  sendJobFeedback: Invoke<'jobs:feedback'>
  getJobCandidate: Invoke<'jobProposals:candidate'>
  submitJobProposal: Invoke<'jobProposals:submit'>
  getMyJobProposals: Invoke<'jobProposals:mine'>
  withdrawJobProposal: Invoke<'jobProposals:withdraw'>
  discardJobCandidate: Invoke<'jobProposals:discard'>
  createWork: Invoke<'works:create'>
  getWorkStart: Invoke<'works:start'>
  actOnWork: Invoke<'works:act'>
  withdrawWork: Invoke<'works:withdraw'>
  reviseJobCandidate: Invoke<'jobProposals:revise'>
  getSetWatchSkills: Invoke<'jobProposals:setWatchSkills'>
  createSetWatchCandidate: Invoke<'jobProposals:createSetWatch'>
  getJobRepeatAsk: Invoke<'jobRepeatAsks:get'>
  setJobRepeatAsk: Invoke<'jobRepeatAsks:set'>
  // AI に任せること → 「受信を読む」「AI が自動で進める」.
  getWorkSwitches: Invoke<'workSwitches:get'>
  setWorkSwitch: Invoke<'workSwitches:set'>
  // 「画面に出す物」.
  getRecordSwitches: Invoke<'recordSwitches:get'>
  setRecordSwitch: Invoke<'recordSwitches:set'>
  // 見られる人 for the lists.
  getViewers: Invoke<'viewers:get'>
  canMembersOpen: Invoke<'viewers:canOpen'>
  recreatePluginOperation: Invoke<'pluginOperations:recreate'>
  // 「今日の予定」 for the task list (provider-neutral; no attendee address ever).
  getCalendarToday: Invoke<'calendar:today'>
  checkCalendarEntry: Invoke<'calendar:checkEntry'>
  putCalendarEntry: Invoke<'calendar:putEntry'>
  removeCalendarEntry: Invoke<'calendar:removeEntry'>
  // The task list (やることの一覧).
  getTaskList: Invoke<'tasks:list'>
  getArchivedTasks: Invoke<'tasks:archived'>
  createTask: Invoke<'tasks:create'>
  actOnTask: Invoke<'tasks:act'>
  getTaskCard: Invoke<'tasks:card'>
  linkFileToTask: Invoke<'tasks:linkFile'>
  getBundleChoices: Invoke<'tasks:bundles'>
  getTaskProposals: Invoke<'tasks:proposals'>
  getBundleKinds: Invoke<'tasks:bundleKinds'>
  unlinkFileFromTask: Invoke<'tasks:unlinkFile'>
  unlinkTargetFromTask: Invoke<'tasks:unlinkTarget'>
  linkDriveFilesToTask: Invoke<'tasks:linkDriveFiles'>
  getTaskDriveChoices: Invoke<'tasks:driveChoices'>
  retryTaskRun: Invoke<'tasks:retryRun'>
  getPreparedSet: Invoke<'tasks:preparedSet'>
  pressPreparedSet: Invoke<'tasks:pressPreparedSet'>
  shareTask: Invoke<'tasks:share'>
  shareTaskToCompany: Invoke<'tasks:shareCompany'>
  shareTaskToBundle: Invoke<'tasks:shareToBundle'>
  makeBundlePrivate: Invoke<'tasks:makeBundlePrivate'>
  makeBundlePrivatePlan: Invoke<'tasks:makeBundlePrivatePlan'>
  suggestTaskTags: Invoke<'tasks:suggestTags'>
  reconcileTaskRun: Invoke<'tasks:reconcile'>
  undoTaskAction: Invoke<'tasks:undo'>
  createBundle: Invoke<'tasks:createBundle'>
  linkRecordToRecord: Invoke<'tasks:linkRecord'>
  unlinkRecordFromRecord: Invoke<'tasks:unlinkRecord'>
  dropLinkOnRecord: Invoke<'tasks:dropLink'>
  // 「議事録が届きました」: the notices, 「今は読まない」, 「議事録を確かめる」 and the まとまり choice.
  watchMinutes: Invoke<'minutes:watch'>
  checkMinutes: Invoke<'minutes:check'>
  getMinutesNotices: Invoke<'minutes:notices'>
  skipMinutes: Invoke<'minutes:skip'>
  linkMinutesBundle: Invoke<'minutes:linkBundle'>
  declineMinutesBundle: Invoke<'minutes:noBundle'>
  getMeetingBundleQuestion: Invoke<'minutes:bundleQuestion'>
  getMeetingArrivals: Invoke<'minutes:arrivals'>
  getMeetingCardState: Invoke<'minutes:meeting'>
  requestMeetingReading: Invoke<'minutes:requestReading'>
  skipMeetingReading: Invoke<'minutes:skipReading'>
  getMeetingFindings: Invoke<'minutes:findings'>
  meetingAfter: Invoke<'minutes:after'>
  pressMeetingFindings: Invoke<'minutes:pressFindings'>
  setMeetingAutoSeries: Invoke<'minutes:autoSeries'>
  getMeetingAutoRead: Invoke<'minutes:autoRead'>
  setMeetingAutoRead: Invoke<'minutes:setAutoRead'>
  inviteToRecord: Invoke<'minutes:invite'>
  getInviteChoices: Invoke<'minutes:inviteChoices'>
  onMinutesChanged: Subscribe<'minutes:changed'>
  // 「AI の番」 run automatically (the main window only).
  getAutoTurnSettings: Invoke<'aiTurns:settings'>
  getAiTurnStopConfirmed: Invoke<'aiTurns:stopConfirmed'>
  claimAiTurn: Invoke<'aiTurns:claim'>
  settleAiTurn: Invoke<'aiTurns:settle'>
  stopCorrection: Invoke<'aiTurns:stopCorrection'>
  retryAiTurn: Invoke<'aiTurns:retry'>
  watchNotifications: Invoke<'notifications:watch'>
  getNotificationsState: Invoke<'notifications:state'>
  refreshNotifications: Invoke<'notifications:refresh'>
  markNotificationsRead: Invoke<'notifications:markRead'>
  getNotificationSettings: Invoke<'notifications:settings'>
  setNotificationSetting: Invoke<'notifications:setSetting'>
  sendNudge: Invoke<'notifications:nudge'>
  onNotificationsChanged: Subscribe<'notifications:changed'>
  onNotificationsOpenTasks: Subscribe<'notifications:openTasks'>
  onRecordsChanged: Subscribe<'records:changed'>
  searchRecords: Invoke<'recordViews:search'>
  findRecords: Invoke<'recordViews:find'>
  findRecordsHome: Invoke<'recordViews:findHome'>
  getRecordCard: Invoke<'recordViews:card'>
  getRecordsForFile: Invoke<'recordViews:forFile'>
  getConsultationTopics: Invoke<'recordViews:topics'>
  lookOnSite: Invoke<'seenOnSite:look'>
  keepSeenOnSite: Invoke<'seenOnSite:keep'>
  getRecordLineage: Invoke<'recordViews:lineage'>
  getRecordsTablePage: Invoke<'recordsTable:page'>
  readAfterMeeting: Invoke<'afterMeeting:read'>
  noteAfterMeeting: Invoke<'afterMeeting:note'>
  getOutboundMail: Invoke<'outboundMail:get'>
  getOutboundMailRecipients: Invoke<'outboundMail:recipients'>
  updateOutboundMail: Invoke<'outboundMail:update'>
  addOutboundMailRecipient: Invoke<'outboundMail:addRecipient'>
  sendOutboundMail: Invoke<'outboundMail:send'>
  resolveOutboundMail: Invoke<'outboundMail:resolve'>
  discardOutboundMail: Invoke<'outboundMail:discard'>
  openOutboundMailAttachment: Invoke<'outboundMail:openAttachment'>
  readOutboundMailAttachmentPages: Invoke<'outboundMail:attachmentPages'>
  removeOutboundMailAttachment: Invoke<'outboundMail:removeAttachment'>
  getReplyRecipients: Invoke<'outboundMail:replyRecipients'>
  createReplyDraft: Invoke<'outboundMail:createReply'>
  gitPreview: Invoke<'git:preview'>
  gitGenerateSummary: Invoke<'git:generateSummary'>
  gitRevertFile: Invoke<'git:revertFile'>
  gitFileDiff: Invoke<'git:fileDiff'>
  gitCommitFileDiff: Invoke<'git:commitFileDiff'>
  gitListFiles: Invoke<'git:listFiles'>
  gitUnsharedLargeFiles: Invoke<'git:unsharedLargeFiles'>
  gitGrep: Invoke<'git:grep'>
  gitLog: Invoke<'git:log'>
  gitSetupCompanyRemote: Invoke<'git:setupCompanyRemote'>
  gitInspectCompanyFolder: Invoke<'git:inspectCompanyFolder'>
  getMyDepartments: Invoke<'companySetup:myDepartments'>
  getMyAffiliation: Invoke<'companySetup:myAffiliation'>
  getDefaultParentFolder: Invoke<'companySetup:defaultParentFolder'>
  openWorkingFolder: Invoke<'companySetup:openWorkingFolder'>
  onSetupProgress: Subscribe<'setup:progress'>

  // Sparse checkout
  sparseGetExclusions: Invoke<'git:sparseGetExclusions'>
  sparseSetExclusions: Invoke<'git:sparseSetExclusions'>
  sparseUncommittedChanges: Invoke<'git:sparseUncommittedChanges'>
  folderSizes: Invoke<'git:folderSizes'>
  reservedPathRefusal: Invoke<'privateFolders:reservedPathRefusal'>
  onSparseProgress: Subscribe<'sparse:progress'>
  gitBinaryStatus: Invoke<'git:getBinaryStatus'>

  // Backup
  backupList: Invoke<'backup:list'>
  backupRestore: Invoke<'backup:restore'>
  backupOpenFolder: Invoke<'backup:openFolder'>

  // Chat server (for useChat transport)
  getChatServerInfo: Invoke<'chat-server:getInfo'>
  markOwnWords: Invoke<'chat:markOwnWords'>
  beginRelay: Invoke<'relay:begin'>
  requeueRelay: Invoke<'relay:requeue'>
  settleRelay: Invoke<'relay:settle'>
  onRelayOffer: Subscribe<'relay:offer'>
  onRelayWithdrawn: Subscribe<'relay:withdrawn'>
  getRelayCards: Invoke<'relay:cards'>
  pressRelayCard: Invoke<'relay:press'>
  withdrawRelayCard: Invoke<'relay:withdraw'>
  onRelayChanged: Subscribe<'relay:changed'>
  claimHiddenStart: Invoke<'chat:hiddenClaim'>
  reportHiddenStatus: Invoke<'chat:hiddenStatus'>
  onHiddenStart: Subscribe<'chat:hiddenStart'>
  onChatServerInfo: Subscribe<'chat-server:info'>

  // Consultations in windows of their own
  openChatWindow: Invoke<'chatWindow:open'>
  focusChatWindow: Invoke<'chatWindow:focus'>
  listChatWindows: Invoke<'chatWindow:list'>
  closeChatWindows: Invoke<'chatWindow:closeAll'>
  onChatWindowsChanged: Subscribe<'chatWindow:changed'>
  getChatWindowContext: Invoke<'chatWindow:getContext'>
  reportChatWindowStatus: Invoke<'chatWindow:reportStatus'>
  openFileInMainWindow: Invoke<'chatWindow:openFile'>
  onFileRequestedFromChatWindow: Subscribe<'chatWindow:fileRequested'>
  onCloseRequested: Subscribe<'app:closeRequested'>
  answerCloseRequest: Invoke<'app:closeResponse'>
  onAppCommandRequest: Subscribe<'appCommand:request'>
  answerAppCommand: Invoke<'appCommand:respond'>
  saveReplyPage: Invoke<'replyPage:save'>
  reportStartup: Invoke<'startup:report'>
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // 「クラウドで動かす」 (設定): whether the member's subscription is connected, and ［クラウドに自分の契約をつなぐ］.
  getCloudRunnerStatus: Invoke<'cloudRunner:status'>
  connectCloudRunner: Invoke<'cloudRunner:connect'>
  disconnectCloudRunner: Invoke<'cloudRunner:disconnect'>
  // The Slack connection (設定 → Slack): the member's view only, never a token or the sign-in URL.
  getSlackStatus: Invoke<'slack:status'>
  connectSlack: Invoke<'slack:connect'>
  startConsent: Invoke<'consent:start'>
  disconnectSlack: Invoke<'slack:disconnect'>
  setSlackFeature: Invoke<'slack:setFeature'>
  connectGoogleAll: Invoke<'google:connectAll'>
  markGoogleSeen: Invoke<'google:markSeen'>
  getGoogleRelay: Invoke<'google:relay'>
  setGoogleRelay: Invoke<'google:setRelay'>
  setGoogleArchive: Invoke<'google:setArchive'>
  decideDriveOverwrite: Invoke<'google:decideDriveOverwrite'>
  markSlackSeen: Invoke<'slack:markSeen'>
  getRecordThread: Invoke<'threads:get'>
  callPluginBridge: Invoke<'plugins:bridge'>
  openPluginOutside: Invoke<'plugins:openOutside'>
  makePluginDocument: Invoke<'plugins:makeDocument'>
  getPluginScreens: Invoke<'plugins:screens'>
  onPluginsChanged: Subscribe<'plugins:changed'>
  publishSkillToCompany: Invoke<'skillShelf:publish'>
  editCompanySkillLocally: Invoke<'skillShelf:editLocally'>
  restoreCompanySkill: Invoke<'skillShelf:restoreCompany'>
  requestCompanySkill: Invoke<'skillShelf:requestPublish'>
  skillAskState: Invoke<'skillAsk:state'>
  askManagerForSkill: Invoke<'skillAsk:ask'>
  placeAskedSkill: Invoke<'skillAsk:place'>
  openCompanySkillBackup: Invoke<'skillShelf:openBackup'>
  onSkillShelfChanged: Subscribe<'skillShelf:changed'>
  stopDrivePick: Invoke<'tasks:cancelDrivePick'>
  setGoogleDrive: Invoke<'google:setDrive'>
  getDriveTrustedFolders: Invoke<'google:driveTrustedFolders'>
  untrustDriveFolder: Invoke<'google:untrustDriveFolder'>
  getWritingStyle: Invoke<'writingStyle:status'>
  setWritingStyleEnabled: Invoke<'writingStyle:setEnabled'>
  rebuildWritingStyle: Invoke<'writingStyle:rebuild'>
  updateWritingStyle: Invoke<'writingStyle:update'>
  removeWritingStyle: Invoke<'writingStyle:remove'>
  // lane A ▲
  // lane B ▼
  getHandedConsultations: Invoke<'tomari:handedConsultations'>
  observeTomariHandoff: Invoke<'tomari:observeHandoff'>
  getTomariSettings: Invoke<'tomari:settings'>
  setTomariSettings: Invoke<'tomari:setSettings'>
  getContact: Invoke<'inbox:contact'>
  finishContact: Invoke<'inbox:finishContact'>
  undoContactFinish: Invoke<'inbox:undoContact'>
  getContactArchived: Invoke<'inbox:contactArchived'>
  restoreContactDraft: Invoke<'inbox:restoreDraft'>
  getInsightsState: Invoke<'insights:state'>
  refreshInsights: Invoke<'insights:refresh'>
  markInsight: Invoke<'insights:mark'>
  getInsightTuning: Invoke<'insights:tuning'>
  setInsightTuning: Invoke<'insights:setTuning'>
  onInsightsChanged: Subscribe<'insights:changed'>
  isTomariShown: Invoke<'tomari:shown'>
  openTomari: Invoke<'tomari:open'>
  setTomariOnScreen: Invoke<'tomari:onScreen'>
  reportChatAttention: Invoke<'chatAttention:report'>
  getTomariSession: Invoke<'tomari:getSession'>
  saveTomariSession: Invoke<'tomari:saveSession'>
  flushTomariSession: (...args: SyncArgs<'tomari:flushSession'>) => ChatSaveReceipt
  getTomariView: Invoke<'tomari:view'>
  setTomariMemoLine: Invoke<'tomari:setMemoLine'>
  forgetTomariMemoLine: Invoke<'tomari:forgetMemoLine'>
  forgetAllTomari: Invoke<'tomari:forgetAll'>
  continueTomari: Invoke<'tomari:continue'>
  onTomariChanged: Subscribe<'tomari:changed'>
  getTomariAsked: Invoke<'tomari:asked'>
  answerTomariAsked: Invoke<'tomari:answer'>
  askTomariSummary: Invoke<'tomari:askSummary'>
  getTomariHandedCards: Invoke<'tomari:handedCards'>
  getTomariMade: Invoke<'tomari:made'>
  openTomariMade: Invoke<'tomari:openMade'>
  pressTomariFinish: Invoke<'tomari:finish'>
  tomariCardAnswered: Invoke<'tomari:cardAnswered'>
  tomariClearAsked: Invoke<'tomari:clearAsked'>
  getTomariReviewTarget: Invoke<'tomari:reviewTarget'>
  handTomariReview: Invoke<'tomari:reviewHandOff'>
  watchDecide: Invoke<'inbox:decideWatch'>
  getDecideState: Invoke<'inbox:decide'>
  getDecideAiDone: Invoke<'inbox:decideAiDone'>
  markNeedsReply: Invoke<'inbox:needsReply'>
  onDecideChanged: Subscribe<'inbox:decideChanged'>
  // lane B ▲
  // lane C ▼
  getBrowserSites: Invoke<'browser:sites'>
  openBrowserSite: Invoke<'browser:open'>
  clearBrowserLogin: Invoke<'browser:clearLogin'>
  onBrowserChanged: Subscribe<'browser:changed'>
  listBrowserPlans: Invoke<'browserPlans:list'>
  getBrowserPlan: Invoke<'browserPlans:get'>
  runBrowserPlan: Invoke<'browserPlans:run'>
  cancelBrowserPlan: Invoke<'browserPlans:cancel'>
  confirmBrowserExecution: Invoke<'browserPlans:confirm'>
  getBrowserInspection: Invoke<'browserLines:card'>
  getBrowserWriteCard: Invoke<'browserLines:writeCard'>
  confirmBrowserWriteValue: Invoke<'browserLines:confirmValue'>
  runBrowserWrite: Invoke<'browserLines:runWrite'>
  confirmBrowserWrite: Invoke<'browserLines:confirmWrite'>
  cancelBrowserWrite: Invoke<'browserLines:cancelWrite'>
  allowBrowserWrite: Invoke<'browserLines:allowWrite'>
  pressBrowserWrite: Invoke<'browserLines:pressWrite'>
  actOnCardReminder: Invoke<'browserLines:reminder'>
  getRecordReminders: Invoke<'reminders:onRecord'>
  getChaseCard: Invoke<'reminders:chaseCard'>
  actOnRecordReminder: Invoke<'reminders:act'>
  listWaitingBrowserCards: Invoke<'browserLines:waiting'>
  onWaitingBrowserCardsChanged: Subscribe<'browserLines:waitingChanged'>
  decideBrowserStop: Invoke<'browserLines:decide'>
  getOperatorQuestion: Invoke<'browserLines:question'>
  replyToOperator: Invoke<'browserLines:reply'>
  getBrowserList: Invoke<'browserLists:card'>
  actBrowserList: Invoke<'browserLists:act'>
  getBrowserPc: Invoke<'browserDevice:get'>
  registerBrowserPc: Invoke<'browserDevice:register'>
  withdrawBrowserPc: Invoke<'browserDevice:withdraw'>
  getBrowserSiteReadiness: Invoke<'browserDevice:readiness'>
  askAdminsForBrowserSite: Invoke<'browserDevice:ask'>
  getBrowserRecording: Invoke<'browserRecording:get'>
  startBrowserRecording: Invoke<'browserRecording:start'>
  stopBrowserRecording: Invoke<'browserRecording:stop'>
  editBrowserRecording: Invoke<'browserRecording:edit'>
  sendBrowserRecording: Invoke<'browserRecording:send'>
  discardBrowserRecording: Invoke<'browserRecording:discard'>
  makeCompanySkill: Invoke<'browserShow:makeCompanySkill'>
  companySkillState: Invoke<'browserShow:companySkillState'>
  showExample: Invoke<'browserShow:example'>
  myBrowserAccess: Invoke<'browserAccess:mine'>
  decideBrowserAccess: Invoke<'browserAccess:decide'>
  browserAccessConsultation: Invoke<'browserAccess:consultation'>
  runQuestion: Invoke<'runQuestions:card'>
  workStoryCard: Invoke<'workStory:card'>
  myRunQuestions: Invoke<'runQuestions:mine'>
  listPluginStepTurns: Invoke<'aiTurns:pluginTurns'>
  listPersonSteps: Invoke<'pluginSteps:onRecord'>
  startPersonStep: Invoke<'pluginSteps:start'>
  readStepDeliverables: Invoke<'pluginSteps:deliverables'>
  rewriteParagraph: Invoke<'documents:rewriteParagraph'>
  undoParagraph: Invoke<'documents:undoParagraph'>
  readStepContinuation: Invoke<'pluginSteps:continuation'>
  continueStep: Invoke<'pluginSteps:continue'>
  // lane C ▲
}
