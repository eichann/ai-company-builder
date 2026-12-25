/**
 * 「ブラウザ操作」 asked for in a consultation that cannot do it yet: the one place that decides **why**, and the card that
 * says what the person does next. The tools stay offered (electron/browser-request/pc-first.ts), a call of one stops with
 * fixed words, and the app — never the AI's text — puts this card into the reply: ［この PC を登録する］ from here, and the
 * asked work goes on without being asked again.
 *
 * The registration itself is unchanged (shared/browser-device.ts, the server decides): the card presses the same button
 * Settings has. The card keeps no state: what this PC is now is read when it is seen.
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import type { BrowserPcView } from './browser-device'
import { AGENTS, type AgentId } from './agents/registry'

/** Why the browser tools cannot run now: the consultation's AI has no operator, or this PC's registration. */
export type BrowserNotReady = 'agent' | 'register' | 'waiting' | 'again' | 'cannot' | 'unknown'

/** The one rule. The AI first: registering the PC would not help an AI that cannot operate a site. null: ready. */
export function browserNotReady(input: { agentOperates: boolean; pc: BrowserPcView['state'] }): BrowserNotReady | null {
  if (!input.agentOperates) return 'agent'
  switch (input.pc) {
    case 'enabled': return null
    case 'none': return 'register'
    case 'pending': return 'waiting'
    case 'revoked': return 'again'
    case 'unavailable': return 'cannot'
    case 'unknown': return 'unknown'
  }
}

/** The AIs that can operate a site, as members read them (the registry decides). */
const operatingAgents = () => (Object.keys(AGENTS) as AgentId[]).filter(id => AGENTS[id].capabilities.browserOperator).map(id => AGENTS[id].label).join('・')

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

export interface BrowserPcCardRef {
  id: string
  companyId: string
  conversationId: string | null
  /** The consultation's AI (its name) when it is the one that cannot operate a site; absent: this PC's registration. */
  agent?: string
  at: string
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed). */
export function readBrowserPcCard(data: unknown): BrowserPcCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40)) return undefined
  if (d.agent !== undefined && !str(d.agent, 60)) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: str(d.conversationId, 200) ? d.conversationId : null,
    ...(str(d.agent, 60) ? { agent: d.agent } : {}), at: d.at,
  }
}

export const BROWSER_PC_CARD = appCardKind({ partType: 'data-browser-pc', idPrefix: 'browser-pc', field: 'browserPcs', read: readBrowserPcCard })

export const BROWSER_PC_CARD_WORDS = Object.freeze({
  heading: 'ブラウザ操作を使う準備',
  stopped: '準備がまだのため、サイトは開かずに止まっています。',
  label: (name: string) => `「${name}」という名前で登録します。`,
  agent: (agent: string) => `この相談の AI（${agent}）では、ブラウザ操作ができません。相談のメニューの「相談の設定（使う AI）」で ${operatingAgents()} に替えると、この相談のまま続けられます。`,
  agentGoOn: 'AI を替えたので、続きを頼む',
  goOn: '続きを頼む',
  resumed: '続きを頼みました。',
  /** A consultation's own window: the registration is taken from the main window only. */
  mainWindow: 'この PC の登録は、アプリのメインの画面の「設定」›「ブラウザ操作」からできます。',
  registeredGoOn: '登録したので、続きを頼む',
  loading: 'この PC の状態を確かめています…',
  /** The member's message when the work goes on (fixed words, sent as the conversation's ordinary message). */
  resume: 'ブラウザ操作の準備ができました。さっき止まったところから、頼んだ仕事の続きをお願いします。',
})
