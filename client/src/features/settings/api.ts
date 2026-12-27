// The settings panel's access to the main process, as small ports over the IPC
// contract (src/shared/ipc/electron-api.ts), one per capability. Every function
// takes its port as the last parameter, defaulting to window.electronAPI.
// The company .env holds secret values, so it has ports of its own, and even
// those never read a value back: only per name whether it is set.
import type { ElectronAPI, ElectronPort } from '../../shared/ipc/electron-api'
import type { GoogleFeature, GoogleRelayService } from '../../../shared/google'
import type { SlackFeature } from '../../../shared/slack'
import type { WorkSwitch } from '../../../shared/work-switches'
import type { RecordSwitch, RecordSwitchValue } from '../../../shared/record-switches'
import { textOrNull } from '../../../shared/file-text'
import type { TomariSettingsChange } from '../../../shared/tomari-settings'
import type { InsightTuning } from '../../../../shared/core/insights'
import type { BrowserRecordingEdit } from '../../../shared/browser-recorder'
import type { BrowserOperatorToolset } from '../../../shared/browser-operator-toolsets'
import { FULL_ACCESS_ROLES } from '../../../../shared/core/permissions'
import type { MeetingAutoReadMode } from '../../../../shared/core/minutes'
import type { WritingAudience, WritingStyle } from '../../../../shared/core/writing-style'
import { googlePermission } from '../../shared/lib/googlePermission'

/** Reading on this computer: which git binary the app runs. */
export type GitBinaryReads = ElectronPort<'gitBinaryStatus'>
/** Reading the company folder's .env: names, set or not, last four characters — never a value. */
export type CompanyEnvReads = ElectronPort<'getEnvStatus'>
/** Setting, replacing or removing names in the company folder's .env. */
export type CompanyEnvWrites = ElectronPort<'updateEnv'>
/** Reading the company folder's .gitignore. */
export type GitignoreReads = ElectronPort<'readFile'>
/** Writing the company folder's .gitignore. */
export type GitignoreWrites = ElectronPort<'writeFile'>
/** Asking the company server which companies the member belongs to, with their role in each. */
export type GitignoreEditorReads = ElectronPort<'getCompanies'>
/** Reading this computer's list of extra environment variable names the AI may see. */
export type AgentEnvReads = ElectronPort<'getAgentEnvPassthrough'>
/** Changing that list: widens or narrows what the AI's processes see on this computer. */
export type AgentEnvWrites = ElectronPort<'setAgentEnvPassthrough'>
/** Asking the company server for folder sizes (this computer's listing when offline). */
export type FolderSizeReads = ElectronPort<'folderSizes'>
/** Reading on this computer for the download choice: unsaved work in folders, download progress. */
export type DownloadChoiceReads = ElectronPort<'sparseUncommittedChanges' | 'onSparseProgress'>
/** Asking the company server which services the member may use and their own keys (last 4 only). */
export type OwnKeyReads = ElectronPort<'listOwnBrokerKeys'>
/** Sending one's own API key to the company server (once; it never comes back), or deleting it there. */
export type OwnKeyOutbound = ElectronPort<'saveOwnBrokerKey' | 'deleteOwnBrokerKey'>

/**
 * Moving a key from the company .env to the company server as one's own key: main reads the
 * value (never the renderer), sends it, and removes it from the .env only after the server kept it.
 */
export type EnvKeyMoveOutbound = ElectronPort<'moveEnvKeyToServer'>

export function getGitBinaryStatus(reads: GitBinaryReads = window.electronAPI) {
  return reads.gitBinaryStatus()
}

export function readCompanyEnvStatus(rootPath: string, reads: CompanyEnvReads = window.electronAPI) {
  return reads.getEnvStatus(rootPath)
}

/** A string sets or replaces that name, null removes it; names not listed stay as they are. */
export function updateCompanyEnv(rootPath: string, changes: Record<string, string | null>, writes: CompanyEnvWrites = window.electronAPI) {
  return writes.updateEnv(rootPath, changes)
}

const gitignorePath = (rootPath: string) => `${rootPath}/.gitignore`

/** The .gitignore's text, or null when there is none. */
export function readGitignore(rootPath: string, reads: GitignoreReads = window.electronAPI) {
  return reads.readFile(gitignorePath(rootPath)).then(textOrNull)
}

export function writeGitignore(rootPath: string, content: string, writes: GitignoreWrites = window.electronAPI) {
  return writes.writeFile(gitignorePath(rootPath), content)
}

/**
 * May this member edit the company .gitignore on the settings page? It applies to everyone
 * once synced, so only owners and admins get the editor; anyone else (or an unknown role:
 * offline, company not listed) sees it read-only. Only the page: sync's essentials and the
 * .env lines are still written for every member (large files and private skills now go to
 * .git/info/exclude), and the server does not check who changes the file yet
 * (.claude/rules/sync-guards.md "Shared files").
 */
export async function canEditCompanyGitignore(companyId: string, reads: GitignoreEditorReads = window.electronAPI): Promise<boolean> {
  try {
    const result = await reads.getCompanies()
    const role = result.success ? result.data?.find(c => c.id === companyId)?.role : undefined
    return role !== undefined && FULL_ACCESS_ROLES.has(role)
  } catch {
    return false
  }
}

export function getAgentEnvPassthrough(reads: AgentEnvReads = window.electronAPI) {
  return reads.getAgentEnvPassthrough()
}

export function setAgentEnvPassthrough(names: string[], writes: AgentEnvWrites = window.electronAPI) {
  return writes.setAgentEnvPassthrough(names)
}

/** Reading this computer's tool set for 「ブラウザ操作」's operator (agent-browser.md "The operator's tool sets"). */
export type BrowserToolsetReads = ElectronPort<'getBrowserOperatorToolset'>
/** Changing it on this computer: what the operator is told and how its answer is read, never what it may do. */
export type BrowserToolsetWrites = ElectronPort<'setBrowserOperatorToolset'>

export function getBrowserOperatorToolset(reads: BrowserToolsetReads = window.electronAPI) {
  return reads.getBrowserOperatorToolset()
}

export function setBrowserOperatorToolset(toolset: BrowserOperatorToolset, writes: BrowserToolsetWrites = window.electronAPI) {
  return writes.setBrowserOperatorToolset(toolset)
}

export function getFolderSizes(rootPath: string, companyId: string, folder: string, measure: string[], reads: FolderSizeReads = window.electronAPI) {
  return reads.folderSizes(rootPath, companyId, folder, measure)
}

/** Files with unsaved (uncommitted) changes inside folders about to be left out. */
export function findUncommittedChanges(rootPath: string, folders: string[], reads: DownloadChoiceReads = window.electronAPI) {
  return reads.sparseUncommittedChanges(rootPath, folders)
}

/** Bytes received while a download choice is applied; returns the unsubscribe. */
export function onDownloadProgress(
  callback: Parameters<ElectronAPI['onSparseProgress']>[0],
  reads: DownloadChoiceReads = window.electronAPI,
) {
  return reads.onSparseProgress(callback)
}

export function listOwnKeys(companyId: string, reads: OwnKeyReads = window.electronAPI) {
  return reads.listOwnBrokerKeys(companyId)
}

/** Registers or replaces the member's own key for `service`; the value is not kept here. */
export function saveOwnKey(companyId: string, service: string, secret: string, displayName: string | undefined, outbound: OwnKeyOutbound = window.electronAPI) {
  return outbound.saveOwnBrokerKey(companyId, service, secret, displayName)
}

export function deleteOwnKey(companyId: string, service: string, outbound: OwnKeyOutbound = window.electronAPI) {
  return outbound.deleteOwnBrokerKey(companyId, service)
}

/** Asking the company server about the member's Google permission (no token ever reaches the app). */
export type GoogleReads = ElectronPort<'getGoogleStatus'>
/** 「Google で許可」 (main opens Google's page in the browser) and 「許可をやめる」. */
export type GoogleOutbound = ElectronPort<'connectGoogle' | 'disconnectGoogle'>

/** Every answer is also told to `googlePermission`: a change re-reads today's calendar at once. */
export async function getGoogleStatus(companyId: string, reads: GoogleReads = window.electronAPI) {
  const r = await reads.getGoogleStatus(companyId)
  if (r?.success) googlePermission.seen(companyId, r.data)
  return r
}

export function connectGoogle(companyId: string, features: GoogleFeature[], outbound: GoogleOutbound = window.electronAPI) {
  return outbound.connectGoogle(companyId, features)
}

/** 「スプレッドシートを中継で使う」: the member's view and own records; 「やめる」 / back on (no consent). */
/** 「済んだメールを Gmail でもアーカイブする」 off / back on (the member's own switch; no consent). */
export type GoogleArchivePort = ElectronPort<'setGoogleArchive'>
export function setGoogleArchive(companyId: string, on: boolean, port: GoogleArchivePort = window.electronAPI) {
  return port.setGoogleArchive(companyId, on)
}

/** 「Drive で選んだものを読む・置く」 off / back on (the member's own switch; no consent). */
export type GoogleDrivePort = ElectronPort<'setGoogleDrive'>
export function setGoogleDrive(companyId: string, on: boolean, port: GoogleDrivePort = window.electronAPI) {
  return port.setGoogleDrive(companyId, on)
}

/** 「このフォルダはもう聞かない」 folders: the member's own list, and ［聞くように戻す］ (google-drive.md "Asking before a put"). */
export type DriveTrustPort = ElectronPort<'getDriveTrustedFolders' | 'untrustDriveFolder'>
export function getDriveTrustedFolders(companyId: string, port: DriveTrustPort = window.electronAPI) {
  return port.getDriveTrustedFolders(companyId)
}
export function untrustDriveFolder(companyId: string, folderId: string, port: DriveTrustPort = window.electronAPI) {
  return port.untrustDriveFolder(companyId, folderId)
}

export type GoogleRelayPort = ElectronPort<'getGoogleRelay' | 'setGoogleRelay'>

export function getGoogleRelay(companyId: string, port: GoogleRelayPort = window.electronAPI) {
  return port.getGoogleRelay(companyId)
}

export function setGoogleRelay(companyId: string, on: boolean, service: GoogleRelayService, port: GoogleRelayPort = window.electronAPI) {
  return port.setGoogleRelay(companyId, on, service)
}

export async function disconnectGoogle(companyId: string, outbound: GoogleOutbound = window.electronAPI) {
  const r = await outbound.disconnectGoogle(companyId)
  if (r?.success) googlePermission.seen(companyId, r.data)
  return r
}

/** Sends the .env key `name` to the server as one's own key; the .env loses it only once the server kept it. */
export function moveEnvKeyToServer(companyId: string, rootPath: string, name: string, outbound: EnvKeyMoveOutbound = window.electronAPI) {
  return outbound.moveEnvKeyToServer(companyId, rootPath, name)
}

/** 「クラウドで動かす」: whether the member's own subscription is connected to their cloud runner (never the login). */
export type CloudRunnerReads = ElectronPort<'getCloudRunnerStatus'>
/** ［クラウドに自分の契約をつなぐ］ (main opens the runner's page in the browser) and ［つながりを切る］. */
export type CloudRunnerOutbound = ElectronPort<'connectCloudRunner' | 'disconnectCloudRunner'>

export function getCloudRunnerStatus(companyId: string, reads: CloudRunnerReads = window.electronAPI) {
  return reads.getCloudRunnerStatus(companyId)
}

export function connectCloudRunner(companyId: string, outbound: CloudRunnerOutbound = window.electronAPI) {
  return outbound.connectCloudRunner(companyId)
}

export function disconnectCloudRunner(companyId: string, outbound: CloudRunnerOutbound = window.electronAPI) {
  return outbound.disconnectCloudRunner(companyId)
}

/** Asking the company server about the member's Slack permission (no token ever reaches the app). */
export type SlackReads = ElectronPort<'getSlackStatus'>
/** 「Slack で許可」 (main opens Slack's page in the browser), 「許可をやめる」 and the 知らせの DM switch. */
export type SlackOutbound = ElectronPort<'connectSlack' | 'disconnectSlack' | 'setSlackFeature'>

export function getSlackStatus(companyId: string, reads: SlackReads = window.electronAPI) {
  return reads.getSlackStatus(companyId)
}

export function connectSlack(companyId: string, features: SlackFeature[], outbound: SlackOutbound = window.electronAPI) {
  return outbound.connectSlack(companyId, features)
}

export function disconnectSlack(companyId: string, outbound: SlackOutbound = window.electronAPI) {
  return outbound.disconnectSlack(companyId)
}

export function setSlackFeature(companyId: string, feature: SlackFeature, on: boolean, outbound: SlackOutbound = window.electronAPI) {
  return outbound.setSlackFeature(companyId, feature, on)
}

/**
 * 「仕事の道具をつなぐ」: one Google consent for every feature the company offers (main opens
 * Google's page; the URL never comes here), and 「あとで」 per service (marks what is offered as shown).
 */
export type ConnectToolsOutbound = ElectronPort<'connectGoogleAll' | 'markGoogleSeen' | 'markSlackSeen'>

export function connectGoogleAll(companyId: string, outbound: ConnectToolsOutbound = window.electronAPI) {
  return outbound.connectGoogleAll(companyId)
}

export function markGoogleSeen(companyId: string, outbound: ConnectToolsOutbound = window.electronAPI) {
  return outbound.markGoogleSeen(companyId)
}

export function markSlackSeen(companyId: string, outbound: ConnectToolsOutbound = window.electronAPI) {
  return outbound.markSlackSeen(companyId)
}

/** AI に任せること: the member's own 受信を読む / AI が自動で進める, as the company server holds them. */
export type WorkSwitchReads = ElectronPort<'getWorkSwitches'>
/** Turning one of them on or off (the server refuses turning on what the company does not allow). */
export type WorkSwitchWrites = ElectronPort<'setWorkSwitch'>

export function getWorkSwitches(companyId: string, reads: WorkSwitchReads = window.electronAPI) {
  return reads.getWorkSwitches(companyId)
}

export function setWorkSwitch(companyId: string, which: WorkSwitch, on: boolean, writes: WorkSwitchWrites = window.electronAPI) {
  return writes.setWorkSwitch(companyId, which, on)
}

/** 「使う記録」: the member's own record switches, as the company server holds them (an older server: `unsupported`). */
export type RecordSwitchPort = ElectronPort<'getRecordSwitches' | 'setRecordSwitch'>

/**
 * A company's records signal (`records:changed`): a change of 「使う記録」 — the member's own in another app, or the
 * company's 最初の値 — sends it (tasks.md "Each member's record switches"), so what is held is read again.
 */
export function onRecordSwitchesMayChange(listener: (companyId: string) => void, port: Partial<ElectronPort<'onRecordsChanged'>> | undefined = window.electronAPI) {
  return port?.onRecordsChanged?.(change => listener(change.companyId)) ?? (() => {})
}

export function getRecordSwitches(companyId: string, port: Pick<RecordSwitchPort, 'getRecordSwitches'> | undefined = window.electronAPI) {
  return port.getRecordSwitches(companyId)
}

export function setRecordSwitch(companyId: string, which: RecordSwitch, value: RecordSwitchValue, port: Pick<RecordSwitchPort, 'setRecordSwitch'> | undefined = window.electronAPI) {
  return port.setRecordSwitch(companyId, which, value)
}

/** AI に任せること →「届いた議事録を AI が自動で読む」: the member's own choice, as the company server holds it. */
export type MeetingAutoReadSettingPort = ElectronPort<'getMeetingAutoRead' | 'setMeetingAutoRead'>

export function getMeetingAutoReadSetting(companyId: string, port: MeetingAutoReadSettingPort = window.electronAPI) {
  return port.getMeetingAutoRead(companyId)
}

export function setMeetingAutoReadSetting(companyId: string, mode: MeetingAutoReadMode, port: MeetingAutoReadSettingPort = window.electronAPI) {
  return port.setMeetingAutoRead(companyId, mode)
}

/** 「AI から自動の仕事を提案してもらう」: this PC's own setting for the member in this company. */
export type JobRepeatAskPort = ElectronPort<'getJobRepeatAsk' | 'setJobRepeatAsk'>

export function getJobRepeatAsk(companyId: string, port: JobRepeatAskPort = window.electronAPI) {
  return port.getJobRepeatAsk(companyId)
}

export function setJobRepeatAsk(companyId: string, on: boolean, port: JobRepeatAskPort = window.electronAPI) {
  return port.setJobRepeatAsk(companyId, on)
}

/** 「ブラウザ操作」: the sites the member may open now, and hearing that they changed. */
export type BrowserSiteReads = ElectronPort<'getBrowserSites' | 'onBrowserChanged'>
/** 「開いてログインする」 and 「ログインを消す」: a window on this computer and the site's login kept there. */
export type BrowserSiteActions = ElectronPort<'openBrowserSite' | 'clearBrowserLogin'>

export function getBrowserSites(companyId: string, reads: BrowserSiteReads = window.electronAPI) {
  return reads.getBrowserSites(companyId)
}

export function onBrowserChanged(listener: (change: { companyId: string }) => void, reads: BrowserSiteReads = window.electronAPI) {
  return reads.onBrowserChanged(listener)
}

export function openBrowserSite(companyId: string, host: string, actions: BrowserSiteActions = window.electronAPI) {
  return actions.openBrowserSite(companyId, host)
}

export function clearBrowserLogin(companyId: string, host: string, actions: BrowserSiteActions = window.electronAPI) {
  return actions.clearBrowserLogin(companyId, host)
}

/** A site's 準備の1枚 for AI writes and ［管理者に頼む］ (the server decides what is asked, and of whom). */
export type BrowserSiteReadinessPort = ElectronPort<'getBrowserSiteReadiness' | 'askAdminsForBrowserSite'>

export function getBrowserSiteReadiness(companyId: string, host: string, port: BrowserSiteReadinessPort = window.electronAPI) {
  return port.getBrowserSiteReadiness(companyId, host)
}

export function askAdminsForBrowserSite(companyId: string, host: string, port: BrowserSiteReadinessPort = window.electronAPI) {
  return port.askAdminsForBrowserSite(companyId, host)
}

/** 「この PC」: this PC's registration for 「ブラウザ操作」 (state and names only — main keeps the PC's key). */
export type BrowserPcPort = ElectronPort<'getBrowserPc' | 'registerBrowserPc' | 'withdrawBrowserPc'>

export function getBrowserPc(companyId: string, port: BrowserPcPort = window.electronAPI) {
  return port.getBrowserPc(companyId)
}

export function registerBrowserPc(companyId: string, label: string, port: BrowserPcPort = window.electronAPI) {
  return port.registerBrowserPc(companyId, label)
}

export function withdrawBrowserPc(companyId: string, port: BrowserPcPort = window.electronAPI) {
  return port.withdrawBrowserPc(companyId)
}

/** 「記録する」: the member's recording of a site (lines in their kept form — never a value). */
export type BrowserRecordingPort = ElectronPort<'getBrowserRecording' | 'startBrowserRecording' | 'stopBrowserRecording' | 'editBrowserRecording' | 'sendBrowserRecording' | 'discardBrowserRecording'>

export const browserRecordingCalls = (port: BrowserRecordingPort = window.electronAPI) => ({
  get: (companyId: string) => port.getBrowserRecording(companyId),
  start: (companyId: string, host: string) => port.startBrowserRecording(companyId, host),
  stop: (companyId: string) => port.stopBrowserRecording(companyId),
  edit: (companyId: string, change: BrowserRecordingEdit) => port.editBrowserRecording(companyId, change),
  send: (companyId: string) => port.sendBrowserRecording(companyId),
  discard: (companyId: string) => port.discardBrowserRecording(companyId),
})

/** 「返事の下書きを、わたしの書き方に合わせる」: the check and the member's own summaries, kept on this computer only. */
export type WritingStyleReads = ElectronPort<'getWritingStyle'>
/** Turning it on (main reads the member's sent messages through the server to make the summaries), correcting, removing. */
export type WritingStyleWrites = ElectronPort<'setWritingStyleEnabled' | 'rebuildWritingStyle' | 'updateWritingStyle' | 'removeWritingStyle'>

export function getWritingStyle(companyId: string, reads: WritingStyleReads = window.electronAPI) {
  return reads.getWritingStyle(companyId)
}

export const writingStyleCalls = (port: WritingStyleWrites = window.electronAPI) => ({
  setEnabled: (companyId: string, on: boolean) => port.setWritingStyleEnabled(companyId, on),
  rebuild: (companyId: string) => port.rebuildWritingStyle(companyId),
  update: (companyId: string, connectorId: string, audience: WritingAudience, style: WritingStyle) => port.updateWritingStyle(companyId, connectorId, audience, style),
  remove: (companyId: string, connectorId?: string, audience?: WritingAudience) => port.removeWritingStyle(companyId, connectorId ?? null, audience ?? null),
})

/** とまり's settings on this PC, the member's own (「とまりが覚え直すまでの長さ」, the key that calls とまり). */
export type TomariSettingsPort = ElectronPort<'getTomariSettings' | 'setTomariSettings' | 'isTomariShown'>

/** Whether とまり shows for the member in this company at all (main's one gate: a member of the company, 「とまりを使う」 on). */
export async function isTomariShown(companyId: string, port: TomariSettingsPort = window.electronAPI): Promise<boolean> {
  try { return (await port.isTomariShown(companyId)) === true } catch { return false }
}

export function getTomariSettings(port: TomariSettingsPort = window.electronAPI) {
  return port.getTomariSettings()
}

export function setTomariSettings(change: TomariSettingsChange, port: TomariSettingsPort = window.electronAPI) {
  return port.setTomariSettings(change)
}

/** 気づき's tuning on this PC (main keeps it per account × company: notifications.md "気づき in the app" "The member's tuning"). */
export type InsightTuningPort = ElectronPort<'getInsightTuning' | 'setInsightTuning'>

export function getInsightTuning(companyId: string, port: InsightTuningPort = window.electronAPI) {
  return port.getInsightTuning(companyId)
}

export function setInsightTuning(companyId: string, tuning: InsightTuning, port: InsightTuningPort = window.electronAPI) {
  return port.setInsightTuning(companyId, tuning)
}
