/**
 * Finding one thing on a site and reading how it stands, where no declaration says how (a reminder of SEARCHED_READING,
 * shared/core/entrusted-reminders.ts): the operator looks for it freely, then an AI without tools **points** on the page it
 * stopped on, and the app takes every word from its own copy of that page. What the AI wrote is never a value.
 *
 * What the app holds, and no more:
 * - the thing's number stands on the page;
 * - the state's words are letters of the pointed line; a name is all the words of a cell or a `dl`'s value, or the whole
 *   value after its heading: one that the page's elements do not hold whole is nobody (`PointLine.wholes`);
 * - a pointed line with another number written the same way is another thing's;
 * - where another thing is listed on the page (another number under the same words, or in the same column), a person on a
 *   line without the number is nobody: a page of one thing is read as it is;
 * - anything else is 「分からない」, which sends nothing and ends nothing: never 「not found」.
 * Which of two states is the thing's, and whether a person named is still to act, is the AI's judgment.
 *
 * No site word and no business word. Pure.
 */
import type { Standing } from '../../shared/core/entrusted-reminders'
import { outsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'
import { said, type PointLine, type PointPage } from './browser-point'
import { bare, likeKey, names } from './browser-seen-state'

/** What the operator is asked to do before anything is pointed at. `hint`: where it was found before. */
export const chaseSearchTask = (number: string, hint?: string): string => [
  `番号「${number}」の件を探して、その件がいまどんな状態で、だれの対応を待っているかが書いてある画面で止まる。見るだけで、何も変えない。`,
  '一覧でも詳しい画面でもよい。番号が画面に出ていること。',
  ...(hint ? [`前はこのアドレスで見つかった（違うこともある）：${hint}`] : []),
].join('\n')

export const BROWSER_CHASE_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"state":{"line":<行の番号>,"words":"<状態を表す、その行の文字そのまま>","means":"waiting" か "done" か "returned"},"waitingFor":[{"line":<行の番号>,"words":"<人の名前だけ、その行の文字そのまま>"}],"askedBy":{"line":<行の番号>,"words":"<この件を出した人の名前>"}}',
  'target は件の番号。page から、その番号の件のいまの状態を指す。ほかの番号の件の行は指さない。',
  'means：まだだれかの対応を待っている＝waiting、最後まで承認されて済んだ＝done、差し戻し・却下・取り下げ＝returned。途中の1人・1段が済んだだけなら waiting。',
  'waitingFor：いま対応を待たれている人だけ。もう済ませた人、まだ順番の来ていない人は入れない。分からなければ空にする。waiting でなければ空にする。',
  'askedBy：この件を出した（申し込んだ）人の名前が画面にあれば指す。画面に無ければ null。この欄は省かない。',
  '状態を決めきれない時、画面の中で食い違う時は、state を null にする。当て推量をしない。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

export const chaseMaterial = (number: string, page: PointPage) =>
  ({ target: outsideValue(number), page: { outside: page.lines.map((line, i) => `${i + 1}: ${line.text}`).join('\n') } })

export type ChaseRead =
  | { kind: 'read'; standing: Extract<Standing, { is: 'waiting' | 'done' | 'cannot_go_on' }>; askedBy: string | null; state: string }
  | { kind: 'unsure' }

/** The longest state word handed on, and name (the server's own limits refuse longer ones). */
const SAID = 40
const NAME = 80

/** A number as sites write one, and nothing that reads as a sentence: it goes into the words sent in the member's name. */
const NUMBER = /^(?=.*[0-9])[A-Za-z0-9#][A-Za-z0-9_./#-]{0,39}$/
export const isChaseNumber = (s: string): boolean => NUMBER.test(s)

/**
 * Where each number written like the thing's stands: its column in a row and the words that lead to it, figures aside. The
 * words: those before it; of a row of two, the cell naming the value; of a line holding nothing else, the line above.
 */
const standing = (page: PointPage, number: string) => page.lines.flatMap((line, i) => (line.cells ?? [line.text]).flatMap((cell, column) => {
  const text = bare(cell)
  const named = line.cells ? (line.cells.length === 2 && column === 1 ? line.cells[0]! : '') : (page.lines[i - 1]?.text ?? '')
  return likeKey(text, number).map(n => ({ n, at: [line.cells ? column : '', line.cells || text === n ? bare(named) : '', text.slice(0, text.indexOf(n)).replace(/\d+/g, '0').trim()].join('\n') }))
}))
/** Whether the page lists another thing beside this one: a number merely named elsewhere (an earlier application's, a figure) does not stand where this one's does. */
function listsAnother(page: PointPage, number: string): boolean {
  const all = standing(page, number)
  const mine = new Set(all.filter(x => x.n === number).map(x => x.at))
  return all.some(x => x.n !== number && mine.has(x.at))
}

/**
 * The pointed words as the app's line has them, or null: not on it. `whole` (a name): a value the page holds whole, or the
 * whole value after its heading — a surname cut out of a full name would be another member. A line with another number written like
 * the thing's is some other thing's.
 */
function onLine(page: PointPage, at: unknown, number: string, whole: boolean): string | null {
  const a = at as { line?: unknown; words?: unknown } | null
  const line: PointLine | undefined = Number.isSafeInteger(a?.line) ? page.lines[(a!.line as number) - 1] : undefined
  if (!line || typeof a!.words !== 'string' || likeKey(line.text, number).some(n => n !== number)) return null
  const words = bare(said(a!.words))
  if (words === '') return null
  if (!whole) return bare(line.text).includes(words) ? words : null
  if (!names(line.text, number) && listsAnother(page, number)) return null
  return line.wholes.some(({ text, headed }) => {
    const all = bare(text), value = all.replace(/^[^:]{1,40}: ?/, '')
    return value === words ? !headed || value !== all : !headed && all === words
  }) ? words : null
}

export function readChase(answer: string, page: PointPage, number: string): ChaseRead {
  const unsure: ChaseRead = { kind: 'unsure' }
  const key = bare(said(number))
  // What would make a place doubtful may be in what is missing.
  if (key === '' || page.truncated || !page.lines.some(l => names(l.text, key))) return unsure
  let v: { state?: { means?: unknown } | null; waitingFor?: unknown; askedBy?: unknown }
  try { v = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) } catch { return unsure }
  const means = v?.state?.means
  const state = onLine(page, v?.state, key, false)
  if (state === null || state.length > SAID || (means !== 'waiting' && means !== 'done' && means !== 'returned')) return unsure
  // One said to have asked and not found on the page is doubt, not 「the page does not say」: the server's check rests on it.
  // Left out of the answer is not 「the page does not say」: only null says that.
  const askedBy = v.askedBy === null ? null : onLine(page, v.askedBy, key, true)
  if ((v.askedBy !== null && askedBy === null) || (askedBy?.length ?? 0) > NAME) return unsure
  if (means !== 'waiting') return { kind: 'read', state, askedBy, standing: { is: means === 'done' ? 'done' : 'cannot_go_on', said: state } }
  // One of them not confirmed and the rest are not 「everyone waited for」: then who it is has not been read.
  const pointed = (Array.isArray(v.waitingFor) ? v.waitingFor : []).map(p => onLine(page, p, key, true))
  const all = pointed.every((n): n is string => n !== null && n.length <= NAME && /\p{L}/u.test(n))
  const people = all ? [...new Set(pointed as string[])] : []
  return {
    kind: 'read', state, askedBy,
    standing: { is: 'waiting', turn: people.length > 0 && people.length <= 10 ? { is: 'read', now: [{ number: null, step: null, people }], route: null } : { is: 'unread' } },
  }
}
