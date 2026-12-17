// 「連絡」1枚 (inbox.md "One contact", owner decision 2026-11-28 「5番」): which buttons the card shows (only what the server's
// `may` allows), what one press sends (both records in one request), what ［取り消す］ sends (both entries), the words
// after a refusal, and where the contact goes in the inbox. Each test names what it guards.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ContactReplyView, ContactView } from '../../../shared/contact-card'
import { ACTED_WORDS, contactLook, contactPlace, finishRequestOf, NO_REPLY_NOTE, refusalWords, STALE_DRAFT_LINE, undoRequestOf, type ContactButton } from './contactModel'

const NONE = { replied_elsewhere: false, close: false, drop: false }
const ALL = { replied_elsewhere: true, close: true, drop: true }
const reply = (over: Partial<ContactReplyView> = {}): ContactReplyView => ({
  id: 'reply_request-aaa111', title: '返事', state: 'open', version: 4, assignee: 'u-me', due: '2026-12-02', guidelineDue: null,
  waitUntil: null, drafts: [], may: ALL, ...over,
})
const contact = (replies: ContactReplyView[], tasks: ContactView['tasks'] = [], over: Partial<ContactView['interaction']> = {}): ContactView => ({
  interaction: { id: 'interaction-bbb222', title: 'A社 見積のご相談', state: 'handled', version: 7, assignee: 'u-me', maySettle: false, ...over },
  replyRequests: replies, tasks,
})
const labels = (bs: readonly (ContactButton | null)[]) => bs.map(b => b?.label ?? null)

test('the button follows the reply\'s state: 返事が要る ［返した］, 返事待ち ［済んだ（もう待たない）］, 確かめ中 ［済んだ］ — each the server\'s finishing action', () => {
  const open = contactLook(contact([reply({ state: 'open' })]))
  assert.deepEqual([open.main?.label, (open.main as Extract<ContactButton, { kind: 'finish' }>).end], ['返した', 'replied_elsewhere'])
  assert.equal(open.status.word, '返事が要る（期限 12/2）')
  const waiting = contactLook(contact([reply({ state: 'waiting_reply', waitUntil: '2026-12-05' })]))
  assert.deepEqual([waiting.main?.label, (waiting.main as Extract<ContactButton, { kind: 'finish' }>).end], ['済んだ（もう待たない）', 'close'])
  assert.equal(waiting.status.word, '返事待ち（12/5 に追いかけ）')
  const checking = contactLook(contact([reply({ state: 'checking' })]))
  assert.deepEqual([checking.main?.label, (checking.main as Extract<ContactButton, { kind: 'finish' }>).end], ['済んだ', 'close'])
  assert.equal(checking.status.word, '返事が来ました・確かめています')
})

test('only the buttons the server says the member may press are shown: none for someone else\'s reply, none the server did not allow', () => {
  // Someone else's (the server answers no `may`): read only, named when the list knows the name.
  const other = contactLook(contact([reply({ assignee: 'u-tanaka', may: NONE })]), id => (id === 'u-tanaka' ? '田中' : null))
  assert.equal(other.main, null)
  assert.deepEqual(other.menu, [])
  assert.deepEqual(other.others, ['田中さんが返します（期限 12/2）'])
  assert.equal(other.status.word, '田中さんが返します（期限 12/2）')
  // May end it but not 「もう返した」: the state's main button is not offered, the drop alone stays in 「…」.
  const onlyDrop = contactLook(contact([reply({ may: { replied_elsewhere: false, close: false, drop: true } })]))
  assert.equal(onlyDrop.main, null)
  assert.deepEqual(labels(onlyDrop.menu), ['返事は要らなくなった', 'わけを書いて返事をしない'])
  // 返事待ち without `close` allowed: no ［済んだ（もう待たない）］.
  const noClose = contactLook(contact([reply({ state: 'waiting_reply', may: { replied_elsewhere: true, close: false, drop: false } })]))
  assert.equal(noClose.main, null)
  assert.deepEqual(noClose.menu, [])
  // A finished one has no button at all.
  assert.equal(contactLook(contact([reply({ state: 'closed', may: NONE })])).main, null)
})

// Small-fix memo 52: 「ほかで返した」 is one press beside the main button, not hidden in 「…」.
test('with a draft, ［下書きを確かめて送る］ is the main button and ［ほかで返した］ is shown beside it (one press, no reason)', () => {
  const look = contactLook(contact([reply({ drafts: [{ id: 'outbound_message-ccc333', version: 2 }] })]))
  assert.deepEqual(look.main, { kind: 'checkDraft', draftId: 'outbound_message-ccc333', label: '下書きを確かめて送る', hint: '宛先と中身を確かめてから送ります' })
  const aside = look.aside as Extract<ContactButton, { kind: 'finish' }>
  assert.deepEqual([aside.label, aside.end, aside.asksReason], ['ほかで返した', 'replied_elsewhere', undefined])
  assert.match(aside.hint ?? '', /下書きは送らずに片づけます（取り消すと戻ります）/)
  assert.deepEqual(labels(look.menu), ['返事は要らなくなった', 'わけを書いて返事をしない'])
  // Without a draft there is one button only (［返した］ is the main one).
  assert.equal(contactLook(contact([reply()])).aside, null)
  assert.equal(look.status.word, '下書きがあります（期限 12/2）')
})

// Small-fix memo 51: the card draws the draft itself as its reply box, so its ［送る］ is the one main press — a second
// main button ［下書きを確かめて送る］ beside it would be two ways to send; ［ほかで返した］ and the menu stay as they are (#1071).
test('drafts shown in the card: the first draft is the reply box, no ［下書きを確かめて送る］, ［ほかで返した］ and the menu unchanged', () => {
  const two = [{ id: 'outbound_message-ccc333', version: 2 }, { id: 'outbound_message-ddd444', version: 1 }]
  const look = contactLook(contact([reply({ drafts: two })]), undefined, true)
  assert.deepEqual(look.replyBox, { draftId: 'outbound_message-ccc333', preparing: false })
  assert.equal(look.main, null)
  assert.deepEqual([look.aside?.label, (look.aside as Extract<ContactButton, { kind: 'finish' }>).end], ['ほかで返した', 'replied_elsewhere'])
  assert.deepEqual(labels(look.menu), ['返事は要らなくなった', 'わけを書いて返事をしない'])
  assert.deepEqual(look.reply?.lines, ['期限 12/2', 'ほかにも下書きが 1 件あります'])
  // Not the member's to answer, or waiting for their answer: no reply box.
  assert.equal(contactLook(contact([reply({ drafts: two, assignee: 'u-tanaka', may: NONE })]), undefined, true).replyBox, null)
  assert.equal(contactLook(contact([reply({ drafts: two, state: 'waiting_reply' })]), undefined, true).replyBox, null)
  // The inbox's rows (no card) keep the draft's own button.
  assert.equal(contactLook(contact([reply({ drafts: two })])).replyBox, null)
})

// Owner 2026-12-02 (0.7.2): a 返事が要る card with no AI draft showed only ［返した］ and 「…」 — no way to reply from it.
test('no draft yet: the card still has a reply box to write in, ［ほかで返した］ beside it, the menu unchanged', () => {
  for (const state of ['open', 'preparing'] as const) {
    const look = contactLook(contact([reply({ state })]), undefined, true)
    assert.deepEqual(look.replyBox, { draftId: null, preparing: state === 'preparing' })
    // The box's ［送る］ is the main press: ［返した］ is not a second main button, it stays beside it as ［ほかで返した］.
    assert.equal(look.main, null)
    assert.deepEqual([look.aside?.label, (look.aside as Extract<ContactButton, { kind: 'finish' }>).end], ['ほかで返した', 'replied_elsewhere'])
    // No draft exists, so its hint does not speak of one left unsent.
    assert.doesNotMatch(look.aside?.hint ?? '', /下書き/)
    assert.deepEqual(labels(look.menu), ['返事は要らなくなった', 'わけを書いて返事をしない'])
  }
  // Someone else's, 返事待ち, 確かめ中 and finished ones: no box (nothing is the member's to write now).
  assert.equal(contactLook(contact([reply({ assignee: 'u-tanaka', may: NONE })]), undefined, true).replyBox, null)
  for (const state of ['waiting_reply', 'checking', 'closed'] as const) {
    assert.equal(contactLook(contact([reply({ state, ...(state === 'closed' ? { may: NONE } : {}) })]), undefined, true).replyBox, null)
  }
  // Without the box drawn (the inbox's rows) ［返した］ stays the main button.
  assert.equal((contactLook(contact([reply()])).main as Extract<ContactButton, { kind: 'finish' }>).label, '返した')
})

test('one press sends both parts at the versions the card read; ［取り消す］ sends both entries back', () => {
  const view = contact([reply()])
  const main = contactLook(view).main as Extract<ContactButton, { kind: 'finish' }>
  assert.deepEqual(finishRequestOf(view, main), {
    interaction: { expectedVersion: 7 },
    replyRequest: { id: 'reply_request-aaa111', expectedVersion: 4, action: 'replied_elsewhere' },
  })
  // Small-fix memo 52: ［返事は要らなくなった］ asks nothing and sends the app's note (the type's `drop` needs one);
  // ［わけを書いて返事をしない］ sends what the member wrote instead.
  const [drop, dropWithReason] = contactLook(view).menu as Array<Extract<ContactButton, { kind: 'finish' }>>
  assert.deepEqual([drop.end, drop.asksReason], ['drop', undefined])
  assert.equal(NO_REPLY_NOTE, '返事は要らない')
  assert.deepEqual(finishRequestOf(view, drop)?.replyRequest, { id: 'reply_request-aaa111', expectedVersion: 4, action: 'drop', note: '返事は要らない' })
  assert.deepEqual([dropWithReason.end, dropWithReason.asksReason], ['drop', true])
  assert.equal(finishRequestOf(view, dropWithReason, '  電話で話がつきました ')?.replyRequest.note, '電話で話がつきました')
  // Both parts written: both entries taken back, each at the record's version now.
  assert.deepEqual(undoRequestOf({
    interaction: { recordId: 'interaction-bbb222', outcome: 'done', state: 'handled', recordVersion: 8, version: 8 },
    replyRequest: { recordId: 'reply_request-aaa111', outcome: 'done', state: 'closed', recordVersion: 5, version: 5 },
  }), { interaction: { version: 8, expectedVersion: 8 }, replyRequest: { id: 'reply_request-aaa111', version: 5, expectedVersion: 5 } })
  // The contact was over already (`unchanged`): only the 返事のお願い is taken back.
  assert.deepEqual(undoRequestOf({
    interaction: { recordId: 'interaction-bbb222', outcome: 'unchanged', state: 'handled', recordVersion: 7, version: null },
    replyRequest: { recordId: 'reply_request-aaa111', outcome: 'done', state: 'closed', recordVersion: 5, version: 5 },
  }), { replyRequest: { id: 'reply_request-aaa111', version: 5, expectedVersion: 5 } })
})

test('a refusal says nothing changed (both or neither), in the member\'s words; offline says to check what is shown', () => {
  const refused = (code: string | null, extra: Partial<{ offline: boolean; gone: boolean; error: string }> = {}) =>
    ({ success: false as const, offline: false, gone: false, code, part: 'interaction' as const, error: 'サーバーの言葉です。', ...extra })
  assert.match(refusalWords(refused('VERSION_CONFLICT'), 'finish'), /先に変えたため、どちらも変えていません/)
  assert.match(refusalWords(refused('CHANGED_SINCE'), 'undo'), /取り消せませんでした（どちらもそのままです）/)
  assert.match(refusalWords(refused('NOT_THIS_CONTACT'), 'finish'), /この連絡のものではなくなりました/)
  assert.equal(refusalWords(refused('FEATURE_OFF'), 'finish'), 'サーバーの言葉です。どちらも変えていません')
  assert.match(refusalWords(refused(null, { offline: true, error: 'つながりません' }), 'finish'), /届いたかどうかは/)
  assert.equal(refusalWords(refused(null, { gone: true }), 'finish'), 'この連絡は、もう見られません')
})

test('a contact whose reply is over but a やること is left goes to 「確認したもの」 and says how many are left', () => {
  const tasks = [
    { id: 'task-ddd444', title: '経費を承認する', state: 'todo', version: 2, assignee: 'u-me' },
    { id: 'task-eee555', title: '資料を送る', state: 'done', version: 3, assignee: 'u-me' },
  ]
  const over = contact([reply({ state: 'closed', may: NONE })], tasks)
  assert.equal(contactPlace(over), 'seen')
  assert.equal(contactLook(over).leftWork, '返事は済みました・やることが 1 件残っています')
  assert.equal(contactLook(over).status.word, '返事は済みました・やることが 1 件残っています')
  // Still replying, or nothing left to do, or never a reply: where its notices put it.
  assert.equal(contactPlace(contact([reply()], tasks)), null)
  assert.equal(contactPlace(contact([reply({ state: 'closed', may: NONE })], [tasks[1]])), null)
  assert.equal(contactPlace(contact([], tasks)), null)
})

test('a 確認待ち contact with no 返事のお願い of the member\'s offers ［済んだ］ and ［やることにしない］ — only when the server says they may settle it', () => {
  const unsure = contactLook(contact([], [], { state: 'unsure', maySettle: true }))
  assert.deepEqual([unsure.main, unsure.aside].map(b => (b?.kind === 'act' ? [b.action, b.label] : null)), [['settle', '済んだ'], ['drop', 'やることにしない']])
  // Not theirs to decide (the server's `maySettle` false): read only.
  const notMine = contactLook(contact([], [], { state: 'unsure', maySettle: false }))
  assert.deepEqual(labels([notMine.main, notMine.aside]), [null, null])
  // A 返事のお願い of theirs is open: its own buttons, not these.
  const withReply = contactLook(contact([reply({ state: 'open' })], [], { state: 'unsure', maySettle: true }))
  assert.equal(withReply.main?.kind, 'finish')
})

// One flow, one card (inbox.md): a draft the member touched and the flow outdated says so under the box; the put-away
// drafts are offered back.
test('the reply box\'s draft marked 古いかも gets the line under the box; put-away drafts are listed with ［戻す］', () => {
  const stale = contactLook(contact([reply({ drafts: [{ id: 'outbound_message-ccc333', version: 2, stale: true }] })]), undefined, true)
  assert.equal(stale.replyBox?.draftId, 'outbound_message-ccc333')
  assert.equal(stale.staleLine, STALE_DRAFT_LINE)
  const fresh = contactLook(contact([reply({ drafts: [{ id: 'outbound_message-ccc333', version: 2 }] })]), undefined, true)
  assert.equal(fresh.staleLine, null)
  const tidied = contactLook({ ...contact([reply()]), tidiedDrafts: [{ id: 'outbound_message-ddd444', version: 3 }] }, undefined, true)
  assert.deepEqual(tidied.tidied, [{ id: 'outbound_message-ddd444', version: 3 }])
  assert.deepEqual(contactLook(contact([reply()])).tidied, [])
})

// H09 (audit 12-17): the app has no list of the messages the member set aside, so neither the button's hint nor the line
// after the press may send them to one (they undo it with ［取り消す］ on that line).
test('［やることにしない］ never points to a list the app does not have', () => {
  const unsure = contactLook(contact([], [], { state: 'unsure', maySettle: true }))
  const hint = unsure.aside?.kind === 'act' ? unsure.aside.hint ?? '' : ''
  assert.ok(hint.length > 0)
  for (const words of [hint, ACTED_WORDS.drop]) assert.doesNotMatch(words, /一覧/)
})
