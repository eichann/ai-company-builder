// The top of a 連絡's card (small-fix memo 51). Protects: the message shown is the other side's newest one — after the
// member replied in the thread, their own reply never stands in for the message that came.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { incomingMessageOf, type ThreadMessageView } from '../shared/threads'

const m = (id: string, mine: boolean): ThreadMessageView =>
  ({ id, fromName: mine ? null : '鈴木', fromAddress: null, to: [], cc: [], at: null, subject: null, text: id, truncated: false, mine })

test('the newest message the other side wrote, never the member\'s own reply after it', () => {
  assert.equal(incomingMessageOf([m('a', false), m('b', false), m('c', true)])?.id, 'b')
  assert.equal(incomingMessageOf([m('a', false)])?.id, 'a')
  // Only the member's own (a thread the member started): the newest of all; none: nothing.
  assert.equal(incomingMessageOf([m('a', true), m('b', true)])?.id, 'b')
  assert.equal(incomingMessageOf([]), null)
})
