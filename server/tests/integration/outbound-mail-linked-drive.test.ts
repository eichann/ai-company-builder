/**
 * A PDF linked to a mail's case in Google Drive, attached by the member's AI (services/mail/linked-files.ts), end to end
 * against the fake Google.
 *
 * Guards:
 * - only a PDF linked to the mail's own case, that the member themselves chose, with their own permission; asked again
 *   after Google answered;
 * - the bytes Drive gave are the ones the card opens, under one sha256, though the file changes in Drive afterwards;
 * - no file is read for a run (nobody is there), and a case with nothing linked reads and says nothing new;
 * - neither the file's name nor its id is logged.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { createHash, randomBytes } from 'crypto'
import type { AddressInfo } from 'net'
import { serve, type ServerType } from '@hono/node-server'
import { createFakeGoogle, type FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED } from '../fakes/google/seed'
import { keepDrivePicks } from '../helpers/drive-picks'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EMAILS: Record<string, string> = { 'm-owner': 'owner@div.example', 'm-sato': GOOGLE_SEED.member, 'm-tanaka': GOOGLE_SEED.colleague }
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@x`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.filter(id => EMAILS[id]).map(id => [id, { email: EMAILS[id], name: id }]))),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'linked-co'
const PUBLIC = 'http://localhost:13017'
const REDIRECT = `${PUBLIC}/api/oauth/google/callback`
const CLIENT_ID = '123456789012-linkedclient.apps.googleusercontent.com'
const C = `/api/companies/${CO}`
const QUOTE = GOOGLE_SEED.handNotesPdf
const ts = () => new Date().toISOString()
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, db: any, services: any
let google: FakeGoogle
let googleServer: ServerType
let kekDir: string
const logLines: string[] = []
/** Told of each answer of Google's right before it leaves for the app. */
const answering: { on: ((url: URL) => void | Promise<void>) | null } = { on: null }

async function call(opts: { user?: string | null; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  const res: Response = await app.request(`${PUBLIC}${opts.path}`, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  const bytes = Buffer.from(await res.arrayBuffer())
  const text = bytes.toString()
  let body: Json = null
  try { body = JSON.parse(text) } catch { /* a page, a file */ }
  return { status: res.status, body, text, bytes }
}
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `${C}${path}`, body })
const ai = (method: string, path: string, body?: unknown) => call({ token, method, path: `/api/records-ai${path}`, body })
let token: string

async function choose(user: string, ids: string[], purpose: 'read' | 'link' = 'link') {
  const r = await keepDrivePicks(call, CO, user, { mode: 'files', ids, purpose })
  expect(r.status, r.text).toBe(200)
}
async function allowDrive(user: string) {
  google.signIn({ email: EMAILS[user] })
  const r = await person(user, 'POST', '/me/google/connect', { features: ['drive'] })
  expect(r.status, r.text).toBe(200)
  const res = await fetch(r.body.data.authorizeUrl, { redirect: 'manual' })
  expect((await call({ method: 'GET', path: `/api/oauth/google/callback${new URL(res.headers.get('location')!).search}` })).status).toBe(200)
}
async function record(type: string, title: string): Promise<string> {
  const r = await person('m-sato', 'POST', '/records/item', { type, title, folder: '営業部', ...(type === 'project' ? { fields: { owner: 'm-sato' } } : {}) })
  expect(r.status, r.text).toBe(201)
  return r.body.data.record.id
}
async function fileLink(user: string, recordId: string, fileId: string, op = '') {
  const version = (await person(user, 'GET', `/records/item/${recordId}`)).body.data.record.version
  return person(user, 'POST', `/records/item/${recordId}/file-links${op}`, { target: { kind: 'drive', fileId }, expectedVersion: version })
}
async function caseWith(...fileIds: string[]): Promise<string> {
  const id = await record('project', `案件 ${randomBytes(3).toString('hex')}`)
  for (const f of fileIds) { const r = await fileLink('m-sato', id, f); expect(r.status, r.text).toBeLessThan(300) }
  return id
}
async function draftOf(bundleId: string): Promise<Json> {
  const to = (await ai('POST', '/outbound-recipients', { bundleId })).body.data.recipients.find((x: Json) => x.email === EMAILS['m-tanaka']).ref
  const r = await ai('POST', '/outbound', { bundleId, toRefs: [to], subject: `ご提案 ${randomBytes(3).toString('hex')}`, body: 'お送りします。' })
  expect(r.status, r.text).toBe(201)
  return r.body.data.draft
}
const attach = (d: Json, linked: unknown, expectedVersion = d.version) => ai('POST', `/outbound/${d.id}/attachments`, { linked, expectedVersion })
const now = async (d: Json) => (await person('m-sato', 'GET', `/outbound/${d.id}`)).body.data.draft

beforeAll(async () => {
  google = createFakeGoogle({})
  google.addClient({ clientId: CLIENT_ID, clientSecret: 'fake-google-secret-NOT-REAL-linked-012345', redirectUris: [REDIRECT] })
  googleServer = serve({ fetch: async (req: Request, ...rest: unknown[]) => {
    const answer = await (google.app.fetch as (...a: unknown[]) => Response | Promise<Response>)(req, ...rest)
    await answering.on?.(new URL(req.url))
    return answer
  }, port: 0, hostname: '127.0.0.1' })
  await new Promise(r => setTimeout(r, 50))
  kekDir = makeTempDir('acb-linked-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  Object.assign(process.env, {
    BROKER_KEK_FILE: join(kekDir, 'kek'), PUBLIC_URL: PUBLIC, ACB_ALLOW_FAKE_UPSTREAMS: '1',
    ACB_FAKE_GOOGLE_URL: `http://127.0.0.1:${(googleServer.address() as AddressInfo).port}`,
  })
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logLines.push(args.map(String).join(' ')) })
  }
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  const { requestLog } = await import('../../src/lib/request-log')
  app = new Hono()
  app.use('*', requestLog())
  app.route('/api/companies/:companyId', (await import('../../src/routes/google')).googleRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/outbound-mail')).outboundMailRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  const drive = await import('../../src/routes/google-drive')
  app.route('/api/companies/:companyId', drive.googleDriveRoute)
  app.route('/api/google-picker', drive.googlePickerPageRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'm-owner', ts(), ts())
  for (const [u, role] of [['m-owner', 'owner'], ['m-sato', 'member'], ['m-tanaka', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, role, ts(), ts())
  }
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  expect((await person('m-owner', 'PUT', '/google/client', { clientId: CLIENT_ID, clientSecret: 'fake-google-secret-NOT-REAL-linked-012345', domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
  expect((await person('m-owner', 'PUT', '/google/picker', { apiKey: 'fake-picker-key-NOT-REAL-0123456789abcd', appId: '123456789012' })).status).toBe(200)
  await allowDrive('m-sato')
  google.pick(CLIENT_ID, EMAILS['m-sato'], [QUOTE, GOOGLE_SEED.pastProposalDoc])
  await choose('m-sato', [QUOTE, GOOGLE_SEED.pastProposalDoc])
  const t = await person('m-sato', 'POST', '/me/record-tokens', { conversationId: 'conv-linked', agent: 'claude-code', scope: 'act' })
  expect(t.status, t.text).toBe(201)
  token = t.body.data.token
})

afterAll(async () => {
  google.close()
  await new Promise(r => googleServer.close(r))
  rmSync(kekDir, { recursive: true, force: true })
  for (const k of ['BROKER_KEK_FILE', 'PUBLIC_URL', 'ACB_ALLOW_FAKE_UPSTREAMS', 'ACB_FAKE_GOOGLE_URL']) delete process.env[k]
})

describe('a PDF linked to a mail\'s case in Drive', () => {
  it('is attached as Drive gives it now: the card opens those bytes under the mail\'s sha256, though the file changes in Drive afterwards; again, nothing changes', async () => {
    const d = await draftOf(await caseWith(QUOTE))
    const was = Buffer.from(google.driveFile(QUOTE)!.content)
    const r = await attach(d, QUOTE)
    expect(r.status, r.text).toBe(200)
    expect(r.body.data).toMatchObject({ attached: sha(was), draft: { version: 2, attachments: [{ name: '手書きメモ.pdf', sha256: sha(was), size: was.byteLength }] } })
    expect(r.body.data.draft.hash).not.toBe(d.hash)
    expect(r.text).not.toContain(was.toString('base64').slice(0, 40))
    expect((await attach(d, QUOTE, 2)).body.data.draft.version).toBe(2)
    try {
      google.setDriveFileBytes(QUOTE, new Uint8Array(Buffer.from('%PDF-1.7 another')), 'application/pdf')
      expect((await person('m-sato', 'GET', `/outbound/${d.id}/attachments/${sha(was)}`)).bytes.equals(was)).toBe(true)
      expect((await now(d)).attachments.map((a: Json) => a.sha256)).toEqual([sha(was)])
      // Attached anew in the place of the earlier copy: one new version, one file.
      const swapped = await ai('POST', `/outbound/${d.id}/attachments`, { linked: QUOTE, expectedVersion: 2, replaces: sha(was) })
      expect(swapped.body.data.draft).toMatchObject({ version: 3, attachments: [{ sha256: sha(Buffer.from('%PDF-1.7 another')) }] })
    } finally { google.setDriveFileBytes(QUOTE, new Uint8Array(was), 'application/pdf') }
    expect(logLines.some(l => l.includes('手書きメモ') || l.includes(QUOTE))).toBe(false)
  })

  it('a file of another case, of none, or beside a meeting of another case; a stale version; nobody there: refused before Google is asked', async () => {
    const [mine, other] = [await caseWith(), await caseWith(QUOTE)]
    const d = await draftOf(mine)
    const elsewhere = await draftOf(other)
    // Its recipients come from the meeting of one case, its file would come from the other.
    db.prepare('UPDATE outbound_mails SET minutes_id = ? WHERE company_id = ? AND message_id = ?').run(await record('task', '別の案件の会議のかわり'), CO, elsewhere.id)
    const open = await draftOf(other)
    const asked = google.requests.length
    expect((await attach(d, QUOTE)).body.code).toBe('FILE_NOT_LINKED_HERE')
    expect((await attach(elsewhere, QUOTE)).body.code).toBe('FILE_NOT_LINKED_HERE')
    expect((await attach(open, QUOTE, 9)).body.code).toBe('VERSION_CONFLICT')
    const inRun = await services.outboundMail.attachLinked({ companyId: CO, userId: 'm-sato', role: 'member' }, { kind: 'ai', source: 'claude-code', runId: 'run-1' }, open.id, { linked: QUOTE, expectedVersion: 1 })
    expect(inRun).toMatchObject({ ok: false, body: { code: 'FILE_NEEDS_PERSON' } })
    expect(google.requests.length).toBe(asked)
    for (const x of [d, elsewhere, open]) expect((await now(x)).version).toBe(1)
  })

  it('a file a colleague linked is not the member\'s to read until they choose it themselves; a document is not made into a PDF', async () => {
    const id = await caseWith(GOOGLE_SEED.pastProposalDoc, QUOTE)
    db.prepare('DELETE FROM google_drive_picks WHERE company_id = ? AND user_id = ? AND file_id = ?').run(CO, 'm-sato', QUOTE)
    // As if the colleague had made the links: a link of one's own keeps the file one's own to read.
    db.prepare("UPDATE record_links SET created_by = 'm-tanaka' WHERE company_id = ? AND target_path = ?").run(CO, `drive:${QUOTE}`)
    const d = await draftOf(id)
    const asked = google.requests.length
    expect((await attach(d, QUOTE)).body.code).toBe('DRIVE_NOT_PICKED')
    expect(google.requests.length).toBe(asked)
    expect((await attach(d, GOOGLE_SEED.pastProposalDoc)).body.code).toBe('DRIVE_TYPE_NOT_ATTACHABLE')
    expect(google.requests.slice(asked).some(r => r.path.endsWith('/export'))).toBe(false)
    await choose('m-sato', [QUOTE])
    expect((await attach(d, QUOTE)).body.data.draft.version).toBe(2)
  })

  it('unlinked while Google sends the file: nothing of it is attached', async () => {
    const id = await caseWith(QUOTE)
    const d = await draftOf(id)
    answering.on = async url => {
      if (url.searchParams.get('alt') !== 'media') return
      answering.on = null
      expect((await fileLink('m-sato', id, QUOTE, '/remove')).status).toBeLessThan(300)
    }
    expect((await attach(d, QUOTE)).status).toBe(403)
    expect(answering.on).toBeNull()
    expect(await now(d)).toMatchObject({ version: 1, attachments: [] })
  })

  it('見積書がつながっていない案件では、下書きは今と同じ: no question to Google, no word of a missing file', async () => {
    const asked = google.requests.length
    const d = await draftOf(await caseWith())
    expect(google.requests.length).toBe(asked)
    expect(d.attachments).toEqual([])
    const linked = await draftOf(await caseWith(QUOTE))
    expect(Object.keys(d).sort()).toEqual(Object.keys(linked).sort())
  })
})
