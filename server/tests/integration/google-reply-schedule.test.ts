/**
 * Integration Test: a meeting time settled by the member's own reply goes on her own Google Calendar (owner decision
 * 2026-12-16, `.claude/rules/inbox.md` "A meeting time settled by her reply", `google-connector.md` "Putting a meeting
 * time on her calendar"), end to end against the fake Google through the practice redirect: the real role provider,
 * the real Google client and its one guard.
 *
 * What it protects:
 * - 予定を入れる is asked with 予定と議事録を読む (`calendar.events`, optional): a grant without it reads as before and
 *   nothing is put (her AI is not even asked);
 * - her reply seen in her Sent mail → her AI reads one slot → one event on her own `primary` calendar, `sendUpdates=none`,
 *   no guest, ACB's own id; the clock's retry makes no second one; her ［元に戻す］ deletes exactly it;
 * - the counterpart's invitation over the slot (organized from their company) → none made;
 * - the one guard: with `calendar.events` nothing else leaves ACB (another calendar, another event, a guest, an update,
 *   a write under the read-only permission).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeGoogle, type FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED } from '../fakes/google/seed'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { scheduleEventId } from '../../shared/core/reply-schedule'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EMAILS: Record<string, string> = { 'gs-owner': 'owner@div.example', 'gs-sato': 'sato@div.example' }
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@x`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.filter(id => EMAILS[id]).map(id => [id, { email: EMAILS[id], name: id }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'gs-co'
const PUBLIC = 'http://localhost:13003'
const REDIRECT = `${PUBLIC}/api/oauth/google/callback`
const CLIENT_ID = '123456789012-scheduleclient.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-schedule-0123456789'
const DOMAIN = GOOGLE_SEED.internalDomain
const WRITE = 'https://www.googleapis.com/auth/calendar.events'
const READONLY = 'https://www.googleapis.com/auth/calendar.events.readonly'
const SATO = GOOGLE_SEED.member
// 2026-12-23 (水) 10:00–10:30 in Tokyo.
const SLOT = { outcome: 'one', ask: 1, date: '2026-12-23', start: '10:00', end: '10:30', weekday: '水' }
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any, companyData: any
let fake: FakeGoogle
let server: ServerType
let kekDir: string, shelfDir: string

async function call(user: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  currentUser.id = user
  const res: Response = await app.request(`${PUBLIC}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const text = await res.text()
  let json: Json = null
  try { json = JSON.parse(text) } catch { /* the callback's page */ }
  return { status: res.status, body: json }
}
const C = `/api/companies/${CO}`

async function allow(user: string, body: { features: string[] }, email: string, withholdScopes?: string[]): Promise<string[]> {
  fake.signIn({ email, ...(withholdScopes ? { withholdScopes } : {}) })
  const r = await call(user, 'POST', `${C}/me/google/connect`, body)
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  const url = new URL(r.body.data.authorizeUrl)
  const res = await fetch(url, { redirect: 'manual' })
  expect(res.status).toBe(302)
  const back = new URL(res.headers.get('location')!)
  expect((await call(null, 'GET', `/api/oauth/google/callback${back.search}`)).status).toBe(200)
  return url.searchParams.get('scope')!.split(' ')
}

const sato = { companyId: CO, userId: 'gs-sato', role: 'member' as const }
const ai = { id: 'gs-sato', kind: 'ai' as const, source: 'claude-code', conversationId: null, runId: null }
const stateOf = (id: string) => db.prepare('SELECT state, version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as { state: string; version: number }
const ledger = (id: string) => companyData.forCompany(CO).records.ledger(id) as Array<{ action: string; note: string; version: number }>
const calendarCalls = (from: number) => fake.requests.slice(from).filter(r => r.path.startsWith('/calendar/') && r.method !== 'GET')

let seq = 300
/** A mail from the counterpart reaches Sato, is judged 「返事が要る」, and his own reply is in his Sent mail. The 来た連絡. */
async function answeredAt(at: string): Promise<string> {
  const k = ++seq
  // The clock connects her mailbox first (a first connection reads from now).
  vi.setSystemTime(new Date(Date.parse(at) - 60_000))
  expect(await services.serverClock.runOnce()).toMatchObject({ ran: true })
  const messageId = `<fake-0${k}@a-corp.example>`
  fake.deliver({
    id: `fakemail0${k}`, threadId: `fakethread0${k}`, account: SATO, labelIds: ['INBOX'], receivedAt: at,
    headers: { From: '"鈴木 一郎" <suzuki@a-corp.example>', To: SATO, Subject: '打ち合わせの日程', 'Message-ID': messageId },
    text: '23日の10時からはいかがでしょうか。',
  })
  vi.setSystemTime(new Date(Date.parse(at) + 60_000))
  expect(await services.serverClock.runOnce()).toMatchObject({ ran: true })
  const row = db.prepare(`SELECT r.id FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id
    WHERE r.company_id = ? AND r.type = 'interaction' AND json_extract(s.fields, '$.message_id') = ?`).get(CO, messageId) as { id: string }
  const judged = services.inbox.judge(sato, ai, row.id, { expectedVersion: 1, outcome: 'reply', reason: '日程の相談' })
  expect(judged.ok, JSON.stringify(judged)).toBe(true)
  fake.deliver({
    id: `fakemail1${k}`, threadId: `fakethread0${k}`, account: SATO, labelIds: ['SENT'], receivedAt: new Date(Date.parse(at) + 120_000).toISOString(),
    headers: {
      From: `佐藤 健 <${SATO}>`, To: '"鈴木 一郎" <suzuki@a-corp.example>', Subject: 'Re: 打ち合わせの日程',
      'Message-ID': `<reply-0${k}@div.example>`, 'In-Reply-To': messageId, References: messageId,
    },
    text: '23日（水）10:00〜10:30でお願いします。',
  })
  vi.setSystemTime(new Date(Date.parse(at) + 6 * 60_000))
  expect(await services.serverClock.runOnce()).toMatchObject({ ran: true })
  return row.id
}

beforeAll(async () => {
  fake = createFakeGoogle()
  fake.addClient({ clientId: CLIENT_ID, clientSecret: SECRET, redirectUris: [REDIRECT] })
  server = serve({ fetch: fake.app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-gs-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-gs-shelf-')
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, PUBLIC_URL: PUBLIC,
    ACB_ALLOW_FAKE_UPSTREAMS: '1', ACB_FAKE_GOOGLE_URL: `http://127.0.0.1:${port}`,
  })
  for (const level of ['log', 'warn', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/google')).googleRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'gs-owner', ts(), ts())
  for (const [u, role] of [['gs-owner', 'owner'], ['gs-sato', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, role, ts(), ts())
  }
  expect((await call('gs-owner', 'PUT', `${C}/google/client`, { clientId: CLIENT_ID, clientSecret: SECRET, domain: DOMAIN })).status).toBe(200)
  expect(services.records.updateSettings({ companyId: CO, userId: 'gs-owner', role: 'owner' }, { enabled: true }).ok).toBe(true)
})

afterAll(async () => {
  fake.close()
  await new Promise(r => server.close(r))
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PLUGINS_DIR', 'PUBLIC_URL', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_GOOGLE_URL']) delete process.env[k]
})

describe('予定を入れる: her own calendar, her own permission, nobody invited', () => {
  it('asked with 予定と議事録を読む; a grant without it puts nothing and her AI is not asked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-16T00:00:00.000Z'))
      const asked = await allow('gs-sato', { features: ['minutes', 'inbox'] }, SATO, [WRITE])
      expect(asked).toContain(WRITE)
      expect((await call('gs-sato', 'GET', `${C}/me/google`)).body.data.renew).toContain('minutes')
      const id = await answeredAt('2026-12-16T00:10:00.000Z')
      expect(stateOf(id).state).toBe('handled')
      expect(companyData.forCompany(CO).inbox.schedule(id)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('allowed again: one event on her primary calendar, sendUpdates=none, no guest; the retry makes none more; her undo deletes it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-16T01:00:00.000Z'))
      await allow('gs-sato', { features: ['minutes'] }, SATO)
      const id = await answeredAt('2026-12-16T01:10:00.000Z')
      expect(stateOf(id).state).toBe('replied')
      const view = services.inbox.item(sato, id)
      expect(view.value.replyCheck.schedule).toEqual({ timeZone: 'Asia/Tokyo', ask: 1 })
      const before = fake.requests.length
      const r = services.inbox.replyCheck(sato, ai, id, { expectedVersion: stateOf(id).version, tasks: [], schedule: SLOT })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      expect(r.value.schedule).toBe('pending')
      await services.replySchedules.whenIdle()
      const eventId = scheduleEventId(CO, id)
      expect(fake.event(eventId)).toEqual({
        summary: '鈴木 一郎様 打ち合わせの日程', description: expect.stringContaining(`記録: ${id}`),
        start: '2026-12-23T10:00:00+09:00', end: '2026-12-23T10:30:00+09:00', organizer: SATO, attendees: 0, visibility: 'private',
      })
      // Nothing of the mail but the title: the description names the record only.
      expect(fake.event(eventId)?.description).not.toContain('打ち合わせの日程')
      const writes = calendarCalls(before)
      expect(writes.map(w => [w.method, w.path, w.search])).toEqual([['POST', '/calendar/v3/calendars/primary/events', '?sendUpdates=none']])
      expect(ledger(id).find(e => e.action === 'calendar_added')?.note).toBe('カレンダーに予定を入れました（12/23 10:00–10:30）')
      // The clock: no second event.
      vi.setSystemTime(new Date('2026-12-16T02:00:00.000Z'))
      expect(await services.serverClock.runOnce()).toMatchObject({ ran: true })
      await services.replySchedules.whenIdle()
      expect(calendarCalls(before)).toHaveLength(1)
      // Her ［元に戻す］.
      const entry = ledger(id).find(e => e.action === 'calendar_added')!
      const undone = await services.recordEngine.undo(sato, { kind: 'human' as const, source: undefined }, id, { version: entry.version, expectedVersion: stateOf(id).version })
      expect(undone.ok, JSON.stringify(undone)).toBe(true)
      await services.replySchedules.whenIdle()
      expect(fake.event(eventId)).toBeNull()
      expect(calendarCalls(before).at(-1)).toMatchObject({ method: 'DELETE', path: `/calendar/v3/calendars/primary/events/${eventId}`, search: '?sendUpdates=none' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('an earlier try\'s answer lost (the event is there with ACB\'s id): Google refuses a second one, the line is written once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const id = await answeredAt('2026-12-16T02:30:00.000Z')
      const eventId = scheduleEventId(CO, id)
      fake.addEvent({ id: eventId, summary: '鈴木 一郎様 打ち合わせの日程', start: '2026-12-24T10:00:00+09:00', end: '2026-12-24T10:30:00+09:00', organizer: SATO, attendees: [] })
      const before = fake.requests.length
      services.inbox.replyCheck(sato, ai, id, { expectedVersion: stateOf(id).version, tasks: [], schedule: { ...SLOT, date: '2026-12-24', weekday: '木' } })
      await services.replySchedules.whenIdle()
      expect(fake.requests.slice(before).filter(r => r.method === 'POST' && r.path.startsWith('/calendar/')).map(r => r.status)).toEqual([409])
      expect(companyData.forCompany(CO).inbox.schedule(id)?.state).toBe('created')
      expect(ledger(id).filter(e => e.action === 'calendar_added')).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('her event with ACB\'s id deleted since (the id used, the event gone): no line, nothing made again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const id = await answeredAt('2026-12-16T02:40:00.000Z')
      const eventId = scheduleEventId(CO, id)
      fake.addEvent({ id: eventId, summary: 'x', start: '2026-12-24T11:00:00+09:00', end: '2026-12-24T11:30:00+09:00', organizer: SATO, attendees: [] })
      const del = await services.googleClient.request(CO, 'gs-sato', { api: 'calendar', method: 'DELETE', path: `/calendar/v3/calendars/primary/events/${eventId}`, query: { sendUpdates: 'none' }, scope: WRITE, operation: 'test' })
      expect(del.ok).toBe(true)
      services.inbox.replyCheck(sato, ai, id, { expectedVersion: stateOf(id).version, tasks: [], schedule: { ...SLOT, date: '2026-12-24', start: '11:00', end: '11:30', weekday: '木' } })
      await services.replySchedules.whenIdle()
      expect(fake.event(eventId)).toBeNull()
      expect(companyData.forCompany(CO).inbox.schedule(id)?.state).toBe('skipped')
      expect(ledger(id).filter(e => e.action === 'calendar_added')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('their invitation on a later page of the calendar still wins', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      for (let i = 0; i < 260; i++) {
        fake.addEvent({ id: `busy${i}`, summary: '作業', start: '2026-12-25T09:00:00+09:00', end: '2026-12-25T12:00:00+09:00', organizer: SATO, attendees: [] })
      }
      fake.addEvent({
        id: 'invite25', summary: '打ち合わせ（A社）', start: '2026-12-25T10:00:00+09:00', end: '2026-12-25T11:00:00+09:00',
        organizer: 'assistant@a-corp.example', attendees: [{ email: SATO, responseStatus: 'needsAction' }],
      })
      const id = await answeredAt('2026-12-16T03:00:00.000Z')
      const before = fake.requests.length
      services.inbox.replyCheck(sato, ai, id, { expectedVersion: stateOf(id).version, tasks: [], schedule: { ...SLOT, date: '2026-12-25', weekday: '金' } })
      await services.replySchedules.whenIdle()
      expect(calendarCalls(before)).toEqual([])
      expect(companyData.forCompany(CO).inbox.schedule(id)?.state).toBe('skipped')
    } finally {
      vi.useRealTimers()
    }
  })

  it('the counterpart\'s invitation over the slot: none made', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      fake.addEvent({
        id: 'invite23', summary: '打ち合わせ（A社）', start: '2026-12-23T10:00:00+09:00', end: '2026-12-23T11:00:00+09:00',
        organizer: 'assistant@a-corp.example', attendees: [{ email: SATO, responseStatus: 'needsAction' }, { email: 'assistant@a-corp.example', responseStatus: 'accepted' }],
      })
      const id = await answeredAt('2026-12-16T03:10:00.000Z')
      const before = fake.requests.length
      services.inbox.replyCheck(sato, ai, id, { expectedVersion: stateOf(id).version, tasks: [], schedule: SLOT })
      await services.replySchedules.whenIdle()
      expect(calendarCalls(before)).toEqual([])
      expect(ledger(id).at(-1)?.note).toBe('相手からの予定がカレンダーにあるため、予定は入れませんでした（12/23 10:00–10:30）')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a meeting of hers (not the counterpart\'s) over the slot by then: her calendar read again, none made, she is told', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      fake.addEvent({ id: 'team24', summary: '定例', start: '2026-12-24T13:15:00+09:00', end: '2026-12-24T14:00:00+09:00', organizer: SATO, attendees: [] })
      const id = await answeredAt('2026-12-16T03:20:00.000Z')
      const before = fake.requests.length
      services.inbox.replyCheck(sato, ai, id, { expectedVersion: stateOf(id).version, tasks: [], schedule: { ...SLOT, date: '2026-12-24', start: '13:00', end: '13:30', weekday: '木' } })
      await services.replySchedules.whenIdle()
      expect(calendarCalls(before)).toEqual([])
      expect(companyData.forCompany(CO).inbox.schedule(id)?.state).toBe('skipped')
      const line = ledger(id).at(-1)
      expect([line?.action, line?.note]).toEqual(['calendar_conflict', '予定が重なっていたので、カレンダーには入れませんでした（12/24 13:00–13:30）'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('the one guard: nothing else goes out with the calendar write permission', async () => {
    const id = scheduleEventId(CO, 'x')
    const ok = { id, summary: 's', start: { dateTime: '2026-12-24T10:00:00', timeZone: 'Asia/Tokyo' }, end: { dateTime: '2026-12-24T10:30:00', timeZone: 'Asia/Tokyo' }, visibility: 'private' }
    const forbidden: Array<{ method: string; path: string; scope: string; body?: unknown; query?: Record<string, string> }> = [
      { method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: WRITE, body: { ...ok, attendees: [{ email: 'suzuki@a-corp.example' }] }, query: { sendUpdates: 'none' } },
      { method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: WRITE, body: ok, query: { sendUpdates: 'all' } },
      { method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: WRITE, body: { ...ok, id: 'notours12345' }, query: { sendUpdates: 'none' } },
      { method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: READONLY, body: ok, query: { sendUpdates: 'none' } },
      { method: 'POST', path: `/calendar/v3/calendars/${encodeURIComponent('tanaka@div.example')}/events`, scope: WRITE, body: ok, query: { sendUpdates: 'none' } },
      { method: 'PATCH', path: `/calendar/v3/calendars/primary/events/${id}`, scope: WRITE, body: { summary: 'x' }, query: { sendUpdates: 'none' } },
      { method: 'DELETE', path: '/calendar/v3/calendars/primary/events/invite23', scope: WRITE, query: { sendUpdates: 'none' } },
      { method: 'DELETE', path: '/calendar/v3/calendars/primary/events/invite23', scope: READONLY },
      { method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: WRITE, body: { ...ok, visibility: 'public' }, query: { sendUpdates: 'none' } },
    ]
    const before = fake.requests.length
    for (const f of forbidden) {
      const r = await services.googleClient.request(CO, 'gs-sato', { api: 'calendar', operation: 'test', ...f })
      expect(r, JSON.stringify(f)).toMatchObject({ ok: false, kind: 'not-sent', reason: 'call-not-allowed' })
    }
    expect(fake.requests.length).toBe(before)
    expect(fake.event('invite23')).not.toBeNull()
  })
})
