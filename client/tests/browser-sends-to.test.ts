// The waiting card's address line (shared/browser-line-writes.ts sendsTo): the whole address stays, the method's name does
// not, and a write that deletes is still told apart.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_WRITE_CARD_WORDS as W } from '../shared/browser-line-writes'

void test('the site and the whole address; a deletion says so', () => {
  assert.equal(W.sendsTo('a.example.test', 'POST /orders/{n}?tab=new'), '送り先：a.example.test（/orders/{n}?tab=new）')
  assert.equal(W.sendsTo('a.example.test', 'DELETE /orders/{n}'), '送り先：a.example.test（/orders/{n}）・消す操作です')
})
