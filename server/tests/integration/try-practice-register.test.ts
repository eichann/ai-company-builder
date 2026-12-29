/**
 * Integration Test: 「試し場」's `pnpm try practice` (staging/try/register.mjs) on the real routes: the practice
 * site is added for every member, the company's other sites stay as they were.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'tp-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id
      ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true }
      : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { agentBrowserRoute } from '../../src/routes/agent-browser'
import { browserLinesRoute } from '../../src/routes/browser-lines'
import { companiesRoute } from '../../src/routes/companies'
import { registerPractice } from '../../../staging/try/register.mjs'

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', agentBrowserRoute)
app.route('/api/companies/:companyId', browserLinesRoute)

const CO = 'tp-co'
const BASE = 'http://localhost:14102'
const HOST = 'shinsei.practice.test'
const ts = () => new Date().toISOString()
const accounts = new Map([['a-owner@example.invalid', { password: 'made-up' }]])

// The sign-in is the auth library's; here it only names who is asking.
const fetchImpl = async (url: string, init: RequestInit) => {
  const at = url.slice(BASE.length)
  if (at === '/api/auth/sign-in/email') return new Response('{}', { headers: { 'set-cookie': 's=1; Path=/' } })
  return app.request(at, init)
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const read = async (at: string): Promise<any> => (await (await app.request(`/api/companies/${CO}${at}`)).json()).data

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, '検証A社', CO, 'tp-owner', ts(), ts())
  for (const [u, r] of [['tp-owner', 'owner'], ['tp-member', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
})

describe('registering the practice site', () => {
  it('adds it at 変えてよい for every member and keeps the other sites; run twice, still one', async () => {
    const other = { host: 'crm.example.com', level: 'read', assetHosts: [] }
    await app.request(`/api/companies/${CO}/agent-browser`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'off', sites: [other] }) })
    for (let i = 0; i < 2; i++) await registerPractice({ base: BASE, host: HOST, accounts, fetchImpl })
    expect((await read('/agent-browser')).settings).toEqual({ mode: 'on', sites: [other, { host: HOST, level: 'write', assetHosts: [] }] })
    const grants = (await read('/browser-site-grants')).grants.map((g: { userId: string; host: string; level: string }) => `${g.userId} ${g.host} ${g.level}`)
    expect(grants.sort()).toEqual([`tp-member ${HOST} write`, `tp-owner ${HOST} write`])
  })

  it('speaks only to a server on this computer', async () => {
    await expect(registerPractice({ base: 'https://acb.example.com', host: HOST, accounts, fetchImpl: () => { throw new Error('asked') } })).rejects.toThrow('登録しません')
  })
})
