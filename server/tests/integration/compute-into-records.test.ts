/**
 * A 業務の関数's answer in a record the member's AI writes (`computed` on POST /api/records-ai/item and …/actions/:action,
 * routes/record-ai-computed.ts), on the real app, shelf and database. Two unlike subjects by their declarations
 * alone: whom a discount needs the OK of (a table, into a new record), and how far a bill is from its order (a function
 * over records, by an action).
 *
 * Guards:
 * - the server puts the value in: the answer computed now, as the member, the one the AI was given — else nothing is written;
 *   what the function read changed since, too;
 * - the body never holds the value: a server that does not look at `computed` writes no such value;
 * - a write without `computed` (an older app's) is as before and is never called a computation's answer;
 * - none for an empty input, a list, an empty or unknown value, or a field the AI wrote itself;
 * - a refusal is the same whether the plugin is missing, not the member's or not in the step, and never tells what the
 *   member cannot read;
 * - 経緯 names the field and the function, for a field the reader is shown (the function only to who uses its plugin), and
 *   opens past a row that cannot be read; a row from before stays as it was.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'ci-co'
const ts = () => new Date().toISOString()
const FIXTURE = join(__dirname, '../fixtures/plugins/sample-flow')

const manifest = (id: string, types: string, compute: string) => `id: ${id}
label: 見本
version: 0.1.0
kind: official
contract: 2
description: 見本
types: [${types}]
ui:
  bridge: 3
  tab: { label: 見本, icon: Briefcase, entry: ui/index.html }
compute:
${compute}`
const DISCOUNT = `  approver_of:
    label: 値引きの承認
    input:
      rate: { kind: number, label: 値引き率（%） }
    output:
      needed: { kind: boolean }
      approver: { kind: text }
    table:
      rows:
        - when: { rate: { gt: 15 } }
          then: { needed: true, approver: 部長 }
      otherwise: { needed: false, approver: "" }
`
const MATCH = `  difference:
    label: 発注との差
    input:
      number: { kind: text, label: 発注番号 }
    reads: [purchase, bill]
    output:
      difference: { kind: number }
      bills: { kind: list, of: { bill: record } }
    function: functions/difference.js
`
const DIFFERENCE = `function compute(input, rows) {
  const sum = list => list.filter(r => r.fields.number === input.number).reduce((n, r) => n + r.fields.total, 0)
  return { difference: sum(rows.bill) - sum(rows.purchase), bills: rows.bill.map(b => ({ bill: b.id })) }
}
`
const type = (label: string, fields: string, actions = '') => `---
label: ${label}
version: 1
storage: server
fields:
  title:  { label: 件名, kind: text, source: file }
${fields}states: [open, closed]
initial: open
final: [closed]
${actions}---
# ${label}
`
const MONEY = '  number: { label: 発注番号, kind: text, source: server }\n  total:  { label: 金額, kind: number, source: server }\n'

let services: Json, db: Json, app: Json
let shelfDir: string
const owner = { companyId: CO, userId: 'ci-owner', role: 'owner' }
const member = { companyId: CO, userId: 'ci-member', role: 'member' }
const colleague = { companyId: CO, userId: 'ci-colleague', role: 'member' }

async function http(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const res: Response = await app.request(opts.path, {
    method: opts.method, headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
let n = 0
async function tokenOf(who: Json): Promise<string> {
  const t = await http({ user: who.userId, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: `conv-ci-${++n}`, agent: 'claude-code', scope: 'act' } })
  expect(t.status, JSON.stringify(t.body)).toBe(201)
  return t.body.data.token
}
const make = (who: Json, t: string, title: string, fields: Json, folder?: string): string => {
  const r = services.recordEngine.create(who, { kind: 'human' }, { type: t, title, fields, ...(folder ? { folder } : {}) })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.record.id
}
const kept = () => db.prepare('SELECT name, target, target_version, fields, answer, user_id FROM compute_confirmations').all() as Json[]
const count = (t: string) => (db.prepare('SELECT count(*) AS n FROM records WHERE type = ?').get(t) as { n: number }).n
const fieldsOf = (id: string) => services.records.detailNow(owner, id).value.record.fields

const APPROVER = { plugin: 'sample-discount', name: 'approver_of', input: { rate: 20 }, answer: { needed: true, approver: '部長' }, fields: { approver: 'approver' } }
const propose = (token: string, computed: unknown, fields: Json = {}) =>
  http({ token, method: 'POST', path: '/api/records-ai/item', body: { type: 'discount', title: '値引きのお願い', folder: '経理部', fields, computed } })
let bill: string
const set = (token: string, computed: unknown, args: Json = {}, expectedVersion = 1) =>
  http({ token, method: 'POST', path: `/api/records-ai/item/${bill}/actions/set_difference`, body: { expectedVersion, args, computed } })
const difference = (value: number, bills: string[] = [bill]) => ({ plugin: 'sample-match', name: 'difference', input: { number: 'P-1' }, answer: { difference: value, bills: bills.map(b => ({ bill: b })) }, fields: { difference: 'difference' } })

beforeAll(async () => {
  shelfDir = makeTempDir('acb-ci-shelf-')
  for (const [id, files] of Object.entries({
    'sample-discount': { 'plugin.yaml': manifest('sample-discount', 'discount', DISCOUNT), 'types/discount.md': type('値引き', '  approver: { label: 承認する人, kind: text, source: server }\n  memo: { label: メモ, kind: text, source: server }\n') },
    'sample-match': {
      'plugin.yaml': manifest('sample-match', 'purchase, bill', MATCH), 'types/purchase.md': type('発注', MONEY),
      'types/bill.md': type('届いた請求', `${MONEY}  difference: { label: 差額, kind: number, source: server }\n`, 'actions:\n  set_difference: { label: 差額を書く, from: [open], who: [anyone, ai], args: { difference: number } }\n'),
      'functions/difference.js': DIFFERENCE,
    },
  })) {
    const dir = join(shelfDir, `${id}@0.1.0`)
    for (const d of ['types', 'functions', 'ui']) mkdirSync(join(dir, d), { recursive: true })
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text)
    writeFileSync(join(dir, 'ui/index.html'), readFileSync(join(FIXTURE, 'ui/index.html'), 'utf8'))
    cpSync(join(FIXTURE, 'ui/assets'), join(dir, 'ui/assets'), { recursive: true })
  }
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-discount@0.1.0', 'sample-match@0.1.0']))
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  ensureCoreTypes(companyData.forCompany(CO).records, ts())
  for (const m of [owner, member, colleague]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  }
  for (const id of ['sample-discount', 'sample-match']) {
    expect((await services.plugins.install(owner, id, { version: '0.1.0', keyId: null })).ok, id).toBe(true)
    expect((await services.plugins.setEnabled(owner, id, { enabled: true })).ok, id).toBe(true)
  }
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ci-d2', CO, '経理部', '経理部', ts(), ts())
  // 営業部: only the colleague reads it (and the owner).
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ci-d', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ci-s', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ci-r1', 'ci-s', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ci-r2', 'ci-s', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
})
beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  db.prepare('DELETE FROM compute_confirmations').run()
  db.prepare(`DELETE FROM records WHERE type IN ('discount', 'purchase', 'bill')`).run()
  make(member, 'purchase', '机', { number: 'P-1', total: 30000 })
  bill = make(member, 'bill', '机の請求', { number: 'P-1', total: 30500, difference: 1 })
})
afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('計算の答えは、サーバーが記録に入れる', () => {
  it('表の答えを新しい記録に、関数の答えを操作で記録に入れ、経緯に計算の名前が出る', async () => {
    const token = await tokenOf(member)
    const made = await propose(token, APPROVER, { memo: 'お得意さまです' })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    const id = made.body.data.record.id
    expect(fieldsOf(id)).toMatchObject({ approver: '部長', memo: 'お得意さまです' })
    const acted = await set(token, difference(500))
    expect(acted.status, JSON.stringify(acted.body)).toBe(200)
    expect(fieldsOf(bill).difference).toBe(500)
    expect(kept()).toMatchObject([
      { name: 'approver_of', target: id, target_version: 1, fields: '{"approver":"approver"}', user_id: member.userId },
      { name: 'difference', target: bill, target_version: 2, fields: '{"difference":"difference"}' },
    ])
    const history = async (who: Json, record: string) => (await http({ user: who.userId, method: 'GET', path: `/api/companies/${CO}/records/item/${record}/history` })).body.data.entries
    expect((await history(colleague, id)).map((e: Json) => e.computed)).toEqual([[{ field: 'approver', label: '値引きの承認' }]])
    expect((await history(member, bill)).map((e: Json) => [e.version, e.computed])).toEqual(expect.arrayContaining([[1, undefined], [2, [{ field: 'difference', label: '発注との差' }]]]))
    // Twice: the version the AI saw is no longer the record's.
    expect((await set(token, difference(500))).status).toBe(409)
    expect(kept()).toHaveLength(2)
  })

  it('AI の言う答えが今の答えと違えば、何も書かない', async () => {
    const token = await tokenOf(member)
    const before = count('discount')
    for (const r of [await propose(token, { ...APPROVER, answer: { needed: true, approver: '課長' } }), await set(token, difference(0))]) {
      expect(r, JSON.stringify(r.body)).toMatchObject({ status: 409, body: { code: 'COMPUTE_CHANGED' } })
    }
    expect([count('discount'), fieldsOf(bill).difference, kept()]).toEqual([before, 1, []])
  })

  it('計算した後、書く直前に、読んだ記録が変わったら書かない', async () => {
    const token = await tokenOf(member)
    const act = services.recordEngine.act
    vi.spyOn(services.recordEngine, 'act').mockImplementation((...a: Json[]) => { make(member, 'purchase', '机の追加', { number: 'P-1', total: 100 }); return act(...a) })
    expect(await set(token, difference(500))).toMatchObject({ status: 409, body: { code: 'COMPUTE_CHANGED' } })
    const create = services.recordEngine.createByAi
    vi.spyOn(services.recordEngine, 'createByAi').mockImplementation((...a: Json[]) => { make(member, 'purchase', '机の追加', { number: 'P-1', total: 100 }); return create(...a) })
    const r = await http({ token, method: 'POST', path: '/api/records-ai/item', body: { type: 'bill', title: '写し', folder: '経理部', computed: difference(400) } })
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 409, body: { code: 'COMPUTE_CHANGED' } })
    expect([count('bill'), fieldsOf(bill).difference, kept()]).toEqual([1, 1, []])
  })

  it('`computed` を見ない古いサーバーでも、確かめていない答えは書かれない（値は体に入っていない）', async () => {
    const actor = { kind: 'ai', source: 'claude-code', conversationId: 'c', runId: null }
    const r = await services.recordEngine.act(member, actor, bill, 'set_difference', { expectedVersion: 1, args: {}, computed: difference(999) })
    expect(r).toMatchObject({ ok: false, body: { code: 'ARG_REQUIRED' } })
    const made = services.recordEngine.createByAi(member, actor, { type: 'discount', title: '値引き', folder: '経理部', fields: {}, computed: { ...APPROVER, answer: { needed: true, approver: '偽の人' } } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    expect(fieldsOf(made.value.record.id).approver ?? null).toBeNull()
    expect([fieldsOf(bill).difference, kept()]).toEqual([1, []])
  })

  it('`computed` を送らない古いアプリの書き込みは今までどおりで、計算の答えとは残らない', async () => {
    const token = await tokenOf(member)
    const made = await propose(token, undefined, { approver: '課長' })
    expect([made.status, (await set(token, undefined, { difference: 3 })).status], JSON.stringify(made.body)).toEqual([201, 200])
    const id = made.body.data.record.id
    expect([fieldsOf(id).approver, fieldsOf(bill).difference, kept()]).toEqual(['課長', 3, []])
    for (const r of [id, bill]) {
      const h = await http({ user: member.userId, method: 'GET', path: `/api/companies/${CO}/records/item/${r}/history` })
      expect(h.body.data.entries.filter((e: Json) => e.computed)).toEqual([])
    }
  })

  it('空の値の計算・並び・空の答え・無い値・AI が自分でも値を書いた欄は断る', async () => {
    const token = await tokenOf(member)
    const before = count('discount')
    const no = { needed: false, approver: '' }
    for (const [computed, code, fields] of [
      [{ ...APPROVER, input: { rate: null }, answer: no }, 'COMPUTE_INPUT_EMPTY'],
      [{ ...APPROVER, input: { rate: 5 }, answer: no }, 'COMPUTE_FIELD'],
      [{ ...APPROVER, fields: { approver: 'nothing' } }, 'COMPUTE_FIELD'],
      [{ ...APPROVER, fields: { approver: 'constructor' } }, 'COMPUTE_FIELD'],
      [APPROVER, 'COMPUTE_FIELD', { approver: '課長' }],
      ['approver', 'COMPUTE_FIELD'],
    ] as const) {
      const r = await propose(token, computed, fields ?? {})
      expect([r.status >= 400, r.body.code], JSON.stringify([computed, r.body])).toEqual([true, code])
    }
    expect((await set(token, { ...difference(500), fields: { difference: 'bills' } })).body.code).toBe('COMPUTE_FIELD')
    for (const bad of [{ ...APPROVER, fields: {} }, { ...APPROVER, answer: undefined }]) expect((await propose(token, bad)).status).toBeGreaterThanOrEqual(400)
    expect([count('discount'), kept()]).toEqual([before, []])
  })

  it('計算は本人が見られる記録だけで行い、断りの文は、使えない計算・無い計算を言い分けず、見られない記録のことも言わない', async () => {
    const hidden = make(colleague, 'bill', '見えない請求', { number: 'P-1', total: 7 }, '営業部')
    const token = await tokenOf(member)
    // The answer with the hidden bill in it is not this member's: nothing written, and the words are the ones of any change.
    const guessed = await set(token, difference(507, [bill, hidden]))
    const wrong = await set(token, difference(1))
    expect(guessed).toEqual(wrong)
    expect(guessed.body.code).toBe('COMPUTE_CHANGED')
    expect((await set(token, difference(500))).status).toBe(200)

    const refusals = [await propose(token, { ...APPROVER, plugin: 'not-installed' }), await propose(token, { ...APPROVER, name: 'nothing_here' })]
    const companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
    companyData.forCompany(CO).plugins.saveUsers('sample-discount', { subjects: [{ type: 'user', id: colleague.userId }], revision: 1 }, ts(), owner.userId)
    try { refusals.push(await propose(token, APPROVER)) } finally { db.prepare('DELETE FROM plugin_users WHERE company_id = ?').run(CO) }
    for (const r of refusals) expect(r).toEqual(refusals[0])
    expect(refusals[0]).toMatchObject({ status: 403, body: { code: 'COMPUTE_NOT_USABLE' } })
  })

  const historyOf = async (who: Json, id: string) => {
    const r = await http({ user: who.userId, method: 'GET', path: `/api/companies/${CO}/records/item/${id}/history` })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    return r.body.data.entries.flatMap((e: Json) => e.computed ?? [])
  }

  it('その業務を使わない人には、記録を見られても「計算」とだけ出す', async () => {
    const id = (await propose(await tokenOf(member), APPROVER)).body.data.record.id
    const companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
    companyData.forCompany(CO).plugins.saveUsers('sample-discount', { subjects: [{ type: 'user', id: member.userId }], revision: 1 }, ts(), owner.userId)
    try {
      expect(await historyOf(member, id)).toEqual([{ field: 'approver', label: '値引きの承認' }])
      expect(await historyOf(colleague, id)).toEqual([{ field: 'approver', label: '計算' }])
    } finally { db.prepare('DELETE FROM plugin_users WHERE company_id = ?').run(CO) }
  })

  it('読めない控えの行は飛ばし、経緯はほかの行と一緒に開く', async () => {
    const id = (await propose(await tokenOf(member), APPROVER)).body.data.record.id
    for (const broken of ['{"approver":', 'null', '["approver"]']) {
      db.prepare(`INSERT INTO compute_confirmations (company_id, plugin_id, plugin_version, name, input, answer, user_id, op, target, target_version, created_at, fields)
        SELECT company_id, plugin_id, plugin_version, name, input, answer, user_id, op, target, target_version, created_at, ? FROM compute_confirmations WHERE target = ? LIMIT 1`).run(broken, id)
    }
    expect(await historyOf(member, id)).toEqual([{ field: 'approver', label: '値引きの承認' }])
  })

  it('前からある表に欄を足しても、前の行はそのまま残る', async () => {
    const { migrateComputeConfirmationFields } = await import('../../src/db/schema/plugin-bridge')
    const old = new Database(':memory:')
    old.exec(`CREATE TABLE compute_confirmations (company_id TEXT, target TEXT); INSERT INTO compute_confirmations VALUES ('co', 'deal-1')`)
    migrateComputeConfirmationFields(old)
    migrateComputeConfirmationFields(old)
    expect(old.prepare('SELECT * FROM compute_confirmations').all()).toEqual([{ company_id: 'co', target: 'deal-1', fields: null }])
    old.close()
  })
})
