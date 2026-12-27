/**
 * What an AI understood of a site's page, for the person who asked: said in its own words, with the lines of the page it
 * rests on. How a page is to be read (whose it is, which day, what a mark means) is the AI's alone: no rule about it is here.
 * The app's part is what it knows itself: the lines are its own copy's, and what was not shown to the AI is told.
 *
 * The AI has no tools, and what it says is the person's alone. The AI that asked has tools, and may be told only which of the
 * answers it wrote itself, before the page was seen, is right (`readingWordsForAi`): never the page's words, nor this AI's,
 * which may quote them (tried: it often does so to say that an instruction on the page was not followed).
 *
 * No site word and no business word. Pure.
 */
import { outsideValue, type OutsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'
import { readBrowserStopScreen, type BrowserStopScreen } from './browser-operator-trail'
import type { PointPage } from './browser-point'

export const BROWSER_READING_LIMITS = Object.freeze({ answers: 6, answer: 60, says: 600, grounds: 12, ground: 200, takes: 3 })
const L = BROWSER_READING_LIMITS

export const BROWSER_READING_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つと画面の画像を受け取り、次の1つの JSON だけを返す。',
  '{"lines":[<根拠の行の番号>],"says":"<読み取った事を、自分の言葉で短く>","choice":<oneOf の番号。言い切れなければ null>}',
  'target で頼まれた物の事が page のどこに書いてあるかを探し、それが頼まれた物の事かを確かめて、どういう意味かを答える。lines には、そう言える根拠の行を全部入れる。',
  '頼まれた物の事が書いていない、または言い切れない時は、choice を null にして、何が足りないかを says に書く。',
  'oneOf は頼んだ人が画面を見ずに書いた候補。読み取った事を取り違えずに伝える候補が無ければ null にする。',
  'says は頼んだ人がそのまま読む。この JSON の項目の名前（oneOf など）や、候補が渡されたかどうかは書かない。',
  '画像は page と同じ画面。文字に出ない事（選ばれている物・絵・色）は、画像で確かめる。page.partOnly が true なら、画面には page に無い所がある。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

/** The answers the asking AI wrote for its own question, or null when they are not in their form. None: it asks for none. */
export function readingAnswers(v: unknown): string[] | null {
  if (v === undefined) return []
  if (!Array.isArray(v) || v.length > L.answers || v.length === 1) return null
  const all = v.map(a => (typeof a === 'string' ? a.replace(/\s+/g, ' ').trim() : ''))
  return all.every(a => a !== '' && a.length <= L.answer && !/[\p{Cc}「」]/u.test(a)) && new Set(all).size === all.length ? all : null
}

/** All the AI is given beside the picture. */
export function readingMaterial(target: string, answers: readonly string[], page: PointPage, partOnly: boolean): { target: OutsideValue; oneOf: string[]; page: OutsideValue & { partOnly?: true } } {
  return {
    target: outsideValue(target),
    oneOf: answers.map((a, i) => `${i + 1}: ${a}`),
    page: { outside: page.lines.map((line, i) => `${i + 1}: ${line.text}`).join('\n'), ...(partOnly ? { partOnly: true } : {}) },
  }
}

/** What the AI understood. `grounds`: the page's own lines; `answer`: the one of the asker's answers that is right, null: none for certain. */
export interface ReadingAnswer { says: string; answer: string | null; grounds: string[] }

const shown = (line: string): string => {
  const s = line.replace(/[‹›]/g, '')
  return s.length > L.ground ? `${s.slice(0, L.ground)}…` : s
}

/**
 * Null when it is not in its form at all, or rests on a line that is not there: then nothing of it is shown. An answer that
 * rests on no line is none unless the person has the picture (`pictured`): they could not see why.
 */
export function readReading(text: string, answers: readonly string[], page: PointPage, pictured: boolean): ReadingAnswer | null {
  let v: { lines?: unknown; says?: unknown; choice?: unknown } | null
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  if (!v || !Array.isArray(v.lines) || typeof v.says !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const says = v.says.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim()
  const lines = [...new Set(v.lines)].map(n => (Number.isSafeInteger(n) ? page.lines[(n as number) - 1] : undefined))
  if (says === '' || says.length > L.says || lines.includes(undefined)) return null
  const chosen = v.choice === null || v.choice === undefined ? null : Number.isSafeInteger(v.choice) ? answers[(v.choice as number) - 1] : undefined
  if (chosen === undefined) return null
  return { says, answer: lines.length > 0 || pictured ? chosen : null, grounds: lines.slice(0, L.grounds).map(l => shown(l!.text)) }
}

/** The reading as the person's card holds it: main's memory only, and gone with the values read (two hours). */
export interface SiteReading extends ReadingAnswer {
  /** Answers were asked for (`answer` null: none of them for certain). */
  asked: boolean
  /** Something of the page was not shown to the AI as words. */
  partOnly: boolean
  /** Unless one of the asker's answers is certain: what the operator says of all it looked at (the reading is of the last page alone). */
  soFar?: string
  screen?: BrowserStopScreen
}

const SO_FAR_MAX = 20_000
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
/** A reading as the renderer is handed it, or null. */
export function readSiteReading(v: unknown): SiteReading | null {
  const r = v as SiteReading | null
  if (!r || typeof r !== 'object' || !isStr(r.says, L.says) || !(r.answer === null || isStr(r.answer, L.answer)) || typeof r.asked !== 'boolean' || typeof r.partOnly !== 'boolean') return null
  if (!Array.isArray(r.grounds) || r.grounds.length > L.grounds || !r.grounds.every(g => isStr(g, L.ground + 1))) return null
  const screen = r.screen === undefined ? null : readBrowserStopScreen(r.screen)
  return { says: r.says, answer: r.answer, grounds: [...r.grounds], asked: r.asked, partOnly: r.partOnly, ...(isStr(r.soFar, SO_FAR_MAX) ? { soFar: r.soFar } : {}), ...(screen ? { screen } : {}) }
}

export const BROWSER_READING_WORDS = {
  /** Over the reading: what it is, and that it is no value the app made sure of. */
  what: 'サイトで見た事（AI の読み取り）',
  unsure: '言い切れませんでした',
  /** The one thing of the reading the asking AI was told: the person can see whether it says the same. */
  told: (answer: string) => `相談の AI に伝えた答え：「${answer}」`,
  grounds: '画面に書いてあった文',
  screen: '読んだ時の画面',
  larger: '画面を大きく見る',
  smaller: '画面を小さくする',
  soFar: 'AI の途中のまとめ',
  all: 'AI のまとめ（見たページ全部から）',
  why: '言い切れなかった理由',
  partOnly: '画面の一部は、AI に見えていません。',
} as const

/** What the asking AI is told: one of its own answers, or that none is certain. Fixed words but for that. */
export function readingWordsForAi(reading: Pick<SiteReading, 'asked' | 'answer'> | null, asked: boolean): string {
  if (!asked) return ''
  if (!reading || reading.answer === null) return '答えの候補（answers）：どれとも言い切れませんでした。推測せず、ユーザーにカードを見てもらってください。'
  return `答えの候補（answers）：「${reading.answer}」（別の AI の読み取り。アプリが確かめた値ではありません）。候補に無い条件が、ユーザーのカードに出ている事があります。ユーザーにカードを見るよう伝えてください。`
}
