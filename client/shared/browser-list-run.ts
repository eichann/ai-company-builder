/**
 * How a list goes, row by row (owner decision 2026-12-24, 案2): the first rows each on its own card, then one press for the
 * rest, one row at a time, until it is through or stands still. Pure: every change of a row's state is here and nowhere
 * else; the app sends, and the server says what a press may send (services/browser-requests.ts).
 *
 * What always holds:
 * - One list, one name (`origin`): the server counts the first rows by it, so a name used again would open the next list
 *   with the last one's first rows. Made new at `startList`, never taken from the table, the Skill or the member.
 * - A row that ended is never sent again under the same name (`itemOf`): `again` gives it a new one and puts it back before
 *   the press. Nothing leaves without a press that named it (`pressed`).
 * - A row in doubt stands everything still until the member answers.
 */
import { BROWSER_REQUEST_LIST } from '../../shared/core/browser-request'
import { LIST_WORDS, NO_LIST_EDITS, listEdited, listOdds, listTableView, type ListEdits, type ListRowNow, type ListRowStates, type ListStop, type ListTable } from './browser-list'

export interface ListRun {
  origin: string
  table: ListTable
  edits: ListEdits
  states: ListRowStates
  /** How many times each row was put back: part of its name. */
  tries: Readonly<Record<number, number>>
  /** `first`: rows on their own cards; `rest`: the table before the press; then sending, standing still, or through. */
  phase: 'first' | 'rest' | 'running' | 'stopped' | 'finished'
  /** The rows of the list's press, in order. */
  pressed: readonly number[]
  /** Rows done one by one since the list (or the Skill's approval) began. */
  firstDone: number
  stop: ListStop | null
  /** Rows in a row that did not get in. */
  missed: number
}

/** `newId` answers a name never used before (the app's random ids). */
export const startList = (table: ListTable, newId: () => string): ListRun => ({
  origin: `list:${newId()}`, table, edits: NO_LIST_EDITS, states: {}, tries: {}, phase: 'first', pressed: [], firstDone: 0, stop: null, missed: 0,
})

/** Rows an earlier list already sent: left out until the member chooses them. */
export const leftOutBefore = (run: ListRun, rows: readonly number[]): ListRun => ({
  ...run, states: Object.fromEntries(rows.map(row => [row, { state: 'todo', why: LIST_WORDS.sentBefore }])),
  edits: { ...run.edits, go: Object.fromEntries(rows.map(row => [row, false])) },
})

/** The row's name to the server: another one each time it is put back. */
export const itemOf = (run: ListRun, row: number): string => `row-${row + 1}.${run.tries[row] ?? 0}`

const stateOf = (run: ListRun, row: number) => run.states[row]?.state ?? 'todo'

/** The row to send now, or null: one at a time, never while one is on its way. */
export function nextRow(run: ListRun): number | null {
  if (Object.values(run.states).some(s => s.state === 'sending' || s.state === 'unknown')) return null
  if (run.phase === 'running') return run.pressed.find(row => stateOf(run, row) === 'todo') ?? null
  if (run.phase !== 'first') return null
  const table = listEdited(run.table, run.edits)
  const open = (row: number) => stateOf(run, row) === 'todo'
  const odds = listOdds(table)
  const waiting = table.rows.map((_, row) => row).filter(open)
  // One left out already (a row an earlier list sent) comes after every other, and its card says why.
  const fresh = waiting.filter(row => run.edits.go[row] !== false)
  const plain = fresh.filter(row => !odds.has(row))
  // The one least like a row already in: two rows alike leave open which column a value of the site comes from
  // (`listExpected`). No plain row left: an odd one, which its own card shows whole.
  const seen = table.rows.find((_, row) => stateOf(run, row) === 'done')
  const unlike = (row: number) => (seen ? table.rows[row].filter((c, i) => c !== seen[i]).length : 0)
  return ([plain, fresh, waiting].find(rows => rows.length > 0) ?? []).reduce<number | null>((best, row) => (best === null || unlike(row) > unlike(best) ? row : best), null)
}

/** The press for every row that goes; only in front of the table. */
export function pressRest(run: ListRun): ListRun {
  if (run.phase !== 'rest') return run
  const pressed = listTableView(run.table, run.edits, run.states).rows.filter(r => r.goes).map(r => r.row)
  return pressed.length === 0 ? run : { ...run, pressed, phase: 'running', stop: null, missed: 0 }
}

const put = (run: ListRun, row: number, now: ListRowNow): ListRowStates => ({ ...run.states, [row]: now })

export const sending = (run: ListRun, row: number): ListRun => (nextRow(run) === row ? { ...run, states: put(run, row, { state: 'sending', ...(run.states[row]?.why ? { why: run.states[row].why } : {}) }) } : run)

/** Where a list that stood still goes on: with its press if it still has one, else before the next one. */
const phaseOf = (run: ListRun): ListRun['phase'] => (run.pressed.length > 0 ? 'running' : run.firstDone >= BROWSER_REQUEST_LIST.firstDone ? 'rest' : 'first')

/** Where the list goes on once a row has its answer. */
function onward(run: ListRun): ListRun {
  if (run.phase === 'first' && run.firstDone >= BROWSER_REQUEST_LIST.firstDone) run = { ...run, phase: 'rest' }
  const open = run.table.rows.some((_, row) => stateOf(run, row) === 'todo')
  if (run.phase === 'running' ? !run.pressed.some(row => stateOf(run, row) === 'todo') : !open) return { ...run, phase: 'finished', stop: null }
  return run
}

/** What became of the row on its way. */
export function rowEnded(run: ListRun, row: number, now: ListRowNow & { state: 'done' | 'refused' | 'not-sent' | 'unknown' }): ListRun {
  if (stateOf(run, row) !== 'sending') return run
  const next: ListRun = {
    ...run, states: put(run, row, now), firstDone: run.firstDone + (run.pressed.length === 0 && now.state === 'done' ? 1 : 0),
    missed: now.state === 'done' ? 0 : run.missed + 1,
  }
  if (now.state === 'unknown') return stopped(next, { kind: 'unknown', row })
  if (next.missed >= BROWSER_REQUEST_LIST.refusedInRow) return stopped(next, { kind: 'could-not', why: LIST_WORDS.missed(next.missed, now.why) })
  return onward(next)
}

/** Not sent after all, and nothing was let go for it: it waits as before, under the same name. */
export function putBack(run: ListRun, row: number): ListRun {
  if (stateOf(run, row) !== 'sending') return run
  const states: Record<number, ListRowNow> = { ...run.states }
  // Why it was left for last stays with it.
  if (states[row].why) states[row] = { state: 'todo', why: states[row].why }
  else delete states[row]
  return { ...run, states }
}

/** Stands still: the person, a login, or a reason of its own. What is on its way keeps its own end. */
export const stopped = (run: ListRun, stop: ListStop): ListRun => ({ ...run, phase: 'stopped', stop })

/** The member looked at the site: the row in doubt was in, or was not (it stays out until pressed again). */
export function answered(run: ListRun, row: number, was: boolean): ListRun {
  if (stateOf(run, row) !== 'unknown') return run
  const states = put(run, row, was ? { state: 'done', byPerson: true } : { state: 'not-sent' })
  const next = { ...run, states, stop: null, firstDone: run.firstDone + (run.pressed.length === 0 && was ? 1 : 0), missed: 0 }
  return onward({ ...next, phase: phaseOf(next) })
}

/** Goes on with the press still good: after the member's own stop or a login. */
export const goOn = (run: ListRun): ListRun =>
  (run.phase === 'stopped' && (run.stop?.kind === 'person' || run.stop?.kind === 'login') ? onward({ ...run, phase: phaseOf(run), stop: null }) : run)

/** Back to the table before a new press: rows not in get a new name; one the site refused waits for another value or the member's word. */
export function again(run: ListRun): ListRun {
  if ((run.phase !== 'stopped' && run.phase !== 'finished') || Object.values(run.states).some(s => s.state === 'sending' || s.state === 'unknown')) return run
  const states: Record<number, ListRowNow> = { ...run.states }
  const tries: Record<number, number> = { ...run.tries }
  const go: Record<number, boolean> = { ...run.edits.go }
  for (const [key, now] of Object.entries(run.states)) {
    const row = Number(key)
    if (now.state !== 'refused' && now.state !== 'not-sent') continue
    tries[row] = (tries[row] ?? 0) + 1
    if (now.state === 'refused') { states[row] = { state: 'todo', why: LIST_WORDS.refusedBefore }; go[row] = false } else { delete states[row] }
  }
  // Another approval of the Skill: its first rows are looked at anew.
  const firstDone = run.stop?.kind === 'could-not' && run.stop.firsts ? 0 : run.firstDone
  return onward({ ...run, states, tries, edits: { ...run.edits, go }, pressed: [], stop: null, missed: 0, firstDone, phase: phaseOf({ ...run, pressed: [], firstDone }) })
}

/** The app was closed and opened again: what was on its way is in doubt, and the rest waits for a new press. */
export function reopened(run: ListRun): ListRun {
  if (run.phase === 'finished' || run.phase === 'rest') return run
  run = { ...run, pressed: [] }
  const row = run.table.rows.findIndex((_, i) => ['sending', 'unknown'].includes(stateOf(run, i)))
  return row >= 0 ? stopped({ ...run, states: put(run, row, { state: 'unknown' }) }, { kind: 'unknown', row }) : stopped(run, { kind: 'could-not', why: LIST_WORDS.reopened })
}
