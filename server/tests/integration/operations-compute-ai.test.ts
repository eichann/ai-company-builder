/**
 * The member's AI asks a business plugin's 業務の関数 (POST /api/records-ai/plugins/:pluginId/ops/compute.run) on the real
 * app, shelf and database, over its record token. Two unlike subjects by their declarations alone: whether a discount
 * needs an approval (a table), and which invoices do not match their order (a function reading two record types).
 *
 * Guards (each mutation-checked):
 * - a step's AI asks only the functions its own step names, of its own plugin; a step naming none, a core step: none — in a
 *   run and in a consultation bound to a step alike — and it is offered no more than it may ask;
 * - a work pinned to a version that did not name one gets none (the intersection of the pinned and the installed version);
 * - an ordinary consultation asks those of a plugin its member uses; the plugin off or stopped: nobody;
 * - where nobody is there, a value left empty gets no answer at all; a person's consultation gets one (the app names what was empty);
 * - an AI's calls never make the screen's busy (a line of its own);
 * - a function reads only what the member reads now, and an answer computed while the step or the token was taken away
 *   never leaves;
 * - nothing else of the plugin's door opens here (a record read, a write, another operation open to the AI).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { insertRun } from '../helpers/run-move'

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
const CO = 'ca-co'
const ts = () => new Date().toISOString()
const FIXTURE = join(__dirname, '../fixtures/plugins/sample-flow')

const DISCOUNT = `
compute:
  discount_approval:
    label: 値引きの承認の要否
    input:
      discount_rate: { kind: number, label: 値引き率（%） }
    output:
      needs_approval: { kind: boolean }
      approver: { kind: text, label: 承認する人 }
    table:
      rows:
        - when: { discount_rate: { gt: 15 } }
          then: { needs_approval: true, approver: 部長 }
      otherwise: { needs_approval: false, approver: "" }
  ranking:
    label: 案件の順番
    reads: [deal]
    output:
      order: { kind: list, of: { deal: record } }
    function: functions/ranking.js
`
const DEAL_STEPS = (named: boolean) => `
  judge:
    label: 値引きを確かめる
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/judge.md }
    tools: ${named ? '[records, files_read, files_write]' : '[records]'}
${named ? '    computes: [discount_approval]\n    programs: [join]\n' : ''}  byhand:
    label: 人が始める
    for: { type: deal, state: open }
    start: person
    procedure: { default: steps/judge.md }
    tools: [records]
${named ? '    programs: [join]\n' : ''}  silent:
    label: 記録だけ
    for: { type: deal, state: open }
    start: ai_turn
    procedure: { default: steps/judge.md }
    tools: [records]
`
// Both of its programs are declared; the step `judge` names one.
const PROGRAMS = `programs:
  join: { label: 結合, input: { files: { kind: files } }, function: programs/join.js }
  other: { label: ほか, input: { files: { kind: files } }, function: programs/join.js }
`
const RANKING = 'function compute(input, rows) {\n  return { order: rows.deal.map(r => ({ deal: r.id })) }\n}\n'

const MATCH = `id: sample-match
label: 見本の支払いの確かめ
version: 0.1.0
kind: official
contract: 2
description: 発注と請求の突き合わせ
types: [purchase, bill]
ui:
  bridge: 3
  tab: { label: 支払い, icon: Briefcase, entry: ui/index.html }
steps:
  check_bills:
    label: 請求を突き合わせる
    for: { type: bill, state: open }
    start: person
    procedure: { default: steps/check.md }
    tools: [records]
    computes: [unmatched]
compute:
  unmatched:
    label: 発注と合わない請求
    input:
      tolerance: { kind: number, label: 許す差（円） }
    reads: [purchase, bill]
    output:
      count: { kind: number }
      bills: { kind: list, of: { bill: record, reason: text } }
    function: functions/unmatched.js
`
const moneyType = (label: string) => `---
label: ${label}
version: 1
storage: server
fields:
  title:  { label: 件名, kind: text, source: file }
  number: { label: 発注番号, kind: text, source: server }
  total:  { label: 金額, kind: number, source: server }
states: [open, closed]
initial: open
final: [closed]
---
# ${label}
`
const UNMATCHED = `function compute(input, rows) {
  const orders = new Map(rows.purchase.map(p => [p.fields.number, p.fields.total]))
  const bills = []
  for (const b of rows.bill) {
    if (!orders.has(b.fields.number)) bills.push({ bill: b.id, reason: '発注が見つかりません' })
    else if (Math.abs(orders.get(b.fields.number) - b.fields.total) > (input.tolerance ?? 0)) bills.push({ bill: b.id, reason: '金額が違います' })
  }
  return { count: bills.length, bills }
}
`

let services: Json, db: Json, app: Json, companyData: Json
let shelfDir: string
const owner = { companyId: CO, userId: 'ca-owner', role: 'owner' }
const member = { companyId: CO, userId: 'ca-member', role: 'member' }
const colleague = { companyId: CO, userId: 'ca-colleague', role: 'member' }
const deals: string[] = []
let hiddenDeal: string
const bills: Record<string, string> = {}

function shelve(version: string, named: boolean): void {
  const dir = join(shelfDir, `sample-flow@${version}`)
  cpSync(FIXTURE, dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${version}`)
    .replace('\nui:\n  bridge: 1\n', `${DEAL_STEPS(named)}${DISCOUNT}${PROGRAMS}\nui:\n  bridge: 3\n`))
  mkdirSync(join(dir, 'functions'))
  writeFileSync(join(dir, 'functions', 'ranking.js'), RANKING)
  mkdirSync(join(dir, 'programs'))
  writeFileSync(join(dir, 'programs', 'join.js'), 'async function main() { return { files: [] } }\n')
  writeFileSync(join(dir, 'steps', 'judge.md'), '# judge\n')
}

async function http(opts: { user?: string; token?: string; method: string; path: string; body?: unknown }) {
  currentUser.id = opts.user ?? null
  const res: Response = await app.request(opts.path, {
    method: opts.method, headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  })
  return { status: res.status, body: await res.json().catch(() => null) as Json, headers: res.headers }
}
let made = 0
/** The record token of a consultation, or of a run of `step` on `recordId`. */
async function tokenOf(who: Json, step?: string, recordId = deals[0], procedure: string | null = null): Promise<string> {
  const n = ++made
  const conversationId = `conv-ca-${n}`
  const run = step ? { id: `ca-run-${n}`, generation: 1 } : null
  if (run) {
    db.prepare('DELETE FROM ai_runs WHERE company_id = ? AND step = ?').run(CO, step)
    insertRun(companyData.forCompany(CO).aiRuns, {
      id: run.id, subject: { kind: 'record', id: recordId }, step: step!, userId: who.userId, state: 'running', generation: 1, deviceId: 'device-ca-0001',
      conversationId, claimExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), failureClass: null, failureCode: null,
      retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null, procedure, createdAt: ts(), updatedAt: ts(), closedAt: null,
    })
  }
  const t = await http({ user: who.userId, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId, agent: 'claude-code', scope: 'act', ...(run ? { run } : {}) } })
  expect(t.status, JSON.stringify(t.body)).toBe(201)
  return t.body.data.token
}
const ask = (token: string, plugin: string, body: unknown, op = 'compute.run') => http({ token, method: 'POST', path: `/api/records-ai/plugins/${plugin}/ops/${op}`, body })
const DISCOUNT_16 = { name: 'discount_approval', input: { discount_rate: 16 } }
const YES = { success: true, data: { answer: { needs_approval: true, approver: '部長' } } }
const offered = async (token: string) => {
  const r = await http({ token, method: 'GET', path: '/api/records-ai/plugins' })
  return Object.fromEntries((r.body.data.plugins as Json[]).filter(p => p.computes).map(p => [p.id, p.computes.map((c: Json) => c.name)]))
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-ca-shelf-')
  shelve('0.6.0', true)
  shelve('0.5.0', false)
  const dir = join(shelfDir, 'sample-match@0.1.0')
  for (const d of ['types', 'steps', 'functions', 'ui']) mkdirSync(join(dir, d), { recursive: true })
  for (const [f, text] of Object.entries({
    'plugin.yaml': MATCH, 'types/purchase.md': moneyType('発注'), 'types/bill.md': moneyType('届いた請求'),
    'steps/check.md': '# check\n', 'functions/unmatched.js': UNMATCHED, 'ui/index.html': readFileSync(join(FIXTURE, 'ui/index.html'), 'utf8'),
  })) writeFileSync(join(dir, f), text)
  cpSync(join(FIXTURE, 'ui/assets'), join(dir, 'ui/assets'), { recursive: true })
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-flow@0.5.0', 'sample-flow@0.6.0', 'sample-match@0.1.0']))

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  ensureCoreTypes(companyData.forCompany(CO).records, ts())
  for (const m of [owner, member, colleague]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  }
  for (const [id, version] of [['sample-flow', '0.6.0'], ['sample-match', '0.1.0']]) {
    expect((await services.plugins.install(owner, id, { version, keyId: null })).ok, id).toBe(true)
    expect((await services.plugins.setEnabled(owner, id, { enabled: true })).ok, id).toBe(true)
  }
  // 営業部: only the colleague reads it (and the owner).
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('ca-d', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('ca-s', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ca-r1', 'ca-s', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'ca-r2', 'ca-s', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  const make = (who: Json, type: string, title: string, fields: Json, folder?: string): string => {
    const r = services.recordEngine.create(who, { kind: 'human' }, { type, title, fields, ...(folder ? { folder } : {}) })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    return r.value.record.id
  }
  for (const t of ['見本の案件A', '見本の案件B']) deals.push(make(member, 'deal', t, { assignee: member.userId, stage: 'proposal' }))
  hiddenDeal = make(colleague, 'deal', '見えない案件', { assignee: colleague.userId, stage: 'proposal' }, '営業部')
  make(member, 'purchase', '机', { number: 'P-1', total: 30000 })
  make(member, 'purchase', '椅子', { number: 'P-2', total: 12000 })
  bills.same = make(member, 'bill', '机の請求', { number: 'P-1', total: 30000 })
  bills.more = make(member, 'bill', '椅子の請求', { number: 'P-2', total: 12500 })
  bills.none = make(member, 'bill', '心当たりのない請求', { number: 'P-9', total: 5000 })
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('ふつうの相談の AI は、本人が使っている業務の計算を呼べる', () => {
  it('値引きの承認の要否を、会社の表の答えで返す（答えはどこにも控えられない）', async () => {
    const r = await ask(await tokenOf(member), 'sample-flow', DISCOUNT_16)
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: 200, body: YES })
    expect(r.headers.get('cache-control')).toBe('no-store')
  })

  it('発注と請求の突き合わせも、宣言だけで同じ口を通る', async () => {
    const r = await ask(await tokenOf(member), 'sample-match', { name: 'unmatched', input: { tolerance: 100 } })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.data.answer.count).toBe(2)
    expect([...r.body.data.answer.bills].sort((a: Json, b: Json) => (a.reason < b.reason ? -1 : 1))).toEqual(
      [{ bill: bills.none, reason: '発注が見つかりません' }, { bill: bills.more, reason: '金額が違います' }].sort((a, b) => (a.reason < b.reason ? -1 : 1)))
    expect((await ask(await tokenOf(member), 'sample-match', { name: 'unmatched', input: { tolerance: 500 } })).body.data.answer.count).toBe(1)
  })

  it('関数が読むのは、呼んだ本人が今読める記録だけ', async () => {
    const order = async (who: Json) => (await ask(await tokenOf(who), 'sample-flow', { name: 'ranking' })).body.data.answer.order.map((o: Json) => o.deal).sort()
    expect(await order(member)).toEqual([...deals].sort())
    expect(await order(colleague)).toEqual([...deals, hiddenDeal].sort())
  })

  it('道具の一覧に、入れる値と答えの形・記録を読むかが出る', async () => {
    const r = await http({ token: await tokenOf(member), method: 'GET', path: '/api/records-ai/plugins' })
    const of = (id: string) => (r.body.data.plugins as Json[]).find(p => p.id === id)?.computes
    expect(of('sample-flow')[0]).toEqual({
      name: 'discount_approval', label: '値引きの承認の要否', readsRecords: false, intoRecords: true,
      inputs: [{ name: 'discount_rate', kind: 'number', label: '値引き率（%）' }],
      outputs: [{ name: 'needs_approval', kind: 'boolean' }, { name: 'approver', kind: 'text', label: '承認する人' }],
    })
    expect(of('sample-match')).toMatchObject([{ name: 'unmatched', readsRecords: true, outputs: [{ name: 'count', kind: 'number' }, { name: 'bills', kind: 'list', of: { bill: 'record', reason: 'text' } }] }])
  })

  it('プログラムは、相談には全部、手順にはその手順が名指しした物だけ出る（名指しの無い手順には出ない）', async () => {
    const listed = async (token: string) => ((await http({ token, method: 'GET', path: '/api/records-ai/plugins' })).body.data.plugins as Json[])
      .find(p => p.id === 'sample-flow')?.programs?.map((c: Json) => [c.name, c.version, c.file]) ?? []
    expect(await listed(await tokenOf(member))).toEqual([['join', '0.6.0', 'programs/join.js'], ['other', '0.6.0', 'programs/join.js']])
    expect(await listed(await tokenOf(member, 'sample-flow__judge'))).toEqual([['join', '0.6.0', 'programs/join.js']])
    expect(await listed(await tokenOf(member, 'sample-flow__silent'))).toEqual([])
    // A person's step run by itself (a run, nobody there) without the file tools: none.
    expect(await listed(await tokenOf(member, 'sample-flow__byhand'))).toEqual([])
  })

  it('プログラムは、読むだけの相談には出ず、回が無くなった後にも出ない', async () => {
    const names = async (token: string) => (((await http({ token, method: 'GET', path: '/api/records-ai/plugins' })).body.data?.plugins ?? []) as Json[])
      .find(p => p.id === 'sample-flow')?.programs?.map((c: Json) => c.name) ?? []
    const read = await http({ user: member.userId, method: 'POST', path: `/api/companies/${CO}/me/record-tokens`, body: { conversationId: 'conv-ca-read', agent: 'codex', scope: 'read' } })
    expect(read.status, JSON.stringify(read.body)).toBe(201)
    expect(await names(read.body.data.token)).toEqual([])
    const run = await tokenOf(member, 'sample-flow__judge', deals[1])
    expect(await names(run)).toEqual(['join'])
    // The run is over: its token is offered none.
    db.prepare("DELETE FROM ai_runs WHERE company_id = ? AND step = 'sample-flow__judge'").run(CO)
    expect(await names(run)).toEqual([])
  })

  it('プラグインのほかの操作は、この口からは開かない', async () => {
    const token = await tokenOf(member)
    for (const [op, body] of [['records.query', { type: 'deal' }], ['records.create', { type: 'deal', title: 'x' }], ['mail.read', {}], ['compute.document', DISCOUNT_16], ['nothing', {}]] as const) {
      expect((await ask(token, 'sample-flow', body, op)).status, op).toBe(403)
    }
    expect((await ask(token, 'sample-flow', { name: 'nothing_here' })).status).toBe(403)
    expect((await ask(token, 'not-installed', DISCOUNT_16)).status).toBe(403)
    expect((await http({ user: member.userId, method: 'POST', path: '/api/records-ai/plugins/sample-flow/ops/compute.run', body: DISCOUNT_16 })).status).toBe(401)
  })

  it('本人が使っていないプラグインの計算は、出ないし呼べない', async () => {
    const token = await tokenOf(member)
    const users = (id: string) => [{ type: 'user', id }]
    companyData.forCompany(CO).plugins.saveUsers('sample-flow', { subjects: users(colleague.userId), revision: 1 }, ts(), owner.userId)
    try {
      expect(await offered(token)).toEqual({ 'sample-match': ['unmatched'] })
      expect((await ask(token, 'sample-flow', DISCOUNT_16)).body.code).toBe('NOT_IN_STEP')
      // A step of its own names it: asked all the same (the step is the member's work, whoever uses the screens).
      expect((await ask(await tokenOf(member, 'sample-flow__judge'), 'sample-flow', DISCOUNT_16)).status).toBe(200)
    } finally { db.prepare('DELETE FROM plugin_users WHERE company_id = ?').run(CO) }
  })
})

describe('手順の AI は、その手順が名前を書いた計算だけを呼べる', () => {
  it('書いた計算だけが道具に出て、呼べる。書いていない計算・ほかのプラグインの計算は断る', async () => {
    const token = await tokenOf(member, 'sample-flow__judge')
    expect(await offered(token)).toEqual({ 'sample-flow': ['discount_approval'] })
    expect(await ask(token, 'sample-flow', DISCOUNT_16)).toMatchObject({ status: 200, body: YES })
    expect((await ask(token, 'sample-flow', { name: 'ranking' })).body.code).toBe('NOT_IN_STEP')
    expect((await ask(token, 'sample-match', { name: 'unmatched' })).body.code).toBe('NOT_IN_STEP')
  })

  it('何も書いていない手順と、本体の手順には、計算が出ないし呼べない', async () => {
    for (const step of ['sample-flow__silent', 'minutes-reading']) {
      const token = await tokenOf(member, step)
      expect(await offered(token), step).toEqual({})
      const r = await ask(token, 'sample-flow', DISCOUNT_16)
      expect({ status: r.status, code: r.body.code }, step).toEqual({ status: 403, code: 'NOT_IN_STEP' })
    }
  })

  it('計算を書いていない版で始めた仕事では、新しい版が書いた計算も呼べない（両方の版が書いた分だけ）', async () => {
    const step = 'sample-flow__judge'
    const pin = { source: 'plugin', pluginId: 'sample-flow', version: '0.5.0', fingerprint: services.pluginShelf.find(CO, 'sample-flow', '0.5.0').fingerprint }
    const token = await tokenOf(member, step, deals[0], JSON.stringify({ step, app: null, plugins: [], pin }))
    expect(await offered(token)).toEqual({})
    expect((await ask(token, 'sample-flow', DISCOUNT_16)).body.code).toBe('NOT_IN_STEP')
  })

  it('人が手順から始めた相談でも、その手順が書いた計算だけ', async () => {
    const token = await tokenOf(member)
    companyData.forCompany(CO).pluginSteps.bindConsultation({ userId: member.userId, conversationId: `conv-ca-${made}`, recordId: bills.more, pluginId: 'sample-match', step: 'check_bills', at: ts() })
    expect(await offered(token)).toEqual({ 'sample-match': ['unmatched'] })
    expect((await ask(token, 'sample-match', { name: 'unmatched' })).status).toBe(200)
    expect((await ask(token, 'sample-flow', DISCOUNT_16)).body.code).toBe('NOT_IN_STEP')
  })

  it('人のいない回では、空の値があれば計算せず、足りない値の名前を返す。人のいる相談では答える（表でも関数でも）', async () => {
    const cases = [['sample-flow', 'judge', deals[0], 'discount_approval', 'discount_rate', '値引き率（%）'], ['sample-match', 'check_bills', bills.more, 'unmatched', 'tolerance', '許す差（円）']] as const
    for (const [plugin, step, record, name, input, label] of cases) {
      const run = await tokenOf(member, `${plugin}__${step}`, record)
      for (const given of [{ name, input: { [input]: null } }, { name, input: {} }, { name }]) {
        const r = await ask(run, plugin, given)
        expect({ status: r.status, code: r.body.code }, JSON.stringify(given)).toEqual({ status: 400, code: 'COMPUTE_INPUT_EMPTY' })
        expect(r.body.error).toContain(label)
      }
      expect((await ask(run, plugin, { name, input: { [input]: 0 } })).status, 'zero is a value').toBe(200)
      expect((await ask(await tokenOf(member), plugin, { name, input: { [input]: null } })).status).toBe(200)
    }
  })

  it('AI が会社の席をいっぱいにしていても、画面の計算は断られない', async () => {
    const token = await tokenOf(member)
    const body = { name: 'unmatched', input: { tolerance: 0 } }
    const screen = () => http({ user: member.userId, method: 'POST', path: `/api/companies/${CO}/plugin-bridge`, body: { pluginId: 'sample-match', version: '0.1.0', op: 'compute.run', args: body } })
    const all = await Promise.all([1, 2, 3].flatMap(() => [ask(token, 'sample-match', body), screen()]))
    expect(all.map(r => r.status), JSON.stringify(all.map(r => r.body.code))).toEqual(all.map(() => 200))
  })

  it('計算している間に、手順から外された・鍵が取り消されたら、答えは出ない', async () => {
    const gate = services.pluginRunGate
    const may = gate.computeRefusal
    const later = async (then: () => void) => {
      const token = await tokenOf(member)
      let n = 0
      const spy = vi.spyOn(gate, 'computeRefusal').mockImplementation(async (...a: Json[]) => { if (++n === 2) then(); return may(...a) })
      try {
        const r = await ask(token, 'sample-match', { name: 'unmatched' })
        expect(n, 'asked again after the function ran').toBeGreaterThan(1)
        return r
      } finally { spy.mockRestore() }
    }
    const plugins = companyData.forCompany(CO).plugins
    const off = await later(() => plugins.saveUsers('sample-match', { subjects: [{ type: 'user', id: colleague.userId }], revision: 1 }, ts(), owner.userId))
    db.prepare('DELETE FROM plugin_users WHERE company_id = ?').run(CO)
    expect(off.status).toBe(403)
    const revoked = await later(() => db.prepare("UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ?").run(ts(), CO))
    expect(revoked.status).toBe(403)
    expect(JSON.stringify([off.body, revoked.body])).not.toContain('answer')
  })

  it('読める記録を絞られた回では、関数もその中だけを読む', async () => {
    const kept = { ...member, recordsWithin: new Set([deals[0]]) }
    const r = await services.operationsDoor.ai(kept, { who: { agent: 'claude', conversationId: null, runId: null }, now: () => kept, pluginId: 'sample-flow', op: 'compute.run', args: { name: 'ranking' } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.answer.order.map((o: Json) => o.deal)).toEqual([deals[0]])
  })

  it('プラグインを止めたら、相談でも手順でも答えない', async () => {
    const [talk, step] = [await tokenOf(member), await tokenOf(member, 'sample-flow__judge')]
    expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: false })).ok).toBe(true)
    try {
      for (const t of [talk, step]) expect((await ask(t, 'sample-flow', DISCOUNT_16)).status).toBe(403)
      expect(await offered(talk)).toEqual({ 'sample-match': ['unmatched'] })
    } finally { expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true) }
  })
})
