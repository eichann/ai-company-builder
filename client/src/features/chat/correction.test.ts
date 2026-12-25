// ［AI に直してもらう］ on a set's card: where it stands, whether the set may be sent, what is shown of what changed, and the
// member's words kept until it ended.
import test from 'node:test'
import assert from 'node:assert/strict'
import type { PreparedChange, PreparedSetView } from '../../../../shared/types/prepared-press'
import { changedTextLines, changeRows } from './correctionChanges'
import { correctionAlerts, correctionLine, correctionStage, maySendCorrected } from './correctionStage'
import { askCorrection, correctionAsks, correctionClaimed, correctionEnded, type KeptAsk } from './correctionAsks'

const set = (over: Partial<PreparedSetView> = {}): PreparedSetView => ({ runId: 'run-b', step: 'p__s', readiness: 'ready', hash: 'h', slots: [], ...over })
const correcting = (working: boolean, readiness: PreparedSetView['readiness'] = 'preparing') => set({ readiness, correction: { of: 'run-a', working, changes: [], others: [], left: ['途中で止めました'] } })
const ask = (state: KeptAsk['state'], of = 'run-a', said?: string): KeptAsk => ({ of, correction: null, step: 'p__s', title: 't', words: '金額を直して', at: 1, state, ...(said ? { said } : {}) })

test('a set is sent only while no correction of it waits, runs or was left halfway', () => {
  const stages = [
    correctionStage(set(), []), correctionStage(set(), [ask('waiting', 'run-b')]), correctionStage(set(), [ask('started', 'run-b')]),
    correctionStage(correcting(true), []), correctionStage(correcting(false), []), correctionStage(correcting(false, 'stopped'), []), correctionStage(correcting(false, 'ready'), []),
  ]
  assert.deepEqual(stages.map(s => s.name), ['none', 'waiting', 'working', 'working', 'halted', 'halted', 'none'])
  assert.deepEqual(stages.map(maySendCorrected), [true, false, false, false, false, false, true])
})

test('at work on another PC is not 「途中で止まっています」; one left halfway goes on as the same correction, with the words given back', () => {
  assert.equal(correctionStage(correcting(true), [ask('refused')]).name, 'working')
  const halted = correctionStage(correcting(false), [ask('refused')])
  assert.deepEqual([halted.of, halted.run, halted.words], ['run-a', 'run-b', '金額を直して'])
  // Ended: corrected again as the set it is now, never the one before it.
  const ended = correctionStage(correcting(false, 'ready'), [])
  assert.deepEqual([ended.of, ended.run], ['run-b', null])
  assert.equal(correctionStage(set({ step: undefined }), []).of, null)
})

test('what is not corrected and why it did not start stay in sight', () => {
  const ended = correcting(false, 'ready')
  assert.deepEqual(correctionAlerts(ended, { stage: correctionStage(ended, []), stopError: null }), ['直っていない所：途中で止めました'])
  assert.deepEqual(correctionAlerts(set(), { stage: correctionStage(set(), [ask('refused', 'run-b', 'いま送っています')]), stopError: 'x' }), ['いま送っています', 'x'])
  assert.equal(correctionLine(set(), correctionStage(set(), [])), null)
  assert.equal(correctionLine(set(), correctionStage(set(), [ask('waiting', 'run-b')], 'Claude を選んでください')), 'Claude を選んでください')
})

const change = (label: string, before: string | null, after: string | null, kind: 'mail' | 'operation' = 'mail'): PreparedChange => ({ slot: 's', kind, label, before, after })

test('whom, amounts and dates first, a mail\'s text last and only its lines that differ, in the text\'s order', () => {
  const body = ['架空製作所 様', '', '金額は 150 万円です。', '開始は 1/4 です。', 'よろしくお願いします。'].join('\n')
  const rows = changeRows([
    change('本文', body, body.replace('150', '120').replace('よろしくお願いします。', '資料を付けます。\nよろしくお願いします。')),
    change('件名', 'お礼', '御礼'), change('開始日', '2027-01-04', '2027-01-11', 'operation'), change('金額', '1500000', '1200000', 'operation'), change('宛先', null, '佐藤（a@example.com）'),
  ])
  assert.deepEqual(rows.map(r => [r.label, r.before, r.after]), [
    ['宛先', null, '佐藤（a@example.com）'], ['金額', '1500000', '1200000'], ['開始日', '2027-01-04', '2027-01-11'], ['件名', 'お礼', '御礼'],
    ['本文', '金額は 150 万円です。', '金額は 120 万円です。'], ['本文', null, '資料を付けます。'],
  ])
})

test('nothing that changed goes unsaid: a moved line, a line taken out, a difference nobody can see', () => {
  assert.deepEqual(changedTextLines('a\nb\nc', 'b\nc\na'), [{ before: 'a', after: null }, { before: null, after: 'a' }])
  assert.deepEqual(changedTextLines('a\nb', 'a'), [{ before: 'b', after: null }])
  assert.deepEqual(changeRows([change('本文', 'a\nb', 'a\n\nb ')]).map(r => r.after), ['空白や改行だけが変わりました'])
  assert.deepEqual(changeRows([change('本文', 'a', null)]), [{ label: '本文', before: 'a', after: null }])
})

test('the words are kept until the correction ended; only a claim that was refused stops the wait', () => {
  const co = 'co-words'
  const now = () => correctionAsks(co)[0]
  askCorrection(co, { of: 'run-a', correction: null, step: 'p__s', title: 't', words: 'w' })
  correctionClaimed(co, 'fix:run-a', { claimed: false, reason: 'unavailable' })
  assert.equal(now().state, 'waiting')
  correctionClaimed(co, 'fix:run-a', { claimed: false, reason: 'taken', said: 'だめでした' })
  assert.deepEqual([now().state, now().said, now().words], ['refused', 'だめでした', 'w'])
  askCorrection(co, { of: 'run-a', correction: 'run-b', step: 'p__s', title: 't', words: 'w2' })
  assert.equal(correctionAsks(co).length, 1)
  correctionClaimed(co, 'fix:run-a', { claimed: true, version: 1, message: 'm' })
  assert.equal(now().state, 'started')
  correctionEnded(co, 'fix:run-a', false)
  assert.deepEqual([now().state, now().words], ['refused', 'w2'])
  correctionEnded(co, 'deal-1', true)
  assert.equal(correctionAsks(co).length, 1)
  correctionEnded(co, 'fix:run-a', true)
  assert.deepEqual(correctionAsks(co), [])
})
