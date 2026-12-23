/**
 * 「手順ができました」's 送らない試し section (client/shared/browser-show/draft-trial.ts; design 12-23 §2).
 *
 * Guards: a result speaks only for the draft version it read (a changed draft says so, never the old outcome); a green
 * result is never more than it is (what a trial never tries is always said, and a write the person presses names its
 * headings); a result that did not pass says the admin will see it; the outcome's sentence is 事前テスト's own.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { DRAFT_TRIAL_WORDS as W, draftTrialSection } from '../shared/browser-show/draft-trial'
import { BROWSER_TRIAL_WORDS as TW, workTrialHeadline } from '../shared/browser-frame-writes'

const NOW = { draftId: 'bd_' + 'a'.repeat(32), draftVersion: 'sha256:' + '1'.repeat(64) }
const result = (r: Partial<Parameters<typeof draftTrialSection>[0] & object>) => ({
  draftId: NOW.draftId, draftVersion: NOW.draftVersion, outcome: 'would_permit' as const, code: null, card: null, ...r,
})

describe('the draft trial section of 「手順ができました」', () => {
  it('says nothing was tried when there is no result, or only one of another draft', () => {
    assert.deepEqual(draftTrialSection(null, NOW), { tone: 'none', lines: [W.none], next: null })
    assert.deepEqual(draftTrialSection(result({ draftId: 'bd_' + 'b'.repeat(32) }), NOW), { tone: 'none', lines: [W.none], next: null })
  })

  it('never shows the outcome of an older version: the draft changed since', () => {
    const s = draftTrialSection(result({ draftVersion: 'sha256:' + '2'.repeat(64) }), NOW)
    assert.deepEqual(s, { tone: 'none', lines: [W.changed], next: null })
  })

  it('a green result says what it is and what was never tried', () => {
    const s = draftTrialSection(result({}), NOW)
    assert.equal(s.tone, 'ok')
    assert.deepEqual(s.lines, [workTrialHeadline({ outcome: 'would_permit', code: null, card: null }), W.untried])
  })

  it('a write the person will press names the headings they will see (green is not "no press")', () => {
    const s = draftTrialSection(result({ card: ['件名', '金額'] }), NOW)
    assert.equal(s.tone, 'note')
    assert.ok(s.lines.includes(W.personChecks(['件名', '金額'])))
    assert.ok(s.lines.includes(W.untried))
  })

  it('a result that did not pass gives its reason and says the admin will see it', () => {
    for (const r of [result({ outcome: 'refused', code: 'BROWSER_TYPE_NOT_GRANTED' }), result({ outcome: 'stopped', code: 'need-login' }), result({ outcome: 'unknown', code: 'window-lost' })]) {
      const s = draftTrialSection(r, NOW)
      assert.equal(s.tone, 'stop')
      assert.equal(s.lines[0], workTrialHeadline(r))
      assert.ok(s.lines.includes(W.untried) && s.lines.includes(W.sentAnyway))
    }
  })
})

describe('what to do next after a trial that did not pass (workTrialNext: one rule for 事前テスト and the draft)', () => {
  const kind = (outcome: 'refused' | 'stopped' | 'unknown', code: string) => draftTrialSection(result({ outcome, code }), NOW).next?.kind
  it('the procedure is fixed by the AI; someone else\'s to change is said; a sign-in first; anything else is tried again', () => {
    for (const c of ['BROWSER_FRAME_MISMATCH', 'BROWSER_FRAME_USED_UP', 'BROWSER_PROMISE_BROKEN', 'BROWSER_PROMISE_CHECK_MISSING', 'BROWSER_PROMISE_REQUIRED']) assert.equal(kind('refused', c), 'fix', c)
    assert.equal(kind('stopped', 'no-write'), 'fix')
    for (const c of ['BROWSER_TYPE_NOT_GRANTED', 'BROWSER_NOT_ALLOWED', 'BROWSER_AI_STOPPED', 'BROWSER_SKILL_NOT_APPROVED', 'BROWSER_DEVICE_NOT_REGISTERED']) assert.equal(kind('refused', c), 'admin', c)
    assert.equal(kind('refused', 'BROWSER_WRITE_IN_DOUBT'), 'answer')
    assert.equal(kind('stopped', 'need-login'), 'login')
    // A page the example did not show: shown again (with that page), never "fix the steps" for a site's own move.
    assert.equal(kind('stopped', 'page-not-shown'), 'show')
    assert.equal(kind('refused', 'other-account'), 'account')
    for (const [o, c] of [['refused', 'BROWSER_SKILL_DRAFT_CHANGED'], ['refused', 'SOMETHING_NEW'], ['stopped', 'time'], ['stopped', 'ended'], ['unknown', 'window-lost']] as const) assert.equal(kind(o, c), 'retry', c)
    assert.equal(draftTrialSection(result({}), NOW).next, null)
  })
  it('every reason a trial can give is said in words, never its code', () => {
    for (const c of ['BROWSER_FRAME_MISMATCH', 'BROWSER_FRAME_USED_UP', 'BROWSER_WRITE_IN_DOUBT', 'BROWSER_PROMISE_BROKEN', 'BROWSER_PROMISE_CHECK_MISSING', 'BROWSER_PROMISE_REQUIRED',
      'BROWSER_TYPE_NOT_GRANTED', 'BROWSER_NOT_ALLOWED', 'BROWSER_AI_STOPPED', 'BROWSER_SKILL_CHANGED', 'BROWSER_SKILL_NOT_APPROVED', 'BROWSER_SKILL_DRAFT_CHANGED',
      'BROWSER_DEVICE_ELSEWHERE', 'BROWSER_DEVICE_NOT_REGISTERED', 'other-account']) {
      const h = workTrialHeadline({ outcome: 'refused', code: c, card: null })
      assert.ok(!h.includes(TW.refusedGeneral) && !/BROWSER_|[a-z]+-[a-z]+/.test(h), `${c}: ${h}`)
    }
    for (const c of ['need-login', 'no-write', 'time', 'expired', 'no-answer', 'superseded', 'page-not-shown']) {
      const h = workTrialHeadline({ outcome: 'stopped', code: c, card: null })
      assert.ok(!h.includes(TW.stoppedGeneral) && !/[a-z]+-[a-z]+/.test(h), `${c}: ${h}`)
    }
  })
})
