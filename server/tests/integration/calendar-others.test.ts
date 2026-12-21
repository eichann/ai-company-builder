/**
 * Integration Test: other people's calendars a member chose to read (shared/core/calendar-others.ts) — the member's
 * own list (`/me/calendar/others`), the AI's read (`GET /api/records-ai/calendar/others`) and the operation
 * `calendar.others` (the phone's entrance to the door), end to end against the fake Google with the real routes,
 * services, database, key broker and Google permissions.
 *
 * What it protects (each mutation-checked):
 * - Google decides: a calendar Google does not show the member never appears, not even its address — at the add, and
 *   at every read after a share is taken away (the list kept says nothing); ACB adds no access;
 * - only id, title, times, all-day and busy: never a description, a guest's address, a call link or a place; Google is
 *   asked for those fields only, with the read permission (`calendar.events.readonly`) and nothing more;
 * - times only where Google shows times only (free/busy), and no title for an event marked private;
 * - only addresses of the company's domain go on the list, at most 30; each member's list is their own;
 * - the member's permission revoked, the company's 「予定と議事録を読む」 off, the AI stopped → nothing read;
 * - nothing is kept but the addresses: no title in any table or log line.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeGoogle, type FakeGoogle } from '../fakes/google/fake-google'
import { defaultGoogleSeed, GOOGLE_SEED } from '../fakes/google/seed'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const MENTOR_FB = 'yamada@div.example'
const HIDDEN = 'kimura.hidden@div.example'
const EMAILS: Record<string, { email: string; name: string }> = {
  'co-owner': { email: 'owner@div.example', name: '阿部 部長' },
  'co-sato': { email: GOOGLE_SEED.member, name: '佐藤 健' },
  'co-tanaka': { email: GOOGLE_SEED.colleague, name: '田中 誠' },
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
const PUBLIC = 'http://localhost:13005'
const REDIRECT = `${PUBLIC}/api/oauth/google/callback`
const CLIENT_ID = '123456789012-others.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-others-0123456789'
const ts = () => new Date().toISOString()
const SECRETS = {
  description: 'メンターの面談メモ（説明）', guest: 'student.guest@a-corp.example', meet: 'abc-defg-hij', place: '本社 3F 会議室',
}
const TITLES = { mentoring: '受講生メンタリング', private: '通院（非公開）', fb: '山田の作業時間', hidden: '木村の秘密の予定' }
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
const span = (from: string, to: string) => `?from=${encodeURIComponent(J(from))}&to=${encodeURIComponent(J(to))}`
const others = (token: string, query = span('2026-12-21T00:00', '2026-12-26T00:00')) =>
  call(null, 'GET', `/api/records-ai/calendar/others${query}`, undefined, { Authorization: `Bearer ${token}` })
const add = (user: string, calendar: unknown) => call(user, 'POST', `${C()}/me/calendar/others`, { calendar })
const listOf = async (user: string) => (await call(user, 'GET', `${C()}/me/calendar/others`)).body.data.calendars.map((c: Json) => c.calendar)
const otherAsks = (before: number) => google.requests.slice(before).filter(r => r.path.endsWith('/events') && !r.path.includes('/primary/'))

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
  const tanaka = GOOGLE_SEED.colleague
  seed.events.push(
    {
      id: 'co0mentoring001', summary: TITLES.mentoring, start: J('2026-12-22T10:00'), end: J('2026-12-22T11:00'), organizer: tanaka,
      attendees: [{ email: tanaka, responseStatus: 'accepted' }, { email: SECRETS.guest, responseStatus: 'accepted' }], meetingCode: SECRETS.meet,
    },
    { id: 'co0private00001', summary: TITLES.private, start: J('2026-12-23T15:00'), end: J('2026-12-23T16:00'), organizer: tanaka, attendees: [], visibility: 'private' },
    { id: 'co0allday000001', summary: '研修（終日）', start: '2026-12-24', end: '2026-12-25', organizer: tanaka, attendees: [], allDay: true, transparency: 'transparent' },
    { id: 'co0fb0000000001', summary: TITLES.fb, start: J('2026-12-22T13:00'), end: J('2026-12-22T17:00'), organizer: MENTOR_FB, attendees: [] },
    { id: 'co0hidden000001', summary: TITLES.hidden, start: J('2026-12-22T09:00'), end: J('2026-12-22T10:00'), organizer: HIDDEN, attendees: [] },
  )
  google = createFakeGoogle({ seed })
  google.addClient({ clientId: CLIENT_ID, clientSecret: SECRET, redirectUris: [REDIRECT] })
  googleServer = await listen(google.app.fetch)

  kekDir = makeTempDir('acb-others-kek-')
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
  app.route('/api/companies/:companyId', (await import('../../src/routes/calendar')).calendarRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/phone')).phoneOpsRoute)
  app.route('/api/records-ai/calendar', (await import('../../src/routes/calendar')).recordsAiCalendarRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)

  const company = await services.companies.create('co-owner', 'Others', 'others-co')
  CO = company.id
  for (const u of ['co-sato', 'co-tanaka']) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, 'member', ts(), ts())
  }
  expect((await call('co-owner', 'PUT', `${C()}/google/client`, { clientId: CLIENT_ID, clientSecret: SECRET, domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
  await allow('co-sato', GOOGLE_SEED.member)
  await allow('co-tanaka', GOOGLE_SEED.colleague)
  // 田中 shows 佐藤 the details of his calendar; 山田 shows him times only; 木村 shows him nothing.
  google.shareCalendar(GOOGLE_SEED.colleague, GOOGLE_SEED.member, 'reader')
  google.shareCalendar(MENTOR_FB, GOOGLE_SEED.member, 'freeBusyReader')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(J('2026-12-21T09:00')))
})

afterAll(async () => {
  vi.useRealTimers()
  google.close()
  await new Promise(r => googleServer.close(r))
  rmSync(kekDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PUBLIC_URL', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_GOOGLE_URL']) delete process.env[k]
})

describe('the member\'s list of other people\'s calendars', () => {
  beforeEach(() => { db.prepare('DELETE FROM calendar_picks WHERE company_id = ?').run(CO) })
  it('only an address of the company\'s domain that Google shows the member goes on the list', async () => {
    expect((await add('co-sato', SECRETS.guest)).status).toBe(400)
    expect((await add('co-sato', 'someone@sub.div.example')).status).toBe(400)
    expect((await add('co-sato', 'not an address')).status).toBe(400)
    const before = google.requests.length
    // Google refuses 木村's calendar: not kept, and the refusal says nothing Google did not.
    const hidden = await add('co-sato', HIDDEN)
    expect(hidden.status).toBe(404)
    expect(hidden.text).not.toContain(TITLES.hidden)
    expect(otherAsks(before)).toHaveLength(1)
    expect(await listOf('co-sato')).toEqual([])
    expect((await add('co-sato', ` ${GOOGLE_SEED.colleague.toUpperCase()} `)).status).toBe(200)
    expect((await add('co-sato', MENTOR_FB)).status).toBe(200)
    expect(await listOf('co-sato')).toEqual([GOOGLE_SEED.colleague, MENTOR_FB])
    // Each member's list is their own.
    expect(await listOf('co-tanaka')).toEqual([])
  })

  it('at most 30 calendars', async () => {
    const at = ts()
    for (let i = 0; i < 30; i++) db.prepare('INSERT INTO calendar_picks (company_id, user_id, calendar, added_at) VALUES (?, ?, ?, ?)').run(CO, 'co-tanaka', `p${i}@div.example`, at)
    const before = google.requests.length
    expect((await add('co-tanaka', GOOGLE_SEED.member)).status).toBe(409)
    expect(google.requests.length).toBe(before)
    db.prepare("DELETE FROM calendar_picks WHERE company_id = ? AND user_id = 'co-tanaka'").run(CO)
  })
})

/** 佐藤's list as each read test expects it (each test runs alone too). */
function listForSato() {
  db.prepare("DELETE FROM calendar_picks WHERE company_id = ? AND user_id = 'co-sato'").run(CO)
  const at = ts()
  for (const c of [GOOGLE_SEED.colleague, MENTOR_FB]) db.prepare('INSERT INTO calendar_picks (company_id, user_id, calendar, added_at) VALUES (?, ?, ?, ?)').run(CO, 'co-sato', c, at)
}

describe('GET /api/records-ai/calendar/others', () => {
  beforeEach(listForSato)
  it('titles and times where Google shows details, times only where it shows free/busy — never a description, a guest or a link', async () => {
    const before = google.requests.length
    const r = await others(await tokenOf('co-sato'))
    expect(r.status, r.text).toBe(200)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(r.body.data).toEqual({
      from: Z('2026-12-21T00:00'), to: Z('2026-12-26T00:00'), timeZone: 'Asia/Tokyo', notShown: 0, reason: null,
      calendars: [
        {
          calendar: GOOGLE_SEED.colleague, detail: 'full', events: [
            { id: 'co0mentoring001', title: TITLES.mentoring, start: Z('2026-12-22T10:00'), end: Z('2026-12-22T11:00'), allDay: false, busy: true },
            { id: 'co0private00001', title: null, start: Z('2026-12-23T15:00'), end: Z('2026-12-23T16:00'), allDay: false, busy: true },
            { id: 'co0allday000001', title: '研修（終日）', start: Z('2026-12-24T00:00'), end: Z('2026-12-25T00:00'), allDay: true, busy: true },
          ],
        },
        {
          calendar: MENTOR_FB, detail: 'free-busy', events: [
            { id: null, title: null, start: Z('2026-12-22T13:00'), end: Z('2026-12-22T17:00'), allDay: false, busy: true },
          ],
        },
      ],
    })
    for (const leak of [...Object.values(SECRETS), TITLES.private, TITLES.fb, TITLES.hidden, HIDDEN, 'meet.google.com']) expect(r.text).not.toContain(leak)
    // Google is asked for those fields alone, with the read permission.
    const asks = otherAsks(before)
    expect(asks).toHaveLength(2)
    for (const a of asks) {
      const fields = new URLSearchParams(a.search).get('fields') ?? ''
      expect(fields).not.toMatch(/description|attendees|attachments|conferenceData|hangoutLink|location/)
      expect(fields).toContain('items(')
    }
  })

  it('a calendar Google refuses never appears, not even its name: a share taken away leaves it out whole', async () => {
    google.shareCalendar(GOOGLE_SEED.colleague, GOOGLE_SEED.member, null)
    try {
      const r = await others(await tokenOf('co-sato'))
      expect(r.status, r.text).toBe(200)
      expect(r.body.data.calendars.map((c: Json) => c.calendar)).toEqual([MENTOR_FB])
      expect(r.body.data.notShown).toBe(1)
      for (const leak of [GOOGLE_SEED.colleague, 'tanaka', TITLES.mentoring, 'co0mentoring001']) expect(r.text).not.toContain(leak)
      // The list itself is the member's own: still there, read again (and shown again) once Google shows it again.
      expect(await listOf('co-sato')).toContain(GOOGLE_SEED.colleague)
    } finally {
      google.shareCalendar(GOOGLE_SEED.colleague, GOOGLE_SEED.member, 'reader')
    }
    expect((await others(await tokenOf('co-sato'))).body.data.calendars).toHaveLength(2)
  })

  it('the company\'s 予定と議事録を読む off, or the AI stopped → nothing read from Google', async () => {
    const token = await tokenOf('co-sato')
    expect((await call('co-owner', 'PUT', `${C()}/google/features`, { feature: 'minutes', on: false })).status).toBe(200)
    try {
      const before = google.requests.length
      const r = await others(token)
      expect(r.status, r.text).toBe(200)
      expect(r.body.data).toMatchObject({ calendars: [], notShown: 0, reason: 'stopped' })
      expect(otherAsks(before)).toEqual([])
    } finally {
      expect((await call('co-owner', 'PUT', `${C()}/google/features`, { feature: 'minutes', on: true })).status).toBe(200)
    }
    const owner = { companyId: CO, userId: 'co-owner', role: 'owner' }
    const view = services.agentStops.stop(owner, {})
    expect(view.ok).toBe(true)
    try {
      const before = google.requests.length
      const r = await others(token)
      expect(r.status).not.toBe(200)
      expect(otherAsks(before)).toEqual([])
    } finally {
      for (const s of view.value.active) services.agentStops.release(owner, s.id)
    }
    // The stop of outside reads alone (not the whole AI) stops it too, as the AI's other reads with the member's Google.
    const outside = services.agentStops.stop(owner, { tool: 'web' })
    expect(outside.ok, JSON.stringify(outside)).toBe(true)
    try {
      const before = google.requests.length
      const r = await others(token)
      expect(r.status).toBe(403)
      expect(r.body.code).toBe('ACB_STOPPED')
      expect(otherAsks(before)).toEqual([])
    } finally {
      for (const s of outside.value.active) services.agentStops.release(owner, s.id)
    }
    expect((await others(token)).status).toBe(200)
  })

  it('a span that is not instants with a zone, not a real date, empty, over 31 days or too far is refused before Google', async () => {
    const token = await tokenOf('co-sato')
    const before = google.requests.length
    for (const q of ['', '?from=2026-12-21T00:00&to=2026-12-22T00:00', span('2026-12-22T00:00', '2026-12-21T00:00'),
      span('2026-12-01T00:00', '2027-01-01T00:01'), span('2027-06-01T00:00', '2027-06-02T00:00'),
      // A date that does not exist is refused, never read as the next day.
      span('2027-02-29T00:00', '2027-03-02T00:00')]) {
      expect((await others(token, q)).status, q).toBe(400)
    }
    expect(otherAsks(before)).toEqual([])
  })

  it('the member\'s own permission revoked → not-connected, nothing read', async () => {
    const token = await tokenOf('co-sato')
    expect((await call('co-sato', 'DELETE', `${C()}/me/google`)).status).toBe(200)
    try {
      const before = google.requests.length
      const r = await others(token)
      expect(r.body.data).toMatchObject({ calendars: [], reason: 'not-connected' })
      expect(otherAsks(before)).toEqual([])
    } finally {
      await allow('co-sato', GOOGLE_SEED.member)
    }
  })
})

describe('the operation calendar.others (the phone\'s entrance)', () => {
  beforeEach(listForSato)
  it('answers the same view as the member, and a taken-off calendar is no longer read', async () => {
    const r = await call('co-sato', 'POST', `${C()}/phone/ops/calendar.others`, { from: J('2026-12-21T00:00'), to: J('2026-12-26T00:00') })
    expect(r.status, r.text).toBe(200)
    expect(r.body.data.calendars.map((c: Json) => [c.calendar, c.detail])).toEqual([[GOOGLE_SEED.colleague, 'full'], [MENTOR_FB, 'free-busy']])
    expect((await call('co-sato', 'DELETE', `${C()}/me/calendar/others`, { calendar: MENTOR_FB })).status).toBe(200)
    const before = google.requests.length
    const again = await call('co-sato', 'POST', `${C()}/phone/ops/calendar.others`, { from: J('2026-12-21T00:00'), to: J('2026-12-26T00:00') })
    expect(again.body.data.calendars.map((c: Json) => c.calendar)).toEqual([GOOGLE_SEED.colleague])
    expect(otherAsks(before)).toHaveLength(1)
  })

  it('nothing is kept but the addresses: no title in any table or log line', async () => {
    // A read of its own first (this test may run alone).
    expect((await others(await tokenOf('co-sato'))).body.data.calendars).toHaveLength(2)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    const stored = tables.map(t => JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all())).join('\n')
    for (const title of [...Object.values(TITLES), SECRETS.description]) {
      expect(stored).not.toContain(title)
      expect(logLines.join('\n')).not.toContain(title)
    }
  })
})
