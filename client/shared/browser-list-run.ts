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
import type { PutRight } from './browser-already-there'
import type { OnPage } from './browser-seen-after'
import { sameSpelling } from './written-values'
import { LIST_WORDS, NO_LIST_EDITS, listAlone, listEdited, listOdds, listTableView, rowOpen, type ListEdits, type ListPerson, type ListRowNow, type ListRowStates, type ListStop, type ListTable } from './browser-list'

export interface ListRun {
  origin: string
  table: ListTable
  edits: ListEdits
  states: ListRowStates
  /** How many times each row was put back: part of its name. */
  tries: Readonly<Record<number, number>>
  /**
   * `first`: rows on their own cards; `rest`: the table before the press; `running`: the press's rows; `each`: the rows one
   * press may not stand for, on their own cards after it; then standing still, or through.
   */
  phase: 'first' | 'rest' | 'running' | 'each' | 'stopped' | 'finished'
  /** The rows of the list's press, in order. */
  pressed: readonly number[]
  /** Chosen at the same press, each on its own card after it (absent: none, or a list kept before this). */
  each?: readonly number[]
  /** While the first rows go: rows the pages seen so far do not offer, taken when no other is left (absent: none). */
  later?: readonly number[]
  /** The write is the person's own to send (browser-list.ts `ListPerson`). */
  person?: ListPerson
  /** The rows an earlier list sent: also once the member chose them again. */
  sentBefore?: readonly number[]
  /** Another list took its rows over: nothing of this one is ever sent again. */
  ended?: true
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

/** Rows an earlier list already sent (`known`: and knew to be in): left out until the member chooses them. All of them: the list is through at once. */
export const leftOutBefore = (run: ListRun, rows: readonly number[], known: readonly number[] = []): ListRun => onward({
  ...run, ...(rows.length > 0 ? { sentBefore: rows } : {}), states: Object.fromEntries(rows.map(row => [row, { state: 'todo', why: LIST_WORDS.sentBefore, before: true, ...(known.includes(row) ? { earlier: 'in' as const } : {}) }])),
  edits: { ...run.edits, go: Object.fromEntries(rows.map(row => [row, false])) },
})

/** The same thing written another way (「1,200円」, 「1200円」) is the same values. */
const sameCells = (a: readonly string[], b: readonly string[]) => a.every((v, i) => sameSpelling(v) === sameSpelling(b[i]))

/** With the values it has now it was seen at the site, or an earlier list sent it: whatever this list did, it may be in. */
export function mayBeIn(run: ListRun, row: number): boolean {
  const there = run.states[row]?.there
  return (there !== undefined && !there.fixed) || ((run.sentBefore?.includes(row) === true || run.states[row]?.before === true) && sameCells(run.table.rows[row], listEdited(run.table, run.edits).rows[row]))
}

/**
 * Seen at the site, by row with the site's line: of the rows not sent yet, they stay out (one this list sent is there because
 * of it). `fixed`: put right by the member while it was looked at.
 */
export const markThere = (run: ListRun, there: Readonly<Record<number, string>>, fixed: (row: number) => boolean): ListRun => onward({
  ...run, states: { ...run.states, ...Object.fromEntries(Object.entries(there).filter(([row]) => stateOf(run, Number(row)) === 'todo').map(([row, line]) => [row, { ...run.states[Number(row)], state: 'todo', there: { line, ...(fixed(Number(row)) ? { fixed: true } : {}) } }])) },
})

/**
 * The rows put right since the site was looked at, each with the values it was looked for by. Put back to those values, it is
 * a row that was looked for again.
 */
export function putRight(before: PutRight, was: ListTable, is: ListTable): PutRight {
  return Object.fromEntries(is.rows.flatMap((cells, row): Array<[string, string[]]> => {
    const of = before[row] ?? was.rows[row]
    // The app may have written a value the site's way since: only the member's own edit counts.
    return (before[row] !== undefined || !sameCells(was.rows[row], cells)) && !sameCells(of, cells) ? [[String(row), [...of]]] : []
  }))
}

/** The member put values right: what was seen at the site, or sent before, was of other values (put back, of these). */
export function editedBy(run: ListRun, edits: ListEdits, changed: PutRight): ListRun {
  const [was, is] = [listEdited(run.table, run.edits).rows, listEdited(run.table, edits).rows]
  const next = (row: number, now: ListRowNow): ListRowNow => {
    const { other, ...rest } = now
    const moved = now.before && (sameCells(was[row], is[row]) ? other : !sameCells(run.table.rows[row], is[row]))
    return { ...rest, ...(moved ? { other: true } : {}), ...(now.there ? { there: { line: now.there.line, ...(changed[row] ? { fixed: true } : {}) } } : {}) }
  }
  return { ...run, edits, states: Object.fromEntries(Object.entries(run.states).map(([row, now]) => [row, next(Number(row), now)])) }
}

/** The member wants the rows an earlier list sent once more: they are rows like any other. */
export function takeBefore(run: ListRun): ListRun {
  if (run.ended || (run.phase !== 'rest' && run.phase !== 'finished')) return run
  const rows = Object.keys(run.states).map(Number).filter(row => run.states[row].before)
  // One that was seen at the site stays out for that.
  const states = Object.fromEntries(Object.entries(run.states).flatMap(([k, now]): Array<[string, ListRowNow]> => (!rows.includes(Number(k)) ? [[k, now]] : now.there ? [[k, { state: 'todo', there: now.there }]] : [])))
  const go = Object.fromEntries(Object.entries(run.edits.go).filter(([k]) => !rows.includes(Number(k))))
  const next = { ...run, states, edits: { ...run.edits, go } }
  return run.phase === 'finished' ? again(next) : next
}

/** Its rows go on in another list: this one can no longer send any of them. */
export const moved = (run: ListRun): ListRun => ({ ...run, phase: 'finished', stop: null, pressed: [], each: [], ended: true })

/** The row's name to the server: another one each time it is put back. */
export const itemOf = (run: ListRun, row: number): string => `row-${row + 1}.${run.tries[row] ?? 0}`

const stateOf = (run: ListRun, row: number) => run.states[row]?.state ?? 'todo'

/** Not sent, and not left out by the member or for a list before it. */
export const waits = (run: ListRun, row: number): boolean => rowOpen(run.states, run.edits, row)

/** The row to send now, or null: one at a time, never while one is on its way. */
export function nextRow(run: ListRun): number | null {
  if (Object.values(run.states).some(s => s.state === 'sending' || s.state === 'unknown')) return null
  if (run.phase === 'running') return run.pressed.find(row => waits(run, row)) ?? null
  if (run.phase === 'each') return run.each?.find(row => waits(run, row)) ?? null
  if (run.phase !== 'first') return null
  const table = listEdited(run.table, run.edits)
  // Whatever is out of the ordinary is not what the others are measured by (which columns are filled is not known yet).
  const odds: ReadonlyMap<number, unknown> = run.person ? listAlone(table, { ...run.person, firsts: [] }) : listOdds(table)
  const all = table.rows.map((_, row) => row).filter(row => waits(run, row))
  const soon = all.filter(row => !run.later?.includes(row))
  const waiting = soon.length > 0 ? soon : all
  const plain = waiting.filter(row => !odds.has(row))
  // The one least like a row already in: two rows alike leave open which column a value of the site comes from
  // (`listExpected`). No plain row left: an odd one, which its own card shows whole.
  const seen = table.rows.find((_, row) => stateOf(run, row) === 'done')
  const unlike = (row: number) => (seen ? table.rows[row].filter((c, i) => c !== seen[i]).length : 0)
  return (plain.length > 0 ? plain : waiting).reduce<number | null>((best, row) => (best === null || unlike(row) > unlike(best) ? row : best), null)
}

/** The press for every row that goes; only in front of the table. */
export function pressRest(run: ListRun): ListRun {
  if (run.phase !== 'rest') return run
  const going = listTableView(run.table, run.edits, run.states, run.person).rows.filter(r => r.goes)
  const pressed = going.filter(r => r.alone === null).map(r => r.row)
  const each = going.filter(r => r.alone !== null).map(r => r.row)
  return going.length === 0 ? run : { ...run, pressed, each, phase: pressed.length > 0 ? 'running' : 'each', stop: null, missed: 0 }
}

const put = (run: ListRun, row: number, now: ListRowNow): ListRowStates => ({ ...run.states, [row]: now })

/** What is said of a waiting row while it is on its way, and when it comes back. */
const kept = (now: ListRowNow | undefined) => ({ ...(now?.why ? { why: now.why } : {}), ...(now?.there ? { there: now.there } : {}) })

export const sending = (run: ListRun, row: number): ListRun => (nextRow(run) === row ? { ...run, states: put(run, row, { ...kept(run.states[row]), state: 'sending' }) } : run)

/** Where a list that stood still goes on: with its press if it still has one, else before the next one. */
const phaseOf = (run: ListRun): ListRun['phase'] => (run.pressed.some(row => waits(run, row)) ? 'running'
  : run.pressed.length > 0 || (run.each?.length ?? 0) > 0 ? 'each' : run.firstDone >= BROWSER_REQUEST_LIST.firstDone ? 'rest' : 'first')

/** Where the list goes on once a row has its answer. */
function onward(run: ListRun): ListRun {
  if (run.phase === 'first' && run.firstDone >= BROWSER_REQUEST_LIST.firstDone) run = { ...run, phase: 'rest' }
  if (run.phase === 'running' && !run.pressed.some(row => waits(run, row))) run = { ...run, phase: 'each' }
  const at = run.phase === 'stopped' ? phaseOf(run) : run.phase
  const open = at === 'running' || (at === 'each' ? run.each ?? [] : [...run.table.rows.keys()]).some(row => waits(run, row))
  return open ? run : { ...run, phase: 'finished', stop: null }
}

/** One of the first rows is in: counted, and its shape is one the rest may have. */
const firstIn = (run: ListRun, row: number): Partial<ListRun> =>
  ((run.phase === 'stopped' ? phaseOf(run) : run.phase) === 'first' ? { firstDone: run.firstDone + 1, ...(run.person ? { person: { ...run.person, firsts: [...run.person.firsts, row] } } : {}) } : {})

/** The member leaves out the row whose own card is up; the list goes on without it. */
export function skipped(run: ListRun, row: number): ListRun {
  const back = putBack(run, row)
  return onward({ ...back, edits: { ...back.edits, go: { ...back.edits.go, [row]: false } } })
}

/** A row of the one press whose page is not as the first rows' were, nothing of it sent: it goes on its own card after the others. */
export function aside(run: ListRun, row: number, why: string): ListRun {
  if (run.phase !== 'running') return run
  const back = putBack(run, row)
  return onward({ ...back, states: put(back, row, { state: 'todo', why, own: true }), pressed: back.pressed.filter(r => r !== row), each: [...back.each ?? [], row], missed: 0 })
}

/** What became of the row on its way. `offered` false: the site has no choice for its cell, which says nothing of the others. */
export function rowEnded(run: ListRun, row: number, now: ListRowNow & { state: 'done' | 'refused' | 'not-sent' | 'unknown' }, offered = true): ListRun {
  if (stateOf(run, row) !== 'sending') return run
  const next: ListRun = {
    ...run, states: put(run, row, { ...now, ...(run.states[row].there ? { there: run.states[row].there } : {}) }), ...(now.state === 'done' ? firstIn(run, row) : {}),
    missed: now.state === 'done' ? 0 : offered ? run.missed + 1 : run.missed,
  }
  if (now.state === 'unknown') return stopped(next, { kind: 'unknown', row })
  if (offered && next.missed >= BROWSER_REQUEST_LIST.refusedInRow) return stopped(next, { kind: 'could-not', why: LIST_WORDS.missed(next.missed, now.why) })
  return onward(next)
}

/** Not sent after all, and nothing was let go for it: it waits as before, under the same name. */
export function putBack(run: ListRun, row: number): ListRun {
  if (stateOf(run, row) !== 'sending') return run
  const states: Record<number, ListRowNow> = { ...run.states }
  // Why it was left for last stays with it.
  if (states[row].why || states[row].there) states[row] = { ...kept(states[row]), state: 'todo' }
  else delete states[row]
  return { ...run, states }
}

/** Seen on the site's own list after they went: only rows the site took that nobody saw in; what was read otherwise stays. */
export const seenIn = (run: ListRun, rows: Readonly<Record<number, OnPage>>, alike: readonly number[] = []): ListRun => ({
  ...run, states: Object.fromEntries(Object.entries(run.states).map(([row, now]) => {
    const page = rows[Number(row)]
    if (!toSee(now)) return [row, now]
    if (!page) return [row, alike.includes(Number(row)) ? { ...now, alike: true as const } : now]
    const seen: ListRowNow = { ...now, page }
    delete seen.unseen
    return [row, seen]
  })),
})
/** Taken by the site, and nobody saw it there yet. */
export const toSee = (now: ListRowNow | undefined): boolean => now?.state === 'done' && now.unseen === true && now.read === undefined

/** Stands still: the person, a login, or a reason of its own. What is on its way keeps its own end. */
export const stopped = (run: ListRun, stop: ListStop): ListRun => ({ ...run, phase: 'stopped', stop })

/**
 * The member looked at the site: the row in doubt was in, or was not (it stays out until pressed again). `taken`: they did
 * not see it in, and the record says the site took it: never sent again, and never said to be in.
 */
export function answered(run: ListRun, row: number, was: boolean | 'taken'): ListRun {
  if (stateOf(run, row) !== 'unknown') return run
  // Seen at the site before it went: it still was, whatever became of it.
  const { there } = run.states[row]
  const states = put(run, row, { ...(was === 'taken' ? { state: 'done', unseen: true } : was ? { state: 'done', byPerson: true } : { state: 'not-sent' }), ...(there ? { there } : {}) })
  const next = { ...run, states, stop: null, ...(was ? firstIn(run, row) : {}), missed: 0 }
  return onward({ ...next, phase: phaseOf(next) })
}

/**
 * The login ran out with rows already at the site, and nothing tells whose account the next one goes to (`account`: the
 * list's, where the Skill has a marker): only the member can say it is the same one. Never gone on from without their word.
 */
export const accountUnchecked = (run: ListRun, account: string | undefined): boolean =>
  run.stop?.kind === 'login' && account === undefined && Object.values(run.states).some(s => s.state === 'done' || s.state === 'unknown')

/** Goes on with the press still good: after the member's own stop or a login. */
export const goOn = (run: ListRun): ListRun =>
  (run.phase === 'stopped' && (run.stop?.kind === 'person' || run.stop?.kind === 'login') ? onward({ ...run, phase: phaseOf(run), stop: null }) : run)

/** Back to the table before a new press: rows not in get a new name; one the site refused waits for another value or the member's word. */
export function again(run: ListRun): ListRun {
  if (run.ended || (run.phase !== 'stopped' && run.phase !== 'finished') || Object.values(run.states).some(s => s.state === 'sending' || s.state === 'unknown')) return run
  const states: Record<number, ListRowNow> = { ...run.states }
  const tries: Record<number, number> = { ...run.tries }
  const go: Record<number, boolean> = { ...run.edits.go }
  // Another approval of the Skill: its first rows are looked at anew.
  const anew = run.stop?.kind === 'could-not' && run.stop.firsts === true
  const firstDone = anew ? 0 : run.firstDone
  const phase = phaseOf({ ...run, pressed: [], each: [], firstDone })
  for (const [key, now] of Object.entries(run.states)) {
    const row = Number(key)
    if (now.state !== 'refused' && now.state !== 'not-sent') continue
    tries[row] = (tries[row] ?? 0) + 1
    const there = now.there ? { there: now.there } : {}
    if (now.state === 'refused') { states[row] = { state: 'todo', why: LIST_WORDS.refusedBefore, ...there }; if (phase === 'rest') go[row] = false } else if (now.there) { states[row] = { state: 'todo', ...there } } else { delete states[row] }
  }
  const next: ListRun = { ...run, states, tries, edits: { ...run.edits, go }, pressed: [], each: [], stop: null, missed: 0, firstDone, phase, ...(run.person && anew ? { person: { ...run.person, firsts: [] } } : {}) }
  // In front of the table the member may still choose a row left out.
  return phase === 'rest' && run.table.rows.some((_, row) => stateOf(next, row) === 'todo') ? next : onward(next)
}

/** The app was closed and opened again: what was on its way is in doubt, and the rest waits for a new press. `account` as in `accountUnchecked`. */
export function reopened(run: ListRun, account?: string): ListRun {
  if (run.phase === 'finished' || run.phase === 'rest') return run
  run = { ...run, pressed: [], each: [] }
  const row = run.table.rows.findIndex((_, i) => ['sending', 'unknown'].includes(stateOf(run, i)))
  // Why it stood still already is still so.
  if (row < 0 && run.stop && run.stop.kind !== 'login') return run
  const there = run.states[row]?.there
  return row >= 0 ? stopped({ ...run, states: put(run, row, { state: 'unknown', ...(there ? { there } : {}) }) }, { kind: 'unknown', row }) : stopped(run, { kind: 'could-not', why: accountUnchecked(run, account) ? LIST_WORDS.reopenedLogin : LIST_WORDS.reopened })
}
