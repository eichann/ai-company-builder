/**
 * Integration Test: 「ブラウザ操作」's 準備の1枚 over HTTP (routes/browser-readiness.ts with the real composition). The
 * decision it guards: **the readiness answer and the write gate agree** — whenever one condition is missing, the gate
 * (`POST /browser-frame-runs`, which asks the same facts) refuses and the readiness names exactly that condition; when
 * nothing is missing, it says ready and the gate lets a run start. So the person never reads 「準備ができました」 before a
 * refusal, nor a next step that is not the one in the way.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'br-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono } from 'hono'
import { randomBytes } from 'crypto'
import { db, initDatabase } from '../../src/db'
import { companiesRoute } from '../../src/routes/companies'
import { agentBrowserRoute } from '../../src/routes/agent-browser'
import { browserDevicesRoute } from '../../src/routes/browser-devices'
import { browserLinesRoute } from '../../src/routes/browser-lines'
import { browserFramesRoute } from '../../src/routes/browser-frames'
import { browserReadinessRoute } from '../../src/routes/browser-readiness'
import { BROWSER_READINESS_WORDS } from '../../../shared/core/browser-readiness'
import { browserRecordingProblem } from '../../../shared/core/browser-recording'

const app = new Hono()
app.route('/api/companies', companiesRoute)
for (const r of [agentBrowserRoute, browserDevicesRoute, browserLinesRoute, browserFramesRoute, browserReadinessRoute]) app.route('/api/companies/:companyId', r)

const CO = 'br-co'
const BASE = `/api/companies/${CO}`
const HOST = 'orders.example.co.jp'
const DEVICE_HEADER = 'X-ACB-Browser-Device'
const ts = (ms = Date.now()) => new Date(ms).toISOString()
const newKey = () => `v1.${randomBytes(32).toString('base64url')}`
const ALICE_PC = newKey()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function call(user: string, method: string, path: string, body?: unknown, key?: string) {
  currentUser.id = user
  const res = await app.request(path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(key ? { [DEVICE_HEADER]: key } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json, headers: res.headers }
}

const setting = (mode: 'on' | 'off', level: 'read' | 'write') => ({ mode, sites: [{ host: HOST, level, assetHosts: [] }] })
const grant = (level: 'read' | 'write') => call('br-owner', 'PUT', `${BASE}/browser-site-grants/br-alice`, { host: HOST, level })

/** What alice's app would ask, and what the gate does with an AI-written plan on the same site from the same PC. */
async function both(query: string, key: string | undefined, gateBody: unknown) {
  const ready = await call('br-alice', 'GET', `${BASE}/browser-readiness?${query}`, undefined, key)
  expect(ready.status, JSON.stringify(ready.json)).toBe(200)
  const gate = await call('br-alice', 'POST', `${BASE}/browser-frame-runs`, gateBody, key)
  if (gate.status === 201) await call('br-alice', 'POST', `${BASE}/browser-frame-runs/${gate.json.data.id}/end`, undefined, key)
  return { ready: ready.json.data, gate: { status: gate.status, code: gate.json?.code as string | undefined }, headers: ready.headers }
}
const adhoc = (domain = HOST) => ({ plan: { domain, writes: [{ method: 'POST', path: '/api/orders/register', max: 1 }] } })

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'br-owner', ts(), ts())
  for (const [u, r] of Object.entries({ 'br-owner': 'owner', 'br-alice': 'member' })) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(Date.now() - 60_000), ts(Date.now() - 60_000))
  }
})

describe('「ブラウザ操作」 準備の1枚 and the write gate agree', () => {
  it('from nothing: the person\'s own step first (this PC), uncached, and the gate refuses', async () => {
    const r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.ready).toMatchObject({ ready: false, next: { condition: 'pc-not-registered', who: 'you', words: BROWSER_READINESS_WORDS['pc-not-registered'].words } })
    expect(r.gate.status).not.toBe(201)
  })

  it('everything in place: ready, and the gate starts a run; each single missing condition is the one named and the gate refuses', async () => {
    expect((await call('br-owner', 'PUT', `${BASE}/agent-browser`, setting('on', 'write'))).status).toBe(200)
    expect((await grant('write')).status).toBe(200)
    const asked = await call('br-alice', 'POST', `${BASE}/browser-devices`, { label: 'alice の Mac' }, ALICE_PC)
    expect(asked.status, JSON.stringify(asked.json)).toBe(201)

    // The PC asked for, not yet enabled: the admin's part, told last.
    let r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['pc-waiting', 'BROWSER_DEVICE_PENDING'])
    expect(r.ready.next.who).toBe('admin')

    expect((await call('br-owner', 'POST', `${BASE}/browser-devices/${asked.json.data.id}/enable`)).status).toBe(200)
    r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect(r.ready.ready, JSON.stringify(r.ready)).toBe(true)
    expect(r.gate.status).toBe(201)

    // No key from this PC.
    r = await both(`host=${HOST}`, undefined, adhoc())
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['pc-not-registered', 'BROWSER_DEVICE_NOT_REGISTERED'])

    // Another site, not registered.
    r = await both('host=other.example.co.jp', ALICE_PC, adhoc('other.example.co.jp'))
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['site-not-registered', 'BROWSER_NOT_ALLOWED'])

    // The person at 見るだけ.
    expect((await grant('read')).status).toBe(200)
    r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['person-read-only', 'BROWSER_TYPE_NOT_GRANTED'])
    expect((await grant('write')).status).toBe(200)

    // A Skill that is not there.
    r = await both('skill=no-such-skill', ALICE_PC, { skill: 'no-such-skill' })
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['skill-not-found', 'BROWSER_SKILL_NOT_FOUND'])

    // The company off (the person's 変えてよい stays: the setting keeps the site).
    expect((await call('br-owner', 'PUT', `${BASE}/agent-browser`, setting('off', 'write'))).status).toBe(200)
    r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['company-off', 'BROWSER_NOT_ALLOWED'])

    // The site lowered to 見るだけ (which also takes 変えてよい away): the site's level is the one told first.
    expect((await call('br-owner', 'PUT', `${BASE}/agent-browser`, setting('on', 'read'))).status).toBe(200)
    r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['site-read-only', 'BROWSER_NOT_ALLOWED'])

    // Back in place, then this PC stopped: registering again is the person's own step.
    expect((await call('br-owner', 'PUT', `${BASE}/agent-browser`, setting('on', 'write'))).status).toBe(200)
    expect((await grant('write')).status).toBe(200)
    expect((await both(`host=${HOST}`, ALICE_PC, adhoc())).ready.ready).toBe(true)
    expect((await call('br-owner', 'POST', `${BASE}/browser-devices/${asked.json.data.id}/revoke`)).status).toBe(200)
    r = await both(`host=${HOST}`, ALICE_PC, adhoc())
    expect([r.ready.next?.condition, r.gate.code]).toEqual(['pc-stopped', 'BROWSER_DEVICE_REVOKED'])
  })

  it('says the newest recording format this server takes, ready or not: the very one its own check takes', async () => {
    const of = (format: number) => browserRecordingProblem({ format, domain: HOST, hosts: [], steps: [{ id: 1, kind: 'page', address: '/orders' }] }, HOST)
    const seen = new Set<unknown>()
    for (const key of [ALICE_PC, undefined, newKey()]) {
      const r = await call('br-alice', 'GET', `${BASE}/browser-readiness?host=${HOST}`, undefined, key)
      seen.add(r.json.data.recordingFormat)
    }
    expect([...seen]).toEqual([3])
    expect([of(3), of(4)]).toEqual([null, 'format'])
  })

  it('asks for a site or a Skill, spelled as registered', async () => {
    expect((await call('br-alice', 'GET', `${BASE}/browser-readiness`)).status).toBe(400)
    expect((await call('br-alice', 'GET', `${BASE}/browser-readiness?host=Orders.Example.co.jp`)).status).toBe(400)
  })
})
