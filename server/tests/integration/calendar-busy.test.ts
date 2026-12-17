/**
 * Integration Test: the member's AI asks when the member is taken (`GET /api/records-ai/calendar/busy`, calendar.md
 * "Free slots for the AI"), end to end against the fake Google through the practice redirect, with the real route,
 * services, database, key broker and Google permissions.
 *
 * What it protects (each mutation-checked):
 * - only the token's member's own calendar, with their own permission; a colleague's meetings never show, and a
 *   member without a permission gets nothing (no Google call) although colleagues have one;
 * - the times only: no title, attendee, place or id in the answer, any table or any log line;
 * - what takes the time: accepted / tentative / private meetings and all-day events (even shown as available);
 *   declined and shown-as-available meetings do not; overlapping ones merged;
 * - a span that is not instants with a zone, empty, over 31 days, in the past or too far is refused before Google;
 * - the company's own holidays in the span come with the answer;
 * - a session is not a record token; `no-store`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeGoogle, type FakeGoogle } from '../fakes/google/fake-google'
import { defaultGoogleSeed, GOOGLE_SEED } from '../fakes/google/seed'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const EMAILS: Record<string, { email: string; name: string }> = {
  'busy-owner': { email: 'owner@div.example', name: '阿部 部長' },
  'busy-sato': { email: GOOGLE_SEED.member, name: '佐藤 健' },
  'busy-tanaka': { email: GOOGLE_SEED.colleague, name: '田中 誠' },
  'busy-yamada': { email: 'yamada@div.example', name: '山田 葵' },
}
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@x`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.filter(id => EMAILS[id]).map(id => [id, EMAILS[id]]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const PUBLIC = 'http://localhost:13004'
const REDIRECT = `${PUBLIC}/api/oauth/google/callback`
const CLIENT_ID = '123456789012-busy.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-busy-0123456789'
const ts = () => new Date().toISOString()
const TITLES = {
  accepted: '見積もりの打ち合わせ（株式会社サンプル）', tentative: '仮の打ち合わせ', declined: '断った会議',
  free: '空きとして入れた作業', allDay: '展示会（終日）', private: '人事面談（非公開）', colleague: '田中の1on1',
}
const J = (local: string) => `${local}:00+09:00`
const Z = (local: string) => new Date(J(local)).toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let google: FakeGoogle
let googleServer: ServerType
let kekDir: string
let CO: string
const logLines: string[] = []

async function call(user: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  currentUser.id = user
  const res: Response = await app.request(`${PUBLIC}${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  let json: Json = null
  try { json = JSON.parse(text) } catch { /* a page */ }
  return { status: res.status, body: json, text, headers: res.headers }
}
const C = () => `/api/companies/${CO}`
async function tokenOf(user: string): Promise<string> {
  const r = await call(user, 'POST', `${C()}/me/record-tokens`, { conversationId: `conv-${user}`, agent: 'claude-code', scope: 'read' })
  expect(r.status, r.text).toBe(201)
  return r.body.data.token
}
const busy = (token: string, query: string) => call(null, 'GET', `/api/records-ai/calendar/busy${query}`, undefined, { Authorization: `Bearer ${token}` })
const span = (from: string, to: string) => `?from=${encodeURIComponent(J(from))}&to=${encodeURIComponent(J(to))}`
const calendarAsks = (before: number) => google.requests.slice(before).filter(r => r.path.endsWith('/events'))

async function allow(user: string, email: string) {
  google.signIn({ email })
  const r = await call(user, 'POST', `${C()}/me/google/connect`, { features: ['minutes'] })
  expect(r.status, r.text).toBe(200)
  const res = await fetch(r.body.data.authorizeUrl, { redirect: 'manual' })
  const back = new URL(res.headers.get('location')!)
  const page = await call(null, 'GET', `/api/oauth/google/callback${back.search}`)
  expect(page.status, page.text).toBe(200)
}

function listen(fetchFn: (req: Request) => Response | Promise<Response>): Promise<ServerType> {
  return new Promise(resolve => {
    const s = serve({ fetch: fetchFn, port: 0, hostname: '127.0.0.1' }, () => resolve(s))
  })
}

beforeAll(async () => {
  const seed = defaultGoogleSeed()
  const sato = (responseStatus: 'accepted' | 'tentative' | 'declined') => ({ email: GOOGLE_SEED.member, responseStatus })
  const organizer = 'boss@a-corp.example'
  seed.events.push(
    { id: 'b0accepted00001', summary: TITLES.accepted, start: J('2026-11-20T10:00'), end: J('2026-11-20T11:00'), organizer, attendees: [sato('accepted')] },
    { id: 'b0tentative0001', summary: TITLES.tentative, start: J('2026-11-20T10:30'), end: J('2026-11-20T11:30'), organizer, attendees: [sato('tentative')] },
    { id: 'b0declined00001', summary: TITLES.declined, start: J('2026-11-20T14:00'), end: J('2026-11-20T15:00'), organizer, attendees: [sato('declined')] },
    { id: 'b0free000000001', summary: TITLES.free, start: J('2026-11-20T16:00'), end: J('2026-11-20T17:00'), organizer: GOOGLE_SEED.member, attendees: [], transparency: 'transparent' },
    { id: 'b0private000001', summary: TITLES.private, start: J('2026-11-22T09:00'), end: J('2026-11-22T10:00'), organizer: GOOGLE_SEED.member, attendees: [], visibility: 'private' },
    { id: 'b0allday0000001', summary: TITLES.allDay, start: '2026-11-24', end: '2026-11-25', organizer: GOOGLE_SEED.member, attendees: [], allDay: true, transparency: 'transparent' },
    { id: 'b0colleague0001', summary: TITLES.colleague, start: J('2026-11-21T10:00'), end: J('2026-11-21T10:30'), organizer: GOOGLE_SEED.colleague, attendees: [{ email: GOOGLE_SEED.colleague, responseStatus: 'accepted' }] },
  )
  google = createFakeGoogle({ seed })
  google.addClient({ clientId: CLIENT_ID, clientSecret: SECRET, redirectUris: [REDIRECT] })
  googleServer = await listen(google.app.fetch)

  kekDir = makeTempDir('acb-busy-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PUBLIC_URL: PUBLIC, ACB_ALLOW_FAKE_UPSTREAMS: '1',
    ACB_FAKE_GOOGLE_URL: `http://127.0.0.1:${(googleServer.address() as AddressInfo).port}`,
  })
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logLines.push(args.map(String).join(' ')) })
  }
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  const { requestLog } = await import('../../src/lib/request-log')
  app = new Hono()
  app.use('*', requestLog())
  app.route('/api/companies/:companyId', (await import('../../src/routes/google')).googleRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/task-settings')).taskSettingsRoute)
  app.route('/api/records-ai/calendar', (await import('../../src/routes/calendar')).recordsAiCalendarRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)

  const company = await services.companies.create('busy-owner', 'Busy', 'busy-co')
  CO = company.id
  for (const u of ['busy-sato', 'busy-tanaka', 'busy-yamada']) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, 'member', ts(), ts())
  }
  expect((await call('busy-owner', 'PUT', `${C()}/google/client`, { clientId: CLIENT_ID, clientSecret: SECRET, domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
  const settings = (await call('busy-owner', 'GET', `${C()}/task-settings`)).body.data
  const put = await call('busy-owner', 'PUT', `${C()}/task-settings`, { ...settings.settings, companyHolidays: [{ date: '2026-11-26', name: '創立記念日' }, { date: '2026-12-18', name: '納会' }] })
  expect(put.status, put.text).toBe(200)
  await allow('busy-sato', GOOGLE_SEED.member)
  await allow('busy-tanaka', GOOGLE_SEED.colleague)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(J('2026-11-19T09:00')))
})

afterAll(async () => {
  vi.useRealTimers()
  google.close()
  await new Promise(r => googleServer.close(r))
  rmSync(kekDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PUBLIC_URL', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_GOOGLE_URL']) delete process.env[k]
})

describe('GET /api/records-ai/calendar/busy', () => {
  it("the member's own taken times, merged, with the company's holidays in the span — times only", async () => {
    const r = await busy(await tokenOf('busy-sato'), span('2026-11-20T00:00', '2026-11-27T00:00'))
    expect(r.status, r.text).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.body.data).toEqual({
      from: Z('2026-11-20T00:00'), to: Z('2026-11-27T00:00'), timeZone: 'Asia/Tokyo', reason: null,
      busy: [
        { start: Z('2026-11-20T10:00'), end: Z('2026-11-20T11:30') }, // accepted + tentative, merged
        { start: Z('2026-11-22T09:00'), end: Z('2026-11-22T10:00') }, // private: its time is still taken
        { start: Z('2026-11-24T00:00'), end: Z('2026-11-25T00:00') }, // all day, though shown as available
      ],
      companyHolidays: ['2026-11-26'],
    })
    for (const leak of [...Object.values(TITLES), '@', 'b0accepted', 'a-corp']) expect(r.text).not.toContain(leak)
  })

  it("only the token's member: a colleague's meeting is never in another's answer; no permission → not-connected, no Google call", async () => {
    const t = await busy(await tokenOf('busy-tanaka'), span('2026-11-21T00:00', '2026-11-22T00:00'))
    expect(t.body.data.busy).toEqual([{ start: Z('2026-11-21T10:00'), end: Z('2026-11-21T10:30') }])
    const s = await busy(await tokenOf('busy-sato'), `${span('2026-11-21T00:00', '2026-11-22T00:00')}&userId=busy-tanaka&calendarId=${encodeURIComponent(GOOGLE_SEED.colleague)}`)
    expect(s.body.data.busy).toEqual([])
    const before = google.requests.length
    const y = await busy(await tokenOf('busy-yamada'), span('2026-11-21T00:00', '2026-11-22T00:00'))
    expect(y.status).toBe(200)
    expect(y.body.data).toMatchObject({ busy: [], reason: 'not-connected' })
    expect(google.requests.length).toBe(before)
  })

  it('a span that is not instants with a zone, empty, over 31 days, past or too far is refused before Google', async () => {
    const token = await tokenOf('busy-sato')
    const before = google.requests.length
    for (const q of [
      '', '?from=2026-11-20T00:00&to=2026-11-21T00:00', `?from=${encodeURIComponent(J('2026-11-20T00:00'))}`,
      span('2026-11-21T00:00', '2026-11-20T00:00'), span('2026-11-20T00:00', '2026-11-20T00:00'),
      span('2026-11-20T00:00', '2026-12-21T00:01'), span('2026-11-10T00:00', '2026-11-12T00:00'),
      span('2027-06-01T00:00', '2027-06-02T00:00'), '?from=yesterday&to=tomorrow',
    ]) {
      const r = await busy(token, q)
      expect(r.status, q).toBe(400)
    }
    expect(calendarAsks(before)).toEqual([])
    // 31 days is the most, and Google is asked exactly the span.
    const ok = await busy(token, span('2026-11-20T00:00', '2026-12-21T00:00'))
    expect(ok.status, ok.text).toBe(200)
    const q = new URLSearchParams(calendarAsks(before)[0].search)
    // A day more on each side (all-day events of a calendar in another zone), the answer cut to the span.
    expect([q.get('timeMin'), q.get('timeMax')]).toEqual([Z('2026-11-19T00:00'), Z('2026-12-22T00:00')])
    expect(ok.body.data.busy[0].start).toBe(Z('2026-11-20T10:00'))
    expect(ok.body.data.companyHolidays).toEqual(['2026-11-26', '2026-12-18'])
  })

  it('a session is not a record token', async () => {
    expect((await call('busy-sato', 'GET', `/api/records-ai/calendar/busy${span('2026-11-20T00:00', '2026-11-21T00:00')}`)).status).toBe(401)
  })

  it('nothing is kept: no meeting title in any table or log line', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    const stored = tables.map(t => JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all())).join('\n')
    for (const title of Object.values(TITLES)) {
      expect(stored).not.toContain(title)
      expect(logLines.join('\n')).not.toContain(title)
    }
  })
})
