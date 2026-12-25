/**
 * Whose turn a site's page says it is for one thing (who, or which step, an application now waits for): read by the app from
 * its own copy of the page, the same copy its state is read from (browser-seen-state.ts), so the page is opened once. Three
 * answers, never mixed up: whose turn, that it is nobody's, or `unsure` with its reason. Never a guess, and never a part of the
 * people. `readSeenAndTurn` is the one way in: the state is read first, and only while it says that the thing waits is anybody
 * asked for (a site may leave its last approver standing there when all is done).
 *
 * Where one cell, one row and one table end is taken from the page's own elements (`PageMarks`) and never guessed from the
 * words. What is drawn without them (blocks side by side) is `unsure`. Three places are read:
 * - `list`: the thing's own row of a list, under the declared heading;
 * - `page`: on the thing's own page, beside the declared heading in a table or a `dl`;
 * - `steps`: on the thing's own page, the table of its steps with the state of each person (`StepsTurnOnSite`): the one step
 *   that waits, and of its people those who still do. Every step must agree with it: done or passed over before it, not come
 *   yet after it. Two steps that wait, one state for two people, a step out of its order: `unsure`. What stands under any other
 *   heading (a remark with another's name in it) is not read.
 *
 * What the heading has below it is declared: people (`who`), or the name of a step (`step`), or both. A site that names only
 * the step gives `people: null`, and who that is is not known here. Names are the page's own words (`佐倉`, `営業部 佐倉 花`),
 * to be matched whole, every one of them or none; never for a record, a log or an AI. `nobody` is no proof that the thing is
 * finished: that is its state's to say. A page with words in a frame (`BrowserPageWords.frames`) is the caller's to refuse.
 *
 * The headings and the site's words are the declaration's; none is written here. Pure.
 */
import type { SeenOnSite, StepSays } from '../../shared/core/seen-on-site'
import type { MarkedRow } from './browser-browse'
import { AND_OTHERS, columnOf, isBlank, isEmpty, NAME, namesIn, piecesOf, plain, textOf, under } from './browser-marked'
import { bare, cellsOf, pairsOf, readSeen, type Seen, type SeenUnsure } from './browser-seen-state'
import { choiceSaid, headingSaid, said, type PointPage } from './browser-point'
import { stepsIn, stepTables, type RouteOnSite, type RowOfStep } from './browser-seen-route'

interface Whose {
  /** The heading of the thing's number: without it nobody could say whose turn it is about. */
  keyHeading: readonly string[]
  /** The declared values of the thing's state in which somebody's turn is asked for at all. */
  while: readonly string[]
}
/** `shared/core/seen-on-site.ts` says what each part is. */
export type StepsTurnOnSite = Whose & RouteOnSite & {
  state: readonly string[]
  says: Partial<Record<StepSays, readonly string[]>>
  empty?: 'later'
  latest?: 'top' | 'bottom'
}
type NowOnSite = Whose & {
  /** Headings that may stand beside the value in a table whose headings are plain cells (no `th`). */
  after?: readonly string[]
  /** What the site writes when it is nobody's turn. */
  none?: readonly string[]
} & (
  /** `who`: the heading of the people whose turn it is; `step`: of the name of the step it is at. Each one declared must be there. */
  | { who: readonly string[]; step?: readonly string[] }
  | { who?: undefined; step: readonly string[] }
)
export type TurnOnSite = NowOnSite | StepsTurnOnSite
/** Whether whose turn it is stands in the table of the steps, on the thing's own page and nowhere else. */
export const inStepsTable = <T extends object>(turn: T): turn is Extract<T, { says: unknown }> => 'says' in turn

/**
 * `torn`: where it begins or ends is not certain, or not all of it is given; `no-name`: nothing that can be one is written;
 * `other-words`: a step's state is none of the declared ones; `out-of-order`: the steps' states do not follow each other;
 * `no-turn`: none of them waits, and they are not all done.
 */
export type TurnUnsure = Extract<SeenUnsure, 'not-its-own' | 'several' | 'other-words'> | 'no-heading' | 'torn' | 'no-name' | 'out-of-order' | 'no-turn'
/**
 * How it was read, the same on pages made alike: no number, no name. Kept apart from how the state was read: this goes when
 * it is nobody's turn any more, and the state must still be read then. `layout`: the page's own words, to compare, never to
 * show or keep as they are.
 */
export interface TurnRead {
  where: 'list' | 'page' | 'steps'
  headings: { who: string | null; step: string | null; number: string }
  layout: string[]
}
/**
 * A step that waits. `number`: which one it is from the first, 1 on; null: the page does not say (only a table of the steps does).
 * `people` null: the site names only the step. People that should be there and cannot be read make the whole answer `unsure`.
 */
export type TurnNow =
  | { number: number | null; step: string; people: null }
  | { number: number | null; step: string | null; people: [string, ...string[]] }
export type Turn =
  /** `route`: every step of the table, waiting or not; null: the page shows no such table. `at`: the page's lines (from 0) it was read from, to show the person the place. */
  | { kind: 'turn'; now: [TurnNow, ...TurnNow[]]; route: Array<{ number: number; step: string }> | null; at: number[]; read: TurnRead }
  | { kind: 'nobody'; why: 'said-none' | 'finished' | 'returned'; read: TurnRead }
  | { kind: 'unsure'; why: TurnUnsure }

/**
 * The thing's state where the AI points (`readSeen`), and off the same page whose turn it is; `turn` null: not asked, for the
 * state is not known or is none in which the thing waits for anybody.
 */
export function readSeenAndTurn(answer: string, seen: Pick<SeenOnSite, 'words' | 'stateHeading' | 'keyHeading'>, turn: TurnOnSite, page: PointPage, key: string): { state: Seen | null; turn: Turn | null } {
  const state = readSeen(answer, seen, page, key)
  return { state, turn: state?.kind === 'seen' && turn.while.includes(state.value) ? readTurn(turn, page, bare(said(key))) : null }
}

/**
 * Whose turn it is by the table of the steps on the thing's own page, its state read a moment before on another page of the
 * site (a list of the things): the page must be the thing's own by its number all the same. `over`: the site's words for a
 * thing that waits no more; one of them outside the tables of the steps, and not in a link, and the list was of before it.
 */
export function readTurnOfSteps(turn: StepsTurnOnSite, over: readonly string[], page: PointPage, key: string): Turn {
  if (page.truncated) return { kind: 'unsure', why: 'torn' }
  const inTable = new Set(stepTables([turn.step, turn.who, turn.state], page).flatMap(t => [...t.at, ...(t.rows ?? []).flatMap(r => r.at)]))
  const isOver = (s: string) => choiceSaid([{ value: 'over', words: [...over] }], s) !== null
  const ended = page.lines.some((l, i) => !inTable.has(i) && (cellsOf(l).some(isOver) || (pairsOf(l, bare(said(key))) ?? []).some(p => isOver(p.value))))
  return ended ? { kind: 'unsure', why: 'several' } : readTurn(turn, page, bare(said(key)))
}

/** What stands under or beside a heading: its pieces, one per block, or why they are not certain. */
interface FoundPlace { heading: string; pieces: string[]; at: number[]; layout: string[] }
type Place = FoundPlace | TurnUnsure
type Wanted = 'who' | 'step'

/** Of a page `readSeen` took the state from: whole, and with the number on it. */
function readTurn(turn: TurnOnSite, page: PointPage, key: string): Turn {
  const unsure = (why: TurnUnsure): Turn => ({ kind: 'unsure', why })
  if (!page.marks) return unsure('torn')
  if (inStepsTable(turn)) return ofSteps(turn, page, key)
  const wanted = (['who', 'step'] as const).filter(w => turn[w])

  const row = rowOfList(turn, page, key, wanted)
  if (typeof row === 'string') return unsure(row)
  // Outside its row of a list the page must be the thing's own.
  const own = row ? row.number : ownNumber(turn, page, key)
  if (own === null) return unsure('not-its-own')
  const found: Partial<Record<Wanted, FoundPlace>> = {}
  for (const w of wanted) {
    const place = row ? row.places[w]! : besideHeading(turn, page, key, turn[w]!)
    if (typeof place === 'string') return unsure(place)
    found[w] = place
  }

  const { who, step } = found
  const read: TurnRead = {
    where: row ? 'list' : 'page', layout: (who ?? step)!.layout,
    headings: { who: who?.heading ?? null, step: step?.heading ?? null, number: own },
  }
  const none = new Set((turn.none ?? []).map(plain))
  if ([who, step].some(p => p?.pieces.length === 1 && none.has(plain(p.pieces[0])))) return { kind: 'nobody', why: 'said-none', read }
  const people = who ? namesIn(who.pieces, none) : undefined
  const steps = step?.pieces.map(plain)
  if (people === null || steps?.length === 0 || steps?.some(s => !/[\p{L}\p{N}]/u.test(s) || s.length > NAME.chars)) return unsure('no-name')
  if (steps && steps.length > 1) return unsure('several')
  const now: TurnNow = people ? { number: null, step: steps?.[0] ?? null, people } : { number: null, step: steps![0], people: null }
  return { kind: 'turn', now: [now], route: null, at: [...new Set([who, step].flatMap(p => p?.at ?? []))].sort((a, b) => a - b), read }
}

/** The heading of the number where the page is the thing's own (every number under such a heading is its), or null. */
function ownNumber(turn: Whose, page: PointPage, key: string): string | null {
  const isNumber = under(turn.keyHeading)
  const numbers = page.lines.flatMap(l => (pairsOf(l, key) ?? []).filter(p => isNumber(p.heading) && /\p{N}/u.test(p.value)))
  return numbers.length > 0 && numbers.every(p => bare(p.value) === key) ? numbers[0].heading : null
}

/**
 * Whether every place that writes the number's heading, in a sentence too, says this thing's number right after it: a page that
 * shows another one's steps as well (the application before it) names that one somewhere. `but`: the lines of the table's own headings.
 */
function allItsNumber(turn: Whose, page: PointPage, key: string, but: readonly number[]): boolean {
  const text = page.lines.filter((_, i) => !but.includes(i)).map(l => plain(l.text)).join(' | ')
  const inWord = /[\p{L}\p{N}]/u
  return turn.keyHeading.map(plain).every(heading => text.split(heading).every((after, i, parts) => {
    if (i === 0 || inWord.test(parts[i - 1].at(-1) ?? '')) return true
    const said = after.replace(/^[\s|:()]*/, '')
    return said.startsWith(key) && !/^[\p{L}\p{N}-]/u.test(said.slice(key.length))
  }))
}

function ofSteps(turn: StepsTurnOnSite, page: PointPage, key: string): Turn {
  const unsure = (why: TurnUnsure): Turn => ({ kind: 'unsure', why })
  const own = ownNumber(turn, page, key)
  if (own === null) return unsure('not-its-own')
  const tables = stepTables([turn.step, turn.who, turn.state], page)
  if (tables.length === 0) return unsure('no-heading')
  if (tables.length > 1 && !turn.latest) return unsure('several')
  const rows = tables.at(turn.latest === 'top' ? 0 : -1)!.rows
  if (!rows) return unsure('torn')
  const heads = rows[0].cells.map((_, i) => textOf(rows[0], i))
  const [step, who, state] = [turn.step, turn.who, turn.state].map(h => columnOf(heads, under(h)) ?? -1)
  if (step < 0 || who < 0 || state < 0) return unsure('torn')
  if (!allItsNumber(turn, page, key, rows[0].at)) return unsure('not-its-own')
  // Rows that say nothing of a step: a remark from side to side, and one that only goes on under other headings. 「ほか1名を表示」
  // and one with something not given may be people.
  const remark = (row: MarkedRow) => row.from.slice(1).every(f => f === 'left')
  if (rows.some(row => remark(row) && (row.more[0] || AND_OTHERS.test(plain(textOf(row, 0)))))) return unsure('torn')
  const goesOn = (row: MarkedRow, i: number) => row.from[i] === 'above' || isEmpty(row, i)
  const number = heads.findIndex(under(turn.number))
  const ofStep = (row: MarkedRow) => !remark(row) && ![step, who, state, ...(number < 0 ? [] : [number])].every(i => goesOn(row, i))
  const steps = stepsIn(turn, [rows[0], ...rows.slice(1).filter(ofStep)])
  if (!steps) return unsure('torn')

  const choices = Object.entries(turn.says).map(([value, words]) => ({ value, words: [...(words ?? [])] }))
  /** `empty`: neither a word nor a picture. A picture alone says what the page keeps as its words. */
  const says = ({ row }: RowOfStep): StepSays | 'empty' | null => {
    if (isEmpty(row, state)) return turn.empty ? 'empty' : null
    // When it was may stand below it.
    const pieces = piecesOf(row.cells[state], row.more[state])
    if (pieces === 'torn') return null
    const [only, ...others] = pieces.length === 0 ? row.pictures[state] : [pieces.join(' ')]
    return only === undefined || others.length > 0 ? null : choiceSaid(choices, only) as StepSays | null
  }
  const read = steps.map(s => ({ ...s, rows: s.rows.map(r => ({ ...r, says: says(r) })) }))
  if (read.some(s => s.rows.some(r => r.says === null))) return unsure('other-words')

  const how: TurnRead = { where: 'steps', headings: { who: headingSaid(heads[who]), step: headingSaid(heads[step]), number: own }, layout: [...heads.map(headingSaid), ...(tables.length > 1 ? [`${turn.latest} of several`] : [])] }
  // Anyone of them was enough, and the others' states may stay as they were.
  const settled = (s: typeof read[number]) => s.how === 'any' && s.rows.some(r => r.says === 'done')
  const which = (said: StepSays) => read.filter(s => !settled(s) && s.rows.some(r => r.says === said))
  const waiting = which('waiting')
  // Nobody was there: such a step is over with its state left empty.
  const over = (s: typeof read[number]) => settled(s) || s.rows.every(r => r.says === 'done' || r.says === 'skipped' || (r.says === 'empty' && r.people?.length === 0))
  if (waiting.length === 0) {
    return which('returned').length > 0 ? { kind: 'nobody', why: 'returned', read: how } : read.every(s => over(s) && !s.rows.every(r => r.says === 'empty')) ? { kind: 'nobody', why: 'finished', read: how } : unsure('no-turn')
  }
  if (waiting.length > 1) return unsure('several')
  const [now] = waiting
  const later = read.slice(now.number).every(s => s.rows.every(r => r.says === 'later' || r.says === 'empty' || r.says === 'skipped'))
  if (!read.slice(0, now.number - 1).every(over) || !later || !now.rows.every(r => r.says === 'waiting' || r.says === 'done' || r.says === 'skipped')) return unsure('out-of-order')

  const still = now.rows.filter(r => r.says === 'waiting')
  // One state for several people: who of them is done already is not told.
  if (still.some(r => (r.people?.length ?? 0) > 1 || r.row.from[state] === 'above')) return unsure('several')
  const [first, ...rest] = still.flatMap(r => r.people ?? [])
  if (first === undefined || still.some(r => r.people?.length !== 1)) return unsure('no-name')
  const people: [string, ...string[]] = [first, ...rest]
  if (now.rows.some(r => r.says !== 'waiting' && (r.people === null || r.people.some(p => people.includes(p))))) return unsure('several')
  return {
    kind: 'turn', now: [{ number: now.number, step: now.step, people }], route: read.map(s => ({ number: s.number, step: s.step })),
    at: [...new Set(still.flatMap(r => r.row.at))].sort((a, b) => a - b), read: how,
  }
}

/** Whether the row is a list's headings: the number's and one that is asked for, and not a line of headings and values about this thing. */
const headsList = (turn: NowOnSite, key: string) => {
  const [isNumber, isWanted] = [under(turn.keyHeading), under([...(turn.who ?? []), ...(turn.step ?? [])])]
  return (row: MarkedRow) => {
    const texts = row.cells.map((_, i) => textOf(row, i))
    return texts.some(isNumber) && texts.some(isWanted) && !texts.some(t => bare(t) === key)
  }
}

/** The thing's own row of a list, or null when it is in none. */
function rowOfList(turn: NowOnSite, page: PointPage, key: string, wanted: readonly Wanted[]): { number: string; places: Partial<Record<Wanted, Place>> } | TurnUnsure | null {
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
  const column = (is: (cell: string) => boolean) => columnOf(heads, is)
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
function besideHeading(turn: NowOnSite, page: PointPage, key: string, headings: readonly string[]): Place {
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
