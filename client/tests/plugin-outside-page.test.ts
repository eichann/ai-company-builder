// A screen's ［外で開く］ (`ui.open { target: 'outside', recordId }`): main asks the server for the record's page on its
// outside service (`outside.page`, server/src/services/operations/outside-page.ts) and opens it in the browser through
// the guard of every outside link. The URL holds the outside id and the account: it never reaches the screen (nor the
// renderer), a screen cannot ask `outside.page` itself, and it is never logged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBridgeMessage } from '../shared/plugin-bridge'
import { createPluginBridgeApi } from '../electron/features/plugins/bridge-ipc'
import { createBridgeHost } from '../src/features/plugins/bridge-host'

const REC = 'deal-abc123'
const PAGE = 'https://app.example.com/contacts/123/record/0-3/9'
const PLUGIN = { id: 'planning', version: '0.1.0' }

function main(answer: { status: number; body: unknown }, opts: { kept?: boolean; opens?: 'fail' } = {}) {
  const sent: Array<{ url: string; body: unknown }> = []
  const opened: string[] = []
  const lines: string[] = []
  const api = createPluginBridgeApi({
    baseUrl: () => 'https://acb.example', cookies: () => ['session=s1'], isMainWindow: () => true,
    keeps: (id, version, companyId) => (opts.kept ?? true) && id === 'planning' && version === '0.1.0' && companyId === 'c1',
    log: { warn: (...a: unknown[]) => { lines.push(JSON.stringify(a)) } },
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }) as unknown as typeof fetch,
    openExternal: async url => { if (opts.opens === 'fail') throw new Error('no browser'); opened.push(url) },
  })
  return { api, sent, opened, lines }
}

test('main asks the server for the page as the frame\'s plugin, opens it, and answers the screen without it', async () => {
  const m = main({ status: 200, body: { success: true, data: { url: PAGE } } })
  assert.deepEqual(await m.api.openOutside('c1', PLUGIN, REC), { ok: true, data: null })
  assert.deepEqual(m.sent, [{ url: 'https://acb.example/api/companies/c1/plugin-bridge', body: { pluginId: 'planning', version: '0.1.0', op: 'outside.page', args: { recordId: REC } } }])
  assert.deepEqual(m.opened, [PAGE])
})

test('nothing opens unless the server answered an https page; the server\'s refusal reaches the screen as it is', async () => {
  for (const url of ['http://app.example.com/x', 'javascript:alert(1)', 'file:///etc/passwd', 'mailto:a@example.com', 'https://', 1, null, `https://app.example.com/${'a'.repeat(2001)}`]) {
    const m = main({ status: 200, body: { success: true, data: { url } } })
    const answer = await m.api.openOutside('c1', PLUGIN, REC)
    assert.equal(answer.ok, false, String(url))
    assert.deepEqual(m.opened, [], String(url))
    assert.ok(!JSON.stringify(answer).includes('app.example.com'), 'no URL in the answer')
  }
  const refused = main({ status: 403, body: { error: 'この画面からはできない操作です', code: 'PLUGIN_BRIDGE_REFUSED' } })
  assert.deepEqual(await refused.api.openOutside('c1', PLUGIN, REC), { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この画面からはできない操作です' } })
  assert.deepEqual(refused.opened, [])
  const noBrowser = main({ status: 200, body: { success: true, data: { url: PAGE } } }, { opens: 'fail' })
  assert.equal((await noBrowser.api.openOutside('c1', PLUGIN, REC)).ok, false)
})

test('main asks nothing for a package it does not keep, another company\'s, or a record id of another shape', async () => {
  const notKept = main({ status: 200, body: { success: true, data: { url: PAGE } } }, { kept: false })
  assert.equal((await notKept.api.openOutside('c1', PLUGIN, REC)).ok, false)
  const m = main({ status: 200, body: { success: true, data: { url: PAGE } } })
  for (const [company, recordId] of [['c2', REC], ['../c1', REC], ['c1', '../x'], ['c1', 'https://evil.example'], ['c1', 1]] as const) {
    assert.equal((await m.api.openOutside(company, PLUGIN, recordId)).ok, false, `${company} ${String(recordId)}`)
  }
  assert.equal(notKept.sent.length + m.sent.length, 0)
  assert.deepEqual([...notKept.opened, ...m.opened], [])
})

test('a screen cannot ask outside.page itself: neither the app\'s reading of its message nor main sends it', async () => {
  const r = parseBridgeMessage({ id: 1, op: 'outside.page', args: { recordId: REC } })
  assert.equal(r.ok, false)
  assert.equal((r as { code: string }).code, 'UNKNOWN_OP')
  const m = main({ status: 200, body: { success: true, data: { url: PAGE } } })
  const answer = await m.api.call('c1', PLUGIN, 'outside.page', { recordId: REC })
  assert.equal(answer.ok, false)
  assert.equal(m.sent.length, 0)
})

test('the page is never logged', async () => {
  for (const body of [{ success: true, data: { url: 'http://app.example.com/contacts/123/record/0-3/9' } }]) {
    const m = main({ status: 200, body })
    await m.api.openOutside('c1', PLUGIN, REC)
    assert.ok(m.lines.length > 0)
    assert.ok(!m.lines.join().includes('app.example.com') && !m.lines.join().includes('123'), m.lines.join())
  }
})

test('the frame\'s ui.open { target: \'outside\' } goes to main\'s opener with the record only; an unknown target opens nothing', async () => {
  const asked: string[] = []
  const opened: unknown[] = []
  const host = createBridgeHost({
    call: async () => { throw new Error('no server call from the frame here') },
    open: target => { opened.push(target); return { ok: true, data: null } },
    openOutside: async recordId => { asked.push(recordId); return { ok: true, data: null } },
  })
  let port: MessagePort | null = null
  assert.equal(host.handOver({ postMessage: (_m, _o, transfer) => { port = transfer[0] as MessagePort } }), true)
  const ask = (args: unknown) => new Promise<{ ok: boolean; data?: unknown; error?: { code: string } }>(resolve => { port!.onmessage = e => resolve(e.data); port!.postMessage({ id: 1, op: 'ui.open', args }) })
  try {
    assert.deepEqual(await ask({ target: 'outside', recordId: REC }), { id: 1, ok: true, data: null })
    assert.deepEqual(asked, [REC])
    assert.deepEqual(opened, [])
    // What a released app (up to 0.8.14) did with `outside`, and this app with a target it does not know: refused, nothing opened.
    for (const args of [{ target: 'outside', recordId: REC, url: PAGE }, { target: 'outside', url: PAGE }, { target: 'elsewhere', recordId: REC }]) {
      assert.equal((await ask(args)).error?.code, 'BAD_REQUEST', JSON.stringify(args))
    }
    assert.deepEqual(asked, [REC])
    assert.deepEqual(opened, [])
  } finally { host.close() }
})
