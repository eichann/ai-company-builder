/**
 * A CSV file as a table: its headings and its rows, every cell the letters the file holds (a number, a date, a leading
 * zero, a comma and a unit as written; an empty cell ''), in the file's order. All or nothing: a file that is not one clean
 * table gives no table, never a part of one or a mended one. What a cell means is the reader's to decide. Pure.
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

/** The records of the text by one separator; quotes as RFC 4180 has them, and only around a whole cell. */
function recordsOf(text: string, separator: string): string[][] | CsvProblem {
  const records: string[][] = []
  let cells: string[] = []
  let at = 0
  while (at < text.length) {
    let cell = ''
    if (text[at] === '"') {
      for (;;) {
        const close = text.indexOf('"', at + 1)
        if (close < 0) return 'not-a-table'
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
    cells.push(cell.replace(KEPT_TEXT, '$1'))
    if (cells.length > CSV_LIMITS.columns) return 'too-large'
    if (text[at] === separator) {
      at++
      if (at < text.length) continue
      cells.push('')
    } else if (at < text.length) {
      if (text[at] !== '\n' && text[at] !== '\r') return 'not-a-table'
      at += text.startsWith('\r\n', at) ? 2 : 1
    }
    records.push(cells)
    cells = []
    if (records.length > CSV_LIMITS.rows + 1) return 'too-large'
  }
  return records
}

export function readCsvTable(bytes: Uint8Array): { ok: true; table: CsvTable } | { ok: false; why: CsvProblem } {
  const no = (why: CsvProblem) => ({ ok: false as const, why })
  if (bytes.length > CSV_LIMITS.bytes) return no('too-large')
  const letters = csvLetters(bytes)
  if (letters === null) return no('letters')
  // eslint-disable-next-line no-control-regex -- the point is to find control characters
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(letters)) return no('not-a-table')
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
