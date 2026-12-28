/**
 * Site work done for the record of a business step (`on_result`; shared/types/browser-frames.ts `forStep`,
 * shared/types/plugins.ts `PluginStepResultMove`): what the member's card and the consultation AI are told of it. Pure.
 * The title is the server's, never the AI's words.
 */
import { RECORD_ID_RE } from '../../shared/core/records'

/** The card's line; `checking`: it is not the last word yet, so the card reads it again. */
export interface RecordLine { line: string; checking?: true }

/**
 * How the record of a work stands: `unmarked` is a work that was meant for a record and moves none; `telling`: over, and
 * whether the record moved is being asked; `untold`: asked for long, and not known.
 */
export type ForRecord =
  | { is: 'unmarked' }
  | { is: 'marked' | 'telling' | 'untold' | 'stays'; title: string }
  | { is: 'moved'; title: string; action: string }

const TITLE_MAX = 80
/** One line that shows as it reads. */
const plain = (text: string) => text.replace(/\p{C}+/gu, ' ').trim()
const short = (text: string) => (Array.from(text).length > TITLE_MAX ? `${Array.from(text).slice(0, TITLE_MAX).join('')}…` : text)

/** The start's answer: which record this server marked the run for, or null (none asked for, or it did not fit). */
export function markedFor(run: unknown, record: string): { is: 'marked'; title: string } | null {
  const m = (run as { forStep?: { record?: unknown; title?: unknown } } | null)?.forStep
  return m && m.record === record && RECORD_ID_RE.test(record) && typeof m.title === 'string' ? { is: 'marked', title: short(plain(m.title)) } : null
}

/**
 * The answer to a told result (`PluginStepResultMove`, asked of one run): the action it took and whether it went through, or
 * null: the record stays. Unreadable: undefined.
 */
export function moveOf(answer: unknown): { action: string; moved: boolean } | null | undefined {
  const a = answer as { move?: unknown } | null
  if (!a || typeof a !== 'object' || !('move' in a)) return undefined
  if (a.move === null) return null
  const m = a.move as { action?: unknown; moved?: unknown }
  return typeof m.action === 'string' && typeof m.moved === 'boolean' ? { action: short(plain(m.action)), moved: m.moved } : undefined
}

/** Said with the piece of work's own title; "record" is the makers' word, so neither the person nor the AI (who repeats it) is told it. */
export const FOR_RECORD_WORDS = Object.freeze({
  /** The card's line: before anything is sent, and after the end. */
  line: (r: ForRecord): string => r.is === 'unmarked' ? 'この作業が終わっても、自動では次へ進みません。終わったら、元の仕事の画面で進めてください。'
    : r.is === 'marked' ? `この作業は「${r.title}」のためです。`
      : r.is === 'telling' ? `「${r.title}」が次へ進んだかを確かめています。`
      : r.is === 'untold' ? `「${r.title}」が次へ進んだかは、まだ分かりません。元の仕事の画面で確かめてください。`
      : r.is === 'moved' ? `「${r.title}」が次へ進みました（${r.action}）。違っていたら、元の仕事の画面の履歴から戻せます。`
        : `「${r.title}」は、まだ次へ進んでいません。元の仕事の画面で確かめてください。`,
  /** A list opened again after the app was closed: which piece of work is only heard with its next row. */
  listAgain: 'この一覧は、元の仕事を次へ進めるために入れています。',
  /** A list whose rows another list took over: how it ended is nobody's to tell, so it is never waited for. */
  listTakenOver: 'この一覧の結果が分からないので、元の仕事は次へ進めていません。元の仕事の画面で確かめてください。',
  /** Through, but before the app was closed: whether it moved then is not known here. */
  listOver: 'この一覧の結果で元の仕事が次へ進んだかは、ここでは分かりません。元の仕事の画面で確かめてください。',
  /** To the consultation AI: no title (it is for the person's card). */
  forAi: (r: ForRecord): string => r.is === 'marked' || r.is === 'telling' || r.is === 'untold' ? '元の仕事が次へ進んだかは、まだ分かりません。進んだと書かず、その件を読み直して確かめてください。'
    : r.is === 'moved' ? `この作業の結果で、元の仕事が次へ進みました（操作「${r.action}」）。もう一度進める操作はしないでください。`
      : '元の仕事は、まだ次へ進んでいません。進めるのはユーザーです（サイトを確かめてから、元の仕事の画面で）。進んだと書かず、そう伝えてください。',
})
