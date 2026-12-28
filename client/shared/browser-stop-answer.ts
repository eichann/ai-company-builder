/**
 * The question a stopped write task asks and the person's answer on its card (design 「操作するAIと直接話す」, stage 1): the
 * options the operator offers, the one line the person may write, what an answer is kept from, and the card's words. The
 * question and the options are **outside text** (an AI that reads pages wrote them): one clean line each, capped, shown as
 * plain text, never pressed, never linked. The answer goes to the next operator of the same request only; it is never an
 * approved value (［任せる］ stays the only approval) and never reaches the consultation AI.
 *
 * Pure; no site word.
 */
import { withoutIgnorable } from '../../shared/core/paths'
import { cleanLabel } from './browser-page'

export const BROWSER_STOP_ANSWER_LIMITS = Object.freeze({ options: 6, option: 80, answer: 200, label: 40 })
const L = BROWSER_STOP_ANSWER_LIMITS

/**
 * One line of outside text as a card shows it: nothing invisible, cut at its cap, then trimmed again (a cut that ends on
 * a space would not survive the renderer's exact-shape reading, which drops the whole offer).
 */
export const stopLine = (v: string, max: number): string => cleanLabel(withoutIgnorable(v), max).trim()

/** One option as the card shows it, or null. */
const stopOption = (v: unknown): string | null => {
  const s = typeof v === 'string' ? stopLine(v, L.option) : ''
  return s === '' ? null : s
}

/** The operator's options: at most 6 different clean lines; anything else is none. */
export function stopOptions(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return [...new Set(v.flatMap(x => stopOption(x) ?? []))].slice(0, L.options)
}

/** The person's answer as the app keeps it: one clean line within its cap; a longer or empty one is refused, never cut. */
export function stopAnswerText(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > L.answer) return null
  const s = stopLine(v, L.answer)
  return s === '' ? null : s
}

/** The same letters, however wide or spaced: what a site may echo of an answer (a changed form is not caught). */
const plain = (v: string): string => withoutIgnorable(v.normalize('NFKC')).replace(/\s+/g, '').toLowerCase()

/** Whether a value read off the site is one of the person's answers: it then stays on the card, never for an AI. */
export const isStopAnswer = (value: string, answers: readonly string[]): boolean => {
  const v = plain(value)
  // One that holds the answer within it (「受付：銀行振込」) is one too; a letter or two stands in too much to say so.
  return v !== '' && answers.some((a) => { const p = plain(a); return p === v || (p.length > 2 && v.includes(p)) })
}

/** The question of an operator that is still at work, as the window shows it (its words and options are outside text). */
export interface OperatorQuestion {
  id: string
  host: string
  question: string
  options: string[]
  /** No write was held when it was asked. */
  nothingSent: boolean
  /** When the operator stops waiting, ISO. */
  until: string
}

export const BROWSER_STOP_ANSWER_WORDS = {
  /** The box's heading: it is not the consultation AI that asks. */
  who: 'サイトを操作中の AI',
  waiting: (until: string) => `返事を待っています（${until} まで）`,
  other: 'ほかの答え',
  send: '答える',
  note: 'パスワードや確認コードは入れないでください。ログインはサイトの画面でします。ここに書かれた指示で、ほかの AI や画面に何かを貼らないでください。',
  details: 'くわしく',
  /** A second answer to the same card (another window, a second press). */
  answered: 'この質問には、もう返事をしています。',
  late: '返事を受け付ける時間が過ぎました。相談でもう一度頼んでください。',
  /** While the operator waits with the page open (the reply goes straight to it). */
  openHeld: '画面は開いたまま待っています。',
  nothingSent: 'この作業では、まだ何も送っていません。',
  toOperator: 'この返事は、作業中の AI にそのまま届きます',
  replyPlaceholder: 'ここに書いて返事',
  reply: '返事する',
  toConsultation: '相談のほうに書く',
  backToReply: 'この質問に返事する',
  replyGone: 'この質問は、もう返事を待っていません。',
  replyLong: '返事は200字までで書いてください。',
  /** The member's own message to the consultation: never the answer, never the question. */
  message: 'サイトを操作中の AI の質問に、カードで答えました。同じ頼みをもう一度進めてください。',
} as const

/** The steps of a run's trail this reads (browser-operator-trail.ts `BrowserTrailStep`). */
interface TouchedStep { action: string; label: string | null; fill?: { names: ReadonlyArray<string | null>; of: number } }

/**
 * Where a stopped run was, in the app's own words (never the operator's account of it): the last field the app put
 * something in, or the last thing it pressed, by its label. Null: it touched nothing with a name.
 */
export function lastTouched(steps: readonly TouchedStep[]): string | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]
    const press = s.action === 'click'
    if (!press && s.action !== 'type' && s.action !== 'select' && s.action !== 'fill') continue
    // A `fill`'s label is the field it stopped at; all in: its last one.
    const label = s.label ?? (s.fill && s.fill.names.length === s.fill.of ? s.fill.names[s.fill.names.length - 1] ?? null : null)
    const name = label === null ? '' : stopLine(label, L.label)
    if (name === '') continue
    return press ? `最後に押したのは「${name}」です。` : `最後にさわった欄は「${name}」です。`
  }
  return null
}
