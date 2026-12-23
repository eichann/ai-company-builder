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
import { workTrialHeadline } from '../shared/browser-frame-writes'

const NOW = { draftId: 'bd_' + 'a'.repeat(32), draftVersion: 'sha256:' + '1'.repeat(64) }
const result = (r: Partial<Parameters<typeof draftTrialSection>[0] & object>) => ({
  draftId: NOW.draftId, draftVersion: NOW.draftVersion, outcome: 'would_permit' as const, code: null, card: null, ...r,
})

describe('the draft trial section of 「手順ができました」', () => {
  it('says nothing was tried when there is no result, or only one of another draft', () => {
    assert.deepEqual(draftTrialSection(null, NOW), { tone: 'none', lines: [W.none] })
    assert.deepEqual(draftTrialSection(result({ draftId: 'bd_' + 'b'.repeat(32) }), NOW), { tone: 'none', lines: [W.none] })
  })

  it('never shows the outcome of an older version: the draft changed since', () => {
    const s = draftTrialSection(result({ draftVersion: 'sha256:' + '2'.repeat(64) }), NOW)
    assert.deepEqual(s, { tone: 'none', lines: [W.changed] })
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
