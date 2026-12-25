/**
 * Whose turn a site's page says it is for one thing (who, or which step, an application now waits for): read by the app from
 * its own copy of the page, the same copy its state is read from (browser-seen-state.ts), so the page is opened once. Three
 * answers, never mixed up: whose turn, that it is nobody's, or `unsure` with its reason. Never a guess, and never a part of the
 * people. `readSeenAndTurn` is the one way in: the state is read first, and only while it says that the thing waits is anybody
 * asked for (a site may leave its last approver standing there when all is done).
 *
 * Where one cell, one row and one table end is taken from the page's own elements (`PageMarks`) and never guessed from the
 * words. What is drawn without them (blocks side by side) is `unsure`. Two places are read:
 * - `list`: the thing's own row of a list, under the declared heading;
 * - `page`: on the thing's own page, beside the declared heading in a table or a `dl`.
 *
 * What the heading has below it is declared: people (`who`), or the name of a step (`step`), or both. A site that names only
 * the step gives `people: null`, and who that is is not known here. Names are the page's own words (`佐倉`, `営業部 佐倉 花`),
 * to be matched whole, every one of them or none; never for a record, a log or an AI. `nobody` is no proof that the thing is
 * finished: that is its state's to say. A page with words in a frame (`BrowserPageWords.frames`) is the caller's to refuse.
 *
 * The headings and the site's words are the declaration's; none is written here. Pure.
 */
import type { SeenOnSite } from '../../shared/core/seen-on-site'
import type { MarkedRow } from './browser-browse'
import { bare, cellsOf, pairsOf, readSeen, type Seen, type SeenUnsure } from './browser-seen-state'
import { headingSaid, said, saysWhen, type PointPage } from './browser-point'

export type TurnOnSite = {
  /** The heading of the thing's number: without it nobody could say whose turn it is about. */
  keyHeading: readonly string[]
  /** The declared values of the thing's state in which somebody's turn is asked for at all. */
  while: readonly string[]
  /** Headings that may stand beside the value in a table whose headings are plain cells (no `th`). */
  after?: readonly string[]
  /** What the site writes when it is nobody's turn. */
  none?: readonly string[]
} & (
  /** `who`: the heading of the people whose turn it is; `step`: of the name of the step it is at. Each one declared must be there. */
  | { who: readonly string[]; step?: readonly string[] }
  | { who?: undefined; step: readonly string[] }
)

/** `torn`: where it begins or ends is not certain, or not all of it is given; `no-name`: nothing that can be one is written. */
export type TurnUnsure = Extract<SeenUnsure, 'not-its-own' | 'several'> | 'no-heading' | 'torn' | 'no-name'
/**
 * How it was read, the same on pages made alike: no number, no name. Kept apart from how the state was read: this goes when
 * it is nobody's turn any more, and the state must still be read then. `layout`: the page's own words, to compare, never to
 * show or keep as they are.
 */
export interface TurnRead {
  where: 'list' | 'page'
  headings: { who: string | null; step: string | null; number: string }
  layout: string[]
}
/**
 * A step that waits. `number`: which one it is from the first, 1 on; null: the page does not say (it never does yet).
 * `people` null: the site names only the step. People that should be there and cannot be read make the whole answer `unsure`.
 */
export type TurnNow =
  | { number: number | null; step: string; people: null }
  | { number: number | null; step: string | null; people: [string, ...string[]] }
export type Turn =
  /** `at`: the page's lines (from 0) it was read from, to show the person the place. */
  | { kind: 'turn'; now: [TurnNow, ...TurnNow[]]; at: number[]; read: TurnRead }
  | { kind: 'nobody'; why: 'said-none'; read: TurnRead }
  | { kind: 'unsure'; why: TurnUnsure }

/**
 * The thing's state where the AI points (`readSeen`), and off the same page whose turn it is; `turn` null: not asked, for the
 * state is not known or is none in which the thing waits for anybody.
 */
export function readSeenAndTurn(answer: string, seen: Pick<SeenOnSite, 'words' | 'stateHeading' | 'keyHeading'>, turn: TurnOnSite, page: PointPage, key: string): { state: Seen | null; turn: Turn | null } {
  const state = readSeen(answer, seen, page, key)
  return { state, turn: state?.kind === 'seen' && turn.while.includes(state.value) ? readTurn(turn, page, bare(said(key))) : null }
}

/** What stands under or beside a heading: its pieces, one per block, or why they are not certain. */
interface FoundPlace { heading: string; pieces: string[]; at: number[]; layout: string[] }
type Place = FoundPlace | TurnUnsure
type Wanted = 'who' | 'step'

export const under = (headings: readonly string[] | undefined) => {
  const all = new Set((headings ?? []).map(headingSaid))
  return (cell: string) => all.has(headingSaid(cell))
}
export const textOf = (row: MarkedRow, i: number) => row.cells[i].join(' ')
export const isBlank = (row: MarkedRow, i: number) => bare(textOf(row, i)) === '' && !row.more[i]

/** Of a page `readSeen` took the state from: whole, and with the number on it. */
function readTurn(turn: TurnOnSite, page: PointPage, key: string): Turn {
  const unsure = (why: TurnUnsure): Turn => ({ kind: 'unsure', why })
  if (!page.marks) return unsure('torn')
  const isNumber = under(turn.keyHeading)
  const wanted = (['who', 'step'] as const).filter(w => turn[w])

  const row = rowOfList(turn, page, key, wanted)
  if (typeof row === 'string') return unsure(row)
  // Outside its row of a list the page must be the thing's own: every number under the number's heading is its.
  const numbers = page.lines.flatMap(l => (pairsOf(l, key) ?? []).filter(p => isNumber(p.heading) && /\p{N}/u.test(p.value)))
  if (!row && (numbers.length === 0 || numbers.some(p => bare(p.value) !== key))) return unsure('not-its-own')
  const found: Partial<Record<Wanted, FoundPlace>> = {}
  for (const w of wanted) {
    const place = row ? row.places[w]! : besideHeading(turn, page, key, turn[w]!)
    if (typeof place === 'string') return unsure(place)
    found[w] = place
  }

  const { who, step } = found
  const read: TurnRead = {
    where: row ? 'list' : 'page', layout: (who ?? step)!.layout,
    headings: { who: who?.heading ?? null, step: step?.heading ?? null, number: row ? row.number : numbers[0].heading },
  }
  const none = new Set((turn.none ?? []).map(plain))
  if ([who, step].some(p => p?.pieces.length === 1 && none.has(plain(p.pieces[0])))) return { kind: 'nobody', why: 'said-none', read }
  const people = who ? namesIn(who.pieces, none) : undefined
  const steps = step?.pieces.map(plain)
  if (people === null || steps?.length === 0 || steps?.some(s => !/[\p{L}\p{N}]/u.test(s) || s.length > NAME.chars)) return unsure('no-name')
  if (steps && steps.length > 1) return unsure('several')
  const now: TurnNow = people ? { number: null, step: steps?.[0] ?? null, people } : { number: null, step: steps![0], people: null }
  return { kind: 'turn', now: [now], at: [...new Set([who, step].flatMap(p => p?.at ?? []))].sort((a, b) => a - b), read }
}

export const plain = (s: string) => bare(said(s)).replace(/\s+/g, ' ')
const NAME = { chars: 60, people: 20 }
/** 佐倉 ほか2名: there are more of them than are written. */
const AND_OTHERS = /(?:ほか|他|外) ?(?:\d+ ?)?[名人]/u
/** Without the titles in brackets after a name: 佐倉 花（部長,購買担当）. */
const untitled = (s: string) => s.replace(/[（(][^（()）]*[)）]/g, ' ')
/** The names in the pieces, without their titles, or null when they are not all there (none, a dash, 「ほか2名」, +2). */
export function namesIn(pieces: readonly string[], none: ReadonlySet<string>): [string, ...string[]] | null {
  if (pieces.some(p => AND_OTHERS.test(p))) return null
  const [first, ...rest] = pieces.flatMap(p => untitled(p).split(/[、,/;]/)).map(plain)
  const all = [first, ...rest]
  return first !== undefined && all.length <= NAME.people && all.every(n => /\p{L}/u.test(n) && n.length <= NAME.chars && !/[（()）]/.test(n) && !none.has(n)) ? [first, ...rest] : null
}
/** What a cell says, without when it was; `torn` when something of it is not given. */
export const piecesOf = (pieces: readonly string[], more: boolean) => (more ? 'torn' as const : pieces.filter(p => bare(p) !== '' && !saysWhen(p)))

/** Whether the row is a list's headings: the number's and one that is asked for, and not a line of headings and values about this thing. */
const headsList = (turn: TurnOnSite, key: string) => {
  const [isNumber, isWanted] = [under(turn.keyHeading), under([...(turn.who ?? []), ...(turn.step ?? [])])]
  return (row: MarkedRow) => {
    const texts = row.cells.map((_, i) => textOf(row, i))
    return texts.some(isNumber) && texts.some(isWanted) && !texts.some(t => bare(t) === key)
  }
}

/** The thing's own row of a list, or null when it is in none. */
function rowOfList(turn: TurnOnSite, page: PointPage, key: string, wanted: readonly Wanted[]): { number: string; places: Partial<Record<Wanted, Place>> } | TurnUnsure | null {
  const isHead = headsList(turn, key)
  const isNumber = under(turn.keyHeading)
  const listed = page.marks!.tables.flatMap(({ rows }) => (rows ?? []).flatMap((row, r) => {
    const h = rows!.slice(0, r).map(isHead).lastIndexOf(true)
    return h >= 0 && row.cells.some((_, i) => isNumber(textOf(rows![h], i)) && bare(textOf(row, i)) === key) ? [{ rows: rows!, h, r }] : []
  }))
  if (listed.length === 0) return null
  if (listed.length > 1) return 'several'
  const [{ rows, h, r }] = listed
  const heads = rows[h].cells.map((_, i) => textOf(rows[h], i))
  /** The one column under the headings; -1: none, null: more than one. */
  const column = (is: (cell: string) => boolean) => (heads.filter(is).length > 1 ? null : heads.findIndex(is))
  const number = column(isNumber)
  if (number === null) return 'several'
  // Other headings may have come in between: each row up to it is of a number, or a remark from side to side.
  const ofList = (row: MarkedRow) => isBlank(row, number) || /\p{N}/u.test(textOf(row, number)) || row.from.slice(1).every(f => f === 'left')
  if (!rows.slice(h + 1, r).every(ofList)) return 'torn'
  const below = rows[r + 1]
  const places: Partial<Record<Wanted, Place>> = {}
  for (const w of wanted) {
    const at = column(under(turn[w]))
    if (at === null) return 'several'
    if (at < 0) return 'no-heading'
    // The row goes on below: no number there, and something under the same heading.
    if (below && isBlank(below, number) && !isBlank(below, at)) return 'torn'
    const pieces = piecesOf(rows[r].cells[at], rows[r].more[at])
    places[w] = pieces === 'torn' ? pieces : { heading: headingSaid(heads[at]), pieces, at: rows[r].at, layout: heads.map(headingSaid) }
  }
  return { number: headingSaid(heads[number]), places }
}

/** What stands beside the heading in the page's tables (not its lists) and `dl`s; every place of it must say the same. */
function besideHeading(turn: TurnOnSite, page: PointPage, key: string, headings: readonly string[]): Place {
  const is = under(headings)
  const known = under([...turn.keyHeading, ...(turn.who ?? []), ...(turn.step ?? []), ...(turn.after ?? [])])
  const isHead = headsList(turn, key)
  const places: Place[] = []
  let told = 0
  for (const { items } of page.marks!.lists) for (const [n, item] of (items ?? []).entries()) {
    if (!item.names.some(is)) continue
    told += item.names.filter(is).length
    const pieces = piecesOf(item.values, item.more)
    const goesOn = items![n + 1]?.names.every(name => bare(name) === '')
    places.push(item.names.length > 1 || goesOn || pieces === 'torn' ? 'torn' : { heading: headingSaid(item.names[0]), pieces, at: item.at, layout: ['dl'] })
  }
  for (const { rows } of page.marks!.tables) for (const [r, row] of (rows ?? []).entries()) for (const i of row.cells.keys()) {
    if (row.from[i] !== 'own' || !is(textOf(row, i))) continue
    told++
    if (!rows!.some(isHead)) places.push(besideCell(rows!, r, i, known))
  }
  // The heading also stands somewhere the marks do not tell what is said of it.
  if (page.lines.flatMap(cellsOf).filter(is).length > told) return 'torn'
  const [first] = places
  if (first === undefined) return 'no-heading'
  const says = (p: Place) => (typeof p === 'string' ? null : p.pieces.map(plain).join('\n'))
  return places.find(p => typeof p === 'string') ?? (places.every(p => says(p) === says(first)) ? first : 'several')
}

/** The value of the heading at `i`: the one cell between it and the next heading or the row's end. */
function besideCell(rows: readonly MarkedRow[], r: number, i: number, known: (cell: string) => boolean): Place {
  const row = rows[r]
  const marked = row.head[i]
  const cells = [...row.cells.keys()].filter(c => row.from[c] !== 'left')
  const at = cells.indexOf(i)
  const [value, next] = cells.slice(at + 1)
  // Plain cells: headings and values take turns from the row's start, and what follows the value must be a known heading.
  if (value === undefined || row.head[value] || (!marked && at % 2 === 1)) return 'torn'
  if (!marked && known(textOf(row, value))) return 'no-name'
  if (next !== undefined && !(marked ? row.head[next] : isBlank(row, next) || known(textOf(row, next)))) return 'torn'
  // It goes on in the next row, whose heading is this one still, or none.
  const below = rows[r + 1]
  if (below && (below.from[i] === 'above' || isBlank(below, i)) && below.from[value] !== 'above' && !isBlank(below, value)) return 'torn'
  const pieces = piecesOf(row.cells[value], row.more[value])
  return pieces === 'torn' ? pieces : { heading: headingSaid(textOf(row, i)), pieces, at: row.at, layout: ['table'] }
}
