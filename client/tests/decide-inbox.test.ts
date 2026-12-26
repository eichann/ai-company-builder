// The new 受け箱's answer as the app reads it (client/shared/decide-inbox.ts; notifications.md "The new 受け箱"). Guards:
// an older server (404 NOT_FOUND) falls back to today's 受け箱 without a word, a refused member keeps nothing, a failure keeps
// what was shown with when it was read (never a switch back); ⑦'s mark comes from the answer by record id only; a kind or
// a come-back this app does not know is never drawn; a contact id the server did not give never opens a card.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiDoneStateOf, AI_DONE_NONE, decideAnswerOf, decideLine, decideOpenOf, decideRecordIds, decideTakesHanded, dueWords, fallsBackToToday, meetingsAskedOn, nextDecideState, noticeOpenOf, rowMarksOf, setsToPress, takeUpWords, withAccessRows, withSetRows, DECIDE_NONE, type DecideState } from '../shared/decide-inbox'

const item = (over: Record<string, unknown>) => ({ key: 'record:task-aaa111', kind: 'came_back', back: 'draft_ready', recordId: 'task-aaa111', recordType: 'task', title: '見積を作る', at: '2026-12-02T01:00:00.000Z', due: null, returnKey: 'v:7', ...over })
const answer = (items: unknown[], over: Record<string, unknown> = {}) => ({ available: true, items, total: items.length, coverage: [], checkedAt: '2026-12-02T01:00:00.000Z', ...over })
const ok = (data: unknown) => ({ status: 200, json: { data } })
const NOW = '2026-12-02T10:00:00+09:00'

test('an older server without 決めること (404 NOT_FOUND) and records off fall back to today\'s 受け箱; a failure never does', () => {
  const ready = nextDecideState(DECIDE_NONE, ok(answer([item({})])), NOW)
  assert.equal(ready.status, 'ready')
  const old = nextDecideState(ready, { status: 404, json: { code: 'NOT_FOUND' } }, NOW)
  assert.equal(old.status, 'unsupported')
  assert.equal(fallsBackToToday(old), true)
  assert.equal(fallsBackToToday(nextDecideState(ready, { status: 404, json: { code: 'RECORDS_DISABLED' } }, NOW)), true)
  assert.equal(fallsBackToToday(nextDecideState(DECIDE_NONE, ok(answer([], { available: false })), NOW)), true)
  for (const failure of [null, { status: 500, json: null }, { status: 502, json: { code: 'NOT_FOUND' } }, ok({ nonsense: true })]) {
    assert.equal(fallsBackToToday(nextDecideState(ready, failure, NOW)), false)
  }
})

test('a refused member (401, 403, not a member\'s 404) keeps nothing of the last answer', () => {
  const ready = nextDecideState(DECIDE_NONE, ok(answer([item({})])), NOW)
  for (const r of [{ status: 401, json: null }, { status: 403, json: {} }, { status: 404, json: { error: 'この会社のメンバーではありません' } }]) {
    const next = nextDecideState(ready, r, NOW)
    assert.deepEqual(next, { status: 'denied' })
    assert.equal(rowMarksOf(next).size, 0)
  }
})

test('off line or a failing server: what was shown stays with the time it was read, marked failed; before any answer it says so', () => {
  const ready = nextDecideState(DECIDE_NONE, ok(answer([item({})])), NOW) as Extract<DecideState, { status: 'ready' }>
  const later = nextDecideState(ready, null, '2026-12-02T10:05:00+09:00')
  assert.equal(later.status, 'ready')
  assert.equal((later as typeof ready).checkedAt, NOW)
  assert.equal((later as typeof ready).failed, true)
  assert.deepEqual((later as typeof ready).answer, ready.answer)
  assert.deepEqual(nextDecideState(DECIDE_NONE, null, NOW), { status: 'unreachable' })
  // The next answer clears the mark.
  const again = nextDecideState(later, ok(answer([])), '2026-12-02T10:10:00+09:00') as typeof ready
  assert.equal(again.failed, undefined)
  assert.equal(again.answer.items.length, 0)
})

test('⑦\'s marks come from the answer by record id, red only when stopped; nothing else marks a row', () => {
  const s = nextDecideState(DECIDE_NONE, ok(answer([
    item({}),
    item({ key: 'record:task-bbb222', recordId: 'task-bbb222', back: 'stopped', returnKey: 'run:r1:2' }),
    item({ key: 'record:task-ccc333', recordId: 'task-ccc333', kind: 'asked', back: undefined }),
  ])), NOW)
  const marks = rowMarksOf(s)
  assert.deepEqual([...marks.keys()], ['task-aaa111', 'task-bbb222'])
  assert.equal(marks.get('task-aaa111')?.tone, 'back')
  assert.equal(marks.get('task-bbb222')?.tone, 'stopped')
})

test('a kind or come-back this app does not know, a malformed id or a key that is not its record\'s is dropped', () => {
  const a = decideAnswerOf(answer([
    item({ kind: 'reply_promise' }), item({ back: 'reply_came' }), item({ recordId: '../x', key: 'record:../x' }),
    item({ key: 'contact:interaction-aaa111' }), item({ key: 'record:task-ddd444', recordId: 'task-ddd444', kind: 'approval', back: undefined }),
  ], { total: 5 }))
  assert.deepEqual(a?.items.map(i => i.recordId), ['task-ddd444'])
  assert.equal(a?.total, 5)
})

test('a row opens the inbox\'s own card for an approval and a contact the server named, else the record\'s card', () => {
  const view = (over: Record<string, unknown>) => decideAnswerOf(answer([item(over)]))!.items[0]
  assert.deepEqual(decideOpenOf(view({ kind: 'approval', back: undefined, key: 'record:approval-aaa111', recordId: 'approval-aaa111', recordType: 'approval' })), { card: 'approval', id: 'approval-aaa111' })
  assert.deepEqual(decideOpenOf(view({ kind: 'reply_needed', back: undefined, key: 'record:reply_request-aaa111', recordId: 'reply_request-aaa111', recordType: 'reply_request', contactId: 'interaction-bbb222' })), { card: 'contact', id: 'interaction-bbb222' })
  // No contact named (the member does not read it): the reply request's own card, never a guessed contact.
  assert.deepEqual(decideOpenOf(view({ kind: 'reply_needed', back: undefined, key: 'record:reply_request-aaa111', recordId: 'reply_request-aaa111', recordType: 'reply_request', contactId: 'bad id' })), { record: 'reply_request-aaa111' })
  assert.deepEqual(decideOpenOf(view({ kind: 'unsorted', back: undefined, key: 'record:interaction-ccc333', recordId: 'interaction-ccc333', recordType: 'interaction' })), { card: 'contact', id: 'interaction-ccc333' })
  assert.deepEqual(decideOpenOf(view({})), { record: 'task-aaa111' })
})

test('a clicked notification opens what 決めること has for the record: its set\'s record, the meeting that still asks; else its own card', () => {
  const ready = nextDecideState(DECIDE_NONE, ok(answer([
    item({ kind: 'approval', back: undefined, key: 'record:approval-aaa111', recordId: 'approval-aaa111', recordType: 'approval', set: { key: 'set:run-1', recordId: 'deal-abc123', title: '架空商事 研修導入', count: 2 } }),
    item({ kind: 'minutes_proposals', back: undefined, key: 'record:task-rev111', recordId: 'task-rev111', askMeetingId: 'meeting-aaa111' }),
    item({ kind: 'minutes_proposals', back: undefined, key: 'record:task-rev222', recordId: 'task-rev222' }),
  ])), NOW)
  assert.deepEqual(noticeOpenOf(ready, 'approval-aaa111'), { record: 'deal-abc123' })
  assert.deepEqual(noticeOpenOf(ready, 'task-rev111'), { record: 'meeting-aaa111' })
  assert.deepEqual(noticeOpenOf(ready, 'task-rev222'), { record: 'task-rev222' }, 'linked already: the review itself')
  // Nothing of it in 決めること (another PC settled it, or today's 受け箱): its own card.
  for (const state of [ready, DECIDE_NONE]) {
    assert.deepEqual(noticeOpenOf(state, 'approval-zzz999'), { card: 'approval', id: 'approval-zzz999' })
    assert.deepEqual(noticeOpenOf(state, 'interaction-zzz999'), { card: 'contact', id: 'interaction-zzz999' })
    assert.deepEqual(noticeOpenOf(state, 'deal-abc123'), { record: 'deal-abc123' })
  }
})

test('a row asks its meeting\'s question only for a minutes review and a well-formed id; the meetings asked there are known', () => {
  const review = (over: Record<string, unknown>) => item({ kind: 'minutes_proposals', back: undefined, askMeetingId: 'meeting-aaa111', ...over })
  const ready = nextDecideState(DECIDE_NONE, ok(answer([review({}), review({ key: 'record:task-bbb222', recordId: 'task-bbb222', askMeetingId: '../x' }), item({ key: 'record:task-ccc333', recordId: 'task-ccc333', askMeetingId: 'meeting-ccc333' })])), NOW)
  assert.deepEqual([...meetingsAskedOn(ready)], ['meeting-aaa111'])
  assert.equal(meetingsAskedOn(DECIDE_NONE).size, 0)
  // The meeting's own row stays in お知らせ.
  assert.equal(decideRecordIds(ready)!.has('meeting-aaa111'), false)
})

test('お知らせ leaves out exactly what 決めること shows (records and the contacts they open); a fallback leaves out nothing', () => {
  const ready = nextDecideState(DECIDE_NONE, ok(answer([
    item({}),
    item({ key: 'record:reply_request-aaa111', recordId: 'reply_request-aaa111', recordType: 'reply_request', kind: 'reply_needed', back: undefined, contactId: 'interaction-bbb222' }),
  ])), NOW)
  assert.deepEqual([...decideRecordIds(ready)!].sort(), ['interaction-bbb222', 'reply_request-aaa111', 'task-aaa111'])
  for (const s of [DECIDE_NONE, nextDecideState(ready, { status: 404, json: { code: 'NOT_FOUND' } }, NOW), nextDecideState(ready, { status: 403, json: null }, NOW)]) {
    assert.equal(decideRecordIds(s), undefined)
  }
})

// 「AI が済ませたもの」 (decide-list.md "What the AI dealt with by itself"): only a 200 with an available answer shows the entry
// (an older server's 404 hides it, a failure never shows anything of it); a reason this app does not know, a malformed id or
// version is dropped; 「決めることに戻す」 is offered only where the server named the type's own action.
test('「AI が済ませたもの」: shown only from a 200 answer; a server without it (404) hides the entry; unknown or malformed rows are dropped', () => {
  const row = (over: Record<string, unknown>) => ({ key: 'record:interaction-aaa111', recordId: 'interaction-aaa111', title: 'お知らせ', why: 'set_aside', at: '2026-12-02T01:00:00.000Z', version: 2, putBack: 'take_up', ...over })
  const done = (items: unknown[], over: Record<string, unknown> = {}) => ({ status: 200, json: { data: { available: true, items, total: items.length, days: 7, checkedAt: '2026-12-02T01:00:00.000Z', ...over } } })
  for (const r of [null, { status: 404, json: { code: 'NOT_FOUND' } }, { status: 500, json: null }, { status: 401, json: null }, done([], { available: false }), { status: 200, json: { data: { nonsense: 1 } } }]) {
    assert.deepEqual(aiDoneStateOf(r), AI_DONE_NONE)
  }
  const s = aiDoneStateOf(done([
    row({}), row({ recordId: 'interaction-bbb222', key: 'record:interaction-bbb222', why: 'no_reply', putBack: 'something_else' }),
    row({ recordId: 'interaction-eee555', key: 'record:interaction-eee555', why: 'no_reply', putBack: 'needs_reply' }),
    row({ recordId: 'interaction-ccc333', key: 'record:interaction-ccc333', why: 'later_reason' }),
    row({ recordId: '../x', key: 'record:../x' }), row({ recordId: 'interaction-ddd444', key: 'record:interaction-ddd444', version: 0 }),
  ], { total: 6 }))
  assert.equal(s.status, 'ready')
  if (s.status !== 'ready') return
  assert.deepEqual(s.answer.items.map(i => [i.recordId, i.why, i.putBack ?? null]), [
    ['interaction-aaa111', 'set_aside', 'take_up'], ['interaction-bbb222', 'no_reply', null], ['interaction-eee555', 'no_reply', 'needs_reply'],
  ])
  assert.equal(s.answer.total, 6)
})

test('頼まれごと: `handed` is kept only when the server answered it; an older answer never says 決めること takes them', () => {
  const handed = item({ kind: 'asked', back: undefined, detail: 'handed', due: '2026-12-15T17:00' })
  const withHanded = nextDecideState(DECIDE_NONE, ok(answer([handed], { handed: { total: 1 } })), NOW)
  assert.equal(decideTakesHanded(withHanded), true)
  assert.equal(decideTakesHanded(nextDecideState(DECIDE_NONE, ok(answer([item({})])), NOW)), false)
  assert.equal(decideTakesHanded(nextDecideState(DECIDE_NONE, ok(answer([], { handed: { total: 'many' } })), NOW)), false)
  assert.equal(decideTakesHanded(DECIDE_NONE), false)
  const row = withHanded.status === 'ready' ? withHanded.answer.items[0] : null
  assert.equal(row && decideLine(row), '頼まれています')
  assert.equal(dueWords(row?.due ?? null), '12/15 17:00まで')
  assert.equal(dueWords('2026-12-03'), '12/3まで')
  assert.equal(dueWords(null), null)
})

// H08 (audit 12-17): after 「やることに戻す」 the line states what will happen from 「自動で進める」, for both states.
test('やることに戻す: the AI is promised only while 自動で進める is on, and 決めること is never named as where it went', () => {
  assert.equal(takeUpWords(true), 'やることに戻しました。AI の番です。')
  assert.doesNotMatch(takeUpWords(false), /AI の番です/)
  // Never a promise that the AI will look (an agent that cannot act on records, or a stopped AI, would not).
  for (const on of [true, false]) assert.doesNotMatch(takeUpWords(on), /見ます/)
  assert.match(takeUpWords(false), /「自動で進める」がオン/)
  for (const on of [true, false]) assert.doesNotMatch(takeUpWords(on), /決めること/)
})

test('one job, one row: a set still to press is one 「確かめて送る（N件）」 row in its most pressing item\'s place that opens its record; the rest keep their rows', () => {
  const set = { key: 'set:run-1', recordId: 'deal-abc123', title: '架空商事 研修導入', count: 3 }
  const approval = (id: string, over: Record<string, unknown> = {}) => item({ key: `record:${id}`, kind: 'approval', back: undefined, returnKey: undefined, recordId: id, recordType: 'approval', title: '段階の変更', ...over })
  const read = nextDecideState(DECIDE_NONE, ok(answer([
    approval('approval-aaa111', { set }), item({}), approval('approval-bbb222', { set }), approval('approval-ccc333', { title: '割引の OK' }),
  ])), NOW)
  const drawn = withSetRows(read) as Extract<DecideState, { status: 'ready' }>
  assert.deepEqual(drawn.answer.items.map(i => i.key), ['set:run-1', 'record:task-aaa111', 'record:approval-ccc333'])
  const row = drawn.answer.items[0]
  assert.equal(row.title, '架空商事 研修導入')
  assert.equal(decideLine(row), '確かめて送る（3件）')
  assert.deepEqual(decideOpenOf(row), { record: 'deal-abc123' })
  assert.equal(drawn.answer.total, 3)
  // お知らせ still leaves out every item of it (they are on 決めること, in one row).
  assert.deepEqual([...decideRecordIds(read)!].sort(), ['approval-aaa111', 'approval-bbb222', 'approval-ccc333', 'task-aaa111'])
  // A malformed ref is no set: the item keeps its own row.
  const bad = withSetRows(nextDecideState(DECIDE_NONE, ok(answer([approval('approval-aaa111', { set: { ...set, key: 'run-1' } })])), NOW)) as typeof drawn
  assert.deepEqual(bad.answer.items.map(i => i.key), ['record:approval-aaa111'])
})

test('a set being corrected is one row that opens its record and says how it stands: nothing to press, no notice', () => {
  const of = (correcting: unknown) => nextDecideState(DECIDE_NONE, ok(answer([
    item({ key: 'record:approval-aaa111', kind: 'approval', back: undefined, returnKey: undefined, recordId: 'approval-aaa111', recordType: 'approval', title: '段階の変更', set: { key: 'set:run-2', recordId: 'deal-abc123', title: '架空商事 研修導入', count: 1, correcting } }),
    item({ key: 'record:deal-abc123', back: 'stopped', recordId: 'deal-abc123', recordType: 'deal', title: '架空商事 研修導入', set: { key: 'set:run-2', recordId: 'deal-abc123', title: '架空商事 研修導入', count: 1, correcting } }),
  ])), NOW)
  for (const [correcting, words] of [['stopped', '直しが途中で止まっています'], ['working', 'AI が直しています']] as const) {
    const { items } = (withSetRows(of(correcting)) as Extract<DecideState, { status: 'ready' }>).answer
    assert.deepEqual(items.map(i => [i.key, decideLine(i)]), [['set:run-2', words]])
    assert.deepEqual(decideOpenOf(items[0]), { record: 'deal-abc123' })
    assert.equal(setsToPress(of(correcting)).length, 0)
    assert.equal(rowMarksOf(of(correcting)).get('deal-abc123')?.words, words)
    // The record's own row is the record's: its notices are not shown a second time.
    assert.ok(decideRecordIds(of(correcting))!.has('deal-abc123'))
  }
  // A word this app does not know is no correction: the set as before.
  assert.equal(setsToPress(of('later')).length, 1)
})

test('a set\'s own row (a mail draft only, on its 案件) leaves the 案件\'s notices in お知らせ: it shows the set, not the 案件', () => {
  const mailOnly = item({ key: 'record:deal-mail01', recordId: 'deal-mail01', recordType: 'deal', title: '架空工業 研修導入',
    set: { key: 'set:run-9', recordId: 'deal-mail01', title: '架空工業 研修導入', count: 1 } })
  const ready = nextDecideState(DECIDE_NONE, ok(answer([mailOnly, item({})])), NOW)
  assert.deepEqual([...decideRecordIds(ready)!], ['task-aaa111'])
  const drawn = withSetRows(ready) as Extract<DecideState, { status: 'ready' }>
  assert.equal(decideLine(drawn.answer.items[0]), '確かめて送る（1件）')
})

test('a 「サイトを使えるようにする」 request waiting for the member is a row in the list\'s order, counted once; decided, or with no list on screen, it is not', () => {
  const requestId = `bar_${'a'.repeat(32)}`
  const note = (id: string, state: 'pending' | 'applied', over: object = {}) => ({ id, kind: 'browser_shape_changed' as const, recordId: '', recordType: '', recordTitle: '', version: 0, text: '山田さんが頼んでいます', createdAt: '2026-12-02T02:00:00.000Z', read: true, browserAccess: { requestId, state }, ...over })
  const told = (items: ReturnType<typeof note>[]) => ({ available: true as const, myTurn: { total: 0, items: [] }, notices: { available: true, unread: 0, items } })
  const list = nextDecideState(DECIDE_NONE, ok(answer([
    item({ key: 'record:task-stop01', recordId: 'task-stop01', back: 'stopped' }), item({ key: 'record:task-due001', recordId: 'task-due001', due: '2026-12-05' }), item({}),
  ], { total: 210 })), NOW)
  const joined = withAccessRows(list, told([note('n-1', 'pending'), note('n-2', 'pending')]))
  assert.ok(joined.status === 'ready')
  assert.deepEqual(joined.answer.items.map(i => i.key), ['record:task-stop01', 'record:task-due001', `access:${requestId}`, 'record:task-aaa111'])
  assert.equal(joined.answer.total, 211)
  assert.deepEqual(decideOpenOf(joined.answer.items[2]), { card: 'browserAccess', id: requestId })
  assert.ok(decideRecordIds(joined)?.has(requestId))
  assert.equal(withAccessRows(list, told([note('n-1', 'applied')])), list)
  // No list on screen: お知らせ keeps the row (nothing says it is shown here).
  const away = withAccessRows({ status: 'unreachable' }, told([note('n-1', 'pending')]))
  assert.deepEqual([away.status, decideRecordIds(away)], ['unreachable', undefined])
})
