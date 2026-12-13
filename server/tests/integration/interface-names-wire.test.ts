/**
 * Integration Test: the interfaces' new names on the wire (design 2026-12-13 §9-3: request → work,
 * counterpart → actor, prepared → artifact). `GET /records/types` is the one answer carrying definitions;
 * an app that does not read the new names compares them as written, so:
 *
 * - an app without the header, an unparsable one, one without a commit date, one older than the cutoff —
 *   and every app while the cutoff is null — gets each new name written as its old one (implements and a
 *   link's interface), on the session route and the AI's;
 * - an app at or after the cutoff gets the definitions as stored;
 * - the stored definition is never rewritten, and a definition that writes only old names is answered as is.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: 'iw-owner' as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@iw.example`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@iw.example`, name: id }]))),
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
import { setInterfaceAliasesClientCutoffForTests } from '../../src/lib/client-version'
import { canonicalTypeJson, parseTypeFile } from '../../shared/core/record-types'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', recordsRoute)
app.route('/api/records-ai', recordsAiRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

let co: string
const CUTOFF = '20261214000000'
const OLD = '0.0.1+abc1234.20261210000000'
const NEW = '0.0.1+def5678.20261215000000'

async function call(method: string, path: string, opts: { body?: unknown; token?: string; version?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.version !== undefined) headers['X-ACB-Client-Version'] = opts.version
  const res = await app.request(path, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  const text = await res.text()
  let json: Json = null
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, body: json }
}

const GUEST = `---
label: ゲスト
version: 1
storage: server
implements: [actor]
fields:
  counterpart_kind: { label: 種類, kind: choice, source: server, options: [company, person] }
  domain: { label: ドメイン, kind: text, source: server }
  email: { label: メール, kind: text, source: server }
links:
  visit: { label: 来た件, interface: work, cardinality: one }
  made: { label: 用意したもの, interface: artifact, cardinality: many }
  bundle: { label: まとまり, interface: bundle, cardinality: one }
states: [active]
initial: active
final: []
actions: {}
---
`

async function types(version?: string): Promise<Map<string, Json>> {
  currentUser.id = 'iw-owner'
  const r = await call('GET', `/api/companies/${co}/records/types`, { version })
  expect(r.status, JSON.stringify(r.body)).toBe(200)
  return new Map(r.body.data.types.map((t: Json) => [t.definition.name, t.definition]))
}
const storedGuest = () => (db.prepare("SELECT definition FROM record_types WHERE company_id = ? AND name = 'guest'").get(co) as { definition: string }).definition

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'iw-owner'
  currentUser.id = 'iw-owner'
  const created = await call('POST', '/api/companies', { body: { name: 'Interface Wire Co', folderKind: 'none' } })
  expect(created.status, JSON.stringify(created.body)).toBe(201)
  co = created.body.data.id
  const parsed = parseTypeFile('guest', GUEST)
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
  db.prepare('INSERT INTO record_types (company_id, name, version, definition, source, commit_sha, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(co, 'guest', 1, canonicalTypeJson(parsed.definition), 'file', null, new Date().toISOString())
})

afterAll(() => setInterfaceAliasesClientCutoffForTests(undefined))

describe('GET /records/types and the interfaces’ new names', () => {
  it('while no app reads them (cutoff null): every app gets the old names, the stored definition unchanged', async () => {
    setInterfaceAliasesClientCutoffForTests(null)
    const before = storedGuest()
    for (const version of [undefined, NEW, OLD]) {
      const guest = (await types(version)).get('guest')
      expect(guest.implements).toEqual(['counterpart'])
      expect(guest.links.visit).toMatchObject({ target: 'request', targetIsInterface: true })
      expect(guest.links.made).toMatchObject({ target: 'prepared', targetIsInterface: true })
      expect(guest.links.bundle).toMatchObject({ target: 'bundle', targetIsInterface: true })
    }
    expect(storedGuest()).toBe(before)
    expect(JSON.parse(before).implements).toEqual(['actor'])
  })

  it('with the cutoff: an older, unknown or dateless app gets the old names; an app at or after it the stored ones', async () => {
    setInterfaceAliasesClientCutoffForTests(CUTOFF)
    for (const version of [undefined, OLD, 'not-a-build', '0.0.1+nogit.00000000000000']) {
      const guest = (await types(version)).get('guest')
      expect(guest.implements, String(version)).toEqual(['counterpart'])
      expect(guest.links.visit.target).toBe('request')
    }
    const fresh = await types(NEW)
    expect(fresh.get('guest').implements).toEqual(['actor'])
    expect(fresh.get('guest').links.visit.target).toBe('work')
    expect(fresh.get('guest').links.made.target).toBe('artifact')
    // The core types write the old names and are answered exactly as stored, to old and new alike.
    expect(fresh.get('task').implements).toContain('request')
    expect((await types(OLD)).get('task')).toEqual(fresh.get('task'))
  })

  it('the AI’s route answers by its app the same way', async () => {
    setInterfaceAliasesClientCutoffForTests(CUTOFF)
    currentUser.id = 'iw-owner'
    const token = (await call('POST', `/api/companies/${co}/me/record-tokens`, { body: { conversationId: 'conv-iw', agent: 'claude-code', scope: 'read' } })).body.data.token
    const guestOf = async (version?: string) => {
      currentUser.id = null
      const r = await call('GET', '/api/records-ai/types', { token, version })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      return r.body.data.types.find((t: Json) => t.definition.name === 'guest').definition
    }
    expect((await guestOf()).implements).toEqual(['counterpart'])
    expect((await guestOf(OLD)).implements).toEqual(['counterpart'])
    expect((await guestOf(NEW)).implements).toEqual(['actor'])
  })
})
