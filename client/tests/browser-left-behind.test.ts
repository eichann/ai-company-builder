// The app's half of ending what a dead app left behind (electron/features/browser/left-behind.ts): no run is started
// before this process has the server's time, that time is taken once, and a PC the server calls usable ends at once.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLeftBehind } from '../electron/features/browser/left-behind'
import { createBrowserLinesHttp } from '../electron/features/browser/lines-api'
import { createBrowserDevice } from '../electron/features/browser/device'

const SERVER = 'https://acb.example.test'
const COMPANY = 'co-1'
const AS_OF = '2026-11-27T01:00:00.000Z'

function server(mark: () => 'ok' | 'missing' | 'offline' = () => 'ok') {
  const seen: string[] = []
  const fetch = (async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname.replace(`/api/companies/${COMPANY}`, '')
    seen.push(`${init.method} ${route}${init.method === 'POST' && route === '/browser-runs-left-behind' ? ` ${init.body}` : ''}`)
    const json = (status: number, data?: unknown) => new Response(JSON.stringify(data === undefined ? { error: 'no' } : { success: true, data }), { status })
    if (route === '/browser-runs-left-behind' && init.method === 'GET') {
      const how = mark()
      if (how === 'offline') throw new Error('offline')
      return how === 'missing' ? json(404) : json(200, { asOf: AS_OF })
    }
    if (route === '/browser-devices-me') return json(200, { state: 'enabled', label: 'PC' })
    return json(200, {})
  }) as unknown as typeof globalThis.fetch
  return { seen, fetch }
}
const http = (fetch: typeof globalThis.fetch, leftBehind = createLeftBehind()) =>
  createBrowserLinesHttp({ baseUrl: () => SERVER, cookies: () => ['s=1'], deviceKey: () => 'v1.key', fetch, leftBehind })
const END = `POST /browser-runs-left-behind {"before":"${AS_OF}"}`

test('both kinds of start end what was left first, naming the time taken before the first start', async () => {
  const s = server()
  const api = http(s.fetch)
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  await api.frameStart(COMPANY, { skill: 'labels' })
  assert.deepEqual(s.seen, [
    'GET /browser-runs-left-behind', END, 'POST /browser-runs',
    END, 'POST /browser-frame-runs',
  ])
})

test('without an answer about the time, no run is started; the next try asks again', async () => {
  let how: 'ok' | 'offline' = 'offline'
  const s = server(() => how)
  const api = http(s.fetch)
  assert.deepEqual(await api.runStart(COMPANY, { host: 'shop.example.test' }), { kind: 'no-answer' })
  assert.deepEqual(await api.frameStart(COMPANY, { skill: 'labels' }), { kind: 'no-answer' })
  assert.deepEqual(s.seen, ['GET /browser-runs-left-behind', 'GET /browser-runs-left-behind'])
  how = 'ok'
  assert.equal((await api.runStart(COMPANY, { host: 'shop.example.test' })).kind, 'ok')
})

test('a server without the route: runs start as before, and no time is taken later (it would be after them)', async () => {
  let how: 'ok' | 'missing' = 'missing'
  const s = server(() => how)
  const api = http(s.fetch)
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  how = 'ok'
  await api.runStart(COMPANY, { host: 'shop.example.test' })
  assert.deepEqual(s.seen, ['GET /browser-runs-left-behind', 'POST /browser-runs', 'POST /browser-runs'])
})

test('a PC the server calls usable ends what was left at once, with the time every start then names', async () => {
  const s = server()
  const leftBehind = createLeftBehind()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-left-'))
  const device = createBrowserDevice({
    key: { header: () => 'v1.key', ensure: () => 'v1.key', available: () => true }, baseUrl: () => SERVER, cookies: () => ['s=1'],
    userId: () => 'u-1', computerName: () => dir, fetch: s.fetch, leftBehind,
  })
  device.refresh(COMPANY)
  for (let i = 0; i < 50 && !s.seen.includes(END); i++) await new Promise(r => setTimeout(r, 5))
  await http(s.fetch, leftBehind).runStart(COMPANY, { host: 'shop.example.test' })
  assert.deepEqual(s.seen, ['GET /browser-devices-me', 'GET /browser-runs-left-behind', END, END, 'POST /browser-runs'])
  fs.rmSync(dir, { recursive: true, force: true })
})
