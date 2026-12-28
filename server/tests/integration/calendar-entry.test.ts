/**
 * An event a member puts on their own calendar from a consultation's card (services/calendar.ts),
 * through the real routes, the real Google client and the fake Google. What it protects:
 * - only the member's session writes: a request without it (an AI's record token has none) writes nothing;
 * - what the card shows is what is written, on their own calendar, private, with no guest and nobody told;
 * - pressing twice, or again after a lost answer, is one event; one they removed is never made again;
 * - without the write permission the card is told so and nothing is written.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { rmSync } from 'fs'
import type { FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED } from '../fakes/google/seed'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { calendarEntryEventId } from '../../shared/core/calendar-entry'
import { calendarCallAllowed, GOOGLE_SCOPE } from '../../shared/core/google'
import { jsonRequest } from '../helpers/json-request'
import { startPracticeGoogle } from '../helpers/practice-google'
import { addCompany } from '../helpers/company-rows'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EMAILS: Record<string, string> = { 'ce-owner': 'owner@div.example', 'ce-sato': 'sato@div.example' }
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', async () => (await import('../helpers/fake-auth')).fakeAuth(currentUser, id => EMAILS[id] ? { email: EMAILS[id], name: id } : undefined))

const CO = 'ce-co'
const C = `/api/companies/${CO}`
const PUBLIC = 'http://localhost:13003'
const CLIENT_ID = '123456789012-entryclient.apps.googleusercontent.com'
const SECRET = 'fake-google-secret-NOT-REAL-entry-0123456789'
const SATO = GOOGLE_SEED.member
const WRITE = GOOGLE_SCOPE.calendarEvents
const ENTRY = { title: '見積もりの打ち合わせ', date: '2026-12-23', start: '14:00', end: '15:00', location: '会議室A', memo: '持ち物\n資料2部' }
const CARD = '11111111-2222-4333-8444-555555555555'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any
let fake: FakeGoogle
let stopGoogle: () => Promise<void>
let shelfDir: string

async function call(user: string | null, method: string, path: string, body?: unknown) {
  currentUser.id = user
  return jsonRequest(app, `${PUBLIC}${path}`, { method, body })
}
const entryPath = (id: string, tail = '') => `${C}/me/calendar/entries/${id}${tail}`
const check = async (id = CARD, body: unknown = ENTRY) => (await call('ce-sato', 'POST', entryPath(id, '/check'), body)).body.data
const put = async (id = CARD, body: unknown = ENTRY) => (await call('ce-sato', 'PUT', entryPath(id), body)).body.data
const writes = () => fake.calendarWrites

async function allow(withholdScopes?: string[]): Promise<void> {
  fake.signIn({ email: SATO, ...(withholdScopes ? { withholdScopes } : {}) })
  const r = await call('ce-sato', 'POST', `${C}/me/google/connect`, { features: ['minutes'] })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  const res = await fetch(new URL(r.body.data.authorizeUrl), { redirect: 'manual' })
  const back = new URL(res.headers.get('location')!)
  expect((await call(null, 'GET', `/api/oauth/google/callback${back.search}`)).status).toBe(200)
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-ce-shelf-')
  ;({ google: fake, stop: stopGoogle } = await startPracticeGoogle({
    publicUrl: PUBLIC, clients: [{ clientId: CLIENT_ID, clientSecret: SECRET }],
    env: { PLUGINS_DIR: shelfDir },
  }))
  for (const level of ['log', 'warn', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/google')).googleRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/calendar')).calendarRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)
  addCompany(dbModule.db, CO, { 'ce-owner': 'owner', 'ce-sato': 'member' })
  expect((await call('ce-owner', 'PUT', `${C}/google/client`, { clientId: CLIENT_ID, clientSecret: SECRET, domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
})

afterAll(async () => {
  await stopGoogle()
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('予定に入れる: the member\'s press, their own calendar, once', () => {
  it('without the write permission the card says so and a press writes nothing', async () => {
    await allow([WRITE])
    expect(await check()).toEqual({ state: 'not-allowed', overlap: null })
    expect(await put()).toEqual({ outcome: 'failed', reason: 'not-allowed' })
    expect(writes()).toEqual([])
  })

  it('a request without the member\'s session is refused and writes nothing', async () => {
    await allow()
    for (const [method, tail] of [['PUT', ''], ['DELETE', ''], ['POST', '/check']] as const) {
      currentUser.id = null
      const r = await app.request(`${PUBLIC}${entryPath(CARD, tail)}`, {
        method, headers: { Authorization: 'Bearer acb-record-token', 'Content-Type': 'application/json' },
        ...(method === 'DELETE' ? {} : { body: JSON.stringify(ENTRY) }),
      })
      expect(r.status).toBe(401)
    }
    expect(writes()).toEqual([])
  })

  it('an overlap is told before anything is written', async () => {
    expect(await check()).toEqual({ state: 'ready', overlap: false })
    fake.addEvent({ id: 'fakebusy1', summary: '別の予定', start: '2026-12-23T14:30:00+09:00', end: '2026-12-23T16:00:00+09:00', organizer: SATO, attendees: [] })
    expect(await check()).toEqual({ state: 'ready', overlap: true })
    expect(writes()).toEqual([])
  })

  it('pressed twice at once and once more: one event, exactly as shown, private, no guest, nobody told', async () => {
    const [a, b] = await Promise.all([put(), put()])
    expect([a, b, await put()]).toEqual([{ outcome: 'added' }, { outcome: 'added' }, { outcome: 'added' }])
    const eventId = calendarEntryEventId(CO, CARD)
    expect(fake.event(eventId)).toEqual({
      summary: ENTRY.title, description: ENTRY.memo, location: ENTRY.location,
      start: '2026-12-23T14:00:00+09:00', end: '2026-12-23T15:00:00+09:00', organizer: SATO, attendees: 0, visibility: 'private',
    })
    expect(writes().every(w => w.method === 'POST' && w.eventId === eventId && w.sendUpdates === 'none')).toBe(true)
    expect(await check()).toEqual({ state: 'added', overlap: null })
  })

  it('moved on the calendar since: still found by its id, said to have changed, never offered again', async () => {
    fake.changeEvent(calendarEntryEventId(CO, CARD), { start: '2026-12-25T09:00:00+09:00', end: '2026-12-25T10:00:00+09:00' })
    expect(await check()).toEqual({ state: 'changed', overlap: null })
  })

  it('with guests added since: not deleted, and said so — a delete tells nobody', async () => {
    fake.changeEvent(calendarEntryEventId(CO, CARD), { addAttendee: 'guest@example.com' })
    const before = writes().length
    expect((await call('ce-sato', 'DELETE', entryPath(CARD))).body.data).toEqual({ outcome: 'has-guests' })
    expect(writes()).toHaveLength(before)
    expect(fake.event(calendarEntryEventId(CO, CARD))).not.toBeNull()
    fake.changeEvent(calendarEntryEventId(CO, CARD), { removeAttendee: 'guest@example.com' })
  })

  it('removed by the member: only that event goes, and it is never made again', async () => {
    expect((await call('ce-sato', 'DELETE', entryPath(CARD))).body.data).toEqual({ outcome: 'removed' })
    expect(fake.event(calendarEntryEventId(CO, CARD))).toBeNull()
    expect(fake.event('fakebusy1')).not.toBeNull()
    expect((await call('ce-sato', 'DELETE', entryPath(CARD))).body.data).toEqual({ outcome: 'removed' })
    expect(await put()).toEqual({ outcome: 'gone' })
    expect(fake.event(calendarEntryEventId(CO, CARD))).toBeNull()
  })

  it('what cannot be shown and written as it is, is refused', async () => {
    const before = writes().length
    for (const bad of [{ ...ENTRY, end: '14:00' }, { ...ENTRY, date: '2026-02-30' }, { ...ENTRY, title: 'a\u202eb' }, { ...ENTRY, title: '' }]) {
      expect((await call('ce-sato', 'PUT', entryPath(CARD), bad)).status).toBe(400)
    }
    expect((await call('ce-sato', 'PUT', entryPath('x'), ENTRY)).status).toBe(400)
    expect(writes()).toHaveLength(before)
  })
})

describe('the AI is offered the proposal only where the company can write calendars', () => {
  it('on with the company\'s 予定と議事録を読む, off without it', async () => {
    const { services } = await import('../../src/composition')
    expect(await services.calendar.entriesOffered(CO)).toBe(true)
    const feature = (on: boolean) => call('ce-owner', 'PUT', `${C}/google/features`, { feature: 'minutes', on })
    expect((await feature(false)).status).toBe(200)
    expect(await services.calendar.entriesOffered(CO)).toBe(false)
    expect((await feature(true)).status).toBe(200)
    expect(await services.calendar.entriesOffered(CO)).toBe(true)
    expect((await call('ce-owner', 'PUT', `${C}/google/enabled`, { enabled: false })).status).toBe(200)
    expect(await services.calendar.entriesOffered(CO)).toBe(false)
    expect(await services.calendar.entriesOffered('ce-none')).toBe(false)
  })
})

describe('the calendar write permission still allows only ACB\'s own events with no guest', () => {
  const insert = (body: Record<string, unknown>) => calendarCallAllowed({ api: 'calendar', method: 'POST', path: '/calendar/v3/calendars/primary/events', scope: WRITE, query: { sendUpdates: 'none' }, body })
  const body = { id: calendarEntryEventId(CO, CARD), summary: 's', location: 'l', visibility: 'private' }

  it('a place is allowed; a guest, another prefix and another event\'s deletion are not', () => {
    expect(insert(body)).toBe(true)
    expect(insert({ ...body, attendees: [{ email: 'x@example.com' }] })).toBe(false)
    expect(insert({ ...body, id: 'acbzz0123456789' })).toBe(false)
    expect(calendarCallAllowed({ api: 'calendar', method: 'DELETE', path: '/calendar/v3/calendars/primary/events/fakebusy1', scope: WRITE, query: { sendUpdates: 'none' } })).toBe(false)
  })
})
