/**
 * How many rows a file of rows holds and what one column of them adds up to, with an AI that only **points**
 * (browser-point.ts does the same on a page): it is shown some lines and says which line is the headings, which column to
 * add up, and which of the lines the app asks about are no rows (a subtotal, a note). The app reads, counts and adds, from
 * the file itself, so nothing the AI (or a text in the file talking to it) writes can become a number.
 *
 * A wrong pointing must not become a wrong number without a word. What always holds:
 * - Every line under the headings is a row, but for the empty ones and those the AI leaves out; it may leave out only a
 *   line the app asked about. So no row is ever left out that the app did not notice as unlike the others.
 * - Each line the app asked about has an answer, else there is no number.
 * - The count and the sum are of the same rows.
 * - The app adds only a cell that is a plain number and nothing else. The others are put together by how they are written
 *   (「N円（税込）」, 「取消 N円」) and the AI says of each form: add, take off, or leave out. What was done with each is always
 *   in the answer (`forms`), for the person's card; one form left undecided: no number.
 * - A cell whose number is not certain, a line of another width, a scale written beside the table (千円): no number.
 * - What was asked for a period is said to be of it only when the app read every row's date and found it within.
 * - Rows are handed on (`take`) only as what was counted, in the pass that counted them: never those of a pointing that was
 *   given up. They are all the file's rows; which of them were asked for is for who takes them (`of`, `period`).
 *
 * Several passes over the file, each piece by piece: nothing of it is kept but the lines shown. No site word and no
 * business word. Pure. Removing the feature: this file, and `readCsvLines` of browser-csv.ts.
 */
import { outsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'
import { CsvUnreadable, csvWriting, readCsvLines, type CsvProblem, type CsvSource, type CsvWriting } from './browser-csv'
import { cleanLabel } from './browser-page'
import { said, wholeDay } from './browser-point'
import { cellDay, cellNumber, cellShape, saysAmount, saysAnyScale, saysMinus, unitAlone, unitInRow, unitOfColumn } from './browser-table-cells'

export const TABLE_COUNT_LIMITS = Object.freeze({
  /** Lines the AI may be asked about; a file with more is not read. */
  asked: 100,
  /** A column that is empty in at most this many lines is one every row fills: those lines are asked about. */
  rarelyEmpty: 20,
  /** What the AI is shown: letters in all, the first and the last lines, letters of a cell. */
  shown: 40_000, first: 60, last: 20, cell: 60,
  /** Rows above the headings that look like any other (the upper half of headings in two lines). */
  above: 1,
  /** Forms of amounts the AI may be asked about, letters of one, and the rows of each it is shown. More is a column of free words. */
  forms: 10, form: 40, ofForm: 3,
})
const L = TABLE_COUNT_LIMITS

/** Which line a row's own kind is told by. Words of an adding up; 計 within an ordinary word (会計, 時計) says nothing. */
const ORDINARY = /会計|計画|設計|時計|計測|計量|計器|計算|統計|家計|生計/g
const ADDS_UP = /計|累積|平均|(?<![a-z])(?:sub)?-?total(?![a-z])/i
/** The request speaks of a time: then an answer without a word on the period is not taken as "no condition". */
const TIME_SAID = /今[日週月年期]|本[日月年]|昨[日年]|[先前翌来][日週月年期]|\d ?[年月日]|年度|上期|下期|四半期|直近|以降|以前|以内|期間|まで/

/** (1,200): a minus, or a part of another row (内数), as only the table's words tell. */
export const IN_BRACKETS = /^¥? ?\( ?¥? ?N(?: ?円)? ?\)(?: ?円)?$/
const empty = (cell: string | undefined) => cell === undefined || cell.trim() === ''
const addsUp = (cells: readonly string[]) => cells.some(c => ADDS_UP.test(c.normalize('NFKC').replace(ORDINARY, '')))

// ── Looking at the file ─────────────────────────────────────────────────────────────────────────────────────────────

/** `width`: how many cells most lines have; `odd`: the lines unlike the others, which the AI must answer for. */
export interface TableSurvey { writing: CsvWriting; lines: number; width: number; odd: readonly number[] }

/** Lines alike in something: how many, and which as long as they are few enough to ask about. */
class Alike {
  n = 0
  at: number[] = []
  add(line: number) { this.n++; if (this.at.length <= L.asked) this.at.push(line) }
}
class ByNumber extends Map<number, Alike> {
  put(key: number, line: number) { let a = this.get(key); if (!a) this.set(key, a = new Alike()); a.add(line) }
  /** The commonest; of several, the largest. */
  most(): number { let best = 0; let n = 0; for (const [k, a] of this) if (a.n > n || (a.n === n && k > best)) { best = k; n = a.n } return best }
}

/** Null: more lines are unlike the others than can be asked about. */
export async function surveyTable(source: CsvSource, signal: AbortSignal): Promise<TableSurvey | null> {
  const writing = await csvWriting(source, signal)
  const widths = new ByNumber()
  const filled = new ByNumber()
  const without = new ByNumber()
  const sums = new Alike()
  let lines = 0
  let told = 0
  for await (const some of readCsvLines(source, writing, signal)) for (const cells of some) {
    lines++
    const have = cells.reduce((n, c) => n + (empty(c) ? 0 : 1), 0)
    if (have === 0) continue
    told++
    widths.put(cells.length, lines)
    filled.put(have, lines)
    if (have < cells.length) cells.forEach((c, i) => { if (empty(c)) without.put(i, lines) })
    if (addsUp(cells)) sums.add(lines)
  }
  const width = widths.most()
  const usual = filled.most()
  const unlike = [
    sums,
    ...[...widths].filter(([w]) => w !== width).map(([, a]) => a),
    ...[...filled].filter(([n]) => n * 2 <= usual).map(([, a]) => a),
    ...[...without].filter(([, a]) => a.n <= Math.min(L.rarelyEmpty, told / 3)).map(([, a]) => a),
  ]
  const odd = new Set(unlike.flatMap(a => a.at))
  return odd.size > L.asked || unlike.some(a => a.n > L.asked) ? null : { writing, lines, width, odd: [...odd].sort((a, b) => a - b) }
}

// ── The AI's part ───────────────────────────────────────────────────────────────────────────────────────────────────

export const TABLE_COUNT_PROMPT = [
  'あなたは会社が登録したサイトから届いた表のファイルを読む係。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"fits":<true か false>,"items":["count"か"sum"か null, …],"headings":<見出しの行の番号>,"column":<合計する列の番号か null>,"asked":[{"line":<行の番号>,"row":<true か false>}],"condition":<下の3つのどれか>}',
  'fits は、target が頼んでいる物の表なら true、違う物の表なら false。',
  'items は、items の1つずつについて、行の件数なら "count"、1つの列の合計なら "sum"、どちらでもない・決めきれないなら null。同じ順に全部返す。',
  'headings は列の名前が書いてある行。2行に分かれている時は下の行。見出しより下の行は、全部が数える行になる。数も計算もアプリがする。',
  'asked は、ask にある行の全部に答える。1件の中身なら "row":true。小計・合計・注意書き・見出しの前後の文など、件数に入れない行なら "row":false。ask に無い行は除けない。',
  'condition は、target に条件があるか。無ければ {"kind":"none"}。期間なら {"kind":"date","column":<日付の列の番号>,"from":"YYYY-MM-DD","to":"YYYY-MM-DD"}（今日は today）。店や状態など、ほかの条件が1つでもあれば {"kind":"other"}。ファイルがもう絞ってあるように見えても、target にある条件を書く。',
  'again がある時は、前の答え（previous）では数を出せなかった。notNumbers は合計する列で数字でなかった所、ask には答える行が増えている。答えの全部を、もう一度返す。',
  'again に forms がある時は、それが合計する列で、数のほかにも何か書いてあるマスの形（N は数、count は件数、lines はその行の一部）。target・見出し・注意書き・行の言葉を見て、答えに "forms":[{"form":<番号>,"do":<"add"か"subtract"か"leave"か null>}, …] を足し、全部の形に1回ずつ答える。合計に足すなら "add"、引くなら "subtract"、合計に入れない（取り消した分、ほかの行に含まれる内数、数でない言葉など）なら "leave"。どれとも言い切れなければ null。かっこだけの付いた数（「(N)」）は、引く数か内数かが、かっこの外の言葉（注意書き・見出し・行の言葉・target）から分かる時だけ決め、書き方の習慣だけなら null。N には符号が入っていないので、引く印の付いた形（「-N」「▲N」など）には "add" を使わない。canAdd が false の形は、"leave" か null だけ。どう扱ったかは、アプリが人に見せる。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

export type TableCondition = { kind: 'none' } | { kind: 'other' } | { kind: 'date'; column: number; from: string; to: string }
export type FormDo = 'add' | 'subtract' | 'leave'
/** Where the AI pointed, in the numbers it was shown (from 1). */
export interface TablePointing {
  fits: boolean
  items: Array<'count' | 'sum' | null>
  headings: number
  column: number | null
  rows: ReadonlySet<number>
  leaveOut: ReadonlySet<number>
  condition: TableCondition
  /** What to do with each form asked about, by its `shape`; null: not every one was decided. */
  forms: ReadonlyMap<string, FormDo> | null
}
/** Why the first pointing gave no number: what is asked once more. */
interface Again { notNumbers: number[]; ask: number[]; forms: FormFound[] }
/** Cells of the added column written alike: how many, whether there is a number to add, and some of their lines. */
interface FormFound { shape: string; count: number; canAdd: boolean; lines: number[] }

const place = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1
const day = (v: unknown): v is string => typeof v === 'string' && wholeDay(v) === v

/** An answer for every form, each once, and none that adds what has a minus; else null. */
function formsSaid(v: unknown, forms: readonly FormFound[]): Map<string, FormDo> | null {
  const said = Array.isArray(v) ? v as Array<{ form?: unknown; do?: unknown } | null> : []
  const does = new Map<string, FormDo>()
  forms.forEach((f, i) => {
    const is = said.find(a => a?.form === i + 1)?.do
    if (is === 'leave' || is === 'subtract' || (is === 'add' && !saysMinus(f.shape))) does.set(f.shape, is)
  })
  return said.length === forms.length && does.size === forms.length ? does : null
}

/** There is one sum and one count: two headings of one kind (売上の合計, 手数料の合計) would both be given it, so none of them is. */
export const oneOfEach = (items: ReadonlyArray<'count' | 'sum' | null>) => items.map(t => (items.indexOf(t) === items.lastIndexOf(t) ? t : null))

/** The answer in its form, or null: every item, every line asked about once, and no other line. */
export function readPointing(text: string, items: number, ask: readonly number[], forms: readonly FormFound[] = []): TablePointing | null {
  let v: Record<string, unknown> | null
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as typeof v } catch { return null }
  if (!v || typeof v.fits !== 'boolean' || !Array.isArray(v.items) || v.items.length !== items || !place(v.headings)) return null
  const takes = v.items.map(t => (t === 'count' || t === 'sum' ? t : null))
  const column = place(v.column) ? v.column : null
  if (takes.includes('sum') && column === null) return null
  const asked = Array.isArray(v.asked) ? v.asked as Array<{ line?: unknown; row?: unknown } | null> : []
  const rows = new Set<number>()
  const leaveOut = new Set<number>()
  const mayAsk = new Set(ask)
  for (const a of asked) {
    if (!a || !place(a.line) || !mayAsk.has(a.line) || typeof a.row !== 'boolean' || rows.has(a.line) || leaveOut.has(a.line)) return null
    ;(a.row ? rows : leaveOut).add(a.line)
  }
  const c = v.condition as { kind?: unknown; column?: unknown; from?: unknown; to?: unknown } | null | undefined
  const condition: TableCondition | null = c?.kind === 'none' || c?.kind === 'other' ? { kind: c.kind }
    : c?.kind === 'date' && place(c.column) && day(c.from) && day(c.to) && c.from <= c.to ? { kind: 'date', column: c.column, from: c.from, to: c.to } : null
  return condition && { fits: v.fits, items: oneOfEach(takes), headings: v.headings, column, rows, leaveOut, condition, forms: formsSaid(v.forms, forms) }
}

/** All the AI is given; null when the lines it must answer for, or judge by, do not fit. */
function material(asked: { target: string; items: readonly string[]; today: string }, survey: TableSurvey, ask: readonly number[], lines: ReadonlyMap<number, readonly string[]>, again?: { text: string } & Omit<Again, 'ask'>): unknown {
  let left = L.shown
  const shown = new Map<number, string>()
  const show = (line: number) => {
    const cells = lines.get(line)
    if (!cells || shown.has(line)) return
    const text = outsideValue(cells.map((c, i) => `${i + 1}=${cleanLabel(c.replace(/\p{Cf}/gu, ''), L.cell)}`).join(' | ')).outside
    if (text.length > left) return
    left -= text.length
    shown.set(line, text)
  }
  const ofForms = again?.forms.flatMap(f => f.lines) ?? []
  const order = [...lines.keys()].sort((a, b) => a - b)
  for (const line of [...order.slice(0, 10), ...ask, ...(again?.notNumbers ?? []), ...ofForms, ...order]) show(line)
  if (![...ask, ...ofForms].every(line => shown.has(line))) return null
  return {
    target: outsideValue(asked.target),
    items: asked.items.map(outsideValue),
    today: asked.today,
    lines: survey.lines,
    onlySomeLinesShown: shown.size < survey.lines,
    page: { outside: [...shown].sort(([a], [b]) => a - b).map(([line, text]) => `${line}: ${text}`).join('\n') },
    ask,
    ...(again ? { again: { previous: again.text, notNumbers: again.notNumbers, ...(again.forms.length > 0 ? { forms: again.forms.map((f, i) => ({ form: i + 1, written: outsideValue(f.shape), count: f.count, canAdd: f.canAdd, lines: f.lines })) } : {}) } } : {}),
  }
}

// ── Counting ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Decimals added without losing anything. */
export class Sum {
  n = 0
  private units = 0n
  private places = 0
  private lost = false
  /** `times`: its unit in the sum's (千円 in 円: 1000). */
  add(v: number, times = 1) {
    this.n++
    const [[whole, part = ''], [by, byPart = '']] = [String(v).split('.'), String(times).split('.')]
    // Written with an exponent: too small or too large to be told to its last digit.
    if (/e/.test(whole + part + by + byPart)) { this.lost = true; return }
    const places = part.length + byPart.length
    if (places > this.places) { this.units *= 10n ** BigInt(places - this.places); this.places = places }
    this.units += BigInt(whole + part) * BigInt(by + byPart) * 10n ** BigInt(this.places - places)
  }
  /** Null: more digits than a number holds. */
  value(): number | null {
    if (this.lost) return null
    const digits = this.units < 0n ? -this.units : this.units
    return digits > BigInt(Number.MAX_SAFE_INTEGER) ? null : Number(this.units) / 10 ** this.places
  }
  /** Of two or more: one alone is no adding up. */
  is(v: number) { return this.n > 1 && this.value() === v }
}

/** Why there is no number. */
export type TableCountProblem =
  | CsvProblem
  /** The table is not of what was asked. */
  | 'another-table'
  /** The AI gave no answer in its form, or left the headings, the column or a line it was asked about undecided. */
  | 'not-pointed'
  /** The pointed column has the same heading as another. */
  | 'columns-of-one-name'
  | 'too-many-odd-lines' | 'lines-of-another-width' | 'cells-not-numbers' | 'scale-written' | 'no-rows'

/** Where the numbers came from, for the person's card: numbers and dates only, never a word of the file. */
export interface TableProof {
  headings: number
  column: number | null
  /** The first and the last line that was counted. */
  first: number
  last: number
  leftOut: number[]
  /** Cells of the added column with nothing in them; lines with nothing in them. */
  emptyCells: number
  emptyLines: number
  /** Rows that are counted and not added, as the AI said of how their amount is written (`AmountForm`). */
  notAdded: number[]
  /** Where a time was asked for: the first and the last day that stand in the rows counted (not those asked for; a row may have none). */
  days: { column: number; from: string; to: string } | null
  /** Columns (from 1) with a heading another one has too: why the AI may have left a sum open. */
  sameNamed: number[]
}
/** Amounts written alike with something beside the number, and what was done with them. `shape` is the file's words with N for the number: outside text, for the person's card alone. */
export interface AmountForm { shape: string; count: number; did: FormDo }
/** How much may be handed on. */
export interface TakeLimits { rows: number; columns: number; characters: number }
/** The rows that were counted, and beside them what the file says that was not counted (a scale, a second line of headings, a note, a subtotal): every cell as the file writes it. What any of it means is for who reads it. */
export interface TakenRows {
  /** The line of headings: one may be empty, or stand twice. */
  columns: readonly string[]
  rows: ReadonlyArray<readonly string[]>
  /** The lines over the headings, and those left out of the count (`TableProof.leftOut`, in the same order); empty ones aside. */
  above: ReadonlyArray<readonly string[]>
  leftOut: ReadonlyArray<readonly string[]>
}

/** What the file says of a scale (千円), told wherever the sum is; the sum is as the file writes it. `of` the table: whether the added column is in it (or counts people) is for who reads it. */
export interface SumUnit { text: string; of: 'column' | 'table' }

/** `of`: the asked condition holds for every row (`asked`), or the numbers are of the whole file: a row was not seen to be of the period, or there is a condition the app cannot check. */
export type TableCount =
  | { ok: true; values: Array<number | null>; /** What each value is. */ kinds: ReadonlyArray<'count' | 'sum' | null>; unit: SumUnit | null; /** Of the sum: every form of amount that is no plain number. */ forms: readonly AmountForm[]; /** Asked for: the rows counted, or `too-many`. Whether they are what was asked for is `of`, and `period` the dates asked for. */ taken?: TakenRows | 'too-many'; period: { column: number; from: string; to: string } | null; of: 'asked' | 'whole-file-not-the-period' | 'whole-file-not-checked'; proof: TableProof }
  | { ok: false; why: TableCountProblem; /** `columns-of-one-name`: where they stand (from 1). */ sameNamed?: number[] }

const no = (why: TableCountProblem, sameNamed: number[] = []) => ({ ok: false as const, why, ...(sameNamed.length > 0 ? { sameNamed } : {}) })
/** A row standing over the headings, or taken for them. */
const hasValue = (cells: readonly string[]) => cells.some(c => cellNumber(c) !== null || cellDay(c) !== null || saysAmount(c))
/** The same cell is read once: a column says the same days and amounts over and over, and reading is what takes the time. */
function readOnce<T>(read: (cell: string) => T): (cell: string) => T {
  const known = new Map<string, T>()
  return cell => {
    const had = known.get(cell)
    if (had !== undefined) return had
    const is = read(cell)
    if (known.size < 20_000 && cell.length < 100) known.set(cell, is)
    return is
  }
}

/** One pass by one pointing: the numbers, why there are none, or what has to be asked once more. */
async function countBy(source: CsvSource, survey: TableSurvey, p: TablePointing, signal: AbortSignal, take: TakeLimits | null): Promise<TableCount | { again: Again }> {
  const odd = new Set(survey.odd)
  const at = p.items.includes('sum') ? p.column! - 1 : null
  const onDay = p.condition.kind === 'date' ? p.condition : null
  if (Math.max(at ?? 0, (onDay?.column ?? 1) - 1) >= survey.width) return no('not-pointed')
  const again: Again = { notNumbers: [], ask: [], forms: [] }
  const forms = new Map<string, FormFound>()
  const notAdded: number[] = []
  const leftOut: number[] = []
  const number = readOnce(cellNumber), shape = readOnce(cellShape), date = readOnce(cellDay)
  let line = 0, above = 0, first = 0, last = 0, rows = 0, emptyCells = 0, emptyLines = 0
  let inPeriod = true
  let firstDay = '', lastDay = ''
  let sameNamed: number[] = []
  let signs = false
  const units = new Set<string>()
  let unitOf: SumUnit['of'] = 'table'
  /** A line that is no row: the unit it says; false: a scale said in a way that cannot be told on. */
  const besideRows = (cells: readonly string[]) => {
    let sure = true
    for (const c of cells) { const unit = unitAlone(c); if (unit) units.add(unit); else if (saysAnyScale(c)) sure = false }
    return sure
  }
  let over: readonly string[] = []
  // This pass's own: gone with it when it gives no answer. Null: not wanted, or more than can be handed on.
  let taken = take && survey.width <= take.columns ? { columns: [] as readonly string[], rows: [] as string[][], above: [] as string[][], leftOut: [] as string[][] } : null
  let characters = 0
  const keep = (cells: string[], to: 'rows' | 'above' | 'leftOut' | 'columns') => {
    if (!take || !taken) return
    characters += cells.reduce((n, c) => n + c.length, 0)
    if (characters > take.characters || (to === 'rows' && taken.rows.length === take.rows)) taken = null
    else if (to === 'columns') taken.columns = cells
    else taken[to].push(cells)
  }
  // What an adding up nobody marked would come to: all above it, all above it but the lines like it, and those since the last one.
  const all = new Sum(), plain = new Sum()
  let group = new Sum()
  for await (const some of readCsvLines(source, survey.writing, signal)) for (const cells of some) {
    line++
    const nothing = cells.every(empty)
    if (line < p.headings) {
      // The upper half of the headings says the scale of its own column.
      const ownHead = line === p.headings - 1 && cells.length === survey.width
      if (!besideRows(ownHead ? cells.filter((c, i) => i !== at || unitAlone(c)) : cells) && at !== null) return no('scale-written')
      // A row over the headings would be left out without a word.
      if (!nothing && !odd.has(line) && (++above > L.above || hasValue(cells))) return no('not-pointed')
      if (!nothing) keep(cells, 'above')
      over = cells
      continue
    }
    if (line === p.headings) {
      keep(cells, 'columns')
      if (nothing || cells.length !== survey.width || hasValue(cells)) return no('not-pointed')
      const names = cells.map((c, i) => said(`${over.length === cells.length ? over[i] : ''} ${c}`))
      sameNamed = names.flatMap((n, i) => (n !== '' && names.indexOf(n) !== names.lastIndexOf(n) ? [i + 1] : []))
      if (at !== null) {
        const heads = [cells[at], ...(over.length === cells.length && !unitAlone(over[at]) ? [over[at]] : [])]
        const own = heads.map(unitOfColumn).filter(u => u !== null)
        if (heads.some(h => saysAnyScale(h) && !unitOfColumn(h))) return no('scale-written')
        own.forEach(u => units.add(u))
        if (own.length > 0) unitOf = 'column'
        // Two columns of one name: nobody can say which was meant.
        if (empty(cells[at]) || sameNamed.includes(at + 1)) return no(empty(cells[at]) ? 'not-pointed' : 'columns-of-one-name', sameNamed)
      }
      continue
    }
    if (nothing) { emptyLines++; continue }
    if (p.leaveOut.has(line)) {
      if (!besideRows(cells) && at !== null) return no('scale-written')
      leftOut.push(line)
      keep(cells, 'leftOut')
      group = new Sum()
      continue
    }
    if (odd.has(line) && !p.rows.has(line)) return no('not-pointed')
    if (cells.length !== survey.width) return no('lines-of-another-width')
    rows++
    first ||= line
    last = line
    keep(cells, 'rows')
    if (onDay) { const d = date(cells[onDay.column - 1]); inPeriod &&= d !== null && d >= onDay.from && d <= onDay.to; if (d) { if (firstDay === '' || d < firstDay) firstDay = d; if (d > lastDay) lastDay = d } }
    if (at === null) continue
    if (cells.some(unitInRow)) return no('scale-written')
    if (empty(cells[at])) { emptyCells++; continue }
    const is = number(cells[at])
    signs ||= is?.signed === true
    let v = is?.value ?? null
    if (is === null) {
      const written = shape(cells[at])
      if (written === null || written.shape.length > L.form) { if (again.notNumbers.length < L.last) again.notNumbers.push(line); continue }
      let form = forms.get(written.shape)
      if (!form) {
        if (forms.size === L.forms) return no('cells-not-numbers')
        forms.set(written.shape, form = { shape: written.shape, count: 0, canAdd: written.number !== null, lines: [] })
      }
      form.count++
      signs ||= saysMinus(written.shape)
      if (form.lines.length < L.ofForm) form.lines.push(line)
      // Before the AI has said, brackets as a minus and the rest as they are: only to notice an adding up nobody marked.
      const does = p.forms?.get(written.shape) ?? (written.number === null ? 'leave' : IN_BRACKETS.test(written.shape) ? 'subtract' : 'add')
      if (does === 'leave') { notAdded.push(line); continue }
      // Told to add what is no number, or a cell with a letter N where the others have one.
      if (written.number === null) { again.notNumbers.push(line); continue }
      v = does === 'subtract' ? -written.number || 0 : written.number
    }
    if (v === null) continue
    if (!p.rows.has(line) && v !== 0 && (all.is(v) || plain.is(v) || group.is(v))) {
      again.ask.push(line)
      if (again.ask.length + odd.size > L.asked) return no('too-many-odd-lines')
      all.add(v)
      group = new Sum()
      continue
    }
    for (const s of [all, plain, group]) s.add(v)
  }
  const found = [...forms.values()]
  if (found.some(f => !p.forms?.has(f.shape))) again.forms = found
  if (again.notNumbers.length + again.ask.length + again.forms.length > 0) return { again: { ...again, forms: found } }
  if (rows === 0) return no('no-rows')
  // A file that writes its minus in another way means something else by brackets, whatever the AI says.
  if (signs && found.some(f => IN_BRACKETS.test(f.shape))) return no('cells-not-numbers')
  // One said below the rows is as good as one above them.
  if (at !== null && units.size > 1) return no('scale-written')
  const sum = at === null ? null : all.n === 0 ? null : all.value()
  if (at !== null && sum === null) return no('cells-not-numbers')
  const of = p.condition.kind === 'other' ? 'whole-file-not-checked' : inPeriod ? 'asked' : 'whole-file-not-the-period'
  return {
    ok: true,
    ...(take ? { taken: taken ?? 'too-many' as const } : {}),
    kinds: p.items,
    values: p.items.map(t => (t === 'count' ? rows : t === 'sum' ? sum : null)),
    forms: found.map(f => ({ shape: f.shape, count: f.count, did: p.forms!.get(f.shape)! })),
    unit: sum === null || units.size === 0 ? null : { text: [...units][0], of: unitOf },
    of,
    period: onDay && { column: onDay.column - 1, from: onDay.from, to: onDay.to },
    proof: {
      headings: p.headings, column: at === null ? null : at + 1, first, last, leftOut, emptyCells, emptyLines, notAdded,
      days: onDay && firstDay !== '' ? { column: onDay.column, from: firstDay, to: lastDay } : null,
      sameNamed,
    },
  }
}

/**
 * The numbers asked for (`items`: the asker's own headings, 「件数」「合計」) of the one table in the file, or why there are
 * none. `ask`: an AI without any tool, given the prompt and the material; null when it did not answer. It is asked at most
 * twice. `take`: the rows are wanted too. Ends with the signal's own error when that is cut.
 */
export async function countTable(source: CsvSource, asked: { target: string; items: readonly string[]; /** YYYY-MM-DD */ today: string }, ask: (prompt: string, material: unknown, signal: AbortSignal) => Promise<string | null>, signal: AbortSignal, take: TakeLimits | null = null): Promise<TableCount> {
  try {
    const survey = await surveyTable(source, signal)
    if (!survey) return no('too-many-odd-lines')
    let lines = survey.odd
    let again: { text: string; column: number | null } & Omit<Again, 'ask'> | undefined
    for (let turn = 0; turn < 2; turn++) {
      const wanted = new Set([...lines, ...(again?.notNumbers ?? []), ...(again?.forms.flatMap(f => f.lines) ?? [])])
      const held = new Map<number, string[]>()
      let line = 0
      for await (const some of readCsvLines(source, survey.writing, signal)) for (const cells of some) {
        line++
        if (line <= L.first || line > survey.lines - L.last || wanted.has(line)) held.set(line, cells)
      }
      const given = material(asked, survey, lines, held, again)
      if (!given) return no('too-many-odd-lines')
      const text = await ask(TABLE_COUNT_PROMPT, given, signal)
      signal.throwIfAborted()
      const p = text === null ? null : readPointing(text, asked.items.length, lines, again?.forms)
      if (!p || p.items.every(t => t === null)) return no('not-pointed')
      if (!p.fits) return no('another-table')
      if (p.condition.kind === 'none' && TIME_SAID.test([asked.target, ...asked.items].join('\n').normalize('NFKC'))) p.condition = { kind: 'other' }
      // Said of the forms of another column, it says nothing.
      if (again && p.column !== again.column) p.forms = null
      const counted = await countBy(source, survey, p, signal, take)
      if (!('again' in counted)) return counted
      if (turn === 1) return no(counted.again.notNumbers.length + counted.again.forms.length > 0 ? 'cells-not-numbers' : 'not-pointed')
      lines = [...new Set([...lines, ...counted.again.ask])].sort((a, b) => a - b)
      again = { text: text!, column: p.column, notNumbers: counted.again.notNumbers, forms: counted.again.forms }
    }
    return no('not-pointed')
  } catch (e) {
    if (e instanceof CsvUnreadable) return no(e.why)
    throw e
  }
}
