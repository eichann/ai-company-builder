/**
 * Integration Test: 「管理者に頼む」 from 「ブラウザ操作」's 準備の1枚 (POST /browser-readiness/ask, services/browser-asks.ts).
 * The decisions it guards:
 * - only what is the owners' and admins' part is asked (the server reads the readiness again; the member names nothing);
 * - pressing again the same day tells them once; "お願いしました" only when their inbox has it;
 * - the inbox says what to do, by the site and the member's name, and only owners and admins read it.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'ba-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { Hono } from 'hono'
import { randomBytes } from 'crypto'
import { db, initDatabase } from '../../src/db'
import { agentBrowserRoute } from '../../src/routes/agent-browser'
import { browserDevicesRoute } from '../../src/routes/browser-devices'
import { browserLinesRoute } from '../../src/routes/browser-lines'
import { browserReadinessRoute } from '../../src/routes/browser-readiness'
import { notificationsRoute } from '../../src/routes/notifications'
import { BROWSER_ASK_WORDS } from '../../src/services/browser-frames'

const app = new Hono()
for (const r of [agentBrowserRoute, browserDevicesRoute, browserLinesRoute, browserReadinessRoute, notificationsRoute]) app.route('/api/companies/:companyId', r)

const CO = 'ba-co'
const BASE = `/api/companies/${CO}`
const HOST = 'orders.example.co.jp'
const DEVICE_HEADER = 'X-ACB-Browser-Device'
const ts = (ms = Date.now()) => new Date(ms).toISOString()
const ALICE_PC = `v1.${randomBytes(32).toString('base64url')}`
const OWNER_PC = `v1.${randomBytes(32).toString('base64url')}`
let alicePcId = ''

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
async function call(user: string, method: string, path: string, body?: unknown, key?: string) {
  currentUser.id = user
  const res = await app.request(path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(key ? { [DEVICE_HEADER]: key } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: (await res.json().catch(() => null)) as Json }
}
const ask = (body: unknown, key = ALICE_PC) => call('ba-alice', 'POST', `${BASE}/browser-readiness/ask`, body, key)
const askRows = () => db.prepare("SELECT user_id AS u, dedupe_key AS k FROM notifications WHERE company_id = ? AND dedupe_key LIKE 'browser_ask:%'").all(CO) as Array<{ u: string; k: string }>
const inbox = async (user: string) => ((await call(user, 'GET', `${BASE}/me/notifications`)).json?.data?.items ?? []) as Array<{ text?: string; title?: string }>
const asText = (items: unknown[]) => JSON.stringify(items)

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'ba-owner', ts(), ts())
  for (const [u, r] of Object.entries({ 'ba-owner': 'owner', 'ba-admin': 'admin', 'ba-alice': 'member', 'ba-bob': 'member' })) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(Date.now() - 60_000), ts(Date.now() - 60_000))
  }
  db.prepare('INSERT OR REPLACE INTO record_settings (company_id, enabled, updated_at) VALUES (?, 1, ?)').run(CO, ts())
})

describe('「管理者に頼む」 from the browser 準備の1枚', () => {
  it('the member\'s own part (this PC not registered) is not asked of the admins, and nothing is written', async () => {
    const r = await ask({ host: HOST })
    expect(r.status).toBe(409)
    expect(r.json.error).toBe(BROWSER_ASK_WORDS.notAdmins)
    expect(askRows()).toEqual([])
  })

  it('the admins\' part: every owner and admin is told once a day, in words that say what to do; members are not', async () => {
    const pc = await call('ba-alice', 'POST', `${BASE}/browser-devices`, { label: 'alice の Mac' }, ALICE_PC)
    expect(pc.status).toBe(201)
    alicePcId = pc.json.data.id
    expect((await call('ba-owner', 'PUT', `${BASE}/agent-browser`, { mode: 'on', sites: [{ host: HOST, level: 'write', assetHosts: [] }] })).status).toBe(200)

    // alice has no 変えてよい on the site yet: an admin's part (person-read-only).
    const first = await ask({ host: HOST })
    expect(first.status, JSON.stringify(first.json)).toBe(200)
    expect(first.json.data).toEqual({ asked: true, words: BROWSER_ASK_WORDS.asked })
    expect(askRows().map(r => r.u).sort()).toEqual(['ba-admin', 'ba-owner'])

    // Again the same day: still one each.
    expect((await ask({ host: HOST })).status).toBe(200)
    expect(askRows()).toHaveLength(2)

    const owners = asText(await inbox('ba-owner'))
    expect(owners).toContain('Name ba-aliceさん')
    expect(owners).toContain('「ブラウザ操作を使える人」で、Name ba-aliceさんにサイト「orders.example.co.jp」の「変えてよい」を付けてください')
    // A member reads no such notice, even one written to them by hand (the text is the owners' and admins' only).
    const key = askRows()[0].k
    db.prepare("INSERT INTO notifications (company_id, id, user_id, kind, record_id, record_version, action, actor_id, actor_kind, dedupe_key, created_at, read_at) VALUES (?, 'n-bob', 'ba-bob', 'browser_shape_changed', '', 0, '', NULL, NULL, ?, ?, NULL)").run(CO, key, ts())
    expect(asText(await inbox('ba-bob'))).not.toContain('Name ba-alice')
  })

  it('this PC waiting is about the PC, not the site: asked from two sites it is one request; an owner is told it is theirs', async () => {
    expect((await call('ba-owner', 'PUT', `${BASE}/browser-site-grants/ba-alice`, { host: HOST, level: 'write' })).status).toBe(200)
    expect((await call('ba-owner', 'PUT', `${BASE}/agent-browser`, { mode: 'on', sites: [{ host: HOST, level: 'write', assetHosts: [] }, { host: 'b.example.co.jp', level: 'write', assetHosts: [] }] })).status).toBe(200)
    expect((await call('ba-owner', 'PUT', `${BASE}/browser-site-grants/ba-alice`, { host: 'b.example.co.jp', level: 'write' })).status).toBe(200)
    expect((await ask({ host: HOST })).status).toBe(200)
    expect((await ask({ host: 'b.example.co.jp' })).status).toBe(200)
    expect(askRows().filter(r => r.k.startsWith('browser_ask:pc-waiting:') && r.u === 'ba-owner')).toHaveLength(1)
    expect(asText(await inbox('ba-owner'))).toContain('Name ba-aliceさんの PC を確かめて')

    // The owner asking about their own missing part (the company off) is not sent to themselves. Their PC is registered and
    // usable first (since D5 no role passes without one: without it, the PC would be the missing part, the owner's own).
    const ownerPc = await call('ba-owner', 'POST', `${BASE}/browser-devices`, { label: 'owner の Mac' }, OWNER_PC)
    expect([ownerPc.status, ownerPc.json.data.state]).toEqual([201, 'enabled'])
    expect((await call('ba-owner', 'PUT', `${BASE}/agent-browser`, { mode: 'off', sites: [{ host: HOST, level: 'write', assetHosts: [] }] })).status).toBe(200)
    // Told so at once, so the app shows them no 「管理者に頼む」; a member is told nothing of the kind.
    const nextFor = async (user: string, key: string) => (await call(user, 'GET', `${BASE}/browser-readiness?host=${HOST}`, undefined, key)).json.data.next
    expect(await nextFor('ba-owner', OWNER_PC)).toMatchObject({ condition: 'company-off', who: 'admin', canAct: true })
    expect(await nextFor('ba-alice', ALICE_PC)).not.toHaveProperty('canAct')
    const before = askRows().length
    const own = await call('ba-owner', 'POST', `${BASE}/browser-readiness/ask`, { host: HOST }, OWNER_PC)
    expect(own.status, JSON.stringify(own.json)).toBe(409)
    expect(own.json.error).toBe(BROWSER_ASK_WORDS.yours)
    expect(askRows()).toHaveLength(before)
    expect((await call('ba-owner', 'PUT', `${BASE}/agent-browser`, { mode: 'on', sites: [{ host: HOST, level: 'write', assetHosts: [] }] })).status).toBe(200)
  })

  it('a site not in the company\'s list is asked by its domain; a bad site is refused before anything is written', async () => {
    const before = askRows().length
    expect((await ask({ host: 'Not A Host' })).status).toBe(400)
    expect(askRows()).toHaveLength(before)

    // The PC enabled, so the next missing thing is the site.
    expect((await call('ba-owner', 'POST', `${BASE}/browser-devices/${alicePcId}/enable`)).status).toBe(200)
    const r = await ask({ host: 'other.example.co.jp' })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(askRows().some(x => x.k.startsWith('browser_ask:site-not-registered:ba-alice:other.example.co.jp:'))).toBe(true)
    expect(asText(await inbox('ba-admin'))).toContain('サイト「other.example.co.jp」を足してください')

    // A Skill the member names but the server does not find for them is not put into the admins' inbox: the site is.
    expect((await ask({ host: 'third.example.co.jp', skill: '偽の部署/.claude/skills/fake-skill' })).status).toBe(200)
    const keys = askRows().map(x => x.k)
    expect(keys.some(k => k.startsWith('browser_ask:site-not-registered:ba-alice:third.example.co.jp::'))).toBe(true)
    expect(keys.join()).not.toContain('偽の部署')
    expect(keys.join()).not.toContain('fake-skill')
  })

  it('a member\'s asks a day are capped: past it, nothing more reaches the admins', async () => {
    let n = 0
    for (; n < 10; n++) {
      const r = await ask({ host: `spam${n}.example.co.jp` })
      if (r.status !== 200) {
        expect(r.status).toBe(429)
        expect(r.json.error).toBe(BROWSER_ASK_WORDS.tooMany)
        break
      }
    }
    expect(n).toBeLessThan(10)
    const mine = askRows().filter(x => x.u === 'ba-owner' && x.k.includes(':ba-alice:'))
    expect(mine.length).toBe(5)
  })
})
