/**
 * Integration Test: an OK asked from a business plugin's screen for an action on a record of its own ACB type (design
 * 「段12・13 画面から OK をお願いする口」 12/22), on the real services and database. The type's rule says a discount over
 * 15 needs the OK of 営業の責任者 (`ok_by: role:sales_manager`): the screen asks (`records.request_ok`), nothing is
 * written; the one the rule names approves on ACB's own card, and the action runs once, as the one who asked. Anything
 * changed since the request makes it stale, and nothing is written.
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
const CO = 'okr-co'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const VERSION = '0.6.0'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'okr-owner', role: 'owner' }
const seller = { companyId: CO, userId: 'okr-seller', role: 'member' }
const manager = { companyId: CO, userId: 'okr-manager', role: 'member' }
const other = { companyId: CO, userId: 'okr-other', role: 'member' }
const rep = { companyId: CO, userId: 'okr-rep', role: 'member' }

const RULES = `rules:
  discount_ok:
    when: { discount: { gt: 15 } }
    ok_by: role:sales_manager
    say: 割引を 15% より大きくするには、営業の責任者の OK が要ります
  big_ok:
    when: { discount: { gt: 40 } }
    need: { purpose: { filled: true }, owner: { filled: true } }
    ok_by: admin
    say: 割引を 40% より大きくするには、目的を書いて管理者の OK をもらってください
actions:
  set_discount: { label: 割引を決める, from: [open], who: [assignee], args: { discount: number }, via: [screen, plugin] }
  rep_discount: { label: 割引を決める（担当外）, from: [open], who: [role:sales_rep], args: { discount: number }, via: [screen, plugin] }
  set_next:     { label: 次のアクションを決める, from: [open], who: [assignee], args: { next_step: text }, via: [screen, plugin] }
  win:          { label: 受注にする, from: [open], to: won, who: [assignee], args: { discount: number, next_step: text }, via: [screen, plugin] }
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
const approve = async (m: Json, approvalId: string, route: Json = { showsOkReasons: true }) => {
  const card = await services.approvals.get(manager, approvalId)
  expect(card.ok, JSON.stringify(card)).toBe(true)
  return services.approvals.approve(m, approvalId, { hash: card.value.approval.hash, reason: '大口なので認めます' }, route)
}
const asked = (r: Json): string => {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.value.approval.id
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-okr-shelf-')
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

describe('a screen asks the OK a type rule needs; approving runs the action once, as the one who asked', () => {
  it('the action itself is refused for the OK; the request writes nothing; the role holder approves and the value is written once', async () => {
    const deal = makeDeal('値引きの案件')
    const refused = await bridge(seller, 'records.act', { recordId: deal, action: 'set_discount', expectedVersion: stateOf(deal).version, args: { discount: 20 } })
    expect(refused).toMatchObject({ ok: false, body: { code: 'RULE_NOT_MET', unmet: [{ rule: 'discount_ok', ok: { by: 'role:sales_manager' } }] } })
    const before = stateOf(deal)

    const id = asked(await ask(deal, 20))
    expect(stateOf(deal)).toEqual(before)
    expect((await bridge(seller, 'records.ok_status', { approvalId: id })).value.value).toEqual({ state: 'pending' })
    // The same request again: the same one (nothing new).
    expect((await ask(deal, 20)).value.value).toMatchObject({ existing: true, approval: { id } })

    // Someone the rule does not name cannot approve; the record is unchanged.
    expect(await approve(other, id)).toMatchObject({ ok: false })
    expect(stateOf(deal)).toEqual(before)

    // From an app whose card does not show why the OK is asked: refused, the record unchanged, the request still open.
    expect(await approve(manager, id, {})).toMatchObject({ ok: false, body: { code: 'OK_NEEDS_APP' } })
    expect(stateOf(deal)).toEqual(before)

    const done = await approve(manager, id)
    expect(done.ok, JSON.stringify(done)).toBe(true)
    expect(done.value.approval.state).toBe('approved')
    const after = stateOf(deal)
    expect(after.fields.discount).toBe(20)
    expect(after.version).toBe(before.version + 1)
    // Written as the one who asked, through the plugin's screen.
    const entry = db.prepare('SELECT action, actor_id, actor_kind, actor_source FROM record_ledger WHERE company_id = ? AND record_id = ? ORDER BY version DESC LIMIT 1').get(CO, deal)
    expect(entry).toMatchObject({ action: 'set_discount', actor_id: seller.userId, actor_kind: 'human' })
    expect((await bridge(seller, 'records.ok_status', { approvalId: id })).value.value).toEqual({ state: 'approved' })

    // Once: approving again writes nothing more.
    expect((await approve(manager, id)).ok).toBe(false)
    expect(stateOf(deal).version).toBe(after.version)
  })

  it('a record changed after the request (even another field) makes it stale: nothing is written', async () => {
    const deal = makeDeal('途中で変わった案件')
    const id = asked(await ask(deal, 30))
    expect((await bridge(seller, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: stateOf(deal).version, args: { next_step: '見積を送る' } })).ok).toBe(true)
    const before = stateOf(deal)
    const r = await approve(manager, id)
    expect(r).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
    expect(stateOf(deal)).toEqual(before)
    expect((await bridge(seller, 'records.ok_status', { approvalId: id })).value.value).toEqual({ state: 'stale' })
  })

  it('a change that needs no OK is refused as a request; one the requester may not make is refused before any request', async () => {
    const deal = makeDeal('小さな値引きの案件')
    expect(await ask(deal, 10)).toMatchObject({ ok: false, body: { code: 'OK_NOT_NEEDED' } })
    // Not the assignee: the action's own `who` refuses, as it would the write.
    const r = await bridge(other, 'records.request_ok', { recordId: deal, action: 'set_discount', input: { expectedVersion: stateOf(deal).version, args: { discount: 20 } } })
    expect(r.ok).toBe(false)
  })

  it('the one who asked no longer a member: nothing is written, the request stays to be decided', async () => {
    const deal = makeDeal('辞めた人の案件')
    const id = asked(await ask(deal, 25))
    const before = stateOf(deal)
    db.prepare('DELETE FROM memberships WHERE user_id = ? AND company_id = ?').run(seller.userId, CO)
    try {
      expect((await approve(manager, id)).ok).toBe(false)
      expect(stateOf(deal)).toEqual(before)
    } finally {
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${seller.userId}`, seller.userId, CO, 'member', ts(), ts())
    }
    expect((await bridge(seller, 'records.ok_status', { approvalId: id })).value.value).toEqual({ state: 'pending' })
  })

  it('the state of a request is told only to the one who asked', async () => {
    const deal = makeDeal('ほかの人の案件')
    const id = asked(await ask(deal, 40))
    expect((await bridge(manager, 'records.ok_status', { approvalId: id })).ok).toBe(false)
  })

  it('a screen asks whose OK a change would need before writing: the rule is evaluated by the server, nothing is written', async () => {
    const deal = makeDeal('前もって聞く案件')
    const before = stateOf(deal)
    const needed = (m: Json, discount: number) => bridge(m, 'records.ok_needed', { recordId: deal, action: 'set_discount', input: { args: { discount } } })
    expect((await needed(seller, 20)).value.value).toEqual({ oks: [{ rule: 'discount_ok', label: '営業の責任者', say: '割引を 15% より大きくするには、営業の責任者の OK が要ります' }], more: false })
    expect((await needed(seller, 10)).value.value).toEqual({ oks: [], more: false })
    // A rule on a field the screen is not handed: not named, only that more is needed.
    expect((await needed(seller, 45)).value.value).toMatchObject({ oks: [{ rule: 'discount_ok' }], more: true })
    expect(stateOf(deal)).toEqual(before)
    // Someone who may not make the change learns no rule.
    expect((await needed(other, 20)).ok).toBe(false)
    // An argument the screen is not handed is refused, whatever it would need.
    expect((await bridge(seller, 'records.ok_needed', { recordId: deal, action: 'set_discount', input: { args: { purpose: 'x' } } })).ok).toBe(false)
  })

  it('the one who asked no longer allowed the action (a business role taken away, the record unchanged): nothing is written', async () => {
    const deal = makeDeal('応援の人の案件')
    expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_rep', { userIds: [rep.userId] })).ok).toBe(true)
    const id = asked(await bridge(rep, 'records.request_ok', { recordId: deal, action: 'rep_discount', input: { expectedVersion: stateOf(deal).version, args: { discount: 20 } } }))
    expect((await services.pluginRoles.assign(owner, 'sample-flow', 'sales_rep', { userIds: [] })).ok).toBe(true)
    const before = stateOf(deal)
    expect((await approve(manager, id)).ok).toBe(false)
    expect(stateOf(deal)).toEqual(before)
  })

  it('only value changes are asked: links are refused, and so is a record only its owner sees (nobody else may see a request)', async () => {
    const deal = makeDeal('つながりを付ける案件')
    const v = stateOf(deal).version
    expect(await bridge(seller, 'records.request_ok', { recordId: deal, action: 'set_discount', input: { expectedVersion: v, args: { discount: 20 }, links: { customer: [] } } }))
      .toMatchObject({ ok: false, body: { code: 'OK_REQUEST_PLAIN' } })
    // Owner-only (as a place change would leave it): set directly, a deal cannot be made one.
    const id = makeDeal('自分だけの案件')
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(seller.userId, CO, id)
    expect(await bridge(seller, 'records.request_ok', { recordId: id, action: 'set_discount', input: { expectedVersion: stateOf(id).version, args: { discount: 20 } } }))
      .toMatchObject({ ok: false, body: { code: 'OK_REQUEST_PRIVATE' } })
    expect(db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval' AND title LIKE '%自分だけ%'").get(CO).n).toBe(0)
  })

  it('a deal whose type says who reads it (its 担当): the OK goes to someone who reads the deal; a role holder outside it never sees the request', async () => {
    const setAudience = (json: string | null) => db.prepare("UPDATE record_types SET audience = ? WHERE company_id = ? AND name = 'deal'").run(json, CO)
    setAudience('[{"type":"field","id":"assignee"}]')
    try {
      const deal = makeDeal('担当だけの案件')
      const id = asked(await ask(deal, 20))
      const card = await services.approvals.get(seller, id)
      expect(card.ok, JSON.stringify(card)).toBe(true)
      // The 営業の責任者 cannot read the deal: not asked (an owner is), and the request is not theirs to see on any road.
      expect(card.value.approval.approver).not.toBe(manager.userId)
      expect((await services.approvals.get(manager, id)).ok).toBe(false)
      expect((await services.records.get(manager, id)).ok).toBe(false)
      expect((await services.approvals.get(owner, id)).ok).toBe(true)
    } finally {
      setAudience(null)
    }
  })

  it('the screen reads it back when it is opened again: waiting for whom, changed since, how it ended; not another deal\'s, not to who is not among its people', async () => {
    const deal = makeDeal('開き直す案件')
    const lines = async (m: Json, recordId = deal) => {
      const r = await bridge(m, 'approvals.status', { recordId })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      return r.value.value.approvals
    }
    expect(await lines(seller)).toEqual([])
    const id = asked(await ask(deal, 20))
    // The screen is handed some fields alone (`hands.bridge`): the values asked stay on ACB's card.
    const line = { id, operation: 'set_discount', state: 'pending', askedAt: expect.any(String), input: null, waitingFor: [`名前-${manager.userId}`] }
    expect(await lines(seller)).toEqual([line])
    expect(await lines(manager)).toEqual([line])
    expect(await lines(other)).toEqual([])
    expect(await lines(seller, makeDeal('別の案件'))).toEqual([])
    // With every field handed, the fields asked and no more (the service's own answer, before the door narrows it).
    expect(services.approvals.onRecord(seller, 'sample-flow', [], deal)[0].asked).toEqual([{ field: 'discount', after: 20 }])

    // The deal changed since: still pending, but the OK would write nothing. Asked again, the new one waits.
    expect((await bridge(seller, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: stateOf(deal).version, args: { next_step: '見積もりを送る' } })).ok).toBe(true)
    expect(await lines(seller)).toEqual([{ ...line, outdated: true }])
    const again = asked(await ask(deal, 20))
    const now = await lines(seller)
    expect(now.find((l: Json) => l.id === again)).toEqual({ ...line, id: again })
    expect((await approve(manager, again)).ok).toBe(true)
    expect((await lines(seller)).find((l: Json) => l.id === again)).toMatchObject({ state: 'approved', waitingFor: [], byName: `名前-${manager.userId}` })
  })

  it('only the requests about the record are opened: others of the plugin change neither its lines nor how much is read', async () => {
    const deal = makeDeal('お願いの多い会社の案件')
    const mine = [asked(await ask(deal, 20)), asked(await ask(deal, 21))]
    const read = () => {
      const spy = vi.spyOn(db, 'prepare')
      try { return { lines: services.approvals.onRecord(seller, 'sample-flow', [], deal), reads: spy.mock.calls.length } } finally { spy.mockRestore() }
    }
    const alone = read()
    expect(alone.lines.map((l: Json) => l.id).sort()).toEqual([...mine].sort())
    for (let i = 0; i < 5; i++) asked(await ask(makeDeal(`ほかの案件 ${i}`), 20))
    expect(read()).toEqual(alone)
  })

  it('what an OK was asked for that is no field of the record (its new state) is not told as one', async () => {
    const deal = makeDeal('受注の OK を頼む案件')
    asked(await bridge(seller, 'records.request_ok', { recordId: deal, action: 'win', input: { expectedVersion: stateOf(deal).version, args: { discount: 21, next_step: '契約書' } } }))
    expect(services.approvals.onRecord(seller, 'sample-flow', [], deal)[0].asked.map((c: Json) => c.field).sort()).toEqual(['discount', 'next_step'])
  })

  it('two approvals at once write once: one approves, the other is told it is decided, and the record moves one version', async () => {
    const deal = makeDeal('同時に承認する案件')
    const id = asked(await ask(deal, 22))
    const before = stateOf(deal)
    const both = await Promise.all([approve(manager, id), approve(manager, id)])
    expect(both.filter((r: Json) => r.ok)).toHaveLength(1)
    expect(stateOf(deal).version).toBe(before.version + 1)
    const writes = db.prepare("SELECT COUNT(*) AS n FROM record_ledger WHERE company_id = ? AND record_id = ? AND action = 'set_discount'").get(CO, deal).n
    expect(writes).toBe(1)
  })

  it('the plugin or the rule changed after the request (the record untouched): stale, nothing written', async () => {
    // The plugin's install moved on (another package of the same name).
    const first = makeDeal('プラグインが変わった案件')
    const id1 = asked(await ask(first, 26))
    const fp = db.prepare('SELECT fingerprint FROM plugin_installs WHERE company_id = ? AND plugin_id = ?').get(CO, 'sample-flow').fingerprint
    db.prepare('UPDATE plugin_installs SET fingerprint = ? WHERE company_id = ? AND plugin_id = ?').run('f'.repeat(64), CO, 'sample-flow')
    try {
      const before = stateOf(first)
      expect(await approve(manager, id1)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
      expect(stateOf(first)).toEqual(before)
    } finally {
      db.prepare('UPDATE plugin_installs SET fingerprint = ? WHERE company_id = ? AND plugin_id = ?').run(fp, CO, 'sample-flow')
    }
    // The rule the OK was asked under changed (its words, the same type version).
    const second = makeDeal('決まりが変わった案件')
    const id2 = asked(await ask(second, 27))
    const row = db.prepare("SELECT version, definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO)
    const def = JSON.parse(row.definition)
    def.rules.discount_ok.say = '割引を 15% より大きくするには、部長の OK が要ります'
    db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(JSON.stringify(def), CO, row.version)
    try {
      // The card no longer tells the rule's words (they may not be why any more), on top or in the OK's words, and says so.
      expect(services.approvals.onRecord(seller, 'sample-flow', [], second)[0].outdated).toBe(true)
      const card = (await services.approvals.get(manager, id2)).value.approval
      expect(card.glance).toMatchObject({ reasons: [], rulesChanged: true })
      expect(card.okRequest.says).toEqual([])
      expect(card.changes[0]).toMatchObject({ field: 'discount', mark: null })
      const before = stateOf(second)
      expect(await approve(manager, id2)).toMatchObject({ ok: false, body: { code: 'APPROVAL_STALE' } })
      expect(stateOf(second)).toEqual(before)
    } finally {
      db.prepare("UPDATE record_types SET definition = ? WHERE company_id = ? AND name = 'deal' AND version = ?").run(row.definition, CO, row.version)
    }
  })

  it('the card puts on top what the rules speak of and the state, in the rules\' own words; the rest follows; nothing to one who cannot read the record', async () => {
    const made = services.recordEngine.create(seller, { kind: 'human' }, { type: 'deal', title: '大きな割引で受注', fields: { assignee: seller.userId, stage: 'proposal', purpose: '新規の導入', owner: manager.userId } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const deal = made.value.record.id
    const id = asked(await bridge(seller, 'records.request_ok', { recordId: deal, action: 'win', input: { expectedVersion: stateOf(deal).version, args: { next_step: '契約書を送る', discount: 45 } } }))
    const card = (await services.approvals.get(owner, id)).value.approval
    // On top: the field the rules speak of, then the state (never its machine name); then the other change.
    expect(card.changes.map((c: Json) => [c.field, c.mark])).toEqual([['discount', 'rule'], ['state', 'state'], ['next_step', null]])
    expect(card.changes[0]).toMatchObject({ label: '割引', beforeShown: '（空）', afterShown: '45' })
    expect(card.changes[1]).toMatchObject({ label: '状態', before: 'open', after: 'won' })
    expect(card.changes[1].afterShown).not.toBe('won')
    // Each rule's own words once; the field a rule speaks of that does not change is shown with its value.
    expect(card.glance).toEqual({
      reasons: ['割引を 40% より大きくするには、目的を書いて管理者の OK をもらってください', '割引を 15% より大きくするには、営業の責任者の OK が要ります'],
      rulesChanged: false,
      // A person is told only as filled, never by id.
      steady: [{ field: 'purpose', label: 'なんのため', shown: '新規の導入' }, { field: 'owner', label: '責任者', shown: '入っています' }],
    })
    // Gone from the viewer's reach: no change, no reason, no value.
    db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(ts(), CO, deal)
    const unread = (await services.approvals.get(owner, id))
    expect(unread.ok, JSON.stringify(unread)).toBe(true)
    expect(unread.value.approval.changes).toEqual([])
    expect(unread.value.approval.glance).toEqual({ reasons: [], rulesChanged: false, steady: [] })
    expect(unread.value.approval.okRequest.says).toEqual([])
  })

  it('an OK request is never approved in a batch: no batch card holds it, and the batch route is refused', async () => {
    const deal = makeDeal('まとめて承認しない案件')
    const id = asked(await ask(deal, 23))
    const cards = await services.approvalBatches.cards(manager)
    expect(cards.ok).toBe(true)
    expect(JSON.stringify(cards.value)).not.toContain(id)
    const card = await services.approvals.get(manager, id)
    const before = stateOf(deal)
    expect(await services.approvals.approve(manager, id, { hash: card.value.approval.hash, reason: 'まとめて' }, { batch: () => true }))
      .toMatchObject({ ok: false, body: { code: 'CONTENT_CHANGED' } })
    expect(stateOf(deal)).toEqual(before)
  })

  it('the request moved on while the approval was on its way: the write is rolled back with the mark that lost (one request, one write)', async () => {
    const deal = makeDeal('途中で取り下げた案件')
    const id = asked(await ask(deal, 24))
    const before = stateOf(deal)
    const real = services.recordEngine.act
    const spy = vi.spyOn(services.recordEngine, 'act').mockImplementation(async (...args: Json[]) => {
      // The request moved on meanwhile while still waiting (as a change of who approves leaves it): the version the
      // approval read is no longer its version (a settled one is refused earlier, by the approver's check in the write).
      db.prepare('UPDATE record_state SET version = version + 1 WHERE company_id = ? AND record_id = ?').run(CO, id)
      return real.apply(services.recordEngine, args)
    })
    try {
      expect(await approve(manager, id)).toMatchObject({ ok: false, body: { code: 'NOT_PENDING' } })
    } finally {
      spy.mockRestore()
    }
    expect(stateOf(deal)).toEqual(before)
    expect((await bridge(seller, 'records.ok_status', { approvalId: id })).value.value).toEqual({ state: 'pending' })
  })
})
