// Messages waiting above the input while the AI works (chat UI memo 2026-12-16 item 4): put right without losing their
// images, moved by a drag or the keyboard, and a chip whose 「今の作業に伝える」 did not reach the AI keeps its place.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editedQueue, insertedQueue, movedQueue, steerable } from './queuedSends'

test('a waiting message is put right without losing its images, and an edited one is no longer the member\'s pressed words', () => {
  const file = new File(['x'], 'a.png')
  const queue = [{ text: 'A', files: [file], ownWordsMark: 'mark-1' }, { text: 'B' }]
  const edited = editedQueue(queue, 0, 'A2')
  assert.equal(edited[0].text, 'A2')
  assert.deepEqual(edited[0].files, [file])
  assert.equal(edited[0].ownWordsMark, undefined)
  assert.deepEqual(editedQueue(queue, 0, '  '), queue, 'empty words are refused: 消す is for that')
})

test('a waiting message moves to the place it is dropped on; a place outside the queue moves nothing', () => {
  const queue = [{ text: 'A' }, { text: 'B' }, { text: 'C' }]
  assert.deepEqual(movedQueue(queue, 2, 0).map(q => q.text), ['C', 'A', 'B'])
  assert.deepEqual(movedQueue(queue, 0, 1).map(q => q.text), ['B', 'A', 'C'])
  assert.deepEqual(movedQueue(queue, 0, -1).map(q => q.text), ['A', 'B', 'C'])
  assert.deepEqual(movedQueue(queue, 2, 3).map(q => q.text), ['A', 'B', 'C'])
})

test('a chip that did not reach the AI goes back to its place, or the end when the queue got shorter meanwhile', () => {
  const queue = [{ text: 'A' }, { text: 'C' }]
  assert.deepEqual(insertedQueue(queue, { text: 'B' }, 1).map(q => q.text), ['A', 'B', 'C'])
  assert.deepEqual(insertedQueue(queue, { text: 'B' }, 9).map(q => q.text), ['A', 'C', 'B'])
})

test('only words can be told to the running work: a message with an image or a file waits for the turn', () => {
  assert.equal(steerable({ text: '価格表は10月版で' }), true)
  assert.equal(steerable({ text: 'これも見て', files: [new File(['x'], 'a.png')] }), false)
  assert.equal(steerable({ text: 'これも見て', filePaths: ['営業部/見積.md'] }), false)
})
