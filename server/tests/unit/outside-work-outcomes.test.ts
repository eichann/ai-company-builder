/**
 * How an outside work ended, in observed words (shared/core/outside-work-outcomes.ts; outside-works.md "The outcome
 * counts"): never a cause the records cannot prove, never every unknown code as the outside's refusal.
 */
import { describe, expect, it } from 'vitest'
import { outsideWorkOutcome } from '../../../shared/core/outside-work-outcomes'

const STOPS = ['INQUIRY_REPLIED', 'INQUIRY_CLOSED']
const of = (state: string, stopCode: string | null, claimed = false) => outsideWorkOutcome({ state, stopCode, claimed }, STOPS)

describe('outsideWorkOutcome', () => {
  it('reads the current state first: open is waiting, drafted is done', () => {
    expect(of('open', null)).toEqual({ outcome: 'waiting', reason: 'open' })
    expect(of('drafted', null)).toEqual({ outcome: 'done', reason: 'drafted' })
  })

  it("the draft's wait: never taken by a PC, or taken without a draft in time — told apart only by whether a run was claimed", () => {
    expect(of('needs_person', 'DRAFT_WAIT_OVER')).toEqual({ outcome: 'to_person', reason: 'not_taken' })
    expect(of('needs_person', 'DRAFT_WAIT_OVER', true)).toEqual({ outcome: 'to_person', reason: 'no_draft_in_time' })
    expect(of('needs_person', 'TIME_LIMIT', true)).toEqual({ outcome: 'to_person', reason: 'no_draft_in_time' })
    expect(of('needs_person', 'AI_LEFT_IT', true)).toEqual({ outcome: 'to_person', reason: 'run_ended_without_draft' })
    expect(of('needs_person', 'AI_RUN_STOPPED', true)).toEqual({ outcome: 'to_person', reason: 'run_ended_without_draft' })
    expect(of('needs_person', 'unknown-result', true)).toEqual({ outcome: 'to_person', reason: 'result_unknown' })
    expect(of('needs_person', 'INVALID_INPUT', true)).toEqual({ outcome: 'to_person', reason: 'refused' })
  })

  it('a stop is the declared stop codes or a subject that kept moving; a closed work keeps its code, not its state', () => {
    expect(of('stopped', 'INQUIRY_REPLIED')).toEqual({ outcome: 'stopped', reason: 'handled_outside' })
    expect(of('stopped', 'moved-again')).toEqual({ outcome: 'stopped', reason: 'kept_moving' })
    expect(of('closed', 'INQUIRY_CLOSED')).toEqual({ outcome: 'stopped', reason: 'handled_outside' })
    expect(of('closed', 'moved-again')).toEqual({ outcome: 'stopped', reason: 'kept_moving' })
    expect(of('closed', 'DRAFT_WAIT_OVER')).toEqual({ outcome: 'to_person', reason: 'not_taken' })
    expect(of('closed', 'INVALID_INPUT', true)).toEqual({ outcome: 'to_person', reason: 'refused' })
  })

  it('no record of why is said so, never counted as a refusal', () => {
    // An owner / admin closed an open work: no code.
    expect(of('closed', null)).toEqual({ outcome: 'to_person', reason: 'no_reason' })
    expect(of('needs_person', null)).toEqual({ outcome: 'to_person', reason: 'no_reason' })
    expect(of('stopped', null)).toEqual({ outcome: 'stopped', reason: 'no_reason' })
    // A state this build does not know (shown as stopped elsewhere).
    expect(of('archived', 'X')).toEqual({ outcome: 'stopped', reason: 'no_reason' })
  })

  it('a closed work counts by the state it was closed from, whatever the plugin declares now or whether it runs', () => {
    const closed = (closedFrom: string, stopCode: string | null, stops: readonly string[] | null) => outsideWorkOutcome({ state: 'closed', stopCode, claimed: true, closedFrom }, stops)
    // Stopped on the outside's side, then the plugin was turned off (its declaration not known now): still a stop.
    expect(closed('stopped', 'INQUIRY_REPLIED', null)).toEqual({ outcome: 'stopped', reason: 'handled_outside' })
    expect(closed('stopped', 'INQUIRY_REPLIED', [])).toEqual({ outcome: 'stopped', reason: 'handled_outside' })
    expect(closed('needs_person', 'INVALID_INPUT', null)).toEqual({ outcome: 'to_person', reason: 'refused' })
    expect(closed('needs_person', 'DRAFT_WAIT_OVER', null)).toEqual({ outcome: 'to_person', reason: 'no_draft_in_time' })
    // An open work an owner / admin closed: a person has it, no reason.
    expect(closed('open', null, STOPS)).toEqual({ outcome: 'to_person', reason: 'no_reason' })
    // Closed before the state was kept, the declaration not known: no reason, never a refusal.
    expect(outsideWorkOutcome({ state: 'closed', stopCode: 'INQUIRY_REPLIED', claimed: false, closedFrom: null }, null)).toEqual({ outcome: 'to_person', reason: 'no_reason' })
  })
})
