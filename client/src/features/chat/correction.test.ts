// ［AI に直してもらう］ on a set's card: where it stands, whether the set may be sent, what is shown of what changed, and the
// member's words kept until it ended.
import test from 'node:test'
import assert from 'node:assert/strict'
import type { PreparedChange, PreparedSetView } from '../../../../shared/types/prepared-press'
import { CORRECTION_NOTHING_LINE, CORRECTION_STOPPED_LINE } from '../../../../shared/core/run-correction'
import { useAuthStore } from '../../stores/authStore'
import { allSaid, changedTextLines, changeRows } from './correctionChanges'
import { correctedButLacking, correctionAlerts, correctionLine, correctionStage, maySendCorrected } from './correctionStage'
import { basisSummary } from './approvalCard'
import { correctionFirstMessage } from '../../../shared/ai-turn-steps/correction'
import { askCorrection, correctionAsks, correctionClaimed, correctionEnded, correctionWaits, giveBackCorrections, type KeptAsk } from './correctionAsks'

const set = (over: Partial<PreparedSetView> = {}): PreparedSetView => ({ runId: 'run-b', step: 'p__s', readiness: 'ready', hash: 'h', slots: [], ...over })
const correcting = (working: boolean, readiness: PreparedSetView['readiness'] = 'preparing') => set({ readiness, correction: { of: 'run-a', working, changes: [], others: [], left: ['途中で止めました'] } })
const ask = (state: KeptAsk['state'], of = 'run-a', said?: string): KeptAsk => ({ of, correction: null, step: 'p__s', title: 't', words: '金額を直して', at: 1, state, ...(said ? { said } : {}) })

void test('a set is sent only while no correction of it waits, runs or was left halfway', () => {
  const stages = [
    correctionStage(set(), []), correctionStage(set(), [ask('waiting', 'run-b')]), correctionStage(set(), [ask('started', 'run-b')]),
    correctionStage(correcting(true), []), correctionStage(correcting(false), []), correctionStage(correcting(false, 'stopped'), []), correctionStage(correcting(false, 'ready'), []),
  ]
  assert.deepEqual(stages.map(s => s.name), ['none', 'waiting', 'working', 'working', 'halted', 'halted', 'none'])
  assert.deepEqual(stages.map(maySendCorrected), [true, false, false, false, false, false, true])
})

void test('at work on another PC is not 「途中で止まっています」; one left halfway goes on as the same correction, with the words given back', () => {
  assert.equal(correctionStage(correcting(true), [ask('refused')]).name, 'working')
  const halted = correctionStage(correcting(false), [ask('refused')])
  assert.deepEqual([halted.of, halted.run, halted.words], ['run-a', 'run-b', '金額を直して'])
  // Ended: corrected again as the set it is now, never the one before it.
  const ended = correctionStage(correcting(false, 'ready'), [])
  assert.deepEqual([ended.of, ended.run], ['run-b', null])
  assert.equal(correctionStage(set({ step: undefined }), []).of, null)
})

void test('what is not corrected and why it did not start stay in sight', () => {
  const ended = correcting(false, 'ready')
  assert.deepEqual(correctionAlerts(ended, { stage: correctionStage(ended, []), stopError: null }), ['直っていない所：途中で止めました'])
  const stopped = set({ correction: { of: 'run-a', working: false, changes: [], others: [], left: [CORRECTION_STOPPED_LINE] } })
  assert.deepEqual(correctionAlerts(stopped, { stage: correctionStage(stopped, []), stopError: null }), [CORRECTION_STOPPED_LINE])
  // Stopped, or over with nothing changed, it is never 「直しました」.
  assert.deepEqual([stopped, set({ correction: { of: 'run-a', changes: [], others: [], left: [CORRECTION_NOTHING_LINE] } })].map(s => correctionLine(s, correctionStage(s, []))), ['途中で止めた内容です。確かめてください', '直しが終わりました。内容を確かめてください'])
  assert.deepEqual(correctionAlerts(set(), { stage: correctionStage(set(), [ask('refused', 'run-b', 'いま送っています')]), stopError: 'x' }), ['いま送っています', 'x'])
  assert.equal(correctionLine(set(), correctionStage(set(), [])), null)
  // At work here: what the AI does now, in the line and not among what needs attention.
  const working = correctionStage(set(), [ask('started', 'run-b')], null, 'メールを書いています')
  assert.deepEqual([correctionLine(set(), working), correctionAlerts(set(), { stage: working, stopError: null })], ['AI が直しています：メールを書いています', []])
  assert.equal(correctionLine(set(), correctionStage(set(), [ask('waiting', 'run-b')], 'Claude を選んでください')), 'Claude を選んでください')
})

const change = (label: string, before: string | null, after: string | null, kind: 'mail' | 'operation' = 'mail'): PreparedChange => ({ slot: 's', kind, label, before, after })

void test('whom, amounts and dates first, a mail\'s text last and only its lines that differ, in the text\'s order', () => {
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

void test('nothing that changed goes unsaid: a moved line, a line taken out, a difference nobody can see', () => {
  assert.deepEqual(changedTextLines('a\nb\nc', 'b\nc\na'), [{ before: 'a', after: null }, { before: null, after: 'a' }])
  assert.deepEqual(changedTextLines('a\nb', 'a'), [{ before: 'b', after: null }])
  assert.deepEqual(changeRows([change('本文', 'a\nb', 'a\n\nb ')]).map(r => r.after), ['空白や改行だけが変わりました'])
  assert.deepEqual(changeRows([change('本文', 'a', null)]), [{ slot: 's', label: '本文', before: 'a', after: null, weight: 'words' }])
})

void test('an amount is the largest, a subject, a text and a reason only read', () => {
  const rows = changeRows([change('金額', '1,500,000円', '1,200,000円', 'operation'), change('件名', '150万円の件', '120万円の件'), change('理由', null, '金額の直し', 'operation'), change('開始日', '1/4', '1/11', 'operation'), change('見積', '150万円', '120万円', 'operation')])
  assert.deepEqual(Object.fromEntries(rows.map(r => [r.label, r.weight])), { 金額: 'amount', 件名: 'words', 理由: 'words', 開始日: 'value', 見積: 'amount' })
})

void test('a row starts folded only when every change of it is said above; anything unsure leaves it open', () => {
  const amount = [change('金額', '1', '2', 'operation')]
  const now = { target: 'deal-1', more: false }
  assert.equal(allSaid(amount, now, 'deal-1'), true)
  assert.equal(allSaid([change('本文', 'a\nb', 'a\nc')], now, 'deal-1'), true)
  // Nothing said of it, another record, not known what it was about, files or unread content, a text whose change shows nowhere.
  assert.deepEqual([
    allSaid([], now, 'deal-1'), allSaid(amount, now, 'deal-2'), allSaid(amount, now, undefined), allSaid(amount, { ...now, more: true }, 'deal-1'), allSaid([change('本文', 'a\nb', 'a\n\nb ')], now, 'deal-1'),
  ], [false, false, false, false, false])
})

void test('what each thing was about outlives the words, and going on with one left halfway keeps the first', () => {
  const co = 'co-targets'
  askCorrection(co, { of: 'run-a', correction: null, step: 'p__s', title: 't', words: 'w', targets: { amount: 'deal-1' } }, 1)
  correctionEnded(co, 'fix:run-a', 1, false)
  askCorrection(co, { of: 'run-a', correction: 'run-b', step: 'p__s', title: 't', words: 'w' }, 2)
  correctionEnded(co, 'fix:run-a', 2, true)
  assert.deepEqual(correctionAsks(co).map(a => [a.state, a.words, a.targets]), [['over', '', { amount: 'deal-1' }]])
})

void test('the words are kept until the correction ended; only a claim that was refused stops the wait', () => {
  const co = 'co-words'
  const now = () => correctionAsks(co)[0]
  askCorrection(co, { of: 'run-a', correction: null, step: 'p__s', title: 't', words: 'w' }, 1)
  correctionClaimed(co, 'fix:run-a', 1, { claimed: false, reason: 'unavailable' })
  // Why the try did not start is said (unless the runner has a reason of its own), never 「ほかの作業が終わったら」.
  assert.equal(now().state, 'waiting')
  const waiting = (runner: string | null = null) => correctionLine(set({ runId: 'run-a' }), correctionStage(set({ runId: 'run-a' }), [now()], runner)) ?? ''
  assert.match(waiting(), /^サーバーにつながらない/)
  assert.equal(waiting('Claude を選んでください'), 'Claude を選んでください')
  correctionClaimed(co, 'fix:run-a', 1, { claimed: false, reason: 'not-allowed' })
  assert.match(waiting(), /^いまは AI を使えない/)
  correctionClaimed(co, 'fix:run-a', 1, { claimed: false, reason: 'taken', said: 'だめでした' })
  assert.deepEqual([now().state, now().said, now().words], ['refused', 'だめでした', 'w'])
  askCorrection(co, { of: 'run-a', correction: 'run-b', step: 'p__s', title: 't', words: 'w2' }, 2)
  // What comes back late of the first press touches nothing of the second.
  correctionClaimed(co, 'fix:run-a', 1, { claimed: false, reason: 'taken' })
  correctionEnded(co, 'fix:run-a', 1, true)
  assert.deepEqual([now().state, now().words], ['waiting', 'w2'])
  assert.equal(correctionAsks(co).length, 1)
  correctionClaimed(co, 'fix:run-a', 2, { claimed: true, version: 1, message: 'm' })
  assert.equal(now().state, 'started')
  correctionEnded(co, 'fix:run-a', 2, false)
  assert.deepEqual([now().state, now().words], ['refused', 'w2'])
  correctionEnded(co, 'deal-1', 2, true)
  assert.equal(correctionAsks(co).length, 1)
  correctionEnded(co, 'fix:run-a', 2, true)
  assert.deepEqual(correctionAsks(co), [])
})

void test('the app opened again: what had started runs nowhere, what was asked long ago is not started unasked; their words stay', () => {
  const H = 60 * 60_000
  const stored = [{ ...ask('started', 'run-1'), at: 99 * H }, { ...ask('waiting', 'run-2'), at: 99 * H }, { ...ask('waiting', 'run-3'), at: 80 * H }]
  const g = globalThis as { localStorage?: unknown }
  const had = g.localStorage
  g.localStorage = { getItem: () => JSON.stringify(stored) }
  try { assert.deepEqual(correctionAsks('co-reopened', 100 * H).map(a => [a.of, a.state, a.words]), [['run-1', 'refused', '金額を直して'], ['run-2', 'waiting', '金額を直して'], ['run-3', 'refused', '金額を直して']]) }
  finally { g.localStorage = had }
})

void test('one with nobody at it any more is given back: words kept when left halfway, gone when it had ended; a waiting one is left alone', async () => {
  const co = 'co-gone'
  for (const of of ['run-1', 'run-2', 'run-3']) askCorrection(co, { of, correction: null, step: 'p__s', title: 't', words: of }, 1)
  for (const of of ['run-1', 'run-2']) correctionClaimed(co, `fix:${of}`, 1, { claimed: true, version: 1, message: 'm' }, 'conv-1')
  const asked: string[] = []
  await giveBackCorrections(co, async key => { asked.push(key); return { outcome: key === 'fix:run-2' ? 'done' : 'put-back' } })
  assert.deepEqual(asked.sort(), ['fix:run-1', 'fix:run-2'])
  assert.deepEqual(correctionAsks(co).map(a => [a.of, a.state]).sort(), [['run-1', 'refused'], ['run-3', 'waiting']])
})

void test('only the press that still waits is started: not one stopped, nor one asked again since', () => {
  const co = 'co-press'
  askCorrection(co, { of: 'run-1', correction: null, step: 'p__s', title: 't', words: 'a' }, 1)
  assert.equal(correctionWaits(co, 'fix:run-1', 1), true)
  askCorrection(co, { of: 'run-1', correction: null, step: 'p__s', title: 't', words: 'b' }, 2)
  assert.deepEqual([correctionWaits(co, 'fix:run-1', 1), correctionWaits(co, 'fix:run-1', 2)], [false, true])
  correctionEnded(co, 'fix:run-1', 2, true)
  assert.equal(correctionWaits(co, 'fix:run-1', 2), false)
})

void test('another member signed in on this PC reads none of the words', () => {
  const co = 'co-shared'
  useAuthStore.setState({ user: { id: 'u-1' } as never })
  askCorrection(co, { of: 'run-1', correction: null, step: 'p__s', title: 't', words: 'a' }, 1)
  useAuthStore.setState({ user: { id: 'u-2' } as never })
  assert.deepEqual(correctionAsks(co), [])
  useAuthStore.setState({ user: { id: 'u-1' } as never })
  assert.equal(correctionAsks(co).length, 1)
  useAuthStore.setState({ user: null })
})

void test('what the member unticked outlives the words: kept when the correction ended or was stopped, and never read as an ask', () => {
  const co = 'co-left'
  askCorrection(co, { of: 'run-a', correction: null, step: 'p__s', title: 't', words: 'w', left: ['task-1'] }, 1)
  correctionClaimed(co, 'fix:run-a', 1, { claimed: true, version: 1, message: 'm' })
  correctionEnded(co, 'fix:run-a', 1, true)
  const [kept] = correctionAsks(co)
  assert.deepEqual([kept.left, kept.words, kept.title], [['task-1'], '', ''])
  assert.equal(maySendCorrected(correctionStage(set({ runId: 'run-a' }), [kept])), true)
  assert.equal(correctionStage(correcting(false), [kept]).name, 'halted')
})

void test('a result that does not fit what is sent is said and corrected again; one partly sent, or never corrected, is not', () => {
  const slot = (state: PreparedSetView['slots'][number]['state']) => ({ slot: 's', kind: 'mail' as const, id: 'm', hash: 'h', state })
  const c = { of: 'run-a', working: false, changes: [], others: [], left: [] }
  const lacking = set({ readiness: 'incomplete', correction: c, slots: [slot('ready')] })
  assert.equal(correctionLine(lacking, correctionStage(lacking, [])), '直しましたが、送る形にそろいませんでした。このままでは送れません')
  assert.deepEqual([
    lacking, set({ readiness: 'incomplete', slots: [slot('ready')] }), set({ readiness: 'incomplete', correction: c, slots: [slot('sent'), slot('ready')] }), set({ correction: c, slots: [slot('ready')] }),
  ].map(correctedButLacking), [true, false, false, false])
})

void test('a corrected request rests on the member\'s correction, never on the words of before it', () => {
  const view = { basis: { meetingId: 'm', meetingTitle: null, quote: '150万円で進めます' }, materials: [] }
  assert.equal(basisSummary(view), '根拠：『150万円で進めます』')
  assert.equal(basisSummary(view, true), '根拠：あなたの直し（直す前の議事録の言葉もあります）')
  assert.equal(basisSummary({ ...view, basis: { ...view.basis, quote: null } }, true), '根拠：あなたの直し')
})

void test('the AI is told not to copy the member\'s words where others read them', () => {
  const said = correctionFirstMessage({ label: 'l', words: 'w', recordId: 'r', version: 1, items: [], procedure: 'p', step: 'p__s', deliverableFolder: 'f' })
  assert.match(said, /理由（note）・メール・記録に書き写さないで/)
})
