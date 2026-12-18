/**
 * Integration Test: 全社 is a choice (records.md "全社 is a choice", owner decision 2026-11-23) through the
 * real routes and the composition.
 *
 * Guards (each mutation-checked):
 * - a person's create with nothing given is refused (400 `PLACE_REQUIRED`, nothing written, no place named);
 * - `place: 'company'` is the whole company, for a person; an AI (told by its record token, whatever
 *   the app sends) never makes what the whole company sees.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'pg-owner' as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@pg.example`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@pg.example`, name: id }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { companiesRoute } from '../../src/routes/companies'
import { recordsRoute } from '../../src/routes/records'
import { recordsAiRoute } from '../../src/routes/records-ai'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', recordsRoute)
app.route('/api/records-ai', recordsAiRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

let co: string

async function call(user: string | null, method: string, path: string, body?: unknown, token?: string) {
  currentUser.id = user
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await app.request(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const text = await res.text()
  let json: Json = null
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, body: json }
}
const person = (user: string, method: string, path: string, body?: unknown) => call(user, method, `/api/companies/${co}${path}`, body)
const ai = (token: string, method: string, path: string, body?: unknown) => call(null, method, `/api/records-ai${path}`, body, token)

const countTasks = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'task'").get(co) as { n: number }).n

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'pg-owner'
  const created = await call('pg-owner', 'POST', '/api/companies', { name: 'Place Gate Co', folderKind: 'none' })
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  co = created.body.data.id
  const now = new Date().toISOString()
  for (const u of ['pg-alice', 'pg-bob']) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${u}`, u, co, 'member', now, now)
  }
})

const nothing = { type: 'task', title: '全員で棚卸し', fields: { assignee: 'pg-bob' } }

describe('a person’s create with nothing given', () => {
  it('is refused, nothing written, no place or title named; 全社 said on purpose is the whole company', async () => {
    const before = countTasks()
    const refused = await person('pg-alice', 'POST', '/records/item', { ...nothing, title: '秘密の題' })
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({ code: 'PLACE_REQUIRED' })
    expect(JSON.stringify(refused.body)).not.toContain('秘密の題')
    expect(countTasks()).toBe(before)
    const said = await person('pg-alice', 'POST', '/records/item', { ...nothing, place: 'company' })
    expect(said.status, JSON.stringify(said.body)).toBe(201)
    expect(said.body.data.placed).toEqual({ personal: false, folder: null })
    expect((await person('pg-bob', 'GET', `/records/item/${said.body.data.record.id}`)).status).toBe(200)
  })
})

describe('人が場所を言わずに作るとき', () => {
  it('アプリの版にかかわらず、いつも PLACE_REQUIRED で断り何も書かない（全社にしたいなら place: company と言う）', async () => {
    const before = countTasks()
    for (const body of [nothing, { ...nothing, personal: false }]) {
      const r = await person('pg-bob', 'POST', '/records/item', body)
      expect([r.status, r.body.code], JSON.stringify(body)).toEqual([400, 'PLACE_REQUIRED'])
    }
    expect(countTasks()).toBe(before)
  })
})

describe('the AI (told by its token, whatever the app sends)', () => {
  it('never the whole company: refused, nothing written; the member alone, and a person’s own press, still work', async () => {
    const token = (await person('pg-alice', 'POST', '/me/record-tokens', { conversationId: 'conv-pg', agent: 'claude-code', scope: 'act' })).body.data.token
    const asked = { type: 'task', title: '全員で棚卸し', personal: false }
    const before = countTasks()
    for (const body of [asked, { ...asked, defaultPlace: 'company' }, { ...asked, place: 'company' }, { ...asked, place: 'company', actor: 'human', kind: 'human' }]) {
      const r = await ai(token, 'POST', '/item', body)
      expect(r.status, JSON.stringify(r.body)).toBe(400)
      expect(r.body).toMatchObject({ code: 'PLACE_REQUIRED' })
    }
    expect(countTasks()).toBe(before)
    const own = await ai(token, 'POST', '/item', { type: 'task', title: '自分の', defaultPlace: 'company' })
    expect(own.body.data.placed).toEqual({ personal: true, folder: null })
    const pressed = await person('pg-alice', 'POST', '/records/item', { type: 'task', title: '全員で棚卸し', place: 'company' })
    expect(pressed.status, JSON.stringify(pressed.body)).toBe(201)
  })

  it('someone else named: 403 `AI_ASKS_BY_CARD` through the route (U4)', async () => {
    const token = (await person('pg-alice', 'POST', '/me/record-tokens', { conversationId: 'conv-pg2', agent: 'claude-code', scope: 'act' })).body.data.token
    for (const body of [nothing, { ...nothing, defaultPlace: 'company' }, { ...nothing, place: 'company', personal: false }]) {
      const r = await ai(token, 'POST', '/item', body)
      expect(r.status).toBe(403)
      expect(r.body).toMatchObject({ code: 'AI_ASKS_BY_CARD' })
    }
  })
})
