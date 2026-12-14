// The server's refusal of an app older than its minimum (server.md "The minimum app version") reaches the member:
// every main-process fetch to the server passes the identity wrapper, which hands a 426 APP_UPDATE_REQUIRED to main
// (the 「アプリを新しくしてください」 banner) while the caller still reads the answer as before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installServerFetchIdentity } from '../electron/client-identity'
import { appUpdateRequiredFrom, type AppUpdateRequired } from '../shared/app-update'
import { registerAppUpdateIpc } from '../electron/features/app-update/ipc'
import type { IpcRegistrar } from '../electron/ipc/registrar'

const SERVER = 'https://acb.example.com'
const REFUSAL = { success: false, error: 'アプリを新しくしてください。', code: 'APP_UPDATE_REQUIRED', minVersion: '0.8.0', appDownloadUrl: 'https://example.com/ACB.dmg' }

function wrapped(answer: (url: string) => Response): { fetch: typeof fetch; seen: AppUpdateRequired[] } {
  const seen: AppUpdateRequired[] = []
  const target = { fetch: (async (input: RequestInfo | URL) => answer(String(input))) as typeof fetch }
  installServerFetchIdentity(() => SERVER, target, info => seen.push(info))
  return { fetch: target.fetch, seen }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10))

test('a 426 APP_UPDATE_REQUIRED from the server is handed to main, and the caller still reads the answer', async () => {
  const { fetch, seen } = wrapped(() => new Response(JSON.stringify(REFUSAL), { status: 426, headers: { 'content-type': 'application/json' } }))
  const res = await fetch(`${SERVER}/api/companies`)
  assert.equal(res.status, 426)
  assert.equal((await res.json() as { error: string }).error, REFUSAL.error)
  await settle()
  assert.deepEqual(seen, [{ minVersion: '0.8.0', downloadUrl: 'https://example.com/ACB.dmg' }])
})

test('other answers, and another origin\'s 426, are not an update request', async () => {
  const { fetch, seen } = wrapped(url => url.startsWith(SERVER)
    ? new Response(JSON.stringify({ success: false, error: 'x', code: 'FORBIDDEN' }), { status: 403 })
    : new Response(JSON.stringify(REFUSAL), { status: 426 }))
  await fetch(`${SERVER}/api/companies`)
  await fetch('https://elsewhere.example.com/api/x')
  await settle()
  assert.deepEqual(seen, [])
})

test('the refusal is read strictly: its code, an https download link only', () => {
  assert.equal(appUpdateRequiredFrom(426, { code: 'OTHER' }), null)
  assert.equal(appUpdateRequiredFrom(409, REFUSAL), null)
  assert.equal(appUpdateRequiredFrom(426, 'text'), null)
  assert.deepEqual(appUpdateRequiredFrom(426, { code: 'APP_UPDATE_REQUIRED' }), { minVersion: null, downloadUrl: null })
  assert.deepEqual(appUpdateRequiredFrom(426, { ...REFUSAL, appDownloadUrl: 'javascript:alert(1)', minVersion: 7 }), { minVersion: null, downloadUrl: null })
  assert.deepEqual(appUpdateRequiredFrom(426, { ...REFUSAL, appDownloadUrl: 'http://example.com/a.dmg' }), { minVersion: '0.8.0', downloadUrl: null })
})

test('the notice belongs to the server that refused: another server, or a late answer from the earlier one, shows nothing', () => {
  let server = 'https://a.example.com/'
  const handlers = new Map<string, (...args: unknown[]) => unknown>()
  const ipc = { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn), on: () => {} } as unknown as IpcRegistrar
  const notice = registerAppUpdateIpc(ipc, () => server)
  const state = () => handlers.get('appUpdate:state')!({})
  const sent: AppUpdateRequired[] = []
  const info = { minVersion: '0.8.0', downloadUrl: null }
  notice.required(info, 'https://a.example.com', i => sent.push(i))
  notice.required(info, 'https://a.example.com', i => sent.push(i))
  assert.equal(sent.length, 1)
  assert.deepEqual(state(), info)
  server = 'https://b.example.com'
  assert.equal(state(), null)
  notice.required(info, 'https://a.example.com', i => sent.push(i))
  assert.equal(sent.length, 1)
  assert.equal(state(), null)
  notice.required(info, 'https://b.example.com', i => sent.push(i))
  assert.equal(sent.length, 2)
  // The first refusal arriving late from a server the app has already left.
  const later = registerAppUpdateIpc(ipc, () => 'https://c.example.com')
  later.required(info, 'https://b.example.com', i => sent.push(i))
  assert.equal(sent.length, 2)
  assert.equal(state(), null)
})
