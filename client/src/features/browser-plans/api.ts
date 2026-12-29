// 「ブラウザ操作」 plan cards' access to the main process (agent-browser.md "The card, the IPC and the request
// tool"), as small ports by what they can do. Every function takes its port last (default window.electronAPI).
import type { ElectronPort } from '../../shared/ipc/electron-api'
import type { BrowserConfirmResult } from '../../../shared/browser-plans'
import type { BrowserWriteGetResult } from '../../../shared/browser-line-writes'
import type { ReminderCardAct, ReminderChoice, ReminderPorts } from '../../../shared/reminder-views'
import type { BrowserListAction } from '../../../shared/browser-list-card'

/** The calls of a card's 催促, each answered with the card as it then is. */
export type ReminderCalls = { press: (seq: number, choice: ReminderChoice) => Promise<BrowserWriteGetResult> }
  & { [K in keyof ReminderPorts]: (...args: Parameters<ReminderPorts[K]>) => Promise<BrowserWriteGetResult> }

/** Reading the member's own plans from the company server (and whether ［任せる］ can be pressed here). */
export type BrowserPlanReads = ElectronPort<'getBrowserPlan' | 'listBrowserPlans'>
/** ［任せる］: the app operates the site and sends the planned change. */
export type BrowserPlanOutbound = ElectronPort<'runBrowserPlan'>
/** ［やめる］ and the confirm: change the plan's state on the server only. */
export type BrowserPlanWrites = ElectronPort<'cancelBrowserPlan' | 'confirmBrowserExecution'>
/** 「開いてログインする」: the site's window on this computer. */
export type BrowserSiteWindow = ElectronPort<'openBrowserSite'>

export function getBrowserPlan(companyId: string, planId: string, reads: BrowserPlanReads = window.electronAPI) {
  return reads.getBrowserPlan(companyId, planId)
}

/** The inbox's rows: the member's own open plans and unsettled runs (empty while the switch is off on this PC). */
export function listBrowserPlans(companyId: string, reads: BrowserPlanReads = window.electronAPI) {
  return reads.listBrowserPlans(companyId)
}

export function runBrowserPlan(companyId: string, planId: string, contentHash: string, outbound: BrowserPlanOutbound = window.electronAPI) {
  return outbound.runBrowserPlan(companyId, planId, contentHash)
}

export function cancelBrowserPlan(companyId: string, planId: string, writes: BrowserPlanWrites = window.electronAPI) {
  return writes.cancelBrowserPlan(companyId, planId)
}

export function confirmBrowserExecution(companyId: string, executionId: string, result: BrowserConfirmResult, writes: BrowserPlanWrites = window.electronAPI) {
  return writes.confirmBrowserExecution(companyId, executionId, result)
}

export function openBrowserSite(companyId: string, host: string, site: BrowserSiteWindow = window.electronAPI) {
  return site.openBrowserSite(companyId, host)
}

/** Reading an inspection's card main holds in memory for the signed-in member (`browserLines:card`). */
export type BrowserInspectionReads = ElectronPort<'getBrowserInspection'>

export function getBrowserInspection(companyId: string, planId: string, reads: BrowserInspectionReads = window.electronAPI) {
  return reads.getBrowserInspection(companyId, planId)
}

/** Reading a write card main holds in memory for the signed-in member (`browserLines:writeCard`). */
export type BrowserWriteReads = ElectronPort<'getBrowserWriteCard'>
/** ［確かめた］ (a person's value) and ［済んでいた］［されていなかった］: the member's own answers. */
export type BrowserWriteAnswers = ElectronPort<'confirmBrowserWriteValue' | 'confirmBrowserWrite' | 'allowBrowserWrite' | 'pressBrowserWrite'>
/** ［そのまま進める］／［やめる］ on a stopped card: its fixed answer, kept in main (agent-browser.md "The stopped card's answer"). */
export type BrowserStopDecisions = ElectronPort<'decideBrowserStop'>
/** `{ answer }`: what the person chose or wrote to the operator's question (main keeps it; it is in no message). */
export type BrowserStopChoice = 'proceed' | 'stop' | 'login' | 'returned' | 'signedIn' | { answer: string }
/** ［任せる］: the app writes the plan to the site; ［やめる］ (a write run's card): it does not. */
export type BrowserWriteOutbound = ElectronPort<'runBrowserWrite' | 'cancelBrowserWrite'>

export function getBrowserWriteCard(companyId: string, cardId: string, reads: BrowserWriteReads = window.electronAPI) {
  return reads.getBrowserWriteCard(companyId, cardId)
}

export function confirmBrowserWriteValue(companyId: string, cardId: string, name: string, answers: BrowserWriteAnswers = window.electronAPI) {
  return answers.confirmBrowserWriteValue(companyId, cardId, name)
}

export function confirmBrowserWrite(companyId: string, cardId: string, result: 'done' | 'not_done', answers: BrowserWriteAnswers = window.electronAPI) {
  return answers.confirmBrowserWrite(companyId, cardId, result)
}

/** ［書いてよい］／［書かない］ about a write outside the run's promise, for the question shown (`seq`; agent-browser.md "The run's promise"). */
export function allowBrowserWrite(companyId: string, cardId: string, seq: number, allow: boolean, answers: BrowserWriteAnswers = window.electronAPI) {
  return answers.allowBrowserWrite(companyId, cardId, seq, allow)
}

/** The card's 催促 row: entrusted with the request's one press, or changed, allowed, entrusted afterwards and stopped. */
export type BrowserReminderCalls = ElectronPort<'pressBrowserWrite' | 'actOnCardReminder'>
export const cardReminderCalls = (companyId: string, cardId: string, calls: BrowserReminderCalls = window.electronAPI): ReminderCalls => {
  const act = (a: ReminderCardAct) => calls.actOnCardReminder(companyId, cardId, a)
  return {
    press: (seq, choice) => calls.pressBrowserWrite(companyId, cardId, seq, true, choice),
    revise: (hash, change) => act({ do: 'revise', hash, change }), permit: needs => act({ do: 'permit', needs }),
    entrust: hash => act({ do: 'entrust', hash }), stop: id => act({ do: 'stop', id }),
  }
}

/** ［申請する］ (true) or ［やめる］ (false) for a write the person sends from ACB, naming the registration the card showed. */
export function pressBrowserWrite(companyId: string, cardId: string, seq: number, pressed: boolean, answers: BrowserWriteAnswers = window.electronAPI) {
  return answers.pressBrowserWrite(companyId, cardId, seq, pressed)
}

export function decideBrowserStop(companyId: string, cardId: string, choice: BrowserStopChoice, decisions: BrowserStopDecisions = window.electronAPI) {
  return decisions.decideBrowserStop(companyId, cardId, choice)
}

/** The question of an operator still at work in a consultation, and the member's reply straight to it. */
export type OperatorQuestionPort = ElectronPort<'getOperatorQuestion' | 'replyToOperator'>

export function getOperatorQuestion(companyId: string, conversationId: string, port: OperatorQuestionPort = window.electronAPI) {
  return port.getOperatorQuestion(companyId, conversationId)
}

export function replyToOperator(companyId: string, conversationId: string, id: string, text: string, port: OperatorQuestionPort = window.electronAPI) {
  return port.replyToOperator(companyId, conversationId, id, text)
}

export function runBrowserWrite(companyId: string, cardId: string, contentHash: string, outbound: BrowserWriteOutbound = window.electronAPI) {
  return outbound.runBrowserWrite(companyId, cardId, contentHash)
}

export function cancelBrowserWrite(companyId: string, cardId: string, outbound: BrowserWriteOutbound = window.electronAPI) {
  return outbound.cancelBrowserWrite(companyId, cardId)
}

/** A list's card (the same input for many rows; `browserLists:card`) and what the member does on it. */
export type BrowserListReads = ElectronPort<'getBrowserList'>
export type BrowserListOutbound = ElectronPort<'actBrowserList'>

export function getBrowserList(companyId: string, cardId: string, reads: BrowserListReads = window.electronAPI) {
  return reads.getBrowserList(companyId, cardId)
}

export function actBrowserList(companyId: string, cardId: string, action: BrowserListAction, outbound: BrowserListOutbound = window.electronAPI) {
  return outbound.actBrowserList(companyId, cardId, action)
}

/** The member's write run cards that wait for them now (`browserLines:waiting`) and the signal that the list moved. */
export type BrowserWaitingReads = ElectronPort<'listWaitingBrowserCards' | 'onWaitingBrowserCardsChanged'>

export function listWaitingBrowserCards(companyId: string, reads: BrowserWaitingReads = window.electronAPI) {
  return reads.listWaitingBrowserCards(companyId)
}

export function onWaitingBrowserCardsChanged(listener: (change: { companyId: string }) => void, reads: BrowserWaitingReads = window.electronAPI) {
  return reads.onWaitingBrowserCardsChanged(listener)
}
