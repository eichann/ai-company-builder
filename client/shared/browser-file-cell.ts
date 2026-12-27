/**
 * Values of one thing off a file a site handed out: the member's words name the thing by its number (R-1042) and what is
 * wanted of it (会員番号, 着く日). An AI without tools points, as it does on a page (browser-point.ts): at the heading of the
 * number's column and, for each value, at the value and at its column's heading. It gives no value.
 *
 * - The app reads every line of the file: the rows of that number are those whose cell in the pointed column is the number,
 *   whole. A value is taken off one of them alone, in the column of its own heading.
 * - A heading that stands over two columns, and a number where the file says a scale (千円), give no value.
 * - A value with something else in its cell (1,200円（税込）, 取消 3,000円) is the AI's reading, and is marked as such
 *   (`byAi`), as a page's is (browser-part-read.ts): what the other words mean is the AI's to judge, and no list of them is
 *   here. Where it says that they change the value nothing is taken, and the cell's words go back for the person's card (`cell`).
 * - What the app cannot tell is said for that card beside the value (`Pointed.line`): what else its cell says, how many other
 *   rows have that number, and that the same letters stand in another column too.
 *
 * The key is the caller's to check: letters of the member's own words. No site word and no business word. Pure. Removing the
 * feature: this file.
 */
import { CsvUnreadable, csvWriting, readCsvLines, type CsvProblem, type CsvSource } from './browser-csv'
import { BROWSER_POINT_PROMPT, evidence, headingSaid, pointedPlaces, pointMaterial, pointPage, readPointed, said, wholeCode, wholeDay, wholeNumber, type Pointed, type PointItem, type PointedPlace, type PointValue } from './browser-point'
import { changed } from './browser-part-read'
import { saysAnyScale, unitInRow } from './browser-table-cells'

export const FILE_CELL_LIMITS = Object.freeze({
  /** Lines shown from the beginning and the end; a table's headings are looked for among the first. */
  first: 15, last: 5,
  /** Rows with the number in one column, and in all of them together. */
  ofColumn: 10, rows: 60,
  /** Letters shown. */
  shown: 40_000,
})
const L = FILE_CELL_LIMITS

/** `not-there`: no cell of the file is that number. `many-of-that-number`: more rows of it than the AI can be shown. */
export type FileCellProblem = CsvProblem | 'not-there' | 'not-pointed' | 'many-of-that-number'
/** `cell`: of a value that was not taken though its cell is known, what that cell says (outside text, for the person's screen alone; `around` tells whether it may be shown). */
export type FileCell = Pointed & { cell?: string }
export type FileCells = { ok: true; read: FileCell[] } | { ok: false; why: FileCellProblem }

interface FileLook {
  lines: number
  /** The lines to show, by their number. */
  held: Map<number, string[]>
  /** By column: the lines whose cell there is the number, whole. */
  rows: Map<number, number[]>
  /** Lines that are one note about the file's scale (以下、単位：千円). */
  scales: number
  /** Columns with a cell that says a scale, wherever it stands: in the heading, or in a line of units under it. */
  scaled: Set<number>
}

/** Every line, once. Null: the number stands in more rows than can be shown. */
async function look(source: CsvSource, key: string, signal: AbortSignal): Promise<FileLook | null> {
  const seen: FileLook = { lines: 0, held: new Map(), rows: new Map(), scales: 0, scaled: new Set() }
  const last: Array<[number, string[]]> = []
  const found = new Set<number>()
  for await (const some of readCsvLines(source, await csvWriting(source, signal), signal)) for (const cells of some) {
    const line = ++seen.lines
    if (line <= L.first) seen.held.set(line, cells)
    last.push([line, cells])
    if (last.length > L.last) last.shift()
    const filled = cells.filter(c => c.trim() !== '')
    if (filled.length === 1 && saysAnyScale(filled[0])) seen.scales++
    cells.forEach((c, i) => {
      if (saysAnyScale(c)) seen.scaled.add(i)
      if (said(c) !== key) return
      const at = seen.rows.get(i) ?? []
      seen.rows.set(i, at)
      at.push(line)
      // One more than is taken: that there are more of them is known by it.
      if (at.length <= L.ofColumn) { found.add(line); seen.held.set(line, cells) }
    })
    if (found.size > L.rows) return null
  }
  for (const [line, cells] of last) seen.held.set(line, cells)
  return seen
}

const NONE: FileCell = { value: { kind: 'unsure' }, line: null }

/** The words pointed at are all that the cell says, a number's currency and counter and a day's weekday and time aside. */
function allOf(cell: string, words: string, value: PointValue): boolean {
  if (said(cell) === said(words)) return true
  if (value.kind === 'number') return wholeNumber(cell) === value.value
  if (value.kind === 'date') return wholeDay(cell) === value.value
  return value.kind === 'code' && wholeCode(cell) === value.value
}

/** The values of `items` (the asker's own names) of the thing numbered `key`, in their order: `unsure` for each that is not certain. */
export async function readFileCells(source: CsvSource, asked: { target: string; key: string; items: readonly string[] }, ask: (prompt: string, material: unknown, signal: AbortSignal) => Promise<string | null>, signal: AbortSignal): Promise<FileCells> {
  const no = (why: FileCellProblem): FileCells => ({ ok: false, why })
  const key = said(asked.key)
  try {
    const seen = await look(source, key, signal)
    if (!seen) return no('many-of-that-number')
    if (key === '' || seen.rows.size === 0) return no('not-there')

    const shown = [...seen.held].sort(([a], [b]) => a - b)
    const numbers: number[] = []
    const lines = shown.flatMap(([line, cells], i) => {
      const gap = line - (i === 0 ? 0 : shown[i - 1][0]) - 1
      const left = gap > 0 ? [{ row: false, places: [`（ここの ${gap} 行は見せていない）`] }] : []
      numbers.push(...left.map(() => 0), line)
      return [...left, { row: true, places: cells }]
    })
    const page = pointPage({ lines, truncated: false })
    if (page.lines.reduce((n, l) => n + l.text.length, 0) > L.shown) return no('too-large')
    const cellsOf = (p: PointedPlace) => seen.held.get(numbers[p.line.at]) ?? []

    const items: PointItem[] = [
      { label: `番号「${key}」の列の見出し`, kind: 'any' },
      ...asked.items.flatMap((label): PointItem[] => [{ label: `${label}（「${key}」の行の値）`, kind: 'any' }, { label: `${label} の列の見出し`, kind: 'any' }]),
    ]
    const text = await ask(BROWSER_POINT_PROMPT, pointMaterial(asked.target, items, page), signal)
    signal.throwIfAborted()
    const places = text === null ? null : pointedPlaces(text, items.length, page)
    const read = text === null ? null : readPointed(text, items.length, page)
    if (!places || !read) return no('not-pointed')

    /** The one column a heading stands over, and its line; null when it stands over two. */
    const headed = (p: PointedPlace | null) => {
      if (!p) return null
      const cells = cellsOf(p)
      const at = cells.flatMap((c, i) => (headingSaid(c) !== '' && headingSaid(c) === headingSaid(p.words) ? [i] : []))
      return at.length === 1 ? { column: at[0], line: numbers[p.line.at], width: cells.length, name: headingSaid(p.words) } : null
    }
    const own = headed(places[0])
    const rows = own ? (seen.rows.get(own.column) ?? []).filter(line => line > own.line) : []
    if (!own || rows.length === 0) return no('not-pointed')
    if (rows.length > L.ofColumn) return no('many-of-that-number')
    const elsewhere = new Set([...seen.rows].flatMap(([i, at]) => (i === own.column ? [] : at.filter(line => !rows.includes(line))))).size

    const values = asked.items.map((_, i) => {
      const [place, value, head] = [places[i * 2 + 1], read[i * 2 + 1], headed(places[i * 2 + 2])]
      const line = place ? numbers[place.line.at] : 0
      if (!place || !head || !rows.includes(line) || head.line >= rows[0]) return null
      const cells = cellsOf(place)
      if (cells.length !== own.width || cells.length !== head.width || !said(cells[head.column]).includes(said(place.words))) return null
      const over = shown.flatMap(([n, c]) => (n <= head.line && c.length === cells.length ? [c[head.column]] : []))
      const around = { line: place.line.text, over }
      const unread = { line, read: { ...NONE, around, cell: evidence(said(cells[head.column]), place.words) } }
      if (value.value.kind === 'unsure') return unread
      const whole = allOf(cells[head.column], place.words, value.value)
      if (!whole && value.value.kind === 'number' && changed({ line: { text: said(cells[head.column]) }, words: place.words })) return unread
      if (value.value.kind === 'number' && (seen.scales > 0 || seen.scaled.has(head.column) || cells.some(unitInRow) || shown.some(([n, c]) => n < head.line && n < own.line && c.some(saysAnyScale)))) return unread
      return { line, read: { value: value.value, around, ...(whole ? {} : { byAi: 'part' as const }), line: [
        `「${own.name}」が ${key} の行（${line}行目）の「${head.name}」`,
        ...(whole ? [] : [`マスには「${evidence(said(cells[head.column]), place.words)}」とあります`]),
        ...(rows.length > 1 ? [`同じ番号の行が、ほかに${rows.length - 1}行あります。選んだ行：${evidence(place.line.text, place.words)}`] : []),
        ...(elsewhere > 0 ? [`「${own.name}」でない列に ${key} がある行も、${elsewhere}行あります`] : []),
      ].join('。') } }
    })
    // Values of two rows are of two things.
    if (new Set(values.flatMap(v => (v ? [v.line] : []))).size > 1) return no('not-pointed')
    return { ok: true, read: values.map(v => v?.read ?? NONE) }
  } catch (e) {
    if (e instanceof CsvUnreadable) return no(e.why)
    throw e
  }
}
