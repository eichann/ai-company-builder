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
const HANDED = ['stage', 'next_step', 'assignee', 'closed', 'amount']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'oh-owner', role: 'owner' }
const member = { companyId: CO, userId: 'oh-member', role: 'member' }
const colleague = { companyId: CO, userId: 'oh-colleague', role: 'member' }
const shown: string[] = []
let hidden: string

const HANDS = `
hands:
  bridge:
    deal:
      fields: [${HANDED.join(', ')}]
      create: { fields: [stage, next_step, assignee], place: company }
`
const ACTIONS = `actions:
  set_next:    { label: 次のアクションを決める, from: [open], who: [assignee, ai], args: { next_step: text }, via: [screen, plugin, run] }
---`

// As the app sends a call a person pressed for (a screen of ui.app 3: a change without the mark is refused, door-answers.test.ts).
const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version: '0.5.0', op, args, pressed: true })

/** A `changes.since` cursor taken before the unseen changes (set in the case below). */
let changesStart = ''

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
  // The person's own runs of a record (plugin-runs.test.ts has the rest): the same answer whatever the screen cannot see.
  'runs.list': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  // The plugin's writes on a record (operations-history.test.ts and door-answers have the rest).
  'records.history': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  // The record's own 経緯 of the handed fields (operations-trail.test.ts has the rest).
  'records.trail': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  // Which records changed (door-answers has the paging): ids and versions of readable deals only.
  'changes.since': () => [{ type: 'deal' }, { type: 'deal', cursor: changesStart }, { type: 'customer' }],
  // The member's own mails about a record (outbound-mail.test.ts has the rest): none here, and the same refusal for one they cannot read.
  'records.mails': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  // The outside page (plugin-pages.test.ts has the building of it): this sample brings nothing in, so none for any record.
  'outside.page': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  'records.count': () => [
    { type: 'deal' }, { type: 'deal', by: 'stage' }, { type: 'deal', by: 'assignee', state: ['open'] }, { type: 'deal', fields: { stage: 'proposal' } },
    { type: 'deal', by: 'confidence' }, { type: 'deal', fields: { purpose: 'x' } }, { type: 'customer' },
  ],
  'records.sum': () => [
    { type: 'deal', field: 'amount' }, { type: 'deal', field: 'amount', by: 'stage' }, { type: 'deal', field: 'amount', fields: { stage: 'quote' } },
    { type: 'deal', field: 'amount', by: 'owner' }, { type: 'deal', field: 'stage' },
  ],
  'people.names': () => [{ ids: [member.userId, colleague.userId, owner.userId, 'oh-nobody'] }, { ids: [colleague.userId] }],
  'me.roles': () => [{}],
  'records.linked': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  'me.person': () => [{}],
  'approvals.status': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  'records.made_files': () => [...shown.map(recordId => ({ recordId })), { recordId: hidden }],
  // Only the state of a request the person made from this plugin: none here, so the one refusal whatever the unseen.
  // The OKs a change would need: the same answer whatever the screen cannot see (rules there are named only as `more`).
  'records.ok_needed': () => [...shown, hidden].map(recordId => ({ recordId, action: 'set_next', input: { args: { next_step: '電話する' } } })),
  'records.ok_status': () => [{ approvalId: 'approval-0123456789abcdef' }, { approvalId: shown[0] }],
}

/** Change what the screen may not see: hidden fields of the deals the person reads, everything of the one they cannot. */
function changeTheUnseen(round: number): void {
  const fieldsOf = (id: string) => JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields)
  const setFields = (id: string, f: Json) => db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(JSON.stringify(f), CO, id)
  for (const id of shown) setFields(id, { ...fieldsOf(id), confidence: round % 2 ? 'a' : 'c', purpose: `見せない目的${round}`, close_date: `2027-0${round}-01`, owner: round % 2 ? colleague.userId : owner.userId })
  setFields(hidden, { ...fieldsOf(hidden), stage: round % 2 ? 'proposal' : 'final', next_step: `見えない一歩${round}`, assignee: round % 2 ? member.userId : colleague.userId, confidence: 'a', amount: 7_000_000 * round })
  db.prepare('UPDATE records SET title = ?, summary = ? WHERE company_id = ? AND id = ?').run(`見えない案件${round}`, `見えない${round}`, CO, hidden)
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-oh-shelf-')
  const dir = join(shelfDir, 'sample-flow@0.5.0')
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', 'version: 0.5.0').replace('\nupgrade:', `${HANDS}\nupgrade:`).replace('  bridge: 1\n', '  bridge: 4\n  app: 3\n')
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
  // Amounts (money is never written by a create: set as the import would).
  shown.forEach((id, i) => {
    const f = JSON.parse((db.prepare('SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).fields)
    db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(JSON.stringify({ ...f, amount: [100_000, 250_000, null][i] }), CO, id)
  })
  expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [member.userId] })).ok).toBe(true)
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
      for (const [op, cases] of Object.entries(READS)) for (const args of cases()) out[`${op} ${JSON.stringify(op === 'changes.since' && args.cursor ? { ...args, cursor: 'start' } : args)}`] = sealedAway(await bridge(member, op, args))
      return out
    }
    // A sealed cursor differs on every answer (a new random start each time), so it says nothing; set aside here.
    const sealedAway = (r: Json) => (r.ok && typeof r.value?.value?.cursor === 'string' ? { ...r, value: { ...r.value, value: { ...r.value.value, cursor: 'sealed' } } } : r)
    changesStart = (await bridge(member, 'changes.since', { type: 'deal' })).value.value.cursor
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
    // Counts, sums, names and roles from what the screen reads only.
    expect(value('records.count {"type":"deal","by":"stage"}')).toEqual({ total: 3, groups: [{ value: 'proposal', count: 2 }, { value: 'quote', count: 1 }] })
    expect(value('records.sum {"type":"deal","field":"amount"}')).toEqual({ total: 350_000, count: 2 })
    expect(value('records.sum {"type":"deal","field":"amount","by":"stage"}')).toEqual({ total: 350_000, count: 2, groups: [{ value: 'quote', total: 250_000, count: 1 }, { value: 'proposal', total: 100_000, count: 1 }] })
    expect(value(`people.names {"ids":["${member.userId}","${colleague.userId}","${owner.userId}","oh-nobody"]}`)).toEqual({ people: { [member.userId]: `名前-${member.userId}` } })
    expect(value('me.roles {}')).toEqual({ roles: ['sales_manager'] })
    expect(value('changes.since {"type":"deal","cursor":"start"}')).toEqual({ changed: [], cursor: 'sealed', more: false })
    expect(value('me.person {}')).toEqual({ id: member.userId, name: `名前-${member.userId}` })
    expect(value(`records.linked {"recordId":"${shown[0]}"}`)).toEqual({ items: [], more: false })
    expect(value(`approvals.status {"recordId":"${shown[0]}"}`)).toEqual({ approvals: [], approvers: { sales_manager: [`名前-${member.userId}`] } })
    for (const op of ['records.linked', 'approvals.status']) expect(first[`${op} {"recordId":"${hidden}"}`], op).toEqual(REFUSED)
    for (const k of ['records.count {"type":"deal","by":"confidence"}', 'records.count {"type":"deal","fields":{"purpose":"x"}}', 'records.count {"type":"customer"}',
      'records.sum {"type":"deal","field":"amount","by":"owner"}', 'records.sum {"type":"deal","field":"stage"}']) expect(first[k], k).toEqual(REFUSED)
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
    expect(Object.keys(got.value.value.record.fields).sort()).toEqual(['amount', 'assignee', 'stage'])
    expect(await bridge(member, 'records.query', { type: 'deal', fields: { confidence: 'b' } })).toEqual(REFUSED)
    expect(await bridge(member, 'records.query', { type: 'deal', sort: { field: 'close_date' } })).toEqual(REFUSED)
    expect(await bridge(member, 'records.query', { type: 'customer' })).toEqual(REFUSED)
  })

  it('作った物（records.made_files）は画面に渡した型の記録だけ。読めない記録・渡していない型は同じ断り（係 C3）', async () => {
    expect(await bridge(member, 'records.made_files', { recordId: shown[0] })).toMatchObject({ ok: true, value: { value: { files: [] } } })
    expect(await bridge(member, 'records.made_files', { recordId: hidden })).toEqual(REFUSED)
    expect(await bridge(member, 'records.made_files', { recordId: 'deal-0000000000000000' })).toEqual(REFUSED)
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

describe('作るのは、プラグインが宣言した作り方だけ（records.create）', () => {
  const dealCount = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'deal'").get(CO) as Json).n as number
  const make = (m: Json, args: Json) => bridge(m, 'records.create', { type: 'deal', title: '画面から作った案件', requestId: 'req-create-0001', ...args })

  it('宣言した欄だけで、本人として会社全体に作り、画面に渡す欄だけを答える', async () => {
    const n = dealCount()
    const r = await make(member, { fields: { stage: 'proposal', assignee: member.userId } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(dealCount()).toBe(n + 1)
    const rec = r.value.value.record
    expect(Object.keys(rec.fields).every((f: string) => HANDED.includes(f))).toBe(true)
    expect(rec.fields.stage).toBe('proposal')
    const row = db.prepare('SELECT folder, personal_owner FROM records WHERE company_id = ? AND id = ?').get(CO, rec.id) as Json
    expect(row).toEqual({ folder: null, personal_owner: null })
    // The ledger says the person made it from the plugin's screen.
    const ledger = db.prepare("SELECT actor_id, via FROM record_ledger WHERE company_id = ? AND record_id = ? AND action = 'create'").get(CO, rec.id) as Json
    expect(ledger.actor_id).toBe(member.userId)
    expect(String(ledger.via)).toContain('sample-flow')
  })

  it('同じ頼みの番号でもう一度呼んでも、2件目は作らずに同じ記録を返す（別の人の同じ番号は別の頼み）', async () => {
    // Made here or by the test above: either way, the second call below is a retry.
    expect((await make(member, { fields: { stage: 'proposal', assignee: member.userId } })).ok).toBe(true)
    const n = dealCount()
    const again = await make(member, { fields: { stage: 'proposal', assignee: member.userId } })
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect(again.value.value.reused).toBe(true)
    expect(dealCount()).toBe(n)
    const other = await make(owner, { fields: { stage: 'quote' } })
    expect(other.ok, JSON.stringify(other)).toBe(true)
    expect(other.value.value.reused).toBeUndefined()
    expect(dealCount()).toBe(n + 1)
  })

  it('宣言にない欄・つながり・置き場所、宣言の無い型は、何も作らずに同じ断り（番号の無い呼び出しは、足りない引数の名前）', async () => {
    const n = dealCount()
    expect(await make(member, { requestId: 'req-create-0002', fields: { confidence: 'a' } })).toEqual(REFUSED)
    expect(await make(member, { requestId: 'req-create-0003', fields: { amount: 5 } })).toEqual(REFUSED)
    expect(await make(member, { requestId: 'req-create-0004', links: { customer: shown[0] } })).toEqual(REFUSED)
    expect(await make(member, { requestId: 'req-create-0005', folder: '営業部' })).toEqual(REFUSED)
    expect(await bridge(member, 'records.create', { type: 'customer', title: '顧客', requestId: 'req-create-0006' })).toEqual(REFUSED)
    expect(await bridge(member, 'records.create', { type: 'deal', title: '番号なし' })).toEqual({ ok: false, kind: 'bad-request', body: { error: 'requestId', code: 'BAD_REQUEST' } })
    expect(dealCount()).toBe(n)
  })
})

describe('作った記録が消された後に、同じ頼みの番号でもう一度呼んでも', () => {
  it('作り直さず、同じ断りを返す（消えた記録があるとは言わない）', async () => {
    const args = { type: 'deal', title: '消される案件', requestId: 'req-create-0009', fields: { stage: 'proposal' } }
    const made = await bridge(member, 'records.create', args)
    expect(made.ok, JSON.stringify(made)).toBe(true)
    db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(ts(), CO, made.value.value.record.id)
    const n = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'deal'").get(CO) as Json).n
    expect(await bridge(member, 'records.create', args)).toEqual(REFUSED)
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'deal'").get(CO) as Json).n).toBe(n)
  })
})

/** The type in force from here on: `field` marked `on_create: refuse`, as a later version of the plugin's type says it. */
async function markNotOnCreate(company: string, field: string): Promise<void> {
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { canonicalTypeJson } = await import('../../../shared/core/record-types')
  const records = sqliteCompanyData(db).forCompany(company).records
  const def = services.records.typeOf({ companyId: company, userId: member.userId, role: 'member' }, 'deal')
  const next = { ...def, version: def.version + 1, fields: { ...def.fields, [field]: { ...def.fields[field], onCreate: 'refuse' } } }
  records.insertTypeVersion({ name: 'deal', version: next.version, definition: canonicalTypeJson(next), source: 'plugin', commitSha: null, createdAt: ts() })
}

describe('作る時に入れられない欄（on_create: refuse）と、プラグインの画面', () => {
  const make = (n: number, fields: Json) => bridge(member, 'records.create', { type: 'deal', title: '作る時の欄', requestId: `req-oncreate-${n}`, fields })
  it('前の版の画面が create に書いていても、型に印が付いた後は断り、何も作らない', async () => {
    expect((await make(1, { stage: 'proposal' })).ok).toBe(true)
    await markNotOnCreate(CO, 'stage')
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ?').get(CO) as Json).n
    const before = count()
    expect(await make(2, { stage: 'proposal' })).toMatchObject({ ok: false, body: { code: 'FIELD_NOT_ON_CREATE' } })
    expect(count()).toBe(before)
    expect((await make(3, { next_step: '電話' })).ok).toBe(true)
  })
})

describe('記録の「変わった」は台帳の書いた順で数え、読める記録だけを、取りこぼさずに知らせる', () => {
  it('records.changesAfter: every change after the cursor once, across steps and calls, in the order written, whatever its time', async () => {
    const first = services.records.changesAfter(member, 'deal', null, 200)
    expect(first.value).toMatchObject({ records: [], more: false })
    const made: string[] = []
    for (let i = 0; i < 450; i++) {
      const r = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: `変わった案件${i}`, fields: { assignee: member.userId } })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      made.push(r.value.record.id)
    }
    // Written last, but with a time before all the others (a time taken before an await, or the clock set back).
    // The first one changes again after the others (its second change two steps of 200 later): told once, last.
    { const a = await services.recordEngine.act(member, { kind: 'human' }, made[0], 'set_next', { args: { next_step: '電話' }, expectedVersion: 1 }); expect(a.ok, JSON.stringify(a)).toBe(true) }
    const late = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: '遅れて書いた案件', fields: { assignee: member.userId } }).value.record.id
    db.prepare('UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ?').run('2000-01-01T00:00:00.000Z', CO, late)
    db.prepare('UPDATE record_state SET updated_at = ? WHERE company_id = ? AND record_id = ?').run('2000-01-01T00:00:00.000Z', CO, late)
    // The colleague's deal in 営業部 changes too: never told to the member.
    const hiddenMade = services.recordEngine.create(colleague, { kind: 'human' }, { type: 'deal', title: '見えない新しい案件', folder: '営業部', fields: { assignee: colleague.userId } }).value.record.id
    const told: string[] = []
    let cursor = first.value.cursor
    for (let more = true, n = 0; more && n < 10; n++) {
      const r = services.records.changesAfter(member, 'deal', cursor, 200)
      expect(r.ok).toBe(true)
      if (n === 0) expect(r.value.more).toBe(true)
      told.push(...r.value.records.map((x: Json) => x.id))
      cursor = r.value.cursor
      more = r.value.more
    }
    // Across calls a record changed again is told again (the screen tells by its version); within one call once, at its last change.
    expect(told).toEqual([...made, made[0], late])
    expect(services.records.changesAfter(member, 'deal', first.value.cursor, 1000).value.records.map((x: Json) => x.id)).toEqual([...made.slice(1), made[0], late])
    expect(told).not.toContain(hiddenMade)
    // Nothing since: nothing told, the same cursor.
    expect(services.records.changesAfter(member, 'deal', cursor, 200).value).toEqual({ records: [], cursor, more: false })
    // The colleague is told of their own.
    const theirs = services.records.changesAfter(colleague, 'deal', first.value.cursor, 1000)
    const all: string[] = [...theirs.value.records.map((x: Json) => x.id)]
    for (let c = theirs.value.cursor, more = theirs.value.more; more;) { const r = services.records.changesAfter(colleague, 'deal', c, 1000); all.push(...r.value.records.map((x: Json) => x.id)); c = r.value.cursor; more = r.value.more }
    expect(all).toContain(hiddenMade)
  })

  it('a number past the ledger (a cursor from before a restore) starts from now, so the next change is told', () => {
    const now = services.records.changesAfter(member, 'deal', null, 200).value.cursor
    expect(services.records.changesAfter(member, 'deal', now + 1_000_000, 200).value).toEqual({ records: [], cursor: now, more: false })
    const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: '戻した後の案件', fields: { assignee: member.userId } }).value.record.id
    expect(services.records.changesAfter(member, 'deal', now, 200).value.records.map((x: Json) => x.id)).toEqual([made])
  })

  it('through the bridge the cursor is sealed: no ledger number shows, and one given to another person or type, or made up, is refused', async () => {
    const first = await bridge(member, 'changes.since', { type: 'deal' })
    expect(first.ok).toBe(true)
    const cursor = first.value.value.cursor as string
    expect(cursor).not.toMatch(/^\d+$/)
    const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: '封をした後の案件', fields: { assignee: member.userId } }).value.record.id
    const next = await bridge(member, 'changes.since', { type: 'deal', cursor })
    expect(next.value.value.changed.map((x: Json) => x.id)).toEqual([made])
    expect(next.value.value.cursor).not.toMatch(/^\d+$/)
    for (const [who, args] of [
      [colleague, { type: 'deal', cursor }],
      [member, { type: 'customer', cursor }],
      [member, { type: 'deal', cursor: '0' }],
      // Changed in the middle: the last characters of base64 carry unused bits, so another spelling there can be the same bytes.
      [member, { type: 'deal', cursor: cursor.slice(0, 20) + (cursor[20] === 'A' ? 'B' : 'A') + cursor.slice(21) }],
    ] as const) expect(await bridge(who, 'changes.since', args)).toMatchObject({ ok: false, body: { code: 'PLUGIN_BRIDGE_REFUSED' } })
  })

  it('with the records switched off, even the first call is refused', () => {
    expect(services.records.updateSettings(owner, { enabled: false }).ok).toBe(true)
    try {
      expect(services.records.changesAfter(member, 'deal', null, 200)).toMatchObject({ ok: false, body: { code: 'RECORDS_DISABLED' } })
    } finally {
      expect(services.records.updateSettings(owner, { enabled: true }).ok).toBe(true)
    }
  })
})
