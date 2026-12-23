/**
 * Integration Test: `compute.document` through the operations door, on the real shelf, services and database — a
 * screen names a record and a document, and gets the approved version's page filled with what the member reads now.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'od-co'
const ts = () => new Date().toISOString()
const FIXTURE = join(__dirname, '../fixtures/plugins/sample-flow')
const FLOW = `
compute:
  quote_total:
    label: 見積もりの金額
    input: { seats: { kind: number } }
    output:
      total: { kind: number }
      lines: { kind: list, of: { name: text, price: number } }
    function: functions/quote.js
documents:
  quote: { label: 見積書, type: deal, template: ui/quote.html, compute: quote_total, input: { seats: seats } }
`
const FN = 'function compute(input) {\n  return { total: input.seats === 999 ? null : input.seats * 1000, lines: [{ name: "基本", price: input.seats * 1000 }] }\n}\n'
const PAGE = '<!doctype html><html><head><title>見積書</title></head><body><p data-acb-value="field.next_step"></p><template data-acb-each="answer.lines"><p data-acb-value="item.name"></p></template><b data-acb-value="answer.total"></b></body></html>'

let services: Json
let db: Json
let shelfDir: string
let deal: string
let hidden: string
const owner = { companyId: CO, userId: 'od-owner', role: 'owner' }
const member = { companyId: CO, userId: 'od-member', role: 'member' }
const colleague = { companyId: CO, userId: 'od-colleague', role: 'member' }

const ask = (args: Json, who: Json = member) => services.operationsDoor.bridge(who, { pluginId: 'sample-flow', version: '0.6.0', op: 'compute.document', args })
const make = (who: Json, title: string, fields: Json, folder?: string): string => {
  const r = services.recordEngine.create(who, { kind: 'human' }, { type: 'deal', title, ...(folder ? { folder } : {}), fields: { assignee: who.userId, ...fields } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.record.id
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-od-shelf-')
  const dir = join(shelfDir, 'sample-flow@0.6.0')
  cpSync(FIXTURE, dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', 'version: 0.6.0').replace('\nupgrade:', `${FLOW}\nupgrade:`).replace('  bridge: 1\n', '  bridge: 4\n'))
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8').replace('\nlinks:\n', '\n  seats: { label: 席数, kind: number, source: server }\nlinks:\n'))
  mkdirSync(join(dir, 'functions'))
  writeFileSync(join(dir, 'functions', 'quote.js'), FN)
  writeFileSync(join(dir, 'ui', 'quote.html'), PAGE)
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(['sample-flow@0.6.0'])

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const m of [owner, member, colleague]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  }
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.6.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('od-d', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('od-s', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'od-r1', 'od-s', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'od-r2', 'od-s', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  deal = make(member, '見本の案件A', { seats: 12, next_step: '株式会社みほん 御中' })
  hidden = make(colleague, '見えない案件', { seats: 5, next_step: 'x' }, '営業部')
}, 60_000)

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('compute.document：記録から資料を1つ作る', () => {
  it('記録の欄と、サーバーが計算した金額が入ったページを返し、何から作ったかを添える', async () => {
    const r = await ask({ recordId: deal, document: 'quote' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const value = r.value.value
    expect(value.html).toContain('<p>株式会社みほん 御中</p><p>基本</p><b>12,000</b>')
    expect(value).toMatchObject({ name: '見積書_見本の案件A', from: { recordId: deal, pluginVersion: '0.6.0', compute: 'quote_total' } })
  })
  it('値を渡すことはできない', async () => {
    const r = await ask({ recordId: deal, document: 'quote', values: { total: 1 } })
    expect(r.ok).toBe(false)
  })
  it('読めない記録・無い資料は、同じ一つの断り', async () => {
    const unseen = await ask({ recordId: hidden, document: 'quote' })
    expect(unseen).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
    expect(await ask({ recordId: deal, document: 'other' })).toEqual(unseen)
    expect((await ask({ recordId: hidden, document: 'quote' }, colleague)).ok).toBe(true)
  })
  it('空の欄があれば作らず、どの欄かを言う', async () => {
    const r = await ask({ recordId: make(member, '席数なし', { next_step: 'x' }), document: 'quote' })
    expect(r).toMatchObject({ ok: false, body: { code: 'DOCUMENT_EMPTY' } })
    expect(r.body.error).toContain('「席数」')
  })
  it('関数が答えられない時（当たる行が無くて null）は、作らない', async () => {
    const r = await ask({ recordId: make(member, '単価なし', { seats: 999, next_step: 'x' }), document: 'quote' })
    expect(r).toMatchObject({ ok: false, body: { code: 'DOCUMENT_EMPTY' } })
  })
  it('計算している間に記録が変わったら、古い金額の資料を渡さない', async () => {
    const id = make(member, '途中で変わる', { seats: 1, next_step: 'x' })
    // The function runs in a process of its own: written over and over, the record is another one by its answer.
    const bump = db.prepare('UPDATE record_state SET version = version + 1 WHERE company_id = ? AND record_id = ?')
    const writing = setInterval(() => { bump.run(CO, id) }, 1)
    const answer = await ask({ recordId: id, document: 'quote' })
    clearInterval(writing)
    expect(answer).toMatchObject({ ok: false, body: { code: 'DOCUMENT_CHANGED' } })
  })
})
