/**
 * 見守り through its routes and the real composition: a member registers, their app's looks say how it stands, and they
 * alone are told, on ACB's list. No chat service is connected, so nothing could be sent, and none is asked for. Its rules
 * themselves: tests/unit/site-watches.test.ts. Made-up names.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

const currentUser = vi.hoisted(() => ({ id: 'sw-sakura' as string | null }))
vi.mock('../../src/lib/auth', () => {
  const user = (id: string) => ({ id, email: `${id}@example.com`, name: id.slice(3), image: null, emailVerified: true })
  return {
    getUserFromRequest: vi.fn().mockImplementation(async () => (currentUser.id ? user(currentUser.id) : null)),
    getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, user(id)]))),
    auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
  }
})

const CO = 'sw-co'
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
let app: Hono
let db: Json
let services: typeof import('../../src/composition').services

async function call(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json }
}
const bell = async (user: string) => ((await call(user, 'GET', '/me/notifications')).json.data.items as Json[]).filter(n => n.kind === 'site_watch')

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const { siteWatchesRoute } = await import('../../src/routes/site-watches')
  const { notificationsRoute } = await import('../../src/routes/notifications')
  app = new Hono()
  for (const r of [siteWatchesRoute, notificationsRoute]) app.route('/api/companies/:companyId', r)
  const ts = new Date(Date.now() - 86_400_000).toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'sw-owner', ts, ts)
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts, 'sw-owner')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts)
  for (const [id, role] of [['sw-owner', 'owner'], ['sw-sakura', 'member'], ['sw-hayashi', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${id}`, id, CO, role, ts, ts)
  }
})

describe('見守り', () => {
  it('only on a record the member may read, told to them alone, and an app cannot register one without its shape', async () => {
    const task = services.recordEngine.create({ companyId: CO, userId: 'sw-sakura', role: 'member' } as Json, { kind: 'human' }, { type: 'task', title: 'A社の入金', personal: true, fields: { assignee: 'sw-sakura' } })
    if (!task.ok) throw new Error(JSON.stringify(task.body))
    const recordId = task.value.record.id
    const plan = { kind: 'watch', v: 1, recordId, title: 'A社の7月分の入金', until: '入金済になった', site: 'ledger.example', keys: ['A社'], due: null }

    expect((await call('sw-hayashi', 'POST', '/site-watches', { pressId: 'press-0001', plan })).json.code).toBe('WATCH_NO_RECORD')
    for (const bad of [{ ...plan, kind: undefined }, { ...plan, v: 2 }, { ...plan, steps: [] }]) {
      expect((await call('sw-sakura', 'POST', '/site-watches', { pressId: 'press-0001', plan: bad })).status).toBe(400)
    }
    const made = await call('sw-sakura', 'POST', '/site-watches', { pressId: 'press-0001', plan })
    expect(made.status, JSON.stringify(made.json)).toBe(200)
    const id = made.json.data.id
    const { lookId } = (await call('sw-sakura', 'POST', `/site-watches/${id}/looks`)).json.data
    expect((await call('sw-sakura', 'POST', `/site-watches/${id}/looks/${lookId}/answer`, { is: 'done', said: '入金済' })).status).toBe(200)

    expect((await bell('sw-sakura')).map(n => [n.text, n.watchRecordId, n.recordId, n.desktop?.title])).toEqual([
      ['「A社の7月分の入金」：動きがありました（画面では「入金済」）。', recordId, '', '見守りのお知らせ'],
    ])
    expect(await bell('sw-hayashi')).toEqual([])
    expect(await bell('sw-owner')).toEqual([])
    expect((await call('sw-owner', 'GET', '/site-watches')).json.data.watches).toEqual([])
  })
})
