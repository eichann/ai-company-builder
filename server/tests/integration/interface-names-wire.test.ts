/**
 * Integration Test: the interfaces' new names on the wire (design 2026-12-13 §9-3: request → work,
 * counterpart → actor, prepared → artifact). `GET /records/types` is the one answer carrying definitions;
 * an app that does not read the new names compares them as written, so:
 *
 * - only an app that says it reads them (`X-ACB-Client-Reads: interface-aliases`, sent by the builds that carry the
 *   alias code) gets the definitions as stored; any other — none said, another word, and whatever its version or
 *   commit date (a dev build, `nogit`, a branch made before the rename and committed after the cutoff) — gets each
 *   new name written as its old one (implements and a link's interface), on the session route and the AI's;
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
import { CLIENT_READS_HEADER, READS_INTERFACE_ALIASES } from '../../shared/core/client-version'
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
const READS = READS_INTERFACE_ALIASES

async function call(method: string, path: string, opts: { body?: unknown; token?: string; version?: string; reads?: string } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.version !== undefined) headers['X-ACB-Client-Version'] = opts.version
  if (opts.reads !== undefined) headers[CLIENT_READS_HEADER] = opts.reads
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

async function types(version?: string, reads?: string): Promise<Map<string, Json>> {
  currentUser.id = 'iw-owner'
  const r = await call('GET', `/api/companies/${co}/records/types`, { version, reads })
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
  it('an app that does not say it reads them gets the old names, whatever its version and the cutoff; the stored definition unchanged', async () => {
    const before = storedGuest()
    const FUTURE_NOGIT = '0.0.1+nogit.20991231000000'
    for (const cutoff of [null, CUTOFF]) {
      setInterfaceAliasesClientCutoffForTests(cutoff)
      for (const version of [undefined, NEW, OLD, FUTURE_NOGIT, 'not-a-build']) {
        for (const reads of [undefined, '', 'something-else', 'interface-aliases-v0']) {
          const guest = (await types(version, reads)).get('guest')
          expect(guest.implements, `${version} ${reads}`).toEqual(['counterpart'])
          expect(guest.links.visit).toMatchObject({ target: 'request', targetIsInterface: true })
          expect(guest.links.made).toMatchObject({ target: 'prepared', targetIsInterface: true })
          expect(guest.links.bundle).toMatchObject({ target: 'bundle', targetIsInterface: true })
        }
      }
    }
    expect(storedGuest()).toBe(before)
    expect(JSON.parse(before).implements).toEqual(['actor'])
  })

  it('an app that says it reads them gets the definitions as stored; the core types are the same for both', async () => {
    for (const cutoff of [null, CUTOFF]) {
      setInterfaceAliasesClientCutoffForTests(cutoff)
      for (const reads of [READS, `other, ${READS}`, ` ${READS} `]) {
        const fresh = await types(OLD, reads)
        expect(fresh.get('guest').implements, reads).toEqual(['actor'])
        expect(fresh.get('guest').links.visit.target).toBe('work')
        expect(fresh.get('guest').links.made.target).toBe('artifact')
        // The core types write the old names and are answered exactly as stored, to old and new alike.
        expect(fresh.get('task').implements).toContain('request')
        expect((await types(OLD)).get('task')).toEqual(fresh.get('task'))
      }
    }
  })

  it('the AI’s route answers by its app the same way', async () => {
    setInterfaceAliasesClientCutoffForTests(CUTOFF)
    currentUser.id = 'iw-owner'
    const token = (await call('POST', `/api/companies/${co}/me/record-tokens`, { body: { conversationId: 'conv-iw', agent: 'claude-code', scope: 'read' } })).body.data.token
    const guestOf = async (version?: string, reads?: string) => {
      currentUser.id = null
      const r = await call('GET', '/api/records-ai/types', { token, version, reads })
      expect(r.status, JSON.stringify(r.body)).toBe(200)
      return r.body.data.types.find((t: Json) => t.definition.name === 'guest').definition
    }
    expect((await guestOf()).implements).toEqual(['counterpart'])
    expect((await guestOf(NEW)).implements).toEqual(['counterpart'])
    expect((await guestOf(OLD, READS)).implements).toEqual(['actor'])
  })
})
