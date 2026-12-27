// 「会議のあと」's card rules (4b-4 PR6-A): what leaves the PC, never twice, never more than ticked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EMPTY_MARK, itemKey, itemStatus, mayApply, mayUndoOutside, readProposalFile, type AfterMeetingMark, type ResultItem, type SetUpdateItem } from '../../../shared/after-meeting'
import {
  addedItem, applyAsk, createSkipped, defaultPick, handedOf, cardNotes, cardOffers, draftsFrom, edited, editorOf, isWeeklyReportTask, itemsToApply, newPressId, occurrenceOfTask, statusText, undoWords, valueProblem, valueText, type DraftItem,
} from './model'

const QUOTE = '来月から月額で始めたいと先方の部長が言った'
const items: SetUpdateItem[] = [
  { 書き先: 'hubspot', 取引: '123', 項目: '確度', 値: 'B', 根拠: QUOTE, 理由: '導入時期が決まった' },
  { 書き先: 'hubspot', 取引: '123', 項目: '金額', 値: 300000 },
  { 書き先: '係数表', 取引: '123', 項目: '計上月', 値: [{ 月: '2026-12', 金額: 300000 }] },
]
const NOW = Date.parse('2026-11-24T10:00:00Z')
const statusOf = (mark: AfterMeetingMark, results: ResultItem[] = []) => (key: string) => itemStatus(key, mark, results, NOW)

test('an apply hands only the ticked items, the reason only when shared and the minutes\' quote only when chosen', () => {
  const drafts = draftsFrom(items)
  assert.equal(drafts[0].shareQuote, false, 'the quote is off at first')
  const unticked: DraftItem[] = drafts.map((d, i) => (i === 1 ? { ...d, on: false } : d))
  const chosen = itemsToApply(unticked, statusOf(EMPTY_MARK))
  assert.deepEqual(chosen.map(d => d.項目), ['確度', '計上月'])
  const ask = applyAsk({ pressId: 'a-0123456789abcdef', folder: '営業/.personal/提案書/2026-11-24_A社', meetingId: 'meeting-abc123', minutesDocVersion: 'notes:7', items: chosen })
  assert.ok(!ask.includes(QUOTE), 'no quote unless the member chose it')
  assert.ok(ask.includes('導入時期が決まった'))
  assert.ok(!ask.includes('"項目": "金額"'), 'an unticked item is not handed on')
  assert.match(ask, /a-0123456789abcdef/)
  assert.match(ask, /docVersion が「notes:7」と違えば/)
  const withQuote = applyAsk({ pressId: 'a-0123456789abcdef', folder: 'x/.personal/y/z', meetingId: null, minutesDocVersion: null, items: [{ ...chosen[0], shareQuote: true, shareReason: false }] })
  assert.ok(withQuote.includes(QUOTE))
  assert.ok(!withQuote.includes('導入時期が決まった'), 'a reason not shared stays here')
})

test('an edited value is what is handed on; an invalid one is not handed on at all', () => {
  const drafts = draftsFrom(items).map(d => (d.項目 === '確度' ? { ...d, 値: 'A' } : d.項目 === '金額' ? { ...d, 値: Number.NaN } : d))
  const chosen = itemsToApply(drafts, statusOf(EMPTY_MARK))
  assert.deepEqual(chosen.map(d => d.項目), ['確度', '計上月'])
  assert.match(applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: null, minutesDocVersion: null, items: chosen }), /"値": "A"/)
})

test('never twice: an item handed on and not answered, or written, is not offered again; failed and stopped ones are', () => {
  const drafts = draftsFrom(items)
  const [k0, k1, k2] = drafts.map(d => d.key)
  const pending: AfterMeetingMark = { ...EMPTY_MARK, applies: [{ id: 'a-0000000000000001', at: new Date(NOW - 60_000).toISOString(), kind: 'apply', keys: [k0, k1] }] }
  assert.deepEqual(itemsToApply(drafts, statusOf(pending)).map(d => d.key), [k2])
  assert.equal(cardOffers(drafts, statusOf(pending)).apply, null, 'nothing is pressed while a consultation still works on it')
  const answered: ResultItem[] = [
    { 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '123', 項目: '確度', 状態: '済み' },
    { 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '123', 項目: '金額', 状態: '失敗', 理由: 'HubSpot に届かなかった' },
  ]
  assert.deepEqual(itemsToApply(drafts, statusOf(pending, answered)).map(d => d.key), [k1, k2])
  assert.equal(cardOffers(drafts, statusOf(pending, answered)).apply, 'rest')
  // A result of an earlier press does not answer a later one: the later one is 反映中 until its own result comes.
  const again: AfterMeetingMark = { ...pending, applies: [...pending.applies, { id: 'a-0000000000000002', at: new Date(NOW - 1000).toISOString(), kind: 'apply', keys: [k1] }] }
  assert.equal(itemStatus(k1, again, answered, NOW).kind, 'pending')
  // Older than the wait, with no answer: stopped half-way, offered again.
  const old: AfterMeetingMark = { ...EMPTY_MARK, applies: [{ id: 'a-0000000000000003', at: new Date(NOW - 121 * 60_000).toISOString(), kind: 'apply', keys: [k2] }] }
  assert.equal(itemStatus(k2, old, [], NOW).kind, 'stopped')
  assert.deepEqual(itemsToApply(drafts, statusOf(old)).map(d => d.key), [k0, k1, k2])
})

test('a card opened again shows what was applied: the value handed on, and an item added there', () => {
  const added = { 書き先: 'hubspot' as const, 取引: '123', 項目: '次のアクション', 値: '見積を送る' }
  const applies = [{ id: 'a-0000000000000001', at: new Date(NOW).toISOString(), kind: 'apply' as const, keys: [itemKey(items[1]), itemKey(added)], items: [{ ...items[1], 値: 280000 }, added] }]
  const drafts = draftsFrom(items, applies)
  assert.equal(drafts.find(d => d.項目 === '金額')?.値, 280000)
  assert.equal(drafts.find(d => d.項目 === '金額')?.proposed, 300000)
  assert.deepEqual(drafts.find(d => d.項目 === '次のアクション'), { key: itemKey(added), ...added, proposed: null, on: true, shareReason: false, shareQuote: false })
})

test('an undo that failed or stopped never makes a written item appliable again', () => {
  const k = itemKey(items[2])
  const mark: AfterMeetingMark = { ...EMPTY_MARK, applies: [
    { id: 'a-0000000000000001', at: new Date(NOW - 5 * 60 * 60_000).toISOString(), kind: 'apply', keys: [k] },
    { id: 'u-0000000000000001', at: new Date(NOW - 4 * 60 * 60_000).toISOString(), kind: 'undo', keys: [k] },
  ] }
  const written: ResultItem = { 回: 'a-0000000000000001', 書き先: '係数表', 取引: '123', 項目: '計上月', 状態: '済み', 前の値: 1, 書いた値: 2 }
  const drafts = draftsFrom(items)
  // The undo's consultation said it did not write back: still written.
  const failedUndo = statusOf(mark, [written, { ...written, 回: 'u-0000000000000001', 状態: '失敗' }])
  assert.deepEqual(itemsToApply(drafts, failedUndo).map(d => d.key).includes(k), false)
  assert.equal(cardOffers(drafts, failedUndo).sheetUndo, true, 'the undo may be asked again')
  // The undo stopped half-way: still written, not appliable.
  assert.deepEqual(itemsToApply(drafts, statusOf(mark, [written])).map(d => d.key).includes(k), false)
  // Taken back (戻した): neither applied again nor undone again.
  const back = statusOf(mark, [written, { ...written, 回: 'u-0000000000000001', 状態: '戻した' }])
  assert.equal(itemsToApply(drafts, back).some(d => d.key === k), false)
  assert.equal(cardOffers(drafts, back).sheetUndo, false)
})

test('one mark takes back every item of the same outside write, and no item of another write', () => {
  const [a, b] = [itemKey(items[0]), itemKey(items[1])]
  const mark: AfterMeetingMark = { ...EMPTY_MARK, undone: [a], applies: [{ id: 'a-0000000000000001', at: new Date(NOW).toISOString(), kind: 'apply', keys: [a, b] }] }
  const wrote = (i: 0 | 1, op: string, plugin = 'sample'): ResultItem => ({ 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '123', 項目: items[i].項目, 状態: '済み', 操作: op, プラグイン: plugin })
  const back = (second: ResultItem) => { const s = statusOf(mark, [wrote(0, 'op-1'), second])(b); return s.kind === 'result' && s.undone }
  assert.equal(back(wrote(1, 'op-1')), 'values')
  assert.equal(back(wrote(1, 'op-2')), false)
  assert.equal(back(wrote(1, 'op-1', 'other')), false)
})

test('the 取引 the write made is taken back: what was written to it since goes too, whatever operation wrote it', () => {
  const made: ResultItem = { 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '新規:株式会社サンプル', 項目: '取引を作る', 状態: '済み', 操作: 'op-1', プラグイン: 'sample', 案件: 'deal-made0001' }
  const later = (over: Partial<ResultItem>): ResultItem => ({ ...made, 項目: '確度', 操作: 'op-2', ...over })
  const mark: AfterMeetingMark = { ...EMPTY_MARK, undone: [itemKey(made)] }
  const after = (r: ResultItem) => { const s = statusOf({ ...mark, applies: [{ id: made.回, at: new Date(NOW).toISOString(), kind: 'apply', keys: [itemKey(made), itemKey(r)] }] }, [made, r])(itemKey(r)); return s.kind === 'result' ? { undone: s.undone, line: statusText(s), again: mayUndoOutside(s), apply: mayApply(s) } : null }
  const gone = { undone: 'trash', line: 'HubSpot のごみ箱に移しました', again: false, apply: false }
  assert.deepEqual(after(made), gone)
  assert.deepEqual(after(later({})), gone)
  // Named by its number afterwards: the 案件 says it is the same 取引; another 案件 under the same name is not.
  assert.deepEqual(after(later({ 取引: '1001' })), gone)
  assert.equal(after(later({ 案件: 'deal-other001' }))?.undone, false)
  assert.equal(after(later({ 案件: undefined, 取引: '1001' }))?.undone, false)
  // A record of its own, the coefficient sheet and an item never written stay as they are.
  assert.equal(after(later({ 項目: '商談の記録' }))?.undone, false)
  assert.equal(after(later({ 書き先: '係数表', 項目: '計上月' }))?.undone, false)
  assert.equal(after(later({ 状態: '承認待ち' }))?.line, '承認する人の承認待ち')
  // The other way round: an item written later is taken back alone, the 取引 stays.
  const one = later({})
  const s = statusOf({ ...EMPTY_MARK, undone: [itemKey(one)] }, [made, one])
  assert.deepEqual([itemKey(made), itemKey(one)].map(k => { const x = s(k); return x.kind === 'result' && x.undone }), [false, 'values'])
})

test('the words of taking a write back say the trash for what it made, and the values before only for a value', () => {
  const r = (項目: string, 操作: string): ResultItem => ({ 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '新規:株式会社サンプル', 項目, 状態: '済み', 操作, プラグイン: 'sample' })
  const [made, stage, log] = [r('取引を作る', 'op-1'), r('確度', 'op-2'), r('商談の記録', 'op-3')]
  const all = [made, stage, log]
  const deal = undoWords(made, [made, stage], all)
  assert.equal(deal.message, '取引「新規:株式会社サンプル」を、HubSpot のごみ箱に移します。通知など、HubSpot の側で起きたことは元に戻りません。この取引に書いた項目も、「確度」を含めて一緒になくなります。')
  assert.equal(deal.done('サンプル/研修導入'), '取引「サンプル/研修導入」を、この取引に書いた項目ごと HubSpot のごみ箱に移しました。')
  assert.match(undoWords(made, [made], all).message, /この取引に書いた項目も、一緒になくなります。$/)
  // An item the create itself wrote takes the 取引 with it too.
  assert.equal(undoWords(r('金額', 'op-1'), [], all).title, deal.title)
  assert.match(undoWords(log, [log], all).message, /^「商談の記録」（取引 新規:株式会社サンプル）を、HubSpot のごみ箱に移します。/)
  const value = undoWords(stage, [stage], all)
  assert.match(value.message, /書く前の値に戻します/)
  assert.doesNotMatch(value.message + value.done(null), /ごみ箱/)
})

test('item words: an approval waits for its person, another assignee\'s deal is not written', () => {
  const st = (r: Partial<ResultItem>) => statusText({ kind: 'result', undone: false, via: 'apply', written: null, result: { 回: 'a-0000000000000001', 書き先: 'hubspot', 取引: '1', 項目: '金額', 状態: '済み', ...r } })
  assert.equal(st({ 状態: '承認待ち', 承認する人: '田中' }), '田中さんの承認待ち')
  assert.equal(st({ 状態: '担当が違う', 担当: '佐藤' }), 'この取引の担当は佐藤さんです。反映しませんでした')
  assert.equal(statusText({ kind: 'pending', written: null, entry: { id: 'a-0000000000000001', at: '', kind: 'apply', keys: [] } }), '反映中…（相談の中で進めています）')
})

test('the card notes: the AI unsure, and an unapplied proposal after three days', () => {
  const s = draftsFrom(items).map(d => itemStatus(d.key, EMPTY_MARK, [], NOW))
  assert.match(cardNotes({ confidence: 0.3, runAt: new Date(NOW).toISOString(), statuses: s, now: NOW })[0], /迷いました/)
  assert.deepEqual(cardNotes({ confidence: 0.9, runAt: new Date(NOW - 2 * 86_400_000).toISOString(), statuses: s, now: NOW }), [])
  assert.match(cardNotes({ confidence: 0.9, runAt: new Date(NOW - 3 * 86_400_000).toISOString(), statuses: s, now: NOW })[0], /3日前に作られ、まだ反映していません/)
})

test('［項目を足す］: HubSpot\'s fixed items only, never the same deal\'s same item twice', () => {
  const drafts = draftsFrom(items)
  assert.deepEqual(addedItem(drafts, 'hubspot', '123', '確度'), { problem: '同じ取引の同じ項目が、もうあります。' })
  assert.ok('problem' in addedItem(drafts, 'hubspot', '123', '好きな欄'))
  const added = addedItem(drafts, '係数表', '123', '粗利')
  assert.ok(!('problem' in added) && added.key === itemKey({ 書き先: '係数表', 取引: '123', 項目: '粗利' }) && added.proposed === null)
})

test('editors, ids and which やること is which', () => {
  assert.equal(editorOf({ 書き先: 'hubspot', 項目: '確度', 値: 'B' }), 'stage')
  assert.equal(editorOf({ 書き先: 'hubspot', 項目: '金額', 値: 1 }), 'number')
  assert.equal(editorOf({ 書き先: '係数表', 項目: '計上月', 値: [{ 月: '2026-01', 金額: 1 }] }), 'months')
  assert.equal(editorOf({ 書き先: 'hubspot', 項目: '商談の記録', 値: 'x' }), 'long')
  assert.match(newPressId('apply'), /^a-[0-9a-f]{16}$/)
  assert.match(newPressId('undo'), /^u-[0-9a-f]{16}$/)
  assert.equal(occurrenceOfTask(`task-${'a'.repeat(32)}`), `occ.${'a'.repeat(32)}`)
  assert.equal(occurrenceOfTask('task-0001ab'), null)
  assert.equal(isWeeklyReportTask('今週の定例レポートを作る'), true)
  assert.equal(isWeeklyReportTask('11月23日の会議のたたき台を確かめる'), false)
})

test('受注予定日 is a day: the apply hands the member\'s date and says to write the deal\'s close_date; no day, not handed on', () => {
  const drafts = draftsFrom([...items, { 書き先: 'hubspot', 取引: '123', 項目: '受注予定日', 値: '2026-12-15' }])
  const close = drafts.find(d => d.項目 === '受注予定日')!
  assert.equal(editorOf(close), 'date')
  const picked = drafts.map(d => (d === close ? { ...d, 値: '2027-01-20' } : d))
  const ask = applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: null, minutesDocVersion: null, items: itemsToApply(picked, statusOf(EMPTY_MARK)) })
  assert.ok(ask.includes('"項目": "受注予定日"') && ask.includes('"値": "2027-01-20"'))
  assert.match(ask, /close_date/)
  assert.doesNotMatch(applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: null, minutesDocVersion: null, items: draftsFrom(items) }), /close_date/)
  for (const bad of ['', '2027/01/20', '2027-02-30']) {
    assert.ok(!itemsToApply(picked.map(d => (d === picked[3] ? { ...d, 値: bad } : d)), statusOf(EMPTY_MARK)).some(d => d.項目 === '受注予定日'), bad)
  }
})

test('a coefficient sheet item hands on no reason or quote (no HubSpot, no approval there: owner FB #41)', () => {
  const sheet = { ...draftsFrom([{ ...items[2], 理由: '月はカードで選び直してください', 根拠: QUOTE }])[0], shareQuote: true }
  assert.deepEqual(Object.keys(handedOf(sheet)).sort(), ['書き先', '取引', '値', '項目'].sort())
})

const SAMPLE = { id: 'deal-sample01', title: 'サンプル/研修', assignee: '高杉', confidence: 'B（中）', amount: 300000, why: 'name' as const }
const LINKED = { ...SAMPLE, id: 'deal-linked01', title: 'サンプル/既存', why: 'linked' as const }

test('the 案件 chosen at first: an earlier press\'s, the one named, the meeting\'s, the best match; 「新しく作る」 only with none found', () => {
  assert.equal(defaultPick('新規:株式会社サンプル', [SAMPLE, LINKED], undefined), 'deal-linked01', 'the meeting\'s own comes first')
  assert.equal(defaultPick('新規:株式会社サンプル', [SAMPLE, LINKED], 'deal-sample01'), 'deal-sample01', 'what an earlier press chose stays')
  assert.equal(defaultPick('deal-sample01', [LINKED, SAMPLE], undefined), 'deal-sample01', 'the one the file names')
  assert.equal(defaultPick('新規:株式会社サンプル', [SAMPLE], undefined), 'deal-sample01', 'an existing 案件 rather than a second one')
  assert.equal(defaultPick('新規:株式会社サンプル', [], undefined), null)
  assert.equal(defaultPick('123', [], undefined), undefined, 'nothing to choose: the ask stays as it was')
  assert.equal(defaultPick('123', [{ ...SAMPLE, why: 'customer' }], undefined), undefined, 'a 取引 the AI named otherwise is never moved to a guess')
  const other = { ...SAMPLE, id: 'deal-other001', title: 'ほか社/研修', for: '新規:株式会社ほか' }
  assert.equal(defaultPick('新規:株式会社サンプル', [other], undefined), null, 'another company\'s 案件 found by its name is never chosen')
})

test('an existing 案件 chosen: the ask names its id and has the AI propose the meeting\'s link (never link it), and 「取引を作る」 is not handed on', () => {
  const deal = '新規:株式会社サンプル'
  const drafts = draftsFrom([
    { 書き先: 'hubspot', 取引: deal, 項目: '確度', 値: 'B（中）' },
    { 書き先: 'hubspot', 取引: deal, 項目: '取引を作る', 値: '株式会社サンプル/山田様' },
  ])
  const chosen = itemsToApply(drafts, statusOf(EMPTY_MARK)).filter(d => !createSkipped(d, { [deal]: SAMPLE.id }))
  assert.deepEqual(chosen.map(d => d.項目), ['確度'])
  const ask = applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: 'meeting-abc123', minutesDocVersion: null, items: chosen, deals: [{ 取引: deal, deal: SAMPLE }], meetingBundle: null })
  assert.match(ask, /案件 deal-sample01 に書いてください/)
  assert.match(ask, /minutes_propose_bundle で会議をこの案件 deal-sample01 につなぐ案のカード/)
  assert.match(ask, /AI はつなげません/)
  assert.match(ask, /カードの答えは待たずに/)
  assert.doesNotMatch(ask, /minutes_link_bundle/, 'the AI is never told to link a meeting itself')
  assert.match(ask, /"案件"\?: 書いた案件の番号/)
  const linkedElsewhere = applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: 'meeting-abc123', minutesDocVersion: null, items: chosen, deals: [{ 取引: deal, deal: SAMPLE }], meetingBundle: 'deal-linked01' })
  assert.doesNotMatch(linkedElsewhere, /minutes_propose_bundle/, 'a meeting already linked to another 案件 is never proposed again without asking')
  const two = applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: 'meeting-abc123', minutesDocVersion: null, items: [...chosen, { ...chosen[0], key: 'x', 取引: 'x' }], deals: [{ 取引: deal, deal: SAMPLE }, { 取引: 'x', deal: LINKED }], meetingBundle: null })
  assert.doesNotMatch(two, /minutes_propose_bundle/, 'a link is proposed only when one 案件 is written to (a second link would replace the first)')
  // 「新しく作る」: today's path, 取引を作る handed on.
  assert.equal(itemsToApply(drafts, statusOf(EMPTY_MARK)).filter(d => !createSkipped(d, { [deal]: null })).length, 2)
  assert.match(applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: 'meeting-abc123', minutesDocVersion: null, items: drafts, deals: [{ 取引: deal, deal: null }] }), /「新しく作る」を選びました/)
})

test('H10 金額は数だけを反映し、数でない文字は理由を言って反映しない（#1268）— 金額 and 計上月: digits made a number where the card receives them; anything else says why, is shown as it is and is never applied', () => {
  const file = (値: unknown, 項目 = '金額', 書き先 = 'hubspot') => JSON.stringify({ 版: 1, 会議: 'meeting-abc123', 更新案: [{ 書き先, 取引: '123', 項目, 値 }] })
  const received = (text: string) => { const r = readProposalFile(text); assert.ok('items' in r); return draftsFrom(r.items) }
  for (const [written, number] of [['100000', 100000], ['100,000', 100000], ['１００，０００円', 100000], [' 300000 ', 300000]] as const) {
    const [d] = received(file(written))
    assert.equal(d.値, number, written)
    assert.equal(edited(d), false, 'the number received is the AI\'s value, not an edit')
    assert.equal(editorOf(d), 'number')
    assert.equal(valueProblem(d.値, d), null)
    assert.match(applyAsk({ pressId: 'a-0123456789abcdef', folder: 'a/.personal/b/c', meetingId: null, minutesDocVersion: null, items: itemsToApply([d], statusOf(EMPTY_MARK)) }), new RegExp(`"値": ${number}`))
  }
  for (const [項目, written, editor] of [['金額', '30万円', 'number'], ['金額', '未定', 'number'], ['金額', '10⁵円', 'number'], ['金額', '①200円', 'number'], ['金額', '1000.5', 'number'],
    ['金額', '1,0,0', 'number'], ['計上月', '2027-12', 'months'], ['計上月', 300000, 'months'], ['確度', 3, 'stage'], ['次のアクション', [{ 月: '2027-01', 金額: 1 }], 'text']] as const) {
    const [d] = received(file(written, 項目))
    assert.deepEqual(d.値, written, 'kept as written, never guessed')
    assert.equal(editorOf(d), editor, 'the editor follows the item')
    const problem = valueProblem(d.値, d)
    assert.ok(problem && problem.includes(typeof written === 'object' ? '2027-01' : String(written)), `${項目} ${String(written)}: the editor says why, naming the value`)
    assert.deepEqual(itemsToApply([d], statusOf(EMPTY_MARK)), [], `${項目} ${String(written)}: never handed on`)
  }
  // A value the member types into the empty field is applied as typed.
  const [d] = received(file('未定'))
  assert.equal(itemsToApply([{ ...d, 値: 250000 }], statusOf(EMPTY_MARK)).length, 1)
  // A coefficient sheet line is the company's own name: its value keeps the file's general shape, and its editor follows it.
  for (const [項目, 値, editor] of [['金額', [{ 月: '2027-12', 金額: 100 }], 'months'], ['計上月', 300000, 'number'], ['金額', '未定', 'text']] as const) {
    const [s] = received(file(値, 項目, '係数表'))
    assert.deepEqual(s.値, 値)
    assert.equal(editorOf(s), editor)
    assert.equal(valueProblem(s.値, s), null)
  }
  // What an older build's press handed on as text is received the same way (not 「直しました」, still applicable).
  const r = readProposalFile(file(100000))
  assert.ok('items' in r)
  const [again] = draftsFrom(r.items, [{ id: 'a-0000000000000001', kind: 'apply', at: '2026-11-24T00:00:00Z', keys: [], items: [{ 書き先: 'hubspot', 取引: '123', 項目: '金額', 値: '100,000' }] }])
  assert.equal(again.値, 100000)
  assert.equal(edited(again), false)
})

test('外の仕組みの金額と計上月の金額は円（整数）だけを反映する：端数の数は理由を言って反映しない（#1268）— the item\'s kind comes from its definition, not from a spelled name', () => {
  const at = (項目: string, 値: SetUpdateItem['値']): DraftItem => ({ key: 'k', 書き先: 'hubspot', 取引: '123', 項目, 値, proposed: null, on: true, shareReason: false, shareQuote: false })
  for (const d of [at('金額', 1000.5), at('計上月', [{ 月: '2027-12', 金額: 0.5 }])]) {
    assert.match(valueProblem(d.値, d) ?? '', /円の整数/, `${d.項目}: says it must be whole yen`)
    assert.deepEqual(itemsToApply([d], statusOf(EMPTY_MARK)), [], `${d.項目}: never handed on`)
  }
  for (const d of [at('金額', 1500000), at('計上月', [{ 月: '2027-12', 金額: 300000 }])]) assert.equal(itemsToApply([d], statusOf(EMPTY_MARK)).length, 1, d.項目)
  // An item the member adds starts with a value of its kind (whole yen 0; this month with its year and 0 yen).
  const money = addedItem([], 'hubspot', '123', '金額')
  assert.ok(!('problem' in money) && money.値 === 0)
  const months = addedItem([], 'hubspot', '123', '計上月')
  assert.ok(!('problem' in months) && Array.isArray(months.値) && /^\d{4}-(0[1-9]|1[0-2])$/.test(months.値[0].月) && months.値[0].金額 === 0)
  // A coefficient sheet line keeps the familiar first value of its name (a number for 金額, this month for 計上月).
  const sheetMoney = addedItem([], '係数表', '123', '金額')
  assert.ok(!('problem' in sheetMoney) && editorOf(sheetMoney) === 'number')
  const sheetMonths = addedItem([], '係数表', '123', '計上月')
  assert.ok(!('problem' in sheetMonths) && editorOf(sheetMonths) === 'months')
  // A row without its month says the month is missing (not the amount).
  assert.equal(valueProblem([{ 月: '', 金額: 0 }], at('計上月', [])), '月と金額を入れてください。')
  // A month with no year is never shown as if it had one.
  assert.equal(valueText([{ 月: '12', 金額: 1 }]), '12 1')
})

test('H11 月を出す所はどこも年まで出す：2027年12月と2028年1月を見分けられる（#1268）— every place that shows a month shows its year and every digit, as it will be written', () => {
  // The card, the AI's value beside an edit, the last check before an apply and the coefficient sheet's undo read this one line.
  assert.equal(valueText([{ 月: '2027-12', 金額: 300000 }, { 月: '2028-01', 金額: 1200 }]), '2027年12月 300,000・2028年1月 1,200')
  assert.equal(valueText([{ 月: '2027-12', 金額: 0.0001 }]), '2027年12月 0.0001')
  assert.equal(valueText(1234.5678), '1,234.5678')
  assert.equal(valueText(1e-21), '1e-21')
  // A text of several lines is edited where its lines show (a one-line field hides them while they are handed on).
  assert.equal(editorOf({ 書き先: '係数表', 項目: 'メモ', 値: '12\n34' }), 'long')
})
