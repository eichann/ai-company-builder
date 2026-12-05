/**
 * Outside works' storage (`.claude/rules/outside-works.md`), behind the company handle (`outsideWorks`): every method
 * is limited to the handle's company. Never a body: a write keeps its key, version and the hash of what was sent.
 */

export type OutsideWorkState = 'open' | 'drafted' | 'stopped' | 'needs_person' | 'closed'
export type OutsideWriteState = 'pending' | 'applied' | 'refused' | 'stale' | 'rate_limited' | 'unknown'

export interface OutsideWorkRow {
  id: string
  pluginId: string
  work: string
  subject: string
  responsibleUserId: string
  /** The connector's connection the work was started on: another connection (outside account) never touches it. */
  connectionId: string
  state: string
  stopCode: string | null
  seenVersion: string | null
  attempt: number
  createdAt: string
  createdBy: string
  updatedAt: string
  /** The event that started it (null: a person did). */
  eventId: string | null
  /** Who closed it after it stopped (「片付け」), and when. */
  closedBy: string | null
  closedAt: string | null
  /**
   * The handover (outside-works.md "The handover"): the route's list copied when it was made (the responsible member
   * first; null: one member only, the work is theirs from the start), its copied wait, and who took it — once.
   * Optional on rows made before 2026-12-04's columns (absent = null).
   */
  candidates?: string[] | null
  handoverMinutes?: number | null
  takenAt?: string | null
  takenRank?: number | null
  /**
   * The reads around the work (outside-works.md "Reads around a work"): whose work it is (from its read; null: none
   * yet), why those reads stopped for good (`WHOSE_CHANGED`), the generation the remembered ids belong to, and what the
   * work's reads took. Optional on rows made before 2026-12-05's columns (absent = none, 0).
   */
  whoseRef?: string | null
  contextStop?: string | null
  contextGeneration?: number
  readsUsed?: number
  charsUsed?: number
}

/** An id a work's later read may take: seen in `field` of `source`'s answer (`shared/core/plugin-work-context.ts`). */
export interface OutsideWorkContextIdRow { source: string; field: string; value: string }

/** Who is responsible for the works a kind's events start (outside_work_routes). */
export interface OutsideWorkRouteRow {
  pluginId: string
  work: string
  responsibleUserId: string
  enabled: boolean
  /** Only events received after this start a work. */
  enabledAt: string
  /** Works its events start per company day at most (the rest wait). */
  dailyCap: number
  /** The kind's `start_on` and its connector when last set: the 30-day cleanup keeps what waits for it. */
  startOn: string[]
  connectorId: string
  updatedAt: string
  updatedBy: string
  /** The handover: up to two backups after the responsible member, and the wait before the next may take a work. */
  backupUserIds: string[]
  handoverMinutes: number
}

/** One work's facts for the outcome counts. */
export interface OutsideWorkOutcomeRow { pluginId: string; work: string; createdAt: string; state: string; stopCode: string | null; closedFrom: string | null; claimed: boolean }

/** An event waiting to become a work: its id, type, the subject field's value, when it came. */
export interface UnroutedEvent { id: string; type: string; fields: string; receivedAt: string }

export interface OutsideWriteRow {
  /** The idempotency key. */
  id: string
  workId: string
  attempt: number
  version: string
  bodyHash: string
  state: string
  code: string | null
  createdAt: string
  settledAt: string | null
}

export interface OutsideWorkRepository {
  add(row: OutsideWorkRow): void
  work(id: string): OutsideWorkRow | null
  /** The version the read saw, only while the work is open at `attempt` and that attempt has no write yet (its version is then fixed). */
  setSeenVersion(id: string, attempt: number, version: string, at: string): boolean
  /** Move the work on, only from the state and attempt the caller decided on (a compare-and-set). */
  changeWork(id: string, from: { state: string; attempt: number }, to: { state: OutsideWorkState; attempt?: number; stopCode?: string | null; seenVersion?: string | null }, at: string): boolean
  /** The write of an attempt, if any. */
  writeOf(workId: string, attempt: number): OutsideWriteRow | null
  /** The newest write of a work. */
  latestWrite(workId: string): OutsideWriteRow | null
  /** Store a write before it is sent; false when the attempt already has one (nothing written). */
  addWrite(row: OutsideWriteRow): boolean
  /** Remove a pending write that was never sent (refused before anything left ACB). */
  dropUnsent(id: string): void
  settleWrite(id: string, state: OutsideWriteState, code: string | null, at: string): void

  routes(): OutsideWorkRouteRow[]
  route(pluginId: string, work: string): OutsideWorkRouteRow | null
  setRoute(row: OutsideWorkRouteRow): void
  /** Events of the connector (its plugin id and connection) of these types, received after `since`, not routed yet, oldest first. */
  unroutedEvents(connectorId: string, connectionId: string, types: readonly string[], since: string, limit: number): UnroutedEvent[]
  /** The open work of a kind about a subject on this connection, if any (a second event about it goes to that one). */
  openWorkAbout(pluginId: string, work: string, subject: string, connectionId: string, responsibleUserId: string): OutsideWorkRow | null
  /** The open work an event started of a kind about a subject on this connection, whoever is responsible. */
  openEventWorkAbout(pluginId: string, work: string, subject: string, connectionId: string): OutsideWorkRow | null
  /**
   * In the caller's transaction: mark the event routed to `workId` — only while it is still `received` (a
   * compare-and-set: false when another tick took it).
   */
  markRouted(eventId: string, workId: string): boolean
  /** Mark an event that cannot start a work (no usable subject): never looked at again. */
  markUnroutable(eventId: string): void
  /**
   * Events of these types on the connector that came after `enabledAt` but happened outside before it (the outside's
   * `occurred_at`): marked `before-start`, never looked at again (outside-works.md "From an event to a work": a kind
   * starts from when it was turned on). A compare-and-set on `received`; the number marked.
   */
  markBeforeStart(connectorId: string, types: readonly string[], enabledAt: string): number
  /** Works of a kind its events started since `since` (the company day's start). */
  eventWorksSince(pluginId: string, work: string, since: string): number
  /** Events waiting to start a kind's works (as `unroutedEvents` counts them, without a limit). */
  waitingEvents(connectorId: string, connectionId: string, types: readonly string[], since: string): number
  /** Open event works whose live run began at or before `cutoff` (past the run's time limit). */
  overdueRunWorks(cutoff: string, limit: number): OutsideWorkRow[]
  /**
   * Open works an event made at or before `createdBefore` (the draft's wait over), oldest first. `pending`: only those
   * whose latest write is pending (a send whose answer is not known), or only those without one — so neither kind
   * hides the other behind the limit.
   */
  lateEventWorks(createdBefore: string, pending: boolean, limit: number): OutsideWorkRow[]
  /**
   * The event-started works made since `createdSince`, newest `perKind` of each kind at most: only what their outcome
   * needs (outside-work-outcomes.ts) — no subject, no member, no body.
   */
  outcomeFacts(createdSince: string, perKind: number): OutsideWorkOutcomeRow[]
  /**
   * The works of the company (owners / admins) or of one responsible member, newest first (`updated_at`, then id).
   * `pluginId`: one business plugin's only; `before`: those after this point of the order (the next page). Both narrow
   * before the limit.
   */
  works(filter: { responsibleUserId?: string; states?: readonly string[]; startedByEvent?: boolean; pluginId?: string; before?: { updatedAt: string; id: string } }, limit: number): OutsideWorkRow[]
  /** Open event works not taken yet whose candidates name the member (the handover's turns). */
  untakenFor(userId: string, limit: number): OutsideWorkRow[]
  /**
   * The handover's one change of a responsible member: the member takes an open, untaken work with candidates, at
   * their rank (a compare-and-set on `taken_at IS NULL`; the table's trigger refuses any other change). True when taken.
   */
  take(workId: string, userId: string, rank: number, at: string): boolean
  /** Close a stopped or person-waiting work (「片付け」), only from the state the caller saw. */
  close(id: string, from: { state: string; attempt: number }, by: string, at: string): boolean

  // The reads around a work (outside-works.md "Reads around a work"). In the caller's transaction where it says so.
  /** The work's read starts: its generation moves on and every id it remembered goes. The new generation (null: no such work). */
  nextContextGeneration(id: string): number | null
  /** Whose work it is, once: only while none is known, the reads not stopped, still `open` at `generation`. */
  setWhose(id: string, generation: number, whose: string): boolean
  /** The reads around it stop for good (`code`): the generation moves on and the ids go. False when already stopped. */
  stopContext(id: string, code: string): boolean
  /** Remember ids at `generation` (each once), up to `max` for the work; the number not remembered for the limit. */
  addContextIds(id: string, generation: number, rows: readonly OutsideWorkContextIdRow[], max: number): number
  /** The ids remembered at `generation` (the caller asks the current one). */
  contextIds(id: string, generation: number): OutsideWorkContextIdRow[]
  /**
   * One read reserved, a compare-and-set: only while `reads_used < reads` and `chars_used < chars`, the work `open`.
   * False: over the work's limit.
   */
  reserveRead(id: string, limits: { reads: number; chars: number }): boolean
  /** Give a reserved read back (nothing went out). */
  refundRead(id: string): void
  /** Count what a read handed back. */
  addChars(id: string, chars: number): void
  /** Ids of works no longer `open`, gone, or of an older generation (a second layer: the triggers remove them already). */
  pruneContextIds(): number
}
