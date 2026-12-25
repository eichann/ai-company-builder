// The waiting card's top line and its address (shared/browser-frame-writes.ts workWaitingLine): the whole address and what the write does
// there, from the frame itself — a deletion the site is told of inside a POST (`_method`) says so too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { workWaitingLine } from '../shared/browser-frame-writes'

void test('the address whole, and what is done there by the method the site acts on', () => {
  const line = (method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', fields: Record<string, string> = {}, query: string | null = null) => workWaitingLine({ method, path: '/orders/{n}', query, fields })
  assert.deepEqual(line('POST'), { does: '送る（作る・保存する）', address: '/orders/{n}' })
  assert.deepEqual(line('POST', {}, 'tab=new'), { does: '送る（作る・保存する）', address: '/orders/{n}?tab=new' })
  assert.deepEqual(line('PUT'), { does: '置き換える', address: '/orders/{n}' })
  assert.deepEqual(line('PATCH'), { does: '一部を変える', address: '/orders/{n}' })
  assert.deepEqual(line('DELETE'), { does: '消す', address: '/orders/{n}' })
  assert.deepEqual(line('POST', { _method: 'DELETE' }), { does: '消す', address: '/orders/{n}' })
  assert.deepEqual(line('POST', { _method: 'PUT' }), { does: '置き換える', address: '/orders/{n}' })
})
