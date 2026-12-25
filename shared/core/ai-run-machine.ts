// これを外すと起きる事故：権利の切れた実行の「終わった」を受け付け、ほかの PC が引き受け直す前の実行を勝手に閉じてしまう（#1314）
/**
 * The state machine of an execution run of 「AI の番」 (`ai_runs`): the one place where a run's state and the
 * columns that go with it change. A run row's state used to be one column plus five nullable columns whose meaning
 * depended on it (`device_id`, `claim_expires_at`, `failure_class`, `retry_at`, `closed_at`), and every writer spread
 * the row and set them by hand. Now:
 *
 * - **Which columns each state has** is one table (`AI_RUN_SHAPES`). The TS type of a run (`AiRunPhase`), the reader
 *   of a stored row (`parseAiRunPhase`) and the database's own check (`aiRunShapeSql`, triggers in
 *   db/schema/ai-runs.ts) are all made from it, so 「done なのに閉じていない」「待っているのに PC が持っている」 cannot
 *   be written in TS or in SQL. A test compares the database's answer with this file's for every combination.
 * - **How a run moves** is one function (`nextRun`: from-state × event → the next row, or a refusal), and a new run is
 *   made by `startRun` only. Both answer an `AiRunMove`: a checked value (a private constructor; casting into one is a
 *   lint error, shared/guardrails/gates/ai-run-machine.mjs) that the repository's `insert` / `update` take, so no code
 *   path can write a run's state without going through here.
 * - **Holding a claim** (`heldAt`): running, at the caller's generation, and its lease not run out by server time. A
 *   finish or a renew of a claim whose lease ran out is refused even when nobody claimed the run again (#1314).
 *
 * Pure (shared/core): no clock is read here; the caller passes the time.
 */
import { AI_RUN_STATES, AI_RUN_FAILURE_CLASSES, AI_RUN_TEMPORARY_LIMIT, retryDelayMs, type AiRunFailureClass, type AiRunState } from './ai-runs'

/** Whether a column has a value in a state: always, never, or either. */
type Need = 'set' | 'null' | 'any'
interface Shape {
  deviceId: Need
  claimExpiresAt: Need
  /** `null` = never; `any` = any class or none; a list = always one of these. */
  failureClass: 'null' | 'any' | readonly AiRunFailureClass[]
  retryAt: Need
  closedAt: Need
}

/**
 * The columns each state has (the one table; types, the reader and the database's check are made from it).
 * - running: an app instance holds it (`deviceId`; the server's own run has no lease); it may carry the last failure.
 * - open: nobody holds it and no failure is left (a 「もう一度」 or a reconciliation forgot it).
 * - retry_later: a temporary failure, claimable again from `retryAt`.
 * - waiting_*: nobody holds it; the failure that sent it there (a temporary one only after `AI_RUN_TEMPORARY_LIMIT`).
 * - done: closed (`closedAt`) — the only state that is (the unique index of open runs reads `closed_at IS NULL`).
 */
export const AI_RUN_SHAPES = {
  running: { deviceId: 'set', claimExpiresAt: 'any', failureClass: 'any', retryAt: 'null', closedAt: 'null' },
  open: { deviceId: 'null', claimExpiresAt: 'null', failureClass: 'null', retryAt: 'any', closedAt: 'null' },
  retry_later: { deviceId: 'null', claimExpiresAt: 'null', failureClass: ['temporary'], retryAt: 'set', closedAt: 'null' },
  waiting_setup: { deviceId: 'null', claimExpiresAt: 'null', failureClass: ['permission'], retryAt: 'null', closedAt: 'null' },
  waiting_person: { deviceId: 'null', claimExpiresAt: 'null', failureClass: ['bad-input', 'temporary'], retryAt: 'null', closedAt: 'null' },
  waiting_reconcile: { deviceId: 'null', claimExpiresAt: 'null', failureClass: ['unknown-result'], retryAt: 'any', closedAt: 'null' },
  done: { deviceId: 'any', claimExpiresAt: 'null', failureClass: 'any', retryAt: 'null', closedAt: 'set' },
} as const satisfies Record<AiRunState, Shape>
type Shapes = typeof AI_RUN_SHAPES

type Val<N, T> = N extends 'set' ? T : N extends 'null' ? null : T | null
type Cls<N> = N extends readonly (infer C)[] ? C : N extends 'null' ? null : AiRunFailureClass | null
type PhaseOf<S extends AiRunState> = {
  state: S
  deviceId: Val<Shapes[S]['deviceId'], string>
  claimExpiresAt: Val<Shapes[S]['claimExpiresAt'], string>
  failureClass: Cls<Shapes[S]['failureClass']>
  retryAt: Val<Shapes[S]['retryAt'], string>
  closedAt: Val<Shapes[S]['closedAt'], string>
}
/** A run's state with the columns that go with it: one member per state, made from `AI_RUN_SHAPES`. */
export type AiRunPhase = { [S in AiRunState]: PhaseOf<S> }[AiRunState]
export type AiRunPhaseKey = keyof AiRunPhase

/** The columns of a run that move with its state but are not part of its shape. */
export interface AiRunMoving {
  generation: number
  attempts: number
  failureCode: string | null
  updatedAt: string
}
/** What a claim takes over (the claimer's member, consultation and procedure). */
export interface AiRunTake {
  userId: string
  conversationId: string
  pluginVersion: string | null
  stepsVersion: string | null
  procedure: string | null
}
type RunLike = AiRunPhase & AiRunMoving

const needOk = (n: Need, v: unknown) => (n === 'set' ? typeof v === 'string' : n === 'null' ? v === null : v === null || typeof v === 'string')
const classOk = (n: Shape['failureClass'], v: unknown) =>
  n === 'null' ? v === null : n === 'any' ? v === null || (AI_RUN_FAILURE_CLASSES as readonly unknown[]).includes(v) : (n as readonly unknown[]).includes(v)

/** A stored run's state and columns, or null when they disagree (a row this table does not allow). */
export function parseAiRunPhase(row: { state: unknown; deviceId: unknown; claimExpiresAt: unknown; failureClass: unknown; retryAt: unknown; closedAt: unknown }): AiRunPhase | null {
  if (!(AI_RUN_STATES as readonly unknown[]).includes(row.state)) return null
  const shape: Shape = AI_RUN_SHAPES[row.state as AiRunState]
  if (!needOk(shape.deviceId, row.deviceId) || !needOk(shape.claimExpiresAt, row.claimExpiresAt) || !classOk(shape.failureClass, row.failureClass)
    || !needOk(shape.retryAt, row.retryAt) || !needOk(shape.closedAt, row.closedAt)) return null
  return { state: row.state, deviceId: row.deviceId, claimExpiresAt: row.claimExpiresAt, failureClass: row.failureClass, retryAt: row.retryAt, closedAt: row.closedAt } as AiRunPhase
}

/** The same table as SQL over a row (`NEW` in a trigger): true when the row's state and columns agree. */
export function aiRunShapeSql(row: string): string {
  const q = (s: string) => `'${s}'`
  // A set column is text (as the reader asks), not only not null: SQLite keeps whatever type it is given.
  const need = (col: string, n: Need) => (n === 'set' ? `typeof(${row}.${col}) = 'text'` : n === 'null' ? `${row}.${col} IS NULL`
    : `(${row}.${col} IS NULL OR typeof(${row}.${col}) = 'text')`)
  const cls = (n: Shape['failureClass']) => (n === 'null' ? `${row}.failure_class IS NULL`
    : n === 'any' ? `(${row}.failure_class IS NULL OR ${row}.failure_class IN (${AI_RUN_FAILURE_CLASSES.map(q).join(', ')}))`
      : `(${row}.failure_class IS NOT NULL AND ${row}.failure_class IN (${n.map(q).join(', ')}))`)
  const ors = AI_RUN_STATES.map(s => {
    const shape: Shape = AI_RUN_SHAPES[s]
    const parts = [`${row}.state = ${q(s)}`, need('device_id', shape.deviceId), need('claim_expires_at', shape.claimExpiresAt), cls(shape.failureClass),
      need('retry_at', shape.retryAt), need('closed_at', shape.closedAt)]
    return `(${parts.join(' AND ')})`
  }).join(' OR ')
  // A NULL compared is neither true nor false in SQL: an unknown answer counts as disagreeing.
  return `COALESCE(${ors}, 0)`
}

/**
 * One change of a run, made only here: the row as it will be stored and the generation and state it was read at (the
 * repository's compare-and-set; `before` null = a new run). A class with a private constructor: no other code can
 * make one, so every write of a run's state went through `startRun` / `nextRun`.
 */
/** The only way to make a move: set by the class itself, not exported (`startRun` / `nextRun` use it). */
let makeMove: <R>(before: { generation: number; state: AiRunState } | null, after: R) => AiRunMove<R>

export class AiRunMove<R> {
  private declare readonly checked: true
  private constructor(readonly before: Readonly<{ generation: number; state: AiRunState }> | null, readonly after: Readonly<R>) {
    // Nothing of it changes afterwards: the row stored is the row the machine made.
    if (before) Object.freeze(before)
    Object.freeze(after)
    // Its nested values (the run's subject) are the move's own copies, frozen too: a caller's object changed later
    // does not change what is stored.
    for (const v of Object.values(after as object)) if (typeof v === 'object' && v !== null) Object.freeze(v)
    Object.freeze(this)
  }

  static {
    makeMove = (before, after) => new AiRunMove(before, after)
  }
}

/** Why a run did not move (each caller answers its own words for it). */
export type AiRunRefusal =
  | 'claimed' // another app instance holds it now
  | 'superseded' // the caller's claim is not held any more (another generation, not running, or its lease ran out)
  | 'needs_reconcile' // an outside result is unknown: a person reconciles first
  | 'waiting' // it waits for a person's 「もう一度」, or for its retry time
  | 'done' // closed
  | 'unchanged' // nothing to do from this state (the caller keeps the run as it is)

/** What happened to a run (from-state × this → the next row, or a refusal). */
export type AiRunHappening =
  /** An app instance claims a run that is already there (a new run is `startRun`). `unsettled`: an operation is in flight or unknown. */
  | { kind: 'claim'; deviceId: string; nowMs: number; at: string; expiresAt: string; unsettled: boolean; take: AiRunTake }
  /** The holder extends its claim. */
  | { kind: 'renew'; generation: number; nowMs: number; at: string; expiresAt: string }
  /** The holder says it ended: done (`failure` null) or failed with a class that decides where it goes. */
  | { kind: 'finish'; generation: number; nowMs: number; at: string; failure: { class: AiRunFailureClass; code: string | null } | null; unsettled: boolean }
  /** A person's 「もう一度」 on the run itself. */
  | { kind: 'give_back'; nowMs: number; at: string; unsettled: boolean }
  /**
   * The holder hands its run over to the cloud (クラウド実行 Level 2, `cloud-continue.ts`): only while held at its generation;
   * the lease is returned (`open`, nobody holds it) and the generation stays — the cloud's claim raises it. Anything in
   * flight blocks it: the run waits for a person's reconciliation instead.
   */
  | { kind: 'hand_over'; generation: number; nowMs: number; at: string; unsettled: boolean }
  /** The holder ends its turn to wait for something outside it (`run_waits`): only while held, and never over an operation in flight or unknown. */
  | { kind: 'wait'; generation: number; nowMs: number; at: string; unsettled: boolean; code: string }
  /** What that turn waited for is there: only from that very wait — the same generation, stopped with the same `code`. */
  | { kind: 'waited'; generation: number; at: string; code: string }
  /** A person asked for the record's step anew (［AI に読ませる］): a run stopped with a failure goes back. */
  | { kind: 'asked_again'; at: string }
  /** A person said what an unknown operation did; `unsettled`: one is still unknown; `mayGoOn`: the subject lets it go on. */
  | { kind: 'reconciled'; at: string; unsettled: boolean; mayGoOn: boolean }
  /** The subject ended the run from outside its finish (a PC job's run past its conditions); `unknown`: an outside result is. */
  | { kind: 'ended'; at: string; code: string; unknown: boolean }
  /** A job's 「もう一度」 closes the previous run for good (the next claim makes a new one). */
  | { kind: 'closed'; at: string }
  /** The server's own run (a job's occurrence run on the server) finished in the transaction that opened it. */
  | { kind: 'server_done'; at: string }

export type AiRunNext<R> = { ok: true; move: AiRunMove<R> } | { ok: false; refused: AiRunRefusal }
/** A run after a move: its own fields kept, its state any of the table's (not the state it was narrowed to before). */
export type AiRunAfter<R> = Omit<R, AiRunPhaseKey> & AiRunPhase

const refused = <R>(why: AiRunRefusal): AiRunNext<R> => ({ ok: false, refused: why })
/** A row with its nested plain values copied (a move freezes its own copies, never the caller's objects). */
const copied = <T extends object>(row: T): T =>
  Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : v])) as T

/** The claim is held now: running, at this generation, and its lease not run out (server time). */
export function heldAt(run: AiRunPhase & { generation: number }, generation: number, nowMs: number): boolean {
  return run.state === 'running' && run.generation === generation && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) > nowMs
}

/** Someone holds it now (running with a live lease), whichever generation. */
export function claimedAt(run: AiRunPhase, nowMs: number): boolean {
  return run.state === 'running' && run.claimExpiresAt !== null && Date.parse(run.claimExpiresAt) > nowMs
}

/** The run stands where its turn of `generation` left it to wait (`wait`), with nothing done to it since. */
export function isWaiting(run: AiRunPhase & Pick<AiRunMoving, 'generation' | 'failureCode'>, generation: number, code: string): boolean {
  return run.state === 'waiting_person' && run.generation === generation && run.failureCode === code
}

/** Of a member's runs, the one held now in this conversation (a run waiting for a person is not: the person talking there is). */
export function claimedInConversation<R extends AiRunPhase & { conversationId: string | null }>(runs: readonly R[], conversationId: string | null | undefined, nowMs: number): R | null {
  return conversationId ? runs.find(r => r.conversationId === conversationId && claimedAt(r, nowMs)) ?? null : null
}

/** A new run (one per subject and step): claimed by `deviceId` until `expiresAt`, generation 1; the server's own run has no lease. */
export function startRun<R extends RunLike>(
  fields: Omit<R, AiRunPhaseKey | keyof AiRunMoving>, holder: { deviceId: string; expiresAt: string | null }, at: string,
): AiRunMove<R> {
  const row = {
    ...fields, state: 'running', deviceId: holder.deviceId, claimExpiresAt: holder.expiresAt, failureClass: null, retryAt: null, closedAt: null,
    generation: 1, attempts: 0, failureCode: null, updatedAt: at,
  } as unknown as R
  return makeMove(null, copied(row))
}

/** The one transition of a run: from its state and what happened, the row it becomes — or why it does not move. */
export function nextRun<R extends RunLike>(run: R, e: AiRunHappening): AiRunNext<AiRunAfter<R>> {
  const to = (after: AiRunPhase, more: Partial<AiRunMoving> & Partial<AiRunTake> = {}): AiRunNext<AiRunAfter<R>> =>
    ({ ok: true, move: makeMove({ generation: run.generation, state: run.state }, copied({ ...run, ...more, ...after, updatedAt: e.at }) as AiRunAfter<R>) })
  const givenBack = () => to({ state: 'open', deviceId: null, claimExpiresAt: null, failureClass: null, retryAt: null, closedAt: null }, { attempts: 0, failureCode: null })
  const reconcile = (code: string | null) => to({ state: 'waiting_reconcile', deviceId: null, claimExpiresAt: null, failureClass: 'unknown-result', retryAt: run.retryAt, closedAt: null }, { failureCode: code })

  // The run's state as the closed union (a switch over it names every state: the guardrail's exhaustive-switch rule).
  const phase: AiRunPhase = run
  switch (e.kind) {
    case 'claim': {
      const take = () => (e.unsettled
        // Taking it over: whatever the previous holder had in flight is unknown, and blocks resuming.
        ? reconcile('RESULT_UNKNOWN')
        : to({ state: 'running', deviceId: e.deviceId, claimExpiresAt: e.expiresAt, failureClass: run.failureClass, retryAt: null, closedAt: null },
          { ...e.take, generation: run.generation + 1 }))
      switch (phase.state) {
        case 'running': return claimedAt(phase, e.nowMs) && phase.deviceId !== e.deviceId ? refused('claimed') : take()
        case 'open': return take()
        case 'retry_later': return Date.parse(phase.retryAt) > e.nowMs ? refused('waiting') : take()
        case 'waiting_setup':
        case 'waiting_person': return refused('waiting')
        case 'waiting_reconcile': return refused('needs_reconcile')
        case 'done': return refused('done')
      }
      return unreachable(phase)
    }
    case 'renew':
      // A lease that ran out is not extended: meanwhile another step of the record may have claimed it.
      if (phase.state !== 'running' || !heldAt(run, e.generation, e.nowMs)) return refused('superseded')
      return to({ state: 'running', deviceId: phase.deviceId, claimExpiresAt: e.expiresAt, failureClass: run.failureClass, retryAt: null, closedAt: null })
    case 'finish': {
      // Only while the claim is held — its lease too, even when nobody claimed the run again (#1314).
      if (!heldAt(run, e.generation, e.nowMs)) return refused('superseded')
      // Whatever the app says, an outside result nobody knows blocks the run until a person reconciles it.
      if (e.unsettled) return reconcile(e.failure?.code ?? 'RESULT_UNKNOWN')
      const free = { deviceId: null, claimExpiresAt: null, closedAt: null } as const
      if (e.failure === null) return to({ state: 'done', deviceId: null, claimExpiresAt: null, failureClass: null, retryAt: null, closedAt: e.at }, { failureCode: null })
      const code = e.failure.code
      const cls = e.failure.class
      switch (cls) {
        case 'temporary': {
          const attempts = run.attempts + 1
          return attempts >= AI_RUN_TEMPORARY_LIMIT
            ? to({ ...free, state: 'waiting_person', failureClass: 'temporary', retryAt: null }, { attempts, failureCode: 'REPEATED_TEMPORARY' })
            : to({ ...free, state: 'retry_later', failureClass: 'temporary', retryAt: new Date(e.nowMs + retryDelayMs(attempts)).toISOString() }, { attempts, failureCode: code })
        }
        case 'permission': return to({ ...free, state: 'waiting_setup', failureClass: 'permission', retryAt: null }, { failureCode: code })
        case 'bad-input': return to({ ...free, state: 'waiting_person', failureClass: 'bad-input', retryAt: null }, { failureCode: code })
        case 'unknown-result': return to({ ...free, state: 'waiting_reconcile', failureClass: 'unknown-result', retryAt: null }, { failureCode: code })
      }
      return unreachable(cls)
    }
    case 'give_back':
      switch (phase.state) {
        case 'done': return refused('done')
        case 'open': return refused('unchanged')
        case 'running': if (claimedAt(phase, e.nowMs)) return refused('claimed')
        // falls through: a claim whose lease ran out is given back like a stopped run
        case 'retry_later':
        case 'waiting_setup':
        case 'waiting_person':
        case 'waiting_reconcile':
          return e.unsettled ? refused('needs_reconcile') : givenBack()
      }
      return unreachable(phase)
    case 'hand_over':
      if (!heldAt(run, e.generation, e.nowMs)) return refused('superseded')
      // The lease returned; the run's temporary failures still count (a hand-over is not a person's 「もう一度」).
      return e.unsettled ? reconcile('RESULT_UNKNOWN') : to({ state: 'open', deviceId: null, claimExpiresAt: null, failureClass: null, retryAt: null, closedAt: null })
    case 'wait':
      if (!heldAt(run, e.generation, e.nowMs)) return refused('superseded')
      if (e.unsettled) return refused('needs_reconcile')
      return to({ state: 'waiting_person', deviceId: null, claimExpiresAt: null, failureClass: 'bad-input', retryAt: null, closedAt: null }, { failureCode: e.code })
    case 'waited':
      return isWaiting(run, e.generation, e.code) ? givenBack() : refused('unchanged')
    case 'asked_again':
      switch (phase.state) {
        case 'waiting_person':
        case 'waiting_setup':
        case 'retry_later': return givenBack()
        case 'running':
        case 'open':
        case 'waiting_reconcile':
        case 'done': return refused('unchanged')
      }
      return unreachable(phase)
    case 'reconciled':
      switch (phase.state) {
        case 'waiting_reconcile':
          if (e.unsettled || !e.mayGoOn) return refused('unchanged')
          return to({ state: 'open', deviceId: null, claimExpiresAt: null, failureClass: null, retryAt: run.retryAt, closedAt: null }, { failureCode: null })
        case 'running':
        case 'open':
        case 'retry_later':
        case 'waiting_setup':
        case 'waiting_person':
        case 'done': return refused('unchanged')
      }
      return unreachable(phase)
    case 'ended':
      switch (phase.state) {
        case 'running':
        case 'open':
        case 'retry_later':
          // One whose outside result nobody knows waits for a person's reconciliation, as a finish would leave it.
          return e.unknown
            ? to({ state: 'waiting_reconcile', deviceId: null, claimExpiresAt: null, failureClass: 'unknown-result', retryAt: null, closedAt: null }, { failureCode: e.code })
            : to({ state: 'waiting_person', deviceId: null, claimExpiresAt: null, failureClass: 'bad-input', retryAt: null, closedAt: null }, { failureCode: e.code })
        case 'waiting_setup':
        case 'waiting_person':
        case 'waiting_reconcile':
        case 'done': return refused('unchanged')
      }
      return unreachable(phase)
    case 'closed':
      switch (phase.state) {
        case 'done': return refused('unchanged')
        case 'running':
        case 'open':
        case 'retry_later':
        case 'waiting_setup':
        case 'waiting_person':
        case 'waiting_reconcile':
          return to({ state: 'done', deviceId: null, claimExpiresAt: null, failureClass: run.failureClass, retryAt: null, closedAt: e.at })
      }
      return unreachable(phase)
    case 'server_done':
      switch (phase.state) {
        case 'running': return to({ state: 'done', deviceId: phase.deviceId, claimExpiresAt: null, failureClass: run.failureClass, retryAt: null, closedAt: e.at })
        case 'open':
        case 'retry_later':
        case 'waiting_setup':
        case 'waiting_person':
        case 'waiting_reconcile':
        case 'done': return refused('unchanged')
      }
      return unreachable(phase)
  }
  return unreachable(e)
}

/** After a switch that names every member: TS fails here when a member is added and not named. */
function unreachable(x: never): never {
  throw new Error(`ai run: not a state or happening this machine knows: ${JSON.stringify(x)}`)
}
