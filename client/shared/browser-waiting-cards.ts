// 「ブラウザ操作」's cards that wait for the member now (automation redesign 12-23 §3-2, PR 9): a write run's card on this
// PC that holds the work until the person presses — ［申請する］ for a write they send from ACB, ［任せる］ for the plan, or
// ［書いてよい］ about a write outside the run's promise. Each has a time after which nothing is sent, so the card is listed
// in 受け箱 and above a business plugin's screen too, not only in the consultation it was made in (which may run behind
// the shown one). Only the site and the button's word are listed: what the site showed stays on the card itself.
// A stopped card that asks the member something is on the same list, for its consultation alone: only there can they answer.
// Pure: no Electron, no React.

/** What the card waits for: the person's press of what is sent, their ［任せる］ on the plan, their answer to an ask, or a list's next step. */
export type BrowserPressKind = 'press' | 'approve' | 'ask' | 'list'

/**
 * Or a stopped card's question: ［そのまま進める］／［やめる］ (`decide`), ［開いてログインする］ (`login`). The answer is the
 * member's own message to the consultation, so the card opened anywhere else has no button.
 */
export type BrowserWaitingKind = BrowserPressKind | 'decide' | 'login'

export interface BrowserWaitingCard {
  /** The card's reference (`bf_…`, a list's `bq_…`), the same the consultation's card is opened by. */
  cardId: string
  kind: BrowserWaitingKind
  /** The site, as the card names it. */
  host: string
  /** The press's button word (`press` only; else null). */
  verb: string | null
  /** When the card stops waiting (nothing is sent after it), ISO; null when not known. */
  until: string | null
  /** When it began to wait, ISO (the list's order: the oldest first). */
  since: string
}

/** A waiting card whose buttons work wherever it is opened: what 受け箱 and the strip above a plugin's screen list. */
export type BrowserPressableCard = BrowserWaitingCard & { kind: BrowserPressKind }
export const pressableAnywhere = (cards: readonly BrowserWaitingCard[]): BrowserPressableCard[] =>
  cards.filter((c): c is BrowserPressableCard => c.kind !== 'decide' && c.kind !== 'login')

export type BrowserWaitingListResult = { ok: true; cards: BrowserWaitingCard[] } | { ok: false; message: string }

/** The words a row says (「自動の仕事」画面の言葉の正 12-23 §4, 「申請の用意ができた」). */
export const BROWSER_WAITING_WORDS = {
  source: 'ブラウザ操作',
  title: {
    press: (host: string) => `${host} に出す準備ができました`,
    approve: (host: string) => `${host} でする作業を確かめてください`,
    ask: (host: string) => `${host} への書き込みを確かめてください`,
    list: (host: string) => `${host} に入れている一覧が、あなたを待っています`,
  },
  line: {
    press: (verb: string) => `中身を確かめて、［${verb}］を押してください。押すまで送りません。`,
    approve: 'AI が下見した中身を確かめて、［任せる］を押してください。押すまで書きません。',
    ask: 'この作業の約束にない書き込みです。書いてよいか答えてください。答えるまで送りません。',
    list: 'カードを開いて、続きを確かめてください。それまで、次の行は送りません。',
  },
  until: (hhmm: string) => `${hhmm} を過ぎると送らずに終わります。`,
  badge: '確かめを待っています',
  open: '確かめる…',
  /** The strip above a business plugin's screen. */
  stripHeading: 'あなたの確かめを待っているブラウザの作業があります',
} as const

const hhmm = (iso: string | null): string => {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })
}

/** A waiting card's title and line, in the members' words. */
export function browserWaitingText(card: BrowserPressableCard): { title: string; line: string } {
  const W = BROWSER_WAITING_WORDS
  const title = W.title[card.kind](card.host)
  const first = card.kind === 'press' ? W.line.press(card.verb ?? '申請する') : W.line[card.kind]
  const time = hhmm(card.until)
  return { title, line: time ? `${first}${W.until(time)}` : first }
}
