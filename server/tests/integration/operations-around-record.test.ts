/**
 * Integration Test: what a plugin's screen reads around a record (bridge 4: `records.linked`, `me.person`,
 * `approvals.status`) on the real services and database, for a plugin that hands its screen every field of its own
 * types (no `hands`).
 *
 * Guards (each fails when removed):
 * - a linked record is listed only when the person reads it now, as the core shows it: a heading (kind, title, when,
 *   state), never a field; one they cannot read is neither listed nor told apart by its content;
 * - only from a record of the plugin's types the person reads (else the one refusal);
 * - who is looking is the caller, by name.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `名前-${id}` }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ar-co'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: 'この画面からはできない操作です' } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'ar-owner', role: 'owner' }
const member = { companyId: CO, userId: 'ar-member', role: 'member' }
const colleague = { companyId: CO, userId: 'ar-colleague', role: 'member' }
let deal: string, seen: string, unseen: string, customer: string

const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version: '0.6.0', op, args })

beforeAll(async () => {
  shelfDir = makeTempDir('acb-ar-shelf-')
  const dir = join(shelfDir, 'sample-flow@0.6.0')
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', 'version: 0.6.0').replace('  bridge: 1\n', '  bridge: 4\n'))
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-flow@0.6.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const m of [owner, member, colleague]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  // 営業部: only the colleague reads it (and the owner).
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ar-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ar-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ar-r1', 'ar-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ar-r2', 'ar-s-sales', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.6.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)

  const c = services.recordEngine.create(member, { kind: 'human' }, { type: 'customer', title: '見本の顧客' })
  expect(c.ok, JSON.stringify(c)).toBe(true)
  customer = c.value.record.id
  const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: '見本の案件', fields: { assignee: member.userId, purpose: '見せない目的' }, links: { customer: [customer] } })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  deal = made.value.record.id
  const t = services.recordEngine.create(member, { kind: 'human' }, { type: 'task', title: '見積を送る', fields: { assignee: member.userId }, links: { bundle: [deal] } })
  expect(t.ok, JSON.stringify(t)).toBe(true)
  seen = t.value.record.id
  // A deal of 営業部 for the same customer: only the colleague reads it.
  const u = services.recordEngine.create(colleague, { kind: 'human' }, { type: 'deal', title: '部の中だけの案件', folder: '営業部', fields: { assignee: colleague.userId }, links: { customer: [customer] } })
  expect(u.ok, JSON.stringify(u)).toBe(true)
  unseen = u.value.record.id
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('つながっている物は、本人が今読める物の見出しだけ（records.linked）', () => {
  it('読める案件は見出しだけで並び、読めない案件は出ず、その中身を変えても答えは同じ', async () => {
    const r = await bridge(member, 'records.linked', { recordId: customer })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value).toEqual({
      items: [{ id: deal, kind: 'deal', kindLabel: '案件', title: '見本の案件', at: expect.any(String), state: 'open', stateLabel: null }],
      // (A type that writes no `state_labels` has none: the words for its states are the app's.)
      more: false,
    })
    expect(Object.keys(r.value.value.items[0]).sort()).toEqual(['at', 'id', 'kind', 'kindLabel', 'state', 'stateLabel', 'title'])
    db.prepare('UPDATE records SET title = ? WHERE company_id = ? AND id = ?').run('見えないはずの題', CO, unseen)
    expect(await bridge(member, 'records.linked', { recordId: customer })).toEqual(r)
    // The colleague reads both.
    const theirs = await bridge(colleague, 'records.linked', { recordId: customer })
    expect(theirs.value.value.items.map((i: Json) => i.id).sort()).toEqual([deal, unseen].sort())
  })

  it('プラグインの型の記録だけ：本人が読めても、本体のやること（ほかの型）は出ない（オーナー 12/22）', async () => {
    const r = await bridge(member, 'records.linked', { recordId: deal })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.items.map((i: Json) => [i.kind, i.id])).toEqual([['customer', customer]])
  })

  it('始まりは、プラグインの型の、本人が読める記録だけ（ほかは同じ断り）', async () => {
    expect(await bridge(member, 'records.linked', { recordId: seen })).toEqual(REFUSED)
    expect(await bridge(member, 'records.linked', { recordId: 'deal-0000000000000000' })).toEqual(REFUSED)
    expect(await bridge(member, 'approvals.status', { recordId: seen })).toEqual(REFUSED)
    expect(await bridge(member, 'approvals.status', { recordId: deal })).toEqual({ ok: true, value: { status: 200, value: { approvals: [], approvers: { sales_manager: [] } } } })
  })
})

describe('見ているのは誰か（me.person）', () => {
  it('呼んだ本人の番号と名前', async () => {
    expect(await bridge(member, 'me.person', {})).toEqual({ ok: true, value: { status: 200, value: { id: member.userId, name: `名前-${member.userId}` } } })
    expect(await bridge(colleague, 'me.person', {})).toEqual({ ok: true, value: { status: 200, value: { id: colleague.userId, name: `名前-${colleague.userId}` } } })
  })
})
