// The やること / 案件 a consultation is about (「AIへの相談」's search and rows, and 探す): read by
// main with the member's session as a plain read, its own やること before its 案件, and a record
// the member cannot read is never there to show.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordViewsApi } from '../electron/features/record-views/ipc'
import { consultationLinkedRecord, consultationTopicOf, MAX_TOPIC_IDS } from '../shared/consultation-topics'
import { recordTopicOf, type RecordDetail } from '../../shared/types/records'

const summary = (id: string, type: string, title: string) => ({ id, type, typeVersion: 1, title, summary: '', path: null, state: 'todo', fields: {}, version: 1, updatedAt: '2026-11-01' })
const BUNDLE_DEF = { name: 'deal', label: '案件', implements: ['bundle'] }
const TASK = { record: summary('task-0000aa', 'task', '見積書を作り直す'), links: [{ name: 'bundle', direction: 'out', record: summary('deal-0000bb', 'deal', '株式会社サンプル') }] }
const BUNDLE = { record: summary('deal-0000bb', 'deal', '株式会社サンプル'), links: [{ name: 'bundle', direction: 'in', record: summary('task-0000aa', 'task', '見積書を作り直す') }] }

/**
 * `batch`: how the server answers `POST /records/topics` — by default as a server before it (its
 * unknown-route 404), so the single reads below decide.
 */
function harness(items: Record<string, { status: number; body?: unknown } | 'down'>, batch: (ids: string[]) => { status: number; body: unknown } | 'down' = () => ({ status: 404, body: { error: 'Not found', code: 'NOT_FOUND' } })) {
  const requests: Array<{ method: string; path: string; body?: unknown }> = []
  const api = createRecordViewsApi({
    baseUrl: () => 'https://acb.test',
    cookies: () => ['session=abc'],
    log: { warn: () => {} },
    fetch: (async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
      requests.push({ method: String(init.method ?? 'GET'), path, body })
      if (path.endsWith('/records/topics')) {
        const b = batch(body.ids)
        if (b === 'down') throw new Error('unreachable')
        return new Response(JSON.stringify(b.body), { status: b.status })
      }
      if (path.endsWith('/records/types')) return new Response(JSON.stringify({ data: { types: [{ definition: BUNDLE_DEF }] } }), { status: 200 })
      const item = items[decodeURIComponent(path.split('/').pop() ?? '')]
      if (!item || item === 'down') throw new Error('unreachable')
      return new Response(JSON.stringify(item.body ?? { error: 'x' }), { status: item.status })
    }) as unknown as typeof fetch,
  })
  return { api, requests }
}

test('a task topic is the task, with its 案件; a 案件 topic is the 案件; unreadable is null; nothing is marked opened', async () => {
  const h = harness({ 'task-0000aa': { status: 200, body: { data: TASK } }, 'deal-0000bb': { status: 200, body: { data: BUNDLE } }, 'task-0000cc': { status: 404 } })
  const answer = await h.api.topics('co1', ['task-0000aa', 'deal-0000bb', 'task-0000cc', 'task-0000aa', '../x'])
  assert.equal(answer.success, true)
  if (!answer.success) return
  const deal = { id: 'deal-0000bb', title: '株式会社サンプル', thing: 'bundle', typeLabel: '案件', kindName: '案件', stateLabel: '未着手', version: 1 }
  assert.deepEqual(answer.topics['task-0000aa'], { own: { id: 'task-0000aa', title: '見積書を作り直す', thing: 'task', typeLabel: null, kindName: 'やること', stateLabel: '未着手', version: 1 }, bundle: deal })
  assert.deepEqual(answer.topics['deal-0000bb'], { own: null, bundle: deal })
  assert.equal(answer.topics['task-0000cc'], null)
  assert.deepEqual(Object.keys(answer.topics).sort(), ['deal-0000bb', 'task-0000aa', 'task-0000cc'])
  // Each record asked once, and only read: the 「番の人が最初に開いた」 signal is the card's alone.
  assert.equal(h.requests.filter(r => r.path.includes('/records/item/')).length, 3)
  assert.deepEqual(h.requests.filter(r => (r.method !== 'GET' && !r.path.endsWith('/records/topics')) || r.path.endsWith('/opened')), [])
})

/** The batched answer a server gives for these single answers (`recordTopicOf` of each 200, null for 404). */
function batchOf(items: Record<string, { status: number; body?: unknown } | 'down'>) {
  return (ids: string[]) => ({
    status: 200,
    body: { data: { topics: Object.fromEntries(ids.flatMap(id => {
      const it = items[id]
      if (!it || it === 'down') return []
      return [[id, it.status === 200 ? recordTopicOf((it.body as { data: RecordDetail }).data) : null]]
    })) } },
  })
}

test('a server with the batched read: all records in one request, the same topics as one read per record', async () => {
  const items = { 'task-0000aa': { status: 200, body: { data: TASK } }, 'deal-0000bb': { status: 200, body: { data: BUNDLE } }, 'task-0000cc': { status: 404 } }
  const ids = ['task-0000aa', 'deal-0000bb', 'task-0000cc', 'task-0000aa', '../x']
  const single = await harness(items).api.topics('co1', ids)
  const h = harness(items, batchOf(items))
  const batched = await h.api.topics('co1', ids)
  assert.deepEqual(batched, single)
  // One request for every record, never a single read, never 「開いた」.
  const asked = h.requests.filter(r => !r.path.endsWith('/records/types'))
  assert.deepEqual(asked.map(r => [r.method, r.path.replace(/^.*\/records\//, '')]), [['POST', 'topics']])
  assert.deepEqual(asked[0].body, { ids: ['task-0000aa', 'deal-0000bb', 'task-0000cc'] })
})

test('200 records are asked in one request', async () => {
  const items: Record<string, { status: number; body?: unknown }> = {}
  const ids = Array.from({ length: 250 }, (_, i) => `task-${String(i).padStart(6, '0')}`)
  for (const id of ids) items[id] = { status: 200, body: { data: { record: summary(id, 'task', id), links: [] } } }
  const h = harness(items, batchOf(items))
  const answer = await h.api.topics('co1', ids)
  assert.ok(answer.success)
  assert.equal(Object.keys(answer.topics).length, MAX_TOPIC_IDS)
  assert.equal(h.requests.filter(r => !r.path.endsWith('/records/types')).length, 1)
})

test('records turned off answer nothing to show for each record; a malformed or missing entry is left out (asked again)', async () => {
  const off = await harness({}, () => ({ status: 404, body: { error: 'off', code: 'RECORDS_DISABLED' } })).api.topics('co1', ['task-0000aa'])
  assert.deepEqual(off, { success: true, topics: { 'task-0000aa': null } })
  const odd = await harness({}, () => ({ status: 200, body: { data: { topics: { 'task-0000aa': { record: summary('task-0000zz', 'task', 'x'), bundle: null } } } } })).api.topics('co1', ['task-0000aa', 'task-0000bb'])
  assert.deepEqual(odd, { success: true, topics: {} })
})

test('the batched read unreachable: offline at once, without one read per record', async () => {
  const h = harness({ 'task-0000aa': { status: 200, body: { data: TASK } } }, () => 'down')
  const answer = await h.api.topics('co1', ['task-0000aa'])
  assert.equal(answer.success ? null : answer.offline, true)
  assert.equal(h.requests.filter(r => r.path.includes('/records/item/')).length, 0)
  const out = harness({ 'task-0000aa': { status: 200, body: { data: TASK } } }, () => ({ status: 401, body: { error: 'x' } }))
  assert.equal((await out.api.topics('co1', ['task-0000aa'])).success, false)
  assert.equal(out.requests.filter(r => r.path.includes('/records/item/')).length, 0)
  // An app too old for the server (426, server.md "The minimum app version") is not an older server either.
  const old = harness({ 'task-0000aa': { status: 200, body: { data: TASK } } }, () => ({ status: 426, body: { error: 'x', code: 'APP_UPDATE_REQUIRED' } }))
  assert.equal((await old.api.topics('co1', ['task-0000aa'])).success, false)
  assert.equal(old.requests.filter(r => r.path.includes('/records/item/')).length, 0)
})

test('a record\'s answer says whether it is settled — one of its type\'s final states — and nothing when the type does not say (FB #54)', () => {
  const defs = new Map([['interaction', { label: '連絡', implements: [], final: ['handled', 'excluded'] }], ['deal', BUNDLE_DEF]])
  const read = (state: string, type = 'interaction') => consultationTopicOf({ record: { ...summary('interaction-0000aa', type, '見積'), state }, links: [] } as never, defs as never)
  assert.equal(read('handled').own?.final, true)
  assert.equal(read('excluded').own?.final, true)
  assert.equal(read('received').own?.final, false)
  assert.equal(read('unsure').own?.final, false)
  assert.equal(read('handled', 'task').own?.final, undefined)
})

test('a record that could not be asked is left out (asked again later), not taken as unreadable', async () => {
  const h = harness({ 'task-0000aa': { status: 200, body: { data: TASK } }, 'task-0000dd': 'down' })
  const answer = await h.api.topics('co1', ['task-0000aa', 'task-0000dd'])
  assert.ok(answer.success && !('task-0000dd' in answer.topics) && answer.topics['task-0000aa'])
  const offline = await harness({ 'task-0000dd': 'down' }).api.topics('co1', ['task-0000dd'])
  assert.equal(offline.success ? null : offline.offline, true)
})

test('the record a consultation is found by: its own やること first, its 案件 only when it has none', () => {
  const defs = new Map([['deal', BUNDLE_DEF]])
  assert.equal(consultationLinkedRecord(consultationTopicOf(TASK as never, defs))?.id, 'task-0000aa')
  assert.equal(consultationLinkedRecord(consultationTopicOf(BUNDLE as never, defs))?.id, 'deal-0000bb')
  // A task whose 案件 the member cannot read: the server leaves the link's record out.
  const alone = consultationTopicOf({ record: TASK.record, links: [{ name: 'bundle', direction: 'out' }] } as never, defs)
  assert.equal(alone.bundle, null)
  assert.equal(consultationLinkedRecord(null), null)
  assert.equal(consultationLinkedRecord({ own: null, bundle: null }), null)
})
