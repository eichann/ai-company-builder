// recordSwitches:* (electron/features/record-switches/ipc.ts): the company id from the renderer goes into the server URL,
// so one that could change the path — or a switch / value the server does not take (hidden is 会議's alone) — is refused
// before any request; an older server (no such path) is `unsupported`, which the app reads as "show everything".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordSwitchesApi } from '../electron/features/record-switches/ipc'

function api(answer: { status: number; body: unknown } = { status: 200, body: { data: { switches: {} } } }) {
  const calls: Array<{ url: string; method: string; body?: string }> = []
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body as string | undefined })
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof globalThis.fetch
  return { calls, switches: createRecordSwitchesApi({ baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, log: { warn() {} } }) }
}

test('a company id that could change the server path, or a switch / value the server does not take, never reaches the server', async () => {
  const { calls, switches } = api()
  for (const [companyId, which, value] of [['../admin', 'tasks', 'off'], ['c%2F..', 'tasks', 'off'], ['c1', 'everything', 'off'], ['c1', 'tasks', 'hidden'], ['c1', 'tasks', true], ['c1', '__proto__', 'off']]) {
    const r = await switches.set(companyId, which, value)
    assert.equal(r.success === false && r.code, 'BAD_REQUEST')
  }
  assert.equal((await switches.get('c/1')).success, false)
  assert.deepEqual(calls, [])
  assert.equal((await switches.set('c1', 'meetings', 'hidden')).success, true)
  assert.deepEqual(calls.map(c => [c.method, c.url, c.body]), [['PUT', 'https://acb.example/api/companies/c1/me/record-switches', '{"switch":"meetings","value":"hidden"}']])
})

test('an older server (404 for the path) is unsupported, not a failure to show; a refusal keeps its code', async () => {
  const old = await api({ status: 404, body: { success: false, error: 'Not found', code: 'NOT_FOUND' } }).switches.get('c1')
  assert.equal(old.success === false && old.unsupported, true)
  const refused = await api({ status: 403, body: { success: false, error: 'だめです', code: 'FORBIDDEN' } }).switches.get('c1')
  assert.deepEqual(refused, { success: false, offline: false, code: 'FORBIDDEN', error: 'だめです' })
})

test('an answer whose switches are not the shape the screen reads is not taken (the app then shows everything)', async () => {
  const bad = await api({ status: 200, body: { data: { switches: { tasks: { value: 'off', show: 'false', runs: false } } } } }).switches.get('c1')
  assert.equal(bad.success, false)
  const good = await api({ status: 200, body: { data: { switches: { tasks: { value: 'off', show: false, runs: false, chosen: 'off', companyDefault: 'on' } } } } }).switches.get('c1')
  assert.equal(good.success, true)
})
