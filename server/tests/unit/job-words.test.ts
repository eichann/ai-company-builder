/**
 * The words of scheduled jobs (shared/core/job-words.ts, jobs.md "The screens"): every occurrence state
 * and outcome code the server can write has a plain sentence (a code added later without words would
 * reach a person's screen raw), and the sentences describe the trigger as it runs.
 */
import { describe, expect, it } from 'vitest'
import { JOB_OCCURRENCE_STATES, JOB_OUTCOME_CODES, JOB_PAUSE_REASONS, JOB_RETRY_BLOCKS, type JobTrigger } from '../../shared/core/jobs'
import { jobOccurrenceText, jobPausedText, jobPauseReasonText, jobRetryBlockText, jobTriggerText } from '../../shared/core/job-words'

describe('job words', () => {
  it('every occurrence state and outcome code has words, never the code itself', () => {
    for (const state of JOB_OCCURRENCE_STATES) expect(jobOccurrenceText(state, null).label).not.toBe(state)
    // A held occurrence's heading claims no cause (not accepted, another version approved, a pause…): the reason says it.
    expect(jobOccurrenceText('held', 'NOT_ACCEPTED').label).not.toContain('止め')
    for (const code of JOB_OUTCOME_CODES) {
      const why = jobOccurrenceText('held', code).why
      expect(why, code).toBeTruthy()
      expect(why).not.toContain(code)
    }
    for (const reason of JOB_PAUSE_REASONS) expect(jobPauseReasonText(reason)).not.toBe(jobPauseReasonText(null))
    // 「もう一度」 (B PR 5b): every reason it cannot be pressed has its own sentence.
    for (const why of JOB_RETRY_BLOCKS) expect(jobRetryBlockText(why), why).not.toBe(jobRetryBlockText('UNKNOWN'))
  })

  it('the trigger reads as it runs', () => {
    expect(jobTriggerText({ every: 'week', weekday: 'tue', at: '09:00', businessDaysBefore: 1 })).toBe('毎週火曜の1営業日前 09:00')
    expect(jobTriggerText({ every: 'day', at: '08:30', businessDaysOnly: true })).toBe('毎営業日 08:30')
    expect(jobTriggerText({ every: 'month', day: 'last', at: '17:00', ifHoliday: 'before' })).toBe('毎月末日 17:00（休みの日なら前の営業日）')
  })

  // B2 (2026-12-02): a pause never reads as "later": what came meanwhile is never run, also after resuming (jobs.md
  // "Paused / stopped"); a set watch speaks of meetings, by when they met the condition.
  it('a pause says what came meanwhile never runs afterwards', () => {
    const set = { kind: 'record_set' } as unknown as JobTrigger
    const record = { kind: 'record' } as unknown as JobTrigger
    const time = { every: 'day', at: '09:00', businessDaysOnly: true } as JobTrigger
    for (const t of [set, record, time, null]) expect(jobPausedText(t)).toContain('再開してもあとから動きません')
    expect(jobPausedText(set)).toContain('条件を満たした会議')
    expect(jobPausedText(time)).toContain('時刻を迎えた回')
  })
})
