// 「とまりが覚えていること」's records (とまり design §4-3): a record the member can no longer read shows no title — it is only
// counted — and one read as readable shows the title the server answered now.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compactionLines, memoRows } from './model'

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
