/**
 * What the readers of a site's rows and cells (`PageMarks`) share: a heading, a cell's words, the names in it. Pure.
 */
import type { MarkedRow } from './browser-browse'
import { headingSaid, said, saysWhen } from './browser-point'
import { bare } from './browser-seen-state'

export const under = (headings: readonly string[] | undefined) => {
  const all = new Set((headings ?? []).map(headingSaid))
  return (cell: string) => all.has(headingSaid(cell))
}
export const textOf = (row: MarkedRow, i: number) => row.cells[i].join(' ')
export const isBlank = (row: MarkedRow, i: number) => bare(textOf(row, i)) === '' && !row.more[i]

/** Neither words nor a picture in it. */
export const isEmpty = (row: MarkedRow, i: number) => isBlank(row, i) && row.pictures[i].length === 0
/** The one column under the headings; -1: none, null: more than one. */
export const columnOf = (heads: readonly string[], is: (cell: string) => boolean): number | null => (heads.filter(is).length > 1 ? null : heads.findIndex(is))

export const plain = (s: string) => bare(said(s)).replace(/\s+/g, ' ')
export const NAME = { chars: 60, people: 20 }
/** 佐倉 ほか2名, 佐倉（+2）, 佐倉（他2）: there are more of them than are written. */
export const AND_OTHERS = /(?:ほか|他|外) ?(?:\d|[名人])|[+＋] ?\d/u
/** 佐倉（代理：高梨）: what is in the brackets is no title but says of another person. */
const OF_ANOTHER = /[（(][^（()）]*[:：]/
/** Without the titles in brackets after a name: 佐倉 花（部長,購買担当）. */
const untitled = (s: string) => s.replace(/[（(][^（()）]*[)）]/g, ' ')
/** The names in the pieces, without their titles, or null when they are not all there (none, a dash, 「ほか2名」, +2). */
export function namesIn(pieces: readonly string[], none: ReadonlySet<string>): [string, ...string[]] | null {
  if (pieces.some(p => AND_OTHERS.test(p) || OF_ANOTHER.test(p))) return null
  const [first, ...rest] = pieces.flatMap(p => untitled(p).split(/[、,/;]/)).map(plain)
  const all = [first, ...rest]
  return first !== undefined && all.length <= NAME.people && all.every(n => /\p{L}/u.test(n) && n.length <= NAME.chars && !/[（()）]/.test(n) && !none.has(n)) ? [first, ...rest] : null
}
/** What a cell says, without when it was; `torn` when something of it is not given. */
export const piecesOf = (pieces: readonly string[], more: boolean) => (more ? 'torn' as const : pieces.filter(p => bare(p) !== '' && !saysWhen(p)))
