// Which rows of a table are the member's own: a list whose write is theirs to send (`confirm: person`) lets one press stand
// only for a row they gave, whole. Two ways, both compared by machine, never the AI's word for it: the row stands in the copy
// the app took of the table when the member gave it (electron/features/browser/member-given.ts), or all its values stand
// together in one line of their own words. When unsure the answer is no: the row goes on its own card (a look, not a refusal).
import type { ListTable } from './browser-list'
import { plainText, sameSpelling, writtenByMember } from './written-values'

const cellKey = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim()

/** The numbers and dates of a text, each in one spelling; a line's own number in a list (「3. 」) is none of its values. */
const numbersOf = (text: string) => text.replace(/^\s*[(（]?\d{1,3}(?:[.．)）]\s|\t)/, '').split(/\s+/).flatMap(t => plainText(t).match(/\d{4}-\d{2}-\d{2}|\d+(?:\.\d+)?/g) ?? [])
/** Words that may be somebody's or something's name; 「追加して」「登録し」 is what to do. */
const NAME_LIKE = /(?:[\p{sc=Han}々]{2,}|[\p{sc=Katakana}ー]{2,}|[A-Za-z]{2,})(?![しすさせ])/u

/**
 * Whether the line says more than this row: a number or a date the row has not, or, when the row holds two words, another
 * word like them. Then two records may stand in it (「田中 12,000円、佐藤 8,000円」), and which value goes with which is not
 * for the app to say. A row put together from two records leaves one of each over.
 */
function saysMore(line: string, cells: readonly string[]): boolean {
  const mine = new Set(cells.flatMap(numbersOf))
  if (mine.size > 0 && numbersOf(line).some(n => !mine.has(n))) return true
  const words = cells.map(plainText).filter(c => NAME_LIKE.test(c) || !/\d/.test(c)).sort((a, b) => b.length - a.length)
  return words.length > 1 && NAME_LIKE.test(words.reduce((rest, w) => rest.split(w).join('|'), plainText(line)).replace(/\d[\d.-]*[万千億]*[円年月日]?/g, '|'))
}

const PURE_NUMBER = /^-?\d[\d.-]*$/

/**
 * The rows whose every value stands in one line of the member's own words, that line being of no other row and saying no more.
 * A line with each value as a cell of its own (a pasted table) may have columns the row has not. When those hold another number,
 * or are enough to be another record, the values must stand in the columns they stand in for the other rows.
 */
export function rowsWrittenBy(rows: readonly (readonly string[])[], texts: readonly string[]): Set<number> {
  const found = new Set<number>()
  const cells = rows.map(r => r.map(cellKey))
  const tabled: Array<{ row: number; parts: string[]; at: Array<number | null> }> = []
  for (const line of new Set(texts.flatMap(t => t.split(/\r\n?|\n/)))) {
    // A comma inside a number (「12,000円」) is no edge of a cell.
    const split = line.split(/[\t、，|]|,(?!\d{3}(?!\d))|(?<!\d),/)
    const parts = split.map(sameSpelling)
    const of = cells.flatMap((row, i) => (row.some(c => c !== '') && row.every(c => c === '' || parts.includes(sameSpelling(c)) || writtenByMember(c, [line, ...split, ...line.split(/\s+/)])) ? [i] : []))
    if (of.length !== 1) continue
    const row = of[0]
    const used = new Set<number>()
    const at = cells[row].map((c) => {
      if (c === '') return null
      const n = parts.findIndex((p, k) => p === sameSpelling(c) && !used.has(k))
      used.add(n)
      return n
    })
    if (!at.includes(-1)) tabled.push({ row, parts, at })
    else if (!saysMore(line, cells[row].filter(c => c !== ''))) found.add(row)
  }
  const ways = new Map<string, number>()
  for (const t of tabled) if (!t.at.includes(null)) ways.set(JSON.stringify(t.at), (ways.get(JSON.stringify(t.at)) ?? 0) + 1)
  const [usual, times] = [...ways].sort((a, b) => b[1] - a[1])[0] ?? ['[]', 0]
  const columns = JSON.parse(usual) as number[]
  for (const { row, parts, at } of tabled) {
    const over = parts.map((p, k) => ({ p, k })).filter(({ p, k }) => p !== '' && !at.includes(k))
    // Its number in a list, in front, is no value.
    const number = over.some(({ p, k }) => PURE_NUMBER.test(p) && !(k === 0 && /^\d{1,3}$/.test(p))) && cells[row].some(c => PURE_NUMBER.test(sameSpelling(c)))
    const record = over.length >= at.filter(k => k !== null).length
    if (!(number || record) || (times > 1 && cells[row].every((c, i) => c === '' || parts[columns[i]] === sameSpelling(c)))) found.add(row)
  }
  return found
}

/** The rows of a table that are not in the member's copy of it, each with what differs where only one cell does. */
export interface RowsBesideCopy { own: ReadonlySet<number>; changed: ReadonlyMap<number, { column: string; from: string; to: string }> }

/** Each row of `now` against the copy: the same values under the same headings, each row of the copy standing for one. */
export function rowsBesideCopy(copy: ListTable, now: ListTable): RowsBesideCopy {
  const columns = now.columns.map(c => copy.columns.findIndex(x => cellKey(x) === cellKey(c)))
  const own = new Set<number>()
  const changed = new Map<number, { column: string; from: string; to: string }>()
  // A column more or less, or named otherwise: which value stood where can no longer be said.
  if (columns.includes(-1) || copy.columns.length !== now.columns.length) return { own, changed }
  const left = new Map<string, number>()
  const given = copy.rows.map(r => columns.map(c => sameSpelling(r[c] ?? '')))
  for (const r of given) left.set(JSON.stringify(r), (left.get(JSON.stringify(r)) ?? 0) + 1)
  const cells = now.rows.map(r => columns.map((_, i) => sameSpelling(r[i] ?? '')))
  cells.forEach((r, row) => {
    const n = left.get(JSON.stringify(r)) ?? 0
    if (n > 0) { own.add(row); left.set(JSON.stringify(r), n - 1) }
  })
  cells.forEach((r, row) => {
    if (own.has(row)) return
    const near = given.flatMap((g, at) => ((left.get(JSON.stringify(g)) ?? 0) > 0 && g.filter((v, i) => v !== r[i]).length === 1 ? [at] : []))
    if (near.length !== 1) return
    const i = given[near[0]].findIndex((v, k) => v !== r[k])
    changed.set(row, { column: now.columns[i], from: copy.rows[near[0]][columns[i]] ?? '', to: now.rows[row][i] ?? '' })
  })
  return { own, changed }
}

/** Where a name may begin: the start of a line, or after a mark that ends what stood before. Never after a word: 「11月 支払.csv」 may be another file. */
const BEGINS = /(?:^|[\r\n「『（([【<"'、。,:：!！?？@])[^\S\r\n]*$/

/**
 * Does the member's text name this file: its whole name, where a name begins, and, where a folder stands before it, that
 * folder. Not a part of the longer name of another table (`others`). When unsure it does not.
 */
export function namesFile(text: string, companyPath: string, others: readonly string[] = []): boolean {
  const [said, whole] = [text.normalize('NFC'), companyPath.normalize('NFC')]
  const nameOf = (p: string) => p.normalize('NFC').split('/').at(-1) ?? ''
  const name = nameOf(whole)
  const longer = others.map(nameOf).filter(o => o.length > name.length && o.endsWith(name))
  for (let at = name === '' ? -1 : said.indexOf(name); at !== -1; at = said.indexOf(name, at + 1)) {
    const before = said.slice(0, at)
    if (/^[A-Za-z0-9]/.test(said.slice(at + name.length)) || longer.some(o => `${before}${name}`.endsWith(o))) continue
    const from = before.endsWith('/') ? before.search(/[^\s「」『』（）()"'、。,]*$/) : at
    if (!BEGINS.test(before.slice(0, from))) continue
    const folder = before.slice(from).replace(/^\/+/, '')
    if (folder === '' || `/${whole.slice(0, -name.length)}`.endsWith(`/${folder}`) || folder.endsWith(`/${whole.slice(0, -name.length)}`)) return true
  }
  return false
}
