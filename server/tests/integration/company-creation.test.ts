/**
 * Integration Test: who may create a company (2026-10-31).
 *
 * Creating a company is for the server's operators (OPERATOR_USER_IDS,
 * lib/config.ts). The one exception is a fresh server: its first account
 * (sign-up needs an invitation after it, and an invitation needs a company)
 * creates the first company, as the self-hosting guide says. Before this any
 * signed-in account could create any number of companies.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'cc-first' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

vi.setConfig({ testTimeout: 60_000 })

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { companiesRoute } from '../../src/routes/companies'
import { meRoute } from '../../src/routes/me'

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/me', meRoute)

/** GET /api/me's canCreateCompany: whether the UI offers 「会社を作成」. */
async function offered(user: string) {
  currentUser.id = user
  const res = await app.request('/api/me')
  expect(res.status).toBe(200)
  const data = (await res.json() as { data: Record<string, unknown> }).data
  // Only this account's own answer: nothing about who the operators are.
  expect(Object.keys(data).filter(k => /operator/i.test(k))).toEqual([])
  return data.canCreateCompany
}

async function create(user: string, name: string, extra: Record<string, unknown> = {}) {
  currentUser.id = user
  const res = await app.request('/api/companies', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, ...extra }),
  })
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}

const companyCount = () => (db.prepare('SELECT COUNT(*) AS n FROM companies').get() as { n: number }).n

beforeAll(() => {
  initDatabase()
})

afterEach(() => {
  delete process.env.OPERATOR_USER_IDS
})

describe('POST /api/companies', () => {
  it('on a fresh server the first account creates the first company; after that only operators create companies', async () => {
    expect(companyCount()).toBe(0)
    // Every step below also checks that the UI offers creating a company
    // exactly when POST /api/companies would allow it (the same mayCreate).
    expect(await offered('cc-first')).toBe(true)
    expect((await create('cc-first', 'First Co')).status).toBe(201)

    // The owner of a company is not thereby allowed to create more of them,
    // and neither is anyone else signed in.
    for (const user of ['cc-first', 'cc-someone']) {
      expect(await offered(user), user).toBe(false)
      const refused = await create(user, 'Another Co')
      expect(refused.status, user).toBe(403)
      expect(refused.body.code).toBe('COMPANY_CREATION_RESTRICTED')
    }
    expect(companyCount()).toBe(1)

    process.env.OPERATOR_USER_IDS = ' cc-other-op , cc-operator '
    expect(await offered('cc-operator')).toBe(true)
    expect(await offered('cc-someone')).toBe(false)
    const made = await create('cc-operator', 'Operated Co')
    expect(made.status).toBe(201)
    expect((made.body.data as { role: string }).role).toBe('owner')
    expect((await create('cc-someone', 'Still No')).status).toBe(403)
    expect(companyCount()).toBe(2)
  })
})

describe('「最初の形」 (POST /api/companies { startingShape })', () => {
  const storedDefaults = (companyId: string) =>
    (db.prepare('SELECT defaults FROM company_record_switches WHERE company_id = ?').get(companyId) as { defaults: string } | undefined)?.defaults ?? null

  it('is stored with the company as its 最初の値, in the same operation; none sent stores nothing; an unknown one makes no company', async () => {
    process.env.OPERATOR_USER_IDS = 'cc-operator'
    const focus = await create('cc-operator', 'Focus Co', { startingShape: 'focus' })
    expect(focus.status).toBe(201)
    expect(JSON.parse(storedDefaults((focus.body.data as { id: string }).id) ?? 'null'))
      .toEqual({ tasks: 'off', meetings: 'hidden', messages: 'off', replyRequests: 'off', decisions: 'off', projects: 'off' })

    const plain = await create('cc-operator', 'Plain Co')
    expect(storedDefaults((plain.body.data as { id: string }).id)).toBeNull()

    const before = companyCount()
    const wrong = await create('cc-operator', 'Wrong Co', { startingShape: 'everything' })
    expect(wrong.status).toBe(400)
    expect(wrong.body.code).toBe('INVALID_STARTING_SHAPE')
    expect(companyCount()).toBe(before)
  })
})
