/**
 * A run that waits for something outside it (services/run-waits.ts). A wait does not say what it waits for:
 * whatever ends it names the wait. Behind the company handle.
 */
import type { RunWaitState } from '../../shared/core/run-questions'

export interface RunWaitRow {
  id: string
  recordId: string
  runId: string
  /** The run's generation when it stopped to wait. */
  generation: number
  /** The member the run was for. */
  userId: string
  state: RunWaitState
  soFar: string | null
  createdAt: string
  endedAt: string | null
}

export interface RunWaitRepository {
  byId(id: string): RunWaitRow | null
  /** The one wait of a record that is still on. */
  waitingOn(recordId: string): RunWaitRow | null
  /** Every wait still on, oldest first: none ends by time passing, so none may drop out of a list. */
  allWaiting(): RunWaitRow[]
  /** Every wait of a run, oldest first. */
  ofRun(runId: string): RunWaitRow[]
  insert(row: RunWaitRow): void
  /** End a wait still on; false = it ended before (nothing written). */
  end(id: string, state: Exclude<RunWaitState, 'waiting'>, at: string): boolean
}
