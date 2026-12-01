/**
 * The address limit as mounted in `src/app.ts` (webhooks.md "The address limit"): a client address over its limit gets
 * 429 before the webhook intake runs — no body read, no endpoint lookup, no secret opened (all of that starts in
 * `services.webhooks.receive`); failures count per endpoint id, so one endpoint failing behind a shared sender address
 * does not stop another. Mutation-checked: without the `app.use` line, or without its `failureScope`, this fails.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'
import { join } from 'path'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join } = await import('path')
  return {
    authDb: new Database(join(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockResolvedValue(null),
    getUsersByIds: vi.fn().mockReturnValue(new Map()),
    auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
  }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, receive: any
let kekDir: string

beforeAll(async () => {
  // The vault on (a key file), so an unsigned request ends 401 — not the server-wide 503, which is not counted.
  kekDir = makeTempDir('acb-whlimit-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  Object.assign(process.env, { BROKER_KEK_FILE: join(kekDir, 'kek'), ACB_WEBHOOK_FAILURES_PER_MINUTE: '3', ACB_WEBHOOK_REQUESTS_PER_MINUTE: '100', TRUSTED_PROXIES: '127.0.0.1,::1' })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { initDatabase } = await import('../../src/db')
  initDatabase()
  const { services } = await import('../../src/composition')
  receive = vi.spyOn(services.webhooks, 'receive')
  app = (await import('../../src/app')).app
}, 60_000)
afterAll(() => removeTempDir(kekDir))

const ENDPOINT = `/api/webhooks/wh_${'A'.repeat(43)}`
const send = (peer: string, xff?: string, endpoint = ENDPOINT) => app.request(endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'webhook-id': 'evt_1', 'webhook-timestamp': '1', 'webhook-signature': 'v1,AAAA', ...(xff ? { 'X-Forwarded-For': xff } : {}) },
  body: '{}',
}, { incoming: { socket: { remoteAddress: peer } } }) as Promise<Response>

describe('the webhook intake behind the address limit', () => {
  it('refuses with 429 before any lookup once an address used up its failures', async () => {
    for (let i = 0; i < 3; i++) expect((await send('203.0.113.9')).status).toBe(401)
    expect(receive).toHaveBeenCalledTimes(3)
    const res = await send('203.0.113.9')
    expect(res.status).toBe(429)
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await res.text()).toBe('')
    expect(receive).toHaveBeenCalledTimes(3)
  })

  it('X-Forwarded-For from a peer that is not the proxy changes nothing', async () => {
    receive.mockClear()
    for (let i = 0; i < 3; i++) await send('198.51.100.20', `192.0.2.${i}`)
    expect((await send('198.51.100.20', '192.0.2.200')).status).toBe(429)
    expect(receive).toHaveBeenCalledTimes(3)
  })

  it('behind the proxy, the forwarded client is counted, not the proxy', async () => {
    receive.mockClear()
    for (let i = 0; i < 3; i++) await send('127.0.0.1', '192.0.2.50')
    expect((await send('127.0.0.1', '192.0.2.50')).status).toBe(429)
    expect((await send('127.0.0.1', '192.0.2.51')).status).toBe(401)
    expect(receive).toHaveBeenCalledTimes(4)
  })

  it('one endpoint failing behind a shared sender address does not stop another endpoint', async () => {
    receive.mockClear()
    const other = `/api/webhooks/wh_${'B'.repeat(43)}`
    for (let i = 0; i < 3; i++) await send('198.51.100.30')
    expect((await send('198.51.100.30')).status).toBe(429)
    expect((await send('198.51.100.30', undefined, other)).status).toBe(401)
    expect(receive).toHaveBeenCalledTimes(4)
  })
})
