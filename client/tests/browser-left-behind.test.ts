// The app's half of ending what a dead app left behind (electron/features/browser/left-behind.ts): the list of this PC's
// runs is taken before any start, once, and only what it named is ever ended.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLeftBehind } from '../electron/features/browser/left-behind'
import { createBrowserLinesHttp } from '../electron/features/browser/lines-api'
import { createBrowserDevice } from '../electron/features/browser/device'

const SERVER = 'https://acb.example.test'
const COMPANY = 'co-1'
const FRAME = `bf_${'1'.repeat(32)}`
const RUN = `bo_${'2'.repeat(32)}`

function server(list: () => 'ok' | 'missing' | 'offline' = () => 'ok', ends: () => 'ok' | 'offline' = () => 'ok') {
  const seen: string[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname.replace(`/api/companies/${COMPANY}`, '')
    const keyed = 'X-ACB-Browser-Device' in (init.headers as Record<string, string>)
    seen.push(`${init.method} ${route}`)
    const json = (status: number, data?: unknown) => new Response(JSON.stringify(data === undefined ? { error: 'no' } : { success: true, data }), { status })
    if (route === '/browser-runs-left-behind') {
      const how = list()
      if (how === 'offline') throw new Error('offline')
      // The server names runs only to the PC that says which it is.
      return how === 'missing' || !keyed ? json(404) : json(200, { frameRuns: [FRAME, '../x'], runs: [RUN] })
    }
    if (route === '/browser-devices-me') return json(200, { state: 'enabled', label: 'PC' })
    if (/\/(end|finish)$/.test(route) && ends() === 'offline') throw new Error('offline')
    return json(200, {})
  }) as unknown as typeof globalThis.fetch
  return { seen, fetch }
}
const http = (fetch: typeof globalThis.fetch, leftBehind = createLeftBehind()) =>
  createBrowserLinesHttp({ baseUrl: () => SERVER, cookies: () => ['s=1'], deviceKey: () => 'v1.key', fetch, leftBehind })
const LIST = 'GET /browser-runs-left-behind'
const ENDS = [`POST /browser-frame-runs/${FRAME}/end`, `POST /browser-runs/${RUN}/finish`]

test('both kinds of start end what was left first; the list is taken once and only its runs are ended', async () => {
  const s = server()
  const api = http(s.fetch)
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  await api.frameStart(COMPANY, { skill: 'labels' })
  assert.deepEqual(s.seen, [LIST, ...ENDS, 'POST /browser-runs', 'POST /browser-frame-runs'])
})

test('without the list, no run is started; the next try asks again', async () => {
  let how: 'ok' | 'offline' = 'offline'
  const s = server(() => how)
  const api = http(s.fetch)
  assert.deepEqual(await api.runStart(COMPANY, { host: 'shop.example.test' }), { kind: 'no-answer' })
  assert.deepEqual(await api.frameStart(COMPANY, { skill: 'labels' }), { kind: 'no-answer' })
  assert.deepEqual(s.seen, [LIST, LIST])
  how = 'ok'
  assert.equal((await api.runStart(COMPANY, { host: 'shop.example.test' })).kind, 'ok')
})

test('an end that got no answer is sent again, without taking the list again', async () => {
  let how: 'ok' | 'offline' = 'offline'
  const s = server(() => 'ok', () => how)
  const api = http(s.fetch)
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  how = 'ok'
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  assert.deepEqual(s.seen, [LIST, ...ENDS, 'POST /browser-runs', ...ENDS, 'POST /browser-runs', 'POST /browser-runs'])
})

test('refused the list (a server without it): runs start as before, and it is never taken later (it would name them)', async () => {
  let how: 'ok' | 'missing' = 'missing'
  const s = server(() => how)
  const api = http(s.fetch)
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  how = 'ok'
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  assert.deepEqual(s.seen, [LIST, 'POST /browser-runs', 'POST /browser-runs'])
})

test('a PC the server calls usable ends what was left at once, without a start being asked', async () => {
  const s = server()
  const leftBehind = createLeftBehind()
  const device = createBrowserDevice({
    key: { header: () => 'v1.key', ensure: () => 'v1.key', available: () => true }, baseUrl: () => SERVER, cookies: () => ['s=1'],
    userId: () => 'u-1', computerName: () => 'PC', fetch: s.fetch, leftBehind,
  })
  device.refresh(COMPANY)
  for (let i = 0; i < 100 && !s.seen.includes(ENDS[1]); i++) await new Promise(r => setTimeout(r, 5))
  assert.deepEqual(s.seen, ['GET /browser-devices-me', LIST, ...ENDS])
  await http(s.fetch, leftBehind).runStart(COMPANY, { host: 'shop.example.test' })
  assert.deepEqual(s.seen.slice(4), ['POST /browser-runs'])
})

test('the two askers share one list however the server address is spelled: a later list would name a live run', async () => {
  const s = server()
  const leftBehind = createLeftBehind()
  const send = async () => ({ kind: 'ok' as const, value: { frameRuns: [], runs: [RUN] } })
  await http(s.fetch, leftBehind).runStart(COMPANY, { host: 'shop.example.test' })
  const later: string[] = []
  await leftBehind.release(`${SERVER}/`, COMPANY, (method, route) => { later.push(`${method} ${route}`); return send() })
  assert.deepEqual(later, [])
})
