/**
 * 事前テスト's result in words (client/shared/browser-frame-writes.ts `workTrialNext`, `workTrialHeadline`): what to do next
 * after a test that did not pass, and every reason said in words, never its code. Kept from the draft's trial section's tests
 * when that section went (owner 2026-12-23): the rule is the company Skill's 事前テスト card's.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_TRIAL_WORDS as TW, workTrialHeadline, workTrialNext } from '../shared/browser-frame-writes'

describe('what to do next after a test that did not pass (workTrialNext)', () => {
  const kind = (outcome: 'refused' | 'stopped' | 'unknown', code: string) => workTrialNext({ outcome, code })?.kind
  it('the procedure is fixed by the AI; someone else\'s to change is said; a sign-in first; anything else is tried again', () => {
    for (const c of ['BROWSER_FRAME_MISMATCH', 'BROWSER_FRAME_USED_UP', 'BROWSER_PROMISE_BROKEN', 'BROWSER_PROMISE_CHECK_MISSING', 'BROWSER_PROMISE_REQUIRED']) assert.equal(kind('refused', c), 'fix', c)
    assert.equal(kind('stopped', 'no-write'), 'fix')
    for (const c of ['BROWSER_TYPE_NOT_GRANTED', 'BROWSER_NOT_ALLOWED', 'BROWSER_AI_STOPPED', 'BROWSER_SKILL_NOT_APPROVED', 'BROWSER_DEVICE_NOT_REGISTERED']) assert.equal(kind('refused', c), 'admin', c)
    assert.equal(kind('refused', 'BROWSER_WRITE_IN_DOUBT'), 'answer')
    assert.equal(kind('stopped', 'need-login'), 'login')
    assert.equal(kind('refused', 'other-account'), 'account')
    assert.equal(kind('refused', 'account-unread'), 'look')
    for (const [o, c] of [['refused', 'SOMETHING_NEW'], ['stopped', 'time'], ['stopped', 'ended'], ['unknown', 'window-lost']] as const) assert.equal(kind(o, c), 'retry', c)
    assert.equal(workTrialNext({ outcome: 'would_permit', code: null }), null)
  })

  it('every reason a test can give is said in words, never its code', () => {
    for (const c of ['BROWSER_FRAME_MISMATCH', 'BROWSER_FRAME_USED_UP', 'BROWSER_WRITE_IN_DOUBT', 'BROWSER_PROMISE_BROKEN', 'BROWSER_PROMISE_CHECK_MISSING', 'BROWSER_PROMISE_REQUIRED',
      'BROWSER_TYPE_NOT_GRANTED', 'BROWSER_NOT_ALLOWED', 'BROWSER_AI_STOPPED', 'BROWSER_SKILL_CHANGED', 'BROWSER_SKILL_NOT_APPROVED',
      'BROWSER_DEVICE_ELSEWHERE', 'BROWSER_DEVICE_NOT_REGISTERED', 'other-account', 'account-unread']) {
      const h = workTrialHeadline({ outcome: 'refused', code: c, card: null })
      assert.ok(!h.includes(TW.refusedGeneral) && !/BROWSER_|[a-z]+-[a-z]+/.test(h), `${c}: ${h}`)
    }
    for (const c of ['need-login', 'no-write', 'time', 'expired', 'no-answer', 'superseded']) {
      const h = workTrialHeadline({ outcome: 'stopped', code: c, card: null })
      assert.ok(!h.includes(TW.stoppedGeneral) && !/[a-z]+-[a-z]+/.test(h), `${c}: ${h}`)
    }
  })
})
