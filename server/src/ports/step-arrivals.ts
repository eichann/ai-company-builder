/** Storage of what arrived from outside for a business plugin's step, behind the company handle (`stepArrivals`). */

export type StepArrivalState = 'waiting' | 'done' | 'stopped'

export interface StepArrivalRow {
  id: string
  pluginId: string
  step: string
  kind: string
  /** kind `outside`: the kept event's id. kind `all_settled`: the record and the version it entered the state at (services/plugins/step-settled.ts). */
  sourceId: string
  /** The one record it is about; null while there is not exactly one. */
  recordId: string | null
  occurredAt: string
  receivedAt: string
  state: StepArrivalState
  /** Why it never started, or stopped: a code. */
  reason: string | null
  endedAt: string | null
}

/** The connector's event a step listens to. */
export interface StepSignalSource { connectorId: string; connectionId: string; event: string }

export interface StepArrivalRepository {
  /** Kept events of the source not taken for this step yet: received and happened at or after these times, oldest first. */
  untaken(at: { pluginId: string; step: string }, from: StepSignalSource, since: { received: string; occurred: string }, limit: number): Array<{ id: string; occurredAt: string; receivedAt: string }>
  /** False when this arrival was taken for the step already. */
  take(row: Pick<StepArrivalRow, 'id' | 'pluginId' | 'step' | 'kind' | 'sourceId' | 'occurredAt' | 'receivedAt'>): boolean
  /**
   * `take` of one answer to a mail, once for the send and the answer's Message-ID however often the mailbox is read
   * again under another pointer. False when either the arrival or the answer was taken already; all or nothing.
   */
  takeReply(row: Pick<StepArrivalRow, 'id' | 'pluginId' | 'step' | 'kind' | 'sourceId' | 'occurredAt' | 'receivedAt'>, key: { sendId: string; messageId: string }): boolean
  /** Whether this was taken for the step already. */
  taken(at: Pick<StepArrivalRow, 'pluginId' | 'step' | 'kind' | 'sourceId'>): boolean
  /**
   * Forgets one that an older server ended because it did not know its kind (`STEP_OFF`) and nothing was begun of, so that it
   * can be taken anew; whether there was one. For a kind that is never ended so by a server that knows it.
   */
  forgetUnknown(at: Pick<StepArrivalRow, 'pluginId' | 'step' | 'kind' | 'sourceId'>): boolean
  /** Takes back a waiting row nothing was begun of. */
  untake(id: string): void
  byId(id: string): StepArrivalRow | null
  /** The steps with a waiting row. */
  waitingSteps(): Array<{ pluginId: string; step: string }>
  waitingOf(pluginId: string, step: string): StepArrivalRow[]
  /** The kept event behind each row: its connection, its name and its fields. */
  signals(rows: ReadonlyArray<Pick<StepArrivalRow, 'id'>>): Map<string, StepSignalSource & { fields: Record<string, unknown> }>
  /**
   * Whether a later one of the same step on the same record has arrived: by when it happened — or came, for one said to
   * happen later than it came — and of two at the same time, the one that came later. Of any two, exactly one is the later.
   */
  newerExists(row: Pick<StepArrivalRow, 'pluginId' | 'step' | 'kind' | 'occurredAt' | 'receivedAt' | 'sourceId'>, recordId: string): boolean
  /** The step's arrivals about this record, over or not, newest first. */
  ofRecord(at: { pluginId: string; step: string }, recordId: string, limit: number): string[]
  /** Which record a waiting row is about. */
  about(id: string, recordId: string | null): void
  /** Ends a waiting row; false when it was over already. */
  end(id: string, as: { state: 'done'; reason: null } | { state: 'stopped'; reason: string }, at: string): boolean
  /** Rows stopped at or after `since`, by step and reason. */
  stoppedCounts(pluginId: string, since: string): Array<{ step: string; reason: string; count: number }>
}
