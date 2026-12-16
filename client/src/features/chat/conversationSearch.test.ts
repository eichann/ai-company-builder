// ⌘F within a consultation (chat UI memo 2026-12-16 items 4–6): a hit in an old message is found (not only the drawn
// window), the app's instructions to the AI are never searched, and a long consultation is told once it is long.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { UIMessage } from 'ai'
import { conversationHits } from './conversationSearch'
import { isLongConsultation, LONG_CONSULTATION_MESSAGES } from './consultationLength'
import { editedQueue, movedQueue } from './queuedSends'

const msg = (id: string, role: 'user' | 'assistant', text: string, metadata?: unknown): UIMessage =>
  ({ id, role, parts: [{ type: 'text', text }], ...(metadata ? { metadata } : {}) }) as UIMessage

test('every message is searched, newest first, full-width and case folded', () => {
  const messages = [msg('m1', 'user', '単価は１２，８００円で'), ...Array.from({ length: 200 }, (_, i) => msg(`x${i}`, 'assistant', 'ほかの話')), msg('m2', 'assistant', '単価 12,800 円で合意')]
  assert.deepEqual(conversationHits(messages, '12,800'), ['m2', 'm1'])
  assert.deepEqual(conversationHits(messages, '   '), [])
})

test('the app\'s instruction to the AI is not something the member reads, so it is never a hit', () => {
  const messages = [msg('i', 'user', '内部の指示 12,800', { appInstruction: { kind: 'task', recordId: 'task-0000aa', title: 't' } })]
  assert.deepEqual(conversationHits(messages, '12,800'), [])
})

test('a consultation is long from 120 messages, or from its words alone', () => {
  assert.equal(isLongConsultation(Array.from({ length: LONG_CONSULTATION_MESSAGES - 1 }, (_, i) => msg(`m${i}`, 'user', 'はい'))), false)
  assert.equal(isLongConsultation(Array.from({ length: LONG_CONSULTATION_MESSAGES }, (_, i) => msg(`m${i}`, 'user', 'はい'))), true)
  assert.equal(isLongConsultation([msg('big', 'assistant', 'あ'.repeat(150_000))]), true)
})

test('a waiting message is put right without losing its images, and an edited one is no longer the member\'s pressed words', () => {
  const file = new File(['x'], 'a.png')
  const queue = [{ text: 'A', files: [file], ownWordsMark: 'mark-1' }, { text: 'B' }]
  const edited = editedQueue(queue, 0, 'A2')
  assert.equal(edited[0].text, 'A2')
  assert.deepEqual(edited[0].files, [file])
  assert.equal(edited[0].ownWordsMark, undefined)
  assert.deepEqual(editedQueue(queue, 0, '  '), queue, 'empty words are refused: 取り消す is for that')
  assert.deepEqual(movedQueue(queue, 1, -1).map(q => q.text), ['B', 'A'])
  assert.deepEqual(movedQueue(queue, 0, -1).map(q => q.text), ['A', 'B'])
})
