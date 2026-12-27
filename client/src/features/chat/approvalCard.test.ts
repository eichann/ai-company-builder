// The approval card's words and decisions (owner decision 2026-11-28, 12番 案A): the folded basis row shows the quote's
// first words, the line beside the buttons says what is missing, and only a press that finished the request moves a list on.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { answerHint, basisSummary, changeAlerts, foldsRest, hasDetails, hiddenText, longTexts, longTextStart, mainChange, pressFinished, quotePeek, QUOTE_PEEK_MAX } from './approvalCard'

test('the folded basis row shows the quote\'s first line, cut where it is long and marked when more follows', () => {
  assert.equal(quotePeek('受講者を 40 名から 60 名に増やしたい'), '受講者を 40 名から 60 名に増やしたい')
  assert.equal(quotePeek('受講者を増やしたい\n予算は来週決める'), '受講者を増やしたい…')
  assert.equal(quotePeek('\n  最初の行  \n'), '最初の行')
  const long = 'あ'.repeat(QUOTE_PEEK_MAX + 5)
  assert.equal(quotePeek(long), `${'あ'.repeat(QUOTE_PEEK_MAX)}…`)
  // Cut by characters, never in the middle of one (an emoji is two UTF-16 units).
  assert.equal(quotePeek('😀'.repeat(QUOTE_PEEK_MAX + 1)), `${'😀'.repeat(QUOTE_PEEK_MAX)}…`)
})

test('the basis row: the quote first, else the materials; nothing to unfold → null', () => {
  const material = { kind: 'meeting' as const, recordId: 'meeting-000001', title: '11/5 商談', version: null }
  const basis = (quote: string | null) => ({ meetingId: null, meetingTitle: null, quote })
  assert.equal(basisSummary({ basis: basis('受講者を 40 名から'), materials: [] }), '根拠：『受講者を 40 名から』')
  assert.equal(basisSummary({ basis: basis('受講者を 40 名から'), materials: [material, material] }), '根拠：『受講者を 40 名から』（材料 2）')
  assert.equal(basisSummary({ basis: basis(null), materials: [material] }), '根拠：材料 1')
  assert.equal(basisSummary({ basis: basis('  '), materials: [] }), null)
})

test('the line beside the buttons: choose first, then the reason, then nothing', () => {
  assert.equal(answerHint({ mustChoose: true, reasonEmpty: true }), '先に「同じかどうか」を選ぶと承認できます')
  assert.equal(answerHint({ mustChoose: false, reasonEmpty: true }), '理由を書くと押せます')
  assert.equal(answerHint({ mustChoose: false, reasonEmpty: false }), null)
})

test('a press finished the request only in the state it meant: a failed or stale write stays on the card', () => {
  assert.equal(pressFinished('approve', 'approved'), true)
  assert.equal(pressFinished('approve', 'failed'), false)
  assert.equal(pressFinished('approve', 'stale'), false)
  assert.equal(pressFinished('approve', 'pending'), false)
  assert.equal(pressFinished('send-back', 'sent_back'), true)
  assert.equal(pressFinished('withdraw', 'withdrawn'), true)
  assert.equal(pressFinished('same-as', 'withdrawn'), true)
  assert.equal(pressFinished('same-as', 'pending'), false)
})

// What the card puts on top (承認疲れを減らす, owner 2026-12-23): the marked changes in the core's order, the rest folded;
// nothing folds when nothing is marked (an older server): every change shows as before.
void test('the marked changes go on top in the core\'s order, the others fold; with none marked nothing folds', async () => {
  const { glanceSplit, changeShown } = await import('./approvalCard')
  const row = (field: string, mark?: 'rule' | 'money' | 'state' | 'link' | null) =>
    ({ field, label: field, before: 1, after: 2, beforeShown: '1', afterShown: '2', changePercent: null, mark })
  const rows = [row('note'), row('links.customer', 'link'), row('state', 'state'), row('amount', 'money'), row('discount', 'rule'), row('memo', null)]
  const split = glanceSplit(rows, true)
  assert.deepEqual(split.top.map(c => c.field), ['discount', 'amount', 'state', 'links.customer'])
  assert.deepEqual(split.rest.map(c => c.field), ['note', 'memo'])
  const old = glanceSplit([row('b'), row('a')], true)
  assert.deepEqual([old.top.map(c => c.field), old.rest], [['b', 'a'], []])
  // A write to an outside system: money first, nothing folds.
  const outside = glanceSplit([row('to'), row('amount', 'money')], false)
  assert.deepEqual([outside.top.map(c => c.field), outside.rest], [['amount', 'to'], []])
  // A state the type names nowhere: the app's own word, never its machine name; a named one stays as the server said.
  const { STATE_UNNAMED } = await import('../../../../shared/types/approvals')
  const state = { field: 'state', label: '状態', before: 'open', after: 'zz_unknown', beforeShown: STATE_UNNAMED, afterShown: STATE_UNNAMED, changePercent: null, mark: 'state' as const }
  assert.deepEqual(changeShown(state), { before: '進めている', after: STATE_UNNAMED })
  assert.deepEqual(changeShown({ ...state, beforeShown: '商談中' }).before, '商談中')
})

void test('a request whose rule was written otherwise since cannot be approved from the card; the note says what each can do', async () => {
  const { approvable, answerHint, rulesChangedText } = await import('./approvalCard')
  const glance = { reasons: [], rulesChanged: true, steady: [] }
  assert.equal(approvable({ state: 'pending', glance }), false)
  assert.equal(approvable({ state: 'pending', glance: { ...glance, rulesChanged: false } }), true)
  assert.equal(approvable({ state: 'pending', glance: undefined }), true)
  assert.match(answerHint({ mustChoose: false, reasonEmpty: false, rulesChanged: true }) ?? '', /承認できません/)
  assert.match(rulesChangedText(true), /もう一度お願いしてください/)
  assert.match(rulesChangedText(false), /お願いした人に/)
})

test('a card without its content says why, and names only what its viewer can do on it', () => {
  const v = { contentHidden: true as const, state: 'pending' as const, viewerMayApprove: true, viewerIsRequester: false }
  const why = '対象の記録を今は読めないため、中身を出していません。'
  assert.equal(hiddenText({ ...v, contentHidden: undefined }), null)
  assert.equal(hiddenText(v), `${why}差し戻しはできます。`)
  assert.equal(hiddenText({ ...v, recordGone: true }), '対象の記録が消されたため、中身を出していません。差し戻しはできます。')
  assert.equal(hiddenText({ ...v, viewerMayApprove: false, viewerIsRequester: true }), `${why}取り下げはできます。`)
  assert.equal(hiddenText({ ...v, state: 'sent_back', viewerMayApprove: false, viewerIsRequester: true }), `${why}取り下げはできます。`)
  // Asked by and of the same person: the card offers no 取り下げ then; decided: nothing to press.
  assert.equal(hiddenText({ ...v, viewerIsRequester: true }), why)
  assert.equal(hiddenText({ ...v, state: 'approved', viewerMayApprove: false }), why)
})

test('an OK asked for an ACB action folds the unmarked changes; a write outside that also gives a rule\'s OK keeps them all in sight', () => {
  const glance = { reasons: ['確度を A にするには OK が要ります'], rulesChanged: false, steady: [] }
  assert.equal(foldsRest({ glance }), true)
  assert.equal(foldsRest({ glance: { ...glance, fold: false } }), false)
  assert.equal(foldsRest({ glance: null }), false)
})

test('what is out of the ordinary stands on top: the reasons only while the OK is awaited, and like requests still waiting', () => {
  const view = { state: 'pending', viewerIsRequester: false, viewerMayApprove: true, glance: { reasons: ['割引が 15% を超えるので'], rulesChanged: false, steady: [] }, similarRequests: [{}, {}] } as unknown as Parameters<typeof changeAlerts>[0]
  assert.deepEqual(changeAlerts(view), ['割引が 15% を超えるので', '似ているお願いが、ほかに 2 件承認を待っています'])
  assert.deepEqual(changeAlerts({ ...view, state: 'approved' }), [])
  assert.match(changeAlerts({ ...view, glance: { reasons: [], rulesChanged: true, steady: [] } })[0], /決まりが書き換わりました/)
})

test('the change drawn large: money (also where a rule asks about it), else the state, else the only change; never a guess among several', () => {
  const row = (field: string, more: object = {}) => ({ field, label: field, before: 1, after: 2, beforeShown: '1', afterShown: '2', changePercent: null, ...more })
  const discount = row('discount', { mark: 'rule' })
  const state = row('state', { mark: 'state' })
  const ruledMoney = row('amount', { mark: 'rule', diffShown: '−150,000円' })
  assert.equal(mainChange([discount, state, ruledMoney]), ruledMoney)
  assert.equal(mainChange([discount, state]), state)
  assert.equal(mainChange([discount]), discount)
  assert.equal(mainChange([discount, row('memo')]), null)
  assert.equal(mainChange([]), null)
})

test('a long text added to a record: its first lines, marked as cut, and ［くわしく］ has the rest; a new record keeps its card', () => {
  assert.equal(longTextStart('一行目\n二行目\n三行目'), null)
  assert.equal(longTextStart('一行目\n\n二行目\n三行目\n四行目'), '一行目\n二行目\n三行目…')
  assert.equal(longTextStart('😀'.repeat(121)), `${'😀'.repeat(120)}…`)
  const view = (recordId: string | null) => ({ recordId, changes: [], create: { title: '', fields: [{ label: '本文', shown: 'あ'.repeat(200) }] }, basis: { meetingId: null, meetingTitle: null, quote: null }, materials: [], precedents: { total: 0, items: [] } }) as unknown as Parameters<typeof hasDetails>[0]
  assert.equal(longTexts(view('deal-1')).length, 1)
  assert.equal(hasDetails(view('deal-1')), true)
  assert.equal(hasDetails(view(null)), false)
})
