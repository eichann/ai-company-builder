/**
 * Whose turn a site's page says it is for one thing (who an application now waits for): read by the app from its own copy of
 * the page, the same copy its state is read from (browser-seen-state.ts), so the page is opened once. Three answers, never
 * mixed up: whose turn, that it is nobody's, or `unsure` with its reason. Never a guess, and never a part of the people.
 * `readSeenAndTurn` is the one way in: the state is read first, and only while it says that the thing waits is anybody asked
 * for (a site may leave its last approver standing there when all is done).
 *
 * One rule keeps people from being lost: **what stands right after them must be known**. Beside or below a field's people,
 * and below the table, only a declared heading may follow (or nothing); a second name on a line of its own, 「ほか2名」 or a row
 * that fell out of the table is none, whatever it says.
 *
 * Where a site says it, by the declaration:
 * - a field (現在の担当 | 佐倉 花): on the thing's own page, or in the row of a list with its number;
 * - `steps`: a table with a row for each step or person (1次 | 佐倉 花 | 承認済み), in which every row must be understood. The
 *   turn is the step that waits, with all of its people that still do; before it everything is done, after it nothing is.
 *   Which way the steps go is declared, never taken from a number in a step's name (営業3課長).
 *
 * That it is this thing's: its number stands under the declared heading and no other number does; for a table also above it,
 * with no other number like it from there to the table's end, and no second such table on the page, not even one that cannot
 * be read. What no page can tell: the only table there being another thing's, with nothing that says so.
 *
 * Names are the page's own words (`佐倉`, `営業部 佐倉 花`): to be matched whole to one person, for the person's screen; never
 * for a record, a log or an AI. Two names in one cell come apart only where a mark stands between them. `nobody` is no proof
 * that the thing is finished: that is its state's to say. A page with words in a frame (`BrowserPageWords.frames`) is the
 * caller's to refuse, as for the state.
 *
 * The headings and the site's words are the declaration's; none is written here. Pure.
 */
import type { SeenOnSite } from '../../shared/core/seen-on-site'
import { bare, cellsOf, inText, likeKey, names as standsOn, pairsOf, readSeen, type Seen, type SeenUnsure } from './browser-seen-state'
import { choiceSaid, headingSaid, said, saysWhen, type PointLine, type PointPage } from './browser-point'

/** What a step's row says: it waits; it is done; its turn has not come; it was passed over; it sent the thing back. */
export type StepSaid = 'waiting' | 'done' | 'later' | 'skipped' | 'returned'

export interface TurnOnSite {
  /** The heading of the thing's number: without it nobody could say whose table it is. */
  keyHeading: readonly string[]
  /** The heading of the people: whose turn it is, or a step's people. */
  who: readonly string[]
  /** The heading of the step's name. */
  step?: readonly string[]
  /** The declared values of the thing's state in which somebody's turn is asked for at all. */
  while: readonly string[]
  /** The other headings that may stand right after the people, or right below the table. */
  after?: readonly string[]
  /** What a field says when it is nobody's turn. */
  none?: readonly string[]
  steps?: {
    state: readonly string[]
    words: Partial<Record<StepSaid, readonly string[]>> & Record<'waiting' | 'done', readonly string[]>
    /** Several people in one step: all of them are needed, or any one. Not said: a step where only some are done is unsure. */
    together?: 'all' | 'any'
    /** The first step on top (when not said), or at the bottom. */
    order?: 'down' | 'up'
    /** The site says of the steps to come, too, that they wait: the first of them is the turn. */
    allWait?: boolean
  }
}

/**
 * `torn`: not everything there is understood (what follows the people is not known, a row is no row); `out-of-order`: the
 * steps' states do not follow each other; `no-turn`: none waits, and they are not all done; `no-name`: whose turn is not
 * written, or not all of them.
 */
export type TurnUnsure = Extract<SeenUnsure, 'not-there' | 'cut-short' | 'not-its-own' | 'other-words' | 'several'> | 'no-heading' | 'torn' | 'out-of-order' | 'no-turn' | 'no-name'
/**
 * How it was read, the same on pages made alike: no number, no name. Kept apart from how the state was read: this goes when
 * it is nobody's turn any more, and the state must still be read then. `layout`: the page's own words, to compare, never to
 * show or keep as they are.
 */
export interface TurnRead {
  where: 'list' | 'page' | 'steps'
  headings: { turn: string; state: string | null; step: string | null; number: string }
  layout: string[]
}
/** `name` '': the table has no heading for it. */
export interface RouteStep { name: string; people: string[] }
export type Turn =
  /** `now`: everyone it waits for. `route`: every step but the skipped, first to last; null when the page does not name them all. `at`: the page's lines (from 0) it was read from, to show the person the place. */
  | { kind: 'turn'; now: Array<{ step: string | null; name: string }>; at: number[]; route: RouteStep[] | null; read: TurnRead }
  | { kind: 'nobody'; why: 'finished' | 'returned' | 'said-none'; route: RouteStep[] | null; read: TurnRead }
  | { kind: 'unsure'; why: TurnUnsure }

const unsure = (why: TurnUnsure): Turn => ({ kind: 'unsure', why })
const plain = (s: string) => bare(said(s)).replace(/\s+/g, ' ')
const NAME = { chars: 60, people: 20 }
/** 佐倉 ほか2名: there are more of them than are written. */
const AND_OTHERS = /(?:ほか|他|外) ?(?:\d+ ?)?[名人]/u

/** The names a cell holds, or null when they are not all there (empty, a dash, a word that is a state's, 「ほか2名」). */
function namesIn(cell: string, notNames: ReadonlySet<string>): string[] | null {
  const found = cell.split(/[、,/;]/).map(plain)
  return !AND_OTHERS.test(cell) && found.length <= NAME.people && found.every(n => /\p{L}/u.test(n) && n.length <= NAME.chars && !notNames.has(n)) ? found : null
}

/**
 * The thing's state where the AI points (`readSeen`), and off the same page whose turn it is; `turn` null: not asked, for the
 * state is not known or is none in which the thing waits for anybody.
 */
export function readSeenAndTurn(answer: string, seen: Pick<SeenOnSite, 'words' | 'stateHeading' | 'keyHeading'>, turn: TurnOnSite, page: PointPage, key: string): { state: Seen | null; turn: Turn | null } {
  const state = readSeen(answer, seen, page, key)
  return { state, turn: state?.kind === 'seen' && turn.while.includes(state.value) ? readTurn(turn, page, key) : null }
}

function readTurn(turn: TurnOnSite, page: PointPage, key: string): Turn {
  const k = plain(key)
  // What would make it doubtful may be in what is missing.
  if (page.truncated) return unsure('cut-short')
  if (k === '' || !page.lines.some(l => standsOn(l.text, k))) return unsure('not-there')
  return turn.steps ? fromSteps(turn, turn.steps, page, k) : fromField(turn, page, k)
}

const under = (headings: readonly string[] | undefined) => {
  const all = new Set((headings ?? []).map(headingSaid))
  return (cell: string) => all.has(headingSaid(cell))
}
/** The one column under the headings; -1: none, null: more than one. */
const column = (heads: readonly string[], is: (cell: string) => boolean): number | null =>
  heads.filter(is).length > 1 ? null : heads.findIndex(is)
/** The rows right below a table's headings, down to the first line of another width. */
function rowsBelow(lines: readonly PointLine[], head: number): string[][] {
  const width = lines[head].cells?.length
  const end = lines.findIndex((l, i) => i > head && l.cells?.length !== width)
  return lines.slice(head + 1, end < 0 ? undefined : end).map(l => l.cells!)
}

const knownHeading = (turn: TurnOnSite) => under([...turn.keyHeading, ...turn.who, ...(turn.step ?? []), ...(turn.steps?.state ?? []), ...(turn.after ?? [])])
/** Whether a known heading comes next among these places, or nothing (when it was is passed over). */
function closed(turn: TurnOnSite, places: readonly string[]): boolean {
  const next = places.find(c => bare(c) !== '' && !saysWhen(c))
  const known = knownHeading(turn)
  return next === undefined || known(next) || known(inText(next)?.[0] ?? '')
}
/** The same for the line after `at`: one with nothing but a time on it says nothing of what follows. */
function closedBelow(turn: TurnOnSite, page: PointPage, at: number): boolean {
  const next = page.lines[at + 1]
  return next === undefined || (cellsOf(next).some(c => bare(c) !== '' && !saysWhen(c)) && closed(turn, cellsOf(next)))
}

/** The page is the thing's own: every number under the number's heading is its. `at`: the lines they stand on. */
function ownPage(turn: TurnOnSite, page: PointPage, k: string): { at: number[]; heading: string; inText: boolean; pairs: Array<ReturnType<typeof pairsOf>> } | null {
  const isNumber = under(turn.keyHeading)
  const pairs = page.lines.map(l => pairsOf(l, k))
  const numbers = pairs.flatMap((ps, at) => (ps ?? []).filter(p => isNumber(p.heading) && /\p{N}/u.test(p.value)).map(p => ({ at, p })))
  if (numbers.length === 0 || numbers.some(n => bare(n.p.value) !== k)) return null
  return { at: numbers.map(n => n.at), heading: numbers[0].p.heading, inText: numbers.every(n => n.p.inText), pairs }
}

// ── A field ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function fromField(turn: TurnOnSite, page: PointPage, k: string): Turn {
  const [isNumber, isWho, isStep] = [under(turn.keyHeading), under(turn.who), under(turn.step)]
  const none = new Set((turn.none ?? []).map(plain))
  const answer = (whos: readonly string[], steps: readonly string[], at: number[], read: TurnRead): Turn => {
    if (new Set(whos.map(plain)).size > 1 || new Set(steps.map(plain)).size > 1) return unsure('several')
    if (none.has(plain(whos[0]))) return { kind: 'nobody', why: 'said-none', route: null, read }
    // A known heading in its place: nothing is written there, and the next one moved up.
    const found = closed(turn, [whos[0]]) ? null : namesIn(whos[0], none)
    const step = plain(steps[0] ?? '') || null
    return found ? { kind: 'turn', now: found.map(name => ({ step, name })), at, route: null, read } : unsure('no-name')
  }

  const listed = page.lines.flatMap((l, at) => {
    const heads = l.cells
    if (!heads?.some(isNumber) || !heads.some(isWho) || standsOn(l.text, k)) return []
    const rows = rowsBelow(page.lines, at)
    // Down to the first row without such a number under the number's heading: another table may follow at once.
    const end = rows.findIndex(row => !row.some((c, i) => isNumber(heads[i]) && likeKey(c, k).length > 0))
    return rows.slice(0, end < 0 ? undefined : end).flatMap((row, i) => (row.some((c, j) => isNumber(heads[j]) && bare(c) === k) ? [{ heads, row, at: at + 1 + i }] : []))
  })
  if (listed.length > 1) return unsure('several')
  if (listed.length === 1) {
    const [{ heads, row, at }] = listed
    const [who, step, number] = [column(heads, isWho), column(heads, isStep), column(heads, isNumber)]
    if (who === null || step === null || number === null) return unsure('several')
    return answer([row[who]], step < 0 ? [] : [row[step]], [at], {
      where: 'list', layout: heads.map(headingSaid),
      headings: { turn: headingSaid(heads[who]), state: null, step: step < 0 ? null : headingSaid(heads[step]), number: headingSaid(heads[number]) },
    })
  }

  const own = ownPage(turn, page, k)
  if (!own) return unsure('not-its-own')
  const steps = own.pairs.flatMap(ps => (ps ?? []).filter(p => isStep(p.heading)))
  const whos: Array<{ value: string; at: number[]; heading: string }> = []
  for (const [at, l] of page.lines.entries()) {
    const cells = cellsOf(l)
    const texts = cells.map(inText)
    // Within one text it may be anyone's comment: it speaks against an answer, and is one only where the number is written so too.
    for (const [i, t] of texts.entries()) {
      if (!t || !isWho(t[0])) continue
      if (own.inText && !(closed(turn, cells.slice(i + 1)) && closedBelow(turn, page, at))) return unsure('torn')
      whos.push({ value: t[1], at: own.inText ? [at] : [], heading: t[0] })
    }
    const i = cells.findIndex(isWho)
    if (i < 0) continue
    // Alone on its line: the people stand below it.
    const below = cells.length === 1 ? page.lines[at + 1] : undefined
    const value = below ? (cellsOf(below).length === 1 ? cellsOf(below)[0] : undefined) : own.pairs[at]?.some(p => !p.inText && isWho(p.heading)) ? cells[i + 1] : undefined
    if (value === undefined || !closed(turn, cells.slice(i + 2)) || !closedBelow(turn, page, below ? at + 1 : at)) return unsure('torn')
    whos.push({ value, at: below ? [at, at + 1] : [at], heading: headingSaid(cells[i]) })
  }
  const first = whos.find(w => w.at.length > 0)
  if (!first) return unsure('no-heading')
  return answer(whos.map(w => w.value), steps.map(p => p.value), whos.flatMap(w => w.at), {
    where: 'page', layout: [page.lines[first.at[0]].cells ? 'table' : 'text'],
    headings: { turn: first.heading, state: null, step: steps[0]?.heading ?? null, number: own.heading },
  })
}

// ── A table of the steps ────────────────────────────────────────────────────────────────────────────────────────────

type RowSays = StepSaid | 'blank'
interface Row { at: number; says: RowSays; people: string[] | null }
interface Step { label: string; rows: Row[]; says: RowSays }

/** What a step says by all of its rows, or null when they do not agree on one. */
function stepSays(rows: readonly Row[], together: 'all' | 'any' | undefined): RowSays | null {
  const all = new Set(rows.map(r => r.says))
  if (all.size > 1) all.delete('skipped')
  if (all.has('returned')) return all.has('waiting') ? null : 'returned'
  if (together === 'any' && all.has('done')) return 'done'
  if (together === 'all' && all.size === 2 && all.has('waiting') && all.has('done')) return 'waiting'
  return all.size === 1 ? [...all][0] : null
}

function fromSteps(turn: TurnOnSite, declared: NonNullable<TurnOnSite['steps']>, page: PointPage, k: string): Turn {
  const [isWho, isState, isStep] = [under(turn.who), under(declared.state), under(turn.step)]
  const choices = Object.entries(declared.words).map(([value, words]) => ({ value, words }))
  const sayOf = (cell: string) => choiceSaid(choices, cell) as StepSaid | null
  const notNames = new Set(choices.flatMap(c => c.words).map(plain))

  const own = ownPage(turn, page, k)
  if (!own) return unsure('not-its-own')
  // Drawn as a table or not: one that cannot be read may be this thing's own, and the other another's.
  const tables = page.lines.flatMap((l, i) => {
    const cells = cellsOf(l)
    return cells.some(isWho) && cells.some(isState) && !cells.some(c => sayOf(c) !== null) ? [i] : []
  })
  if (tables.length !== 1) return unsure(tables.length === 0 ? 'no-heading' : 'several')
  const [top] = tables
  const heads = page.lines[top].cells
  if (!heads) return unsure('torn')
  const [who, state, step] = [column(heads, isWho), column(heads, isState), column(heads, isStep)]
  if (who === null || state === null || step === null) return unsure('several')
  if (turn.step && step < 0) return unsure('no-heading')

  const cells = rowsBelow(page.lines, top)
  const end = top + cells.length
  if (cells.length === 0 || !closedBelow(turn, page, end)) return unsure('torn')
  if (page.lines.slice(end + 1).some(l => l.cells?.length === heads.length && sayOf(l.cells[state]) !== null)) return unsure('torn')
  const above = own.at.filter(i => i < top).at(-1)
  if (above === undefined || page.lines.slice(above, end + 1).some(l => cellsOf(l).some(c => !saysWhen(c) && likeKey(c, k).some(n => n !== k)))) return unsure('not-its-own')

  const steps: Step[] = []
  for (const [i, row] of cells.entries()) {
    const says = plain(row[state]) === '' ? 'blank' : sayOf(row[state])
    const label = step < 0 ? '' : plain(row[step])
    if (says === null || (step >= 0 && label === '')) return unsure('other-words')
    const read: Row = { at: top + 1 + i, says, people: namesIn(row[who], notNames) }
    const last = steps.at(-1)
    if (last && step >= 0 && last.label === label) last.rows.push(read)
    else steps.push({ label, rows: [read], says })
  }
  // The same step again further down is another round of it, and which one counts is not said.
  if (step >= 0 && new Set(steps.map(s => s.label)).size !== steps.length) return unsure('several')
  for (const s of steps) {
    const says = stepSays(s.rows, declared.together)
    if (says === null) return unsure('several')
    s.says = says
  }
  if (declared.order === 'up') steps.reverse()

  const read: TurnRead = {
    where: 'steps', layout: heads.map(headingSaid),
    headings: { turn: headingSaid(heads[who]), state: headingSaid(heads[state]), step: step < 0 ? null : headingSaid(heads[step]), number: own.heading },
  }
  const walked = steps.filter(s => s.says !== 'skipped')
  const route = walked.every(s => s.rows.every(r => r.people)) ? walked.map(s => ({ name: s.label, people: s.rows.flatMap(r => r.people!) })) : null
  const waiting = steps.filter(s => s.says === 'waiting')
  const returned = steps.filter(s => s.says === 'returned')
  if (waiting.length + returned.length === 0) {
    return walked.length > 0 && walked.every(s => s.says === 'done') ? { kind: 'nobody', why: 'finished', route, read } : unsure('no-turn')
  }
  if (returned.length > 0 && waiting.length + returned.length > 1) return unsure('several')
  if (waiting.length > 1 && !declared.allWait) return unsure('several')
  const at = steps.indexOf([...returned, ...waiting][0])
  const before = steps.slice(0, at).every(s => s.says === 'done' || s.says === 'skipped')
  const after = steps.slice(at + 1).every(s => s.says !== 'done')
  if (!before || !after) return unsure('out-of-order')
  if (returned.length > 0) return { kind: 'nobody', why: 'returned', route, read }
  const rows = steps[at].rows.filter(r => r.says === 'waiting')
  const people = rows.map(r => r.people)
  if (people.some(p => p === null)) return unsure('no-name')
  return { kind: 'turn', now: people.flatMap(p => p!).map(name => ({ step: steps[at].label || null, name })), at: rows.map(r => r.at), route, read }
}
