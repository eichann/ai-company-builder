/**
 * What the server handed a member's AI, kept by number per consultation and only counted (routes/ai-handed.ts,
 * services/record-ai-tokens.ts `noteHanded`, cli/handed-counts.ts).
 *
 * Guards:
 * - an answer's records are kept as opened or as a list's row, once each with the first time; a missing record, another
 *   member's consultation and an answer the guard took back keep nothing; no title or text is in the table;
 * - keeping it never costs the AI its answer;
 * - the count: another person decided what an AI asked, by what was handed until it asked; a known "not theirs to read"
 *   wins over what cannot be told, and nothing kept is never "readable"; the report holds numbers only.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

import { join } from 'node:path'
import Database from 'better-sqlite3'
import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { recordsRoute } from '../../src/routes/records'
import { recordsAiRoute } from '../../src/routes/records-ai'
import { handedBy } from '../../src/routes/ai-handed'
import { services } from '../../src/composition'
import { handedCountReport, verdictOf } from '../../src/cli/handed-counts'
import { HANDED_KEPT_DAYS } from '../../src/services/record-ai-tokens'

const app = new Hono()
app.route('/api/companies/:companyId', recordsRoute)
app.route('/api/records-ai', recordsAiRoute)

const CO = 'hd-co'
const TITLE = '架空の見積もりを確かめる'
const DBS = { app: db.name, auth: join(process.env.DATA_DIR!, 'auth.sqlite') }
const ts = () => new Date().toISOString()
type Json = { data?: Record<string, unknown>; code?: string }

async function call(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) }
  const res = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json() as Json }
}
/** What the answer hands is kept beside it, not before it: a turn of the loop for that. */
async function ai(token: string, method: string, path: string, body?: unknown) {
  const r = await call({ token, method, path: `/api/records-ai${path}`, body })
  await new Promise(done => setTimeout(done, 5))
  return r
}
async function tokenFor(user: string, conversationId: string): Promise<{ token: string; id: string }> {
  const r = await call({ user, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId, agent: 'claude-code', scope: 'act' } })
  expect(r.status, JSON.stringify(r.body)).toBe(201)
  return { token: r.body.data!.token as string, id: r.body.data!.tokenId as string }
}
const kept = (conversationId: string) => db.prepare('SELECT user_id, kind, ref, how, first_at FROM ai_handed WHERE company_id = ? AND conversation_id = ? ORDER BY how, ref')
  .all(CO, conversationId) as Array<{ user_id: string; kind: string; ref: string; how: string; first_at: string }>
const what = (conversationId: string) => kept(conversationId).map(r => [r.user_id, r.kind, r.ref, r.how])
/** A task of `user` alone (`mine`) or of the whole company. */
let made = 0
function task(owner: string | null): string {
  const id = `task-${String(made += 1).padStart(12, '0')}`
  db.prepare('INSERT INTO records (company_id, id, type, type_version, personal_owner, title, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)').run(CO, id, 'task', owner, TITLE, ts(), ts())
  db.prepare(`INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, 'todo', ?, 1, ?)`).run(CO, id, JSON.stringify({ assignee: 'u-bob' }), ts())
  return id
}
/** A request an AI (or a person) of u-bob made at `asked`, decided by `by`. */
function request(conversationId: string, by: string | null, opts: { kind?: 'ai' | 'human'; asked?: string; action?: string } = {}): string {
  const id = `approval-${String(made += 1).padStart(12, '0')}`
  const at = opts.asked ?? ts()
  db.prepare(`INSERT INTO records (company_id, id, type, type_version, title, created_at, updated_at) VALUES (?, ?, 'approval', 1, ?, ?, ?)`).run(CO, id, TITLE, at, at)
  db.prepare(`INSERT INTO record_state (company_id, record_id, state, version, updated_at) VALUES (?, ?, 'approved', 2, ?)`).run(CO, id, ts())
  const entry = db.prepare('INSERT INTO record_ledger (company_id, record_id, version, action, from_state, to_state, actor_id, actor_kind, at, conversation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  entry.run(CO, id, 1, 'create', null, 'pending', 'u-bob', opts.kind ?? 'ai', at, conversationId)
  if (by) entry.run(CO, id, 2, opts.action ?? 'approve', 'pending', 'approved', by, 'human', ts(), null)
  return id
}
const report = () => handedCountReport(DBS, { company: CO, days: 30, now: Date.now() })!
const counts = () => Object.fromEntries(report().slice(1, -1).map(l => l.trim().split(' ')).map(([k, n]) => [k, Number(n)]))

beforeAll(async () => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'u-owner', ts(), ts())
  for (const [user, role] of [['u-owner', 'owner'], ['u-bob', 'member'], ['u-carol', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, role, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  await call({ user: 'u-owner', method: 'PUT', path: `/api/companies/${CO}/records/settings`, body: { enabled: true } })
  await services.records.refreshIndex({ companyId: CO, userId: 'u-owner', role: 'owner' })
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const table of ['ai_handed', 'record_ledger', 'record_state', 'records']) {
    if (table === 'record_ledger') continue // Append-only: a request without its record is on no page.
    db.prepare(`DELETE FROM ${table} WHERE company_id = ?`).run(CO)
  }
})

describe('what is kept', () => {
  it('a list’s rows and an opened record, once each with its first time; a missing one and another’s consultation nothing', async () => {
    const [shared, bobs, carols] = [task(null), task('u-bob'), task('u-carol')]
    const { token } = await tokenFor('u-bob', 'c-1')
    expect((await ai(token, 'POST', '/query', { type: 'task' })).status).toBe(200)
    expect(what('c-1')).toEqual([['u-bob', 'record', shared, 'listed'], ['u-bob', 'record', bobs, 'listed']])
    expect((await ai(token, 'GET', `/item/${carols}`)).status).toBe(404)
    const first = kept('c-1')
    expect((await ai(token, 'GET', `/item/${bobs}`)).status).toBe(200)
    await new Promise(r => setTimeout(r, 5))
    expect((await ai(token, 'POST', '/query', { type: 'task' })).status).toBe(200)
    expect(kept('c-1').filter(r => r.how === 'listed')).toEqual(first)
    expect(what('c-1').filter(r => r[3] === 'opened')).toEqual([['u-bob', 'record', bobs, 'opened']])
    expect(JSON.stringify(db.prepare('SELECT * FROM ai_handed').all())).not.toContain(TITLE)
    expect(what('c-2')).toEqual([])
  })

  it('the records linked from the one opened, whose title and state come with it, as a list’s row', async () => {
    const [shared, bobs] = [task(null), task('u-bob')]
    db.prepare(`INSERT INTO record_links (company_id, source_id, name, position, target_id) VALUES (?, ?, 'related', 0, ?)`).run(CO, bobs, shared)
    const { token } = await tokenFor('u-bob', 'c-1')
    const got = await ai(token, 'GET', `/item/${shared}`)
    expect(got.body.data!.links).toMatchObject([{ direction: 'in', record: { id: bobs, title: TITLE } }])
    expect(what('c-1')).toEqual([['u-bob', 'record', bobs, 'listed'], ['u-bob', 'record', shared, 'opened']])
    request('c-1', 'u-carol')
    expect(counts()).toMatchObject({ requests: 1, 'unreadable-listed': 1 })
  })

  it('an answer the guard takes back keeps nothing', async () => {
    const id = task(null)
    const { token } = await tokenFor('u-bob', 'c-1')
    const query = services.records.query
    vi.spyOn(services.records, 'query').mockImplementation((member, body) => {
      const r = query(member, body)
      db.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ?').run(ts(), CO)
      return r
    })
    expect((await ai(token, 'POST', '/query', { type: 'task', ids: [id] })).status).toBe(401)
    expect(what('c-1')).toEqual([])
  })

  it('the AI has its answer even when it could not be kept', async () => {
    const id = task(null)
    const { token } = await tokenFor('u-bob', 'c-1')
    vi.spyOn(services.recordAiTokens, 'noteHanded').mockImplementation(() => { throw new Error('disk full') })
    expect((await ai(token, 'GET', `/item/${id}`)).status).toBe(200)
  })

  it('a file by its id, a record’s own answer beside others’ text, and text from outside as "unnamed"', async () => {
    const handed = (route: string, params: Record<string, string>, data: unknown, body?: unknown) =>
      handedBy({ res: Response.json({ success: true, data }), get: () => body } as never, [route, params])
    expect(await handed('POST /google/drive/read', {}, {}, { fileId: 'file-1' })).toEqual([{ kind: 'file', ref: 'file-1', how: 'opened' }])
    expect(await handed('GET /item/:recordId', { recordId: 'a' }, { meetingFindings: { meetings: [{ meetingId: 'm' }] } }))
      .toEqual([{ kind: 'record', ref: 'a', how: 'opened' }, { kind: 'record', ref: 'm', how: 'opened' }])
    expect(await handed('GET /inbox/reply-context/:recordId', { recordId: 'a' }, { items: [{ ref: 'b' }] }))
      .toEqual([{ kind: 'record', ref: 'a', how: 'opened' }, { kind: 'record', ref: 'b', how: 'opened' }])
    const unnamed = [{ kind: 'unnamed', ref: '', how: 'opened' }]
    expect(await handed('POST /plugins/:pluginId/calls/:call', {}, {})).toEqual(unnamed)
    expect(await handed('POST /query', {}, null)).toEqual(unnamed)
    expect(await handed('GET /not-a-route', {}, {})).toEqual(unnamed)
    expect(await handed('GET /types', {}, {})).toEqual([])
  })

  it(`is forgotten after ${HANDED_KEPT_DAYS} days`, async () => {
    const put = (ref: string, days: number) => db.prepare(`INSERT INTO ai_handed VALUES (?, 'u-bob', 'c-1', 'record', ?, 'opened', ?)`).run(CO, ref, new Date(Date.now() - days * 86_400_000).toISOString())
    put('old', HANDED_KEPT_DAYS + 1)
    put('new', HANDED_KEPT_DAYS - 1)
    await tokenFor('u-bob', 'c-9')
    expect(what('c-1').map(r => r[2])).toEqual(['new'])
  })
})

describe('the count', () => {
  it('by what was handed until the AI asked, for the person who decided', async () => {
    const [shared, bobs] = [task(null), task('u-bob')]
    const read = async (conversation: string, ...ids: string[]) => {
      const { token } = await tokenFor('u-bob', conversation)
      for (const id of ids) expect((await ai(token, 'GET', `/item/${id}`)).status).toBe(200)
    }
    await read('c-open', shared, bobs)
    await read('c-all', shared)
    const { token } = await tokenFor('u-bob', 'c-list')
    await ai(token, 'POST', '/query', { type: 'task' })
    const before = new Date(Date.now() - 60_000).toISOString()
    request('c-open', 'u-carol')
    request('c-all', 'u-carol', { action: 'send_back' })
    request('c-list', 'u-carol')
    request('c-none', 'u-carol')
    request('c-open', 'u-carol', { asked: before }) // Handed only after it asked: nothing kept until then.
    // Not counted: their own member decided, a person asked, still waiting.
    request('c-open', 'u-bob')
    request('c-open', 'u-carol', { kind: 'human' })
    request('c-open', null)
    expect(counts()).toEqual({ requests: 5, 'unreadable-opened': 1, 'unreadable-listed': 1, 'cannot-say': 2, 'all-kept-readable': 1 })
    expect(report()[0]).toMatch(/^company hd-co last 30 days, kept since \d{4}-\d{2}-\d{2}: records and mails only$/)
    // What no number holds is said every time.
    expect(report().at(-1)).toMatch(/not kept.*company files.*calendar.*broker/)
    expect(report().join('\n')).not.toMatch(/u-|task-|approval-|架空/)
    // Taken away since: it can no longer be told.
    db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(ts(), CO, shared)
    expect(counts()).toMatchObject({ 'cannot-say': 3, 'all-kept-readable': 0 })
  })

  it('a sent mail: its reader by the address of their account, kept in the other database', async () => {
    const auth = new Database(DBS.auth)
    auth.prepare(`INSERT INTO user (id, name, email) VALUES ('u-carol', 'carol', 'carol@example.com')`).run()
    auth.close()
    const mail = (to: string) => {
      const id = `outbound_message-${String(made += 1).padStart(12, '0')}`
      db.prepare(`INSERT INTO records (company_id, id, type, type_version, title, created_at, updated_at) VALUES (?, ?, 'outbound_message', 1, ?, ?, ?)`).run(CO, id, TITLE, ts(), ts())
      db.prepare(`INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, ?, 'sent', ?, 1, ?)`).run(CO, id, JSON.stringify({ requested_by: 'u-bob' }), ts())
      db.prepare(`INSERT INTO outbound_mails (company_id, message_id, author_id, from_email, created_at) VALUES (?, ?, 'u-bob', 'bob@example.com', ?)`).run(CO, id, ts())
      db.prepare(`INSERT INTO outbound_mail_versions (company_id, message_id, version, to_json, cc_json, actor_kind, created_at) VALUES (?, ?, 1, ?, '[]', 'human', ?)`).run(CO, id, JSON.stringify([{ ref: 'r', email: to, name: null, source: 'typed' }]), ts())
      db.prepare(`INSERT INTO outbound_sends (company_id, id, message_id, version, hash, by_user, started_at, outcome) VALUES (?, ?, ?, 1, 'h', 'u-bob', ?, 'sent')`).run(CO, `send-${id}`, id, ts())
      return id
    }
    for (const [conversation, to] of [['c-to', 'carol@example.com'], ['c-other', 'client@example.net']]) {
      services.recordAiTokens.noteHanded({ member: { companyId: CO, userId: 'u-bob', role: 'member' }, conversationId: conversation }, [{ kind: 'record', ref: mail(to), how: 'opened' }])
      request(conversation, 'u-carol')
    }
    expect(counts()).toMatchObject({ requests: 2, 'all-kept-readable': 1, 'unreadable-opened': 1 })
  })

  it('a known "not theirs" wins over what cannot be told, and an opened one over a list’s row', () => {
    const reads = (id: string) => (id === 'gone' ? null : id !== 'secret')
    const record = (ref: string, how: 'opened' | 'listed' = 'opened') => ({ kind: 'record' as const, ref, how })
    const outside = { kind: 'unnamed' as const, ref: '', how: 'opened' as const }
    const file = { kind: 'file' as const, ref: 'secret', how: 'opened' as const }
    expect(verdictOf([outside, record('secret', 'listed'), record('secret')], reads)).toBe('unreadable-opened')
    expect(verdictOf([outside, record('secret', 'listed')], reads)).toBe('unreadable-listed')
    for (const h of [[outside], [file], [record('gone')], []]) expect(verdictOf([record('a'), ...h].slice(h.length ? 0 : 1), reads)).toBe('cannot-say')
    expect(verdictOf([record('a'), record('b', 'listed')], reads)).toBe('all-kept-readable')
  })

  it('an unknown company is said', () => {
    expect(handedCountReport(DBS, { company: 'no-such', days: 30, now: Date.now() })).toBeNull()
  })
})
