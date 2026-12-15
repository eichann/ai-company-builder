/**
 * Integration Test: 気づき's two writes whose body may be left out — the review (`POST …/me/insights-review`, an
 * optional `{ tuning }`) and 「確認した」 (`POST …/me/insights/:key/checked`, nothing or `{}`). Over HTTP (Codex review
 * of the tuning PR): a body that is not JSON or is too long is refused with 400 and writes nothing — never read as a
 * body left out (which would run a default review or put an insight away).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { insightsRoute } from '../../src/routes/insights'
import { taskSettingsRoute } from '../../src/routes/task-settings'
import { recordsRoute } from '../../src/routes/records'
import { services } from '../../src/composition'
import { INSIGHT_TUNING_MAX_LENGTH } from '../../../shared/core/insights'

const app = new Hono()
app.route('/api/companies/:companyId', insightsRoute)
app.route('/api/companies/:companyId', taskSettingsRoute)
app.route('/api/companies/:companyId', recordsRoute)

const CO = 'insight-bodies-co'
const ts = () => new Date().toISOString()

async function post(path: string, raw?: string) {
  currentUser.id = 'u-alice'
  const res = await app.request(`/api/companies/${CO}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, ...(raw !== undefined ? { body: raw } : {}),
  })
  return { status: res.status, body: await res.json().catch(() => null) as { error?: string; code?: string } | null }
}
const surfaces = () => db.prepare('SELECT COUNT(*) AS n FROM insight_surfaces WHERE company_id = ?').get(CO) as { n: number }

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', ts(), ts())
  for (const [user, role] of [['u-owner', 'owner'], ['u-alice', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  // A Monday inside working hours, company time: a review is due.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-09T10:00:00+09:00'))
  currentUser.id = 'u-owner'
  await app.request(`/api/companies/${CO}/records/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
  await services.records.refreshIndex({ companyId: CO, userId: 'u-owner', role: 'owner' })
  currentUser.id = 'u-alice'
  const on = await app.request(`/api/companies/${CO}/me/work-switches`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ switch: 'insights', on: true }),
  })
  expect(on.status).toBe(200)
})

describe('a body that may be left out is never read as left out when it is broken', () => {
  it('the review: not JSON or too long → 400 and no review written; none or a JSON body → the review', async () => {
    expect(await post('/me/insights-review', '{"tuning":')).toMatchObject({ status: 400 })
    expect(await post('/me/insights-review', JSON.stringify({ tuning: {} }).padEnd(INSIGHT_TUNING_MAX_LENGTH + 64, ' '))).toMatchObject({ status: 400 })
    expect(await post('/me/insights-review', 'null')).toMatchObject({ status: 400 })
    expect(surfaces().n).toBe(0)
    // A body left out is a review that happens (a row written); so is a JSON body.
    expect((await post('/me/insights-review')).status).toBe(200)
    expect(surfaces().n).toBe(1)
    vi.setSystemTime(new Date('2026-11-09T11:00:00+09:00'))
    expect((await post('/me/insights-review', JSON.stringify({ tuning: { freshPerDay: 1 } }))).status).toBe(200)
  })

  it('「確認した」: not JSON → 400 before the key is even looked up; nothing or {} reaches the record check', async () => {
    const key = '/me/insights/asked_not_accepted:task-nosuch01:v1/checked'
    expect(await post(key, 'not json')).toMatchObject({ status: 400 })
    expect(await post(key, '   ')).toMatchObject({ status: 400 })
    expect(await post(key, 'null')).toMatchObject({ status: 400 })
    expect(await post(key)).toMatchObject({ status: 404, body: { code: 'INSIGHT_NOT_FOUND' } })
    expect(await post(key, '{}')).toMatchObject({ status: 404, body: { code: 'INSIGHT_NOT_FOUND' } })
  })
})
