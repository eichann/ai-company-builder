// The waiting card's top line (shared/browser-frame-writes.ts workWaitingLine): the whole address and what the write does
// there, from the frame itself — a deletion the site is told of inside a POST (`_method`) says so too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workWaitingLine } from '../shared/browser-frame-writes'

void test('the address whole, and what is done there by the method the site acts on', () => {
  const line = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', fields: Record<string, string> = {}, query: string | null = null) => workWaitingLine({ method, path: '/orders/{n}', query, fields })
  assert.equal(line('POST'), '（/orders/{n}）・すること：送る（作る・保存する）')
  assert.equal(line('POST', {}, 'tab=new'), '（/orders/{n}?tab=new）・すること：送る（作る・保存する）')
  assert.equal(line('PUT'), '（/orders/{n}）・すること：置き換える')
  assert.equal(line('PATCH'), '（/orders/{n}）・すること：一部を変える')
  assert.equal(line('DELETE'), '（/orders/{n}）・すること：消す')
  assert.equal(line('POST', { _method: 'DELETE' }), '（/orders/{n}）・すること：消す')
  assert.equal(line('POST', { _method: 'PUT' }), '（/orders/{n}）・すること：置き換える')
})
