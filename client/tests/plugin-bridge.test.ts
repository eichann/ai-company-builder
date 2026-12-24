// The bridge of a plugin's screen (stage 4b A5, .claude/rules/plugin-frame.md): a call is
// `{ id, op, args }` whose values JSON carries unchanged; main forwards
// it to the server with the member's session and the plugin of the frame the app created (never
// what the frame says), only for a package the app keeps for that company; a frame's page never
// navigates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseBridgeMessage, pluginFrameNavigationAllowed } from '../shared/plugin-bridge'
import { createPluginBridgeApi } from '../electron/features/plugins/bridge-ipc'
import { PLUGIN_BRIDGE_REFUSED } from '../../shared/types/plugin-bridge'
import { createBridgeHost } from '../src/features/plugins/bridge-host'

const quiet = { warn: () => {} }
const REC = 'program_plan-abc123'

const read = (op: unknown, args: unknown) => parseBridgeMessage({ id: 1, op, args })
const refused = (data: unknown) => { const r = parseBridgeMessage(data); assert.equal(r.ok, false); return r as Extract<typeof r, { ok: false }> }

test('the app relays a server operation it does not know, with its arguments as they are; a ui.* one is its own and never sent', () => {
  // Whether the server has it, and what it takes, is the server's to say (server/tests/unit/bridge-args.test.ts).
  for (const op of ['records.query', 'records.new_op', 'approvals.approve', 'a.b.c']) {
    assert.deepEqual(read(op, { anything: [1, 'x', null, { a: true }] }), { ok: true, id: 1, call: { to: 'server', op, args: { anything: [1, 'x', null, { a: true }] } } })
  }
  assert.deepEqual(read('me.roles', undefined), { ok: true, id: 1, call: { to: 'server', op: 'me.roles', args: {} } })
  assert.equal(read('ui.open', { target: 'file', path: '企画/構成.md' }).ok, true)
  for (const op of ['ui.close', 'ui.open_all', 'ui.open.now', '__proto__', 'toString', 'records', 'Records.get', 'records..get', '.records', 'records.get ', 'a.' + 'b'.repeat(63), 1, null, undefined]) {
    assert.equal(refused({ id: 1, op, args: {} }).code, 'UNKNOWN_OP', String(op))
  }
  // ui.open: exactly what the app opens.
  for (const args of [{ target: 'file', path: '../.env' }, { target: 'url', url: 'https://example.com' }, { target: 'record', recordId: 'x' }, { target: 'record', recordId: REC, as: 'u' }]) {
    assert.equal(refused({ id: 1, op: 'ui.open', args }).code, 'BAD_REQUEST', JSON.stringify(args))
  }
  // The message is { id, op, args } and nothing else: the plugin cannot name itself. No usable id: no answer at all.
  assert.equal(refused({ id: 3, op: 'records.get', args: {}, plugin: 'other' }).code, 'BAD_REQUEST')
  for (const bad of [null, [], 'x', { op: 'records.get' }, { id: {}, op: 'records.get' }, { id: 'a b', op: 'records.get' }]) assert.equal(refused(bad).id, null)
})

test('a value JSON would change on the way is never sent, wherever it is and whatever the operation', t => {
  const round: Record<string, unknown> = {}; round.self = round
  const holed = () => { const l = [1, 2, 3]; delete l[1]; return l }
  const deep = (v: unknown) => ({ recordId: REC, input: { expectedVersion: 1, fields: { amount: v } } })
  const lost: unknown[] = [NaN, Infinity, undefined, new Date(0), new Map([['a', 1]]), new Set([1]), /x/, new Uint8Array(2), 1n, Object(1), new Array(2), holed(), [undefined], [NaN], Object.assign([1], { note: 'x' }), Object.assign(holed(), { note: 'x' }), [[NaN]], round]
  for (const [i, v] of lost.entries()) for (const op of ['approvals.request', 'records.new_op', 'ui.open']) {
    const r = refused({ id: 1, op, args: deep(v) })
    assert.equal(r.code, 'BAD_REQUEST', `${i} ${op}`)
    assert.match(r.message, /^args (must be JSON|too large)$/, `${i} ${op}`)
  }
  // Refused before its places are listed or it is written out: the reading runs in the app's window.
  const unlisted = <T extends object>(v: T) => new Proxy(v, { ownKeys: () => { throw new Error('listed') } })
  assert.equal(refused({ id: 1, op: 'a.b', args: { ids: unlisted(Array(70_000).fill(1)) } }).message, 'args too large')
  assert.equal(refused({ id: 1, op: 'a.b', args: { bytes: unlisted(new Uint8Array(2)) } }).message, 'args must be JSON')
  const written = t.mock.method(JSON, 'stringify')
  for (const args of [{ t: 'x'.repeat(64_001) }, { ['x'.repeat(64_001)]: 1 }]) assert.equal(refused({ id: 1, op: 'a.b', args }).message, 'args too large')
  assert.equal(written.mock.callCount(), 0)
  written.mock.restore()
  for (const v of [0, -1.5, '', '二行の\n文', null, false, [], {}, [[1], { a: [] }]]) {
    const r = read('approvals.request', deep(v))
    assert.ok(r.ok && r.call.to === 'server')
    assert.deepEqual(JSON.parse(JSON.stringify(r.call.args)), deep(v))
  }
  // 64,000 characters of arguments, in one text or in many values.
  assert.equal(read('a.b', { t: 'x'.repeat(63_900) }).ok, true)
  assert.equal(refused({ id: 1, op: 'a.b', args: { t: 'x'.repeat(64_000) } }).message, 'args too large')
  // Counted as written out: a line break takes two.
  assert.equal(refused({ id: 1, op: 'a.b', args: { t: '\n'.repeat(40_000) } }).message, 'args too large')
  assert.equal(refused({ id: 1, op: 'a.b', args: { t: Array(70_000).fill(1) } }).message, 'args too large')
})

test('the screen\'s place is told when an operation is missing: a ui.* one from this app, another by the server\'s answer', async () => {
  const told: string[] = []
  const sent: string[] = []
  const host = createBridgeHost({
    call: async op => { sent.push(op); return op === 'records.new_op' ? { ok: false, error: { code: 'UNKNOWN_OP', message: 'unknown op' } } : { ok: false, error: { code: 'BAD_REQUEST', message: 'type' } } },
    open: () => ({ ok: true, data: null }), onMissing: where => told.push(where),
  })
  let port: MessagePort | null = null
  assert.equal(host.handOver({ postMessage: (_m, _o, transfer) => { port = transfer[0] as MessagePort } }), true)
  const ask = (op: string) => new Promise<{ error: { code: string } }>(resolve => { port!.onmessage = e => resolve(e.data); port!.postMessage({ id: 1, op, args: {} }) })
  try {
    assert.equal((await ask('records.query')).error.code, 'BAD_REQUEST')
    assert.equal((await ask('NoSuch')).error.code, 'UNKNOWN_OP')
    assert.deepEqual(told, [])
    assert.equal((await ask('records.new_op')).error.code, 'UNKNOWN_OP')
    assert.equal((await ask('ui.later')).error.code, 'UNKNOWN_OP')
    assert.deepEqual(told, ['server', 'app'])
    assert.deepEqual(sent, ['records.query', 'records.new_op'])
  } finally { host.close() }
})

function bridge(answer: { status: number; body: unknown } | 'down', kept = true) {
  const sent: Array<{ url: string; init: RequestInit }> = []
  const api = createPluginBridgeApi({
    baseUrl: () => 'https://acb.example',
    cookies: () => ['session=s1'],
    keeps: (id, version, companyId) => kept && id === 'planning' && version === '0.1.0' && companyId === 'c1',
    isMainWindow: () => true,
    log: quiet,
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, init })
      if (answer === 'down') throw new Error('ECONNREFUSED')
      return new Response(JSON.stringify(answer.body), { status: answer.status })
    }) as unknown as typeof fetch,
  })
  return { api, sent }
}

test('main sends B6\'s request with the session and the plugin of the frame the app created', async () => {
  const b = bridge({ status: 200, body: { success: true, data: { total: 0, records: [] } } })
  const answer = await b.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.query', { type: 'program_plan' })
  assert.deepEqual(answer, { ok: true, data: { total: 0, records: [] } })
  assert.equal(b.sent.length, 1)
  assert.equal(b.sent[0].url, 'https://acb.example/api/companies/c1/plugin-bridge')
  assert.equal((b.sent[0].init.headers as Record<string, string>).Cookie, 'session=s1')
  assert.deepEqual(JSON.parse(String(b.sent[0].init.body)), { pluginId: 'planning', version: '0.1.0', op: 'records.query', args: { type: 'program_plan' } })
})

test('main sends the person\'s press to the server only when the app\'s screen said exactly true; a run\'s start carries it too', async () => {
  const REF = { id: 'planning', version: '0.1.0' }
  for (const [said, marked] of [[true, true], [undefined, false], [false, false], ['true', false], [1, false], [{}, false]] as const) {
    const b = bridge({ status: 200, body: { success: true, data: null } })
    await b.api.call('c1', REF, 'records.act', { recordId: 'deal-00000001' }, said)
    const body = JSON.parse(String(b.sent[0].init.body)) as Record<string, unknown>
    // Never sent unless pressed: a server before the mark refuses a field it does not know.
    assert.deepEqual(['pressed' in body, body.pressed], marked ? [true, true] : [false, undefined], JSON.stringify(said))
  }
  const handed: boolean[] = []
  const api = createPluginBridgeApi({
    baseUrl: () => 'https://acb.example', cookies: () => ['session=s1'], keeps: () => true, isMainWindow: () => true, log: quiet,
    runs: async (_c, _p, _op, _a, pressed) => { handed.push(pressed); return { ok: true, data: null } },
  })
  await api.call('c1', REF, 'runs.start', { recordId: 'deal-00000001', step: 'draft', requestId: 'req-00000001' }, true)
  await api.call('c1', REF, 'runs.start', { recordId: 'deal-00000001', step: 'draft', requestId: 'req-00000002' }, 'yes')
  assert.deepEqual(handed, [true, false])
})

test('a server from before this app: a screen of bridge 1 to 3 sends the request it always sent, and reads the answers it always read', async () => {
  // Written out, not taken from the shared list: what released servers read.
  const calls: Array<[string, Record<string, unknown>]> = [
    ['records.query', { type: 'program_plan', state: 'open', limit: 20 }], ['records.get', { recordId: REC }],
    ['records.act', { recordId: REC, action: 'finish', expectedVersion: 2, args: { note: 'x' } }],
    ['approvals.request', { recordId: null, operation: 'create_plan', input: { fields: { title: '架空の企画' } } }],
    ['records.count', { type: 'program_plan' }], ['records.sum', { type: 'program_plan', field: 'amount' }],
    ['people.names', { ids: ['u1'] }], ['me.roles', {}], ['records.create', { type: 'program_plan', input: { fields: {} } }],
    ['compute.run', { compute: 'score', input: { a: 1 } }],
  ]
  for (const [op, args] of calls) {
    const read = parseBridgeMessage({ id: 1, op, args })
    assert.ok(read.ok && read.call.to === 'server', op)
    const b = bridge({ status: 200, body: { success: true, data: { from: op } } })
    assert.deepEqual(await b.api.call('c1', { id: 'planning', version: '0.1.0' }, op, read.call.args), { ok: true, data: { from: op } }, op)
    assert.equal(b.sent[0].init.method, 'POST')
    assert.equal(b.sent[0].init.body, JSON.stringify({ pluginId: 'planning', version: '0.1.0', op, args }), op)
  }
  // Its refusal without a code stays a refusal the screen can read.
  const old = bridge({ status: 400, body: { error: 'Invalid request body' } })
  assert.deepEqual(await old.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.query', { type: 'program_plan' }), { ok: false, error: { code: 'HTTP_400', message: 'Invalid request body' } })
})

test('main refuses before the server: a package the company does not list, a ui.* op, values JSON would change, too much', async () => {
  const notKept = bridge({ status: 200, body: {} }, false)
  assert.equal(((await notKept.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })) as { error: { code: string } }).error.code, 'NOT_AVAILABLE')
  const b = bridge({ status: 200, body: {} })
  assert.equal(((await b.api.call('c2', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })) as { error: { code: string } }).error.code, 'NOT_AVAILABLE')
  const code = async (op: unknown, args: unknown) => ((await b.api.call('c1', { id: 'planning', version: '0.1.0' }, op, args)) as { error: { code: string } }).error.code
  for (const op of ['ui.open', 'ui.later', '__proto__']) assert.equal(await code(op, { target: 'record', recordId: REC }), 'UNKNOWN_OP', op)
  assert.equal(await code('screen.context', { recordId: REC }), 'UNKNOWN_OP')
  assert.equal(await code('consult.events', { after: 0, version: 2 }), 'UNKNOWN_OP')
  assert.equal(await code('approvals.request', { input: { fields: { amount: NaN } } }), 'BAD_REQUEST')
  assert.equal(await code('records.query', { text: 'x'.repeat(70_000) }), 'BAD_REQUEST')
  assert.equal(((await b.api.call('../c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })) as { error: { code: string } }).error.code, 'BAD_REQUEST')
  assert.equal(b.sent.length + notKept.sent.length, 0)
})

test('nothing a screen wrote is logged: not the operation\'s name either', async () => {
  const lines: string[] = []
  const log = { warn: (...a: unknown[]) => { lines.push(JSON.stringify(a)) } }
  for (const fetch of [async () => { throw new Error('down') }, async () => new Response('{"code":"UNKNOWN_OP"}', { status: 400 })]) {
    const api = createPluginBridgeApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], keeps: () => true, isMainWindow: () => true, log, fetch })
    assert.equal((await api.call('c1', { id: 'planning', version: '0.1.0' }, 'himitsu.no_namae', { text: 'himitsu' })).ok, false)
  }
  assert.equal(lines.length, 2)
  assert.ok(!lines.join().includes('himitsu'), lines.join())
})

test('the server\'s refusal reaches the frame as its code and words; a server down is 「つながっていません」', async () => {
  const refused = bridge({ status: 403, body: PLUGIN_BRIDGE_REFUSED })
  assert.deepEqual(await refused.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC }), { ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: PLUGIN_BRIDGE_REFUSED.error } })
  const down = bridge('down')
  const answer = await down.api.call('c1', { id: 'planning', version: '0.1.0' }, 'records.get', { recordId: REC })
  assert.equal(answer.ok, false)
  assert.equal((answer as { error: { code: string } }).error.code, 'OFFLINE')
})

test('a frame showing a plugin\'s page navigates nowhere; only the app\'s own frame loads one', () => {
  const page = 'acb-plugin://planning/0.1.0/ui/index.html'
  assert.equal(pluginFrameNavigationAllowed('', page), true)
  assert.equal(pluginFrameNavigationAllowed('about:blank', page), true)
  assert.equal(pluginFrameNavigationAllowed('', 'acb-plugin://planning/0.1.0/plugin.yaml'), false)
  for (const target of ['acb-plugin://planning/0.1.0/ui/other.html', 'acb-plugin://other/1.0.0/ui/index.html', 'https://example.com/', 'file:///etc/passwd', 'about:blank']) {
    assert.equal(pluginFrameNavigationAllowed(page, target), false, target)
  }
  // Other frames (the PDF preview) are not this rule's.
  assert.equal(pluginFrameNavigationAllowed('blob:file:///x', 'blob:file:///y'), true)
})
