/**
 * Integration Test: 「OK を省く」 (design 「承認から自動へ」 12/23) on the real services and database. The type's rule says
 * a discount over 15 needs the OK of 営業の責任者, and may be skipped up to 25 (`skippable`). After enough OKs the
 * manager is asked; once they let it be skipped up to a range, a write inside it goes through without the OK (recorded
 * as a use of their waiver), one outside it — or one moving a value out of it later — still needs the OK, and only
 * within the giver's own authority, the day's limit and the rule as it is now.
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
const CO = 'okw-co'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const VERSION = '0.6.0'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'okw-owner', role: 'owner' }
const seller = { companyId: CO, userId: 'okw-seller', role: 'member' }
const manager = { companyId: CO, userId: 'okw-manager', role: 'member' }
const other = { companyId: CO, userId: 'okw-other', role: 'member' }
const rep = { companyId: CO, userId: 'okw-rep', role: 'member' }

const RULES = `rules:
  discount_ok:
    when: { discount: { gt: 15 } }
    ok_by: role:sales_manager
    say: 割引を 15% より大きくするには、営業の責任者の OK が要ります
    skippable:
      up_to: { discount: { lte: 25 } }
      per_day: 3
  big_ok:
    when: { discount: { gt: 40 } }
    need: { purpose: { filled: true } }
    ok_by: admin
    say: 割引を 40% より大きくするには、目的を書いて管理者の OK をもらってください
    skippable:
      up_to: { discount: { lte: 50 } }
      per_day: 3
actions:
  set_discount: { label: 割引を決める, from: [open], who: [assignee], args: { discount: number }, via: [screen, plugin] }
  rep_discount: { label: 割引を決める（担当外）, from: [open], who: [role:sales_rep], args: { discount: number }, via: [screen, plugin] }
  set_next:     { label: 次のアクションを決める, from: [open], who: [assignee], args: { next_step: text }, via: [screen, plugin] }
---`

// The screen is handed the discount but not the purpose: the rule on the purpose is not named to it.
const HANDS = `
hands:
  bridge:
    deal:
      fields: [stage, next_step, assignee, discount]
`
const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version: VERSION, op, args })
const stateOf = (id: string) => {
  const row = db.prepare('SELECT version, fields FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json
  return { version: row.version as number, fields: JSON.parse(row.fields) }
}
const makeDeal = (title: string): string => {
  const made = services.recordEngine.create(seller, { kind: 'human' }, { type: 'deal', title, fields: { assignee: seller.userId, stage: 'proposal' } })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  return made.value.record.id
}
const ask = (id: string, discount: number) => bridge(seller, 'records.request_ok', { recordId: id, action: 'set_discount', input: { expectedVersion: stateOf(id).version, args: { discount } } })
/** Approve with the hash the role holder's card shows (someone else may not even read the request). */
const approve = async (m: Json, approvalId: string) => {
  const card = await services.approvals.get(manager, approvalId)
  expect(card.ok, JSON.stringify(card)).toBe(true)
  return services.approvals.approve(m, approvalId, { hash: card.value.approval.hash, reason: '大口なので認めます' }, { showsOkReasons: true })
}
const asked = (r: Json): string => {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.value.approval.id
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-okw-shelf-')
  const dir = join(shelfDir, `sample-flow@${VERSION}`)
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${VERSION}`).replace('  bridge: 1\n', '  bridge: 4\n').replace('\nupgrade:', `${HANDS}\nupgrade:`)
  writeFileSync(join(dir, 'plugin.yaml'), yaml.replace('\nroles:\n', '\nroles:\n  sales_rep: { label: 営業の応援, description: 担当でなくても割引を決める人 }\n'))
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8')
    .replace('  purpose:    {', '  discount:   { label: 割引, kind: number, source: server }\n  purpose:    {')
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
  for (const m of [owner, seller, manager, other, rep]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  expect((await services.plugins.install(owner, 'sample-flow', { version: VERSION, keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
  expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [manager.userId] })).ok).toBe(true)
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})


const DAY = 86_400_000
let now = Date.now()
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let waivers: any
const actDiscount = (m: Json, id: string, discount: number) =>
  services.recordEngine.act(m, { kind: 'human' }, id, 'set_discount', { expectedVersion: stateOf(id).version, args: { discount } })
const usesOf = (id: string) => db.prepare('SELECT rule, granted_by, record_version FROM ok_waiver_uses WHERE company_id = ? AND record_id = ? ORDER BY record_version').all(CO, id) as Json[]
/** Move a record's and its request's past back by `days` (the count asks only of OKs watched for a week, over two). */
const backdate = (ids: string[], days: number) => {
  for (const id of ids) {
    for (const r of db.prepare('SELECT version, at FROM record_ledger WHERE company_id = ? AND record_id = ?').all(CO, id) as Json[]) {
      db.prepare('UPDATE record_ledger SET at = ? WHERE company_id = ? AND record_id = ? AND version = ?').run(new Date(Date.parse(r.at) - days * DAY).toISOString(), CO, id, r.version)
    }
  }
}
/** One OK of the rule, asked by the seller and approved by the manager, `daysAgo` back. */
const okOnce = async (title: string, discount: number, daysAgo: number): Promise<string> => {
  const deal = makeDeal(title)
  const id = asked(await ask(deal, discount))
  const done = await approve(manager, id)
  expect(done.ok, JSON.stringify(done)).toBe(true)
  backdate([deal, id], daysAgo)
  return deal
}

describe('「OK を省く」: asked after enough OKs, given within authority, judged at every write', () => {
  beforeAll(async () => {
    const { createOkWaiverService } = await import('../../src/services/ok-waivers')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const { sqliteTransactions } = await import('../../src/adapters/sqlite/transactions')
    waivers = createOkWaiverService({
      companyData: sqliteCompanyData(db), transactions: sqliteTransactions(db), ids: { newId: () => crypto.randomUUID(), newToken: () => crypto.randomUUID().replace(/-/g, '') + 'abcdef' },
      clock: { now: () => new Date(now).toISOString(), nowMs: () => now } as Json,
      givesOkOn: (m: Json, recordId: string, by: string) => services.recordEngine.givesOkOn(m, recordId, by),
      typeOwner: (companyId: string, type: string) => services.plugins.typeOwner(companyId, type),
      okRowOf: (m: Json, recordId: string, fields: string[]) => services.recordEngine.okRowOf(m, recordId, fields),
      roleOf: (companyId: string, userId: string) => (db.prepare('SELECT role FROM memberships WHERE company_id = ? AND user_id = ?').get(companyId, userId) as Json)?.role ?? null,
      pluginLabel: () => '営業の流れ',
    })
  })

  it('nothing is asked or given before 8 OKs watched for a week over two; then the card proposes the highest OK given', async () => {
    const deals: string[] = []
    for (let i = 0; i < 7; i++) deals.push(await okOnce(`過去の案件${i}`, 16 + (i % 3), 30 - i * 2))
    expect(waivers.ask(manager, 'deal', 'discount_ok')).toBeNull()
    expect(waivers.grant(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 18 }], perDay: 2, how: 'card' }))
      .toMatchObject({ ok: false, body: { code: 'OK_WAIVER_NOT_YET' } })
    // An OK given just now is not counted (not watched for a week yet).
    deals.push(await okOnce('いまの案件', 17, 0))
    expect(waivers.ask(manager, 'deal', 'discount_ok')).toBeNull()
    deals.push(await okOnce('8件目の案件', 17, 8))
    const card = waivers.ask(manager, 'deal', 'discount_ok')
    expect(card).toMatchObject({ count: 8, requesters: 1, range: [{ field: 'discount', op: 'lte', value: 18 }], perDay: 1 })
    // Who does not give this OK is never asked, nor may give it.
    expect(waivers.ask(other, 'deal', 'discount_ok')).toBeNull()
    expect(waivers.grant(other, { type: 'deal', rule: 'discount_ok', range: card.range, perDay: 1, how: 'card' })).toMatchObject({ ok: false, body: { code: 'OK_WAIVER_NOT_GIVER' } })
    // A range outside the declaration, or a day's limit above it: refused.
    expect(waivers.grant(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 30 }], perDay: 1, how: 'card' })).toMatchObject({ ok: false, body: { code: 'OK_WAIVER_OUT_OF_RANGE' } })
    expect(waivers.grant(manager, { type: 'deal', rule: 'discount_ok', range: card.range, perDay: 4, how: 'card' })).toMatchObject({ ok: false, body: { code: 'OK_WAIVER_OUT_OF_RANGE' } })
  })

  it('given: a write inside the range goes through without the OK and is recorded; outside, or moved out later, it still needs the OK', async () => {
    const given = waivers.grant(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 18 }], perDay: 2, how: 'card' })
    expect(given.ok, JSON.stringify(given)).toBe(true)
    expect(waivers.ask(manager, 'deal', 'discount_ok')).toBeNull()

    const deal = makeDeal('省ける案件')
    // The screen is told no OK is needed (nothing to ask), and the write goes through.
    expect((await bridge(seller, 'records.ok_needed', { recordId: deal, action: 'set_discount', input: { expectedVersion: stateOf(deal).version, args: { discount: 18 } } })).value.value)
      .toMatchObject({ oks: [] })
    const written = await actDiscount(seller, deal, 18)
    expect(written.ok, JSON.stringify(written)).toBe(true)
    expect(stateOf(deal).fields.discount).toBe(18)
    expect(usesOf(deal)).toEqual([{ rule: 'discount_ok', granted_by: manager.userId, record_version: stateOf(deal).version }])

    // Outside the range: the OK is needed as before.
    const far = makeDeal('範囲の外の案件')
    expect(await actDiscount(seller, far, 20)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'discount_ok' }] } })
    // A value let through cannot be moved out of the range later without the OK (the range's field is watched too).
    expect(await actDiscount(seller, deal, 22)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'discount_ok' }] } })
    expect(stateOf(deal).fields.discount).toBe(18)
  })

  it('the day\'s limit: past it, the OK is needed again', async () => {
    const one = makeDeal('今日2件目')
    expect((await actDiscount(seller, one, 16)).ok).toBe(true)
    const two = makeDeal('今日3件目')
    expect(await actDiscount(seller, two, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect(usesOf(two)).toEqual([])
  })

  it('only where the giver still gives the OK: their role taken away, the waiver lets nothing through', async () => {
    db.prepare('DELETE FROM ok_waiver_uses WHERE company_id = ?').run(CO)
    expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [] })).ok).toBe(true)
    const deal = makeDeal('役割の外れた後')
    expect(await actDiscount(seller, deal, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_manager', { userIds: [manager.userId] })).ok).toBe(true)
    expect((await actDiscount(seller, deal, 16)).ok).toBe(true)
  })

  it('a waiver bound to another rule (changed since) lets nothing through; ended, nothing either', async () => {
    db.prepare('DELETE FROM ok_waiver_uses WHERE company_id = ?').run(CO)
    const live = db.prepare('SELECT id, rule_hash FROM ok_waivers WHERE company_id = ? AND ended_at IS NULL').get(CO) as Json
    db.exec('DROP TRIGGER ok_waivers_fixed')
    db.prepare('UPDATE ok_waivers SET rule_hash = ? WHERE id = ?').run('sha256:other', live.id)
    const deal = makeDeal('決まりが変わった後')
    expect(await actDiscount(seller, deal, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    db.prepare('UPDATE ok_waivers SET rule_hash = ? WHERE id = ?').run(live.rule_hash, live.id)
    const { migrateOkWaivers } = await import('../../src/db/schema/ok-waivers')
    migrateOkWaivers(db)
    expect((await actDiscount(seller, deal, 16)).ok).toBe(true)

    expect(waivers.end(other, live.id)).toMatchObject({ ok: false })
    expect(waivers.end(manager, live.id)).toMatchObject({ ok: true })
    const after = makeDeal('やめた後')
    expect(await actDiscount(seller, after, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    // A waiver is never rewritten.
    expect(() => db.prepare('UPDATE ok_waivers SET bounds = ? WHERE id = ?').run('[]', live.id)).toThrow(/never rewritten/)
  })

  it('judged at the write against the declaration now and the record: a range past `skippable`, or an owner-only record, lets nothing through', async () => {
    db.prepare('DELETE FROM ok_waiver_uses WHERE company_id = ?').run(CO)
    const hash = (db.prepare('SELECT rule_hash FROM ok_waivers WHERE company_id = ? LIMIT 1').get(CO) as Json).rule_hash
    // Stored past the declaration (25): whatever was saved, the write asks again.
    db.prepare(`INSERT INTO ok_waivers (id, company_id, type, rule, rule_hash, bounds, per_day, shown, granted_by, granted_at, granted_how)
      VALUES ('okw_wide', ?, 'deal', 'discount_ok', ?, ?, 3, '{}', ?, ?, 'setup')`).run(CO, hash, JSON.stringify([{ field: 'discount', op: 'lte', value: 30 }]), manager.userId, ts())
    const deal = makeDeal('広すぎる範囲')
    expect(await actDiscount(seller, deal, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    db.prepare("UPDATE ok_waivers SET ended_at = ?, ended_by = 'x', end_reason = 'person' WHERE id = 'okw_wide'").run(ts())
    db.prepare(`INSERT INTO ok_waivers (id, company_id, type, rule, rule_hash, bounds, per_day, shown, granted_by, granted_at, granted_how)
      VALUES ('okw_fit', ?, 'deal', 'discount_ok', ?, ?, 3, '{}', ?, ?, 'setup')`).run(CO, hash, JSON.stringify([{ field: 'discount', op: 'lte', value: 20 }]), manager.userId, ts())
    expect((await actDiscount(seller, deal, 16)).ok).toBe(true)
    // An owner-only record: no OK can be asked there, and none is skipped.
    const mine = makeDeal('持ち主だけ')
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(seller.userId, CO, mine)
    expect(await actDiscount(seller, mine, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    // A record in a folder its giver cannot read: they could never approve there, so nothing is skipped.
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('okw-secret', ?, '秘密', 'folder', 'repo-okw', ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'okw-r-e', 'okw-secret', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'okw-r-s', 'okw-secret', 'user', ?, 1, 1, ?)`).run(CO, seller.userId, ts())
    const hidden = makeDeal('見えない所の案件')
    db.prepare("UPDATE records SET folder = '秘密' WHERE company_id = ? AND id = ?").run(CO, hidden)
    expect(await actDiscount(seller, hidden, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    // Nor is it one of the OKs they are asked about (the proposal counts only records they read and give the OK on now).
    expect(services.recordEngine.givesOkOn(manager, deal, 'role:sales_manager')).toBe(true)
    expect(services.recordEngine.givesOkOn(manager, hidden, 'role:sales_manager')).toBe(false)
    expect(waivers.end(manager, 'okw_fit')).toMatchObject({ ok: true })
  })

  it('one OK waived and another not: only the other is asked, and the waived one is not told as broken', async () => {
    const { waiverRuleHash } = await import('../../src/services/record-engine/type-rules')
    const { currentTypes } = await import('../../src/services/record-index')
    const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
    const hash = waiverRuleHash(currentTypes(sqliteCompanyData(db).forCompany(CO).records).get('deal')?.definition, 'big_ok')
    db.prepare(`INSERT INTO ok_waivers (id, company_id, type, rule, rule_hash, bounds, per_day, shown, granted_by, granted_at, granted_how)
      VALUES ('okw_big', ?, 'deal', 'big_ok', ?, ?, 3, '{}', ?, ?, 'setup')`).run(CO, hash, JSON.stringify([{ field: 'discount', op: 'lte', value: 50 }]), owner.userId, ts())
    const deal = makeDeal('二つの決まり')
    const planned = await services.recordEngine.planAct(seller, { kind: 'human' }, deal, 'set_discount', { expectedVersion: stateOf(deal).version, args: { discount: 45 } })
    expect(planned.ok, JSON.stringify(planned)).toBe(true)
    expect(planned.value.okNeeded.map((o: Json) => o.rule)).toEqual(['discount_ok'])
    // What else it breaks: the purpose big_ok needs, never big_ok's OK (waived).
    expect(planned.value.rest).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })
    expect(planned.value.rest.body.unmet).toEqual([expect.objectContaining({ rule: 'big_ok' })])
    expect(planned.value.rest.body.unmet[0].ok).toBeUndefined()
    db.prepare("UPDATE ok_waivers SET ended_at = ?, ended_by = 'x', end_reason = 'person' WHERE id = 'okw_big'").run(ts())
  })

  it('「今のままにする」: not asked again for 30 days', async () => {
    now += 0
    expect(waivers.decline(manager, 'deal', 'discount_ok')).toMatchObject({ ok: true })
    expect(waivers.ask(manager, 'deal', 'discount_ok')).toBeNull()
    now += 31 * DAY
    expect(waivers.ask(manager, 'deal', 'discount_ok')).not.toBeNull()
  })
})

describe('「OK を省く」 ②: asked after the OK, taken back by its giver, stopped by itself, told once a day', () => {
  // The app's service (the real clock): the past OKs above are weeks old by now.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let okw: any
  const notices = (userId: string) => db.prepare("SELECT dedupe_key FROM notifications WHERE company_id = ? AND user_id = ? AND kind = 'ok_waiver' ORDER BY dedupe_key").all(CO, userId).map((r: Json) => r.dedupe_key) as string[]
  const undo = (m: Json, id: string, version: number) => services.recordEngine.undo(m, { kind: 'human' }, id, { version, expectedVersion: stateOf(id).version })
  const liveOf = () => db.prepare("SELECT id, end_reason FROM ok_waivers WHERE company_id = ? AND granted_by = ? ORDER BY granted_at DESC, rowid DESC LIMIT 1").get(CO, manager.userId) as Json
  const grantNow = () => okw.grantBody(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 18 }], perDay: 3, how: 'card' })

  beforeAll(() => {
    okw = services.okWaivers
    db.prepare('DELETE FROM ok_waiver_declines WHERE company_id = ?').run(CO)
    db.prepare('DELETE FROM ok_waiver_uses WHERE company_id = ?').run(CO)
  })

  it('right after an OK of the rule, the approve is followed by the card: the facts and the widest the declaration allows', async () => {
    const deal = makeDeal('カードの案件')
    const approval = asked(await ask(deal, 17))
    expect((await approve(manager, approval)).ok).toBe(true)
    const card = okw.askAfterApproval(manager, approval)
    expect(card).toMatchObject({ type: 'deal', typeLabel: expect.any(String), rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 18 }],
      upTo: [{ field: 'discount', op: 'lte', value: 25 }], perDayMax: 3, fields: [{ field: 'discount', label: '割引', kind: 'number' }] })
    expect(card.count).toBeGreaterThanOrEqual(8)
    // Someone who does not give this OK is never asked, even about an approval they can name.
    expect(okw.askAfterApproval(other, approval)).toBeNull()
  })

  it('the giver takes back a write that skipped their OK; anyone else may not; two taken back in a week stop it, and its giver is told once', async () => {
    expect(grantNow().ok).toBe(true)
    const w = liveOf()
    const a = makeDeal('戻す案件A')
    expect((await actDiscount(seller, a, 16)).ok).toBe(true)
    const va = stateOf(a).version
    // Neither the actor's colleague nor anyone without the OK may take it back for them.
    expect(await undo(other, a, va)).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect((await undo(manager, a, va)).ok).toBe(true)
    expect(stateOf(a).fields.discount ?? null).toBeNull()
    expect(db.prepare('SELECT undone_by FROM ok_waiver_uses WHERE company_id = ? AND record_id = ? AND record_version = ?').get(CO, a, va)).toEqual({ undone_by: manager.userId })
    // A write of theirs that skipped nothing is not theirs to take back.
    const plain = makeDeal('省いていない案件')
    expect((await actDiscount(seller, plain, 10)).ok).toBe(true)
    expect(await undo(manager, plain, stateOf(plain).version)).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(liveOf()).toMatchObject({ id: w.id, end_reason: null })

    const b = makeDeal('戻す案件B')
    expect((await actDiscount(seller, b, 17)).ok).toBe(true)
    expect((await undo(manager, b, stateOf(b).version)).ok).toBe(true)
    expect(liveOf()).toMatchObject({ id: w.id, end_reason: 'undone_twice' })
    // Stopped: the next write inside the range needs the OK again.
    const c = makeDeal('止まった後')
    expect(await actDiscount(seller, c, 16)).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET' } })

    okw.sweep(CO)
    okw.sweep(CO)
    expect(notices(manager.userId).filter(k => k.startsWith('ok_waiver:stopped:'))).toEqual([`ok_waiver:stopped:${w.id}`])
    expect(notices(seller.userId)).toEqual([])
    expect(okw.noticeText(manager, `ok_waiver:stopped:${w.id}`)).toContain('7日の間に2件元に戻したので、OK を省くのをやめました')
    expect(okw.noticeText(other, `ok_waiver:stopped:${w.id}`)).toBeNull()
    // The member's notices show it in those words (built when read).
    const listed = services.notifications.list(manager)
    expect(listed.value.items.find((i: Json) => i.kind === 'ok_waiver')?.text).toContain('OK を省くのをやめました')
  })

  it('the previous day\'s digest goes to the giver once, counting only records they read now', async () => {
    const { companyDayOf } = await import('../../shared/core/company-day')
    const yesterday = companyDayOf(new Date(Date.now() - DAY).toISOString(), 'Asia/Tokyo') as string
    const w = liveOf()
    const d = makeDeal('昨日の案件')
    db.prepare(`INSERT INTO ok_waiver_uses (company_id, waiver_id, type, rule, granted_by, record_id, record_version, day, at) VALUES (?, ?, 'deal', 'discount_ok', ?, ?, 1, ?, ?)`)
      .run(CO, w.id, manager.userId, d, yesterday, ts())
    okw.sweep(CO)
    okw.sweep(CO)
    expect(notices(manager.userId).filter(k => k.startsWith('ok_waiver:digest:'))).toEqual([`ok_waiver:digest:${yesterday}`])
    expect(okw.noticeText(manager, `ok_waiver:digest:${yesterday}`)).toMatch(/OK を省いて決まった.+：1件/)
    // Its record made owner-only: no longer counted, and the notice is not shown.
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(seller.userId, CO, d)
    expect(okw.noticeText(manager, `ok_waiver:digest:${yesterday}`)).toBeNull()
  })

  it('the list: the giver sees theirs with the writes they read; an owner sees every one in force and may stop them all; nobody else', async () => {
    expect(grantNow().ok).toBe(true)
    const w = liveOf()
    const e = makeDeal('一覧の案件')
    expect((await actDiscount(seller, e, 16)).ok).toBe(true)
    const mine = okw.list(manager).value
    expect(mine.mayStopAll).toBe(false)
    expect(mine.waivers.find((x: Json) => x.id === w.id)).toMatchObject({ mine: true, say: expect.any(String), uses: [expect.objectContaining({ recordId: e, undone: false })] })
    expect(okw.list(other).value.waivers).toEqual([])
    expect(okw.list(owner).value.waivers.map((x: Json) => x.id)).toContain(w.id)
    // Narrowed from the list: only narrower, never wider.
    expect(okw.grantBody(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 20 }], perDay: 3, how: 'list' }))
      .toMatchObject({ ok: false, body: { code: 'OK_WAIVER_OUT_OF_RANGE' } })
    expect(okw.grantBody(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 17 }], perDay: 2, how: 'list' }).ok).toBe(true)
    expect(okw.stopAll(manager)).toMatchObject({ ok: false })
    expect(okw.stopAll(owner)).toMatchObject({ ok: true, value: { ended: 1 } })
    expect(liveOf().end_reason).toBe('all_stopped')
  })

  it('a waiver whose rule changed ends by the clock, and its giver is told in the plugin\'s words', async () => {
    db.prepare('DELETE FROM ok_waiver_declines WHERE company_id = ?').run(CO)
    expect(grantNow().ok).toBe(true)
    const w = liveOf()
    db.exec('DROP TRIGGER ok_waivers_fixed')
    db.prepare('UPDATE ok_waivers SET rule_hash = ? WHERE id = ?').run('sha256:other', w.id)
    const { migrateOkWaivers } = await import('../../src/db/schema/ok-waivers')
    migrateOkWaivers(db)
    // Before the clock ends it, narrowing it from the list does not renew it under the new rule.
    expect(okw.grantBody(manager, { type: 'deal', rule: 'discount_ok', range: [{ field: 'discount', op: 'lte', value: 17 }], perDay: 3, how: 'list' }))
      .toMatchObject({ ok: false, body: { code: 'OK_WAIVER_NOT_FOUND' } })
    okw.sweep(CO)
    expect(liveOf()).toMatchObject({ id: w.id, end_reason: 'rule_changed' })
    expect(okw.noticeText(manager, `ok_waiver:stopped:${w.id}`)).toMatch(/業務「.+」が新しくなったので、OK を省くのをやめました/)
  })
})
