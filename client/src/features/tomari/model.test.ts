// 「とまりが覚えていること」's records (とまり design §4-3): a record the member can no longer read shows no title — it is only
// counted — and one read as readable shows the title the server answered now.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { callKeyOpens, compactionLines, isTalkSendKey, memoRows, TOMARI_SHORT_ANSWER_CHARS, tomariShortAnswer, type TalkKeyInput } from './model'
import { plainPreviewText } from '../../../shared/chat-history-summary'

const look = (id: string, title: string) => ({ own: { id, title, thing: 'task' as const, typeLabel: null, kindName: 'やること' }, bundle: null })

test('a memo line names only the records the member reads now; the others are counted, never named', () => {
  const view = { memo: [{ id: 'l1', text: '見積もりは税込', recordIds: ['task-a', 'task-gone'] }, { id: 'l2', text: '同じ記録', recordIds: ['task-gone'] }] }
  const { rows, unreadable } = memoRows(view, { 'task-a': look('task-a', '新TMの見積もり'), 'task-gone': null })
  assert.deepEqual(rows[0].records, [{ id: 'task-a', title: '新TMの見積もり' }])
  assert.deepEqual(rows[1].records, [])
  assert.equal(unreadable, 1, 'one record no longer readable, counted once')
  assert.equal(memoRows(view, undefined).unreadable, 0, 'nothing is counted before the titles were read')
})

test('「ここで覚え直しました」 goes after the member\'s message of that turn, or before the first when not known', () => {
  const lines = compactionLines({ compactions: [{ afterMessageId: 'm2', at: Date.UTC(2026, 10, 30, 9, 10) }, { afterMessageId: null, at: 0 }] })
  assert.match(lines.get('m2') ?? '', /^ここで覚え直しました（/)
  assert.ok(lines.has(''))
})

// ── T11: the ways to call とまり ──
const press = (over: Partial<TalkKeyInput> = {}): TalkKeyInput =>
  ({ key: ' ', code: 'Space', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true, ...over })
const MAC_KEY = { code: 'Space', meta: true, ctrl: false, alt: false, shift: true }
const nowhere = { dialogOpen: false, inField: false }

test('the box sends on ⌘Enter / Ctrl+Enter only, never on plain Enter or the Enter that confirms a conversion', () => {
  const enter = (over: Partial<TalkKeyInput>) => press({ key: 'Enter', code: 'Enter', shiftKey: false, ...over })
  assert.ok(isTalkSendKey(enter({})))
  assert.ok(isTalkSendKey(enter({ metaKey: false, ctrlKey: true })))
  assert.equal(isTalkSendKey(enter({ metaKey: false })), false, 'plain Enter is a new line')
  assert.equal(isTalkSendKey(enter({ isComposing: true })), false, 'composing')
  assert.equal(isTalkSendKey(enter({ keyCode: 229 })), false, 'the IME handles it')
  assert.equal(isTalkSendKey(enter({ repeat: true })), false, 'a held key')
})

test('the call key opens the strip only on exactly that key, and never takes what belongs to typing', () => {
  assert.ok(callKeyOpens(press(), MAC_KEY, nowhere))
  assert.ok(callKeyOpens(press(), MAC_KEY, { dialogOpen: false, inField: true }), 'from a field too: the key needs ⌘')
  assert.equal(callKeyOpens(press({ shiftKey: false }), MAC_KEY, nowhere), false, 'another modifier set is another key')
  assert.equal(callKeyOpens(press({ isComposing: true }), MAC_KEY, nowhere), false, 'composing')
  assert.equal(callKeyOpens(press({ keyCode: 229 }), MAC_KEY, nowhere), false, 'the IME handles it')
  assert.equal(callKeyOpens(press({ repeat: true }), MAC_KEY, nowhere), false, 'held')
  assert.equal(callKeyOpens(press({ defaultPrevented: true }), MAC_KEY, nowhere), false, 'a field or a shortcut took it')
  assert.equal(callKeyOpens(press(), MAC_KEY, { dialogOpen: true, inField: false }), false, 'a dialog keeps its keys')
  const altGr = { code: 'KeyQ', meta: false, ctrl: true, alt: true, shift: false }
  const q = press({ key: '@', code: 'KeyQ', metaKey: false, ctrlKey: true, altKey: true, shiftKey: false })
  assert.ok(callKeyOpens(q, altGr, nowhere))
  assert.equal(callKeyOpens(q, altGr, { dialogOpen: false, inField: true }), false, 'AltGr types a character in a field')
})

test('the short answer is the reply\'s plain words, cut; a reply of no words is empty', () => {
  assert.equal(tomariShortAnswer('**見積もり**は\n\n- 12/2 です', plainPreviewText), '見積もりは 12/2 です')
  const long = tomariShortAnswer('あ'.repeat(TOMARI_SHORT_ANSWER_CHARS + 10), plainPreviewText)
  assert.equal(long.length, TOMARI_SHORT_ANSWER_CHARS + 1)
  assert.ok(long.endsWith('…'))
  assert.equal(tomariShortAnswer('```acb-slide\n<div>x</div>\n```', plainPreviewText), '')
})
