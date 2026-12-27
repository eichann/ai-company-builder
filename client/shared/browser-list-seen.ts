/**
 * Whether a row the site answered with success is really on the site's own list, by machine: an AI points at the line
 * (browser-already-there.ts), and what follows from it is judged here alone. For a site that shows its data on pages only.
 *
 * What always holds:
 * - `OnPage` is made here and nowhere else, so no AI's word alone makes a row "in".
 * - The answer is "seen" or nothing: a row left out was not seen, which says nothing of whether it is in.
 * - Compared is what was sent, letter by letter, a cell of the line at a time. A value the site writes another way is not seen.
 * Pure.
 */
import type { LookedThere } from './browser-already-there'
import { seenEnough } from './browser-work-outcome'

declare const judged: unique symbol
/** The row's columns whose sent value stands on its line, and those that do not. */
export interface OnPage { readonly saw: readonly string[]; readonly not: readonly string[]; readonly [judged]: true }

const flat = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()

/** The columns whose value stands on the line as a cell of its own: one cell stands for one column. */
function standing(line: string, values: readonly (string | null)[]): Set<number> {
  const cells = line.split(/(?:^| )\|(?: |$)/).map(flat)
  const seen = new Set<number>()
  values.forEach((v, c) => {
    const at = v === null || flat(v) === '' ? -1 : cells.indexOf(flat(v))
    if (at < 0) return
    cells.splice(at, 1)
    seen.add(c)
  })
  return seen
}

export interface SeenAfterAsk {
  columns: readonly string[]
  /** Every row of the table as it was sent, one not sent as it stands; null: not known what was sent there. */
  rows: ReadonlyArray<readonly (string | null)[]>
  /** The rows to tell: the site took them, and nobody saw them in. */
  targets: readonly number[]
  before: LookedThere
  after: LookedThere
}

/** The rows seen on the site's list after they went, and not before. */
export function rowsSeenAfter({ columns, rows, targets, before, after }: SeenAfterAsk): Readonly<Record<number, OnPage>> {
  if (!before.seen.all || !after.seen.all) return {}
  const { lines, opened, at } = after.copy
  // Only a page the operator went to: the one the window stood on may be the sent form, shown again.
  const pointed = Object.entries(at).flatMap(([row, line]) => {
    const text = opened.has(line) ? lines[line] : lines.find((l, i) => opened.has(i) && l === lines[line])
    return text === undefined || rows[Number(row)] === undefined ? [] : [{ row: Number(row), seen: standing(text, rows[Number(row)]) }]
  })
  const shown = new Set(pointed.flatMap(p => [...p.seen]))
  const blank = (v: string | null) => v !== null && flat(v) === ''
  return Object.fromEntries(pointed.filter(p => targets.includes(p.row)).flatMap(({ row, seen }): Array<[number, OnPage]> => {
    const values = rows[row]
    // What was sent there is not known: nothing says that it is the same.
    if (values.includes(null)) return []
    const filled = columns.flatMap((_, c) => (blank(values[c]) ? [] : [c]))
    // With no other row to tell what the list shows, all of it has to be there.
    const must = pointed.length > 1 ? filled.filter(c => shown.has(c)) : filled
    if (!seenEnough(seen.size, filled.length) || !must.every(c => seen.has(c))) return []
    // Another row of the table with the same of all that was seen: nothing tells which of the two it is.
    if (rows.some((other, i) => i !== row && [...seen].every(c => other[c] === null || flat(other[c]) === flat(values[c]!)))) return []
    if (before.copy.lines.some(l => { const was = standing(l, values.map((v, c) => (seen.has(c) ? v : null))); return was.size === seen.size })) return []
    const names = (is: (c: number) => boolean) => filled.filter(is).map(c => columns[c])
    return [[row, { saw: names(c => seen.has(c)), not: names(c => !seen.has(c)) } as unknown as OnPage]]
  }))
}
