/**
 * Whether what the site answered with success is really on the site's own list, by machine: an AI points at the line
 * (browser-already-there.ts), and what follows from it is judged here alone. For a site that shows its data on pages only,
 * and for one thing sent (a table of one row) as for many: nothing here knows of a list's card or its state.
 *
 * What always holds:
 * - `OnPage` is made here and nowhere else, so no AI's word alone makes a row "in".
 * - The answer is "seen" or nothing: a row left out was not seen, which says nothing of whether it is in.
 * - It is never said on the page as it was before the send: both looks are needed, each to its end.
 * - Compared is what was sent, a cell of the line at a time: letter by letter, and under the column's own heading a day or a
 *   whole number written another way too, where the whole cell is that and nothing else (`isSame`). One that stands there as
 *   something else (rounded, cut short, 2027.10 for 2027.1) keeps the row from being seen at all.
 * - What only may be the same (`mayBeSame`) is ever a reason not to say "seen", never one to say it.
 * Pure.
 */
import type { LookedThere } from './browser-already-there'
import { writtenWays } from './browser-list-spelling'
import { CELLS, wholeNumber } from './browser-point'
import { seenEnough } from './browser-work-outcome'
import { sameSpelling } from './written-values'

declare const judged: unique symbol
/** The row's columns whose sent value stands on its line, and those that do not. */
export interface OnPage { readonly saw: readonly string[]; readonly not: readonly string[]; readonly [judged]: true }

const flat = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim()
/** A line's cells; an empty one inside a row is not kept by the copy, one at its end may be. */
const cellsOf = (line: string): string[] => line.split(/(?:^| )\|(?: |$)/).map(flat)

/** A cell, and the column it says it is of: by the heading above it, or by its own 「金額：」. Null: nothing says; `OTHER`: it is of none of ours. */
interface Cell { text: string; of: number | null }
/** What `columnOf` says of a heading that is none of ours. */
const OTHER = -1

/** The line's cells with their columns, where the site's own words say so as they are written in the table. */
function told(lines: readonly string[], at: number, names: ReadonlyArray<readonly string[]>, above: readonly string[] | null = headingsOf(lines, at, names)): Cell[] {
  const cells = cellsOf(lines[at])
  return cells.map((text, i) => {
    const m = /^([^：:]+?) ?[：:](.*)$/.exec(text)
    const own = m ? columnOf(names, m[1]) : -1
    if (own >= 0) return { text: m![2].trim(), of: own }
    // Under a heading that is read, a value is that heading's alone: a 1 under 「No.」 is not the 1 that was sent as a number of things.
    return { text, of: above === null ? null : columnOf(names, above[i]) }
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

const equal = <T>(a: T | null, b: T | null): boolean => a !== null && a === b
/** What stands around a cell's number: its currency or counter. */
const unitOf = (s: string) => s.normalize('NFKC').replace(/[-\d,.\s]/g, '').replace('¥', '円')
/** For sure the same whole number: 12,000 and 12000, 24 and 24名; not 3箱 and 3個, nor what a point or a leading zero makes doubtful. */
const sameCount = (a: string, b: string): boolean =>
  !/[.．]/.test(a + b) && equal(wholeNumber(a), wholeNumber(b)) && (unitOf(a) === unitOf(b) || unitOf(a) === '' || unitOf(b) === '')
/** A day as a cell writes it, wholly: its year, weekday and time where it says them. */
interface Day { year: string | null; of: string; time: string | null }
function dayOf(cell: string): Day | null {
  const m = /^(?:(\d{4})(?:([-/.])(\d{1,2})\2(\d{1,2})|年(\d{1,2})月(\d{1,2})日)|(\d{1,2})(?:\/(\d{1,2})|月(\d{1,2})日))(?: ?[(（]([日月火水木金土])[)）])?(?:[ T](\d{1,2}:\d{2})(?::00)?)?$/.exec(flat(cell))
  if (!m) return null
  const [month, day] = [m[3] ?? m[5] ?? m[7], m[4] ?? m[6] ?? m[8] ?? m[9]].map(Number)
  // Not that day's own weekday: one of the two is wrong, and nothing says which.
  if (m[1] && m[10] && '日月火水木金土'[new Date(Date.UTC(Number(m[1]), month - 1, day)).getUTCDay()] !== m[10]) return null
  return { year: m[1] ?? null, of: `${month}/${day}`, time: m[11]?.padStart(5, '0') ?? null }
}
/** Both write a day, and it is the same one: `sure` when both say its year, and its time or neither does; `maybe` when one says less than the other. */
function sameDay(a: string, b: string): 'sure' | 'maybe' | null {
  const [x, y] = [dayOf(a), dayOf(b)]
  if (!x || !y || x.of !== y.of || (x.year && y.year && x.year !== y.year) || (x.time && y.time && x.time !== y.time)) return null
  return x.year && y.year && !x.time === !y.time ? 'sure' : 'maybe'
}
/** For sure the same: one of the ways the value may be written, or a cell that is wholly that number with its counter, or that day (with its own weekday, and the same time where one is said). */
const isSame = (sent: string, shown: string): boolean =>
  writtenWays(flat(sent)).has(shown) || sameCount(sent, shown) || sameDay(sent, shown) === 'sure'
const mayBeSame = (a: string, b: string): boolean => sameSpelling(a) === sameSpelling(b) || equal(wholeNumber(a), wholeNumber(b)) || sameDay(a, b) !== null

/** The columns whose value stands in a cell of its own, never one that says it is another column's: one cell stands for one column. `before`: what may have stood there already, under any heading. */
function standing(cells: readonly Cell[], values: readonly (string | null)[], columns: number, before = false, chosen: ReadonlySet<number> = new Set()): Set<number> {
  const left = [...cells]
  const seen = new Set<number>()
  const take = (c: number, of: number | null) => {
    const v = values[c]
    const at = v === null || flat(v) === '' || seen.has(c) ? -1 : left.findIndex(x => x.of === of && (before ? mayBeSame(v, x.text) : of !== null && of !== OTHER && !chosen.has(c) ? isSame(v, x.text) : x.text === flat(v)))
    if (at < 0) return
    left.splice(at, 1)
    seen.add(c)
  }
  values.forEach((_, c) => take(c, c))
  values.forEach((_, c) => take(c, null))
  // The number the site gave has a name of the site's own, if any.
  take(columns, OTHER)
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
  /** Columns picked from a site's list of choices: under their headings only the chosen words themselves stand for them. */
  chosen?: ReadonlySet<number>
  /** The number the site gave a row when it took it: one more thing to find on its line, never needed there and never enough alone. */
  given?: Readonly<Record<number, string>>
  before: LookedThere
  after: LookedThere
}

/** The rows seen on the site's list after they went, and not before. */
export const rowsSeenAfter = (ask: SeenAfterAsk): Readonly<Record<number, OnPage>> => judge(ask).seen
/** Of the others, those that stand there now with all that was sent, as something alike did before: a person can count them, nothing here can. */
export const rowsAlikeBefore = (ask: SeenAfterAsk): readonly number[] => judge(ask).alike

function judge({ columns, labels, rows, targets, given = {}, chosen = new Set<number>(), before, after }: SeenAfterAsk): { seen: Readonly<Record<number, OnPage>>; alike: readonly number[] } {
  if (!before.seen.all || !after.seen.all) return { seen: {}, alike: [] }
  const alike: number[] = []
  const { lines, opened, at } = after.copy
  // The number stands beside the columns, with no name a heading could have.
  const sent = rows.map((r, i) => [...r, given[i] ?? ''])
  const NUMBER = columns.length
  const names = columns.map((c, i) => [c, labels?.[i] ?? c].map(flat).filter(n => n !== ''))
  // Whatever its headings say: a value that stood there before under another one is still no proof. `days`: the same line as its headings do say.
  const old = before.copy.lines.map((_, i) => ({ cells: told(before.copy.lines, i, names, null), days: told(before.copy.lines, i, names) }))
  // Only a page the operator went to: the one the window stood on may be the sent form, shown again.
  const pointed = Object.entries(at).flatMap(([key, line]) => {
    const row = Number(key)
    const from = opened.has(line) ? line : lines.findIndex((l, i) => opened.has(i) && l === lines[line])
    if (from < 0 || rows[row] === undefined) return []
    const cells = told(lines, from, names)
    return [{ row, line: lines[from], cells, seen: standing(cells, sent[row], NUMBER, false, chosen) }]
  })
  const shown = new Set(pointed.flatMap(p => [...p.seen]))
  const blank = (v: string | null) => v !== null && flat(v) === ''
  const seen = Object.fromEntries(pointed.filter(p => targets.includes(p.row)).flatMap(({ row, line, cells, seen }): Array<[number, OnPage]> => {
    // One line of the site is one thing there: said of two rows, nothing tells whose it is.
    if (pointed.some(p => p.row !== row && p.line === line)) return []
    const values = sent[row]
    // What was sent there is not known: nothing says that it is the same.
    if (values.includes(null)) return []
    const filled = columns.flatMap((_, c) => (blank(values[c]) ? [] : [c]))
    /** What stands under the column's own heading. */
    const under = (c: number) => cells.filter(x => x.of === c && x.text !== '')
    if (filled.some(c => under(c).some(x => (chosen.has(c) ? x.text !== flat(values[c]!) : !isSame(values[c]!, x.text) && sameDay(values[c]!, x.text) !== 'maybe')))) return []
    // What the list shows of other rows in this form it has to show of this one.
    if ([...filled, ...(blank(values[NUMBER]) ? [] : [NUMBER])].some(c => shown.has(c) && !seen.has(c))) return []
    if (!filled.some(c => seen.has(c)) || !seenEnough(seen.size, filled.length)) return []
    // Another row of the table with the same of all that was seen: nothing tells which of the two it is.
    if (sent.some((other, i) => i !== row && [...seen].every(c => other[c] === null || mayBeSame(other[c], values[c]!)))) return []
    // Another day tells it from what was there only where both lines say, under that column's heading, which day of which year.
    const days = [...seen].filter(c => dayOf(values[c]!))
    const byDay = days.length < seen.size ? days : []
    const found = values.map((v, c) => (seen.has(c) && !byDay.includes(c) ? v : null))
    const onAnother = (was: readonly Cell[], c: number) => {
      const then = was.filter(x => x.of === c && x.text !== '')
      return under(c).length > 0 && then.length > 0 && then.every(x => dayOf(x.text)?.year != null && sameDay(values[c]!, x.text) === null)
    }
    if (old.some(was => standing(was.cells, found, NUMBER, true).size === seen.size - byDay.length && !byDay.some(c => onAnother(was.days, c)))) { alike.push(row); return [] }
    const called = (is: (c: number) => boolean) => filled.filter(is).map(c => columns[c])
    return [[row, { saw: called(c => seen.has(c)), not: called(c => !seen.has(c)) } as unknown as OnPage]]
  }))
  return { seen, alike }
}
