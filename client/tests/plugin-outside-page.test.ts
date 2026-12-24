// A screen's ［外で開く］ (`ui.open { target: 'outside', recordId }`): main asks the server for the record's page on its
// outside service (`outside.page`, server/src/services/operations/outside-page.ts) and opens it in the browser through
// the guard of every outside link. The URL holds the outside id and the account: it never reaches the screen (nor the
// renderer), a screen cannot ask `outside.page` itself, and it is never logged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBridgeMessage } from '../shared/plugin-bridge'
import { OUTSIDE_OPEN_GAP_MS, createPluginBridgeApi, registerPluginBridgeIpc } from '../electron/features/plugins/bridge-ipc'
import type { IpcRegistrar } from '../electron/ipc/registrar'
import { createBridgeHost } from '../src/features/plugins/bridge-host'

const REC = 'deal-abc123'
const PAGE = 'https://app.example.com/contacts/123/record/0-3/9'
const PLUGIN = { id: 'planning', version: '0.1.0' }
let clock = 0

function main(answer: { status: number; body: unknown }, opts: { kept?: boolean; opens?: 'fail'; now?: () => number } = {}) {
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
    openExternal: async url => { if (opts.opens === 'fail') throw new Error(`no browser for ${url}`); opened.push(url) },
    now: opts.now ?? (() => { clock += OUTSIDE_OPEN_GAP_MS; return clock }),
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
  // The server's words never ride along (whatever they hold), only its code and a fixed sentence.
  const refused = main({ status: 403, body: { error: `見られません ${PAGE}`, code: 'PLUGIN_BRIDGE_REFUSED' } })
  assert.deepEqual(await refused.api.openOutside('c1', PLUGIN, REC), { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: 'この記録は、つなぎ先の画面では開けません。' } })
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
  const cases: Array<[{ status: number; body: unknown }, { opens?: 'fail' }]> = [
    [{ status: 200, body: { success: true, data: { url: 'http://app.example.com/contacts/123/record/0-3/9' } } }, {}],
    [{ status: 200, body: { success: true, data: { url: PAGE } } }, { opens: 'fail' }],
  ]
  for (const [answer, opts] of cases) {
    const m = main(answer, opts)
    await m.api.openOutside('c1', PLUGIN, REC)
    assert.ok(m.lines.length > 0)
    assert.ok(!m.lines.join().includes('app.example.com') && !m.lines.join().includes('123'), m.lines.join())
  }
})

test('a screen opens one page at a time: another within the gap is refused, and nothing is asked for it', async () => {
  let t = 1_000_000
  const m = main({ status: 200, body: { success: true, data: { url: PAGE } } }, { now: () => t })
  assert.equal((await m.api.openOutside('c1', PLUGIN, REC)).ok, true)
  const again = await m.api.openOutside('c1', PLUGIN, REC)
  assert.equal(again.ok, false)
  assert.equal((again as { error: { code: string } }).error.code, 'BUSY')
  assert.equal(m.sent.length, 1)
  assert.equal((again as { error: { message: string } }).error.message, '少し待ってから、もう一度お試しください。')
  t += OUTSIDE_OPEN_GAP_MS
  assert.equal((await m.api.openOutside('c1', PLUGIN, REC)).ok, true)
  assert.deepEqual(m.opened, [PAGE, PAGE])
})

test('a clock set back never holds the screen back: the next press opens the page', async () => {
  let t = 1_000_000
  const m = main({ status: 200, body: { success: true, data: { url: PAGE } } }, { now: () => t })
  assert.equal((await m.api.openOutside('c1', PLUGIN, REC)).ok, true)
  // The PC's clock goes back an hour (a time zone or a sync): the gap is not counted from the future.
  t -= 3_600_000
  assert.equal((await m.api.openOutside('c1', PLUGIN, REC)).ok, true)
  assert.deepEqual(m.opened, [PAGE, PAGE])
})

test('only the main window may ask: another window gets nothing sent and nothing opened, on both of the bridge\'s channels', async () => {
  const handlers = new Map<string, (event: { sender: { id: number } }, ...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, h: never) => { handlers.set(channel, h) }, on: () => {} } as unknown as IpcRegistrar
  const sent: string[] = []
  const opened: string[] = []
  registerPluginBridgeIpc(ipc, {
    baseUrl: () => 'https://acb.example', cookies: () => ['session=s1'], keeps: () => true, isMainWindow: id => id === 1, log: { warn: () => {} },
    fetch: (async (url: string) => { sent.push(url); return new Response(JSON.stringify({ success: true, data: { url: PAGE } }), { status: 200 }) }) as unknown as typeof fetch,
    openExternal: async url => { opened.push(url) },
  })
  const other = { sender: { id: 2 } }
  assert.equal(((await handlers.get('plugins:openOutside')!(other, 'c1', PLUGIN, REC)) as { ok: boolean }).ok, false)
  assert.equal(((await handlers.get('plugins:bridge')!(other, 'c1', PLUGIN, 'records.get', { recordId: REC })) as { ok: boolean }).ok, false)
  assert.deepEqual([sent, opened], [[], []])
  assert.equal(((await handlers.get('plugins:openOutside')!({ sender: { id: 1 } }, 'c1', PLUGIN, REC)) as { ok: boolean }).ok, true)
  assert.deepEqual(opened, [PAGE])
})

test('the frame\'s ui.open { target: \'outside\' } goes to main\'s opener with the record only; an unknown target opens nothing', async () => {
  const asked: string[] = []
  const opened: unknown[] = []
  const host = createBridgeHost({
    call: async () => { throw new Error('no server call from the frame here') },
    open: target => { opened.push(target); return { ok: true, data: null } },
    pressed: () => true,
    openOutside: { open: async recordId => { asked.push(recordId); return { ok: true, data: null } } },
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

test('the one outside-link guard main opens the page through hands the OS only a link the app opens at all', async () => {
  const { openAllowedLink } = await import('../electron/external-url')
  const opened: string[] = []
  const open = async (u: string) => { opened.push(u) }
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'acb-plugin://planning/0.1.0/ui/index.html', 1]) assert.equal((await openAllowedLink(open, bad)).success, false, String(bad))
  assert.deepEqual(await openAllowedLink(open, PAGE), { success: true })
  assert.deepEqual(opened, [PAGE])
})

test('a press that opened nothing (the server refused, or the browser did not open) does not hold the next press back', async () => {
  const t = 1_000_000
  const refused = main({ status: 403, body: { success: false, error: 'x', code: 'PLUGIN_BRIDGE_REFUSED' } }, { now: () => t })
  assert.equal((await refused.api.openOutside('c1', PLUGIN, REC)).ok, false)
  assert.equal(((await refused.api.openOutside('c1', PLUGIN, REC)) as { error: { code: string } }).error.code !== 'BUSY', true)
  assert.equal(refused.sent.length, 2)
  const noBrowser = main({ status: 200, body: { success: true, data: { url: PAGE } } }, { now: () => t, opens: 'fail' })
  await noBrowser.api.openOutside('c1', PLUGIN, REC)
  assert.notEqual(((await noBrowser.api.openOutside('c1', PLUGIN, REC)) as { error: { code: string } }).error.code, 'BUSY')
})
