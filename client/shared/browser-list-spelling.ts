/**
 * A site that writes the same number or day another way than the table does ("1,200" as "1200", "2027/2/1" as
 * "2027-02-01"). Which way it is, is learnt from what the page held for a first row, before the member's press; the
 * column's own cells are then rewritten in the table, so that everything after (the card, the run's promise, the server)
 * still compares letter by letter. No comparison is loosened here or anywhere.
 *
 * Only what can be said for sure: each way below has one meaning, and it must read every cell of the column. A unit, a
 * leading zero, a day without its year first: none of them, and the list stops as for any other value. Pure.
 */
const NUMBER = /^(-?)([1-9]\d{0,2}(?:,\d{3})+|0|[1-9]\d*)(\.\d+)?$/
const DAY = /^(\d{4})(?:([-/])(\d{1,2})\2(\d{1,2})|年(\d{1,2})月(\d{1,2})日)$/

const number = (cell: string, digits: (n: string) => string): string | null => {
  const m = NUMBER.exec(cell)
  return m && `${m[1]}${digits(m[2].replace(/,/g, ''))}${m[3] ?? ''}`
}
function day(cell: string, write: (y: string, m: string, d: string) => string): string | null {
  const g = DAY.exec(cell)
  if (!g) return null
  const [m, d] = [Number(g[3] ?? g[5]), Number(g[4] ?? g[6])]
  const at = new Date(Date.UTC(Number(g[1]), m - 1, d))
  return at.getUTCMonth() === m - 1 && at.getUTCDate() === d ? write(g[1], String(m), String(d)) : null
}
const two = (n: string) => n.padStart(2, '0')

const WAYS: ReadonlyArray<(cell: string) => string | null> = [
  c => number(c, n => n),
  c => number(c, n => n.replace(/\B(?=(\d{3})+$)/g, ',')),
  c => day(c, (y, m, d) => `${y}-${two(m)}-${two(d)}`),
  c => day(c, (y, m, d) => `${y}/${two(m)}/${two(d)}`),
  c => day(c, (y, m, d) => `${y}/${m}/${d}`),
]

/**
 * A column as the site writes it, from one cell and what the page held for it; null when it is another value, or when
 * more than one way explains it and they part for some other cell. An empty cell stays empty.
 */
export function listRespelled(cells: readonly string[], cell: string, held: string): string[] | null {
  if (cell === held) return null
  const ways = WAYS.filter(way => way(cell) === held).map(way => cells.map(c => (c === '' ? '' : way(c))))
  const [first] = ways
  return first && first.every(c => c !== null) && ways.every(w => w.every((c, i) => c === first[i])) ? first as string[] : null
}

/** The value and every way above of writing it: the only spellings that may be taken for the same value where something follows from it. */
export const writtenWays = (value: string): ReadonlySet<string> => new Set([value, ...WAYS.flatMap(way => way(value) ?? [])])
