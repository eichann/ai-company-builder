// This computer's server address (audit 2026-12-05 High #3): main is the authority. A renderer
// call alone never changes it (the member confirms in main's own dialog naming the address),
// only an https origin of a public host that answers as ACB is used (http only on this
// computer), the old server's session is left before the new address is saved, and the
// renderer's check never makes main fetch a private host or follow a redirect.
// The whole chain through main.ts (sign-out, cookies gone, page reloaded): ipc-server-address.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkServerAddress, createServerChangeConfirm, isPrivateAddress, serverOrigin,
  SERVER_ADDRESS_INVALID, SERVER_ADDRESS_NOT_HTTPS, SERVER_ADDRESS_PRIVATE, SERVER_NOT_ACB,
  type ServerCheck,
} from '../electron/services/server-address.ts'
import { registerServerAddressIpc, SERVER_CHANGE_BUSY, SERVER_CHANGE_CANCELLED } from '../electron/features/settings/server-address-ipc.ts'
import type { IpcRegistrar } from '../electron/ipc/registrar.ts'

test('an address is an https origin alone (http only on this computer), normalized', () => {
  assert.deepEqual(serverOrigin('https://ACB.Example.com/'), { ok: true, origin: 'https://acb.example.com' })
  assert.deepEqual(serverOrigin('https://acb.example.com:443'), { ok: true, origin: 'https://acb.example.com' })
  assert.deepEqual(serverOrigin(' https://acb.example.com:8443 '), { ok: true, origin: 'https://acb.example.com:8443' })
  assert.deepEqual(serverOrigin('http://localhost:3001'), { ok: true, origin: 'http://localhost:3001' })
  assert.deepEqual(serverOrigin('http://127.0.0.1:3001/'), { ok: true, origin: 'http://127.0.0.1:3001' })
  assert.deepEqual(serverOrigin('http://[::1]:3001'), { ok: true, origin: 'http://[::1]:3001' })
  for (const http of ['http://acb.example.com', 'http://192.168.1.10:3001', 'http://localhost.evil.example', 'http://127.0.0.2']) {
    assert.deepEqual(serverOrigin(http), { ok: false, error: SERVER_ADDRESS_NOT_HTTPS }, http)
  }
  for (const bad of [
    'https://user:pass@acb.example.com', 'https://user@acb.example.com', 'https://acb.example.com/api', 'https://acb.example.com/?x=1',
    'https://acb.example.com/#x', 'ftp://acb.example.com', 'javascript:alert(1)', 'file:///etc/passwd', 'acb.example.com', '',
    `https://acb.example.com/${'x'.repeat(3000)}`, 42, null, undefined,
  ]) assert.deepEqual(serverOrigin(bad), { ok: false, error: SERVER_ADDRESS_INVALID }, String(bad))
})

test('private, loopback, link-local and other non-public addresses are recognized', () => {
  for (const ip of ['10.0.0.5', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:a00:1', '[::1]', 'not-an-ip']) {
    assert.equal(isPrivateAddress(ip), true, ip)
  }
  for (const ip of ['8.8.8.8', '172.32.0.1', '192.169.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateAddress(ip), false, ip)
  }
})

function fakeFetch(answer: () => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = []
  const fetchImpl = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return answer() }) as unknown as typeof fetch
  return { calls, fetchImpl }
}
const acbAnswer = () => new Response(JSON.stringify({ success: true, data: { name: 'AI Company Builder', version: '1.2.3' } }))
const publicName = async () => [{ address: '203.0.113.10' }]

test('the check refuses a private host before fetching anything, by IP and by name', async () => {
  const { calls, fetchImpl } = fakeFetch(acbAnswer)
  for (const raw of ['https://10.0.0.5', 'https://169.254.169.254', 'https://192.168.1.1:8443', 'https://[fd00::1]']) {
    assert.deepEqual(await checkServerAddress(raw, { fetch: fetchImpl, lookup: publicName }), { valid: false, error: SERVER_ADDRESS_PRIVATE }, raw)
  }
  // A public-looking name that resolves inside the network (one of its addresses is enough).
  const inside = async () => [{ address: '203.0.113.10' }, { address: '10.1.2.3' }]
  assert.deepEqual(await checkServerAddress('https://acb.example.com', { fetch: fetchImpl, lookup: inside }), { valid: false, error: SERVER_ADDRESS_PRIVATE })
  assert.deepEqual(await checkServerAddress('http://acb.example.com', { fetch: fetchImpl, lookup: publicName }), { valid: false, error: SERVER_ADDRESS_NOT_HTTPS })
  assert.equal(calls.length, 0)
})

test('the check fetches only <origin>/api/config, follows no redirect, gives up quickly, and wants an ACB answer', async () => {
  const ok = fakeFetch(acbAnswer)
  assert.deepEqual(await checkServerAddress('https://acb.example.com/', { fetch: ok.fetchImpl, lookup: publicName }),
    { valid: true, origin: 'https://acb.example.com', serverName: 'AI Company Builder', version: '1.2.3' })
  assert.equal(ok.calls[0].url, 'https://acb.example.com/api/config')
  assert.equal(ok.calls[0].init?.redirect, 'error')
  assert.ok(ok.calls[0].init?.signal instanceof AbortSignal)
  // This computer's own server is not looked up.
  const local = fakeFetch(acbAnswer)
  assert.equal((await checkServerAddress('http://localhost:3001', { fetch: local.fetchImpl, lookup: async () => { throw new Error('no lookup') } })).valid, true)

  const other = fakeFetch(() => new Response(JSON.stringify({ success: true, data: { name: 'Something else' } })))
  assert.deepEqual(await checkServerAddress('https://acb.example.com', { fetch: other.fetchImpl, lookup: publicName }), { valid: false, error: SERVER_NOT_ACB })
  const down = fakeFetch(() => new Response('{}', { status: 503 }))
  assert.deepEqual(await checkServerAddress('https://acb.example.com', { fetch: down.fetchImpl, lookup: publicName }), { valid: false, error: SERVER_NOT_ACB })
  const redirected = (async () => { throw new TypeError('fetch failed: redirect') }) as unknown as typeof fetch
  assert.deepEqual(await checkServerAddress('https://acb.example.com', { fetch: redirected, lookup: publicName }), { valid: false, error: SERVER_NOT_ACB })
  const slowName = () => new Promise<Array<{ address: string }>>(() => {})
  assert.deepEqual(await checkServerAddress('https://acb.example.com', { fetch: ok.fetchImpl, lookup: slowName, timeoutMs: 20 }), { valid: false, error: SERVER_NOT_ACB })
})

test('the question names the address; a change of a configured server says the login ends and defaults to キャンセル', async () => {
  const asked: Array<{ message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number }> = []
  let answer = 0
  const confirm = createServerChangeConfirm({ showMessageBox: async options => { asked.push(options); return { response: answer } } })
  assert.equal(await confirm('https://new.example.com', 'https://old.example.com'), false)
  assert.equal(asked[0].message, '接続先のサーバーを https://new.example.com に変えます。今のログインは終わります。')
  assert.match(asked[0].detail, /https:\/\/old\.example\.com/)
  assert.equal(asked[0].buttons[asked[0].defaultId], 'キャンセル')
  assert.equal(asked[0].cancelId, asked[0].defaultId)
  answer = 1
  assert.equal(await confirm('https://acb.example.com', ''), true)
  assert.equal(asked[1].message, '接続先のサーバーを https://acb.example.com にします。')
})

function harness(options: { server?: string; check?: (raw: unknown) => Promise<ServerCheck>; answers?: boolean[] } = {}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn), on: () => {} } as unknown as IpcRegistrar
  const state = { server: options.server ?? '', asked: [] as Array<[string, string]>, events: [] as string[] }
  const answers = [...(options.answers ?? [])]
  registerServerAddressIpc(ipc, {
    currentServer: () => state.server,
    saveServer: origin => { state.events.push(`save ${origin}`); state.server = origin },
    confirm: async (next, previous) => { state.asked.push([next, previous]); return answers.shift() ?? false },
    leaveServer: async previous => { state.events.push(`leave ${previous}`) },
    check: options.check ?? (async raw => {
      const shape = serverOrigin(raw)
      return shape.ok ? { valid: true, origin: shape.origin, serverName: 'AI Company Builder' } : { valid: false, error: shape.error }
    }),
  })
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: {} }, ...args)
  return { state, call }
}

test('a renderer call alone never changes the server: the member is asked in main, and no answer is no change', async () => {
  const h = harness({ server: 'https://acb.example.com', answers: [false] })
  assert.deepEqual(await h.call('config:setServerUrl', 'https://evil.example'), { success: false, error: SERVER_CHANGE_CANCELLED })
  assert.deepEqual(h.state.asked, [['https://evil.example', 'https://acb.example.com']])
  assert.equal(h.state.server, 'https://acb.example.com')
  assert.deepEqual(h.state.events, [])
})

test('a confirmed change leaves the old server before the new one is saved', async () => {
  const h = harness({ server: 'https://acb.example.com', answers: [true] })
  assert.deepEqual(await h.call('config:setServerUrl', 'https://new.example.com/'), { success: true })
  assert.deepEqual(h.state.events, ['leave https://acb.example.com', 'save https://new.example.com'])
  // The same server again: nothing asked, nothing left.
  assert.deepEqual(await h.call('config:setServerUrl', 'https://new.example.com'), { success: true })
  assert.equal(h.state.asked.length, 1)
  assert.equal(h.state.events.length, 2)
})

test('first setup: asked once, saved on yes, nothing to leave', async () => {
  const h = harness({ answers: [true] })
  assert.deepEqual(await h.call('config:setServerUrl', 'https://acb.example.com'), { success: true })
  assert.deepEqual(h.state.asked, [['https://acb.example.com', '']])
  assert.deepEqual(h.state.events, ['save https://acb.example.com'])
})

test('an address that fails the check is never asked about nor saved (non-https, credentials, private)', async () => {
  const h = harness({ server: 'https://acb.example.com', answers: [true, true, true] })
  assert.deepEqual(await h.call('config:setServerUrl', 'http://acb.example.org'), { success: false, error: SERVER_ADDRESS_NOT_HTTPS })
  assert.deepEqual(await h.call('config:setServerUrl', 'https://me:pw@acb.example.org'), { success: false, error: SERVER_ADDRESS_INVALID })
  const priv = harness({ answers: [true], check: async () => ({ valid: false, error: SERVER_ADDRESS_PRIVATE }) })
  assert.deepEqual(await priv.call('config:setServerUrl', 'https://10.0.0.5'), { success: false, error: SERVER_ADDRESS_PRIVATE })
  assert.deepEqual([...h.state.asked, ...priv.state.asked], [])
  assert.equal(h.state.server, 'https://acb.example.com')
})

test('one change at a time: a second call while the member is being asked is refused', async () => {
  let answer: (yes: boolean) => void = () => {}
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn), on: () => {} } as unknown as IpcRegistrar
  let server = ''
  registerServerAddressIpc(ipc, {
    currentServer: () => server, saveServer: origin => { server = origin },
    confirm: () => new Promise<boolean>(resolve => { answer = resolve }), leaveServer: async () => {},
    check: async raw => ({ valid: true, origin: String(raw), serverName: 'AI Company Builder' }),
  })
  const first = handlers.get('config:setServerUrl')!({}, 'https://a.example') as Promise<unknown>
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await handlers.get('config:setServerUrl')!({}, 'https://b.example'), { success: false, error: SERVER_CHANGE_BUSY })
  answer(true)
  assert.deepEqual(await first, { success: true })
  assert.equal(server, 'https://a.example')
})

test('validateServerUrl answers with the same check (no fetch of its own)', async () => {
  const seen: unknown[] = []
  const h = harness({ check: async raw => { seen.push(raw); return { valid: false, error: SERVER_ADDRESS_PRIVATE } } })
  assert.deepEqual(await h.call('config:validateServerUrl', 'https://169.254.169.254'), { valid: false, error: SERVER_ADDRESS_PRIVATE })
  assert.deepEqual(seen, ['https://169.254.169.254'])
})

test('a sign-in answer that arrives after leaving the server is not kept: the old server\'s cookie never reaches the new one', async () => {
  const { registerAuthIpc } = await import('../electron/features/auth/ipc.ts')
  const { createSession } = await import('../electron/services/session.ts')
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn), on: () => {} } as unknown as IpcRegistrar
  const session = createSession()
  let server = 'https://old.example.com'
  let answer: (response: Response) => void = () => {}
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (url: string) => String(url).endsWith('/sign-in/email')
    ? new Promise<Response>(resolve => { answer = resolve })
    : new Response('{}')) as typeof fetch
  try {
    const auth = registerAuthIpc(ipc, { session, serverUrl: () => server, onLeaving: () => {}, onSignedOut: () => {} })
    const signingIn = handlers.get('auth:signIn')!({}, 'me@example.com', 'pw', server) as Promise<{ success: boolean }>
    await new Promise(resolve => setImmediate(resolve))
    // The member confirmed another server meanwhile: main signs out, then saves it.
    await auth.signOut()
    server = 'https://new.example.com'
    answer(new Response('{}', { headers: { 'Set-Cookie': 'better-auth.session_token=old.sig; Path=/' } }))
    assert.equal((await signingIn).success, false)
    assert.deepEqual(session.cookies(), [])
  } finally {
    globalThis.fetch = realFetch
  }
})
