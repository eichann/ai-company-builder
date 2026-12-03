/**
 * How an outside work ended, in words the owner reads (outside-works.md "The outcome counts"; design memo 2026-12-03
 * 「外から届いた仕事の結末の数」). Observed facts only — never a cause the records cannot prove (a run that existed is
 * not proof the AI started). The four outcomes are the part later lanes (scheduled jobs, plugin steps) may share; the
 * reasons are this lane's own. Pure: the server's rows are mapped to `OutsideWorkFacts` by the caller.
 */

/** The outcome, by its current state: a draft was left / a person has it / stopped with nothing to do / not yet. */
export const OUTSIDE_WORK_OUTCOMES = ['done', 'to_person', 'stopped', 'waiting'] as const
export type OutsideWorkOutcome = typeof OUTSIDE_WORK_OUTCOMES[number]

export const OUTSIDE_WORK_REASONS = {
  done: ['drafted'],
  /** Observed: never claimed by a PC before the wait / claimed, no draft in time / a run ended without one / the outside refused / not known / no record. */
  to_person: ['not_taken', 'no_draft_in_time', 'run_ended_without_draft', 'refused', 'result_unknown', 'no_reason'],
  /** Done on the outside's side or closed there (a declared stop code) / it kept changing. */
  stopped: ['handled_outside', 'kept_moving', 'no_reason'],
  waiting: ['open'],
} as const satisfies Record<OutsideWorkOutcome, readonly string[]>
export type OutsideWorkReason = typeof OUTSIDE_WORK_REASONS[OutsideWorkOutcome][number]

/** What is stored of one work (no body, no person). */
export interface OutsideWorkFacts {
  state: string
  stopCode: string | null
  /** A run of it was ever claimed by a PC. */
  claimed: boolean
}

/** The stop codes the core itself writes (outside-works.ts); any other code on a work a person has is the outside's refusal. */
const CORE_CODES = { waitOver: 'DRAFT_WAIT_OVER', timeLimit: 'TIME_LIMIT', aiLeft: 'AI_LEFT_IT', runStopped: 'AI_RUN_STOPPED', unknown: 'unknown-result', movedAgain: 'moved-again' } as const

/**
 * One work's outcome. `stopCodes` is its kind's declared `stale.stop` (a closed work kept its code, not its state: a
 * code declared there was a stop, any other code a person's work).
 */
export function outsideWorkOutcome(f: OutsideWorkFacts, stopCodes: readonly string[]): { outcome: OutsideWorkOutcome; reason: OutsideWorkReason } {
  if (f.state === 'open') return { outcome: 'waiting', reason: 'open' }
  if (f.state === 'drafted') return { outcome: 'done', reason: 'drafted' }
  const code = f.stopCode
  if (code === CORE_CODES.movedAgain) return { outcome: 'stopped', reason: 'kept_moving' }
  if (f.state === 'stopped' || (code !== null && stopCodes.includes(code))) return { outcome: 'stopped', reason: code === null ? 'no_reason' : 'handled_outside' }
  if (f.state !== 'needs_person' && f.state !== 'closed') return { outcome: 'stopped', reason: 'no_reason' }
  switch (code) {
    case null: return { outcome: 'to_person', reason: 'no_reason' }
    case CORE_CODES.waitOver: return { outcome: 'to_person', reason: f.claimed ? 'no_draft_in_time' : 'not_taken' }
    case CORE_CODES.timeLimit: return { outcome: 'to_person', reason: 'no_draft_in_time' }
    case CORE_CODES.aiLeft:
    case CORE_CODES.runStopped: return { outcome: 'to_person', reason: 'run_ended_without_draft' }
    case CORE_CODES.unknown: return { outcome: 'to_person', reason: 'result_unknown' }
    default: return { outcome: 'to_person', reason: 'refused' }
  }
}
