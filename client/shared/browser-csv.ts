/**
 * A CSV file as a table: its headings and its rows, every cell the letters the file holds (a number, a date, a leading
 * zero, a comma and a unit as written; an empty cell ''), in the file's order. All or nothing: a file that is not one clean
 * table gives no table, never a part of one or a mended one. What a cell means is the reader's to decide. Pure.
 *
 * Two readers of the same letters, quotes and separators: `readCsvTable` for a small, clean table that is held as a whole
 * (its rows go into a site), and `readCsvLines` for a file of any length read piece by piece, whatever stands over or
 * under its table, for one who says which line is what (browser-table-count.ts).
 */
export interface CsvTable { columns: readonly string[]; rows: ReadonlyArray<readonly string[]> }

/** `too-large`: past a limit below; `letters`: neither UTF-8 nor Shift_JIS; `not-a-table`: rows of unlike lengths, a quote left open, one column, no row under the headings. */
export type CsvProblem = 'too-large' | 'letters' | 'not-a-table'

export const CSV_LIMITS = Object.freeze({ bytes: 10 * 1024 * 1024, rows: 5_000, columns: 60 })

/** The file's letters: UTF-8 (its mark left out), else Shift_JIS as Windows writes it; null when neither explains every byte. */
export function csvLetters(bytes: Uint8Array): string | null {
  for (const encoding of ['utf-8', 'shift_jis']) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes) } catch { /* the next one */ }
  }
  return null
}

/** ="0012": how a file keeps a program from taking the zeros off. Any other cell that begins with = stays as written, never worked out. */
const KEPT_TEXT = /^="([^"]*)"$/

/** What one record of a file may be at most. */
interface RecordLimits { columns: number; cell: number; record: number }
const TABLE_RECORD: RecordLimits = { columns: CSV_LIMITS.columns, cell: Infinity, record: Infinity }

/**
 * The record that starts at `at`, by one separator; quotes as RFC 4180 has them, and only around a whole cell. `last`: no
 * more text follows; else a record the text ends within is `more`.
 */
function recordAt(text: string, at: number, separator: string, limits: RecordLimits, last: boolean): { cells: string[]; next: number } | 'more' | CsvProblem {
  const start = at
  const cells: string[] = []
  const more = () => (text.length - start > limits.record ? 'too-large' as const : 'more' as const)
  for (;;) {
    let cell = ''
    if (text[at] === '"') {
      for (;;) {
        const close = text.indexOf('"', at + 1)
        if (close < 0) return last ? 'not-a-table' : more()
        cell += text.slice(at + 1, close)
        at = close + 1
        if (text[at] !== '"') break
        cell += '"'
      }
    } else {
      const from = at
      while (at < text.length && text[at] !== separator && text[at] !== '\n' && text[at] !== '\r') at++
      cell = text.slice(from, at)
    }
    // At its end nobody can say yet what comes next: a quote, or the second half of a line's end.
    if (!last && (at >= text.length || (text[at] === '\r' && at + 1 >= text.length))) return more()
    cells.push(cell.replace(KEPT_TEXT, '$1'))
    if (cells.length > limits.columns || cell.length > limits.cell || at - start > limits.record) return 'too-large'
    if (text[at] === separator) { at++; continue }
    if (at < text.length) {
      if (text[at] !== '\n' && text[at] !== '\r') return 'not-a-table'
      at += text.startsWith('\r\n', at) ? 2 : 1
    }
    return { cells, next: at }
  }
}

// eslint-disable-next-line no-control-regex -- the point is to find control characters
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/

function recordsOf(text: string, separator: string): string[][] | CsvProblem {
  const records: string[][] = []
  for (let at = 0; at < text.length;) {
    const read = recordAt(text, at, separator, TABLE_RECORD, true)
    if (typeof read === 'string') return read === 'more' ? 'not-a-table' : read
    records.push(read.cells)
    if (records.length > CSV_LIMITS.rows + 1) return 'too-large'
    at = read.next
  }
  return records
}

export function readCsvTable(bytes: Uint8Array): { ok: true; table: CsvTable } | { ok: false; why: CsvProblem } {
  const no = (why: CsvProblem) => ({ ok: false as const, why })
  if (bytes.length > CSV_LIMITS.bytes) return no('too-large')
  const letters = csvLetters(bytes)
  if (letters === null) return no('letters')
  if (CONTROL.test(letters)) return no('not-a-table')
  // Empty lines after the last row say nothing; one between rows does.
  const text = letters.replace(/[\r\n]+$/, '')
  let why: CsvProblem = 'not-a-table'
  for (const separator of [',', '\t']) {
    const records = recordsOf(text, separator)
    if (typeof records === 'string') { why = records; continue }
    const [columns, ...rows] = records
    if (columns && columns.length > 1 && rows.length > 0 && rows.every(r => r.length === columns.length)) return { ok: true, table: { columns, rows } }
  }
  return no(why)
}

// ── A file of any length ────────────────────────────────────────────────────────────────────────────────────────────

/** The file from its beginning, piece by piece, anew each time it is asked. */
export type CsvSource = () => AsyncIterable<Uint8Array>
/** How this file is written (`csvWriting`). */
export interface CsvWriting { encoding: 'utf-8' | 'shift_jis'; separator: ',' | '\t' }

const LINE: RecordLimits = { columns: 200, cell: 10_000, record: 1_000_000 }
/** What the separator is told by. */
const HEAD_LETTERS = 64 * 1024

/** A file that is not read further, with why. */
export class CsvUnreadable extends Error {
  constructor(readonly why: CsvProblem) { super(why) }
}

async function* textOf(source: CsvSource, encoding: CsvWriting['encoding'], signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new TextDecoder(encoding, { fatal: true })
  const letters = (bytes?: Uint8Array) => { try { return bytes ? decoder.decode(bytes, { stream: true }) : decoder.decode() } catch { throw new CsvUnreadable('letters') } }
  const checked = (text: string) => { if (CONTROL.test(text)) throw new CsvUnreadable('not-a-table'); return text }
  for await (const piece of source()) {
    signal.throwIfAborted()
    yield checked(letters(piece))
  }
  signal.throwIfAborted()
  yield checked(letters())
}

/** How often that separator parts two cells in the beginning of the text; 0 when it is no table by it. */
function partedBy(head: string, separator: string, last: boolean): number {
  let parted = 0
  for (let at = 0; at < head.length;) {
    const read = recordAt(head, at, separator, LINE, last)
    if (read === 'more') break
    if (typeof read === 'string') return 0
    parted += read.cells.length - 1
    at = read.next
  }
  return parted
}

/** The letters that explain the whole file (read once to its end for each tried), and the separator that parts its beginning more often (a comma when neither does). */
export async function csvWriting(source: CsvSource, signal: AbortSignal): Promise<CsvWriting> {
  for (const encoding of ['utf-8', 'shift_jis'] as const) {
    let head = ''
    let whole = true
    try {
      for await (const text of textOf(source, encoding, signal)) {
        if (head.length < HEAD_LETTERS) head += text
        else if (text !== '') whole = false
      }
    } catch (e) {
      if (e instanceof CsvUnreadable && e.why === 'letters') continue
      throw e
    }
    return { encoding, separator: partedBy(head, '\t', whole) > partedBy(head, ',', whole) ? '\t' : ',' }
  }
  throw new CsvUnreadable('letters')
}

/**
 * Every line of the file as its cells, in order and none left out, as many at a time as a piece of the file ends; empty
 * lines after the last one that says something are not given. Throws `CsvUnreadable` at what is not one: what was given
 * before it is then no part of an answer.
 */
export async function* readCsvLines(source: CsvSource, { encoding, separator }: CsvWriting, signal: AbortSignal): AsyncGenerator<string[][]> {
  let rest = ''
  let empty = 0
  const take = (text: string, last: boolean): string[][] => {
    rest += text
    const lines: string[][] = []
    let at = 0
    while (at < rest.length) {
      const read = recordAt(rest, at, separator, LINE, last)
      if (read === 'more') break
      if (typeof read === 'string') throw new CsvUnreadable(read)
      if (/[\r\n]/.test(rest[at])) empty++
      else {
        for (; empty > 0; empty--) lines.push([''])
        lines.push(read.cells)
      }
      at = read.next
    }
    rest = rest.slice(at)
    return lines
  }
  for await (const text of textOf(source, encoding, signal)) {
    const lines = take(text, false)
    if (lines.length > 0) yield lines
  }
  const lines = take('', true)
  if (lines.length > 0) yield lines
}
