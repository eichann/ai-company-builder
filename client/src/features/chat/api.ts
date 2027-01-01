// The chat's access to the main process, as small ports over the IPC contract
// (src/shared/ipc/electron-api.ts), one per capability. Every function takes
// its port as the last parameter, defaulting to window.electronAPI.
import type { ElectronAPI, ElectronPort } from '../../shared/ipc/electron-api'
import type { OkWaiverGrantInput } from '../../../shared/approvals'
import type { ChatAttentionReport } from '../../../shared/chat-attention'
import type { ShareProposalCardRef } from '../../../shared/share-proposals'
import type { BundleChoicesResult } from '../../../shared/tasks'
import type { NudgeOutcome, NudgeProposalCardRef } from '../../../shared/nudge-proposals'
import type { RelayCardAnswer, RelayCardRef, RelayCardStatus } from '../../../shared/relay-card'
import { AI_ASKED_UNDO_STALE_CODES } from '../../../shared/ai-asked'
import { SETTLE_PROPOSAL_NOTE, type SettleItemNow, type SettleOutcome, type SettleProposalCardRef } from '../../../shared/settle-proposals'

/** Reading the chat history on this computer: summaries, one conversation, body search, changes. */
export type ChatHistoryReads = ElectronPort<'getChatSessionSummaries' | 'getChatSession' | 'searchChatSessions' | 'onChatHistoryChanged'>
/** Reading from the company server the やること / 案件 consultations are about (only what the member may read). */
export type ConsultationTopicReads = ElectronPort<'getConsultationTopics'>
/** 「同じ件」 of a record (memo 62): read with the member's session in main, ids only. */
export type SameMatterReads = ElectronPort<'getRecordLineage'>
/** Reading the consultations put away (「しまったもの」): a search of their words, and those about records. */
export type ArchivedChatReads = ElectronPort<'searchArchivedChatSessions' | 'getArchivedChatSessionsAbout' | 'getArchivedChatSessions' | 'getPreviousChatVersions'>
/** Putting consultations away (「しまう」) and back (［戻す］, a 「（前の版）」 copy): they leave the list and come back. */
export type ChatArchiveWrites = ElectronPort<'archiveChatSessions' | 'restoreChatSession' | 'restorePreviousChatVersion'>
/** What a pane's tabs hold (main never puts those away) and the blank tab's deletion (main decides on the live copy). */
export type ChatHoldingPort = ElectronPort<'reportHeldChatSessions'>
export type BlankChatDeletes = ElectronPort<'deleteChatSessionIfBlank'>
/** Writing the chat history on this computer: save, rename / pin, delete. */
export type ChatHistoryWrites = ElectronPort<'saveChatSession' | 'flushChatSession' | 'patchChatSession' | 'deleteChatSession'>
/** Reading a conversation's hand-off memo (this computer). */
export type HandoffReads = ElectronPort<'getHandoff' | 'onHandoffChanged'>
/**
 * Asking for the hand-off memo to be written: the member's AI reads the
 * conversation and summarises it, so the conversation leaves the computer.
 */
export type HandoffOutbound = ElectronPort<'updateHandoff' | 'completeHandoffTurn'>
/**
 * Reading this computer's AI setup: the chosen AI, whether Claude Code is installed
 * and signed in, the permission mode, the API key's status (never the key).
 */
export type AgentSetupReads = ElectronPort<'getAuthMode' | 'getClaudeCodeStatus' | 'hasApiKey' | 'getApiKeyStatus' | 'getPermissionMode' | 'getHelperModel'>
/**
 * Signing in to the member's own Claude Code: starts the official CLI's sign-in, which
 * opens Anthropic's page in the browser. The CLI keeps the login; nothing comes back but the outcome.
 */
export type ClaudeSignInOutbound = ElectronPort<'startClaudeSignIn' | 'cancelClaudeSignIn' | 'openClaudeSignInPage'>
/** Checking Codex: starts the member's Codex, which asks their ChatGPT account and model list. */
export type CodexStatusOutbound = ElectronPort<'getCodexStatus'>
/** Changing this computer's AI setup: which AI the chat uses, what it may do without asking. */
export type AgentSetupWrites = ElectronPort<'setAuthMode' | 'setPermissionMode' | 'setHelperModel'>
/** Storing the Anthropic API key (a secret, encrypted on this computer); no other port carries it. */
export type ApiKeyWrites = ElectronPort<'setApiKey'>
/** Questions and approval requests from the running AI. */
export type AgentQuestionReads = ElectronPort<'onAgentInteraction' | 'onAgentInteractionClosed' | 'getAgentInteractions' | 'onToolApprovalRequest'>
/** Answering the running AI: the answer lets it go on (an approval lets it run the command). */
export type AgentAnswers = ElectronPort<'respondAgentInteraction' | 'respondToolApproval'>
/** Where the embedded chat server listens on this computer, and its token. */
export type ChatServerReads = ElectronPort<'getChatServerInfo' | 'onChatServerInfo'>
/** Leaving the app: opening a URL in the member's browser. */
export type ChatOutbound = ElectronPort<'openExternal'>
/** Writing on this computer: a rich reply kept as a page in the member's 今日のフォルダ (main builds the path). */
export type ReplyPageWrites = ElectronPort<'saveReplyPage'>
/** Reading on this computer: whether a page kept earlier, or a file a reply names, is still there. */
export type FileThereReads = ElectronPort<'getStats'>

type Args<K extends keyof ElectronAPI> = ElectronAPI[K] extends (...args: infer A) => unknown ? A : never

/** The company's conversations without message bodies. */
export function getChatSessionSummaries(companyId: string, reads: ChatHistoryReads = window.electronAPI) {
  return reads.getChatSessionSummaries(companyId)
}

/** One conversation with its messages, or null when it is gone. */
export function getChatSession(companyId: string, sessionId: string, reads: ChatHistoryReads = window.electronAPI) {
  return reads.getChatSession(companyId, sessionId)
}

/** Ids of the conversations whose messages match (searched in the main process). */
export function searchChatSessions(companyId: string, query: string, reads: ChatHistoryReads = window.electronAPI) {
  return reads.searchChatSessions(companyId, query)
}

export function getConsultationTopics(companyId: string, recordIds: string[], reads: ConsultationTopicReads = window.electronAPI) {
  return reads.getConsultationTopics(companyId, recordIds)
}

/** How long a press waits for 「同じ件」 before it goes on with the record alone (as before memo 62). */
export const SAME_MATTER_WAIT_MS = 3_000

/**
 * The records of the same 件 as `recordId` (its origin lineage, the member's reads now), for ［この件を相談する］ /
 * 「相談する」 to find that 件's consultation. Offline, slow, an older server or app: none (the record alone counts).
 */
export async function readSameMatter(companyId: string, recordId: string, reads: SameMatterReads = window.electronAPI, waitMs = SAME_MATTER_WAIT_MS): Promise<string[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs) })
  try {
    const answer = await Promise.race([Promise.resolve().then(() => reads.getRecordLineage(companyId, recordId)).catch(() => null), late])
    return Array.isArray(answer?.ids) ? answer.ids.filter((id): id is string => typeof id === 'string') : []
  } catch { return [] } finally { clearTimeout(timer) }
}

/** Saves, patches and deletes from any tab; returns the unsubscribe. */
export function onChatHistoryChanged(callback: Args<'onChatHistoryChanged'>[0], reads: ChatHistoryReads = window.electronAPI) {
  return reads.onChatHistoryChanged(callback)
}

export function saveChatSession(companyId: string, session: Args<'saveChatSession'>[1], writes: ChatHistoryWrites = window.electronAPI) {
  return writes.saveChatSession(companyId, session)
}

/** Synchronous save (page unload, leaving a tab); throws the main process's error. */
export function flushChatSession(companyId: string, session: Args<'flushChatSession'>[1], writes: ChatHistoryWrites = window.electronAPI) {
  return writes.flushChatSession(companyId, session)
}

/** Changes a conversation's fields (title, pin, native agent session) without its messages. */
export function patchChatSession(companyId: string, sessionId: string, changes: Args<'patchChatSession'>[2], writes: ChatHistoryWrites = window.electronAPI) {
  return writes.patchChatSession(companyId, sessionId, changes)
}

export function deleteChatSession(companyId: string, sessionId: string, writes: ChatHistoryWrites = window.electronAPI) {
  return writes.deleteChatSession(companyId, sessionId)
}

/** Puts these consultations away; answers the ids put away (a pinned one, one with a draft or a running one stays). */
export function archiveChatSessions(companyId: string, sessionIds: string[], writes: ChatArchiveWrites = window.electronAPI) {
  return writes.archiveChatSessions(companyId, sessionIds)
}

/** The consultations put away whose words match (newest first, ≤ 50); null when a newer search replaced this one. */
export function searchArchivedChatSessions(companyId: string, query: string, reads: ArchivedChatReads = window.electronAPI) {
  return reads.searchArchivedChatSessions(companyId, query)
}

/** The consultations put away that are about these records (main topic or another link). Throws when they cannot be read now. */
export function getArchivedChatSessionsAbout(companyId: string, recordIds: string[], reads: ArchivedChatReads = window.electronAPI) {
  return reads.getArchivedChatSessionsAbout(companyId, recordIds)
}

/** 「しまったもの」: the newest put away (`linked`: only those linked to a record), how many, the last sweep's notice. */
export function getArchivedChatSessions(companyId: string, options: { limit: number; linked?: boolean }, reads: ArchivedChatReads = window.electronAPI) {
  return reads.getArchivedChatSessions(companyId, options)
}

/** Copies kept aside when two versions of one consultation differed (「（前の版）」). */
export function getPreviousChatVersions(companyId: string, reads: ArchivedChatReads = window.electronAPI) {
  return reads.getPreviousChatVersions(companyId)
}

/** ［戻す］: back to the list without opening it. */
export function restoreChatSession(companyId: string, sessionId: string, writes: ChatArchiveWrites = window.electronAPI) {
  return writes.restoreChatSession(companyId, sessionId)
}

/** A copy kept aside back to the list as a consultation of its own; its new id (null when it is gone). */
export function restorePreviousChatVersion(companyId: string, key: string, writes: ChatArchiveWrites = window.electronAPI) {
  return writes.restorePreviousChatVersion(companyId, key)
}

/** Tells main which consultations this pane's tabs hold now (all of them, each time they change). */
export function reportHeldChatSessions(companyId: string, page: string, pane: string, sessionIds: string[], port: ChatHoldingPort = window.electronAPI) {
  port.reportHeldChatSessions(companyId, page, pane, sessionIds)
}

/** Deletes it only when its stored copy is blank (main decides; one put away is never deleted). */
export function deleteChatSessionIfBlank(companyId: string, sessionId: string, writes: BlankChatDeletes = window.electronAPI) {
  return writes.deleteChatSessionIfBlank(companyId, sessionId)
}

export function getHandoff(companyId: string, sessionId: string, reads: HandoffReads = window.electronAPI) {
  return reads.getHandoff(companyId, sessionId)
}

/** Any conversation's memo changed; returns the unsubscribe. */
export function onHandoffChanged(callback: Args<'onHandoffChanged'>[0], reads: HandoffReads = window.electronAPI) {
  return reads.onHandoffChanged(callback)
}

/** The member asked for the memo now. */
export function updateHandoff(companyId: string, sessionId: string, outbound: HandoffOutbound = window.electronAPI) {
  return outbound.updateHandoff(companyId, sessionId)
}

/** A turn ended normally and is saved: the memo is brought up to date when it is due. */
export function recordHandoffTurn(companyId: string, sessionId: string, receipt: Args<'completeHandoffTurn'>[2], outbound: HandoffOutbound = window.electronAPI) {
  return outbound.completeHandoffTurn(companyId, sessionId, receipt)
}

export function getAuthMode(reads: AgentSetupReads = window.electronAPI) {
  return reads.getAuthMode()
}

/** `root`: the folder the chat runs in (its project settings count); without it the sign-in is unknown. */
export function getClaudeCodeStatus(root: string | undefined, reads: AgentSetupReads = window.electronAPI) {
  return reads.getClaudeCodeStatus(root)
}

export function startClaudeSignIn(root: string | undefined, outbound: ClaudeSignInOutbound = window.electronAPI) {
  return outbound.startClaudeSignIn(root)
}

export function cancelClaudeSignIn(outbound: ClaudeSignInOutbound = window.electronAPI) {
  return outbound.cancelClaudeSignIn()
}

/** Opens the sign-in page again when the browser did not open; main keeps its address. */
export function openClaudeSignInPage(outbound: ClaudeSignInOutbound = window.electronAPI) {
  return outbound.openClaudeSignInPage()
}

export function isApiKeySaved(reads: AgentSetupReads = window.electronAPI) {
  return reads.hasApiKey()
}

/** Whether a key is saved and its last four characters; the key never comes back. */
export function getApiKeyStatus(reads: AgentSetupReads = window.electronAPI) {
  return reads.getApiKeyStatus()
}

export function getPermissionMode(reads: AgentSetupReads = window.electronAPI) {
  return reads.getPermissionMode()
}

/** 「裏で働くAIのモデル」, saved on this computer. */
export function getHelperModel(reads: AgentSetupReads = window.electronAPI) {
  return reads.getHelperModel()
}

export function saveHelperModel(model: Args<'setHelperModel'>[0], writes: AgentSetupWrites = window.electronAPI) {
  return writes.setHelperModel(model)
}

export function getCodexStatus(outbound: CodexStatusOutbound = window.electronAPI) {
  return outbound.getCodexStatus()
}

export function saveAuthMode(mode: Args<'setAuthMode'>[0], writes: AgentSetupWrites = window.electronAPI) {
  return writes.setAuthMode(mode)
}

export function savePermissionMode(mode: Args<'setPermissionMode'>[0], writes: AgentSetupWrites = window.electronAPI) {
  return writes.setPermissionMode(mode)
}

export function saveApiKey(apiKey: string, writes: ApiKeyWrites = window.electronAPI) {
  return writes.setApiKey(apiKey)
}

/** A question from the AI; returns the unsubscribe. */
export function onAgentInteraction(callback: Args<'onAgentInteraction'>[0], reads: AgentQuestionReads = window.electronAPI) {
  return reads.onAgentInteraction(callback)
}

/** A question answered or cancelled elsewhere; returns the unsubscribe. */
export function onAgentInteractionClosed(callback: Args<'onAgentInteractionClosed'>[0], reads: AgentQuestionReads = window.electronAPI) {
  return reads.onAgentInteractionClosed(callback)
}

/** The questions still open for this window. */
export function getAgentInteractions(reads: AgentQuestionReads = window.electronAPI) {
  return reads.getAgentInteractions()
}

/** A dangerous command or private content going public waits for the member; returns the unsubscribe. */
export function onToolApprovalRequest(callback: Args<'onToolApprovalRequest'>[0], reads: AgentQuestionReads = window.electronAPI) {
  return reads.onToolApprovalRequest(callback)
}

/** True when main accepted the answer. */
export function respondAgentInteraction(id: string, response: Args<'respondAgentInteraction'>[1], answers: AgentAnswers = window.electronAPI) {
  return answers.respondAgentInteraction(id, response)
}

export function respondToolApproval(toolUseId: string, approved: boolean, answers: AgentAnswers = window.electronAPI) {
  return answers.respondToolApproval(toolUseId, approved)
}

/** Asking main to mark the words sent at the person's press as theirs for one turn (shared/own-words.ts). */
export type OwnWordsOutbound = ElectronPort<'markOwnWords'>

/** The mark's id, or null (no press main saw, another window, a failing call): then the turn is not theirs. */
export async function markOwnWords(companyId: string, conversationId: string, text: string, port: OwnWordsOutbound = window.electronAPI): Promise<string | null> {
  try { return (await port.markOwnWords(companyId, conversationId, text)).mark ?? null }
  catch { return null }
}

/** 「伝える」 (shared/relay.ts): words another consultation passed to one this window shows, and the tab's answers. */
export type RelayDeliveryPort = ElectronPort<'onRelayOffer' | 'onRelayWithdrawn' | 'beginRelay' | 'requeueRelay' | 'settleRelay'>

export function onRelayOffer(callback: Args<'onRelayOffer'>[0], port: RelayDeliveryPort = window.electronAPI) {
  return port.onRelayOffer(callback)
}

export function onRelayWithdrawn(callback: Args<'onRelayWithdrawn'>[0], port: RelayDeliveryPort = window.electronAPI) {
  return port.onRelayWithdrawn(callback)
}

/**
 * Main wrote 「送るところ」 and the tab may send now (`go`); `later`: not now, still the tab's (or the call failed);
 * `refused`: taken back, settled or another's — never sent.
 */
export async function beginRelay(relayId: string, companyId: string, sessionId: string, port: RelayDeliveryPort = window.electronAPI): Promise<'go' | 'later' | 'refused'> {
  try {
    const answer = await port.beginRelay(relayId, companyId, sessionId)
    return answer.ok === true ? 'go' : answer.wait === true ? 'later' : 'refused'
  } catch { return 'later' }
}

export async function requeueRelay(relayId: string, companyId: string, sessionId: string, port: RelayDeliveryPort = window.electronAPI): Promise<boolean> {
  try { return (await port.requeueRelay(relayId, companyId, sessionId)).ok === true }
  catch { return false }
}

export async function settleRelay(relayId: string, companyId: string, sessionId: string, outcome: 'delivered' | 'failed' | 'unsure', port: RelayDeliveryPort = window.electronAPI): Promise<boolean> {
  try { return (await port.settleRelay(relayId, companyId, sessionId, outcome)).ok === true }
  catch { return false }
}

/** The 「伝える」 card (shared/relay-card.ts) in the conversation the words come from: its relays now, and the presses. */
export type RelayCardPort = ElectronPort<'getRelayCards' | 'onRelayChanged' | 'markOwnWords' | 'pressRelayCard' | 'withdrawRelayCard'>

/** The cards' relays as main knows them (null: not answered — the card says so and offers nothing). */
export async function readRelayCards(companyId: string, sourceSessionId: string, relayIds: string[], port: RelayCardPort = window.electronAPI): Promise<Record<string, RelayCardStatus> | null> {
  try { return (await port.getRelayCards(companyId, sourceSessionId, relayIds)) ?? null }
  catch { return null }
}

export function onRelayChanged(callback: Args<'onRelayChanged'>[0], port: RelayCardPort = window.electronAPI) {
  return port.onRelayChanged(callback)
}

/**
 * ［伝える］: a mark for exactly the card's words at this real press (`chat:markOwnWords`), then main sends the words and
 * target it holds for the relay — never the card's copy (a copy that differs is refused).
 */
export async function pressRelayCard(card: RelayCardRef, port: RelayCardPort = window.electronAPI): Promise<RelayCardAnswer> {
  try {
    const mark = await markOwnWords(card.companyId, card.sourceSessionId, card.words, port)
    if (!mark) return { ok: false, reason: 'not-pressed' }
    return await port.pressRelayCard(card.id, card.companyId, card.sourceSessionId, mark)
  } catch { return { ok: false, reason: 'refused' } }
}

/** ［やめる］ / ［取り消す］. */
export async function withdrawRelayCard(card: RelayCardRef, port: RelayCardPort = window.electronAPI): Promise<RelayCardAnswer> {
  try { return await port.withdrawRelayCard(card.id, card.companyId, card.sourceSessionId) }
  catch { return { ok: false, reason: 'refused' } }
}

export function getChatServerInfo(reads: ChatServerReads = window.electronAPI) {
  return reads.getChatServerInfo()
}

/** The address again once the page has loaded; returns the unsubscribe. */
export function onChatServerInfo(callback: Args<'onChatServerInfo'>[0], reads: ChatServerReads = window.electronAPI) {
  return reads.onChatServerInfo(callback)
}

export function openInBrowser(url: string, outbound: ChatOutbound = window.electronAPI) {
  return outbound.openExternal(url)
}

/** Whether it is a file on this computer (false for a folder, and when main lets nobody open it). */
export async function fileIsHere(filePath: string, reads: FileThereReads = window.electronAPI) {
  return (await reads.getStats(filePath)).data?.isFile === true
}

export function saveReplyPage(rootPath: string, todayFolder: string, consultation: Args<'saveReplyPage'>[2], html: string, writes: ReplyPageWrites = window.electronAPI) {
  return writes.saveReplyPage(rootPath, todayFolder, consultation, html)
}

/**
 * The main window's consultation windows (「別ウィンドウで開く」, this computer):
 * open one or bring it to the front, list them with their status, close them
 * all (company switch, sign-out). Nothing leaves the computer.
 */
export type ChatWindowViews = ElectronPort<'openChatWindow' | 'focusChatWindow' | 'listChatWindows' | 'closeChatWindows' | 'onChatWindowsChanged'>
/** A consultation's own window: which consultation it shows, and its status for the main window's list. */
export type ChatWindowSelf = ElectronPort<'getChatWindowContext' | 'reportChatWindowStatus'>
/**
 * File links across windows: a consultation's window asks main to open a file
 * in the main window's editor (main checks it and brings the main window to
 * the front); the main window hears the checked path. Nothing leaves the computer.
 */
export type ChatWindowFiles = ElectronPort<'openFileInMainWindow' | 'onFileRequestedFromChatWindow'>

export function openChatWindow(sessionId: string, request: Args<'openChatWindow'>[1], views: ChatWindowViews = window.electronAPI) {
  return views.openChatWindow(sessionId, request)
}

export function focusChatWindow(sessionId: string, views: ChatWindowViews = window.electronAPI) {
  return views.focusChatWindow(sessionId)
}

export function listChatWindows(views: ChatWindowViews = window.electronAPI) {
  return views.listChatWindows()
}

export function closeChatWindows(views: ChatWindowViews = window.electronAPI) {
  return views.closeChatWindows()
}

/** Another window's status changed, or a window closed; returns the unsubscribe. */
export function onChatWindowsChanged(callback: Args<'onChatWindowsChanged'>[0], views: ChatWindowViews = window.electronAPI) {
  return views.onChatWindowsChanged(callback)
}

/** In a consultation's own window: what it shows (null in any other window). */
export function getChatWindowContext(self: ChatWindowSelf = window.electronAPI) {
  return self.getChatWindowContext()
}

export function reportChatWindowStatus(status: Args<'reportChatWindowStatus'>[0], self: ChatWindowSelf = window.electronAPI) {
  return self.reportChatWindowStatus(status)
}

/** In a consultation's own window: open a file of its company folder in the main window's editor. */
export function openFileInMainWindow(filePath: string, files: ChatWindowFiles = window.electronAPI) {
  return files.openFileInMainWindow(filePath)
}

/** In the main window: a consultation's window asked to open a file (checked by main); returns the unsubscribe. */
export function onFileRequestedFromChatWindow(callback: Args<'onFileRequestedFromChatWindow'>[0], files: ChatWindowFiles = window.electronAPI) {
  return files.onFileRequestedFromChatWindow(callback)
}

/**
 * The person's own actions on it, with their session (never the AI's token):
 * 「変更前の値を書き戻す」 writes to the outside system (the connector's); reconciling reads it again.
 */
export type PluginOperationOutbound = ElectronPort<'undoPluginOperation' | 'reconcilePluginOperation' | 'recreatePluginOperation'>

/**
 * 「確かめて送る」: what the member's own run on a task prepared (each item read as for its own card), and the one press —
 * with their session (never the AI's).
 */
export type PreparedSetOutbound = ElectronPort<'getPreparedSet' | 'pressPreparedSet' | 'getApproval' | 'getOutboundMail'>

/** The approval card: reading a request and the person's own acts on it, with their session (never the AI's). */
export type ApprovalOutbound = ElectronPort<'getApproval' | 'approveApproval' | 'sendBackApproval' | 'withdrawApproval' | 'sameAsApproval'>

export function getApproval(companyId: string, approvalId: string, outbound: ApprovalOutbound = window.electronAPI) {
  return outbound.getApproval(companyId, approvalId)
}

export function approveApproval(companyId: string, approvalId: string, hash: string, reason: string, join: string | null, outbound: ApprovalOutbound = window.electronAPI) {
  return outbound.approveApproval(companyId, approvalId, hash, reason, join)
}

export function sendBackApproval(companyId: string, approvalId: string, reason: string, outbound: ApprovalOutbound = window.electronAPI) {
  return outbound.sendBackApproval(companyId, approvalId, reason)
}

export function withdrawApproval(companyId: string, approvalId: string, outbound: ApprovalOutbound = window.electronAPI) {
  return outbound.withdrawApproval(companyId, approvalId)
}

/**
 * 「OK を省く」 (design 「承認から自動へ」 12/23): the card after an OK and the list 「OK を省いている決まり」, the person's own
 * presses with their session; ［元に戻す］ of a write that skipped their OK is the record's own undo.
 */
export type OkWaiverOutbound = ElectronPort<'getOkWaivers' | 'grantOkWaiver' | 'declineOkWaiver' | 'endOkWaiver' | 'stopAllOkWaivers' | 'undoTaskAction'>

export const getOkWaivers = (companyId: string, outbound: OkWaiverOutbound = window.electronAPI) => outbound.getOkWaivers(companyId)
export const grantOkWaiver = (companyId: string, input: OkWaiverGrantInput, outbound: OkWaiverOutbound = window.electronAPI) => outbound.grantOkWaiver(companyId, input)
export const declineOkWaiver = (companyId: string, type: string, rule: string, outbound: OkWaiverOutbound = window.electronAPI) => outbound.declineOkWaiver(companyId, type, rule)
export const endOkWaiver = (companyId: string, waiverId: string, outbound: OkWaiverOutbound = window.electronAPI) => outbound.endOkWaiver(companyId, waiverId)
export const stopAllOkWaivers = (companyId: string, outbound: OkWaiverOutbound = window.electronAPI) => outbound.stopAllOkWaivers(companyId)
/** ［元に戻す］ of a write that skipped the person's OK: the record's own undo of that version (refused when changed since). */
export const undoWaivedWrite = (companyId: string, recordId: string, version: number, versionNow: number, outbound: OkWaiverOutbound = window.electronAPI) =>
  outbound.undoTaskAction(companyId, recordId, version, versionNow)

/** 「承認して置く」 (approvals.md "Skills asked to be shared"): main fetches the fixed files, checks them against the hash shown, approves, then places them in the company folder. */
export type SkillPlaceOutbound = ElectronPort<'placeAskedSkill'>

export function placeAskedSkill(rootPath: string, approvalId: string, hash: string, reason: string, outbound: SkillPlaceOutbound = window.electronAPI) {
  return outbound.placeAskedSkill(rootPath, approvalId, hash, reason)
}

export function sameAsApproval(companyId: string, approvalId: string, recordId: string, linkMeeting: boolean, outbound: ApprovalOutbound = window.electronAPI) {
  return outbound.sameAsApproval(companyId, approvalId, recordId, linkMeeting)
}

export function undoPluginOperation(companyId: string, pluginId: string, operationId: string, conversationId: string | undefined, outbound: PluginOperationOutbound = window.electronAPI) {
  return outbound.undoPluginOperation(companyId, pluginId, operationId, conversationId)
}

export function reconcilePluginOperation(companyId: string, pluginId: string, operationId: string, outbound: PluginOperationOutbound = window.electronAPI) {
  return outbound.reconcilePluginOperation(companyId, pluginId, operationId)
}

/** 「もう一度作る」: without `confirm` the server answers the warning the person then confirms. */
export function recreatePluginOperation(companyId: string, pluginId: string, operationId: string, confirm: boolean, conversationId: string | undefined, outbound: PluginOperationOutbound = window.electronAPI) {
  return outbound.recreatePluginOperation(companyId, pluginId, operationId, confirm, conversationId)
}

/** 「どの案件の議事録ですか？」: the person links the minutes to a deal with their session (nothing goes to the outside system). */
export type MinutesBundleWrites = ElectronPort<'linkMinutesBundle' | 'declineMinutesBundle'>

export function linkMinutesBundle(companyId: string, minutesId: string, bundleId: string, writes: MinutesBundleWrites = window.electronAPI) {
  // The card's list was shown earlier: never replace a まとまり linked meanwhile (minutes.md "The card in a consultation").
  return writes.linkMinutesBundle(companyId, minutesId, bundleId, { onlyWhileUnlinked: true })
}

/** The member's open 案件・プロジェクト for the card when the server found no candidate (main's `tasks:bundles`: only what they read). */
export type MinutesBundleReads = ElectronPort<'getBundleChoices'>

export function readOpenBundles(companyId: string, reads: MinutesBundleReads = window.electronAPI): Promise<BundleChoicesResult> {
  return reads.getBundleChoices(companyId)
}

/** 「上書きする」 / 「やめる」 on the card for a Google document someone else edited: the person's press, with their session. */
export type DriveOverwriteWrites = ElectronPort<'decideDriveOverwrite'>

export function decideDriveOverwrite(companyId: string, confirmationId: string, action: 'confirm' | 'decline', trust = false, writes: DriveOverwriteWrites = window.electronAPI) {
  return writes.decideDriveOverwrite(companyId, confirmationId, action, trust)
}

/** 「まとまりはない（社内の会議など）」 from the consultation's card. */
export function declineMinutesBundle(companyId: string, minutesId: string, writes: MinutesBundleWrites = window.electronAPI) {
  return writes.declineMinutesBundle(companyId, minutesId)
}

/**
 * The mail card's own actions (outbound-mail.md): the person edits, sends (with the hash of the
 * version shown), settles an unknown send or discards — through main, with their session. Sending
 * reaches outside the company; 「メールを送る許可」 opens Google's page in the member's browser.
 */
export type MailOutbound = ElectronPort<'getOutboundMail' | 'getOutboundMailRecipients' | 'updateOutboundMail' | 'addOutboundMailRecipient' | 'sendOutboundMail' | 'resolveOutboundMail' | 'discardOutboundMail' | 'connectGoogle' | 'openOutboundMailAttachment' | 'readOutboundMailAttachmentPages' | 'removeOutboundMailAttachment'>

/** Reading one draft as the server holds it now (a task's 「AI が用意したもの」 shows the latest). */
export type MailReads = ElectronPort<'getOutboundMail'>
/** `listener` hears that this company's records, so a draft too, may have changed (`records:changed`: no content, only listens). */
export function onMailMayHaveChanged(companyId: string, listener: () => void, reads: Partial<ElectronPort<'onRecordsChanged'>> = window.electronAPI): () => void {
  return reads.onRecordsChanged?.(change => { if (change.companyId === companyId) listener() }) ?? (() => {})
}

export function getOutboundMail(companyId: string, messageId: string, reads: MailReads = window.electronAPI) {
  return reads.getOutboundMail(companyId, messageId)
}

/**
 * A reply written on a 連絡's card where no draft exists (inbox.md "The message and the reply on the card"): the 連絡's
 * thread and its people are read (nothing changes), and ［送る］ makes the member's own draft, which the mail card then
 * sends (`MailOutbound`). Reaches outside the company only through that send.
 */
export type ReplyTargetReads = ElectronPort<'getRecordThread' | 'getReplyRecipients'>
export type ReplyWrites = ElectronPort<'createReplyDraft'>

export function readReplyThread(companyId: string, interactionId: string, reads: ReplyTargetReads = window.electronAPI) {
  return reads.getRecordThread(companyId, interactionId)
}

export function readReplyRecipients(companyId: string, interactionId: string, reads: ReplyTargetReads = window.electronAPI) {
  return reads.getReplyRecipients(companyId, interactionId)
}

export function createReplyDraft(companyId: string, interactionId: string, reply: Args<'createReplyDraft'>[2], writes: ReplyWrites = window.electronAPI) {
  return writes.createReplyDraft(companyId, interactionId, reply)
}

/** The port the mail card uses (preview pages pass their own). */
export function preparedSetOutbound(): PreparedSetOutbound {
  return window.electronAPI
}

export function mailOutbound(): MailOutbound {
  return window.electronAPI
}

/** Asking the company server which services the member may use and their own keys (last 4 only): the chat's "no key" card. */
export type OwnKeyStatusReads = ElectronPort<'listOwnBrokerKeys'>

export function listOwnBrokerKeys(companyId: string, reads: OwnKeyStatusReads = window.electronAPI) {
  return reads.listOwnBrokerKeys(companyId)
}

/** The member's Google relay view (allowed / offered per service): the chat's 「Google の許可が要ります」 card. */
export type GoogleRelayReads = ElectronPort<'getGoogleRelay'>

export function getMyGoogleRelay(companyId: string, reads: GoogleRelayReads = window.electronAPI) {
  return reads.getGoogleRelay(companyId)
}

/** The company's 「自動で進める」 and its limits (AI turns run automatically: ai-turns.md). */
export type AutoTurnSettingsReads = ElectronPort<'getAutoTurnSettings'>
/**
 * Taking a record's AI turn and settling it afterwards: changes the shared record (one PC wins
 * the claim; an unfinished one goes back to 「AI の番」), with the AI's token or the session in main.
 */
export type AiTurnWrites = ElectronPort<'claimAiTurn' | 'settleAiTurn' | 'retryAiTurn'>
/** ［直すのをやめる］ of ［AI に直してもらう］: the server ends the correction, its AI stops. */
export type StopCorrectionPort = ElectronPort<'stopCorrection'>

export function getAutoTurnSettings(companyId: string, reads: AutoTurnSettingsReads = window.electronAPI) {
  return reads.getAutoTurnSettings(companyId)
}

/** The company's stop policy is confirmed by the server: without it no AI turn starts by itself (agent-stop.md). */
export type AiTurnStopReads = ElectronPort<'getAiTurnStopConfirmed'>

export function getAiTurnStopConfirmed(companyId: string, reads: AiTurnStopReads = window.electronAPI) {
  return reads.getAiTurnStopConfirmed(companyId)
}

/** `companyRoot`: the company folder, where a company Skill pinned as a plugin step's procedure is read (plugin-steps.md). */
export function claimAiTurn(companyId: string, recordId: string, expectedVersion: number, conversationId: string, companyRoot?: string, correction?: { words: string; run: string | null }, siteWindows?: string[], writes: AiTurnWrites = window.electronAPI) {
  return writes.claimAiTurn(companyId, recordId, expectedVersion, conversationId, companyRoot, correction, siteWindows)
}

export function stopCorrection(companyId: string, key: string, runId: string | null, port: StopCorrectionPort = window.electronAPI) {
  return port.stopCorrection(companyId, key, runId)
}

export function settleAiTurn(companyId: string, recordId: string, writes: AiTurnWrites = window.electronAPI) {
  return writes.settleAiTurn(companyId, recordId)
}

/** 「もう一度」 on the server's execution run (S10b): a run held for a person goes back to the AI. */
export function retryAiTurn(companyId: string, recordId: string, writes: AiTurnWrites = window.electronAPI) {
  return writes.retryAiTurn(companyId, recordId)
}

/**
 * 「AI が頼まれてしたこと」 (ai-asked.ts): ［取り消す］ is the member's own generic undo of the AI's entry, with their
 * session in main (`tasks:undo`) — the version it made, expected unchanged since. The AI has no path to it.
 */
export type AiAskedCardPort = ElectronPort<'undoTaskAction' | 'getRecordCard'>

export async function undoAiAsked(companyId: string, recordId: string, version: number, port: AiAskedCardPort = window.electronAPI) {
  const first = await port.undoTaskAction(companyId, recordId, version, version)
  if (first.success || first.code !== 'VERSION_CONFLICT') return first
  // A later entry of the same record (the AI fixed its 件名 and then its 目的, task version 16): undo this one at the
  // version the record has now — the server still refuses when that later entry changed the same values (CHANGED_SINCE).
  try {
    const now = await port.getRecordCard(companyId, recordId)
    const at = now.success ? now.card.version : undefined
    return typeof at === 'number' && at > version ? await port.undoTaskAction(companyId, recordId, version, at) : first
  } catch {
    return first
  }
}

/**
 * 「部署に出す案」 (share-proposals.ts): ［部署に出す］ is the member's own press — the task read again now with their session
 * (still theirs alone? still the version the card was made from?), then the app's `tasks:share` at exactly that version.
 * The AI has no path to it.
 */
export type ShareProposalPort = ElectronPort<'getRecordCard' | 'shareTask'>

export type ShareProposalOutcome = { kind: 'done' } | { kind: 'already' } | { kind: 'gone' } | { kind: 'changed' } | { kind: 'error'; text: string }

export async function pressShareProposal(card: ShareProposalCardRef, port: ShareProposalPort = window.electronAPI): Promise<ShareProposalOutcome> {
  let now
  try { now = await port.getRecordCard(card.companyId, card.recordId) } catch { now = null }
  if (!now || !now.success) return now && 'notFound' in now && now.notFound ? { kind: 'gone' } : { kind: 'error', text: now && !now.success ? now.error : 'サーバーにつながりませんでした。もう一度お試しください。' }
  if (!now.card.record.personal) return { kind: 'already' }
  // Shared exactly as the card was made (review of #896): changed since — by the AI or anyone — nothing is sent.
  if (now.card.version !== card.version) return { kind: 'changed' }
  const r = await port.shareTask(card.companyId, card.recordId, card.folder, card.version)
  if (r.success) return { kind: 'done' }
  if (r.code === 'NOT_PERSONAL') return { kind: 'already' }
  return r.code === 'VERSION_CONFLICT' ? { kind: 'changed' } : { kind: 'error', text: r.error }
}

/**
 * 「知らせる案」 (nudge-proposals.ts): ［知らせる］ is the member's own press — `POST /nudges` with their session in main, the
 * card's やること and colleague only (no words). The server decides; the outcome is what it answered. The AI has no path to it.
 */
export type NudgeProposalPort = ElectronPort<'sendNudge'>

const OFFLINE_TEXT = 'サーバーにつながりませんでした。もう一度お試しください。'

export async function pressNudgeProposal(card: NudgeProposalCardRef, port: NudgeProposalPort = window.electronAPI): Promise<NudgeOutcome> {
  try {
    return await port.sendNudge(card.companyId, card.recordId, card.person)
  } catch {
    return { kind: 'error', text: OFFLINE_TEXT }
  }
}

/** The name of a member the card names, read with the member's session (`gone`: not a member now; `unknown`: not read). */
export type MemberNamePort = ElectronPort<'getAbsences'>

export async function readMemberName(companyId: string, memberId: string, port: MemberNamePort = window.electronAPI): Promise<{ kind: 'name'; name: string } | { kind: 'gone' } | { kind: 'unknown' }> {
  let r
  try { r = await port.getAbsences(companyId) } catch { r = null }
  if (!r || !r.success || r.members.length === 0) return { kind: 'unknown' }
  const m = r.members.find(x => x.userId === memberId)
  return m ? { kind: 'name', name: m.name } : { kind: 'gone' }
}

/**
 * 「まとめて片づける案」 (settle-proposals.ts): every read and write is the member's own, with their session in main — the
 * titles and states read again as a plain read (`recordViews:topics`: never the card's 「開いた」 signal), each record to
 * settle read again (`recordViews:card`) and acted on through the app's `tasks:act` at exactly the card's version, and
 * ［取り消す］ the generic `tasks:undo` of the entry that press made. The AI has no path here.
 */
export type SettleProposalPort = ElectronPort<'getConsultationTopics' | 'getRecordCard' | 'actOnTask' | 'undoTaskAction'>

export async function readSettleItems(card: SettleProposalCardRef, port: Pick<SettleProposalPort, 'getConsultationTopics'> = window.electronAPI): Promise<Record<string, SettleItemNow>> {
  let r
  try { r = await port.getConsultationTopics(card.companyId, card.items.map(i => i.recordId)) } catch { r = null }
  const out: Record<string, SettleItemNow> = {}
  for (const item of card.items) {
    const topic = r?.success ? r.topics[item.recordId] : undefined
    const look = topic ? topic.own ?? topic.bundle : null
    out[item.recordId] = topic === undefined ? { kind: 'unknown' } : look ? { kind: 'seen', title: look.title, stateLabel: look.stateLabel ?? null } : { kind: 'unseen' }
  }
  return out
}

/**
 * The one press: each record of `targets` (`settleTargets`: ticked and shown), in the card's order, read again (a record changed since the card was made is
 * skipped, never acted on unseen) and acted on at the card's version. An unticked record is never read or touched.
 */
export async function pressSettleProposal(card: SettleProposalCardRef, targets: ReadonlySet<string>, port: Pick<SettleProposalPort, 'getRecordCard' | 'actOnTask'> = window.electronAPI): Promise<Record<string, SettleOutcome>> {
  const out: Record<string, SettleOutcome> = {}
  for (const item of card.items) {
    if (!targets.has(item.recordId)) { out[item.recordId] = { kind: 'untouched' }; continue }
    let now
    try { now = await port.getRecordCard(card.companyId, item.recordId) } catch { now = null }
    if (!now || !now.success) {
      out[item.recordId] = now && now.notFound ? { kind: 'gone' } : { kind: 'error', text: now && !now.success ? now.error : 'サーバーにつながりませんでした。もう一度お試しください。' }
      continue
    }
    if (now.card.version !== item.version) { out[item.recordId] = { kind: 'changed' }; continue }
    let r
    try { r = await port.actOnTask(card.companyId, item.recordId, { action: item.action, expectedVersion: item.version, note: SETTLE_PROPOSAL_NOTE }) } catch { r = null }
    if (!r) out[item.recordId] = { kind: 'error', text: 'サーバーにつながりませんでした。もう一度お試しください。' }
    else if (r.success) out[item.recordId] = { kind: 'done', undoVersion: r.entryVersion ?? null }
    else out[item.recordId] = r.code === 'VERSION_CONFLICT' ? { kind: 'changed' } : { kind: 'error', text: r.error }
  }
  return out
}

/**
 * ［取り消す］ of one record the press settled: the member's own undo of exactly that entry (as the AI-asked card's).
 * `stale`: undone already or changed since (no use pressing again); any other refusal may be tried again.
 */
export async function undoSettled(companyId: string, recordId: string, entryVersion: number, port: AiAskedCardPort = window.electronAPI): Promise<{ kind: 'undone' } | { kind: 'stale' } | { kind: 'retry'; text: string }> {
  let r
  try { r = await undoAiAsked(companyId, recordId, entryVersion, port) } catch { r = null }
  if (r?.success) return { kind: 'undone' }
  if (r?.code && AI_ASKED_UNDO_STALE_CODES.includes(r.code)) return { kind: 'stale' }
  return { kind: 'retry', text: r ? r.error : '取り消せませんでした。少し待ってから、もう一度押してください。' }
}

/** The record's state now, as the server answers it (null when it cannot be read): shown after a refused ［取り消す］. */
export async function aiAskedStateNow(companyId: string, recordId: string, port: AiAskedCardPort = window.electronAPI): Promise<string | null> {
  try {
    const r = await port.getRecordCard(companyId, recordId)
    return r.success ? r.card.record.stateLabel : null
  } catch {
    return null
  }
}

/**
 * The job proposal card (jobs.md "Member proposals" "The app (PR C)"): reading the candidate and the member's own presses —
 * 「これで管理者に出す」 and 「取り下げる」 — with their session in main. The AI has no path to these.
 */
export type JobProposalCardPort = ElectronPort<'getJobCandidate' | 'submitJobProposal' | 'withdrawJobProposal' | 'discardJobCandidate' | 'reviseJobCandidate'>

export function getJobCandidate(companyId: string, candidateId: string, port: JobProposalCardPort = window.electronAPI) {
  return port.getJobCandidate(companyId, candidateId)
}

export function submitJobProposal(companyId: string, candidateId: string, fingerprint: string, port: JobProposalCardPort = window.electronAPI) {
  return port.submitJobProposal(companyId, candidateId, fingerprint)
}

export function withdrawJobProposal(companyId: string, proposalId: string, port: JobProposalCardPort = window.electronAPI) {
  return port.withdrawJobProposal(companyId, proposalId)
}

export function discardJobCandidate(companyId: string, candidateId: string, port: JobProposalCardPort = window.electronAPI) {
  return port.discardJobCandidate(companyId, candidateId)
}

/** 「その場で直す」 (UX 段3 #13): the member's change on the card, the whole input and the fingerprint shown. Nothing else sends it. */
export function reviseJobCandidate(companyId: string, candidateId: string, fingerprint: string, input: Args<'reviseJobCandidate'>[3], port: JobProposalCardPort = window.electronAPI) {
  return port.reviseJobCandidate(companyId, candidateId, fingerprint, input)
}

/**
 * What the card offers to choose from (read on this computer only, never sent): the company folder's folders and its company
 * Skills' folders. The server decides whether a choice can be used (`JOB_CANDIDATE_PLACE`, `JOB_SKILL_MISSING`).
 */
export type JobProposalChoiceReads = ElectronPort<'readDirectoryTree' | 'readDirectory'>

export async function readCompanyFolders(rootPath: string, reads: JobProposalChoiceReads = window.electronAPI) {
  return reads.readDirectoryTree(rootPath, 2).catch(() => [])
}

export async function readCompanySkillFolders(rootPath: string, reads: JobProposalChoiceReads = window.electronAPI) {
  return reads.readDirectory(`${rootPath.replace(/\/+$/, '')}/.claude/skills`).catch(() => [])
}

/**
 * Consultations main asks the main window to start behind the shown one (main's `features/chat/hidden-starts.ts`):
 * the request, the tab's one claim (the first message, or null), and its status until it closes.
 */
export type HiddenStartPort = ElectronPort<'onHiddenStart' | 'claimHiddenStart' | 'reportHiddenStatus'>

export function onHiddenStart(callback: Args<'onHiddenStart'>[0], port: HiddenStartPort = window.electronAPI) {
  return port.onHiddenStart(callback)
}

export function claimHiddenStart(startId: string, conversationId: string, port: HiddenStartPort = window.electronAPI) {
  return port.claimHiddenStart(startId, conversationId)
}

export function reportHiddenStatus(startId: string, status: Args<'reportHiddenStatus'>[1], port: HiddenStartPort = window.electronAPI) {
  return port.reportHiddenStatus(startId, status)
}

/** The chat's Mac notification and the app's badge: which consultations want the member now (ids only; main decides). */
export type ChatAttentionOutbound = ElectronPort<'reportChatAttention'>
export function reportChatAttention(companyId: string, report: ChatAttentionReport, outbound: ChatAttentionOutbound = window.electronAPI) {
  return outbound.reportChatAttention(companyId, report)
}

/** ［見る］ on the row of an AI working in a site: that site's window comes to the front. */
export function openBrowserSite(companyId: string, host: string, site: ElectronPort<'openBrowserSite'> = window.electronAPI) {
  return site.openBrowserSite(companyId, host)
}

/** 「任せた催促」 of a record, the member's own, and their presses on it. */
export const recordReminders = (ports: ElectronPort<'getRecordReminders' | 'actOnRecordReminder'> = window.electronAPI) => ({ read: ports.getRecordReminders, act: ports.actOnRecordReminder })

export const chaseCard = (ports: ElectronPort<'getChaseCard'> = window.electronAPI) => ({ read: ports.getChaseCard })
