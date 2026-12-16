// Messages waiting above the input while the AI works (chat UI memo 2026-12-16 item 4): put right without losing their
// images, moved by a drag or the keyboard, always named by their id (never by a place that may have changed meanwhile).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editedQueue, movedQueue, queueHeld, queuedSend, steerable } from './queuedSends'

const texts = (queue: readonly { text: string }[]) => queue.map(q => q.text)

test('a waiting message is put right without losing its images, and an edited one is no longer the member\'s pressed words', () => {
  const file = new File(['x'], 'a.png')
  const queue = [{ ...queuedSend({ text: 'A', files: [file], ownWordsMark: 'mark-1' }), hold: 'editing' as const }, queuedSend({ text: 'B' })]
  const edited = editedQueue(queue, queue[0].id, 'A2\nの続き')
  assert.equal(edited[0].text, 'A2\nの続き', 'line breaks stay')
  assert.deepEqual(edited[0].files, [file])
  assert.equal(edited[0].ownWordsMark, undefined)
  assert.equal(queueHeld(edited), false, 'putting it right is over')
  const refused = editedQueue(queue, queue[0].id, '  ')
  assert.deepEqual(texts(refused), ['A', 'B'], 'empty words are refused: 消す is for that')
  assert.equal(queueHeld(refused), false)
})

test('an edit lands on the message it was opened on, even when one before it went meanwhile', () => {
  const [a, b, c] = [queuedSend({ text: 'A' }), queuedSend({ text: 'B' }), queuedSend({ text: 'C' })]
  const afterRemove = [b, c]
  assert.deepEqual(texts(editedQueue(afterRemove, b.id, 'B2')), ['B2', 'C'])
  assert.deepEqual(texts(editedQueue(afterRemove, a.id, 'A2')), ['B', 'C'], 'a message no longer there changes nothing')
})

test('a waiting message moves to the place it is dropped on; a place outside the queue moves nothing', () => {
  const queue = [queuedSend({ text: 'A' }), queuedSend({ text: 'B' }), queuedSend({ text: 'C' })]
  assert.deepEqual(texts(movedQueue(queue, queue[2].id, 0)), ['C', 'A', 'B'])
  assert.deepEqual(texts(movedQueue(queue, queue[0].id, 1)), ['B', 'A', 'C'])
  assert.deepEqual(texts(movedQueue(queue, queue[0].id, -1)), ['A', 'B', 'C'])
  assert.deepEqual(texts(movedQueue(queue, queue[2].id, 3)), ['A', 'B', 'C'])
  assert.deepEqual(texts(movedQueue(queue, 'gone', 0)), ['A', 'B', 'C'])
})

test('only words can be told to the running work: a message with an image or a file waits for the turn', () => {
  assert.equal(steerable({ text: '価格表は10月版で' }), true)
  assert.equal(steerable({ text: 'これも見て', files: [new File(['x'], 'a.png')] }), false)
  assert.equal(steerable({ text: 'これも見て', filePaths: ['営業部/見積.md'] }), false)
})
