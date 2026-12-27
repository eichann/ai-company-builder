/**
 * 「サイトを使えるようにする」 in the app (server: shared/types/browser-access-requests.ts): the consultation AI shows a card for
 * the sites a request needs that the company has not registered, the person asks with one press, and an owner / admin
 * decides from their 受け箱 with one press.
 *
 * - The stored card holds only what the AI wrote (addresses, 見るだけ / 変えてよい, the reason). Everything else on it — the
 *   exact host, what to look out for, whether the press asks or decides — is read from the server when the card is seen.
 * - The AI only draws the card (`browser_site_ask`). The presses are IPC channels from the person's own window.
 * To drop it: this file, electron/features/browser/access.ts, electron/browser-request/site-ask-tool.ts,
 * src/features/browser-access/, and the inbox's one row (`browserAccess`).
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import { BROWSER_REQUEST_SERVER } from './browser-plans'
import {
  BROWSER_ACCESS_LEVELS, type BrowserAccessAsk, type BrowserAccessCard, type BrowserAccessPreview, type BrowserAccessRequestView, type BrowserAccessSite, type BrowserAccessStop,
} from '../../shared/types/browser-access-requests'

export const BROWSER_SITE_ASK_TOOL = 'browser_site_ask'
export const BROWSER_SITE_ASK_TOOL_ID = `mcp__${BROWSER_REQUEST_SERVER}__${BROWSER_SITE_ASK_TOOL}`

/** The server's own limits, said here so a card it would refuse is not drawn. */
const SITES_MAX = 10
export const PURPOSE_MAX = 120
const ADDRESS_MAX = 2048
export const BROWSER_ACCESS_REQUEST_ID_RE = /^bar_[0-9a-f]{32}$/

/** One line a person can read: no control or direction character (it would show otherwise than it reads). */
export const purposeOf = (v: unknown): string | null => {
  const text = typeof v === 'string' ? v.trim() : ''
  return text && text.length <= PURPOSE_MAX && !/[\p{C}\p{Zl}\p{Zp}]/u.test(text) ? text : null
}

/** What is asked for, by its shape (the server reads the address); null: not one. */
export function readAccessAsks(raw: unknown): BrowserAccessAsk[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SITES_MAX) return null
  const out: BrowserAccessAsk[] = []
  for (const r of raw as unknown[]) {
    const a = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>
    const purpose = purposeOf(a.purpose)
    if (typeof a.address !== 'string' || !a.address.trim() || a.address.length > ADDRESS_MAX || !purpose) return null
    if (!(BROWSER_ACCESS_LEVELS as readonly unknown[]).includes(a.level)) return null
    out.push({ address: a.address.trim(), level: a.level as BrowserAccessAsk['level'], purpose })
  }
  return out
}

export interface BrowserAccessCardRef {
  id: string
  companyId: string
  conversationId: string | null
  /** As the AI wrote them: the reason is the person's to change before they press. */
  asks: BrowserAccessAsk[]
  at: string
}
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

export function readBrowserAccessCard(data: unknown): BrowserAccessCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  const asks = readAccessAsks(d.asks)
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40) || !asks) return undefined
  return { id: d.id, companyId: d.companyId, conversationId: str(d.conversationId, 200) ? d.conversationId : null, asks, at: d.at }
}

export const BROWSER_ACCESS_CARD = appCardKind({ partType: 'data-browser-access', idPrefix: 'browser-access', field: 'browserAccessAsks', read: readBrowserAccessCard })

/** What the asker's card shows now (main → renderer). */
export type BrowserAccessAskState =
  /** Not asked yet. `pcLabel`: the name this PC is registered under with the press (null: it is registered already). */
  | { kind: 'ask'; preview: BrowserAccessPreview; pcLabel: string | null; wentOn: boolean }
  | { kind: 'asked'; request: BrowserAccessRequestView; wentOn: boolean }
  /** `retry`: reading again may help. */
  | { kind: 'refused'; text: string; retry: boolean }

/** `said`: why the press did nothing; `state` is the card to read now (absent: the one on screen stays). */
export type BrowserAccessPressResult = { ok: true; state: BrowserAccessAskState } | { ok: false; said: string; state?: BrowserAccessAskState }

/** The presses of the asker's card, each naming the card it is on. */
export type BrowserAccessAskCall =
  | { kind: 'read'; cardId: string; asks: BrowserAccessAsk[] }
  /** `seen`: the preview on screen. */
  | { kind: 'ask'; cardId: string; asks: BrowserAccessAsk[]; seen: string }
  | { kind: 'withdraw'; cardId: string }
  /** ［続きを頼む］ pressed: never offered again on this PC. */
  | { kind: 'wentOn'; cardId: string; asks: BrowserAccessAsk[] }

export function readAccessAskCall(v: unknown): BrowserAccessAskCall | null {
  if (!v || typeof v !== 'object') return null
  const c = v as Record<string, unknown>
  if (!str(c.cardId, 200)) return null
  if (c.kind === 'withdraw') return { kind: 'withdraw', cardId: c.cardId }
  const asks = readAccessAsks(c.asks)
  if (!asks) return null
  if (c.kind === 'read' || c.kind === 'wentOn') return { kind: c.kind, cardId: c.cardId, asks }
  return c.kind === 'ask' && str(c.seen, 200) ? { kind: 'ask', cardId: c.cardId, asks, seen: c.seen } : null
}

/** An owner / admin's card (main → renderer). */
export type BrowserAccessDecideResult = { ok: true; request: BrowserAccessRequestView } | { ok: false; said: string; request?: BrowserAccessRequestView }

export const BROWSER_ACCESS_WORDS = Object.freeze({
  label: 'サイトを使えるようにするお願い',
  askTitle: 'このサイトは、まだ使えません',
  askLine: '下の内容で、管理者に頼めます。',
  decideOwnLine: 'あなたが押すと、その場で使えるようになります。',
  site: 'サイト',
  level: 'AI ができること',
  levels: { read: '見るだけ', write: '見る・入力や変更もする' },
  purpose: '使う理由',
  purposeHint: 'AI が書いた案です。直せます。',
  purposeEmpty: '使う理由を書いてください。',
  purposeOfAsker: '申請した人の説明',
  pc: '使う PC',
  pcToo: (label: string) => `${label}（一緒に登録します）`,
  pcWaits: (label: string) => `${label}（押すと使えるようになります）`,
  pcWaitsAdmin: (label: string) => `${label}（管理者が決めると使えるようになります）`,
  ask: '管理者に頼む',
  allow: '使えるようにする',
  decline: '見送る',
  withdraw: 'お願いを取り下げる',
  goOn: '続きを頼む',
  resumed: '続きを頼みました。',
  readAgain: 'もう一度読む',
  busy: '進めています…',
  loading: '確かめています…',
  waitingTitle: '管理者の返事を待っています',
  waitingLine: '決まったら、受け箱に知らせが届きます。',
  appliedTitle: '使えるようになりました',
  declinedTitle: '見送りになりました',
  declinedLine: (who: string) => `理由は、${who}さんに聞いてください。`,
  withdrawnTitle: 'お願いを取り下げました',
  readyTitle: 'もう使えるようになっています',
  decidedBy: (who: string) => `${who}さんが決めました`,
  admin: '管理者',
  someone: '以前のメンバー',
  decideTitle: (who: string) => `${who}さんが、サイトを使いたいと頼んでいます`,
  /** Why it waits, to a member who only asks (the server's words tell an admin what to do). */
  stopsAsker: {
    'off': 'ブラウザ操作は、会社かあなたの設定でオフになっています。管理者に相談してください。',
    'no-pc': 'この PC は、まだ登録されていません。',
    'pc-stopped': 'この PC は、ブラウザ操作に使えないように止められています。',
    'pc-stopped-before': 'この PC は、前に止められています。管理者が PC を確かめてから決めます。',
    'site-limit': '会社で使えるサイトの数が、上限になっています。管理者がほかのサイトを外してから決めます。',
    'site': '管理者が、ほかのサイトの設定も確かめてから決めるサイトがあります。',
  } satisfies Record<BrowserAccessStop['code'], string>,
  // What must always be in sight on both cards.
  opensToAll: (hosts: string) => `使えるようにすると、会社のみんなの AI が ${hosts} を見られるようになります。`,
  liftsYou: (host: string) => `あなたは今、${host} を「使わない」になっています。使えるように戻ります。`,
  lifts: (who: string, host: string) => `${who}さんは今、${host} を「使わない」になっています。押すと、使えるように戻ります。`,
  alike: (host: string, like: string) => `${host} は、会社で使っている ${like} とよく似ています。違うサイトではないか、確かめてください。`,
  alikeAsked: (host: string, like: string) => `${host} は、一緒に頼んでいる ${like} とよく似ています。違うサイトではないか、確かめてください。`,
  otherLetters: (host: string) => `${host} は、英字に見える別の文字を使っていることがあります。正しいサイトか、確かめてください。`,
  moreOthers: 'ほかの人への影響',
  moreOthersText: 'ほかの人の AI は、見るだけです。入力や変更ができるのは、管理者がそう決めた人だけです。',
  moreLater: 'あとから変える',
  moreLaterText: '管理画面の「ブラウザ操作」で、いつでも外せます。',
  moreLaterAsker: '管理者が、いつでも外せます。',
  moreAddress: 'AI が書いた住所',
  failed: 'サーバーにつながりませんでした。少し待ってから、もう一度お試しください。',
  unsure: '頼めたかどうか、確かめられませんでした。つながったら［もう一度読む］を押してください。',
  changed: '見ている間に、設定が変わりました。まだ何も頼んでいません。読み直したので、確かめてから押してください。',
  signedOut: 'サインインが変わったので、ここで止めました。サイトのお願いは送っていません。',
  tooEarly: '内容を確かめてから、もう一度押してください。',
  askAdmin: 'このサイトは、会社のブラウザ操作にまだ登録されていません。管理者に伝えてください。',
  notHere: 'この画面からは進められません。',
  /** The member's message when the work goes on (fixed words, sent as the conversation's ordinary message). */
  resume: 'サイトを使えるようになりました。さっき止まったところから、頼んだ仕事の続きをお願いします。',
  /** What the AI is told (fixed words; it learns neither the press nor the decision). */
  ai: {
    shown: 'カードを出しました。押すのはユーザー本人です（あなたは頼むことも決めることもできません）。カードを見て押すよう短く伝えて、ここで止まってください。ほかの道具で代わりにしないでください。使えるようになったら、ユーザーが続きを頼みます。',
    /** A server without this door, or one that cannot draw the card now: what was said before this card existed. */
    noCard: 'このサイトは、会社のブラウザ操作にまだ登録されていません。ユーザーに、管理者に頼んで、管理画面の「ブラウザ操作」でこのサイトを登録してもらうよう伝えてください。',
    ready: 'このサイトは、もう使えるようになっています。ユーザーに伝えて、同じ頼みをもう一度してもらってください（次の返事から使えます）。',
    refused: (text: string) => `カードを出せませんでした：${text}`,
    badInput: '頼み方が正しくありません。sites に、サイトの住所（https:// で始まるもの）、level（read か write）、purpose（使う理由を1行、120文字まで）を入れてください。',
    once: 'カードは、もう出しています。ユーザーが押すのを待ってください。',
  },
})
const W = BROWSER_ACCESS_WORDS

/** Stops the asker's own press settles (the PC is registered with it). */
const WITH_THE_PRESS: ReadonlySet<string> = new Set(['no-pc', 'pc-stopped'])

/**
 * What is out of the ordinary on a card, always in sight. `who`: the asker's name for an owner / admin, null on the asker's
 * own card (`decides`: an owner / admin's, who can settle what stands in the way).
 */
export function accessAlerts(card: Pick<BrowserAccessCard, 'sites' | 'stops'> & { decides?: boolean }, who: string | null): string[] {
  const opens = card.sites.filter(s => s.opensToAll).map(s => s.host)
  return [
    ...(who !== null ? card.stops.map(s => s.words) : card.stops.filter(s => !WITH_THE_PRESS.has(s.code)).map(s => (card.decides ? s.words : W.stopsAsker[s.code]))),
    ...card.sites.flatMap(s => [
      ...s.alike.map(a => (a.registered ? W.alike : W.alikeAsked)(s.host, a.host)),
      ...(s.otherLetters ? [W.otherLetters(s.host)] : []),
      ...(s.personLevel === 'none' ? [who === null ? W.liftsYou(s.host) : W.lifts(who, s.host)] : []),
    ]),
    ...(opens.length > 0 ? [W.opensToAll(opens.join('・'))] : []),
  ]
}

/**
 * Whether the asker's press does anything now: an owner / admin's own decides, so nothing may stand in its way; a member's
 * asks, and what only an admin can settle about a site is theirs to see.
 */
export const mayAsk = (p: BrowserAccessPreview): boolean => {
  const stands = p.stops.filter(s => !WITH_THE_PRESS.has(s.code))
  return p.decides ? stands.length === 0 : !stands.some(s => s.code === 'off')
}

/** Still pending, but everything it asks for is there already (settled by another request, or on the admin console). */
export const accessSettled = (r: BrowserAccessRequestView): boolean => r.state === 'pending' && r.card?.ready === true

/** This PC is registered with the press (and the card says so). */
export const registersPc = (p: BrowserAccessPreview): boolean => p.pc.state === 'none' || p.pc.state === 'revoked'

/** The preview as a server with this whole door answers it; an older one (it said neither who decides nor why not) is as none. */
export const wholePreview = (v: unknown): v is BrowserAccessPreview => {
  const p = v as Partial<BrowserAccessPreview> | null
  return !!p && typeof p.decides === 'boolean' && typeof p.seen === 'string' && Array.isArray(p.sites) && Array.isArray(p.stops) && p.stops.every(s => typeof s?.code === 'string')
}

/**
 * What a preview says of the sites and of the press, without this PC's part and the person's own words: registering the PC
 * with the press must change nothing else the person read.
 */
export function accessFacts(p: BrowserAccessPreview): string {
  const sites = p.sites.map((s: BrowserAccessSite) => ({ ...s, purpose: '' }))
  return JSON.stringify([p.decides, sites, p.stops.filter(s => s.code !== 'no-pc' && !s.code.startsWith('pc-'))])
}
