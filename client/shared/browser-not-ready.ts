/**
 * 「ブラウザ操作」 asked for in a consultation that cannot do it yet: the one place that decides **why**, what the AI gets
 * back, and what the call's row says to the person (nothing was opened). The card is browser-pc-card.ts. Pure.
 */
import type { BrowserPcView } from './browser-device'
import { AGENTS, type AgentId } from './agents/registry'
import { outputTexts, type ToolLine } from './tool-display'

/** Why the browser tools cannot run now: the consultation's AI has no operator, or this PC's registration. */
export type BrowserNotReady = 'agent' | 'register' | 'waiting' | 'again' | 'cannot' | 'unknown'

/**
 * The one rule. A PC that can never do it comes first (neither another AI nor a registration helps there), then the AI:
 * registering the PC would not help an AI that cannot operate a site. null: ready.
 */
export function browserNotReady(input: { agentOperates: boolean; pc: BrowserPcView['state'] }): BrowserNotReady | null {
  if (input.pc === 'unavailable') return 'cannot'
  if (!input.agentOperates) return 'agent'
  switch (input.pc) {
    case 'enabled': return null
    case 'none': return 'register'
    case 'pending': return 'waiting'
    case 'revoked': return 'again'
    case 'unknown': return 'unknown'
  }
}

/** The AIs that can operate a site, as members read them (the registry decides). */
export const operatingAgents = () => (Object.keys(AGENTS) as AgentId[]).filter(id => AGENTS[id].capabilities.browserOperator).map(id => AGENTS[id].label).join('・')

const NOT_ELSEWHERE = 'サイトは開いていません。ほかの道具で代わりにせず、ここで止まってください。'
const CARD_SAYS = '相談に、次にすることのカードを出しました。カードを見るようユーザーに短く伝えてください。続きを頼まれたら、同じ頼みをもう一度してください。'

/** What the AI gets back (fixed words). `unknown` draws no card: nothing on it could be pressed. */
export const BROWSER_NOT_READY_AI_WORDS: Readonly<Record<BrowserNotReady, string>> = Object.freeze({
  agent: `この相談の AI では、ブラウザ操作ができません（${operatingAgents()} のときだけできます）。${NOT_ELSEWHERE}${CARD_SAYS}`,
  register: `この PC は、ブラウザ操作に使う PC としてまだ登録されていません。${NOT_ELSEWHERE}${CARD_SAYS}`,
  waiting: `この PC の登録は、管理者の確認を待っています。${NOT_ELSEWHERE}${CARD_SAYS}`,
  again: `この PC でのブラウザ操作は止まっています。使うには登録し直しが必要です。${NOT_ELSEWHERE}${CARD_SAYS}`,
  cannot: `この PC では、ブラウザ操作を使えません（安全な保存ができません）。${NOT_ELSEWHERE}ユーザーにそう伝えてください。`,
  unknown: `サーバーにつながらず、この PC でブラウザ操作を使えるか確かめられませんでした。${NOT_ELSEWHERE}少し待ってから、もう一度頼むようユーザーに伝えてください。`,
})

/** What the call's row says instead of 「サイトを見ました」: no site was opened (fixed words). */
const NOT_OPENED: Readonly<Record<BrowserNotReady, string>> = Object.freeze({
  agent: 'サイトは開いていません（この相談の AI ではできません）',
  register: 'サイトは開いていません（準備がまだです）',
  waiting: 'サイトは開いていません（準備がまだです）',
  again: 'サイトは開いていません（準備がまだです）',
  cannot: 'サイトは開いていません（この PC では使えません）',
  unknown: 'サイトは開いていません（使えるか確かめられませんでした）',
})
const notOpenedLine = (label: string): ToolLine => ({ label, running: label, many: label, stopped: true })
export const isBrowserTool = (toolName: string) => toolName.startsWith('mcp__acb_browser__')

/** The line of a browser tool's call that opened nothing, from what it answered (the fixed words above); else undefined. */
export function browserNotOpenedLine(toolName: string, output: unknown): ToolLine | undefined {
  if (!isBrowserTool(toolName)) return undefined
  const why = (Object.keys(BROWSER_NOT_READY_AI_WORDS) as BrowserNotReady[]).find(w => outputTexts(output).some(t => t.trim() === BROWSER_NOT_READY_AI_WORDS[w]))
  return why && notOpenedLine(NOT_OPENED[why])
}

/** The same line back from a stored consultation, which keeps only the label. */
export const restoredNotOpenedLine = (toolName: string, label: unknown): ToolLine | undefined =>
  (isBrowserTool(toolName) && Object.values(NOT_OPENED).some(l => l === label) ? notOpenedLine(label as string) : undefined)
