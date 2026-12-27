/**
 * Integration Test: an OK asked for an action on a record that links files is for the files as they were when it was
 * asked (services/record-engine/reviewed-files.ts, the one rule of 「見てもらう」 too). On the real services, database and
 * git, with the fake Google behind the practice redirect.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { cpSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { hashCanonical } from '../../src/lib/content-hash'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import type { FakeGoogle } from '../fakes/google/fake-google'
import { GOOGLE_SEED } from '../fakes/google/seed'
import { addCompany, turnOnRecords } from '../helpers/company-rows'
import { keepDrivePicks } from '../helpers/drive-picks'
import { jsonRequest } from '../helpers/json-request'
import { startPracticeGoogle } from '../helpers/practice-google'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const EMAILS: Record<string, string> = { 'okf-owner': 'owner@div.example', 'okf-sato': GOOGLE_SEED.member, 'okf-tanaka': GOOGLE_SEED.colleague }
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', async () => (await import('../helpers/fake-auth')).fakeAuth(currentUser, id => EMAILS[id] ? { email: EMAILS[id], name: id } : undefined))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'okf-co'
const PUBLIC = 'http://localhost:13041'
const CLIENT_ID = '123456789012-okfiles.apps.googleusercontent.com'
const VERSION = '0.6.0'
const PATH = '営業部/見積書.md'
/** Asks the OK; Tanaka is the one the rule names. Tanaka never connects Google. */
const sato = { companyId: CO, userId: 'okf-sato', role: 'member' }
const tanaka = { companyId: CO, userId: 'okf-tanaka', role: 'member' }
const owner = { companyId: CO, userId: 'okf-owner', role: 'owner' }

let app: Json, services: Json, db: Json
let google: FakeGoogle
let stopGoogle: () => Promise<void>
let workDir: string, bare: string, clone: string, privateClone: string, privateBare: string
const driveFile = GOOGLE_SEED.handNotesPdf

const git = (args: string[], cwd?: string) => execFileSync('git', args, { cwd, encoding: 'utf8' })
/** A file of the shared folder as a member's sync leaves it on the server (null: deleted). */
function synced(path: string, text: string | null | { movedTo: string }) {
  const at = join(clone, path)
  if (text !== null && typeof text === 'object') renameSync(at, join(clone, text.movedTo))
  else if (text === null) rmSync(at)
  else { mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text) }
  git(['add', '-A'], clone)
  git(['commit', '-q', '-m', 'sync'], clone)
  git(['push', '-q', bare, 'HEAD:main'], clone)
}
/** 役員室, a private folder of Sato and Tanaka: its file in its own repository. */
function privately(text: string) {
  writeFileSync(join(privateClone, '見積書.md'), text)
  git(['add', '-A'], privateClone)
  git(['commit', '-q', '-m', 'sync'], privateClone)
  git(['push', '-q', privateBare, 'HEAD:main'], privateClone)
}
async function call(opts: { user?: string | null; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  return jsonRequest(app, `${PUBLIC}${opts.path}`, opts)
}
const person = (user: string, method: string, path: string, body?: unknown) => call({ user, method, path: `/api/companies/${CO}${path}`, body })
const stateOf = (id: string) => {
  const row = db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json
  return { version: row.version as number, discount: JSON.parse(row.fields).discount ?? null }
}
const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version: VERSION, op, args })
type FileLink = { path: string } | { target: { kind: 'drive'; fileId: string } }
async function dealWith(...links: FileLink[]): Promise<string> {
  const made = services.recordEngine.create(sato, { kind: 'human' }, { type: 'deal', title: '見本製作所', fields: { assignee: sato.userId, stage: 'proposal' } })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  const id = made.value.record.id as string
  for (const link of links) {
    const r = await person(sato.userId, 'POST', `/records/item/${id}/file-links`, { ...link, expectedVersion: stateOf(id).version })
    expect(r.status, r.text).toBe(200)
  }
  return id
}
async function ask(id: string, discount = 20): Promise<string> {
  const r = await bridge(sato, 'records.request_ok', { recordId: id, action: 'set_discount', input: { expectedVersion: stateOf(id).version, args: { discount } } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.value.approval.id
}
const cardOf = async (m: Json, id: string): Promise<Json> => (await services.approvals.get(m, id)).value.approval
const press = async (id: string) => services.approvals.approve(tanaka, id, { hash: (await cardOf(tanaka, id)).hash, reason: '確かめました' }, { showsOkReasons: true })
const askedState = async (id: string) => (await bridge(sato, 'records.ok_status', { approvalId: id })).value.value.state
const drive = () => ({ target: { kind: 'drive' as const, fileId: driveFile } })
const EXCEL = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
/** What the request keeps in its 経緯: read by everyone who reads the request. */
const historyOf = (id: string) => JSON.stringify(db.prepare('SELECT * FROM record_ledger WHERE company_id = ? AND record_id = ?').all(CO, id))
/** The file links follow what the last sync renamed. */
const indexed = () => services.records.refreshIndex(owner)

beforeAll(async () => {
  workDir = makeTempDir('acb-okf-')
  const shelf = join(workDir, 'shelf')
  const dir = join(shelf, `sample-flow@${VERSION}`)
  cpSync(join(__dirname, '../fixtures/plugins/sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${VERSION}`).replace('  bridge: 1\n', '  bridge: 4\n')
  writeFileSync(join(dir, 'plugin.yaml'), yaml)
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8')
    .replace('  purpose:    {', '  discount:   { label: 割引, kind: number, source: server }\n  purpose:    {')
    .replace('\nstates: [open', '\n  files:      { label: ファイル, target: file, cardinality: many }\nstates: [open')
    .replace(/\nfinal: \[won, lost\]\n---/, `\nfinal: [won, lost]
rules:
  discount_ok:
    when: { discount: { gt: 15 } }
    ok_by: role:sales_manager
    say: 割引を 15% より大きくするには、営業の責任者の OK が要ります
actions:
  set_discount: { label: 割引を決める, from: [open], who: [assignee], args: { discount: number }, via: [screen, plugin] }
---`))
  process.env.PLUGINS_DIR = shelf
  ;({ google, stop: stopGoogle } = await startPracticeGoogle({ publicUrl: PUBLIC, clients: [{ clientId: CLIENT_ID, clientSecret: 'fake-google-secret-NOT-REAL-okf-0123456789' }] }))
  for (const level of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, level).mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  addCompany(db, CO, { 'okf-owner': 'owner', 'okf-sato': 'member', 'okf-tanaka': 'member' })
  await turnOnRecords(db, CO)
  // A folder only Sato reads (not a private one: its files stay in the company repository).
  const now = new Date().toISOString()
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('okf-hr', ?, '人事部', 'folder', ?)").run(CO, now)
  for (const [id, type, who, may] of [['okf-hr-all', 'everyone', null, 0], ['okf-hr-sato', 'user', sato.userId, 1]]) {
    db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'okf-hr', ?, ?, ?, ?, ?)").run(id, CO, type, who, may, may, now)
  }
  bare = join(process.env.REPOS_DIR!, `${CO}.git`)
  git(['init', '-q', '--bare', '--initial-branch=main', bare])
  // `--template=`: none of this machine's own hooks (a secrets scan may take a minute on a busy one).
  clone = join(workDir, 'clone')
  git(['init', '-q', '--template=', '--initial-branch=main', clone])
  git(['config', 'user.name', 'test'], clone)
  git(['config', 'user.email', 'test@example.com'], clone)
  synced(PATH, '見積 100万円\n')
  privateClone = join(workDir, 'private-clone')
  privateBare = (await import('../../src/lib/private-folders')).privateRepoPath(CO, 'okf-board-repo')
  mkdirSync(dirname(privateBare), { recursive: true })
  git(['init', '-q', '--bare', '--initial-branch=main', privateBare])
  git(['init', '-q', '--template=', '--initial-branch=main', privateClone])
  git(['config', 'user.name', 'test'], privateClone)
  git(['config', 'user.email', 'test@example.com'], privateClone)

  services = (await import('../../src/composition')).services
  await services.pluginShelf.load()
  expect(await services.plugins.install(owner, 'sample-flow', { version: VERSION, keyId: null })).toMatchObject({ ok: true })
  expect(await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).toMatchObject({ ok: true })
  expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [tanaka.userId] })).ok).toBe(true)

  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/google')).googleRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  const driveRoutes = await import('../../src/routes/google-drive')
  app.route('/api/companies/:companyId', driveRoutes.googleDriveRoute)
  app.route('/api/google-picker', driveRoutes.googlePickerPageRoute)
  app.route('/api/oauth', (await import('../../src/routes/oauth')).oauthRoute)
  expect((await person('okf-owner', 'PUT', '/google/client', { clientId: CLIENT_ID, clientSecret: 'fake-google-secret-NOT-REAL-okf-0123456789', domain: GOOGLE_SEED.internalDomain })).status).toBe(200)
  expect((await person('okf-owner', 'PUT', '/google/picker', { apiKey: 'fake-picker-key-NOT-REAL-0123456789abcd', appId: '123456789012' })).status).toBe(200)
  // Sato alone allows Drive and picks one file there.
  google.signIn({ email: EMAILS[sato.userId] })
  const start = await person(sato.userId, 'POST', '/me/google/connect', { features: ['drive'] })
  const back = await fetch(start.body.data.authorizeUrl, { redirect: 'manual' })
  expect((await call({ method: 'GET', path: `/api/oauth/google/callback${new URL(back.headers.get('location')!).search}` })).status).toBe(200)
  google.pick(CLIENT_ID, EMAILS[sato.userId], [driveFile])
  expect((await keepDrivePicks(call, CO, sato.userId, { mode: 'files', ids: [driveFile], purpose: 'link' })).status).toBe(200)
})

afterAll(async () => {
  await stopGoogle()
  rmSync(workDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

beforeEach(() => { synced(PATH, `見積 100万円 ${Math.random()}\n`) })

const FILE_CHANGED = 'お願いの後に、付いているファイルが変わったか、移されました'
const NOT_KEPT = '付いているファイルが、お願いの後に変わっていないかは確かめられません'

describe('an OK is for the files as they were when it was asked', () => {
  it('nothing changed since: the action is written once, though the approver never connected Google', async () => {
    const deal = await dealWith({ path: PATH }, drive())
    const id = await ask(deal)
    expect((await cardOf(tanaka, id)).glance.reasons).toEqual([expect.stringContaining('営業の責任者の OK')])
    const r = await press(id)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(stateOf(deal).discount).toBe(20)
  })

  it.each([
    ['rewritten', () => synced(PATH, '見積 900万円\n')],
    ['deleted', () => synced(PATH, null)],
  ])('a company file %s after the request: nothing is written, the request is used up and says why, and it can be asked again', async (_what, change) => {
    const deal = await dealWith({ path: PATH })
    const id = await ask(deal)
    const before = stateOf(deal)
    change()
    const r = await press(id)
    expect(r).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE', error: expect.stringContaining(FILE_CHANGED) } })
    expect(stateOf(deal)).toEqual(before)
    expect(await askedState(id)).toBe('stale')
    const again = await ask(deal)
    expect(again).not.toBe(id)
    expect((await press(again)).ok).toBe(true)
  })

  it('a Drive file changed after the request: nothing is written', async () => {
    const deal = await dealWith(drive())
    const id = await ask(deal)
    const before = stateOf(deal)
    google.editDriveFile(driveFile, `%PDF-1.7\n% ${Math.random()}\n%%EOF\n`)
    expect(await press(id)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE', error: expect.stringContaining(FILE_CHANGED) } })
    expect(stateOf(deal)).toEqual(before)
  })

  describe('a Drive file ACB reads no content of (Excel, Word, an image)', () => {
    beforeEach(() => google.setDriveFileBytes(driveFile, Buffer.from('PK sheet 1'), EXCEL))
    afterEach(() => google.setDriveFileBytes(driveFile, Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf'))

    it('its content changed after the request: nothing is written', async () => {
      const deal = await dealWith(drive())
      const id = await ask(deal)
      expect((await cardOf(tanaka, id)).glance.reasons.join()).not.toContain(NOT_KEPT)
      const before = stateOf(deal)
      google.editDriveFile(driveFile, 'PK sheet 2')
      expect(await press(id)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE', error: expect.stringContaining(FILE_CHANGED) } })
      expect(stateOf(deal)).toEqual(before)
    })

    it('unchanged, or only renamed there: the OK goes through', async () => {
      const deal = await dealWith(drive())
      const id = await ask(deal)
      google.renameDriveFile(driveFile, '見積書（最新）.xlsx')
      expect((await press(id)).ok).toBe(true)
    })
  })

  it('a Google document whose number alone moved: asked again it is the same one request, and the OK goes through; rewritten, nothing is written', async () => {
    google.setDriveFileBytes(driveFile, Buffer.from('見積 100万円'), 'application/vnd.google-apps.document')
    try {
      const deal = await dealWith(drive())
      const id = await ask(deal)
      const number = google.driveFile(driveFile)!.version
      await services.googleDrive.versionNow(sato, driveFile)
      expect(google.driveFile(driveFile)!.version).toBeGreaterThan(number)
      expect(await ask(deal)).toBe(id)
      expect((await press(id)).ok).toBe(true)
      const again = await ask(deal, 25)
      google.editDriveFile(driveFile, '見積 900万円')
      expect(await press(again)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE', error: expect.stringContaining(FILE_CHANGED) } })
      expect(stateOf(deal).discount).toBe(20)
    } finally { google.setDriveFileBytes(driveFile, Buffer.from('%PDF-1.4\n%%EOF\n'), 'application/pdf') }
  })

  it('a company file moved with its content as it was: the OK goes through; moved and rewritten: nothing is written', async () => {
    const [moved, rewritten] = ['営業部/見積書 1月.md', '営業部/見積書 2月.md']
    const deal = await dealWith({ path: PATH })
    await indexed()
    const id = await ask(deal)
    synced(PATH, { movedTo: moved })
    await indexed()
    expect((await press(id)).ok).toBe(true)
    const again = await ask(deal, 25)
    synced(moved, { movedTo: rewritten })
    await indexed()
    synced(rewritten, '見積 900万円\n')
    expect(await press(again)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE', error: expect.stringContaining(FILE_CHANGED) } })
    expect(stateOf(deal).discount).toBe(20)
  })

  it('gone, with another linked file of the same content: that one is no new place of it', async () => {
    const copy = '営業部/見積書の写し.md'
    synced(PATH, '同じ中身\n')
    synced(copy, '同じ中身\n')
    const deal = await dealWith({ path: PATH }, { path: copy })
    const id = await ask(deal)
    synced(PATH, null)
    expect(await press(id)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
  })

  it('two linked files of the same content, one moved and one deleted: nothing is written', async () => {
    const copy = '営業部/見積書の控え.md'
    const text = `同じ中身 ${Math.random()}\n`
    synced(PATH, text)
    synced(copy, text)
    const deal = await dealWith({ path: PATH }, { path: copy })
    await indexed()
    const id = await ask(deal)
    synced(copy, { movedTo: '営業部/見積書の控え 1月.md' })
    synced(PATH, null)
    await indexed()
    expect(await press(id)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
  })

  it('that a file changed is answered to the one who pressed, never kept where others read it', async () => {
    const deal = await dealWith({ path: PATH })
    const id = await ask(deal)
    synced(PATH, '見積 900万円\n')
    expect(JSON.stringify(await press(id))).toContain(FILE_CHANGED)
    expect(historyOf(id)).not.toContain('ファイル')
    expect((await cardOf(sato, id)).outcome.note).toContain('もう一度お願いしてください')
  })

  it('a file of a private folder, in that folder\'s own repository: unchanged it goes through, changed nothing is written', async () => {
    const path = '役員室/見積書.md'
    // Linked while the folder was everyone's; a private folder of the two afterwards.
    synced(path, '見積 100万円\n')
    const deal = await dealWith({ path })
    const now = new Date().toISOString()
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('okf-board', ?, '役員室', 'folder', 'okf-board-repo', ?)").run(CO, now)
    for (const [id, type, who, may] of [['okf-board-all', 'everyone', null, 0], ['okf-board-sato', 'user', sato.userId, 1], ['okf-board-tanaka', 'user', tanaka.userId, 1]]) {
      db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, 'okf-board', ?, ?, ?, ?, ?)").run(id, CO, type, who, may, may, now)
    }
    privately('見積 100万円\n')
    expect((await press(await ask(deal))).ok).toBe(true)
    const id = await ask(deal, 25)
    privately('見積 900万円\n')
    expect(await press(id)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
    expect(stateOf(deal).discount).toBe(20)
  })

  it('a file only its owner sees (.personal/): never in the request, and nothing of it is told', async () => {
    const own = '営業部/.personal/メモ.md'
    synced(own, `${Math.random()}\n`)
    const deal = await dealWith({ path: own })
    const id = await ask(deal)
    const { canonical } = db.prepare("SELECT canonical FROM fixed_payloads WHERE company_id = ? AND owner_kind = 'approval' AND owner_id = ?").get(CO, id) as { canonical: string }
    expect(JSON.parse(canonical).files).toEqual([])
    for (const who of [sato, tanaka]) expect(JSON.stringify(await cardOf(who, id))).not.toMatch(/personal|ファイル/)
    synced(own, '書き直した\n')
    expect((await press(id)).ok).toBe(true)
  })

  it('another file of the folder changed: the OK goes through', async () => {
    const deal = await dealWith({ path: PATH })
    const id = await ask(deal)
    synced('営業部/ほかの資料.md', `${Math.random()}\n`)
    expect((await press(id)).ok).toBe(true)
  })

  it('Google cannot tell at the press: nothing is written and the request waits; it goes through once Google answers', async () => {
    const deal = await dealWith(drive())
    const id = await ask(deal)
    const before = stateOf(deal)
    const real = services.googleDrive.versionNow
    const spy = vi.spyOn(services.googleDrive, 'versionNow').mockResolvedValue({ kind: 'busy' })
    try {
      const r = await press(id)
      // A conflict (409): the app drops the words of a 5xx.
      expect(r).toMatchObject({ ok: false, kind: 'conflict', body: { code: 'OK_REQUEST_UNCHECKED' } })
      expect(JSON.stringify(r)).not.toContain('ファイル')
      spy.mockResolvedValue({ kind: 'cannot-open' })
      expect(await press(id)).toMatchObject({ ok: false, body: { code: 'OK_REQUEST_UNCHECKABLE' } })
      expect(stateOf(deal)).toEqual(before)
      expect(await askedState(id)).toBe('pending')
      spy.mockImplementation(real)
      expect((await press(id)).ok).toBe(true)
    } finally { spy.mockRestore() }
  })
})

describe('a file whose version the request does not keep', () => {
  it('a request made before versions were kept: the card says so, and it can still be given', async () => {
    const deal = await dealWith({ path: PATH })
    const id = await ask(deal)
    // What an earlier server fixed: the same request without its files.
    const row = db.prepare("SELECT canonical FROM fixed_payloads WHERE company_id = ? AND owner_kind = 'approval' AND owner_id = ? AND version = 1").get(CO, id) as { canonical: string }
    const { files, ...earlier } = JSON.parse(row.canonical)
    expect(files).toEqual([{ path: PATH, blob: git(['-C', bare, 'rev-parse', `main:${PATH}`]).trim() }])
    const canonical = JSON.stringify(earlier)
    db.prepare("INSERT INTO fixed_payloads (company_id, owner_kind, owner_id, version, canonical, hash, created_at) VALUES (?, 'approval', ?, 2, ?, ?, ?)").run(CO, id, canonical, hashCanonical(canonical), new Date().toISOString())
    expect((await cardOf(tanaka, id)).glance.reasons.at(-1)).toContain(NOT_KEPT)
    expect((await press(id)).ok).toBe(true)
    // Decided: nothing more to look at before a press.
    expect((await cardOf(tanaka, id)).glance.reasons.join()).not.toContain(NOT_KEPT)
  })

  it('Google busy as it is asked: the request is made, and the card tells the approver', async () => {
    const deal = await dealWith({ path: PATH }, drive())
    const spy = vi.spyOn(services.googleDrive, 'versionNow').mockResolvedValue({ kind: 'busy' })
    let id: string
    try { id = await ask(deal) } finally { spy.mockRestore() }
    expect((await cardOf(tanaka, id)).glance.reasons.at(-1)).toContain(NOT_KEPT)
    expect((await press(id)).ok).toBe(true)
  })
})

describe('a file the approver does not see', () => {
  const HIDDEN = '人事部/評価.md'
  beforeEach(() => synced(HIDDEN, `評価 ${Math.random()}\n`))

  it('is never told to them when it changed: only that the request no longer stands', async () => {
    const deal = await dealWith({ path: HIDDEN })
    const id = await ask(deal)
    synced(HIDDEN, '書き直した\n')
    const r = await press(id)
    expect(r).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
    expect(JSON.stringify(r)).not.toContain('ファイル')
    expect(JSON.stringify(r)).not.toContain('人事部')
  })

  it('is never told to them on the card when its version is not kept', async () => {
    const deal = await dealWith({ path: HIDDEN })
    synced(HIDDEN, null)
    const id = await ask(deal)
    expect((await cardOf(tanaka, id)).glance.reasons.join()).not.toContain(NOT_KEPT)
    expect((await cardOf(sato, id)).glance.reasons.join()).toContain(NOT_KEPT)
    expect((await press(id)).ok).toBe(true)
  })
})
