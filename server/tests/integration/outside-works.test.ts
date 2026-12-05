/**
 * Outside works end to end (`.claude/rules/outside-works.md`): the real services, database, vault, shelf and
 * connector against a fake service behind the practice redirect, speaking ACB's standard (design memo 2026-12-01
 * §4-2 – §4-4) — the fixture connector `sample-inbox` and its business plugin `sample-inbox-desk` (works: reply).
 *
 * Guards (each mutation-checked; the PR names the survivors):
 * - the read and the write are pinned to the work's own subject (the AI never names it; another member's AI, or a
 *   member without the role, finds nothing);
 * - the write's key is derived from (work, version, attempt) and stored with the inputs' hash before it is sent;
 *   the same attempt is never sent with other inputs; only the very same inputs go again, and only after a 429;
 * - a lost answer is looked up by the key: applied → drafted; otherwise the work stops for a person, nothing re-sent;
 * - stale: one regeneration with a new read and a new key; a second stale refusal or a `stop` code → stopped;
 * - the events list: the same envelopes as the webhook, kept once, the cursor moved only after the page was saved,
 *   an expired cursor told; owners / admins only.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, cpSync, rmSync, writeFileSync } from 'fs'
import { createHash, randomBytes } from 'crypto'
import { join } from 'path'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import { PLUGIN_FIXTURES } from '../helpers/plugin-packages'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { ROUTE_EVENTS_PER_TICK } from '../../src/services/outside-works'
import { CLOCK_POLL_PAGES } from '../../src/services/outside-polls'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ow-co'
const HOST = 'inbox.sample.example'
const KEY = 'pat-fake-NOT-REAL-outside-works-0123456789'
const BUSINESS = 'sample-inbox-desk'
const ts = () => new Date().toISOString()
const owner = { companyId: CO, userId: 'ow-owner', role: 'owner' }
const holder = { companyId: CO, userId: 'ow-holder', role: 'member' }
const other = { companyId: CO, userId: 'ow-other', role: 'member' }
const AI = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-ow', runId: null }
const HUMAN = { kind: 'human' as const }

/** The fake service: threads with a version, drafts by idempotency key, an events list with a cursor. */
interface Thread { version: string; staleCode: string | null; moveOnRead: boolean }
const fake = {
  threads: new Map<string, Thread>(),
  drafts: new Map<string, { hash: string; ref: string }>(),
  posts: [] as Array<{ key: string; body: Json }>,
  reads: [] as string[],
  mode: null as null | 'apply-then-500' | '500' | '429',
  events: [] as Json[],
  expired: false,
  reset() { this.threads.clear(); this.drafts.clear(); this.posts = []; this.reads = []; this.mode = null; this.events = []; this.expired = false },
}
const app = new Hono()
app.get('/api/account', c => c.json({ account_id: 'acct-1', environment: 'staging' }))
app.get('/api/threads/:id', c => {
  const id = c.req.param('id')
  fake.reads.push(id)
  const t = fake.threads.get(id)
  if (!t) return c.json({ code: 'NOT_FOUND' }, 404)
  const answer = { thread_ref: id, thread_version: t.version, latest_message_ref: 'M-1', status: 'open', subject: '件名の文',
    messages: [{ message_ref: 'M-1', from_role: 'customer', sent_at: '2026-12-01T09:00:00Z', body: 'お客さまの本文' }] }
  // The subject moves right after it was read (a customer writes again, or staff replies).
  if (t.moveOnRead) t.version = `${t.version}x`
  return c.json(answer)
})
app.post('/api/drafts', async c => {
  const key = c.req.header('idempotency-key') ?? ''
  const body = await c.req.json() as Json
  fake.posts.push({ key, body })
  const hash = JSON.stringify(body)
  const seen = fake.drafts.get(key)
  if (seen) return seen.hash === hash ? c.json({ draft_ref: seen.ref }, 201) : c.json({ code: 'IDEMPOTENCY_MISMATCH' }, 409)
  if (fake.mode === '429') { fake.mode = null; return c.json({ code: 'RATE_LIMITED' }, 429) }
  if (fake.mode === '500') { fake.mode = null; return c.json({ code: 'BROKEN' }, 500) }
  const t = fake.threads.get(body.thread_ref)
  if (!t) return c.json({ code: 'NOT_FOUND' }, 404)
  if (t.version !== body.based_on_version) return c.json({ code: t.staleCode ?? 'THREAD_CHANGED' }, 409)
  const ref = `D-${fake.drafts.size + 1}`
  fake.drafts.set(key, { hash, ref })
  if (fake.mode === 'apply-then-500') { fake.mode = null; return c.json({ code: 'BROKEN' }, 500) }
  return c.json({ draft_ref: ref }, 201)
})
app.get('/api/drafts/by-key/:key', c => (fake.drafts.has(c.req.param('key')) ? c.json({ status: 'draft' }) : c.json({ code: 'NOT_FOUND' }, 404)))
app.get('/api/events', c => {
  if (fake.expired) return c.json({ code: 'CURSOR_EXPIRED' }, 410)
  const at = Number(c.req.query('cursor')?.replace('c_', '') ?? '0')
  const page = fake.events.slice(at, at + 2)
  return c.json({ events: page, next_cursor: `c_${at + page.length}` })
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let server: ServerType
let kekDir: string, shelfDir: string
const works = () => services.outsideWorks
const writes = () => db.prepare('SELECT * FROM outside_work_writes WHERE company_id = ? ORDER BY created_at, attempt').all(CO) as Json[]
const thread = (id: string, t: Partial<Thread> = {}) => fake.threads.set(id, { version: 'v1', staleCode: null, moveOnRead: false, ...t })
let n = 0
async function start(subject = `T-${++n}`) {
  thread(subject)
  const made = await works().create(holder, BUSINESS, { work: 'reply', subject })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  return made.value.id as string
}
const keyOf = (workId: string, version: string, attempt: number) => `acbw_${createHash('sha256').update(`${workId}.${version}.${attempt}`).digest('hex').slice(0, 48)}`

beforeAll(async () => {
  server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  const port = (server.address() as AddressInfo).port
  kekDir = makeTempDir('acb-ow-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  shelfDir = makeTempDir('acb-ow-shelf-')
  cpSync(join(PLUGIN_FIXTURES, 'sample-inbox'), join(shelfDir, 'sample-inbox@1.0.0'), { recursive: true })
  cpSync(join(PLUGIN_FIXTURES, 'sample-inbox-desk'), join(shelfDir, 'sample-inbox-desk@1.0.0'), { recursive: true })
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PLUGINS_DIR: shelfDir, ACB_ALLOW_FAKE_UPSTREAMS: '1',
    ACB_FAKE_PORTAL_URL: `http://127.0.0.1:${port}`, ACB_FAKE_PORTAL_HOST: HOST, ACB_FAKE_PORTAL_SERVICE: 'sample-inbox',
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-inbox-desk@1.0.0')
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'ow-owner', ts(), ts())
  ensureCompanyScope(db, CO)
  for (const [u, r] of [['ow-owner', 'owner'], ['ow-holder', 'member'], ['ow-other', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, r, ts(), ts())
  }
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const audience = { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] }
  const key = await services.keyBroker.create(owner, { service: 'sample-inbox', displayName: '受信箱', secret: KEY, audience, destinations: { hosts: [HOST], pathPrefixes: [], models: [] } })
  expect(key.ok, JSON.stringify(key)).toBe(true)
  expect((await services.plugins.install(owner, 'sample-inbox', { version: '1.0.0', keyId: key.value.keys[0].id })).ok).toBe(true)
  expect((await services.plugins.install(owner, BUSINESS, { version: '1.0.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-inbox', { enabled: true })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, BUSINESS, { enabled: true })).ok).toBe(true)
  expect((await services.pluginRoles.assign(owner, BUSINESS, 'support', { userIds: ['ow-holder'] })).ok).toBe(true)
})

// Each test in a minute of its own: a member's share of the pace (a quarter of `per_minute`) is per minute.
let minute = 0
beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 1, 0, 0, 0) + ++minute * 61_000 })
})
afterEach(() => { vi.useRealTimers() })

afterAll(async () => {
  server.close()
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
})

describe('a work pinned to its subject', () => {
  it('only someone allowed the read starts one, and only its responsible member (and their AI) reads or writes it', async () => {
    expect((await works().create(other, BUSINESS, { work: 'reply', subject: 'T-a' })).body.code).toBe('NOT_ALLOWED')
    expect((await works().create(holder, BUSINESS, { work: 'nothing', subject: 'T-a' })).body.code).toBe('WORK_KIND_NOT_FOUND')
    expect((await works().create(holder, BUSINESS, { work: 'reply', subject: 'T a/b' })).body.code).toBe('WORK_SUBJECT_INVALID')
    const id = await start('T-a')
    expect((await works().read(other, AI, id)).body.code).toBe('WORK_NOT_FOUND')
    expect((await works().write(other, AI, id, { input: { body: 'x' } })).body.code).toBe('WORK_NOT_FOUND')
    expect((await works().get(owner, id)).ok).toBe(true)
    expect((await works().get(other, id)).body.code).toBe('WORK_NOT_FOUND')
    expect(fake.reads).toEqual([])
    // A work's read is used only inside a work: the generic call routes cannot point it at another subject.
    expect((await services.pluginCalls.read(holder, AI, BUSINESS, 'read_thread', { input: { id: 'T-a' } })).body.code).toBe('CALL_IN_A_WORK')
    expect((await services.pluginCalls.read(holder, HUMAN, BUSINESS, 'read_thread', { input: { id: 'T-a' } })).body.code).toBe('CALL_IN_A_WORK')
    expect(fake.reads).toEqual([])
  })

  it('the read goes to the work\'s own subject; the write carries it and the version read, with a key stored first', async () => {
    const id = await start('T-pin')
    expect((await works().write(holder, AI, id, { input: { body: 'まだ読んでいない' } })).body.code).toBe('WORK_READ_FIRST')
    const read = await works().read(holder, AI, id)
    expect(read.ok, JSON.stringify(read)).toBe(true)
    expect(fake.reads).toEqual(['T-pin'])
    expect(read.value.work.readyToWrite).toBe(true)
    // The AI cannot name the subject or the version.
    expect((await works().write(holder, AI, id, { input: { body: 'x', thread_ref: 'T-other' } })).body.code).toBe('WORK_INPUT_PINNED')
    expect((await works().write(holder, AI, id, { input: { body: 'x', based_on_version: 'v9' } })).body.code).toBe('WORK_INPUT_PINNED')
    const wrote = await works().write(holder, AI, id, { input: { body: '下書きの本文です' } })
    expect(wrote.ok, JSON.stringify(wrote)).toBe(true)
    expect(wrote.value).toMatchObject({ outcome: 'drafted', work: { state: 'drafted' } })
    expect(fake.posts).toEqual([{ key: keyOf(id, 'v1', 0), body: { thread_ref: 'T-pin', based_on_version: 'v1', body: '下書きの本文です' } }])
    const rows = writes().filter((w: Json) => w.work_id === id)
    expect(rows).toMatchObject([{ id: keyOf(id, 'v1', 0), attempt: 0, version: 'v1', state: 'applied' }])
    expect(JSON.stringify(db.prepare('SELECT * FROM outside_works').all()) + JSON.stringify(writes())).not.toContain('下書きの本文')
    expect((await works().write(holder, AI, id, { input: { body: 'もう一度' } })).body.code).toBe('WORK_NOT_OPEN')
  })
})

describe("the write's inputs", () => {
  it("are the plugin's declaration without the two the server fills; closed values and bounds are refused before anything is sent", async () => {
    const id = await start('T-shape')
    const shape = await works().writeShape(holder, id)
    expect(shape.ok, JSON.stringify(shape)).toBe(true)
    expect(shape.value.inputs).toEqual([
      { name: 'body', label: '本文', kind: 'text', required: true },
      { name: 'reply_kind', label: null, kind: 'text', required: false, choices: ['question', 'complaint'] },
      { name: 'confidence', label: null, kind: 'number', required: false, min: 0, max: 1 },
      { name: 'is_spam', label: null, kind: 'boolean', required: false },
    ])
    expect((await works().writeShape(other, id)).body.code).toBe('WORK_NOT_FOUND')
    await works().read(holder, AI, id)
    for (const bad of [{ reply_kind: 'praise' }, { confidence: 1.5 }, { confidence: -0.1 }, { is_spam: 'no' }]) {
      const r = await works().write(holder, AI, id, { input: { body: 'x', ...bad } })
      expect(r.ok, JSON.stringify(bad)).toBe(false)
    }
    expect(fake.posts).toEqual([])
    const wrote = await works().write(holder, AI, id, { input: { body: '本文', reply_kind: 'question', confidence: 0.8, is_spam: false } })
    expect(wrote.value?.outcome, JSON.stringify(wrote)).toBe('drafted')
    expect(fake.posts.at(-1)?.body).toMatchObject({ reply_kind: 'question', confidence: 0.8, is_spam: false })
  })
})

describe('writing safely', () => {
  it('a 429 lets only the very same inputs go again with the same key; other inputs are refused', async () => {
    const id = await start()
    await works().read(holder, AI, id)
    fake.mode = '429'
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value.outcome).toBe('rate-limited')
    expect((await works().write(holder, AI, id, { input: { body: 'B' } })).body.code).toBe('WORK_RETRY_SAME_INPUT')
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value.outcome).toBe('drafted')
    expect(fake.posts.map(p => p.key)).toEqual([keyOf(id, 'v1', 0), keyOf(id, 'v1', 0)])
    expect(fake.posts.every(p => p.body.body === 'A')).toBe(true)
  })

  it('two writes of one attempt at once: one goes, the other is told it is in flight (never sent twice)', async () => {
    const id = await start()
    await works().read(holder, AI, id)
    const both = await Promise.all([works().write(holder, AI, id, { input: { body: 'A' } }), works().write(holder, AI, id, { input: { body: 'A' } })])
    expect(both.filter((r: Json) => r.ok && r.value.outcome === 'drafted')).toHaveLength(1)
    expect(both.find((r: Json) => !r.ok).body.code).toBe('WORK_WRITE_IN_FLIGHT')
    expect(fake.posts).toHaveLength(1)
    // Only a declared act is ever written: a read call is not one.
    expect((await services.pluginCalls.act(holder, AI, BUSINESS, 'read_thread', { id: 'T-1' }, 'acbw_x')).body.code).toBe('CALL_NOT_FOUND')
  })

  it('after a 429 the attempt keeps its version: a newer read does not change the key, the same inputs go again', async () => {
    const id = await start()
    const t = fake.threads.get(`T-${n}`)!
    await works().read(holder, AI, id)
    fake.mode = '429'
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value.outcome).toBe('rate-limited')
    t.version = 'v2'
    await works().read(holder, AI, id)
    t.version = 'v1'
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value.outcome).toBe('drafted')
    expect(fake.posts.map(p => [p.key, p.body.based_on_version])).toEqual([[keyOf(id, 'v1', 0), 'v1'], [keyOf(id, 'v1', 0), 'v1']])
  })

  it('a write left pending by a stopped server is looked up, never re-sent (by the next write or by reconcile)', async () => {
    const leftPending = async () => {
      const id = await start()
      await works().read(holder, AI, id)
      const at = new Date().toISOString()
      db.prepare(`INSERT INTO outside_work_writes (id, company_id, work_id, attempt, version, body_hash, state, created_at) VALUES (?, ?, ?, 0, 'v1', ?, 'pending', ?)`)
        .run(keyOf(id, 'v1', 0), CO, id, createHash('sha256').update(JSON.stringify({ based_on_version: 'v1', body: 'A', thread_ref: `T-${n}` })).digest('hex'), at)
      return id
    }
    const a = await leftPending()
    fake.drafts.set(keyOf(a, 'v1', 0), { hash: 'x', ref: 'D-7' })
    expect((await works().reconcile(holder, a)).value.state).toBe('drafted')
    const b = await leftPending()
    expect((await works().write(holder, AI, b, { input: { body: 'A' } })).value).toMatchObject({ outcome: 'unknown', work: { state: 'needs_person' } })
    expect(fake.posts).toHaveLength(0)
  })

  it('a work started on one outside account is never read or written on another', async () => {
    const id = await start()
    await works().read(holder, AI, id)
    const was = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    db.prepare("UPDATE plugin_installs SET connection_id = 'conn-new' WHERE company_id = ? AND plugin_id = 'sample-inbox'").run(CO)
    try {
      expect((await works().read(holder, AI, id)).body.code).toBe('WORK_CONNECTION_CHANGED')
      expect((await works().write(holder, AI, id, { input: { body: 'A' } })).body.code).toBe('WORK_CONNECTION_CHANGED')
      expect((await works().reconcile(owner, id)).body.code).toBe('WORK_CONNECTION_CHANGED')
    } finally {
      db.prepare("UPDATE plugin_installs SET connection_id = ? WHERE company_id = ? AND plugin_id = 'sample-inbox'").run(was, CO)
    }
    expect(fake.posts).toHaveLength(0)
  })

  it('a lost answer is looked up by the key: applied → drafted, never sent again', async () => {
    const id = await start()
    await works().read(holder, AI, id)
    fake.mode = 'apply-then-500'
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value).toMatchObject({ outcome: 'drafted' })
    expect(fake.posts).toHaveLength(1)
  })

  it('a lost answer the service does not know stops the work for a person; reconcile settles it later', async () => {
    const id = await start()
    await works().read(holder, AI, id)
    fake.mode = '500'
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value).toMatchObject({ outcome: 'unknown', work: { state: 'needs_person', stopCode: 'unknown-result' } })
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).body.code).toBe('WORK_NOT_OPEN')
    expect((await works().reconcile(holder, id)).value.state).toBe('needs_person')
    expect(fake.posts).toHaveLength(1)
    fake.drafts.set(keyOf(id, 'v1', 0), { hash: 'x', ref: 'D-9' })
    expect((await works().reconcile(owner, id)).value.state).toBe('drafted')
    expect((await works().reconcile(other, id)).body.code).toBe('WORK_NOT_FOUND')
  })

  it('a moved subject: one regeneration with a new read and a new key; moved again → stopped', async () => {
    const id = await start()
    fake.threads.get(`T-${n}`)!.moveOnRead = true
    await works().read(holder, AI, id)
    const first = await works().write(holder, AI, id, { input: { body: 'A' } })
    expect(first.value).toMatchObject({ outcome: 'read-again', work: { attempt: 1, readyToWrite: false } })
    // The new attempt needs a new read: its version makes a new key.
    expect((await works().write(holder, AI, id, { input: { body: 'B' } })).body.code).toBe('WORK_READ_FIRST')
    await works().read(holder, AI, id)
    const second = await works().write(holder, AI, id, { input: { body: 'B' } })
    expect(second.value).toMatchObject({ outcome: 'stopped', work: { state: 'stopped', stopCode: 'moved-again' } })
    expect(fake.posts.map(p => p.key)).toEqual([keyOf(id, 'v1', 0), keyOf(id, 'v1x', 1)])
    expect(new Set(fake.posts.map(p => p.key)).size).toBe(2)
  })

  it('a moved subject that settles: the regenerated draft is made', async () => {
    const id = await start()
    const t = fake.threads.get(`T-${n}`)!
    t.moveOnRead = true
    await works().read(holder, AI, id)
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value.outcome).toBe('read-again')
    t.moveOnRead = false
    await works().read(holder, AI, id)
    expect((await works().write(holder, AI, id, { input: { body: 'B' } })).value).toMatchObject({ outcome: 'drafted' })
  })

  it('a stop code (a person replied, closed) stops at once, without a regeneration', async () => {
    const id = await start()
    const t = fake.threads.get(`T-${n}`)!
    t.moveOnRead = true
    t.staleCode = 'THREAD_REPLIED'
    await works().read(holder, AI, id)
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value).toMatchObject({ outcome: 'stopped', work: { stopCode: 'THREAD_REPLIED', attempt: 0 } })
    expect(fake.posts).toHaveLength(1)
  })

  it('a write refused for another reason waits for a person', async () => {
    const id = await start()
    await works().read(holder, AI, id)
    fake.threads.delete(`T-${n}`)
    expect((await works().write(holder, AI, id, { input: { body: 'A' } })).value).toMatchObject({ outcome: 'refused', work: { state: 'needs_person' } })
  })

  it('a person may read and write their own work too (the same pinning)', async () => {
    const id = await start()
    await works().read(holder, HUMAN, id)
    expect((await works().write(holder, HUMAN, id, { input: { body: 'A' } })).value.outcome).toBe('drafted')
  })
})

describe('reading the events list', () => {
  const env = (id: string, over: Json = {}) => ({ id, version: 1, type: 'mail_arrived', occurred_at: '2026-12-01T09:00:00Z', data: { thread_ref: 'T-1', queue: 'cs' }, ...over })

  it('keeps the same envelopes once, moves the cursor after each saved page, skips what is not declared or malformed', async () => {
    db.prepare('DELETE FROM outside_events').run()
    db.prepare('DELETE FROM outside_poll_cursors').run()
    fake.events = [env('e1'), env('e2', { type: 'payment_failed' }), env('e3'), { id: 'bad' }, env('e4')]
    const r = await services.outsidePolls.run(owner, BUSINESS, 'events')
    expect(r.value).toMatchObject({ taken: 3, ignored: 1, malformed: 1, ended: 'end' })
    const cursor = () => (db.prepare('SELECT cursor FROM outside_poll_cursors WHERE company_id = ?').get(CO) as Json)?.cursor
    expect(cursor()).toBe('c_5')
    const kept = db.prepare('SELECT external_id, endpoint_id, plugin_id FROM outside_events WHERE company_id = ? ORDER BY external_id').all(CO) as Json[]
    expect(kept).toEqual([{ external_id: 'e1', endpoint_id: null, plugin_id: 'sample-inbox' }, { external_id: 'e3', endpoint_id: null, plugin_id: 'sample-inbox' }, { external_id: 'e4', endpoint_id: null, plugin_id: 'sample-inbox' }])
    // From the start again: the same events are duplicates (a webhook's too, same key).
    db.prepare('DELETE FROM outside_poll_cursors').run()
    expect((await services.outsidePolls.run(owner, BUSINESS, 'events')).value).toMatchObject({ taken: 0, duplicates: 3 })
    // Over the limit: the page is not finished, so the cursor stays where it was.
    db.prepare('DELETE FROM outside_events').run()
    db.prepare('DELETE FROM outside_poll_cursors').run()
    const at = new Date().toISOString()
    const add = db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, 'sample-inbox', '1.0.0', 'f', 'c', NULL, ?, 1, 'mail_arrived', ?, ?, '{}')`)
    for (let i = 0; i < 120; i++) add.run(`fill-${i}`, CO, `fill-${i}`, at, at)
    expect((await services.outsidePolls.run(owner, BUSINESS, 'events')).value).toMatchObject({ ended: 'over-limit', taken: 0 })
    expect(cursor()).toBeUndefined()
    db.prepare("DELETE FROM outside_events WHERE external_id LIKE 'fill-%'").run()
    await services.outsidePolls.run(owner, BUSINESS, 'events')
    // An expired cursor is told; the cursor stays.
    fake.expired = true
    expect((await services.outsidePolls.run(owner, BUSINESS, 'events')).value.ended).toBe('cursor-expired')
    expect(cursor()).toBe('c_5')
    // The failed run is kept (the route would say so: "the server clock reads the events list"); not for the tests after.
    expect((db.prepare('SELECT ended FROM outside_poll_runs WHERE company_id = ?').get(CO) as Json).ended).toBe('cursor-expired')
    db.prepare('DELETE FROM outside_poll_runs').run()
    // Owners and admins only.
    expect((await services.outsidePolls.run(holder, BUSINESS, 'events')).kind).toBe('forbidden')
    expect((await services.outsidePolls.run(owner, BUSINESS, 'nothing')).body.code).toBe('POLL_NOT_FOUND')
  })
})

describe('from an event to a work', () => {
  const event = (id: string, fields: Json, opts: { type?: string; at?: number } = {}) => {
    const at = new Date(Date.now() + (opts.at ?? 1000)).toISOString()
    const conn = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, 'sample-inbox', '1.0.0', 'f', ?, NULL, ?, 1, ?, ?, ?, ?)`)
      .run(id, CO, conn, id, opts.type ?? 'mail_arrived', at, at, JSON.stringify(fields))
  }
  const eventRow = (id: string) => db.prepare('SELECT state, routed_work_id FROM outside_events WHERE company_id = ? AND id = ?').get(CO, id) as Json
  const byEvent = () => db.prepare('SELECT * FROM outside_works WHERE company_id = ? AND event_id IS NOT NULL ORDER BY created_at, event_id').all(CO) as Json[]
  const countFor = (workId: string) => (db.prepare('SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND routed_work_id = ?').get(CO, workId) as Json).n as number

  it('only owners / admins set who is responsible, and only someone allowed the read', async () => {
    expect((await works().setRoute(holder, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })).kind).toBe('forbidden')
    expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-other', enabled: true })).body.code).toBe('RESPONSIBLE_NOT_ALLOWED')
    expect((await works().setRoute(owner, BUSINESS, 'nothing', { responsibleUserId: 'ow-holder', enabled: true })).body.code).toBe('WORK_KIND_NOT_FOUND')
    expect((await works().routes(owner)).value.routes).toMatchObject([
      { pluginId: BUSINESS, work: 'reply', startOn: ['mail_arrived'], problem: 'not-set' }, { work: 'follow_up', problem: 'not-set' },
    ])
  })

  it('an event of a start_on type becomes one work for the responsible member, with its routed mark, once', async () => {
    event('ev-before', { thread_ref: 'T-before' }, { at: -60_000 })
    const set = await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    expect(set.value.routes[0]).toMatchObject({ responsibleUserId: 'ow-holder', enabled: true, problem: null })
    // An event starts one work: a second kind on the same event is refused while this one is on.
    expect((await works().setRoute(owner, BUSINESS, 'follow_up', { responsibleUserId: 'ow-holder', enabled: true })).body.code).toBe('START_ON_TAKEN')
    event('ev-1', { thread_ref: 'T-r1' })
    event('ev-2', { thread_ref: 'T-r1' }, { at: 2000 })
    event('ev-3', { thread_ref: 'T-r2' }, { at: 3000 })
    event('ev-closed', { thread_ref: 'T-r1' }, { type: 'thread_closed', at: 4000 })
    event('ev-nosubject', { thread_ref: 'bad subject' }, { at: 5000 })
    vi.setSystemTime(Date.now() + 10_000)
    expect(await works().routeEvents(CO)).toBe(2)
    const made = byEvent()
    expect(made.map((w: Json) => [w.event_id, w.subject, w.responsible_user_id, w.state, w.created_by])).toEqual([['ev-1', 'T-r1', 'ow-holder', 'open', 'event'], ['ev-3', 'T-r2', 'ow-holder', 'open', 'event']])
    // The second event about the same open thread goes to that work; the others wait or are marked.
    expect(eventRow('ev-1')).toEqual({ state: 'routed', routed_work_id: made[0].id })
    expect(eventRow('ev-2')).toEqual({ state: 'routed', routed_work_id: made[0].id })
    expect(eventRow('ev-before').state).toBe('received')
    expect(eventRow('ev-closed').state).toBe('received')
    expect(eventRow('ev-nosubject').state).toBe('unroutable')
    // Once: another tick makes nothing more; an event starts a kind of work once (the database refuses a second).
    expect(await works().routeEvents(CO)).toBe(0)
    expect(() => db.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, created_at, created_by, updated_at, event_id)
      VALUES ('dup', ?, ?, 'reply', 'T-r1', 'ow-holder', 'c', 'x', 'event', 'x', 'ev-1')`).run(CO, BUSINESS)).toThrow(/UNIQUE/)
    // The responsible member sees theirs; another member nothing; owners / admins all.
    expect(works().list(holder, 'mine').value.works.filter((w: Json) => w.startedBy === 'event')).toHaveLength(2)
    expect(works().list(other, 'mine').value.works).toEqual([])
    expect(works().list(other, 'all').kind).toBe('forbidden')
    expect(works().list(owner, 'all').value.works.length).toBeGreaterThanOrEqual(2)
    // A person cannot start a second work by hand on a thread an event already opened one for: pointed to it.
    const dup = await works().create(holder, BUSINESS, { work: 'reply', subject: 'T-r2' })
    expect(dup.body).toMatchObject({ code: 'WORK_ALREADY_OPEN', workId: made[1].id })
    // The work it made is worked like any other: read, then one draft.
    thread('T-r1')
    await works().read(holder, AI, made[0].id)
    expect((await works().write(holder, AI, made[0].id, { input: { body: 'A' } })).value.outcome).toBe('drafted')
  })

  it('the route view says why the AI does not start: the company\'s 自動で進める off, or the member\'s own', async () => {
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    const problem = async () => (await works().routes(owner)).value.routes.find((r: Json) => r.work === 'reply')?.problem
    expect(await problem()).toBeNull()
    expect((await services.workSwitches.set(holder, { switch: 'autoRun', on: false })).ok).toBe(true)
    try {
      expect(await problem()).toBe('auto-run-member-off')
      // The routing never looks: the work still goes to its member.
      event('ev-own-off', { thread_ref: 'T-own-off' })
      vi.setSystemTime(Date.now() + 10_000)
      expect(await works().routeEvents(CO)).toBe(1)
      const real = services.taskSettings.settingsOf
      const spy = vi.spyOn(services.taskSettings, 'settingsOf').mockImplementation(id => ({ ...real(id), autoRun: { ...real(id).autoRun, enabled: false } }))
      try {
        expect(await problem()).toBe('auto-run-company-off')
      } finally {
        spy.mockRestore()
      }
    } finally {
      await services.workSwitches.set(holder, { switch: 'autoRun', on: true })
    }
    expect(await problem()).toBeNull()
  })

  it('turned off, or the responsible member no longer allowed: events wait and the route says why', async () => {
    expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })).value.routes[0].problem).toBe('off')
    event('ev-off', { thread_ref: 'T-off' })
    vi.setSystemTime(Date.now() + 10_000)
    expect(await works().routeEvents(CO)).toBe(0)
    expect(eventRow('ev-off').state).toBe('received')
    // Turned on again: only what comes from now on.
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    expect(await works().routeEvents(CO)).toBe(0)
    expect(eventRow('ev-off').state).toBe('received')
    const assignments = db.prepare('SELECT * FROM plugin_role_assignments WHERE company_id = ? AND plugin_id = ?').all(CO, BUSINESS) as Json[]
    db.prepare('DELETE FROM plugin_role_assignments WHERE company_id = ? AND plugin_id = ?').run(CO, BUSINESS)
    try {
      event('ev-norole', { thread_ref: 'T-norole' })
      vi.setSystemTime(Date.now() + 10_000)
      expect(await works().routeEvents(CO)).toBe(0)
      expect(eventRow('ev-norole').state).toBe('received')
      expect((await works().routes(owner)).value.routes[0].problem).toBe('responsible-not-allowed')
      // Turning it off needs nothing checked (its member may be gone); a member named while off is kept (a member now only).
    expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'nobody-here', enabled: false })).body.code).toBe('RESPONSIBLE_NOT_MEMBER')
      expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })).value.routes[0].problem).toBe('off')
      db.prepare("UPDATE outside_work_routes SET enabled = 1 WHERE company_id = ? AND plugin_id = ? AND work = 'reply'").run(CO, BUSINESS)
    } finally {
      for (const a of assignments) {
        const cols = Object.keys(a)
        db.prepare(`INSERT INTO plugin_role_assignments (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => a[c]))
      }
    }
    expect(await works().routeEvents(CO)).toBe(1)
    // A member whose AI may not read cannot be made responsible: their AI is who works it.
    const spy = vi.spyOn(services.pluginOperations.gate, 'mayRunAt').mockImplementation((_m, actor) => actor.kind !== 'ai')
    try {
      expect((await works().routes(owner)).value.routes[0].problem).toBe('responsible-not-allowed')
    } finally {
      spy.mockRestore()
    }
    // The route moves to another member: an event about a subject the old member's work holds starts a new work for the new one.
    const held = byEvent().find((w: Json) => w.state === 'open')!
    vi.spyOn(services.pluginOperations.gate, 'mayRunAt').mockReturnValue(true)
    try {
      await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-other', enabled: true })
      event('ev-moved', { thread_ref: held.subject })
      vi.setSystemTime(Date.now() + 10_000)
      expect(await works().routeEvents(CO)).toBe(1)
      expect(byEvent().find((w: Json) => w.event_id === 'ev-moved')).toMatchObject({ responsible_user_id: 'ow-other', subject: held.subject })
      await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    } finally {
      vi.restoreAllMocks()
    }
    // The business plugin stops running: its route stays listed, saying so.
    db.prepare('UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = ?').run(CO, BUSINESS)
    try {
      expect((await works().routes(owner)).value.routes).toMatchObject([{ pluginId: BUSINESS, work: 'reply', problem: 'plugin-not-running' }])
      // Turned off while the plugin does not run.
      expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })).value.routes[0].problem).toBe('off')
      db.prepare("UPDATE outside_work_routes SET enabled = 1 WHERE company_id = ? AND plugin_id = ? AND work = 'reply'").run(CO, BUSINESS)
    } finally {
      db.prepare('UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = ?').run(CO, BUSINESS)
    }
  })

  it('after a new connection, an event about the same id starts a new work, never joins the old account\'s', async () => {
    const old = byEvent().find((w: Json) => w.subject === 'T-r2' && w.state === 'open')!
    const was = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    db.prepare("UPDATE plugin_installs SET connection_id = 'conn-new' WHERE company_id = ? AND plugin_id = 'sample-inbox'").run(CO)
    try {
      event('ev-newconn', { thread_ref: 'T-r2' })
      vi.setSystemTime(Date.now() + 10_000)
      expect(await works().routeEvents(CO)).toBe(1)
      expect(eventRow('ev-newconn').routed_work_id).not.toBe(old.id)
      // The old account's work cannot be worked any more: an owner / admin closes it (its member cannot while it is open).
      expect((await works().close(holder, old.id)).body.code).toBe('WORK_NOT_STOPPED')
      expect((await works().close(owner, old.id)).value.state).toBe('closed')
    } finally {
      db.prepare("UPDATE plugin_installs SET connection_id = ? WHERE company_id = ? AND plugin_id = 'sample-inbox'").run(was, CO)
    }
  })

  it('a tick takes events in batches, and the next tick goes on past those already routed', async () => {
    for (let i = 0; i <= ROUTE_EVENTS_PER_TICK; i++) event(`ev-many-${String(i).padStart(3, '0')}`, { thread_ref: 'T-many' }, { at: 1000 + i })
    vi.setSystemTime(Date.now() + 10_000)
    expect(await works().routeEvents(CO)).toBe(1)
    expect(eventRow(`ev-many-${String(ROUTE_EVENTS_PER_TICK).padStart(3, '0')}`).state).toBe('received')
    expect(await works().routeEvents(CO)).toBe(0)
    expect(eventRow(`ev-many-${String(ROUTE_EVENTS_PER_TICK).padStart(3, '0')}`).state).toBe('routed')
  })

  it('the 30-day cleanup keeps an event whose work is unfinished; 「片付け」 closes a stopped work', async () => {
    const old = new Date(Date.now() - 31 * 24 * 3_600_000).toISOString()
    const open = byEvent().find((w: Json) => w.state === 'open')!
    db.prepare('UPDATE outside_events SET received_at = ? WHERE company_id = ? AND routed_work_id = ?').run(old, CO, open.id)
    db.prepare("UPDATE outside_events SET received_at = ? WHERE company_id = ? AND id = 'ev-before'").run(old, CO)
    services.webhooks.expire(CO)
    expect(countFor(open.id)).toBeGreaterThan(0)
    expect(eventRow('ev-before')).toBeUndefined()
    // 片付け: only a stopped work, by its responsible member or an owner / admin.
    expect((await works().close(holder, open.id)).body.code).toBe('WORK_NOT_STOPPED')
    for (const state of ['stopped', 'needs_person']) {
      db.prepare("UPDATE outside_works SET state = ?, stop_code = 'X' WHERE company_id = ? AND id = ?").run(state, CO, open.id)
      services.webhooks.expire(CO)
      expect(countFor(open.id)).toBeGreaterThan(0)
    }
    expect((await works().close(other, open.id)).body.code).toBe('WORK_NOT_FOUND')
    expect((await works().close(owner, open.id)).value).toMatchObject({ state: 'closed', closedBy: 'ow-owner', status: '人が片付けました' })
    services.webhooks.expire(CO)
    expect(countFor(open.id)).toBe(0)
  })
})

describe("the responsible member's PC runs an event's work", () => {
  let k = 0
  async function eventWork(subject: string): Promise<string> { return eventWorkOf('reply', subject) }
  /** One kind on at a time (an event starts one work): the other is turned off first. */
  async function eventWorkOf(kind: 'reply' | 'follow_up', subject: string): Promise<string> {
    await works().setRoute(owner, BUSINESS, kind === 'reply' ? 'follow_up' : 'reply', { responsibleUserId: 'ow-holder', enabled: false })
    await works().setRoute(owner, BUSINESS, kind, { responsibleUserId: 'ow-holder', enabled: true })
    const id = `ev-pc-${++k}`
    const at = new Date(Date.now() + 1000).toISOString()
    const conn = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, 'sample-inbox', '1.0.0', 'f', ?, NULL, ?, 1, 'mail_arrived', ?, ?, ?)`)
      .run(id, CO, conn, id, at, at, JSON.stringify({ thread_ref: subject }))
    vi.setSystemTime(Date.now() + 10_000)
    await works().routeEvents(CO)
    thread(subject)
    return (db.prepare('SELECT id FROM outside_works WHERE company_id = ? AND event_id = ?').get(CO, id) as Json).id as string
  }
  const claim = (member: Json, workId: string, device = 'device-pc-1') =>
    works().claim(member, { workId, deviceId: device, conversationId: `conv-${workId}` }, null)
  // A run's token carries the run's generation it was issued for (here: the run's current one).
  const runActor = (runId: string) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-run', runId, runGeneration: (db.prepare('SELECT generation FROM ai_runs WHERE id = ?').get(runId) as Json)?.generation ?? null })
  const turnIds = async (member: Json) => (await works().turns(member)).value.turns.map((t: Json) => t.id)
  const workRow = (id: string) => db.prepare('SELECT state, stop_code FROM outside_works WHERE company_id = ? AND id = ?').get(CO, id) as Json

  it('listed for its responsible member only, claimed once, and its run reads and drafts that work alone', async () => {
    const id = await eventWork('T-pc-a')
    const byHand = await start('T-pc-hand')
    expect(await turnIds(holder)).toContain(id)
    // A work a person started is the person's consultation's, never the PC's by itself.
    expect(await turnIds(holder)).not.toContain(byHand)
    expect(await turnIds(other)).toEqual([])
    expect((await claim(other, id)).body.code).toBe('WORK_NOT_FOUND')
    expect((await claim(holder, byHand)).body.code).toBe('WORK_NOT_FOUND')
    const claimed = await claim(holder, id)
    expect(claimed.ok, JSON.stringify(claimed)).toBe(true)
    // The claim answers the write's inputs the app builds the AI's tool from (never the two the server fills).
    expect(claimed.value.write.inputs.map((i: Json) => i.name)).toEqual(['body', 'reply_kind', 'confidence', 'is_spam'])
    const runId = claimed.value.run.id
    // Held: not listed again, and another PC cannot take it.
    expect(await turnIds(holder)).not.toContain(id)
    expect((await claim(holder, id, 'device-pc-2')).body.code).toBe('RUN_CLAIMED')
    // The run's token reaches the turn start's reads and this work's read / write only.
    expect(services.aiRuns.routeRefusal(holder, runId, 'GET /types', {}, null)).toBeNull()
    expect(services.aiRuns.routeRefusal(holder, runId, 'POST /outside-works/:workId/read', { workId: id }, null)).toBeNull()
    expect(services.aiRuns.routeRefusal(holder, runId, 'POST /outside-works/:workId/read', { workId: byHand }, null)?.body.code).toBe('NOT_IN_STEP')
    expect(services.aiRuns.routeRefusal(holder, runId, 'POST /item', {}, null)?.body.code).toBe('NOT_IN_STEP')
    expect(services.aiRuns.routeRefusal(holder, runId, 'POST /plugins/:pluginId/calls/:call', { pluginId: BUSINESS, call: 'read_thread' }, null)?.body.code).toBe('NOT_IN_STEP')
    // Its run reads and drafts; the same run on another work is refused by the calls' gate.
    expect((await works().read(holder, runActor(runId), byHand)).body.code).toBe('NOT_IN_STEP')
    expect((await works().read(holder, runActor(runId), id)).ok).toBe(true)
    expect((await works().write(holder, runActor(runId), id, { input: { body: 'A' } })).value.outcome).toBe('drafted')
    const done = services.aiRuns.finish(holder, runId, { generation: claimed.value.run.generation, outcome: 'done' })
    expect(done.ok, JSON.stringify(done)).toBe(true)
    expect(workRow(id)).toMatchObject({ state: 'drafted' })
    // The run-level 「もう一度」 / reconcile are not the work's.
    expect(services.aiRuns.retry(holder, runId).body.code).toBe('RUN_NOT_FOUND')
  })

  it('a run that ends with nothing drafted hands the work to a person; it is never run again by itself', async () => {
    const id = await eventWork('T-pc-b')
    const claimed = await claim(holder, id)
    services.aiRuns.finish(holder, claimed.value.run.id, { generation: 1, outcome: 'done' })
    expect(workRow(id)).toEqual({ state: 'needs_person', stop_code: 'AI_LEFT_IT' })
    expect(await turnIds(holder)).not.toContain(id)
    expect((await claim(holder, id)).body.code).toBe('WORK_NOT_OPEN')
    // A temporary failure waits and comes back, the work still open.
    const id2 = await eventWork('T-pc-c')
    const c2 = await claim(holder, id2)
    services.aiRuns.finish(holder, c2.value.run.id, { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'UNFINISHED' } })
    expect(workRow(id2).state).toBe('open')
    expect(await turnIds(holder)).not.toContain(id2)
    vi.setSystemTime(Date.now() + 6 * 60_000)
    expect(await turnIds(holder)).toContain(id2)
    // Sent to a person: the work too.
    const c3 = await claim(holder, id2)
    services.aiRuns.finish(holder, c3.value.run.id, { generation: c3.value.run.generation, outcome: 'failed', failure: { class: 'bad-input', code: 'X' } })
    expect(workRow(id2)).toEqual({ state: 'needs_person', stop_code: 'AI_RUN_STOPPED' })
  })

  it("its run is pinned to the plugin's procedure at the first claim; a claim again keeps it, and refuses once it is not the installed version", async () => {
    const id = await eventWork('T-pc-proc')
    const first = await claim(holder, id)
    expect(first.ok, JSON.stringify(first)).toBe(true)
    const fp = (db.prepare("SELECT fingerprint FROM plugin_installs WHERE company_id = ? AND plugin_id = ?").get(CO, BUSINESS) as Json).fingerprint
    expect(first.value.run.procedure.pin).toEqual({ source: 'plugin', pluginId: BUSINESS, version: '1.0.0', fingerprint: fp })
    expect(first.value.procedureFile).toBe('steps/reply.md')
    // The PC closed: the same run is claimed again on another PC, with the same pin.
    vi.setSystemTime(Date.now() + 6 * 60_000)
    const again = await claim(holder, id, 'device-pc-2')
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect(again.value.run.id).toBe(first.value.run.id)
    expect(again.value.run.procedure.pin).toEqual(first.value.run.procedure.pin)
    // Pinned to a version that is no longer the installed one: never run on another version — a person looks instead.
    const stored = JSON.parse((db.prepare('SELECT procedure FROM ai_runs WHERE company_id = ? AND id = ?').get(CO, first.value.run.id) as Json).procedure)
    db.prepare('UPDATE ai_runs SET procedure = ? WHERE company_id = ? AND id = ?')
      .run(JSON.stringify({ ...stored, pin: { ...stored.pin, version: '0.9.0' } }), CO, first.value.run.id)
    vi.setSystemTime(Date.now() + 6 * 60_000)
    expect((await claim(holder, id, 'device-pc-3')).body.code).toBe('PROCEDURE_UNAVAILABLE')
    // A kind with no procedure: no pin, no file.
    const plain = await eventWorkOf('follow_up', 'T-pc-plain')
    const c = await claim(holder, plain)
    expect(c.ok, JSON.stringify(c)).toBe(true)
    expect(c.value.run.procedure.pin).toBeUndefined()
    expect(c.value.procedureFile).toBeUndefined()
    // A run first claimed with a procedure, its kind declaring none now (an upgrade took it away): refused, never run
    // with the fixed lines only. A run first claimed on another version without one: refused the same.
    const setStored = (runId: string, change: (p: Json) => Json) => {
      const p = JSON.parse((db.prepare('SELECT procedure FROM ai_runs WHERE company_id = ? AND id = ?').get(CO, runId) as Json).procedure)
      db.prepare('UPDATE ai_runs SET procedure = ? WHERE company_id = ? AND id = ?').run(JSON.stringify(change(p)), CO, runId)
    }
    setStored(c.value.run.id, p => ({ ...p, pin: { ...first.value.run.procedure.pin, version: '0.9.0' } }))
    vi.setSystemTime(Date.now() + 6 * 60_000)
    expect((await claim(holder, plain, 'device-pc-2')).body.code).toBe('PROCEDURE_UNAVAILABLE')
    setStored(c.value.run.id, p => ({ ...p, pin: undefined, plugins: p.plugins.map((x: Json) => (x.id === BUSINESS ? { ...x, version: '0.9.0' } : x)) }))
    expect((await claim(holder, plain, 'device-pc-2')).body.code).toBe('PROCEDURE_UNAVAILABLE')
    setStored(c.value.run.id, p => ({ ...p, plugins: p.plugins.map((x: Json) => (x.id === BUSINESS ? { ...x, version: '1.0.0' } : x)) }))
    expect((await claim(holder, plain, 'device-pc-2')).ok).toBe(true)
  })

  it("a draft that does not come within 30 minutes of the work's making: the work goes to a person — swept, claimed, written or held", async () => {
    const MIN = 60_000
    const state = (id: string) => workRow(id)
    // Swept: untouched at 29 minutes, a person's at 31 (with its words); a drafted work and a person's own work never.
    const a = await eventWork('T-wait-a')
    const drafted = await eventWork('T-wait-drafted')
    db.prepare("UPDATE outside_works SET state = 'drafted' WHERE company_id = ? AND id = ?").run(CO, drafted)
    const byHand = await start('T-wait-hand')
    const made = Date.now()
    vi.setSystemTime(made + 29 * MIN)
    await works().routeEvents(CO)
    expect(state(a)).toMatchObject({ state: 'open' })
    vi.setSystemTime(made + 31 * MIN)
    await works().routeEvents(CO)
    expect(state(a)).toEqual({ state: 'needs_person', stop_code: 'DRAFT_WAIT_OVER' })
    expect(works().list(holder, 'mine').value.works.find((w: Json) => w.id === a).status).toMatch(/30分のうちに下書きができなかった/)
    expect(state(drafted)).toMatchObject({ state: 'drafted' })
    expect(state(byHand)).toMatchObject({ state: 'open' })
    // A person's own work has no wait: they read and write it whenever.
    expect((await works().read(holder, AI, byHand)).ok).toBe(true)
    expect((await works().write(holder, AI, byHand, { input: { body: 'あとで' } })).value?.outcome).toBe('drafted')

    // Claimed after it (the sweep has not run yet): refused, and the work is a person's.
    const b = await eventWork('T-wait-b')
    vi.setSystemTime(Date.now() + 31 * MIN)
    expect((await claim(holder, b)).body.code).toBe('WORK_DRAFT_WAIT_OVER')
    expect(state(b)).toMatchObject({ state: 'needs_person', stop_code: 'DRAFT_WAIT_OVER' })

    // Held by a run claimed late (20 minutes in): at 31 minutes a new draft is not sent, nothing reaches the service.
    const c = await eventWork('T-wait-c')
    vi.setSystemTime(Date.now() + 20 * MIN)
    const held = await claim(holder, c)
    expect(held.ok, JSON.stringify(held)).toBe(true)
    expect((await works().read(holder, runActor(held.value.run.id), c)).ok).toBe(true)
    // The app renews its hold every few minutes, as it does.
    for (const step of [4, 4, 3]) {
      vi.setSystemTime(Date.now() + step * MIN)
      if (step !== 3) expect(services.aiRuns.renew(holder, held.value.run.id, { generation: held.value.run.generation }).ok).toBe(true)
    }
    const posts = fake.posts.length
    expect((await works().write(holder, runActor(held.value.run.id), c, { input: { body: 'おそい' } })).body.code).toBe('WORK_DRAFT_WAIT_OVER')
    expect(fake.posts).toHaveLength(posts)
    expect(state(c)).toMatchObject({ state: 'needs_person', stop_code: 'DRAFT_WAIT_OVER' })
    // Its run's renew is refused now: the app stops its AI.
    expect(services.aiRuns.renew(holder, held.value.run.id, { generation: held.value.run.generation }).body.code).toBe('WORK_NOT_OPEN')
  })

  it('a draft left being sent by a stopped server, past the wait: looked up by its key, never sent again; a run ending meanwhile leaves it', async () => {
    const MIN = 60_000
    const pendingWrite = (id: string, subject: string) => db.prepare(`INSERT INTO outside_work_writes (id, company_id, work_id, attempt, version, body_hash, state, created_at)
      VALUES (?, ?, ?, 0, 'v1', 'h', 'pending', ?)`).run(keyOf(id, 'v1', 0), CO, id, new Date().toISOString()) && subject
    const applied = await eventWork('T-pend-a')
    const unknown = await eventWork('T-pend-u')
    pendingWrite(applied, 'T-pend-a')
    pendingWrite(unknown, 'T-pend-u')
    fake.drafts.set(keyOf(applied, 'v1', 0), { hash: 'x', ref: 'D-9' })
    // A run of a work with a write being sent ends: the work is left for that write to settle.
    const held = await claim(holder, unknown)
    expect(held.ok, JSON.stringify(held)).toBe(true)
    expect(services.aiRuns.finish(holder, held.value.run.id, { generation: held.value.run.generation, outcome: 'done' }).ok).toBe(true)
    expect(workRow(unknown)).toMatchObject({ state: 'open' })
    // Before the wait: nothing looked up.
    await works().routeEvents(CO)
    expect([workRow(applied).state, workRow(unknown).state]).toEqual(['open', 'open'])
    vi.setSystemTime(Date.now() + 31 * MIN)
    // A claim past the wait is refused, but the work whose draft is being sent stays for that write to settle.
    expect((await claim(holder, applied, 'device-pc-9')).body.code).toBe('WORK_DRAFT_WAIT_OVER')
    expect(workRow(applied)).toMatchObject({ state: 'open' })
    const posts = fake.posts.length
    await works().routeEvents(CO)
    expect(workRow(applied)).toMatchObject({ state: 'drafted' })
    expect(workRow(unknown)).toEqual({ state: 'needs_person', stop_code: 'unknown-result' })
    expect(fake.posts).toHaveLength(posts)
    // Sent on an account the connector is no longer connected to: never asked on the new one, a person looks.
    const like = db.prepare('SELECT * FROM outside_works WHERE company_id = ? AND id = ?').get(CO, applied) as Json
    const moved = 'ow-old-account'
    const row = { ...like, id: moved, subject: 'T-pend-m', connection_id: 'an-old-connection', state: 'open', stop_code: null, event_id: null, created_at: new Date().toISOString() }
    db.prepare(`INSERT INTO outside_works (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row))
    // Made by an event (the wait applies): its event id is set apart from the other works'.
    db.prepare("UPDATE outside_works SET event_id = 'ev-old-account' WHERE company_id = ? AND id = ?").run(CO, moved)
    pendingWrite(moved, 'T-pend-m')
    fake.drafts.set(keyOf(moved, 'v1', 0), { hash: 'x', ref: 'D-10' })
    vi.setSystemTime(Date.now() + 31 * MIN)
    await works().routeEvents(CO)
    expect(workRow(moved)).toEqual({ state: 'needs_person', stop_code: 'unknown-result' })
    expect((db.prepare('SELECT state, code FROM outside_work_writes WHERE company_id = ? AND work_id = ?').get(CO, moved) as Json)).toEqual({ state: 'unknown', code: 'connection-changed' })
  })

  it('a work closed by a person while its run holds it: the renew is refused (the app stops its AI) and nothing more goes through', async () => {
    const id = await eventWork('T-pc-d')
    const claimed = await claim(holder, id)
    const runId = claimed.value.run.id
    db.prepare("UPDATE outside_works SET state = 'needs_person', stop_code = 'X' WHERE company_id = ? AND id = ?").run(CO, id)
    expect((await works().close(holder, id)).ok).toBe(true)
    expect(services.aiRuns.renew(holder, runId, { generation: 1 }).body.code).toBe('WORK_NOT_OPEN')
    expect((await works().read(holder, runActor(runId), id)).body.code).toBe('WORK_NOT_OPEN')
    // The PC closed (lease over) leaves an open work listed again, visible as open.
    const id2 = await eventWork('T-pc-e')
    const held = await claim(holder, id2)
    expect(await turnIds(holder)).not.toContain(id2)
    vi.setSystemTime(Date.now() + 10 * 60_000)
    expect(await turnIds(holder)).toContain(id2)
    // Its lease run out: the run reaches the connector no more (another PC may claim it now).
    expect((await works().read(holder, runActor(held.value.run.id), id2)).body.code).toBe('NOT_IN_STEP')
    expect(works().list(holder, 'mine').value.works.find((w: Json) => w.id === id2)).toMatchObject({ state: 'open' })
  })
})

describe("an outside work's limits: the day's cap and the run's time", () => {
  let k = 0
  const conn = () => (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
  const event = (subject: string) => {
    const id = `ev-cap-${++k}`
    const at = new Date(Date.now() + 1000).toISOString()
    db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, 'sample-inbox', '1.0.0', 'f', ?, NULL, ?, 1, 'mail_arrived', ?, ?, ?)`)
      .run(id, CO, conn(), id, at, at, JSON.stringify({ thread_ref: subject }))
    return id
  }
  const state = (id: string) => (db.prepare('SELECT state FROM outside_events WHERE company_id = ? AND id = ?').get(CO, id) as Json).state
  const routeView = async () => (await works().routes(owner)).value.routes.find((r: Json) => r.work === 'reply')

  it('over the day\'s cap the events wait, in order and visibly; a bigger cap lets them in; only owners / admins change it', async () => {
    const already = (await routeView()).madeToday as number
    // A work a person starts by hand is not an event's: it never counts toward the cap.
    await start('T-cap-person')
    expect((await routeView()).madeToday).toBe(already)
    expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true, dailyCap: 0 })).body.code).toBe('DAILY_CAP_INVALID')
    expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true, dailyCap: 1001 })).body.code).toBe('DAILY_CAP_INVALID')
    expect((await works().setRoute(holder, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true, dailyCap: 9 })).kind).toBe('forbidden')
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true, dailyCap: already + 1 })
    const a = event('T-cap-a'); const b = event('T-cap-b'); const c = event('T-cap-c')
    vi.setSystemTime(Date.now() + 10_000)
    expect(await works().routeEvents(CO)).toBe(1)
    expect([state(a), state(b), state(c)]).toEqual(['routed', 'received', 'received'])
    expect(await routeView()).toMatchObject({ dailyCap: already + 1, madeToday: already + 1, waiting: 2, problem: 'daily-cap-reached' })
    expect(await works().routeEvents(CO)).toBe(0)
    // Waiting is never dropped: the 30-day cleanup keeps an event still waiting for an enabled route.
    const enabledAt = (db.prepare("SELECT enabled_at FROM outside_work_routes WHERE company_id = ? AND work = 'reply'").get(CO) as Json).enabled_at
    db.prepare("UPDATE outside_work_routes SET enabled_at = ? WHERE company_id = ? AND work = 'reply'").run(new Date(Date.now() - 60 * 86_400_000).toISOString(), CO)
    const receivedC = (db.prepare('SELECT received_at FROM outside_events WHERE company_id = ? AND id = ?').get(CO, c) as Json).received_at
    db.prepare('UPDATE outside_events SET received_at = ? WHERE company_id = ? AND id = ?').run(new Date(Date.now() - 31 * 86_400_000).toISOString(), CO, c)
    services.webhooks.expire(CO)
    expect(state(c)).toBe('received')
    db.prepare('UPDATE outside_events SET received_at = ? WHERE company_id = ? AND id = ?').run(receivedC, CO, c)
    db.prepare("UPDATE outside_work_routes SET enabled_at = ? WHERE company_id = ? AND work = 'reply'").run(enabledAt, CO)
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true, dailyCap: already + 5 })
    expect(await works().routeEvents(CO)).toBe(2)
    expect([state(b), state(c)]).toEqual(['routed', 'routed'])
    expect(await routeView()).toMatchObject({ waiting: 0, problem: null })
  })

  it('a run is a hard 15 minutes from its first claim: calls and the renew refused, the work goes to a person (the clock too)', async () => {
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true, dailyCap: 1000 })
    const ev = event('T-time-a')
    vi.setSystemTime(Date.now() + 10_000)
    await works().routeEvents(CO)
    thread('T-time-a')
    const id = (db.prepare('SELECT id FROM outside_works WHERE company_id = ? AND event_id = ?').get(CO, ev) as Json).id
    const claimed = await services.aiRuns.claimOutsideWork(holder, { workId: id, deviceId: 'device-time-1', conversationId: 'conv-time' }, null)
    const runId = claimed.value.run.id
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 4 * 60_000)
      expect(services.aiRuns.renew(holder, runId, { generation: 1 }).ok).toBe(true)
    }
    vi.setSystemTime(Date.now() + 4 * 60_000)
    expect(services.aiRuns.routeRefusal(holder, runId, 'POST /outside-works/:workId/read', { workId: id }, null)?.body.code).toBe('NOT_IN_STEP')
    expect(services.aiRuns.renew(holder, runId, { generation: 1 }).body.code).toBe('WORK_TIME_LIMIT')
    const row = db.prepare('SELECT state, stop_code FROM outside_works WHERE company_id = ? AND id = ?').get(CO, id) as Json
    expect(row).toEqual({ state: 'needs_person', stop_code: 'TIME_LIMIT' })
    expect(works().list(holder, 'mine').value.works.find((w: Json) => w.id === id).status).toMatch(/15分/)
    // A run left past its time with nobody renewing it: the clock hands the work to a person.
    const ev2 = event('T-time-b')
    vi.setSystemTime(Date.now() + 10_000)
    await works().routeEvents(CO)
    const id2 = (db.prepare('SELECT id FROM outside_works WHERE company_id = ? AND event_id = ?').get(CO, ev2) as Json).id
    await services.aiRuns.claimOutsideWork(holder, { workId: id2, deviceId: 'device-time-1', conversationId: 'conv-time-2' }, null)
    vi.setSystemTime(Date.now() + 16 * 60_000)
    await works().routeEvents(CO)
    expect(db.prepare('SELECT state, stop_code FROM outside_works WHERE company_id = ? AND id = ?').get(CO, id2)).toEqual({ state: 'needs_person', stop_code: 'TIME_LIMIT' })
    // Claimed again past its time (another PC, before the clock looked): refused, and the work goes to a person.
    const ev3 = event('T-time-c')
    vi.setSystemTime(Date.now() + 10_000)
    await works().routeEvents(CO)
    const id3 = (db.prepare('SELECT id FROM outside_works WHERE company_id = ? AND event_id = ?').get(CO, ev3) as Json).id
    await services.aiRuns.claimOutsideWork(holder, { workId: id3, deviceId: 'device-time-1', conversationId: 'conv-time-3' }, null)
    vi.setSystemTime(Date.now() + 16 * 60_000)
    expect((await services.aiRuns.claimOutsideWork(holder, { workId: id3, deviceId: 'device-time-2', conversationId: 'conv-time-4' }, null)).body.code).toBe('WORK_TIME_LIMIT')
    expect(db.prepare('SELECT state, stop_code FROM outside_works WHERE company_id = ? AND id = ?').get(CO, id3)).toEqual({ state: 'needs_person', stop_code: 'TIME_LIMIT' })
  })
})

describe('the server clock reads the events list', () => {
  const env = (id: string) => ({ id, version: 1, type: 'mail_arrived', occurred_at: new Date(Date.now() + 60_000).toISOString(), data: { thread_ref: `T-clock-${id}` } })
  const kept = () => (db.prepare("SELECT COUNT(*) AS n FROM outside_events WHERE company_id = ? AND external_id LIKE 'clk-%'").get(CO) as Json).n
  const problem = async () => (await works().routes(owner)).value.routes.find((r: Json) => r.work === 'reply')?.problem

  it('reads a due poll a few pages a tick, never again before its every; a failure shows on the route until a run ends well; nothing without a kind on', async () => {
    for (const t of ['outside_events', 'outside_poll_cursors', 'outside_poll_runs']) db.prepare(`DELETE FROM ${t}`).run()
    await works().setRoute(owner, BUSINESS, 'follow_up', { responsibleUserId: 'ow-holder', enabled: false })
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })
    expect(await services.outsidePolls.runDue(CO)).toBe(0)
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    fake.events = Array.from({ length: 8 }, (_, i) => env(`clk-${i}`))
    expect(await services.outsidePolls.runDue(CO)).toBe(1)
    // A few pages a tick (the fake answers 2 a page): the rest next time.
    expect(kept()).toBe(2 * CLOCK_POLL_PAGES)
    // Not due again before the poll's `every` (15 minutes), whatever the run's end.
    expect(await services.outsidePolls.runDue(CO)).toBe(0)
    vi.setSystemTime(Date.now() + 14 * 60_000)
    expect(await services.outsidePolls.runDue(CO)).toBe(0)
    vi.setSystemTime(Date.now() + 61_000)
    expect(await services.outsidePolls.runDue(CO)).toBe(1)
    expect(kept()).toBe(8)
    expect(await problem()).toBeNull()
    // The service refuses (an expired cursor): told on the route, tried again at the next `every`, nothing reset.
    fake.expired = true
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000)
    expect(await services.outsidePolls.runDue(CO)).toBe(1)
    expect(await problem()).toBe('poll-failed')
    fake.expired = false
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000)
    expect(await services.outsidePolls.runDue(CO)).toBe(1)
    expect(await problem()).toBeNull()
    // An admin's run counts as the last run too.
    expect((await services.outsidePolls.run(owner, BUSINESS, 'events')).ok).toBe(true)
    vi.setSystemTime(Date.now() + 60_000)
    expect(await services.outsidePolls.runDue(CO)).toBe(0)
    // Thrown half-way (here: the plugin check before a page): recorded as a failed run, shown, the error goes on.
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000)
    const realActive = services.plugins.active
    const spy = vi.spyOn(services.plugins, 'active')
      .mockImplementationOnce((...a: Parameters<typeof realActive>) => realActive.apply(services.plugins, a))
      .mockImplementationOnce(async () => { throw new Error('store went away') })
    await expect(services.outsidePolls.runDue(CO)).rejects.toThrow('store went away')
    spy.mockRestore()
    expect(await problem()).toBe('poll-failed')
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000)
    expect(await services.outsidePolls.runDue(CO)).toBe(1)
    expect(await problem()).toBeNull()
    // Two at once (a slow tick and the next): one reads, the other does nothing.
    vi.setSystemTime(Date.now() + 15 * 60_000 + 1000)
    const both = await Promise.all([services.outsidePolls.runDue(CO), services.outsidePolls.runDue(CO)])
    expect(both.sort()).toEqual([0, 1])
  })

  it("途中から: an event that happened before the kind was turned on never starts a work, however late it comes in", async () => {
    db.prepare('DELETE FROM outside_events').run()
    await works().setRoute(owner, BUSINESS, 'follow_up', { responsibleUserId: 'ow-holder', enabled: false })
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })
    const conn = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    const add = (id: string, occurred: number, received: number) => db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint,
      connection_id, endpoint_id, external_id, envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, 'sample-inbox', '1.0.0', 'f', ?, NULL, ?, 1, 'mail_arrived', ?, ?, ?)`)
      .run(id, CO, conn, id, new Date(occurred).toISOString(), new Date(received).toISOString(), JSON.stringify({ thread_ref: `T-${id}` }))
    const on = Date.now()
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    // Received before it was turned on: never looked at (as before).
    add('mid-early', on - 3_600_000, on - 60_000)
    // Received after (a poll's later page), but it happened outside before: set aside.
    add('mid-old', on - 3_600_000, on + 5_000)
    // Happened after it was turned on: a work.
    add('mid-new', on + 1_000, on + 5_000)
    vi.setSystemTime(on + 10_000)
    await works().routeEvents(CO)
    const state = (id: string) => (db.prepare('SELECT state FROM outside_events WHERE company_id = ? AND id = ?').get(CO, id) as Json).state
    expect([state('mid-early'), state('mid-old'), state('mid-new')]).toEqual(['received', 'before-start', 'routed'])
    expect((db.prepare("SELECT COUNT(*) AS n FROM outside_works WHERE company_id = ? AND subject IN ('T-mid-old', 'T-mid-early')").get(CO) as Json).n).toBe(0)
    // Turned off and on again: what happened while it was off is set aside the same way.
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })
    const off = Date.now()
    vi.setSystemTime(off + 60_000)
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    add('mid-while-off', off + 30_000, off + 70_000)
    vi.setSystemTime(off + 80_000)
    await works().routeEvents(CO)
    expect(state('mid-while-off')).toBe('before-start')
    // Turned off and on while the routing waited for the plugin: that tick leaves the kind alone (its time to start
    // from is no longer the one it read), so nothing that happened before the new time becomes a work.
    const t = Date.now()
    add('mid-race', t + 1_000, t + 2_000)
    vi.setSystemTime(t + 3_000)
    const realActive = services.plugins.active
    const spy = vi.spyOn(services.plugins, 'active').mockImplementationOnce(async (...a: Parameters<typeof realActive>) => {
      await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: false })
      vi.setSystemTime(t + 10_000)
      await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
      return realActive.apply(services.plugins, a)
    })
    await works().routeEvents(CO)
    spy.mockRestore()
    expect(state('mid-race')).toBe('received')
    // The next tick: received before the new time, so never looked at (as `mid-early`); no work either way.
    await works().routeEvents(CO)
    expect(state('mid-race')).toBe('received')
    expect((db.prepare("SELECT COUNT(*) AS n FROM outside_works WHERE company_id = ? AND subject = 'T-mid-race'").get(CO) as Json).n).toBe(0)
  })
})

describe('the outcome counts', () => {
  it('counts the event-started works made each company day as they stand now, per kind; never a person; owners / admins only', async () => {
    db.prepare('DELETE FROM outside_work_writes').run()
    db.prepare('DELETE FROM outside_works').run()
    const conn = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    let k = 0
    const work = (state: string, stopCode: string | null, createdAt: number, opts: { event?: boolean; claimed?: boolean; kind?: string } = {}) => {
      const id = `ow-count-${++k}`
      db.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state, stop_code, seen_version, attempt,
        created_at, created_by, updated_at, event_id, closed_by, closed_at) VALUES (?, ?, ?, ?, ?, 'ow-holder', ?, ?, ?, NULL, 0, ?, ?, ?, ?, NULL, NULL)`)
        .run(id, CO, BUSINESS, opts.kind ?? 'reply', `T-count-${k}`, conn, state, stopCode, new Date(createdAt).toISOString(), opts.event === false ? 'person' : 'event',
          new Date(createdAt).toISOString(), opts.event === false ? null : `ev-count-${k}`)
      if (opts.claimed) {
        db.prepare(`INSERT INTO ai_runs (id, company_id, record_id, subject_kind, step, user_id, state, generation, attempts, created_at, updated_at, closed_at)
          VALUES (?, ?, ?, 'outside-work', 'outside-work', 'ow-holder', 'done', 1, 0, ?, ?, ?)`).run(`run-count-${k}`, CO, id, new Date(createdAt).toISOString(), new Date(createdAt).toISOString(), new Date(createdAt).toISOString())
      }
      return id
    }
    // Company days in Japan time: 2026-12-10 and 2026-12-11.
    vi.setSystemTime(Date.UTC(2026, 11, 11, 3, 0, 0))
    const dayBefore = Date.UTC(2026, 11, 10, 1, 0, 0)
    const today = Date.UTC(2026, 11, 11, 1, 0, 0)
    work('drafted', null, dayBefore, { claimed: true })
    work('needs_person', 'DRAFT_WAIT_OVER', dayBefore)
    work('needs_person', 'DRAFT_WAIT_OVER', dayBefore, { claimed: true })
    work('closed', 'THREAD_REPLIED', today)
    work('closed', null, today)
    work('open', null, today)
    work('needs_person', 'INVALID_INPUT', today, { claimed: true, kind: 'follow_up' })
    // A person's own work is not one that came from outside: not counted.
    work('drafted', null, today, { event: false })
    // Before the window: not counted.
    work('drafted', null, Date.UTC(2026, 10, 20, 1, 0, 0))

    const r = await services.outsideWorkCounts.counts(owner, '2')
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.days).toEqual(['2026-12-10', '2026-12-11'])
    const reply = r.value.kinds.find((x: Json) => x.work === 'reply')
    expect(reply.label).toBe('返事の下書き')
    expect(reply.total).toEqual({
      done: { drafted: 1 }, to_person: { not_taken: 1, no_draft_in_time: 1, no_reason: 1 }, stopped: { handled_outside: 1 }, waiting: { open: 1 },
    })
    expect(reply.byDay['2026-12-10']).toEqual({ done: { drafted: 1 }, to_person: { not_taken: 1, no_draft_in_time: 1 } })
    expect(r.value.kinds.find((x: Json) => x.work === 'follow_up').total).toEqual({ to_person: { refused: 1 } })
    // 「片付け」 keeps the state it closed from: a stop stays a stop even once the declaration is no longer known.
    const stoppedThen = work('stopped', 'THREAD_CLOSED', today, { claimed: true })
    expect((await works().close(owner, stoppedThen)).ok).toBe(true)
    expect((db.prepare('SELECT closed_from FROM outside_works WHERE company_id = ? AND id = ?').get(CO, stoppedThen) as Json).closed_from).toBe('stopped')
    const after = await services.outsideWorkCounts.counts(owner, '2')
    expect(after.value.kinds.find((x: Json) => x.work === 'reply').total.stopped).toEqual({ handled_outside: 2 })
    // Nothing about a person or a subject in the answer.
    expect(JSON.stringify(r.value)).not.toMatch(/ow-holder|T-count/)
    // Owners / admins only; days a whole number 1–31.
    expect((await services.outsideWorkCounts.counts(holder, '2')).kind).toBe('forbidden')
    for (const bad of ['0', '32', '1.5', 'x', '-1']) expect((await services.outsideWorkCounts.counts(owner, bad)).kind).toBe('bad-request')
    expect((await services.outsideWorkCounts.counts(owner, undefined)).value.days).toHaveLength(14)
  })
})

describe('the handover: an ordered list, the next one may take an untaken work after a wait', () => {
  const B = { companyId: CO, userId: 'ow-b', role: 'member' }
  const C = { companyId: CO, userId: 'ow-c', role: 'member' }
  const MIN = 60_000
  let k = 0
  beforeAll(async () => {
    for (const u of ['ow-b', 'ow-c']) db.prepare('INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, 'member', ts(), ts())
    expect((await services.pluginRoles.assign(owner, BUSINESS, 'support', { userIds: ['ow-holder', 'ow-b', 'ow-c'] })).ok).toBe(true)
  })
  const route = (over: Json = {}) => works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', backupUserIds: ['ow-b', 'ow-c'], handoverMinutes: 5, enabled: true, ...over })
  async function listed(subject: string): Promise<string> {
    await works().setRoute(owner, BUSINESS, 'follow_up', { responsibleUserId: 'ow-holder', enabled: false })
    expect((await route()).ok).toBe(true)
    const id = `ev-ho-${++k}`
    const at = new Date(Date.now() + 1000).toISOString()
    const conn = (db.prepare("SELECT connection_id FROM plugin_installs WHERE company_id = ? AND plugin_id = 'sample-inbox'").get(CO) as Json).connection_id
    db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields) VALUES (?, ?, 'sample-inbox', '1.0.0', 'f', ?, NULL, ?, 1, 'mail_arrived', ?, ?, ?)`)
      .run(id, CO, conn, id, at, at, JSON.stringify({ thread_ref: subject }))
    vi.setSystemTime(Date.now() + 10_000)
    await works().routeEvents(CO)
    thread(subject)
    // The work the event went to (a new one, or the open one it joined).
    return (db.prepare('SELECT routed_work_id FROM outside_events WHERE company_id = ? AND id = ?').get(CO, id) as Json).routed_work_id as string
  }
  const claim = (member: Json, workId: string, device = `dev-${member.userId}`) => works().claim(member, { workId, deviceId: device, conversationId: `conv-${member.userId}-${workId}` }, null)
  const turnIds = async (member: Json) => (await works().turns(member)).value.turns.map((t: Json) => t.id)
  const row = (id: string) => db.prepare('SELECT responsible_user_id AS who, taken_rank AS rank, taken_at AS at, state, stop_code FROM outside_works WHERE company_id = ? AND id = ?').get(CO, id) as Json
  // A run's token carries the run's generation it was issued for (here: the run's current one).
  const runActor = (runId: string) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-run', runId, runGeneration: (db.prepare('SELECT generation FROM ai_runs WHERE id = ?').get(runId) as Json)?.generation ?? null })

  it('the route keeps up to two backups and a wait of 1–10 minutes; every one of them must be allowed the read', async () => {
    expect((await route({ backupUserIds: ['ow-holder'] })).body.code).toBe('BACKUPS_INVALID')
    expect((await route({ backupUserIds: ['ow-b', 'ow-b'] })).body.code).toBe('BACKUPS_INVALID')
    expect((await route({ backupUserIds: ['ow-b', 'ow-c', 'ow-other'] })).body.code).toBe('BACKUPS_INVALID')
    for (const m of [0, 11, 2.5]) expect((await route({ handoverMinutes: m })).body.code).toBe('HANDOVER_MINUTES_INVALID')
    expect((await route({ backupUserIds: ['ow-b', 'ow-other'] })).body.code).toBe('BACKUP_NOT_ALLOWED')
    const saved = await route()
    expect(saved.value.routes.find((r: Json) => r.work === 'reply')).toMatchObject({ backupUserIds: ['ow-b', 'ow-c'], handoverMinutes: 5, problem: null })
    // Left out (an older admin page): kept as they are.
    const older = await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', enabled: true })
    expect(older.value.routes.find((r: Json) => r.work === 'reply')).toMatchObject({ backupUserIds: ['ow-b', 'ow-c'], handoverMinutes: 5 })
    // Another owner / admin's change while this save waited for the plugin: refused, never overwritten without a word.
    const realActive = services.plugins.active
    const spy = vi.spyOn(services.plugins, 'active').mockImplementationOnce(async (...a: Parameters<typeof realActive>) => {
      vi.setSystemTime(Date.now() + 1000)
      expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', backupUserIds: ['ow-c'], enabled: true })).ok).toBe(true)
      return realActive.apply(services.plugins, a)
    })
    expect((await route()).body.code).toBe('ROUTE_CHANGED')
    spy.mockRestore()
    expect((await works().routes(owner)).value.routes.find((r: Json) => r.work === 'reply').backupUserIds).toEqual(['ow-c'])
    expect((await route()).ok).toBe(true)
        // An older page naming a backup as the responsible member: refused, never trimmed without a word.
    expect((await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-b', enabled: true })).body.code).toBe('BACKUPS_INVALID')
  })

  it('time alone widens the list: the first at once, the second after the wait, the third after two; the first to claim takes it, once', async () => {
    const id = await listed('T-ho-a')
    expect(await turnIds(holder)).toContain(id)
    expect(await turnIds(B)).not.toContain(id)
    expect((await claim(B, id)).body.code).toBe('WORK_NOT_FOUND')
    vi.setSystemTime(Date.now() + 5 * MIN)
    expect(await turnIds(B)).toContain(id)
    expect(await turnIds(C)).not.toContain(id)
    // The backup's list names no other candidate.
    expect(JSON.stringify((await works().turns(B)).value.turns.find((x: Json) => x.id === id))).not.toContain('ow-holder')
    const taken = await claim(B, id)
    expect(taken.ok, JSON.stringify(taken)).toBe(true)
    expect(row(id)).toMatchObject({ who: 'ow-b', rank: 2, state: 'open' })
    // Taken: it is B's now. The first and the third learn nothing of B's run and change nothing.
    for (const m of [holder, C]) {
      const r = await claim(m, id)
      expect(r.body).toEqual({ error: expect.any(String), code: 'WORK_NOT_FOUND' })
    }
    expect(await turnIds(holder)).not.toContain(id)
    vi.setSystemTime(Date.now() + 5 * MIN)
    expect(await turnIds(C)).not.toContain(id)
    // The view says who took it (the rank) and when.
    expect(works().list(owner, 'all').value.works.find((w: Json) => w.id === id)).toMatchObject({ handover: true, takenRank: 2 })
  })

  it('two candidates at once: the one who loses learns nothing of the winner\'s run and changes nothing', async () => {
    const id = await listed('T-ho-race')
    vi.setSystemTime(Date.now() + 5 * MIN)
    const realActive = services.plugins.active
    let won: Json = null
    // While B's claim waits for the plugin (after its own checks), the first candidate claims and takes the work.
    const spy = vi.spyOn(services.plugins, 'active').mockImplementationOnce(async (...a: Parameters<typeof realActive>) => {
      won = await claim(holder, id)
      return realActive.apply(services.plugins, a)
    })
    const lost = await claim(B, id)
    spy.mockRestore()
    expect(won.ok, JSON.stringify(won)).toBe(true)
    expect(lost.body).toEqual({ error: expect.any(String), code: 'WORK_NOT_FOUND' })
    expect(row(id)).toMatchObject({ who: 'ow-holder', rank: 1 })
    const runs = db.prepare("SELECT user_id, state, generation FROM ai_runs WHERE company_id = ? AND subject_kind = 'outside-work' AND record_id = ?").all(CO, id) as Json[]
    expect(runs).toEqual([{ user_id: 'ow-holder', state: 'running', generation: 1 }])
  })

  it('before it is taken no one reads or writes it by hand; after, only the one who took it, through their own run', async () => {
    const id = await listed('T-ho-rw')
    // The first candidate is its responsible member until someone takes it, but has not taken it.
    expect((await works().read(holder, HUMAN, id)).body.code).toBe('NOT_IN_STEP')
    expect((await works().read(holder, AI, id)).body.code).toBe('NOT_IN_STEP')
    const taken = await claim(holder, id)
    expect(taken.ok).toBe(true)
    expect((await works().read(holder, HUMAN, id)).body.code).toBe('NOT_IN_STEP')
    expect((await works().read(holder, runActor(taken.value.run.id), id)).ok).toBe(true)
    expect((await works().write(holder, runActor(taken.value.run.id), id, { input: { body: '下書き' } })).value.outcome).toBe('drafted')
    expect(row(id)).toMatchObject({ who: 'ow-holder', rank: 1, state: 'drafted' })
  })

  it('a member absent today (「代わりの人」) is skipped at once; one no longer allowed the read is skipped too', async () => {
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
    db.prepare(`INSERT INTO member_absences (company_id, id, user_id, from_day, until_day, delegate_id, set_by, set_at) VALUES (?, 'abs-ho', 'ow-holder', ?, ?, 'ow-other', 'ow-owner', ?)`)
      .run(CO, today, today, new Date().toISOString())
    const id = await listed('T-ho-away')
    // The first is away: the second may take it from the start; the absent one may not.
    expect(await turnIds(B)).toContain(id)
    expect((await claim(holder, id)).body.code).toBe('WORK_NOT_FOUND')
    db.prepare("DELETE FROM member_absences WHERE company_id = ? AND id = 'abs-ho'").run(CO)
    // The second no longer allowed the read: the third moves up to the second's place (after one wait).
    const id2 = await listed('T-ho-role')
    expect((await services.pluginRoles.assign(owner, BUSINESS, 'support', { userIds: ['ow-holder', 'ow-c'] })).ok).toBe(true)
    vi.setSystemTime(Date.now() + 5 * MIN)
    expect(await turnIds(C)).toContain(id2)
    expect((await claim(B, id2)).body.code).toBe('WORK_NOT_FOUND')
    expect((await services.pluginRoles.assign(owner, BUSINESS, 'support', { userIds: ['ow-holder', 'ow-b', 'ow-c'] })).ok).toBe(true)
  })

  it('a later event about the same inquiry joins the work whoever took it; past the 30-minute wait no one takes it and it stays with the first', async () => {
    const id = await listed('T-ho-join')
    vi.setSystemTime(Date.now() + 5 * MIN)
    expect((await claim(B, id)).ok).toBe(true)
    const again = await listed('T-ho-join')
    expect(again).toBe(id)
    const late = await listed('T-ho-late')
    vi.setSystemTime(Date.now() + 31 * MIN)
    expect((await claim(C, late)).body.code).toBe('WORK_DRAFT_WAIT_OVER')
    await works().routeEvents(CO)
    expect(row(late)).toMatchObject({ who: 'ow-holder', rank: null, state: 'needs_person', stop_code: 'DRAFT_WAIT_OVER' })
    // The first away today: an untaken work past the wait goes to the first who counts now, at their rank.
    const away = await listed('T-ho-late-away')
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
    db.prepare(`INSERT INTO member_absences (company_id, id, user_id, from_day, until_day, delegate_id, set_by, set_at) VALUES (?, 'abs-ho2', 'ow-holder', ?, ?, 'ow-other', 'ow-owner', ?)`)
      .run(CO, today, today, new Date().toISOString())
    vi.setSystemTime(Date.now() + 31 * MIN)
    await works().routeEvents(CO)
    db.prepare("DELETE FROM member_absences WHERE company_id = ? AND id = 'abs-ho2'").run(CO)
    expect(row(away)).toMatchObject({ who: 'ow-b', rank: 2, state: 'needs_person', stop_code: 'DRAFT_WAIT_OVER' })
  })

  it('the table refuses any other change of who is responsible: a taken work, a work with one member, a wrong rank', async () => {
    const id = await listed('T-ho-trig')
    const update = (sql: string, ...args: unknown[]) => () => db.prepare(sql).run(...args)
    expect(update('UPDATE outside_works SET responsible_user_id = ?, taken_at = ?, taken_rank = 1 WHERE company_id = ? AND id = ?', 'ow-b', ts(), CO, id)).toThrow()
    expect(update('UPDATE outside_works SET responsible_user_id = ?, taken_at = ?, taken_rank = 2 WHERE company_id = ? AND id = ?', 'ow-other', ts(), CO, id)).toThrow()
    expect(update('UPDATE outside_works SET candidates = ? WHERE company_id = ? AND id = ?', '["ow-other"]', CO, id)).toThrow()
    expect(update('UPDATE outside_works SET responsible_user_id = ?, taken_at = ?, taken_rank = 2 WHERE company_id = ? AND id = ?', 'ow-b', ts(), CO, id)).not.toThrow()
    expect(update('UPDATE outside_works SET responsible_user_id = ?, taken_at = ?, taken_rank = 3 WHERE company_id = ? AND id = ?', 'ow-c', ts(), CO, id)).toThrow()
    expect(update('UPDATE outside_works SET taken_at = NULL, taken_rank = NULL WHERE company_id = ? AND id = ?', CO, id)).toThrow()
    // A work is made untaken, under its first candidate.
    const insert = (who: string, taken: string | null, rankToo = true) => () => db.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state,
      attempt, created_at, created_by, updated_at, event_id, candidates, handover_minutes, taken_at, taken_rank) VALUES (?, ?, ?, 'reply', 'T-ins', ?, 'c', 'open', 0, ?, 'event', ?, NULL, ?, 5, ?, ?)`)
      .run(`ow-ins-${who}-${taken ?? 'n'}-${rankToo}`, CO, BUSINESS, who, ts(), ts(), '["ow-holder","ow-b"]', taken, taken && rankToo ? 1 : null)
    expect(insert('ow-b', null)).toThrow()
    expect(insert('ow-holder', ts())).toThrow()
    expect(insert('ow-holder', ts(), false)).toThrow()
    expect(insert('ow-holder', null)).not.toThrow()
    // A work with one member (no candidates) never changes its responsible member.
    await works().setRoute(owner, BUSINESS, 'reply', { responsibleUserId: 'ow-holder', backupUserIds: [], enabled: true })
    const single = await listed('T-ho-single').catch(() => null)
    void single
    const one = db.prepare("SELECT id FROM outside_works WHERE company_id = ? AND candidates IS NULL AND state = 'open' LIMIT 1").get(CO) as Json | undefined
    if (one) expect(update('UPDATE outside_works SET responsible_user_id = ?, taken_at = ?, taken_rank = 1 WHERE company_id = ? AND id = ?', 'ow-b', ts(), CO, one.id)).toThrow()
  })
})


describe('the admin pages read one plugin\'s share (管理画面の整理 段0)', () => {
  const at = (i: number) => new Date(Date.UTC(2026, 10, 1) + i * 1000).toISOString()
  const otherWork = (i: number) => db.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state, attempt, created_at, created_by, updated_at)
    VALUES (?, ?, 'another-desk', 'reply', ?, 'ow-holder', 'conn-x', 'open', 0, ?, 'ow-holder', ?)`).run(`zz-other-${String(i).padStart(3, '0')}`, CO, `S-${i}`, at(i >> 1), at(i >> 1))
  const otherEvent = (i: number) => db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
    envelope_version, type, occurred_at, received_at, fields, state) VALUES (?, ?, 'another-inbox', '1.0.0', 'f', 'conn-x', NULL, ?, 1, 'mail_arrived', ?, ?, '{}', 'received')`)
    .run(`ev-other-${i}`, CO, `x-${i}`, at(i), at(i))

  it("a business's works are narrowed before the page is cut, so 100 newer works of another business never hide them; the next page follows on", async () => {
    // Made in the clock's past (November), so the 150 rows of another business below are all newer than this one.
    vi.setSystemTime(Date.UTC(2026, 9, 1))
    const mine = await start('T-admin-page')
    vi.setSystemTime(Date.UTC(2026, 11, 1, 0, 0, 0) + minute * 61_000)
    // Two works at each time: the page's cut falls between two of the same time, so the id decides (none lost, none twice).
    for (let i = 0; i < 150; i++) otherWork(i)
    const everyone = works().list(owner, 'all')
    expect(everyone.ok).toBe(true)
    expect(everyone.value.works.map((w: Json) => w.id)).not.toContain(mine)
    const first = works().list(owner, 'all', { pluginId: 'another-desk' })
    expect(first.value.works).toHaveLength(100)
    expect(first.value.works.every((w: Json) => w.pluginId === 'another-desk')).toBe(true)
    const second = works().list(owner, 'all', { pluginId: 'another-desk', before: first.value.nextBefore })
    expect(second.value.works).toHaveLength(50)
    expect(second.value.nextBefore).toBeNull()
    expect(new Set([...first.value.works, ...second.value.works].map((w: Json) => w.id)).size).toBe(150)
    const desk = works().list(owner, 'all', { pluginId: BUSINESS })
    expect(desk.value.works.map((w: Json) => w.id)).toContain(mine)
    expect(desk.value.works.every((w: Json) => w.pluginId === BUSINESS)).toBe(true)
    // Narrowing never widens: a member's `mine` with a plugin is still their own only, `all` still owners / admins.
    expect(works().list(other, 'mine', { pluginId: BUSINESS }).value.works).toEqual([])
    expect(works().list(other, 'all', { pluginId: BUSINESS })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(works().list(owner, 'all', { pluginId: 'Bad Id' })).toMatchObject({ ok: false, kind: 'bad-request' })
    expect(works().list(owner, 'all', { before: 'yesterday' })).toMatchObject({ ok: false, kind: 'bad-request' })
    db.prepare("DELETE FROM outside_works WHERE plugin_id = 'another-desk'").run()
  })

  it("a connector's events are narrowed before the page of 50 is cut; its endpoint only; owners / admins only", async () => {
    // An older event of the installed connector (received in October), then 60 newer ones of another connector.
    db.prepare(`INSERT INTO outside_events (id, company_id, plugin_id, plugin_version, plugin_fingerprint, connection_id, endpoint_id, external_id,
      envelope_version, type, occurred_at, received_at, fields, state) VALUES ('ev-mine', ?, 'sample-inbox', '1.0.0', 'f', 'conn-y', NULL, 'evt-admin-page', 1,
      'mail_arrived', '2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z', '{}', 'received')`).run(CO)
    for (let i = 0; i < 60; i++) otherEvent(i)
    const endpoint = await services.webhooks.create(owner, { pluginId: 'sample-inbox' })
    expect(endpoint.ok, JSON.stringify(endpoint)).toBe(true)
    const everyone = await services.webhooks.list(owner)
    expect(everyone.value.events.map((e: Json) => e.externalId)).not.toContain('evt-admin-page')
    const inbox = await services.webhooks.list(owner, { pluginId: 'sample-inbox' })
    expect(inbox.value.events.map((e: Json) => e.externalId)).toContain('evt-admin-page')
    expect(inbox.value.events.every((e: Json) => e.pluginId === 'sample-inbox')).toBe(true)
    expect(inbox.value.endpoints.map((e: Json) => e.pluginId)).toEqual(['sample-inbox'])
    const another = await services.webhooks.list(owner, { pluginId: 'another-inbox' })
    expect(another.value.events).toHaveLength(50)
    expect(another.value.endpoints).toEqual([])
    const page2 = await services.webhooks.list(owner, { pluginId: 'another-inbox', before: another.value.nextBefore })
    expect(page2.value.events).toHaveLength(10)
    expect(page2.value.events.every((e: Json) => e.pluginId === 'another-inbox')).toBe(true)
    expect(await services.webhooks.list(holder, { pluginId: 'sample-inbox' })).toMatchObject({ ok: false, kind: 'forbidden' })
    expect(await services.webhooks.list(owner, { pluginId: '../x' })).toMatchObject({ ok: false, kind: 'bad-request' })
    db.prepare("DELETE FROM outside_events WHERE plugin_id = 'another-inbox' OR id = 'ev-mine'").run()
    db.prepare('DELETE FROM webhook_endpoints WHERE id = ?').run(endpoint.value.endpoint.id)
  })

  it("the versions say how a connector's events come and what a business's works start on, from the declaration", async () => {
    const listed = (await services.plugins.list(owner)).value.plugins as Json[]
    const inbox = listed.find(p => p.id === 'sample-inbox').versions[0]
    expect(inbox.intake).toEqual({ webhook: true, polls: [{ name: 'events', every: '15m' }] })
    expect(inbox.works).toEqual([])
    const desk = listed.find(p => p.id === BUSINESS).versions[0]
    expect(desk.intake).toBeUndefined()
    expect(desk.requiresReadScope).toBe(false)
    expect(desk.works).toEqual([
      { name: 'reply', label: '返事の下書き', startOn: ['mail_arrived'] },
      { name: 'follow_up', label: '追いかけの下書き', startOn: ['mail_arrived'] },
    ])
  })
})
