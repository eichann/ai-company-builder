// viewers:get (electron/features/viewers/ipc.ts): the company id from the renderer goes into the
// server URL, so one that could change the path — or a list the server would refuse — never
// reaches the server; what the server answers is handed on unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createViewersApi } from '../electron/features/viewers/ipc'

function api() {
  const calls: Array<{ url: string; body?: string }> = []
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: init.body as string | undefined })
    return new Response(JSON.stringify({ data: { records: {}, files: { '営業部/a.md': { kind: 'company', text: '会社のみんな', count: 3 } } } }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof globalThis.fetch
  return { calls, viewers: createViewersApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, log: { warn() {} } }) }
}

test('a path-changing company id or a list the server would refuse never reaches the server', async () => {
  const { calls, viewers } = api()
  const tooMany = Array.from({ length: 201 }, (_, i) => `task-${i}`)
  for (const [companyId, query] of [['../admin', { files: ['a.md'] }], ['c%2F..', {}], ['c1', { records: tooMany }], ['c1', { files: [1] }], ['c1', null]] as const) {
    const r = await viewers.get(companyId, query)
    assert.equal(r.success === false && r.code, 'BAD_REQUEST')
  }
  assert.deepEqual(calls, [])
  const r = await viewers.get('c1', { files: ['営業部/a.md'] })
  assert.equal(r.success && r.answer.files['営業部/a.md'].text, '会社のみんな')
  assert.deepEqual(calls.map(c => [c.url, c.body]), [['https://acb.example/api/companies/c1/viewers', '{"records":[],"files":["営業部/a.md"]}']])
})

// viewers:canOpen (とまり design N19, piece U5): only a company path reaches the server, and only ids that were asked come
// back — a server answer naming anyone else, or a `linkable` that is not exactly true, is not believed.
test('canOpen: a path off the company folder never leaves this PC; an answer is trusted only for the ids asked', async () => {
  const calls: string[] = []
  let data: unknown = { canOpen: ['u-sato', 'u-other'], linkable: 'yes' }
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push(`${url} ${init.body as string}`)
    return new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof globalThis.fetch
  const viewers = createViewersApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, log: { warn() {} } })
  for (const [path, ids] of [['/Users/me/x.md', ['u-sato']], ['../x.md', ['u-sato']], ['営業部/a.md', ['../u']], ['営業部/a.md', 'u-sato']] as const) {
    const r = await viewers.canOpen('c1', path, ids)
    assert.equal(r.success === false && r.code, 'BAD_REQUEST', String(path))
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(await viewers.canOpen('c1', '営業部/a.md', ['u-sato']), { success: true, canOpen: ['u-sato'], linkable: false })
  data = { canOpen: ['u-sato'], linkable: true }
  assert.deepEqual(await viewers.canOpen('c1', '営業部/a.md', ['u-sato']), { success: true, canOpen: ['u-sato'], linkable: true })
  assert.equal(calls[0], 'https://acb.example/api/companies/c1/viewers/can-open {"path":"営業部/a.md","userIds":["u-sato"]}')
})
