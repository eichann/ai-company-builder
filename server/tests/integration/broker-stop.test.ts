/**
 * Integration Test: a company-wide stop of the whole AI (the emergency stop,
 * M2; .claude/rules/agent-stop.md) also stops the key broker's relay —
 * server-side, so an old or modified app cannot get around it. The refusal is
 * plain Japanese, nothing is forwarded, it is recorded as `stopped`, and a
 * release restores the relay. One member's stop, and a stop of a kind that
 * reaches outside (web, external MCP), stop the relay too (F3, 12/18) — for
 * that member only; a stop of commands or file writes does not.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import type { UpstreamClient } from '../../src/ports/upstream'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

const FAKE = 'fake-test-key-NOT-REAL-brokerstop-0123456789'
const CO = 'bs-co'
const ts = () => new Date().toISOString()

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, db: any, services: any
let kekDir: string
let forwarded = 0
/** Called by the fake way out where the real one resolves the host (before the caller's `beforeRequest`). */
let whileResolving: (() => void) | null = null
const owner = { companyId: CO, userId: 'bs-owner', role: 'owner' }
const member = { companyId: CO, userId: 'bs-member', role: 'member' }
const other = { companyId: CO, userId: 'bs-other', role: 'member' }

const fakeUpstream: UpstreamClient = {
  async send(req) {
    whileResolving?.()
    if (req.beforeRequest?.()) return { ok: false, reason: 'stopped' }
    forwarded++
    if (req.body) for await (const chunk of req.body) void chunk
    return { ok: true, response: { status: 200, headers: [['content-type', 'application/json']], body: (async function* () { yield new TextEncoder().encode('{}') })(), viaPrivateAddress: false } }
  },
}

async function call(who = member) {
  const token = services.brokerTokens.issue(who, { conversationId: 'conv-bs', services: ['gemini'], department: null }).value.token as string
  const res = await app.request('http://acb.test/api/broker/gemini/v1beta/models/gemini-2.5-flash:generateContent', {
    method: 'POST', headers: { 'x-goog-api-key': token, 'content-type': 'application/json' }, body: JSON.stringify({ contents: [] }),
  })
  const text = await res.text()
  let json: Json = null
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, json }
}
const lastEvent = () => db.prepare('SELECT * FROM agent_events WHERE company_id = ? ORDER BY seq DESC LIMIT 1').get(CO)

beforeAll(async () => {
  kekDir = makeTempDir('acb-bs-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'bs-owner', ts(), ts())
  for (const [u, r] of [['bs-owner', 'owner'], ['bs-member', 'member'], ['bs-other', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  const { createServices } = await import('../../src/composition')
  services = createServices(db, undefined, { upstream: fakeUpstream })
  const { Hono } = await import('hono')
  const { brokerRelayRoutes } = await import('../../src/routes/broker-relay')
  app = new Hono().route('/api/broker', brokerRelayRoutes(services.brokerRelay))
  await services.keyBroker.create(owner, {
    service: 'gemini', displayName: 'Gemini', secret: FAKE,
    destinations: { hosts: ['generativelanguage.googleapis.com'], pathPrefixes: [], models: [] },
    audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] },
    caps: {},
  })
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  delete process.env.BROKER_KEK_FILE
})

describe('a company-wide stop stops the key broker too', () => {
  it('refuses every relay call in plain Japanese, records it as stopped, and a release restores it', async () => {
    expect((await call()).status).toBe(200)
    expect(forwarded).toBe(1)

    const stopped = services.agentStops.stop(owner, { reason: '調査' }).value
    const refused = await call()
    expect(refused.status).toBe(403)
    expect(refused.json.error.code).toBe('ACB_STOPPED')
    expect(refused.json.error.message).toBe('管理者が AI の動きを止めています。再開されるまで使えません。')
    expect(forwarded).toBe(1)
    expect(lastEvent()).toMatchObject({ decision: 'stopped', tool: 'broker:gemini', user_id: 'bs-member' })

    for (const s of stopped.active) services.agentStops.release(owner, s.id)
    expect((await call()).status).toBe(200)
    expect(forwarded).toBe(2)
  })
})

describe('社員1人・操作の種類の停止も、鍵の代理人で効く（F3）', () => {
  const releaseAll = () => { for (const s of services.agentStops.get(owner).value.active) services.agentStops.release(owner, s.id) }

  it('1人の AI を止めると、その人の通行証は断られ、ほかの人はそのまま使える', async () => {
    const before = forwarded
    services.agentStops.stop(owner, { userId: 'bs-member' })
    try {
      const refused = await call(member)
      expect(refused.status).toBe(403)
      expect(refused.json.error).toMatchObject({ code: 'ACB_STOPPED', message: '管理者が AI の動きを止めています。再開されるまで使えません。' })
      expect(lastEvent()).toMatchObject({ decision: 'stopped', user_id: 'bs-member' })
      expect(forwarded).toBe(before)
      expect((await call(other)).status).toBe(200)
      expect(forwarded).toBe(before + 1)
    } finally { releaseAll() }
    expect((await call(member)).status).toBe(200)
  })

  it('送り先の住所を調べているあいだに止めても、その呼び出しは送られない（Codex 1回目）', async () => {
    const before = forwarded
    const usage = () => (db.prepare("SELECT COALESCE(SUM(requests), 0) AS n FROM broker_usage WHERE company_id = ? AND user_id = 'bs-member'").get(CO) as { n: number }).n
    const used = usage()
    whileResolving = () => { whileResolving = null; services.agentStops.stop(owner, { userId: 'bs-member' }) }
    try {
      const refused = await call(member)
      expect(refused.status).toBe(403)
      expect(refused.json.error.code).toBe('ACB_STOPPED')
      expect(forwarded).toBe(before)
      expect(lastEvent()).toMatchObject({ decision: 'stopped', user_id: 'bs-member' })
      // Nothing left ACB: today's count is given back (a cap is never used up by a refused call; Codex round 2).
      expect(usage()).toBe(used)
    } finally { whileResolving = null; releaseAll() }
  })

  it('外へ届く種類（Web へのアクセス・外部の MCP）を止めると断られ、コマンドやファイルの書き込みだけなら断られない', async () => {
    for (const tool of ['web', 'mcp-external']) {
      services.agentStops.stop(owner, { userId: 'bs-member', tool })
      try { expect((await call(member)).status, tool).toBe(403) } finally { releaseAll() }
    }
    for (const tool of ['command', 'write']) {
      services.agentStops.stop(owner, { tool })
      try { expect((await call(member)).status, tool).toBe(200) } finally { releaseAll() }
    }
  })
})
