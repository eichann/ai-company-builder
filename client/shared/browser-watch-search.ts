/**
 * Reading how a watched thing stands (見守り, shared/core/site-watches.ts) off the page the operator stopped on: an AI without
 * tools **points** at the place that says it, and the app takes it from its own copy of the page.
 *
 * What the app holds, and no more; anything else is 「分からない」, which is never 「済み」:
 * - the page was read whole;
 * - every one of the thing's words (`keys`) is tied to the pointed line, and no other row, block or line could as well be
 *   the thing's (`ofTheThing`);
 * - the state's words are on the pointed line, within one cell of a row;
 * - a blank that means something is told from what is missing: a column of a table that came out whole, found by its
 *   heading, whose cell on the thing's row has no words, no picture, nothing left out and nothing merged into it. A blank
 *   only ever says 「まだ」.
 * Whether the words mean done or not is the AI's judgment.
 *
 * No site word and no business word. Pure.
 */
import { outsideValue } from '../../shared/core/outside-text'
import type { WatchSeen } from '../../shared/core/site-watches'
import { OPERATOR_OUTSIDE_LINE, type MarkedRow } from './browser-browse'
import { headingSaid, said, type PointPage } from './browser-point'
import { bare, names } from './browser-seen-state'

export interface WatchedThing { title: string; until: string; keys: readonly string[] }

/** What the operator is asked to do before anything is pointed at. */
export const watchSearchTask = (thing: WatchedThing, hint?: string): string => [
  `「${thing.title}」の件を探して、「${thing.until}」かどうかが分かる画面で止まる。見るだけで、何も変えない。`,
  `その件は、画面では次の言葉で書かれている：${thing.keys.map(k => `「${k}」`).join('')}。これが画面に出ていること。`,
  ...(hint ? [`前はこのアドレスで見つかった（違うこともある）：${hint}`] : []),
].join('\n')

export const BROWSER_WATCH_PROMPT = [
  'あなたは会社が登録したサイトの画面を読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"state":"done" か "not_yet","line":<行の番号>,"words":"<状態が分かる、その行の文字そのまま>"}',
  '欄が空いていること自体が「まだ」を表す時は、words の代わりに "column":"<その空いている欄の見出し>" を返す。',
  'target の件について、until が起きていれば done、まだなら not_yet。ほかの件の行は指さない。',
  'words は状態を表すいちばん短い言葉にする（金額、日付、行全体は選ばない。状態の言葉が画面にある時はそれを選ぶ）。',
  '件が見つからない、決めきれない、画面の中で食い違う時は {"state":null}。当て推量をしない。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

export const watchMaterial = (thing: WatchedThing, page: PointPage) => ({
  target: outsideValue(thing.title), until: outsideValue(thing.until), keys: thing.keys.map(outsideValue),
  page: { outside: page.lines.map((line, i) => `${i + 1}: ${line.text}`).join('\n') },
})

export type WatchRead = { kind: 'read'; seen: Exclude<WatchSeen, { is: 'unsure' }> } | { kind: 'unsure' }

/**
 * Whether the line names the thing by this word. One that starts with a digit: as `names` has it. Any other starts a cell or
 * a word (「南青空商事」 is not 「青空商事」), and is not run on into a longer name (「山田花子」 is not 「山田」); the marks
 * of respect after it are not part of the name.
 */
function namedBy(text: string, key: string): boolean {
  if (!names(text, key)) return false
  if (/^\p{N}/u.test(key)) return true
  const line = bare(text)
  for (let i = line.indexOf(key); i >= 0; i = line.indexOf(key, i + 1)) {
    const after = line.slice(i + key.length)
    if (!/[\p{L}\p{N}]$/u.test(line.slice(0, i)) && (/^(?:様|殿|御中|氏|さん|の)/u.test(after) || !/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Latin}\p{N}ー]/u.test(after))) return true
  }
  return false
}

/** A table of one thing's own headings and values: each row headed in its first cell alone. */
const ownTable = (t: NonNullable<PointPage['marks']>['tables'][number]) => !!t.rows && t.rows.every(r => r.head[0] && !r.head.slice(1).some(Boolean))

/**
 * Whether line `at` is the thing's and no other place could as well be it.
 * - A row of a list: one row alone holds the words that rows carry; a word no row carries stands outside the rows.
 * - A thing's own table or `dl`: each word is in it, or on a line of no table or `dl` (a heading); no other such block holds
 *   the words this one does.
 * - A line of its own: it holds every word, and no other such line does.
 */
function ofTheThing(page: PointPage, at: number, keys: readonly string[]): boolean {
  const tables = page.marks?.tables ?? []
  const blocks = [...tables.filter(ownTable), ...(page.marks?.lists ?? [])].map(b => new Set(b.at))
  const own = new Set(tables.filter(ownTable).flatMap(t => t.at))
  const heads = new Set(tables.flatMap(t => (ownTable(t) ? [] : t.rows?.[0]?.at ?? [])))
  const list = new Set(page.lines.flatMap((l, i) => (l.cells !== null && !own.has(i) ? [i] : [])))
  const holds = (i: number, key: string) => namedBy(page.lines[i].text, said(key))
  const among = (lines: Iterable<number>, key: string) => [...lines].some(i => holds(i, key))
  const rows = [...list].filter(i => !heads.has(i))
  if (list.has(at)) {
    const carried = keys.filter(k => among(rows, k))
    const could = rows.filter(i => carried.every(k => holds(i, k)))
    const elsewhere = [...page.lines.keys()].filter(i => !list.has(i))
    return could.length === 1 && could[0] === at && keys.every(k => carried.includes(k) || among(elsewhere, k))
  }
  // A list's row holds them all: the thing is that row, not what is said beside the list.
  if (rows.some(i => keys.every(k => holds(i, k)))) return false
  const blocked = new Set([...tables.flatMap(t => t.at), ...blocks.flatMap(b => [...b])])
  const free = [...page.lines.keys()].filter(i => !blocked.has(i) && !list.has(i))
  const block = blocks.find(b => b.has(at))
  if (!block) return keys.every(k => holds(at, k)) && free.filter(i => keys.every(k => holds(i, k))).length === 1
  const within = keys.filter(k => among(block, k))
  if (!keys.every(k => within.includes(k) || among(free, k))) return false
  return blocks.every(b => b === block || (within.length > 0 && !within.every(k => among(b, k))))
}

/** The one table row that is line `at`, and its table's first row (its headings); null: the table did not come out whole. */
function rowAt(page: PointPage, at: number): { heads: MarkedRow; row: MarkedRow } | null {
  const found = (page.marks?.tables ?? []).flatMap(t => (t.rows ?? []).flatMap((row, i) => (i > 0 && row.at.includes(at) ? [{ heads: t.rows![0], row }] : [])))
  return found.length === 1 ? found[0] : null
}

function blankUnder(page: PointPage, at: number, column: string): boolean {
  const found = rowAt(page, at)
  const heading = headingSaid(column)
  if (!found || heading === '') return false
  const under = found.heads.cells.flatMap((c, i) => (headingSaid(c.join(' ')) === heading ? [i] : []))
  if (under.length !== 1) return false
  const [i] = under
  const { cells, from, more, pictures } = found.row
  return cells[i].every(piece => bare(piece) === '') && from[i] === 'own' && !more[i] && pictures[i].length === 0
}

export function readWatch(answer: string, page: PointPage, thing: WatchedThing): WatchRead {
  const unsure: WatchRead = { kind: 'unsure' }
  if (page.truncated || thing.keys.length === 0) return unsure
  let v: { state?: unknown; line?: unknown; words?: unknown; column?: unknown }
  try { v = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) } catch { return unsure }
  const at = Number.isSafeInteger(v?.line) ? (v.line as number) - 1 : -1
  const line = page.lines[at]
  if (!line || (v.state !== 'done' && v.state !== 'not_yet') || !ofTheThing(page, at, thing.keys)) return unsure
  if (typeof v.column === 'string') {
    return v.state === 'not_yet' && v.words === undefined && blankUnder(page, at, v.column) ? { kind: 'read', seen: { is: 'not_yet' } } : unsure
  }
  if (typeof v.words !== 'string') return unsure
  const words = bare(said(v.words))
  const places = line.cells ?? [line.text]
  if (words === '' || words.length > 40 || !places.some(p => bare(p).includes(words))) return unsure
  // The words are checked against the page and go no further.
  return { kind: 'read', seen: { is: v.state } }
}
