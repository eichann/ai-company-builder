/**
 * The answer gate (routes/guards.ts `answerGate`): every session guard asks the caller's standing again after its
 * handler — the session still signed in, still a member, the role not taken down — and, when it is lost while the
 * handler awaited something, answers the guard's own refusal instead of the handler's answer (a success or a refusal
 * that names something), with none of the handler's headers. An event stream is cut at the first chunk after.
 * The record token's gate is tested in ai-runs.test.ts / records-ai tests.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'

const sessions = vi.hoisted(() => ({ revoked: new Set<string>() }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
    const id = req.headers.get('x-test-user')
    return id && !sessions.revoked.has(id) ? { id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
  }),
  getUsersByIds: vi.fn().mockImplementation(() => new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { services } from '../../src/composition'
import { aiReads, changedOwnStanding, companyAdmin, companyMember, fullAccessSomewhereElse, serviceBody, signedIn } from '../../src/routes/guards'

const CO = 'gate-co'
const ts = () => new Date().toISOString()

/** A handler's await the test holds: `arrived` once the handler waits, `release()` lets it answer. */
function holdable() {
  let arrive!: () => void
  let open!: () => void
  const arrived = new Promise<void>(resolve => { arrive = resolve })
  const gate = new Promise<void>(resolve => { open = resolve })
  return { arrived, release: open, wait: async () => { arrive(); await gate } }
}
let held = holdable()

const app = new Hono()
app.use('*', async (c, next) => { c.header('Access-Control-Allow-Origin', 'app://acb'); await next() })
app.get('/api/companies/:companyId/secret', companyMember, async (c) => {
  await held.wait()
  c.header('ETag', '"digest-of-secret"')
  c.header('Content-Disposition', "attachment; filename*=UTF-8''%E7%B5%A6%E4%B8%8E.xlsx")
  return c.json({ data: '給与_極秘.xlsx' })
})
app.get('/api/companies/:companyId/conflict', companyMember, async (c) => {
  await held.wait()
  return c.json({ error: '「給与_極秘.xlsx」はもうあります', code: 'NEEDS_CONFIRMATION' }, 409)
})
app.get('/api/companies/:companyId/admin-only', companyAdmin('Only owners and admins can do this'), async (c) => {
  await held.wait()
  return c.json({ data: 'admin view' })
})
app.delete('/api/companies/:companyId/leave', companyAdmin('Only owners and admins can remove members'), async (c) => {
  db.prepare('DELETE FROM memberships WHERE user_id = ? AND company_id = ?').run(c.var.member.userId, CO)
  changedOwnStanding(c)
  return c.json({ success: true })
})
app.post('/api/companies/:companyId/role-now', companyAdmin('Only owners and admins can do this'), serviceBody, (c) => { actedAs = c.var.member.role; return c.json({ role: c.var.member.role }) })
let actedAs: string | null = null
app.post('/api/companies/:companyId/body-then-wait', companyMember, serviceBody, async (c) => {
  const role = c.var.member.role
  await held.wait()
  return c.json({ data: `seen as ${role}` })
})
app.get('/api/companies/:companyId/admin-own-404', companyAdmin('Only owners and admins can do this'), async (c) => {
  await held.wait()
  return c.json({ error: 'Not found' }, 404)
})
app.get('/api/me-like', signedIn, async (c) => {
  await held.wait()
  return c.json({ data: 'mine' })
})
app.get('/guide', fullAccessSomewhereElse((c) => c.text('Unauthorized', 401), (c) => c.text('Not found', 404)), async (c) => {
  await held.wait()
  return c.text('the guide')
})
app.get('/api/records-ai/conflict', aiReads, async (c) => {
  await held.wait()
  return c.json({ error: '「給与_極秘.xlsx」はもうあります', code: 'NEEDS_CONFIRMATION' }, 409)
})
let push: ((text: string) => void) | null = null
app.get('/api/companies/:companyId/events', companyMember, () => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({ start(ctl) { push = (text) => ctl.enqueue(encoder.encode(text)) } })
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
})

const member = (userId: string, role: string) =>
  db.prepare('INSERT OR REPLACE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${userId}`, userId, CO, role, ts(), ts())
const removeMember = (userId: string) => db.prepare('DELETE FROM memberships WHERE user_id = ? AND company_id = ?').run(userId, CO)

/** A request held in its handler while `meanwhile` runs, then answered. */
async function whileHeld(user: string, path: string, meanwhile: () => void, headers: Record<string, string> = { 'x-test-user': user }) {
  held = holdable()
  const pending = app.request(path, { headers })
  await held.arrived
  meanwhile()
  held.release()
  const res = await pending
  return { status: res.status, text: await res.text(), headers: res.headers }
}

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT OR IGNORE INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'gate-owner', ts(), ts())
  member('gate-owner', 'owner')
})

describe('the answer gate (session guards)', () => {
  it('a member removed while the handler awaits gets the non-member 404, with nothing of the answer or its headers', async () => {
    member('gate-a', 'member')
    const kept = await whileHeld('gate-a', `/api/companies/${CO}/secret`, () => {})
    expect(kept.status).toBe(200)
    expect(kept.headers.get('ETag')).toBe('"digest-of-secret"')

    const res = await whileHeld('gate-a', `/api/companies/${CO}/secret`, () => removeMember('gate-a'))
    expect(res.status).toBe(404)
    expect(JSON.parse(res.text)).toEqual({ error: 'Company not found or access denied' })
    expect(res.text).not.toContain('極秘')
    expect(res.headers.get('ETag')).toBeNull()
    expect(res.headers.get('Content-Disposition')).toBeNull()
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('app://acb')
  })

  it('a refusal that names a file is gated too (a Drive 409 confirmation)', async () => {
    member('gate-b', 'member')
    const res = await whileHeld('gate-b', `/api/companies/${CO}/conflict`, () => removeMember('gate-b'))
    expect(res.status).toBe(404)
    expect(res.text).not.toContain('極秘')
  })

  it('a session signed out while the handler awaits gets 401', async () => {
    member('gate-c', 'member')
    const res = await whileHeld('gate-c', `/api/companies/${CO}/secret`, () => sessions.revoked.add('gate-c'))
    expect(res.status).toBe(401)
    expect(res.text).not.toContain('極秘')
    const mine = await whileHeld('gate-c2', '/api/me-like', () => sessions.revoked.add('gate-c2'))
    expect(mine.status).toBe(401)
    expect(mine.text).not.toContain('mine')
  })

  it('a role taken down while the handler awaits: the admin route\'s 403, and a member route\'s 403', async () => {
    member('gate-d', 'admin')
    const admin = await whileHeld('gate-d', `/api/companies/${CO}/admin-only`, () => member('gate-d', 'member'))
    expect(admin.status).toBe(403)
    expect(JSON.parse(admin.text)).toEqual({ error: 'Only owners and admins can do this' })

    member('gate-e', 'owner')
    const owner = await whileHeld('gate-e', `/api/companies/${CO}/admin-only`, () => member('gate-e', 'admin'))
    expect(owner.status).toBe(403)
    member('gate-f', 'admin')
    const read = await whileHeld('gate-f', `/api/companies/${CO}/secret`, () => member('gate-f', 'member'))
    expect(read.status).toBe(403)
    expect(read.text).not.toContain('極秘')
    // A role raised meanwhile is not lowered.
    member('gate-g', 'member')
    expect((await whileHeld('gate-g', `/api/companies/${CO}/secret`, () => member('gate-g', 'admin'))).status).toBe(200)
  })

  it('a request that changes its caller\'s own membership answers that change', async () => {
    member('gate-h', 'admin')
    const res = await app.request(`/api/companies/${CO}/leave`, { method: 'DELETE', headers: { 'x-test-user': 'gate-h' } })
    expect(res.status).toBe(200)
  })

  it('the administrator guide: full access taken away everywhere while the file is read → its not-found answer', async () => {
    member('gate-i', 'admin')
    const res = await whileHeld('gate-i', '/guide', () => member('gate-i', 'member'))
    expect(res.status).toBe(404)
    expect(res.text).toBe('Not found')
  })

  it('an event stream ends at the first chunk after the member is removed', async () => {
    member('gate-j', 'member')
    const res = await app.request(`/api/companies/${CO}/events`, { headers: { 'x-test-user': 'gate-j' } })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    push!('data: one\n\n')
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: one\n\n')
    removeMember('gate-j')
    push!('data: two\n\n')
    expect((await reader.read()).done).toBe(true)
  })
  it('the AI\'s token: a refusal answered after the token was revoked is gated too (not only a success)', async () => {
    member('gate-k', 'member')
    db.prepare('INSERT OR REPLACE INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'gate-owner')
    const issued = services.recordAiTokens.issue({ companyId: CO, userId: 'gate-k', role: 'member' }, { conversationId: 'conv-gate', agent: 'claude-code', scope: 'read' })
    if (!issued.ok) throw new Error(JSON.stringify(issued))
    const auth = { Authorization: `Bearer ${issued.value.token}` }
    expect((await whileHeld('gate-k', '/api/records-ai/conflict', () => {}, auth)).status).toBe(409)
    const res = await whileHeld('gate-k', '/api/records-ai/conflict', () => {
      db.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND user_id = ?').run(ts(), CO, 'gate-k')
    }, auth)
    expect(res.status).toBe(401)
    expect(res.text).not.toContain('極秘')
  })
  it('a role taken down while the body is read: the handler never runs on the role of before', async () => {
    member('gate-l', 'admin')
    let push!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(ctl) { push = ctl } })
    const pending = app.request(`/api/companies/${CO}/role-now`, { method: 'POST', body, headers: { 'x-test-user': 'gate-l', 'Content-Type': 'application/json' }, duplex: 'half' } as RequestInit)
    await new Promise(r => setTimeout(r, 30))
    member('gate-l', 'member')
    push.enqueue(new TextEncoder().encode('{}'))
    push.close()
    const res = await pending
    expect(actedAs).toBeNull()
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'Only owners and admins can do this' })
  })

  it('the handler\'s own refusal (a 404 decided under its lock) leaves as it is: the gate never replaces a refusal with another', async () => {
    member('gate-q', 'admin')
    const res = await whileHeld('gate-q', `/api/companies/${CO}/admin-own-404`, () => member('gate-q', 'member'))
    expect([res.status, JSON.parse(res.text)]).toEqual([404, { error: 'Not found' }])
  })

  /** A request whose body arrives when `during()` has run. */
  async function slowBody(user: string, path: string, during: () => void) {
    let push!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start(ctl) { push = ctl } })
    const pending = app.request(path, { method: 'POST', body, headers: { 'x-test-user': user, 'Content-Type': 'application/json' }, duplex: 'half' } as RequestInit)
    await new Promise(r => setTimeout(r, 30))
    during()
    push.enqueue(new TextEncoder().encode('{}'))
    push.close()
    return pending
  }

  it('a session signed out while the body is read: the handler never runs, 401', async () => {
    member('gate-o', 'admin')
    actedAs = null
    try {
      const res = await slowBody('gate-o', `/api/companies/${CO}/role-now`, () => sessions.revoked.add('gate-o'))
      expect(actedAs).toBeNull()
      expect(res.status).toBe(401)
    } finally { sessions.revoked.delete('gate-o') }
  })

  it('raised while the body is read, taken down again while the handler waits: the answer made as the raised role is refused', async () => {
    member('gate-p', 'member')
    held = holdable()
    const pending = slowBody('gate-p', `/api/companies/${CO}/body-then-wait`, () => member('gate-p', 'admin'))
    await held.arrived
    member('gate-p', 'member')
    held.release()
    const res = await pending
    expect(res.status).toBe(403)
    expect(await res.text()).not.toContain('seen as admin')
  })

  it('the AI\'s token whose member\'s role was taken down meanwhile: 401', async () => {
    member('gate-m', 'admin')
    const issued = services.recordAiTokens.issue({ companyId: CO, userId: 'gate-m', role: 'admin' }, { conversationId: 'conv-gate-m', agent: 'claude-code', scope: 'read' })
    if (!issued.ok) throw new Error(JSON.stringify(issued))
    const res = await whileHeld('gate-m', '/api/records-ai/conflict', () => member('gate-m', 'member'), { Authorization: `Bearer ${issued.value.token}` })
    expect(res.status).toBe(401)
  })
})
