// 任せた催促 on the task list's rows (features/tasks/ipc.ts `ownReminders`). Guards: they are laid on the rows from the member's own
// list and nobody else's, move no row, are asked for only where a type can have one, and the list never fails for them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTasksApi, type TasksDeps } from '../electron/features/tasks/ipc'
import type { ReminderRow } from '../shared/reminder-views'

const ME = 'u-me'
const ROW: ReminderRow = { is: 'before_number' }
const rec = (id: string, type: string, state: string) => ({ id, type, typeVersion: 1, title: id, summary: '', path: null, state, fields: { assignee: ME }, version: 1, updatedAt: '2026-12-15T01:00:00.000Z' })
const waits = { site_state: { label: '様子', seenOnSite: { key: 'number', means: { w: 'waiting' } } } }

async function list(own: TasksDeps['ownReminders'], o: { fields?: object } = {}) {
  const body = (path: string): unknown => {
    if (path === '/api/me') return { data: { id: ME } }
    if (path.endsWith('/records/my-turn')) return { data: { records: [rec('request-00001', 'request', 'applied'), rec('task-000001', 'task', 'todo')], total: 2 } }
    if (path.endsWith('/records/query')) return { data: { records: [] } }
    if (path.endsWith('/records/ai-turn')) return { data: { records: [] } }
    if (path.endsWith('/records/types')) return { data: { types: [{ definition: { name: 'request', label: '申請', fields: o.fields ?? waits } }, { definition: { name: 'task', label: 'やること', fields: {} } }] } }
    return null
  }
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['session=abc'], log: { warn: () => {} }, ...(own ? { ownReminders: own } : {}),
    fetch: (async (url: string) => { const b = body(new URL(url).pathname); return new Response(JSON.stringify(b), { status: b ? 200 : 404 }) }) as unknown as typeof fetch,
  })
  const r = await api.list('co1')
  assert.ok(r.success)
  return r.data.items
}
const of = (member: string) => async () => ({ member, items: [{ recordId: 'request-00001', title: '申請', row: ROW }] })

test('the member’s own 催促 stands on its record’s row, and moves no row', async () => {
  const plain = await list(undefined), items = await list(of(ME))
  assert.equal(plain[0].id, 'request-00001')
  assert.deepEqual(items, [{ ...plain[0], reminder: ROW }, ...plain.slice(1)])
})

test('another member’s, unreadable, or failing: the rows as they are without', async () => {
  const plain = await list(undefined)
  for (const own of [of('u-other'), async () => null, async () => { throw new Error('x') }]) assert.deepEqual(await list(own), plain)
})

test('where nothing on the list can have one, nobody is asked', async () => {
  let asked = 0
  await list(async () => { asked++; return null }, { fields: { state: { label: '様子' } } })
  assert.equal(asked, 0)
})
