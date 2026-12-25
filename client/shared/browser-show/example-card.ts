/**
 * 「やって見せてください」 (owner decisions 2026-12-23, ブラウザの「初回の見本から2周目の自動まで」 step 2): inside the
 * consultation, the AI asks the member to show the work once on a site. The card says what is still missing for the AI to
 * do it later (the server's 準備の1枚, `GET /browser-readiness`), whether the example really sends (the AI asked first
 * whether the site has a test category), and holds the recording from start to ［送る］ — no trip to Settings. Sending
 * makes the member's own Skill draft on the server; the AI's call that drew the card is answered with it and goes on.
 *
 * Pure: main, the renderer and tests use it. The card's words are the app's, never the AI's text.
 * Room kept (not built here): a no-send trial of the draft, and an example across several sites (another design, 12-23).
 */
import { appCardKind } from '../app-card'
import { browserRecordingLeftWords, type BrowserRecordingEdit } from '../browser-recorder'

export const SHOW_EXAMPLE_PART_TYPE = 'data-browser-show-example'

/** Whether the site has a test category the example can use (the AI asked the member first). */
export const SHOW_EXAMPLE_TEST = ['yes', 'none'] as const
export type ShowExampleTest = typeof SHOW_EXAMPLE_TEST[number]

/** One thing still missing before the AI can do this work itself: who does it, in the server's plain words. */
export interface ShowExampleLine { who: 'you' | 'admin' | 'maker' | 'person'; words: string }

export interface ShowExampleCardRef {
  id: string
  companyId: string
  /** The consultation the card belongs to: its presses are taken from the window showing it (or the main window). */
  conversationId: string | null
  host: string
  test: ShowExampleTest
  /** What the server said is still missing (at most 4), when the card was made. */
  lines: ShowExampleLine[]
  /** The admins were asked for the missing part before the card was drawn: the server's sentence (step 3). */
  asked?: string
  /** The window can hold every send (the server reads such a recording): pressing does not send. */
  hold?: true
  at: string
}

const HOST_RE = /^[a-z0-9.-]{1,253}$/
const WHO = new Set(['you', 'admin', 'maker', 'person'])
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed). */
export function readShowExampleCard(data: unknown): ShowExampleCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || typeof d.host !== 'string' || !HOST_RE.test(d.host) || !str(d.at, 40)) return undefined
  if (d.test !== 'yes' && d.test !== 'none') return undefined
  if (!Array.isArray(d.lines) || d.lines.length > 4) return undefined
  const lines: ShowExampleLine[] = []
  for (const l of d.lines) {
    if (!l || typeof l !== 'object') return undefined
    const { who, words } = l as Record<string, unknown>
    if (typeof who !== 'string' || !WHO.has(who) || !str(words, 300)) return undefined
    lines.push({ who: who as ShowExampleLine['who'], words })
  }
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    host: d.host, test: d.test, lines, ...(str(d.asked, 300) ? { asked: d.asked } : {}), ...(d.hold === true ? { hold: true as const } : {}), at: d.at,
  }
}

/** 「やって見せてください」. The app's card kind (app-card.ts). */
export const SHOW_EXAMPLE_CARD = appCardKind({ partType: SHOW_EXAMPLE_PART_TYPE, idPrefix: 'browser-show-example', field: 'browserShowExamples', read: readShowExampleCard })

/** The card's one channel to main (`browserShow:example`). Every call names the card: it acts on the recording that card started, no other. */
export type ShowExampleCall = { cardId: string } & (
  /** `decline`: ［やめる］ before showing anything: the AI's waiting call is answered at once (nothing was recorded). */
  /** `begin`: ［見せ始める］ in a held window; `front`: that window to the front. */
  | { kind: 'get' | 'stop' | 'send' | 'discard' | 'decline' | 'begin' | 'front' }
  /** `hold`: the card said every send is stopped; main then opens nothing else. */
  | { kind: 'start'; host: string; hold?: true }
  | { kind: 'edit'; change: BrowserRecordingEdit }
)

export function readShowExampleCall(v: unknown): ShowExampleCall | null {
  if (!v || typeof v !== 'object') return null
  const c = v as Record<string, unknown>
  if (!str(c.cardId, 200)) return null
  const cardId = c.cardId
  switch (c.kind) {
    case 'get': case 'stop': case 'send': case 'discard': case 'decline': case 'begin': case 'front': return { kind: c.kind, cardId }
    case 'start': return typeof c.host === 'string' && HOST_RE.test(c.host) && (c.hold === undefined || c.hold === true) ? { kind: 'start', host: c.host, cardId, ...(c.hold ? { hold: true as const } : {}) } : null
    case 'edit': return c.change && typeof c.change === 'object' ? { kind: 'edit', cardId, change: c.change as BrowserRecordingEdit } : null
    default: return null
  }
}

export const SHOW_EXAMPLE_WORDS = Object.freeze({
  heading: (host: string) => `やって見せてください：${host}`,
  intro: 'いつもの作業を、サイトの窓で1回通してやってください。AI が見て、次からは AI がやる手順にします。入力した値・パスワード・ログインの情報は記録しません。',
  testYes: '試験用の区分（試験用の名前やフォルダ）を使ってやってください。',
  testNone: 'このサイトには試験用の区分がないので、見せる作業は本当に送られます（いつもの本番の1件として、やってください）。',
  testHold: '［申請する］などを押しても、送る前に止めます。止められることを確かめてから、見せてもらいます。押すとページが移るだけの作りのサイトでは、止められないことがあります。',
  begin: '見せ始める',
  front: '窓を前に出す',
  /** Said only once the hold was shown to work. One sentence group, so that the promise is never shown without its limits. */
  holding: '題に「送る前に止めています」と出ている窓では、［申請する］などを押しても送られません。ほかの窓では、本当に送られます。押すとページが移るだけの作りのサイトでは、止められないことがあります。',
  holdAsk: '確認の画面へ進みたいときは、窓に出る［この1回だけ送る］を押してください。終わったら［見せ終わった］を押してください。',
  holdNotNow: 'いまは、送る前に止めて見せることができません。AI に、もう一度カードを出すよう頼んでください。',
  missingTitle: 'AI が次からやるために、まだ足りないこと',
  whoYou: 'あなた',
  whoAdmin: '管理者',
  whoMaker: '手順を作った人',
  whoPerson: '担当の人',
  start: '窓を開いて見せる',
  recording: '窓で作業しています。終わったら［見せ終わった］を押してください。',
  talk: '見せている間も、分からないことや伝えたいことを、この相談に書けます。',
  stop: '見せ終わった',
  discard: 'やめる',
  sentAi: '送りました。AI が手順にまとめています。',
  /** Dropped after showing: the recording was not handed over, but what was done on the site stands. */
  dropped: (writes: number) => `やめました。AI には記録を渡していません。${browserRecordingLeftWords(writes)}`,
  /** ［やめる］ before showing. */
  declined: 'やめました。AI には記録を渡していません。',
  failed: '進められませんでした。少し待ってから、もう一度押してください。',
  stillRecording: '見せている途中の記録があります。［見せ終わった］か［やめる］で終わらせてから、もう一度押してください。',
  /** The recording under way was started elsewhere (another consultation's card, or Settings): this card does nothing to it. */
  elsewhere: 'ほかの相談か設定の画面で、見せている途中です。そちらが終わってから、もう一度押してください。',
  gone: '見せた記録が、もう残っていません（窓を閉じたか、別の画面で捨てたか送ったため）。もう一度［窓を開いて見せる］から始めてください。',
})

/** The question over a held window when the person pressed something that sends (main draws it on that window). */
export const HELD_SEND_WORDS = Object.freeze({
  message: (pressed: string | null) => `${pressed ? `「${pressed}」を押した後の送信を止めています。` : '送る前に止めました。'}まだ送っていません。`,
  detail: (about: { to: string | null; nth: number }) => [
    ...(about.to ? [`送り先：${about.to}`] : []),
    about.nth > 1 ? `この操作で${about.nth}件目の送信です。確認の画面へ進むためではなく、本当の申請かもしれません。` : '確認の画面へ進むだけのときは、［この1回だけ送る］を押してください。',
    '申請や注文になるとき、分からないときは、［送らない］を押してください。',
  ].join('\n'),
  stop: '送らない',
  once: 'この1回だけ送る',
})

/** A held window's title: how the person tells it from their ordinary window of the site. */
export const HELD_WINDOW_TITLES = Object.freeze({ notYet: 'まだ止めていません', holding: '送る前に止めています' })
