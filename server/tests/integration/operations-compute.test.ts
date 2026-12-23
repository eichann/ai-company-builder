/**
 * Integration Test: a business plugin's 業務の関数 through the operations door (`compute.run`, the `compute` kind) on
 * the real shelf, services and database — the plugin's screen asks the plugin's own table, on its own values, and
 * gets exactly the declared answer; nothing else of the company goes in or comes out.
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
const CO = 'oc-co'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: 'この画面からはできない操作です' } }

const COMPUTE = `
compute:
  discount_approval:
    label: 値引きの承認の要否
    input:
      discount_rate: { kind: number }
      amount: { kind: number }
    output:
      needs_approval: { kind: boolean }
      approver: { kind: text }
    table:
      rows:
        - when: { discount_rate: { gt: 15 } }
          then: { needs_approval: true, approver: 部長 }
        - when: { discount_rate: { gt: 10 }, amount: { gte: 1000000 } }
          then: { needs_approval: true, approver: 課長 }
      otherwise: { needs_approval: false, approver: "" }
  ranking:
    label: 案件の順番
    reads: [deal]
    output:
      order: { kind: list, of: { deal: record } }
    function: functions/ranking.js
`
const RANKING = 'function compute(input, rows) {\n  return { order: rows.deal.map(r => ({ deal: r.id })).sort((a, b) => (a.deal < b.deal ? -1 : 1)) }\n}\n'
/** An action of the deal type the plugin's screen may run. */
const ACTIONS = `actions:
  set_next:    { label: 次のアクションを決める, from: [open], who: [assignee], args: { next_step: text }, via: [screen, plugin] }
---`
const HANDS = `
hands:
  bridge:
    deal:
      create: { fields: [stage, next_step], place: company }
`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any
let shelfDir: string
const owner = { companyId: CO, userId: 'oc-owner', role: 'owner' }
const member = { companyId: CO, userId: 'oc-member', role: 'member' }
const colleague = { companyId: CO, userId: 'oc-colleague', role: 'member' }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: any
const shown: string[] = []
let hidden: string

/** The plugin's screen at `version` asks `op`. */
const bridge = (m: Json, op: string, args: Json, version = '0.6.0') => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version, op, args })

/** A copy of the fixture as `version`, its screen of bridge `bridgeVersion`, with the 業務の関数. */
function shelve(version: string, bridgeVersion: number): void {
  const dir = join(shelfDir, `sample-flow@${version}`)
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${version}`)
    .replace('\nupgrade:', `${COMPUTE}${HANDS}\nupgrade:`).replace('  bridge: 1\n', `  bridge: ${bridgeVersion}\n`)
  writeFileSync(join(dir, 'plugin.yaml'), yaml)
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8').replace(/\nfinal: \[won, lost\]\n---/, `\nfinal: [won, lost]\n${ACTIONS}`))
  mkdirSync(join(dir, 'functions'))
  writeFileSync(join(dir, 'functions', 'ranking.js'), RANKING)
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-oc-shelf-')
  shelve('0.6.0', 3)
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-flow@0.6.0']))

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const m of [owner, member, colleague]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.6.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
  // 営業部: only the colleague reads it (and the owner).
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('oc-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('oc-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'oc-r1', 'oc-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'oc-r2', 'oc-s-sales', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  for (const title of ['見本の案件A', '見本の案件B']) {
    const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title, fields: { assignee: member.userId, stage: 'proposal' } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    shown.push(made.value.record.id)
  }
  const h = services.recordEngine.create(colleague, { kind: 'human' }, { type: 'deal', title: '見えない案件', folder: '営業部', fields: { assignee: colleague.userId, stage: 'proposal' } })
  expect(h.ok, JSON.stringify(h)).toBe(true)
  hidden = h.value.record.id
}, 60_000)

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('業務の関数（compute.run）：プラグインの画面が、自分の表に自分の値で聞く', () => {
  it('表が上から当たる行の答えを、決めた output のとおりに返す', async () => {
    const answer = async (input: Json) => {
      const r = await bridge(member, 'compute.run', { name: 'discount_approval', input })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      return r.value
    }
    expect(await answer({ discount_rate: 16 })).toEqual({ status: 200, value: { answer: { needs_approval: true, approver: '部長' } } })
    expect((await answer({ discount_rate: 12, amount: 1_200_000 })).value.answer).toEqual({ needs_approval: true, approver: '課長' })
    expect((await answer({ discount_rate: 12, amount: 900_000 })).value.answer).toEqual({ needs_approval: false, approver: '' })
    expect((await answer({})).value.answer).toEqual({ needs_approval: false, approver: '' })
  })

  it('値の種類が違えば、何をどう直すかを言って断る（何も計算しない）', async () => {
    expect(await bridge(member, 'compute.run', { name: 'discount_approval', input: { discount_rate: '16' } }))
      .toEqual({ ok: false, kind: 'bad-request', body: { error: '「discount_rate」は数で渡してください', code: 'COMPUTE_INPUT' } })
    expect((await bridge(member, 'compute.run', { name: 'discount_approval', input: { secret_field: 1 } })).body.code).toBe('COMPUTE_INPUT')
  })

  // (A screen of bridge 2 asking compute.run: plugin-kit/tests/server-contract.test.ts — such a package is not shelved.)
  it('宣言にない関数は、いつもの1つの断り。ほかの引数は受け取らない', async () => {
    expect(await bridge(member, 'compute.run', { name: 'nothing_here' })).toEqual(REFUSED)
    expect(await bridge(member, 'compute.run', { name: 'constructor' })).toEqual(REFUSED)
    expect(await bridge(member, 'compute.run', { name: 'discount_approval', recordId: 'deal-000001' })).toEqual({ ok: false, kind: 'bad-request', body: { error: 'unknown keys', code: 'BAD_REQUEST' } })
  })

  it('関数はサーバーの囲いで動き、呼んだ人が今読める記録だけを受け取る', async () => {
    const mine = await bridge(member, 'compute.run', { name: 'ranking' })
    expect(mine.ok, JSON.stringify(mine)).toBe(true)
    expect(mine.value.value.answer.order.map((o: Json) => o.deal)).toEqual([...shown].sort())
    const theirs = await bridge(colleague, 'compute.run', { name: 'ranking' })
    expect(theirs.value.value.answer.order.map((o: Json) => o.deal)).toEqual([...shown, hidden].sort())
  })

  it('答えを残せない時は記録も作らない（確かめた答えの保存と記録の書き込みは同じひとまとまり）', async () => {
    const yes = { name: 'discount_approval', input: { discount_rate: 16 }, answer: { needs_approval: true, approver: '部長' } }
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ?').get(CO) as Json).n
    const before = count()
    db.exec(`CREATE TRIGGER oc_no_confirmations BEFORE INSERT ON compute_confirmations BEGIN SELECT RAISE(ABORT, 'no room'); END`)
    try {
      const r = await bridge(member, 'records.create', { type: 'deal', title: '残せない案件', requestId: 'req-compute-09', fields: { stage: 'quote' }, computed: yes }).catch((e: Error) => ({ ok: false, thrown: e.message }))
      expect(r.ok).toBe(false)
      expect(count()).toBe(before)
    } finally {
      db.exec('DROP TRIGGER oc_no_confirmations')
    }
  })

  it('確定の時はサーバーが計算し直し、下見と同じ答えの時だけ作り、その答えを作った記録と一緒に残す', async () => {
    const yes = { name: 'discount_approval', input: { discount_rate: 16 }, answer: { needs_approval: true, approver: '部長' } }
    const no = { ...yes, answer: { needs_approval: false, approver: '' } }
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ?').get(CO) as Json).n
    const before = count()
    const stopped = await bridge(member, 'records.create', { type: 'deal', title: '値引きの案件', requestId: 'req-compute-01', fields: { stage: 'quote' }, computed: no })
    expect(stopped).toEqual({
      ok: false, kind: 'conflict',
      body: { code: 'COMPUTE_CHANGED', error: '「値引きの承認の要否」の答えが、確かめた時と変わりました。画面でもう一度確かめてから押してください' },
    })
    expect(count()).toBe(before)
    const made = await bridge(member, 'records.create', { type: 'deal', title: '値引きの案件', requestId: 'req-compute-01', fields: { stage: 'quote' }, computed: yes })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const kept = db.prepare('SELECT plugin_id, plugin_version, name, input, answer, user_id, op, target, target_version FROM compute_confirmations WHERE company_id = ?').all(CO)
    expect(kept).toEqual([{
      plugin_id: 'sample-flow', plugin_version: '0.6.0', name: 'discount_approval', input: '{"amount":null,"discount_rate":16}',
      answer: '{"approver":"部長","needs_approval":true}', user_id: member.userId, op: 'create', target: made.value.value.record.id, target_version: 1,
    }])
    // The same request again is a retry: it finds its record, computes nothing and keeps nothing more.
    const again = await bridge(member, 'records.create', { type: 'deal', title: '値引きの案件', requestId: 'req-compute-01', fields: { stage: 'quote' }, computed: no })
    expect(again.ok && again.value.value.reused).toBe(true)
    expect((db.prepare('SELECT COUNT(*) AS n FROM compute_confirmations').get() as Json).n).toBe(1)
  })

  describe('確かめた答えの比べ直しと保存は、記録の書き込みと同じひとまとまり', () => {
    const rowOf = (id: string) => db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json
    const kept = () => (db.prepare('SELECT COUNT(*) AS n FROM compute_confirmations').get() as Json).n
    const records = () => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ?').get(CO) as Json).n
    const setStage = (id: string, stage: string) => db.prepare(`UPDATE record_state SET fields = json_set(fields, '$.stage', ?) WHERE company_id = ? AND record_id = ?`).run(stage, CO, id)
    /** The order as the screen shows it now, to confirm with. */
    const shownOrder = async () => ({ name: 'ranking', answer: (await bridge(member, 'compute.run', { name: 'ranking' })).value.value.answer })
    const setNext = (computed: Json, next: string) => bridge(member, 'records.act', { recordId: shown[0], action: 'set_next', expectedVersion: rowOf(shown[0]).version, args: { next_step: next }, computed })

    it('関数が読む型の記録を作る・変える時も、自分の書き込みを「変わった」と数えずに通り、答えが残る', async () => {
      const before = kept()
      const made = await bridge(member, 'records.create', { type: 'deal', title: '順番を見て作る', requestId: 'req-compute-20', fields: { stage: 'quote' }, computed: await shownOrder() })
      expect(made.ok, JSON.stringify(made)).toBe(true)
      const acted = await setNext(await shownOrder(), '順番を見て決めた')
      expect(acted.ok, JSON.stringify(acted)).toBe(true)
      expect(kept()).toBe(before + 2)
      expect(db.prepare('SELECT op, target, target_version FROM compute_confirmations ORDER BY seq DESC LIMIT 1').get())
        .toEqual({ op: 'act', target: shown[0], target_version: rowOf(shown[0]).version })
    })

    it('計算した後、書き込む直前に読んだ記録が変わったら、作るのも変えるのも止まり、何も残らない', async () => {
      const [k, n, v] = [kept(), records(), rowOf(shown[0]).version]
      const order = await shownOrder()
      // Another person's change lands after the answer was computed again and before the write starts.
      const { checkPlace, act } = services.recordEngine
      const place = vi.spyOn(services.recordEngine, 'checkPlace').mockImplementation(async (...a: Json[]) => { const r = await checkPlace(...a); setStage(shown[1], 'final'); return r })
      const acting = vi.spyOn(services.recordEngine, 'act').mockImplementation(async (...a: Json[]) => { setStage(shown[1], 'quote'); return act(...a) })
      try {
        expect((await bridge(member, 'records.create', { type: 'deal', title: '遅れた案件', requestId: 'req-compute-21', fields: { stage: 'quote' }, computed: order })).body?.code).toBe('COMPUTE_CHANGED')
        expect((await setNext(order, '遅れた一手')).body?.code).toBe('COMPUTE_CHANGED')
        expect([place.mock.calls.length, acting.mock.calls.length]).toEqual([1, 1])
      } finally { place.mockRestore(); acting.mockRestore() }
      expect([kept(), records(), rowOf(shown[0]).version]).toEqual([k, n, v])
    })

    it('答えを残せない時は記録も変えない', async () => {
      const before = rowOf(shown[0])
      const order = await shownOrder()
      db.exec(`CREATE TRIGGER oc_no_confirmations BEFORE INSERT ON compute_confirmations BEGIN SELECT RAISE(ABORT, 'no room'); END`)
      try {
        await expect(setNext(order, '残らない一手')).rejects.toThrow('no room')
      } finally { db.exec('DROP TRIGGER oc_no_confirmations') }
      expect(rowOf(shown[0])).toEqual(before)
    })
  })

  it('会社の外の人・止めたプラグインには答えない', async () => {
    expect(await bridge({ companyId: CO, userId: 'oc-stranger', role: 'member' }, 'compute.run', { name: 'discount_approval' })).toEqual(REFUSED)
    expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: false })).ok).toBe(true)
    expect(await bridge(member, 'compute.run', { name: 'discount_approval' })).toEqual(REFUSED)
    expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
  })
})
