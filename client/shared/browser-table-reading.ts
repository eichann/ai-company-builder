/**
 * A table the app could not count by itself (browser-table-count.ts: a condition in words, two columns of one name, marks
 * that say two things): an AI without tools reads all its rows and says how each is to be taken; the app counts and adds.
 * The AI gives no number: added up by itself, the same table gave another sum once in three, with the same explanation.
 *
 * Said for the person, always beside the numbers: how the rows were taken (`how`). The other way of taking them, with its
 * numbers, only where there is one: ▲ and ▼ both in the column, brackets nobody explains in the table, or a second reading
 * the AI gives. Pure.
 */
import { outsideValue } from '../../shared/core/outside-text'
import { OPERATOR_OUTSIDE_LINE } from './browser-browse'
import { CsvUnreadable, csvWriting, readCsvLines, type CsvSource } from './browser-csv'
import { cleanLabel } from './browser-page'
import { said } from './browser-point'
import { cellDay, cellNumber, cellShape, saysAnyScale, unitAlone, unitOfColumn } from './browser-table-cells'
import { IN_BRACKETS, oneOfEach, Sum, TABLE_COUNT_LIMITS as L, type TableCount, type TableProof } from './browser-table-count'

export interface TableReading {
  values: Array<number | null>
  kinds: ReadonlyArray<'count' | 'sum' | null>
  /** Of the sum, as the AI read it (円, 千円). */
  unit: string | null
  /** The AI's words for the person: outside text, for the card alone. */
  how: string
  /** Rows whose number was multiplied before it was added: said by the app. */
  scaled: Scaled[]
  /** Rows counted whose cell in the added column is empty: said by the app, the AI may not have seen it. */
  emptyCells: number
  /** The rows counted, of all the lines with something in them. */
  rows: { counted: number; of: number }
  /** `TableProof.days` of these rows. */
  days: TableProof['days']
  /** The other ways of taking the rows. `by` the app: words of its own; the AI's are outside text. */
  others: Array<{ how: string; by: 'app' | 'ai'; values: Array<number | null>; /** Of its own column: never the first reading's where the column is another. */ unit: string | null; scaled: Scaled[] }>
}

export interface Scaled { by: number; lines: number[] }
/** The only factors taken: a change of unit (千円 in 円: 1000), never a number of the AI's own that would become the sum. */
const SCALES: ReadonlySet<number> = new Set(Array.from({ length: 15 }, (_, i) => Number(`1e${i - 6}`)))

export const TABLE_READING_PROMPT = [
  'あなたは会社が登録したサイトから届いた表を読む係。アプリはこの表を、refused のわけで数えきれなかった。どの行をどう扱うかだけを決める。数えるのも足すのもアプリがするので、計算はしない。JSON を1つ受け取り、次の1つの JSON だけを返す。',
  '{"items":["count"か"sum"か null, …],"unit":<足した数の単位か null>,"readings":[{"column":<足す列の番号か null>,"skip":[数えない行],"countOnly":[件数にだけ入れる行],"minus":[引く行],"times":[{"by":<倍率。10の累乗だけ>,"lines":[行]}],"triangles":<"plus"か"minus"か null>,"brackets":<{"as":"minus"か"part"か"plain","written":<true か false>} か null>,"how":"<扱い方>"}]}',
  'items は、items の1つずつについて、行の件数なら "count"、1つの列の合計なら "sum"、どちらでもない・決めきれないなら null。',
  'skip には、target の条件に合わない行と、1件の中身でない行（題名・見出し・注意書き・小計・合計）を全部入れる。minus は、言葉から引く数だと分かる行（返品など）。印の付いた数は下のとおりアプリが読むので、minus に入れない。',
  '-・△・▲ の付いた数は、アプリが引く数として読む。ただし足す列に上向き（▲△）と下向き（▼▽）が両方ある時だけ、triangles に上向きが増える数なら "plus"、減る数なら "minus" と書く。',
  '足す列の数にかっこが付いている時だけ、brackets を書く。as は、引く数なら "minus"、ほかの行に含まれる数（内数）なら "part"、ただの囲みなら "plain"。written は、その意味が表の言葉（注意書き・見出し・行の名前）か target から分かるなら true、書き方の習慣から見当を付けたなら false。',
  '単位が行ごとに違う時は、times で1つの単位にそろえる。unit は、足した数がどの単位になるか（円・千円など）。表に書いていなければ null。',
  'readings はふつう1つ。triangles と brackets のほかに、表が2通りに読めて数が変わる時（同じ名前の列が2つなど）だけ2つ書き、ふつうの読み方を先にする。2つ目の how は、1つ目と違う所だけを短く書く。',
  'how は、どの行をどう扱ったかを人に見せる1文か2文。条件に合わず外した行、引いた行、読み方を決めた所を書く。見出しを外した事と、計算した数は書かない。',
  OPERATOR_OUTSIDE_LINE,
].join('\n')

interface Reading {
  column: number | null
  skip: ReadonlySet<number>
  countOnly: ReadonlySet<number>
  minus: ReadonlySet<number>
  times: ReadonlyMap<number, number>
  up: 'plus' | 'minus' | null
  brackets: { as: 'minus' | 'part' | 'plain'; written: boolean } | null
  how: string
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Null: not in its form, a line that is not there, or a line taken in two ways. */
function readOne(v: unknown, lines: number): Reading | null {
  if (!isObject(v) || typeof v.how !== 'string' || v.how.trim() === '') return null
  const isLine = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= lines
  const set = (x: unknown) => (x == null ? new Set<number>() : Array.isArray(x) && x.every(isLine) ? new Set<number>(x) : null)
  const [skip, countOnly, minus] = [set(v.skip), set(v.countOnly), set(v.minus)]
  if (!skip || !countOnly || !minus || [...skip].some(n => countOnly.has(n) || minus.has(n)) || [...countOnly].some(n => minus.has(n))) return null
  const times = new Map<number, number>()
  const scaled = v.times ?? []
  if (!Array.isArray(scaled)) return null
  for (const t of scaled as unknown[]) {
    if (!isObject(t) || typeof t.by !== 'number' || !SCALES.has(t.by) || !Array.isArray(t.lines)) return null
    for (const n of t.lines) { if (!isLine(n) || times.has(n)) return null; times.set(n, t.by) }
  }
  const b = v.brackets
  const brackets = isObject(b) && (b.as === 'minus' || b.as === 'part' || b.as === 'plain') ? { as: b.as as 'minus', written: b.written === true } : null
  return {
    column: Number.isSafeInteger(v.column) && (v.column as number) >= 1 ? v.column as number : null, skip, countOnly, minus, times,
    up: v.triangles === 'plus' || v.triangles === 'minus' ? v.triangles : null, brackets, how: cleanLabel(v.how, 200),
  }
}

export function parseTableReading(text: string, items: number, lines: number): { kinds: TableReading['kinds']; unit: string | null; readings: Reading[] } | null {
  let v: unknown
  try { v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { return null }
  if (!isObject(v) || !Array.isArray(v.items) || v.items.length !== items || !Array.isArray(v.readings) || v.readings.length < 1 || v.readings.length > 2) return null
  const readings = v.readings.map(r => readOne(r, lines))
  const kinds = oneOfEach(v.items.map(k => (k === 'count' || k === 'sum' ? k : null)))
  return readings.every(r => r !== null) && kinds.some(k => k !== null) ? { kinds, unit: typeof v.unit === 'string' && v.unit.trim() !== '' ? cleanLabel(v.unit, 10) : null, readings } : null
}

type Mark = 'up' | 'down' | 'brackets' | null
/** A cell's number without its mark, and the mark; null: no number for certain. */
function marked(cell: string): { size: number; mark: Mark } | null {
  const text = said(cell)
  const down = /^¥? ?[▼▽]/.test(text)
  const n = cellNumber(down ? text.replace(/[▼▽]/, '▲') : text)
  if (n === null) {
    const { shape, number } = cellShape(text) ?? { shape: '', number: null }
    return number !== null && IN_BRACKETS.test(shape) ? { size: number, mark: 'brackets' } : null
  }
  if (down || /^¥? ?[▲△]/.test(text)) return { size: Math.abs(n.value), mark: down ? 'down' : 'up' }
  return { size: n.value, mark: null }
}

const empty = (c: string | undefined) => c === undefined || c.trim() === ''

/** A note, not a row of the table: one cell of words that marks itself as one. */
// Only the marks that cannot begin an item's name: 「注文…」 and 「単位…」 are words of one.
const NOTE = /^\s*[(（]?\s*(?:※|注\s*[:：]|単位\s*[:：])/
const isNote = (cells: readonly string[]) => { const filled = cells.filter(c => !empty(c)); return filled.length === 1 && NOTE.test(filled[0]!) }
const uncounted = (cells: readonly string[]) => cells.every(empty) || isNote(cells)

/** The app's part. Null: the reading leaves a mark of the column undecided, or a row that is added has no number. */
function take(table: ReadonlyArray<readonly string[]>, r: Reading): { count: number; sum: number | null; emptyCells: number; both: boolean; brackets: boolean; scaled: Scaled[] } | null {
  const rows = table.flatMap((cells, i) => (r.skip.has(i + 1) || uncounted(cells) ? [] : [{ at: i + 1, cell: r.column === null ? '' : cells[r.column - 1] }]))
  // Cut short or shifted: which of its cells stands in which column, nobody can say.
  if (new Set(rows.map(x => table[x.at - 1].length)).size > 1) return null
  if (r.column === null) return { count: rows.length, sum: null, emptyCells: 0, both: false, brackets: false, scaled: [] }
  const added = rows.filter(x => !r.countOnly.has(x.at) && !empty(x.cell)).map(x => ({ at: x.at, is: marked(x.cell) }))
  // What a row's own words say of it (返品) is not turned round with the marks.
  const has = (m: Mark) => added.some(x => x.is?.mark === m && !r.minus.has(x.at))
  const both = has('up') && has('down'), brackets = has('brackets')
  if ((both && r.up === null) || (brackets && r.brackets === null)) return null
  // A column that is not there, or an empty one: 0 would be told as its sum.
  if (added.length === 0) return null
  const total = new Sum()
  const scaled = new Map<number, number[]>()
  for (const { at, is } of added) {
    if (is === null) return null
    const sign = r.minus.has(at) ? (is.size < 0 ? 1 : -1)
      : is.mark === 'up' ? (both && r.up === 'plus' ? 1 : -1)
      : is.mark === 'down' ? (both && r.up === 'minus' ? 1 : -1)
      : is.mark === 'brackets' ? { minus: -1, part: 0, plain: 1 }[r.brackets!.as] : 1
    const by = r.times.get(at)
    if (sign === 0) continue
    total.add(sign * is.size, by)
    if (by !== undefined && by !== 1) scaled.set(by, [...(scaled.get(by) ?? []), at])
  }
  const sum = total.value()
  return sum === null ? null : { count: rows.length, sum, emptyCells: rows.filter(x => !r.countOnly.has(x.at) && empty(x.cell)).length, both, brackets, scaled: [...scaled].map(([by, lines]) => ({ by, lines })) }
}

/**
 * The unit the table itself writes for the added column: in its headings and notes (the lines beside the rows that are
 * counted). `unsure`: a scale is said there that cannot be told on.
 */
function unitWritten(table: ReadonlyArray<readonly string[]>, r: Reading): { units: string[]; unsure: boolean } {
  const rows = table.flatMap((cells, i) => (r.skip.has(i + 1) || uncounted(cells) ? [] : [i]))
  const units = new Set<string>()
  let unsure = false
  table.forEach((cells, at) => {
    if (!r.skip.has(at + 1) && !isNote(cells)) return
    const beside = at < rows[0] || at > rows[rows.length - 1]
    cells.forEach((c, i) => {
      const alone = unitAlone(c)
      if (alone) { units.add(alone); return }
      if (!beside) return
      const own = unitOfColumn(c)
      if (own && i === (r.column ?? 0) - 1) units.add(own)
      else if (!own && saysAnyScale(c)) unsure = true
    })
  })
  return { units: [...units], unsure }
}

/**
 * A factor only where the table writes a unit or a scale: in the row that is multiplied, or in a line beside the rows
 * that are counted. Which factor it then is stays the AI's reading, told beside the number.
 */
function factorsGrounded(table: ReadonlyArray<readonly string[]>, r: Reading, scaled: readonly Scaled[]): boolean {
  // A plain 「（円）」 is a unit and no scale.
  const says = (cells: readonly string[]) => cells.some(c => /[百千万億兆]/.test(unitAlone(c) ?? unitOfColumn(c) ?? '') || saysAnyScale(c))
  const beside = table.some((cells, i) => (r.skip.has(i + 1) || isNote(cells)) && says(cells))
  return beside || scaled.every(s => s.lines.every(n => says(table[n - 1]!)))
}

/**
 * The table read by an AI where the app's own count gave no answer to what was asked. Null: it is too long to show whole, the
 * AI gave no answer in its form, or one the app cannot count by; then the count's own word stands.
 */
export async function readTable(source: CsvSource, asked: { target: string; items: readonly string[]; /** YYYY-MM-DD */ today: string }, refused: TableCount, ask: (material: unknown, signal: AbortSignal) => Promise<string | null>, signal: AbortSignal): Promise<TableReading | null> {
  const table: string[][] = []
  const shown: string[] = []
  let left = L.shown
  try {
    for await (const some of readCsvLines(source, await csvWriting(source, signal), signal)) for (const cells of some) {
      table.push(cells)
      if (cells.every(empty)) continue
      const line = `${table.length}: ${outsideValue(cells.map((c, i) => `${i + 1}=${cleanLabel(c.replace(/\p{Cf}/gu, ''), L.cell)}`).join(' | ')).outside}`
      // A part of the rows would give a number of a part.
      if ((left -= line.length) < 0) return null
      shown.push(line)
    }
  } catch (e) { if (e instanceof CsvUnreadable) return null; throw e }
  const text = await ask({
    target: outsideValue(asked.target), items: asked.items.map(outsideValue), today: asked.today,
    refused: refused.ok ? (refused.of === 'asked' ? 'part-left-open' : refused.of) : refused.why, page: { outside: shown.join('\n') },
  }, signal)
  signal.throwIfAborted()
  const parsed = text === null ? null : parseTableReading(text, asked.items.length, table.length)
  if (!parsed) return null
  const { kinds, readings: [first, second] } = parsed
  const main = take(table, first)
  // No column for a sum that was asked for: no answer, the count's own word stands.
  if (!main || main.count === 0 || (kinds.includes('sum') && main.sum === null)) return null
  if (!factorsGrounded(table, first, main.scaled)) return null
  // The unit is the table's own, never only the AI's; where the two say different things, or none for certain: no sum.
  const written = unitWritten(table, first)
  const unit = written.units[0] ?? (refused.ok ? refused.unit?.text ?? null : null)
  const same = (a: string, b: string) => a.normalize('NFKC') === b.normalize('NFKC')
  if (kinds.includes('sum') && (written.units.length > 1 || (unit !== null && parsed.unit !== null && !same(unit, parsed.unit))
    || (unit === null && (written.unsure || (!refused.ok && refused.why === 'scale-written' && parsed.unit === null))))) return null
  // Written after the numbers themselves (「1,200円」).
  const after = parsed.unit !== null && first.column !== null && table.some((cells, i) => !first.skip.has(i + 1) && said(cells[first.column! - 1] ?? '').endsWith(said(parsed.unit!)))
  const valuesOf = (t: { count: number; sum: number | null }) => kinds.map(k => (k === 'count' ? t.count : k === 'sum' ? t.sum : null))
  const others: TableReading['others'] = []
  const beside = (how: string, by: 'app' | 'ai', r: Reading) => {
    const t = take(table, r)
    const values = t && factorsGrounded(table, r, t.scaled) && valuesOf(t)
    if (t && values && ![valuesOf(main), ...others.map(o => o.values)].some(v => v.every((x, i) => x === values[i]))) {
      const own = r.column === first.column ? [unit ?? (after ? parsed.unit : null)] : unitWritten(table, r).units
      others.push({ how, by, values, unit: own.length === 1 ? own[0]! : null, scaled: t.scaled })
    }
  }
  if (main.both) beside(first.up === 'plus' ? '▲を減り、▼を増えと読むと' : '▲を増え、▼を減りと読むと', 'app', { ...first, up: first.up === 'plus' ? 'minus' : 'plus' })
  if (main.brackets && !first.brackets!.written) {
    const minus = first.brackets!.as === 'minus'
    beside(minus ? 'かっこの数を引かずに除くと' : 'かっこの数を引く数と読むと', 'app', { ...first, brackets: { as: minus ? 'part' : 'minus', written: false } })
  }
  // Of the marks the app has said the other way already.
  const sameRows = second && second.column === first.column && ['skip', 'countOnly', 'minus', 'times'].every(k => String([...second[k as 'skip']].sort()) === String([...first[k as 'skip']].sort()))
  if (second && !(sameRows && others.length > 0)) beside(second.how, 'ai', second)
  const at = refused.ok ? refused.proof.days?.column : undefined
  const days = at === undefined ? [] : table.flatMap((cells, i) => (first.skip.has(i + 1) ? [] : [cellDay(cells[at - 1] ?? '')])).filter(d => d !== null).sort()
  return {
    rows: { counted: main.count, of: shown.length }, days: at !== undefined && days.length > 0 ? { column: at, from: days[0], to: days[days.length - 1] } : null,
    values: valuesOf(main), kinds, unit: unit ?? (after ? parsed.unit : null), scaled: main.scaled, how: first.how, emptyCells: kinds.includes('sum') ? main.emptyCells : 0, others,
  }
}
