/**
 * Whether what the site answered with success is really on the site's own list, by machine: an AI points at the line
 * (browser-already-there.ts), and what follows from it is judged here alone. For a site that shows its data on pages only,
 * and for one thing sent (a table of one row) as for many: nothing here knows of a list's card or its state.
 *
 * What always holds:
 * - `OnPage` is made here and nowhere else, so no AI's word alone makes a row "in".
 * - The answer is "seen" or nothing: a row left out was not seen, which says nothing of whether it is in.
 * - It is never said on the page as it was before the send: both looks are needed, each to its end.
 * - Compared is what was sent, letter by letter, a cell of the line at a time. A value the site writes another way is not
 *   seen; one that stands under its own heading as something else (rounded, cut short) keeps the row from being seen at all.
 * Pure.
 */
import type { LookedThere } from './browser-already-there'
import { CELLS, wholeDay, wholeNumber } from './browser-point'
import { seenEnough } from './browser-work-outcome'
import { sameSpelling } from './written-values'

declare const judged: unique symbol
/** The row's columns whose sent value stands on its line, and those that do not. */
export interface OnPage { readonly saw: readonly string[]; readonly not: readonly string[]; readonly [judged]: true }

const flat = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()
/** A line's cells; an empty one inside a row is not kept by the copy, one at its end may be. */
const cellsOf = (line: string): string[] => line.split(/(?:^| )\|(?: |$)/).map(flat)

/** A cell, and the column it says it is of: by the heading above it, or by its own 「金額：」. Null: nothing says. */
interface Cell { text: string; of: number | null }

/** The line's cells with their columns, where the site's own words say so as they are written in the table. */
function told(lines: readonly string[], at: number, names: ReadonlyArray<readonly string[]>, above: readonly string[] | null = headingsOf(lines, at, names)): Cell[] {
  const cells = cellsOf(lines[at])
  return cells.map((text, i) => {
    const m = /^([^：:]+?) ?[：:](.*)$/.exec(text)
    const own = m ? columnOf(names, m[1]) : -1
    if (own >= 0) return { text: m![2].trim(), of: own }
    const c = above && above.indexOf(above[i]) === above.lastIndexOf(above[i]) ? columnOf(names, above[i]) : -1
    return { text, of: c >= 0 ? c : null }
  })
}
const columnOf = (names: ReadonlyArray<readonly string[]>, word: string): number => names.findIndex(n => n.includes(word))

/** The nearest line above with as many cells and a heading of ours, on the same page: with fewer or more, nothing says which is above which. */
function headingsOf(lines: readonly string[], at: number, names: ReadonlyArray<readonly string[]>): string[] | null {
  const many = cellsOf(lines[at]).length
  for (let i = at - 1; i >= 0 && lines[i].includes(CELLS.trim()); i--) {
    const heads = cellsOf(lines[i])
    if (heads.length === many && heads.some(h => columnOf(names, h) >= 0)) return heads
  }
  return null
}

/** The same value written another way (12,000 and 12000, 3 and 3名, 2027/2/1 and 2027-02-01). */
const same = (a: string, b: string): boolean =>
  sameSpelling(a) === sameSpelling(b) || [wholeNumber, wholeDay].some(whole => { const v = whole(a); return v !== null && v === whole(b) })

/** The columns whose value stands in a cell of its own, never one that says it is another column's: one cell stands for one column. */
function standing(cells: readonly Cell[], values: readonly (string | null)[]): Set<number> {
  const left = [...cells]
  const seen = new Set<number>()
  const take = (c: number, of: number | null) => {
    const v = values[c]
    const at = v === null || flat(v) === '' || seen.has(c) ? -1 : left.findIndex(x => x.of === of && x.text === flat(v))
    if (at < 0) return
    left.splice(at, 1)
    seen.add(c)
  }
  values.forEach((_, c) => take(c, c))
  values.forEach((_, c) => take(c, null))
  return seen
}

export interface SeenAfterAsk {
  columns: readonly string[]
  /** What the site itself calls each column, where that is known to be another word. */
  labels?: readonly string[]
  /** Every row of the table as it was sent, one not sent as it stands; null: not known what was sent there. */
  rows: ReadonlyArray<readonly (string | null)[]>
  /** The rows to tell: the site took them, and nobody saw them in. */
  targets: readonly number[]
  /** The number the site gave a row when it took it: one more thing to find on its line, never needed there and never enough alone. */
  given?: Readonly<Record<number, string>>
  before: LookedThere
  after: LookedThere
}

/** The rows seen on the site's list after they went, and not before. */
export function rowsSeenAfter({ columns, labels, rows, targets, given = {}, before, after }: SeenAfterAsk): Readonly<Record<number, OnPage>> {
  if (!before.seen.all || !after.seen.all) return {}
  const { lines, opened, at } = after.copy
  // The number stands beside the columns, with no name a heading could have.
  const sent = rows.map((r, i) => [...r, given[i] ?? ''])
  const NUMBER = columns.length
  const names = columns.map((c, i) => [c, labels?.[i] ?? c].map(flat).filter(n => n !== ''))
  // Whatever its headings say: a value that stood there before under another one is still no proof.
  const old = before.copy.lines.map((_, i) => told(before.copy.lines, i, names, null))
  // Only a page the operator went to: the one the window stood on may be the sent form, shown again.
  const pointed = Object.entries(at).flatMap(([key, line]) => {
    const row = Number(key)
    const from = opened.has(line) ? line : lines.findIndex((l, i) => opened.has(i) && l === lines[line])
    if (from < 0 || rows[row] === undefined) return []
    const cells = told(lines, from, names)
    return [{ row, line: lines[from], cells, seen: standing(cells, sent[row]) }]
  })
  const shown = new Set(pointed.flatMap(p => [...p.seen]))
  const blank = (v: string | null) => v !== null && flat(v) === ''
  return Object.fromEntries(pointed.filter(p => targets.includes(p.row)).flatMap(({ row, line, cells, seen }): Array<[number, OnPage]> => {
    // One line of the site is one thing there: said of two rows, nothing tells whose it is.
    if (pointed.some(p => p.row !== row && p.line === line)) return []
    const values = sent[row]
    // What was sent there is not known: nothing says that it is the same.
    if (values.includes(null)) return []
    const filled = columns.flatMap((_, c) => (blank(values[c]) ? [] : [c]))
    /** What stands under the column's own heading. */
    const under = (c: number) => cells.filter(x => x.of === c && x.text !== '')
    if (filled.some(c => under(c).some(x => !same(x.text, values[c]!)))) return []
    // What the list shows of other rows in this form it has to show of this one, unless its heading says it is there in another.
    if ([...filled, ...(blank(values[NUMBER]) ? [] : [NUMBER])].some(c => shown.has(c) && !seen.has(c) && under(c).length === 0)) return []
    if (!filled.some(c => seen.has(c)) || !seenEnough(seen.size, filled.length)) return []
    // Another row of the table with the same of all that was seen: nothing tells which of the two it is.
    if (sent.some((other, i) => i !== row && [...seen].every(c => other[c] === null || flat(other[c]) === flat(values[c]!)))) return []
    const found = values.map((v, c) => (seen.has(c) ? v : null))
    if (old.some(was => standing(was, found).size === seen.size)) return []
    const called = (is: (c: number) => boolean) => filled.filter(is).map(c => columns[c])
    return [[row, { saw: called(c => seen.has(c)), not: called(c => !seen.has(c)) } as unknown as OnPage]]
  }))
}
