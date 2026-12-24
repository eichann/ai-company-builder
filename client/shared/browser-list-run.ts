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
import { LIST_NOT_SENT_IN_ROW, LIST_WORDS, NO_LIST_EDITS, listEdited, listOdds, listSecondRow, listTableView, type ListEdits, type ListRowNow, type ListRowStates, type ListStop, type ListTable } from './browser-list'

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
  /** Rows in a row refused, and ended before being sent. */
  inRow: { refused: number; notSent: number }
}

const NONE = { refused: 0, notSent: 0 }

/** `newId` answers a name never used before (the app's random ids). */
export const startList = (table: ListTable, newId: () => string): ListRun => ({
  origin: `list:${newId()}`, table, edits: NO_LIST_EDITS, states: {}, tries: {}, phase: 'first', pressed: [], firstDone: 0, stop: null, inRow: NONE,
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
  const seen = table.rows.findIndex((_, row) => stateOf(run, row) === 'done')
  const odds = listOdds(table)
  const second = run.firstDone > 0 && seen >= 0 ? listSecondRow(table, seen, open) : null
  const plain = table.rows.findIndex((_, i) => open(i) && !odds.has(i))
  // No plain row left: an odd one, which its own card shows whole.
  const row = second ?? (plain >= 0 ? plain : table.rows.findIndex((_, i) => open(i)))
  return row < 0 ? null : row
}

/** The press for every row that goes; only in front of the table. */
export function pressRest(run: ListRun): ListRun {
  if (run.phase !== 'rest') return run
  const pressed = listTableView(run.table, run.edits, run.states).rows.filter(r => r.goes).map(r => r.row)
  return pressed.length === 0 ? run : { ...run, pressed, phase: 'running', stop: null, inRow: NONE }
}

const put = (run: ListRun, row: number, now: ListRowNow): ListRowStates => ({ ...run.states, [row]: now })

export const sending = (run: ListRun, row: number): ListRun => (nextRow(run) === row ? { ...run, states: put(run, row, { state: 'sending' }) } : run)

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
    // One ended before being sent says nothing about what the site answers, so it does not break its refusals.
    inRow: { refused: now.state === 'refused' ? run.inRow.refused + 1 : now.state === 'done' ? 0 : run.inRow.refused, notSent: now.state === 'not-sent' ? run.inRow.notSent + 1 : 0 },
  }
  if (now.state === 'unknown') return stopped(next, { kind: 'unknown', row })
  if (next.inRow.refused >= BROWSER_REQUEST_LIST.refusedInRow) return stopped(next, { kind: 'refusals' })
  if (next.inRow.notSent >= LIST_NOT_SENT_IN_ROW) return stopped(next, { kind: 'not-sent', ...(now.why ? { why: now.why } : {}) })
  return onward(next)
}

/** Not sent after all, and nothing was let go for it: it waits as before, under the same name. */
export function putBack(run: ListRun, row: number): ListRun {
  if (stateOf(run, row) !== 'sending') return run
  const states = { ...run.states }
  delete states[row]
  return { ...run, states }
}

/** Stands still: the person, a login, the time, a changed Skill. What is on its way keeps its own end. */
export const stopped = (run: ListRun, stop: ListStop): ListRun => ({ ...run, phase: 'stopped', stop })

/** The member looked at the site: the row in doubt was in, or was not (it stays out until pressed again). */
export function answered(run: ListRun, row: number, was: boolean): ListRun {
  if (stateOf(run, row) !== 'unknown') return run
  const states = put(run, row, was ? { state: 'done', byPerson: true } : { state: 'not-sent' })
  const next = { ...run, states, stop: null, firstDone: run.firstDone + (run.pressed.length === 0 && was ? 1 : 0), inRow: NONE }
  return onward({ ...next, phase: phaseOf(next) })
}

/** Goes on with the press still good: after the member's own stop, a login, or a look at the site. */
export const goOn = (run: ListRun): ListRun =>
  (run.phase === 'stopped' && ['person', 'login', 'differs'].includes(run.stop?.kind ?? '') ? onward({ ...run, phase: phaseOf(run), stop: null }) : run)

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
  const firstDone = run.stop?.kind === 'changed' ? 0 : run.firstDone
  return onward({ ...run, states, tries, edits: { ...run.edits, go }, pressed: [], stop: null, inRow: NONE, firstDone, phase: phaseOf({ ...run, pressed: [], firstDone }) })
}

/** The app was closed and opened again: what was on its way is in doubt, and the rest waits for a new press. */
export function reopened(run: ListRun): ListRun {
  if (run.phase === 'finished' || run.phase === 'rest') return run
  run = { ...run, pressed: [] }
  const row = run.table.rows.findIndex((_, i) => ['sending', 'unknown'].includes(stateOf(run, i)))
  return row >= 0 ? stopped({ ...run, states: put(run, row, { state: 'unknown' }) }, { kind: 'unknown', row }) : stopped(run, { kind: 'reopened' })
}
