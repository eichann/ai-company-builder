/**
 * Integration Test: staging's practice HubSpot (milestone 3, lib/config.ts
 * `practiceUpstreamsFrom`, adapters/upstream-practice.ts).
 *
 * - **It cannot switch on in production**: NODE_ENV=production, a missing
 *   staging marker, a public (non-local) PUBLIC_URL or a target that is not
 *   on this machine each leave HubSpot's requests going to the real way out,
 *   whatever ACB_FAKE_HUBSPOT_URL says.
 * - When it is on, the key check and the relay for `hubspot` connect to the
 *   practice server (the request still names api.hubapi.com); other services
 *   are untouched; the admin view says so (`practice`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { createServer, type IncomingHttpHeaders, type Server } from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { UpstreamClient, UpstreamRequest } from '../../src/ports/upstream'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { testSecret } from '../helpers/opened-secret'
import { withSecretHeader } from '../../src/ports/opened-secret'

// lib/config reads BROKER_KEK_FILE when first imported: loaded in beforeAll, after it is set.
let practiceUpstreamsFrom: typeof import('../../src/lib/config').practiceUpstreamsFrom

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const FAKE_HUBSPOT = 'pat-fake-test-key-NOT-REAL-practice-0123456789'
const FAKE_OPENAI = 'fake-test-key-NOT-REAL-practice-openai-98765'
const CO = 'pu-co'
const ts = () => new Date().toISOString()
const owner = { companyId: CO, userId: 'pu-owner', role: 'owner' }
const everyone = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any
let kekDir: string
let practice: Server
let practiceUrl: string
const atPractice: Array<{ method: string; url: string; headers: IncomingHttpHeaders }> = []
/** The real way out in these tests: records what would have left for the internet. */
const outbound: UpstreamRequest[] = []
const realWayOut: UpstreamClient = {
  async send(req) {
    outbound.push(req)
    return { ok: true, response: { status: 200, headers: [], body: (async function* () { yield new TextEncoder().encode('{}') })(), viaPrivateAddress: false } }
  },
}

const staging = () => ({ ACB_ALLOW_FAKE_UPSTREAMS: '1', NODE_ENV: 'development', PUBLIC_URL: 'http://localhost:13001', ACB_FAKE_HUBSPOT_URL: practiceUrl })

async function servicesFor(env: Record<string, string | undefined>) {
  const { createServices } = await import('../../src/composition')
  return createServices(db, undefined, { upstream: realWayOut, keyCheck: true, practiceUpstreams: practiceUpstreamsFrom(env) })
}

/** Registers a HubSpot key (its check is the one request) and says where that request went. */
async function checkGoesTo(env: Record<string, string | undefined>): Promise<'practice' | 'real'> {
  const services = await servicesFor(env)
  const [p, o] = [atPractice.length, outbound.length]
  const r = await services.keyBroker.create(owner, { service: 'hubspot', displayName: `H-${randomBytes(3).toString('hex')}`, secret: FAKE_HUBSPOT, audience: everyone })
  expect(r).toMatchObject({ ok: true })
  const went = [atPractice.length - p, outbound.length - o]
  expect(went.reduce((a, b) => a + b)).toBe(1)
  return went[0] === 1 ? 'practice' : 'real'
}

beforeAll(async () => {
  kekDir = makeTempDir('acb-pu-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  ;({ practiceUpstreamsFrom } = await import('../../src/lib/config'))
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'pu-owner', ts(), ts())
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-pu-owner', 'pu-owner', CO, 'owner', ts(), ts())
  practice = createServer((req, res) => {
    atPractice.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers })
    req.resume()
    req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"results":[]}') })
  })
  await new Promise<void>(r => practice.listen(0, '127.0.0.1', r))
  practiceUrl = `http://127.0.0.1:${(practice.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise(r => practice.close(r))
  rmSync(kekDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
})

describe('the practice HubSpot (staging only)', () => {
  it('cannot switch on in production, without the staging marker, behind a public URL, or towards a host off this machine', async () => {
    const refused: Array<[string, Record<string, string | undefined>]> = [
      ['production', { ...staging(), NODE_ENV: 'production' }],
      ['production (any case)', { ...staging(), NODE_ENV: ' Production ' }],
      ['no marker', { ...staging(), ACB_ALLOW_FAKE_UPSTREAMS: undefined }],
      ['marker not 1', { ...staging(), ACB_ALLOW_FAKE_UPSTREAMS: 'true' }],
      ['public URL', { ...staging(), PUBLIC_URL: 'https://acb.example.com' }],
      ['target off this machine', { ...staging(), ACB_FAKE_HUBSPOT_URL: 'http://fake-hubspot.example.com:4010' }],
      ['target with a path', { ...staging(), ACB_FAKE_HUBSPOT_URL: `${practiceUrl}/crm` }],
      ['target with a user', { ...staging(), ACB_FAKE_HUBSPOT_URL: practiceUrl.replace('http://', 'http://u:p@') }],
    ]
    for (const [why, env] of refused) {
      expect([why, practiceUpstreamsFrom(env).state]).toEqual([why, 'ignored'])
      expect([why, await checkGoesTo(env)]).toEqual([why, 'real'])
    }
    expect(practiceUpstreamsFrom({ NODE_ENV: 'development' }).state).toBe('off')
  })

  it('on staging, HubSpot (check and relay) connects to the practice server, other services do not, and the admin view says so', async () => {
    expect(await checkGoesTo(staging())).toBe('practice')
    const seen = atPractice.at(-1)!
    expect([seen.method, seen.url, seen.headers.authorization]).toEqual(['GET', '/crm/objects/2026-03/deals', `Bearer ${FAKE_HUBSPOT}`])

    const services = await servicesFor(staging())
    const before = outbound.length
    expect((await services.keyBroker.create(owner, { service: 'openai', displayName: 'O', secret: FAKE_OPENAI, audience: everyone })).ok).toBe(true)
    expect(outbound.slice(before).map(r => r.host)).toEqual(['api.openai.com'])

    const view = services.keyBroker.get(owner)
    if (!view.ok) throw new Error('view refused')
    expect(view.value.services.filter(s => s.practice).map(s => s.service)).toEqual(['hubspot'])
    const real = (await servicesFor({ ...staging(), NODE_ENV: 'production' })).keyBroker.get(owner)
    if (!real.ok) throw new Error('view refused')
    expect(real.value.services.filter(s => s.practice)).toEqual([])

    // Earlier checks left several HubSpot keys: the admin chooses which one the service uses.
    const latest = view.value.keys.filter(k => k.service === 'hubspot' && k.scope === 'company').at(-1)!
    expect(services.keyBroker.setDefaultKey(owner, 'hubspot', { keyId: latest.id }).ok).toBe(true)
    const member = { companyId: CO, userId: 'pu-owner', role: 'owner' }
    const token = services.brokerTokens.issue(member, { conversationId: 'c-pu', services: ['hubspot'] }).value!.token as string
    const { Hono } = await import('hono')
    const { brokerRelayRoutes } = await import('../../src/routes/broker-relay')
    const app = new Hono().route('/api/broker', brokerRelayRoutes(services.brokerRelay))
    const res = await app.request('http://acb.test/api/broker/hubspot/crm/v3/objects/deals/search', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"limit":1}',
    })
    expect(res.status).toBe(200)
    expect(atPractice.at(-1)!.url).toBe('/crm/v3/objects/deals/search')
  })

  it('a real secret is never registered for, nor sent to, the practice copy (review §5.8)', async () => {
    const REAL = 'pat-na1-NOT-REAL-but-not-a-practice-key-0123'
    const services = await servicesFor(staging())
    const before = atPractice.length
    // Registering a company key, replacing one, and a member's own key: refused before anything is sent.
    expect(await services.keyBroker.create(owner, { service: 'hubspot', displayName: 'Real', secret: REAL, audience: everyone }))
      .toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'REAL_KEY_ON_PRACTICE' } })
    const made = await services.keyBroker.create(owner, { service: 'hubspot', displayName: `P-${randomBytes(3).toString('hex')}`, secret: FAKE_HUBSPOT, audience: everyone })
    const keyId = made.ok ? made.value.keys.find(k => k.displayName.startsWith('P-'))!.id : ''
    expect(await services.keyBroker.replaceSecret(owner, keyId, { secret: REAL })).toMatchObject({ ok: false, body: { code: 'REAL_KEY_ON_PRACTICE' } })
    expect(await services.ownBrokerKeys.save(owner, 'hubspot', { secret: REAL })).toMatchObject({ ok: false, body: { code: 'REAL_KEY_ON_PRACTICE' } })
    expect(atPractice.length - before).toBe(1) // only the practice key's own check
    // A real key saved while the redirect was off is never sent once it is on.
    const { practiceUpstream } = await import('../../src/adapters/upstream-practice')
    const way = practiceUpstream(realWayOut, (practiceUpstreamsFrom(staging()) as { upstreams: never[] }).upstreams)
    const deals = (key: string) => ({ host: 'api.hubapi.com', method: 'GET', path: '/crm/objects/2026-03/deals', ...withSecretHeader({}, 'authorization', testSecret(key), 'Bearer {key}'), body: null, allowPrivateHosts: [], signal: new AbortController().signal, headersTimeoutMs: 5000 })
    expect(await way.send(deals(REAL))).toEqual({ ok: false, reason: 'practice-real-secret' })
    expect(atPractice.length - before).toBe(1)
    // The same request with the practice key goes there.
    const control = await way.send(deals(FAKE_HUBSPOT))
    expect(control.ok).toBe(true)
    if (control.ok) for await (const chunk of control.response.body) void chunk
    expect(atPractice.length - before).toBe(2)
    // Off staging the same real key is accepted (no practice copy).
    const prod = await servicesFor({ ...staging(), NODE_ENV: 'production' })
    expect((await prod.keyBroker.create(owner, { service: 'hubspot', displayName: `R-${randomBytes(3).toString('hex')}`, secret: REAL, audience: everyone })).ok).toBe(true)
  })

  it('per service: the practice Google alone leaves HubSpot real (a real HubSpot key saves, and goes out the real way)', async () => {
    // Staging for milestone 4: only ACB_FAKE_GOOGLE_URL, while the HubSpot test account is real.
    const googleOnly = { ACB_ALLOW_FAKE_UPSTREAMS: '1', NODE_ENV: 'development', PUBLIC_URL: 'http://localhost:13001', ACB_FAKE_GOOGLE_URL: practiceUrl }
    const parsed = practiceUpstreamsFrom(googleOnly)
    if (parsed.state !== 'on') throw new Error(`practice: ${JSON.stringify(parsed)}`)
    expect(new Set(parsed.upstreams.map(u => u.service))).toEqual(new Set(['google']))
    expect(parsed.upstreams.map(u => u.host)).not.toContain('api.hubapi.com')

    const REAL = 'pat-na1-NOT-REAL-but-not-a-practice-key-4567'
    const services = await servicesFor(googleOnly)
    const [p, o] = [atPractice.length, outbound.length]
    const made = await services.keyBroker.create(owner, { service: 'hubspot', displayName: `G-${randomBytes(3).toString('hex')}`, secret: REAL, audience: everyone })
    expect(made.ok).toBe(true)
    // The key's check went to the real way out, not to the practice copy.
    expect(atPractice.length - p).toBe(0)
    expect(outbound.slice(o).map(r => r.host)).toEqual(['api.hubapi.com'])
    const view = services.keyBroker.get(owner)
    if (!view.ok) throw new Error('view refused')
    expect(view.value.services.filter(s => s.practice)).toEqual([])
    // The relay too: HubSpot through the real way out (this key chosen among the test's several).
    const keyId = made.ok ? made.value.keys.find(k => k.service === 'hubspot' && k.last4 === REAL.slice(-4))!.id : ''
    expect(services.keyBroker.setDefaultKey(owner, 'hubspot', { keyId }).ok).toBe(true)
    const token = services.brokerTokens.issue(owner, { conversationId: 'c-pu-g', services: ['hubspot'] }).value!.token as string
    const { Hono } = await import('hono')
    const { brokerRelayRoutes } = await import('../../src/routes/broker-relay')
    const app = new Hono().route('/api/broker', brokerRelayRoutes(services.brokerRelay))
    const before = outbound.length
    const res = await app.request('http://acb.test/api/broker/hubspot/crm/v3/objects/deals/search', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"limit":1}',
    })
    expect(res.status).toBe(200)
    expect(outbound.slice(before).map(r => r.host)).toEqual(['api.hubapi.com'])
    expect(atPractice.length - p).toBe(0)

    // And the other way round: the practice HubSpot alone never redirects Google.
    const hubspotOnly = practiceUpstreamsFrom(staging())
    if (hubspotOnly.state !== 'on') throw new Error('practice off')
    expect(hubspotOnly.upstreams.map(u => u.service)).toEqual(['hubspot'])
  })
})
