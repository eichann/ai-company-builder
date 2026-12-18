// The まとまり a member may choose from (tasks:bundles, tasks-ui.md "What a chooser lists"). Guards: a business
// plugin's hundreds of 案件 never push the プロジェクト out; only the member's own of those are listed, the rest are
// found by name on the server; an older server without the kinds lists as before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTasksApi } from '../electron/features/tasks/ipc'

const TYPES = [
  { name: 'project', label: 'プロジェクト', implements: ['bundle'], states: ['active', 'done'], final: ['done'], fields: { owner: { kind: 'person', source: 'server' } } },
  { name: 'deal', label: '案件', implements: ['bundle'], states: ['open', 'won'], final: ['won'], fields: { owner: { kind: 'person', source: 'server' } } },
  { name: 'task', label: 'タスク', implements: ['request'], states: ['todo'], final: [], fields: {} },
]
interface Row { id: string; type: string; title: string; state: string; fields: { owner?: string } }
const row = (type: string, n: number, title: string, owner?: string, state = type === 'deal' ? 'open' : 'active'): Row => ({ id: `${type}-${String(n).padStart(6, '0')}`, type, title, state, fields: owner ? { owner } : {} })
/** The server: newest first (the 案件 were just brought in), at most `limit` a page. */
const ROWS = [
  ...Array.from({ length: 300 }, (_, i) => row('deal', i, `お客さん${i} 研修`, i === 250 ? 'me' : 'other')),
  ...Array.from({ length: 205 }, (_, i) => row('project', i, `取り組み${i}`, i === 204 ? 'me' : undefined)),
  row('project', 900, '終わった取り組み', 'me', 'done'),
]

function harness(opts: { kinds?: boolean; failFrom?: number } = {}) {
  const queries: Array<Record<string, unknown>> = []
  const api = createTasksApi({
    baseUrl: () => 'https://acb.test', cookies: () => ['s=1'], log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname.replace('/api/companies/co1', '')
      const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 })
      if (path === '/api/me') return json({ id: 'me' })
      if (path === '/records/types') return json({ types: TYPES.map(definition => ({ definition })) })
      if (path === '/records/bundle-kinds' && opts.kinds !== false) {
        const core = { type: 'project', name: 'プロジェクト', source: 'core' }
        return json({ core, departments: [], kinds: [core, { type: 'deal', name: '案件', source: 'plugin' }] })
      }
      if (path === '/records/query') {
        const q = JSON.parse(String(init.body)) as { type?: string; state?: string[]; fields?: { owner?: string }; text?: string; limit: number; offset?: number }
        queries.push(q)
        if (opts.failFrom !== undefined && queries.length > opts.failFrom) return new Response('{}', { status: 500 })
        const hit = ROWS.filter(r => (!q.type || r.type === q.type) && (!q.state || q.state.includes(r.state)) && (!q.fields?.owner || r.fields.owner === q.fields.owner) && (!q.text || r.title.includes(q.text)))
        return json({ total: hit.length, records: hit.slice(q.offset ?? 0, (q.offset ?? 0) + q.limit) })
      }
      return new Response('{}', { status: 404 })
    }) as unknown as typeof fetch,
  })
  return { api, queries }
}

test('every プロジェクト is listed first whatever the number of 案件, of which only the member\'s own', async () => {
  const r = await harness().api.bundles('co1')
  assert.ok(r.success)
  assert.equal(r.bundles.length, 206)
  assert.equal(r.bundles[0].title, '取り組み204')
  assert.ok(r.bundles.slice(0, 205).every(b => b.typeLabel === 'プロジェクト'))
  assert.deepEqual(r.bundles[205], { id: 'deal-000250', title: 'お客さん250 研修', typeLabel: '案件' })
  assert.deepEqual(r.byName, ['案件'])
  assert.ok(!r.bundles.some(b => b.title === '終わった取り組み'))
})

test('a name is searched on the server, across every kind', async () => {
  const h = harness()
  const r = await h.api.bundles('co1', ' お客さん299 ')
  assert.deepEqual(r, { success: true, bundles: [{ id: 'deal-000299', title: 'お客さん299 研修', typeLabel: '案件' }] })
  assert.equal(h.queries.length, 1)
  // Longer than the server searches by: cut, never refused.
  await h.api.bundles('co1', 'あ'.repeat(300))
  assert.equal((h.queries[1].text as string).length, 100)
})

test('an older server without the kinds lists them all, the プロジェクト still first', async () => {
  const r = await harness({ kinds: false }).api.bundles('co1')
  assert.ok(r.success)
  assert.equal(r.bundles[0].title, '取り組み204')
  assert.equal(r.bundles.length, 505)
  assert.equal(r.byName, undefined)
})

test('a page that cannot be read is said, never a list cut short', async () => {
  assert.equal((await harness({ failFrom: 2 }).api.bundles('co1')).success, false)
})
