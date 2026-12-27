/**
 * When a business plugin's step starts because all that belongs to a record is over (`when: { all_settled: { of, by,
 * about, state } }`): the quotes asked of three shops, each answered or given up; the checks of each corner of a shop. The
 * rows, the runs and whose turn it is are step-arrivals.ts's; this file says what holds of one record now.
 *
 * - **Decided from the records as they are**, never counted along the way: the record is in `state`, at least one points at
 *   it, none of those is unfinished. Two finished at once, or one added or removed, change nothing about how it is asked.
 * - **Once each time it enters the state**: `sourceOf` is the record and the version it entered at, so what holds twice for
 *   the same entry is one row. A change taken back leads to the entry it brought back, not to a new one.
 * - Nothing begun and it holds no more: the row goes, so that it can hold again. Begun: more that come or reopen do not stop it.
 * - **Never over a person's own work**: once a person has done one of the step's actions on the record since it came to wait,
 *   it is done for that time, begun or not. Taken back, it is not.
 * - What is written on the record is read by all who read the record, so all of them read every one of those it is made from.
 */
import { MIGRATION_ACTOR } from '../../../shared/core/core-types'
import type { SettledStep } from '../../../shared/core/plugins'
import type { LedgerEntry } from '../../../shared/core/record-ledger'
import type { TypeDefinition } from '../../../shared/core/record-types'
import type { CompanyData } from '../../ports/company-data'

/** The most records one is made from: more than these are not read in one run. */
export const CHILDREN_AT_MOST = 20_000

export interface SettledFacts {
  /** The installed, running step still says so. */
  listens: boolean
  /** The record is in the state, by the same entry. */
  inEntry: boolean
  settled: boolean
  /** A person did the step's work on it since it came to wait. */
  byHand: boolean
  /** Everyone who reads the record reads every one that points at it. */
  allRead: boolean
  assignee: string | null
  /** The run it started already: for whom; whether that run itself moved the record on, and whether one it could have read was removed since. */
  started: { userId: string; movedOn: boolean; removed: boolean } | null
}
export type SettledVerdict =
  | { kind: 'turn'; assignee: string }
  | { kind: 'wait' }
  /** Nothing was begun and nothing is kept of it. `unread`: all are over, but not everyone reads them. */
  | { kind: 'drop'; unread: boolean }
  | { kind: 'end'; reason: 'RECORD_CHANGED' | 'ASSIGNEE_CHANGED' | 'READERS_CHANGED' }

export function judgeSettled(f: SettledFacts): SettledVerdict {
  if (!f.started) {
    if (!f.listens || !f.inEntry || !f.settled || f.byHand) return { kind: 'drop', unread: false }
    if (!f.allRead) return { kind: 'drop', unread: true }
    return f.assignee ? { kind: 'turn', assignee: f.assignee } : { kind: 'wait' }
  }
  if (!f.listens) return { kind: 'wait' }
  if (f.byHand || (!f.inEntry && !f.started.movedOn)) return { kind: 'end', reason: 'RECORD_CHANGED' }
  if (f.started.userId !== f.assignee) return { kind: 'end', reason: 'ASSIGNEE_CHANGED' }
  if (!f.allRead || f.started.removed) return { kind: 'end', reason: 'READERS_CHANGED' }
  return { kind: 'turn', assignee: f.assignee }
}

/** The entry that put the record in the state it is in now: its version and when, or null (it is not in it, or it was made there anew as its type changed: whether its step ran before is not known). */
export function enteredAt(ledger: readonly LedgerEntry[], state: string): { version: number; at: string } | null {
  let before = Infinity
  for (;;) {
    const e = ledger.filter(x => x.version < before && x.fromState !== x.toState).at(-1)
    if (!e || e.toState !== state || (e.fromState === null && e.actorId === MIGRATION_ACTOR.id)) return null
    if (e.reversesVersion === null) return { version: e.version, at: e.at }
    // Taken back: it is where it was before the change that was.
    before = e.reversesVersion
  }
}

export const settledSource = (recordId: string, entry: { version: number }) => `${recordId}:${entry.version}`

/** What belongs to one record. `ids` null: too many for one run to read, so nothing is made of them. */
export interface Belonging { ids: string[] | null; settled: boolean }

/** What belongs to each of these records (`ids`), or to every one that is in the state now; none is not said. One look, however many. */
export function belongingTo(handle: CompanyData, { of, by, about, state }: SettledStep['when'], child: TypeDefinition, ids?: readonly string[]): Map<string, Belonging> {
  const found = handle.records.belonging({ of, by, final: child.final, to: ids ? { ids } : { about, state } })
  return new Map([...found].map(([id, b]) => [id, b.ids.length > CHILDREN_AT_MOST ? { ...b, ids: null } : b]))
}
