/**
 * 「ブラウザ操作」 asked for in a consultation that cannot do it yet: the card that says what the person does next (why it
 * cannot: browser-not-ready.ts). The tools stay offered (electron/browser-request/pc-first.ts), a call of one stops with
 * fixed words, and the app — never the AI's text — puts this card into the reply: ［この PC を登録する］ from here, and the
 * asked work goes on without being asked again.
 *
 * The registration itself is unchanged (shared/browser-device.ts, the server decides): the card presses the same button
 * Settings has. The card keeps no state: what this PC is now is read when it is seen.
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import { operatingAgents, type BrowserNotReady } from './browser-not-ready'

/** `unknown` draws no card. */
export type BrowserPcCardWhy = Exclude<BrowserNotReady, 'unknown'>
const CARD_WHYS: Readonly<Record<BrowserPcCardWhy, true>> = { agent: true, register: true, waiting: true, again: true, cannot: true }

interface CardBase { id: string; companyId: string; conversationId: string | null; at: string }
/** `why`: what stopped the call then (what this PC is now is read when the card is seen); `agent`: that AI's name. */
export type BrowserPcCardRef = CardBase & ({ why: 'agent'; agent: string } | { why: Exclude<BrowserPcCardWhy, 'agent'> })

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed). */
export function readBrowserPcCard(data: unknown): BrowserPcCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40)) return undefined
  if (typeof d.why !== 'string' || !Object.prototype.hasOwnProperty.call(CARD_WHYS, d.why)) return undefined
  const why = d.why as BrowserPcCardWhy
  const base: CardBase = { id: d.id, companyId: d.companyId, conversationId: str(d.conversationId, 200) ? d.conversationId : null, at: d.at }
  if (why !== 'agent') return { ...base, why }
  return str(d.agent, 60) ? { ...base, why, agent: d.agent } : undefined
}

export const BROWSER_PC_CARD = appCardKind({ partType: 'data-browser-pc', idPrefix: 'browser-pc', field: 'browserPcs', read: readBrowserPcCard })

export const BROWSER_PC_CARD_WORDS = Object.freeze({
  heading: 'ブラウザ操作を使う準備',
  stopped: '準備がまだのため、サイトは開かずに止まっています。',
  /** The consultation went on after this card (or a later card took its place): nothing on it is pressed again. */
  wentOn: 'この件は先へ進みました。',
  waiting: '管理者の確認を待っています。',
  label: (name: string) => `「${name}」という名前で登録します。`,
  agent: (agent: string) => `この相談の AI（${agent}）では、ブラウザ操作ができません。相談のメニューの「相談の設定（使う AI）」で ${operatingAgents()} に替えると、ブラウザの仕事を頼めます。この PC の登録も要ることがあります。ほかの相談の AI も替わります。`,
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
