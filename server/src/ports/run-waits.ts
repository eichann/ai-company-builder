/**
 * A run that waits for something outside it, and what it read until then (services/run-waits.ts). A wait does not say
 * what it waits for: whatever ends it names the wait. Behind the company handle.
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

export interface RunReadingRow {
  generation: number
  /** The server can name every record the run was shown. Once false, always false. */
  known: boolean
  /** The app said, for this generation, that nothing was read elsewhere. */
  said: boolean
}

export interface RunWaitRepository {
  byId(id: string): RunWaitRow | null
  /** The one wait of a record that is still on. */
  waitingOn(recordId: string): RunWaitRow | null
  /** Every wait of a run, oldest first. */
  ofRun(runId: string): RunWaitRow[]
  insert(row: RunWaitRow): void
  /** End a wait still on; false = it ended before (nothing written). */
  end(id: string, state: Exclude<RunWaitState, 'waiting'>, at: string): boolean

  reading(runId: string): RunReadingRow | null
  startReading(runId: string, generation: number): void
  /** The next claim of the run; `known` only ever goes to false. */
  nextReading(runId: string, generation: number, known: boolean): void
  /** The app's word for this generation. */
  sayReading(runId: string): void
  /** Something was read that the server cannot name. */
  forgetReading(runId: string): void
  /** Records a run was shown; nothing for a run without `reading`. */
  openedMore(runId: string, recordIds: readonly string[]): void
  opened(runId: string): string[]
}
