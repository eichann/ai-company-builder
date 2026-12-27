/**
 * Integration Test: 「頼んだ本人は OK を出せない」 (`ok_by: other:role:…`, design 2026-12-27) on the real services and
 * database: every place an OK is given × everyone who counts as its asker, and the ordinary approver, who still may.
 * The outside operation's approval is in plugin-operations.test.ts (it needs the connector).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `名前-${id}` }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'oka-co'
const ts = () => new Date().toISOString()
const VERSION = '0.6.0'
let services: Json, db: Json
let shelfDir: string
const who = (userId: string, role = 'member') => ({ companyId: CO, userId, role })
/** `hara` and `noda` hold the approver's role; each case makes hara the asker one way, noda never. */
const owner = who('oka-owner', 'owner'), hara = who('oka-hara'), noda = who('oka-noda'), seller = who('oka-seller'), cover = who('oka-cover')

const RULES = `rules:
  discount_ok:
    when: { discount: { gt: 15 } }
    ok_by: other:role:sales_manager
    say: 割引を 15% より大きくするには、頼んだ本人のほかの責任者の OK が要ります
    skippable: { up_to: { discount: { lte: 50 } }, per_day: 100 }
  huge_ok:
    when: { discount: { gt: 60 } }
    ok_by: admin
    say: 割引を 60% より大きくするには、管理者の OK が要ります
actions:
  set_discount: { label: 割引を決める, from: [open, checking], who: [anyone], args: { discount: number }, via: [screen, plugin] }
  take_over:    { label: 担当して割引を決める, from: [open], who: [anyone], args: { assignee: person, discount: number }, via: [screen, plugin] }
  hand:         { label: 担当を渡す, from: [open], who: [anyone], args: { assignee: person }, via: [screen, plugin] }
  to_check:     { label: 確かめに回す, from: [open], to: checking, who: [role:sales_manager, assignee], via: [screen, plugin] }
  give_ok:      { label: OK を出す, from: [checking], to: won, who: [role:sales_manager, admin], args: { discount: number }, via: [screen, plugin] }
---`

const stateOf = (id: string) => {
  const row = db.prepare('SELECT version, state, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json
  return { version: row.version as number, state: row.state, fields: JSON.parse(row.fields) }
}
const act = (m: Json, id: string, action: string, args: Json = {}) => services.recordEngine.act(m, { kind: 'human' }, id, action, { expectedVersion: stateOf(id).version, args })
const done = async (r: Json) => { const v = await r; expect(v.ok, JSON.stringify(v)).toBe(true); return v.value }
const make = async (by: Json, fields: Json = {}) => (await done(services.recordEngine.create(by, { kind: 'human' }, { type: 'deal', title: '見本の案件', fields: { assignee: seller.userId, ...fields } }))).record.id as string
const request = (by: Json, id: string, action = 'set_discount', args: Json = { discount: 20 }) =>
  services.operationsDoor.bridge(by, { pluginId: 'sample-flow', version: VERSION, op: 'records.request_ok', args: { recordId: id, action, input: { expectedVersion: stateOf(id).version, args } } })
const approve = async (m: Json, approvalId: string) => {
  const hash = db.prepare("SELECT fields FROM record_state WHERE company_id = ? AND record_id = ?").get(CO, approvalId) as Json
  return services.approvals.approve(m, approvalId, { hash: JSON.parse(hash.fields).payload_hash, reason: '見本なので認めます' }, { showsOkReasons: true })
}
/** `absent` away today, `cover` standing in for them, while `run` runs. */
const away = async (absent: Json, run: () => Promise<void>) => {
  const today = services.absences.view(owner, absent.userId).value.today
  const made = services.absences.create(owner, { userId: absent.userId, from: today, until: today, delegateId: cover.userId })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  try { await run() } finally { db.prepare('DELETE FROM member_absences WHERE company_id = ?').run(CO) }
}

/** A record hara is an asker of, each way there is. `moves`: only for a write that moves the state on. */
const ASKER: Record<string, () => Promise<string>> = {
  '記録を作った人': () => make(hara),
  '前に担当だった人': async () => { const id = await make(seller, { assignee: hara.userId }); await done(act(seller, id, 'hand', { assignee: seller.userId })); return id },
  '今の担当': () => make(seller, { assignee: hara.userId }),
}
const MOVER: Record<string, () => Promise<string>> = {
  '今の状態に進めた人': async () => { const id = await make(seller); await done(act(hara, id, 'to_check')); return id },
  '代わりに進めてもらった人': async () => { const id = await make(seller); await away(hara, async () => { await done(act(cover, id, 'to_check')) }); return id },
}
const refusedOk = { ok: false, body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'discount_ok', ok: { by: 'other:role:sales_manager', label: '営業の責任者（頼んだ本人のほか）' } }] } }

beforeAll(async () => {
  shelfDir = makeTempDir('acb-oka-shelf-')
  const dir = join(shelfDir, `sample-flow@${VERSION}`)
  cpSync(join(__dirname, '../fixtures/plugins/sample-flow'), dir, { recursive: true })
  writeFileSync(join(dir, 'plugin.yaml'), readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${VERSION}`).replace('  bridge: 1\n', '  bridge: 4\n'))
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8')
    .replace('  purpose:    {', '  discount:   { label: 割引, kind: number, source: server }\n  purpose:    {')
    .replace('states: [open, won, lost]', 'states: [open, checking, won, lost]')
    .replace(/\nfinal: \[won, lost\]\n---/, `\nfinal: [won, lost]\n${RULES}`))
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain(`sample-flow@${VERSION}`)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const m of [owner, hara, noda, seller, cover]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  }
  await done(services.plugins.install(owner, 'sample-flow', { version: VERSION, keyId: null }))
  await done(services.plugins.setEnabled(owner, 'sample-flow', { enabled: true }))
  await done(services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [hara.userId, noda.userId] }))
})
afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('the asker\'s own OK does not count, wherever it is given; another approver\'s does', () => {
  for (const [name, record] of Object.entries(ASKER)) {
    it(`${name}: 値を直接書く`, async () => {
      const id = await record()
      expect(await act(hara, id, 'set_discount', { discount: 20 })).toMatchObject(refusedOk)
      expect(stateOf(id).fields.discount ?? null).toBeNull()
      await done(act(noda, id, 'set_discount', { discount: 20 }))
    })
    it(`${name}: 元に戻す`, async () => {
      const id = await record()
      await done(act(noda, id, 'set_discount', { discount: 20 }))
      const back = await done(act(hara, id, 'set_discount', { discount: 5 }))
      expect(await services.recordEngine.undo(hara, { kind: 'human' }, id, { version: back.entry.version, expectedVersion: stateOf(id).version })).toMatchObject(refusedOk)
      expect(stateOf(id).fields.discount).toBe(5)
    })
    it(`${name}: ［OK を頼む］への承認`, async () => {
      const id = await record()
      const approvalId = (await done(request(seller, id))).value.approval.id
      expect(await approve(hara, approvalId)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER', error: '自分の分には OK を出せません。名前-oka-nodaさんに頼んでください。' } })
      expect((await services.approvals.get(hara, approvalId)).value.approval.viewerMayApprove).toBe(false)
      expect((await services.approvals.list(hara, { scope: 'to-me' })).value.approvals.map((a: Json) => a.id)).not.toContain(approvalId)
      expect(stateOf(id).fields.discount ?? null).toBeNull()
      await done(approve(noda, approvalId))
      expect(stateOf(id).fields.discount).toBe(20)
    })
    it(`${name}: 状態を進める操作`, async () => {
      const id = await record()
      await done(act(noda, id, 'to_check'))
      expect(await act(hara, id, 'give_ok', { discount: 20 })).toMatchObject(refusedOk)
      // noda brought it here for the asker: the OK is another's to give (the owner made none of it).
      expect(await act(noda, id, 'give_ok', { discount: 20 })).toMatchObject(refusedOk)
      await done(act(owner, id, 'give_ok', { discount: 20 }))
    })
    it(`${name}: 「OK を省く」と決めた人の分も、その記録には使えない`, async () => {
      const id = await record()
      const { waiverRuleHash } = await import('../../src/services/record-engine/type-rules')
      const { currentTypes } = await import('../../src/services/record-index')
      const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
      const data = sqliteCompanyData(db).forCompany(CO)
      const give = (by: Json) => expect(data.okWaivers.insert({ id: `w-${by.userId}`, type: 'deal', rule: 'discount_ok', ruleHash: waiverRuleHash(currentTypes(data.records).get('deal')?.definition, 'discount_ok')!, bounds: JSON.stringify([{ field: 'discount', op: 'lte', value: 50 }]), perDay: 100, shown: '{}', grantedBy: by.userId, grantedAt: ts(), grantedHow: 'card', replaces: null })).toBe(true)
      try {
        give(hara)
        expect(await act(seller, id, 'set_discount', { discount: 20 })).toMatchObject(refusedOk)
        give(noda)
        await done(act(seller, id, 'set_discount', { discount: 20 }))
      } finally { db.prepare('DELETE FROM ok_waiver_uses WHERE company_id = ?').run(CO); db.prepare('DELETE FROM ok_waivers WHERE company_id = ?').run(CO) }
    })
  }

  for (const [name, record] of Object.entries(MOVER)) {
    it(`${name}: 状態を進める操作で OK を出せない。値だけを書く OK は、頼まれていないので出せる`, async () => {
      const id = await record()
      expect(await act(hara, id, 'give_ok', { discount: 20 })).toMatchObject(refusedOk)
      const approvalId = (await done(request(noda, id, 'give_ok'))).value.approval.id
      expect(await approve(hara, approvalId)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } })
      await done(services.approvals.withdraw(noda, approvalId, {}))
      await done(act(hara, id, 'set_discount', { discount: 20 }))
      await done(act(noda, id, 'give_ok', { discount: 25 }))
    })
  }

  it('OK の後に「元に戻す」で前の状態に戻っても、本人は入れ替わらない（戻した人でなく、進めた人）', async () => {
    const id = await make(seller)
    await done(act(hara, id, 'to_check'))
    const okd = await done(act(noda, id, 'give_ok', { discount: 20 }))
    await done(services.recordEngine.undo(noda, { kind: 'human' }, id, { version: okd.entry.version, expectedVersion: stateOf(id).version }))
    expect(stateOf(id).state).toBe('checking')
    expect(await act(hara, id, 'give_ok', { discount: 20 })).toMatchObject(refusedOk)
    await done(act(noda, id, 'give_ok', { discount: 20 }))
  })

  it('その書き込みで担当に入る人（自分を担当にしながら）も、本人', async () => {
    const id = await make(seller)
    expect(await act(hara, id, 'take_over', { assignee: hara.userId, discount: 20 })).toMatchObject(refusedOk)
    const approvalId = (await done(request(seller, id, 'take_over', { assignee: hara.userId, discount: 20 }))).value.approval.id
    expect(await approve(hara, approvalId)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } })
    await done(act(noda, id, 'take_over', { assignee: hara.userId, discount: 20 }))
  })

  it('［OK を頼む］を押した人も、本人（作った人でも担当でもなくても）', async () => {
    const id = await make(seller)
    const approvalId = (await done(request(hara, id))).value.approval.id
    expect(await approve(hara, approvalId)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } })
    await done(approve(noda, approvalId))
  })

  it('不在の人の代わりに押した時は、押した人と代わられた人のどちらが本人でも出せない', async () => {
    const own = (await done(request(seller, await make(hara)))).value.approval.id
    await away(hara, async () => { expect(await approve(cover, own)).toMatchObject({ ok: false }) })
    const covers = (await done(request(cover, await make(seller)))).value.approval.id
    await away(noda, async () => { expect(await approve(cover, covers)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } }) })
    // Standing in for an approver whose own it is not: as before.
    const plain = (await done(request(seller, await make(seller)))).value.approval.id
    await away(noda, async () => { await done(approve(cover, plain)) })
    // Asked by a delegate for an absent approver, who is back at their desk early: theirs too, whoever presses.
    const id = await make(seller)
    await done(act(noda, id, 'to_check'))
    await away(hara, async () => {
      const asked = (await done(request(cover, id, 'give_ok'))).value.approval.id
      expect(await approve(hara, asked)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } })
      await done(approve(owner, asked))
    })
  })

  it('記録を作る時は、作る人が本人なので、だれが作っても OK にならない', async () => {
    for (const m of [owner, hara]) {
      expect(await services.recordEngine.create(m, { kind: 'human' }, { type: 'deal', title: '見本の案件', fields: { assignee: seller.userId, discount: 20 } })).toMatchObject(refusedOk)
    }
  })

  it('管理者・オーナーも、自分の分には出せない', async () => {
    const id = await make(owner)
    expect(await act(owner, id, 'set_discount', { discount: 20 })).toMatchObject(refusedOk)
    const approvalId = (await done(request(owner, id))).value.approval.id
    expect(await approve(owner, approvalId)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } })
    await done(approve(hara, approvalId))
  })

  it('決まりが2つ当たって管理者にまとまっても、本人かどうかは残る', async () => {
    const id = await make(owner)
    const refused = await request(owner, id, 'set_discount', { discount: 70 })
    // The only admin is the asker: no request nobody could answer is left behind.
    expect(refused).toMatchObject({ ok: false, body: { code: 'NO_APPROVER', error: 'この件の担当や頼んだ人のほかに、管理者がいません。管理者に、もう1人決めてもらってください。' } })
    const other = (await done(request(seller, await make(seller), 'set_discount', { discount: 70 }))).value.approval.id
    await done(approve(owner, other))
  })

  it('承認者が1人だけの会社：本人の分は管理者に頼み、宛先に本人は選ばれない', async () => {
    await done(services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [hara.userId] }))
    try {
      const approval = (await done(request(hara, await make(hara)))).value.approval
      expect((await services.approvals.get(hara, approval.id)).value.approval).toMatchObject({ approver: owner.userId, approverRule: 'role', approverRole: 'sales_manager' })
      const mine = await make(owner, { assignee: hara.userId })
      expect(await request(owner, mine)).toMatchObject({ ok: false, body: { code: 'NO_APPROVER', error: 'この件の担当や頼んだ人のほかに、営業の責任者がいません。管理者に、もう1人決めてもらってください。' } })
    } finally { await done(services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [hara.userId, noda.userId] })) }
  })

  it('お願いに残る「承認する役割」は other: のまま（前の版のサーバーでは、その役割の人がいない）', async () => {
    const approvalId = (await done(request(seller, await make(seller)))).value.approval.id
    expect(stateOf(approvalId).fields).toMatchObject({ approver_rule: 'role', approver_role: 'other:role:sales_manager' })
  })

  it('履歴が読めない時は、だれの OK にもならない', async () => {
    const id = await make(seller)
    const approvalId = (await done(request(seller, id))).value.approval.id
    db.prepare('DELETE FROM record_ledger WHERE company_id = ? AND record_id = ? AND version = 1').run(CO, id)
    expect(await act(noda, id, 'set_discount', { discount: 20 })).toMatchObject(refusedOk)
    expect(await approve(noda, approvalId)).toMatchObject({ ok: false, body: { code: 'NOT_APPROVER' } })
    // A write that needs no OK goes on: no history is read for it.
    await done(act(noda, id, 'set_discount', { discount: 5 }))
  })
})
