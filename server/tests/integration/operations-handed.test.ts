/**
 * Integration Test: rule 1 of the one door (design 「業務の操作の口をひとつに」 12/20, PR ②) on the real services and
 * database — what a plugin hands to its screen (`hands` in plugin.yaml) is all a read answers with or depends on.
 *
 * The plugin hands its screen `deal` with four fields only (not `confidence`, `amount`, `purpose`…) and not
 * `customer` at all. For every read operation the bridge lists (each must have a case here), the answers are taken,
 * then only what the screen may not see is changed — the hidden fields of the deals the person reads, and everything
 * of a deal they cannot read — and the answers must be exactly the same.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `名前-${id}` }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'oh-co'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: 'この画面からはできない操作です' } }
const HANDED = ['stage', 'next_step', 'assignee', 'closed']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'oh-owner', role: 'owner' }
const member = { companyId: CO, userId: 'oh-member', role: 'member' }
const colleague = { companyId: CO, userId: 'oh-colleague', role: 'member' }
let shown: string[] = []
let hidden: string

const HANDS = `
hands:
  bridge:
    deal: { fields: [${HANDED.join(', ')}] }
`
const ACTIONS = `actions:
  set_next:    { label: 次のアクションを決める, from: [open], who: [assignee, ai], args: { next_step: text }, via: [screen, plugin, run] }
---`

const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version: '0.5.0', op, args })

/** Each read operation the bridge lists, asked in the ways a screen asks it (a new read operation adds its cases here). */
const READS: Record<string, () => Array<Record<string, unknown>>> = {
  'records.query': () => [
    { type: 'deal' }, { type: 'deal', countOnly: true }, { type: 'deal', state: ['open'] }, { type: 'deal', text: '案件' },
    { type: 'deal', fields: { stage: 'proposal' } }, { type: 'deal', limit: 1, offset: 1 }, { type: 'deal', sort: { field: 'close_date' } },
    { type: 'deal', fields: { confidence: 'a' } }, { type: 'customer' },
    { type: 'deal', linkedTo: { id: shown[0] } }, { type: 'deal', linkedTo: { id: hidden } }, { type: 'deal', linkedTo: { id: shown[0], hops: 2 } },
    { type: 'deal', link: { name: 'customer', id: hidden } },
  ],
  'records.get': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
}

/** Change what the screen may not see: hidden fields of the deals the person reads, everything of the one they cannot. */
function changeTheUnseen(round: number): void {
  const fieldsOf = (id: string) => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields)
  const setFields = (id: string, f: Json) => db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(JSON.stringify(f), CO, id)
  for (const id of shown) setFields(id, { ...fieldsOf(id), confidence: round % 2 ? 'a' : 'c', amount: 1000 * round, purpose: `見せない目的${round}`, close_date: `2027-0${round}-01` })
  setFields(hidden, { ...fieldsOf(hidden), stage: round % 2 ? 'proposal' : 'final', next_step: `見えない一歩${round}`, assignee: member.userId, confidence: 'a' })
  db.prepare('UPDATE records SET title = ?, summary = ? WHERE company_id = ? AND id = ?').run(`見えない案件${round}`, `見えない${round}`, CO, hidden)
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-oh-shelf-')
  const dir = join(shelfDir, 'sample-flow@0.5.0')
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', 'version: 0.5.0').replace('\nupgrade:', `${HANDS}\nupgrade:`)
  writeFileSync(join(dir, 'plugin.yaml'), yaml)
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8').replace(/\nfinal: \[won, lost\]\n---/, `\nfinal: [won, lost]\n${ACTIONS}`))
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-flow@0.5.0')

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
  // 営業部: only the colleague reads it (and the owner, who reads everything).
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('oh-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('oh-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'oh-r1', 'oh-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'oh-r2', 'oh-s-sales', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.5.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)

  for (const [title, stage] of [['見本の案件A', 'proposal'], ['見本の案件B', 'quote'], ['見本の案件C', 'proposal']]) {
    const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title, fields: { assignee: member.userId, stage, confidence: 'b', purpose: '見せない目的' } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    shown.push(made.value.record.id)
  }
  const h = services.recordEngine.create(colleague, { kind: 'human' }, { type: 'deal', title: '見えない案件', folder: '営業部', fields: { assignee: colleague.userId, stage: 'proposal' } })
  expect(h.ok, JSON.stringify(h)).toBe(true)
  hidden = h.value.record.id
  shown = [...shown]
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('決まり1：画面に渡していない物は、答えにも答えの違いにも出ない', () => {
  it('橋から呼べる読む操作には、どれもここに確かめ方がある', async () => {
    const { OPERATIONS } = await import('../../src/services/operations/registry')
    expect(OPERATIONS.filter(o => o.kind === 'read' && (o.surfaces as readonly string[]).includes('bridge')).map(o => o.name).sort()).toEqual(Object.keys(READS).sort())
  })

  it('見えない中身を変えても答えが変わらない（渡していない欄・読めない記録）', async () => {
    const ask = async () => {
      const out: Record<string, unknown> = {}
      for (const [op, cases] of Object.entries(READS)) for (const args of cases()) out[`${op} ${JSON.stringify(args)}`] = await bridge(member, op, args)
      return out
    }
    changeTheUnseen(1)
    const first = await ask()
    // The answers really read something (not one refusal for all), and what the screen may read.
    const value = (k: string) => (first[k] as Json).value.value
    expect(value('records.query {"type":"deal"}').records.map((r: Json) => r.id).sort()).toEqual([...shown].sort())
    expect(value('records.query {"type":"deal","countOnly":true}')).toEqual({ total: 3, records: [] })
    expect(value('records.query {"type":"deal","fields":{"stage":"proposal"}}').total).toBe(2)
    expect(value('records.query {"type":"deal","limit":1,"offset":1}').records).toHaveLength(1)
    expect(value(`records.get {"recordId":"${shown[0]}"}`).record.id).toBe(shown[0])
    expect(first[`records.get {"recordId":"${hidden}"}`]).toEqual(REFUSED)
    changeTheUnseen(2)
    expect(await ask()).toEqual(first)
    changeTheUnseen(3)
    expect(await ask()).toEqual(first)
  })

  it('渡していない欄は答えに無く、それで探す・並べる・渡していない型を読むのは同じ断り', async () => {
    const all = await bridge(member, 'records.query', { type: 'deal' })
    for (const r of all.value.value.records) expect(Object.keys(r.fields).every((f: string) => HANDED.includes(f)), JSON.stringify(r.fields)).toBe(true)
    expect(JSON.stringify(all)).not.toContain('見せない目的')
    const got = await bridge(member, 'records.get', { recordId: shown[0] })
    expect(Object.keys(got.value.value.record.fields).sort()).toEqual(['assignee', 'stage'])
    expect(await bridge(member, 'records.query', { type: 'deal', fields: { confidence: 'b' } })).toEqual(REFUSED)
    expect(await bridge(member, 'records.query', { type: 'deal', sort: { field: 'close_date' } })).toEqual(REFUSED)
    expect(await bridge(member, 'records.query', { type: 'customer' })).toEqual(REFUSED)
  })

  it('変更の答えにも、渡していない欄は出ない', async () => {
    const v = (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, shown[0]) as Json).version
    const r = await bridge(member, 'records.act', { recordId: shown[0], action: 'set_next', expectedVersion: v, args: { next_step: '見せる一歩' } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(r)).not.toContain('見せない目的')
    expect(r.value.value.entry.changes.map((c: Json) => c.field)).toEqual(['next_step'])
    expect(Object.keys(r.value.value.record.fields).every((f: string) => HANDED.includes(f))).toBe(true)
  })
})
