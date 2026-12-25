// Which rows of a table are the member's own: a list whose write is theirs to send (`confirm: person`) lets one press stand
// only for a row they gave, whole. Two ways, both compared by machine, never the AI's word for it: the row stands in the copy
// the app took of the table when the member gave it (electron/features/browser/member-given.ts), or all its values stand
// together in one line of their own words. When unsure the answer is no: the row goes on its own card (a look, not a refusal).
import type { ListTable } from './browser-list'
import { sameSpelling, writtenByMember } from './written-values'

const cellKey = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim()

/** Every value of the row in one line of the member's own words: as the cells of a pasted table, or each as a word of its own. */
export function rowWrittenBy(row: readonly string[], texts: readonly string[]): boolean {
  const cells = row.map(cellKey).filter(c => c !== '')
  if (cells.length === 0) return false
  return texts.flatMap(t => t.split(/\r\n?|\n/)).some((line) => {
    // A comma inside a number (「12,000円」) is no edge of a cell.
    const parts = line.split(/[\t、，|]|,(?!\d{3}(?!\d))|(?<!\d),/)
    const said = new Set(parts.map(cellKey))
    return cells.every(c => said.has(c) || writtenByMember(c, [line, ...parts]))
  })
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

/**
 * Does the member's text name this file: its name as a word of its own (not the end of a longer one: 「支払.csv」 is not in
 * 「11月支払.csv」), and, where a folder stands before it, that folder.
 */
export function namesFile(text: string, companyPath: string): boolean {
  const [said, whole] = [text.normalize('NFC'), companyPath.normalize('NFC')]
  const name = whole.split('/').at(-1) ?? ''
  for (let at = name === '' ? -1 : said.indexOf(name); at !== -1; at = said.indexOf(name, at + 1)) {
    if (/^[A-Za-z0-9]/.test(said.slice(at + name.length))) continue
    const before = said.slice(0, at)
    if (before.endsWith('/')) {
      const folder = before.slice(before.search(/[^\s「」『』（）()"'、。,]*$/)).replace(/^\/+/, '')
      if (`/${whole.slice(0, -name.length)}`.endsWith(`/${folder}`) || folder.endsWith(`/${whole.slice(0, -name.length)}`)) return true
      continue
    }
    if (!/[\p{sc=Han}\p{sc=Katakana}ー々A-Za-z0-9_.-]$/u.test(before)) return true
  }
  return false
}
