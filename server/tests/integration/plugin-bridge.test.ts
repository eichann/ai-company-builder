/**
 * Integration Test: a plugin screen's bridge, the server end (plan 4b B6 「橋の関所」,
 * `.claude/rules/plugin-frame.md`) on the real services and database.
 *
 * Guards (each mutation-checked):
 * - the company's grant: only a version the agent policy lists (turned on, not
 *   stopped by the operator, the chosen fingerprint) whose package declares a
 *   screen with this bridge version; another company's plugin is the same answer;
 * - the operation's scope: only the plugin's own types (a record of another type is
 *   the same answer as a missing one), an action only with `via: [… plugin …]`, a
 *   plugin operation only with its use's `via` and only as an approval request;
 * - the person's own rights: `who` still decides (a member who is not the assignee);
 * - the ledger keeps `via` (the plugin and version) and answers cause `plugin`; a
 *   person's own click has none;
 * - `via` holds for every caller: an action without `screen` is refused on the core's
 *   screens, one without `run` for a run-bound AI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'pb-co'
const CO2 = 'pb-co2'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: 'この画面からはできない操作です' } }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any, services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'pb-owner', role: 'owner' }
const member = { companyId: CO, userId: 'pb-member', role: 'member' }
const colleague = { companyId: CO, userId: 'pb-colleague', role: 'member' }
const owner2 = { companyId: CO2, userId: 'pb-owner2', role: 'owner' }
const member2 = { companyId: CO2, userId: 'pb-member2', role: 'member' }
let deal: string, task: string

const ACTIONS = `actions:
  set_next:    { label: 次のアクションを決める, from: [open], who: [assignee, ai], args: { next_step: text }, via: [screen, plugin, run] }
  win:         { label: 受注にする, from: [open], to: won, who: [assignee] }
  pick_stage:  { label: 段階を選ぶ, from: [open], who: [assignee, ai], args: { stage: choice }, via: [plugin] }
  fix_some:    { label: 一部だけ直す, from: [open], who: [assignee, owner, ai], args: { next_step: text, close_date: date, owner: person }, optional: [next_step, close_date, owner], notify: [assignee], via: [screen, plugin] }
  fix_words:   { label: 言葉を直す, from: [open], who: [assignee], args: { next_step: text, close_date: date }, optional: [next_step, close_date], via: [plugin] }
  hold:        { label: 止める, from: [open], who: [assignee, ai], args: { next_step: text }, via: [screen, plugin] }
---`

/** sample-flow as `version`, with actions on its deal type and `update_deal` callable from its screen. */
function putFlow(version: string, opts: { ui: boolean }): void {
  const dir = join(shelfDir, `sample-flow@${version}`)
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  let yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', `version: ${version}`)
    .replace('    note: optional\n    decision: true\n', '    note: optional\n    decision: true\n    via: [screen, plugin]\n')
  expect(yaml).toContain('via: [screen, plugin]')
  if (!opts.ui) {
    yaml = yaml.replace(/\nui:\n[\s\S]*?\n\nupgrade:/, '\n\nupgrade:')
    rmSync(join(dir, 'ui'), { recursive: true })
  }
  writeFileSync(join(dir, 'plugin.yaml'), yaml)
  const dealFile = join(dir, 'types', 'deal.md')
  writeFileSync(dealFile, readFileSync(dealFile, 'utf8').replace(/\nfinal: \[won, lost\]\n---/, `\nfinal: [won, lost]\n${ACTIONS}`))
}

const bridge = (m: Json, op: string, args: Json, at: { pluginId?: string; version?: string } = {}) =>
  services.operationsDoor.bridge(m, { pluginId: at.pluginId ?? 'sample-flow', version: at.version ?? '0.2.0', op, args })
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version as number
const approvalCount = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'approval'").get(CO) as Json).n as number
async function call(user: string, path: string, body: unknown) {
  currentUser.id = user
  const res: Response = await app.request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-pb-shelf-')
  putFlow('0.2.0', { ui: true })
  putFlow('0.3.0', { ui: false })
  // A later version whose 「受注にする」 also takes a stage, which may be left out (「back to the version before」 below).
  putFlow('0.4.0', { ui: true })
  const later = join(shelfDir, 'sample-flow@0.4.0', 'types', 'deal.md')
  writeFileSync(later, readFileSync(later, 'utf8').replace('version: 2', 'version: 3').replace('to: won, who: [assignee] }', 'to: won, who: [assignee], args: { stage: choice }, optional: [stage] }'))
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'log').mockImplementation(() => {})

  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugin-bridge')).pluginBridgeRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  // The consultation AI's route, compared with the door at the end of this file.
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toEqual(expect.arrayContaining(['sample-flow@0.2.0', 'sample-flow@0.3.0']))

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  for (const co of [CO, CO2]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'x', ts(), ts())
    ensureCompanyScope(db, co)
    db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(co, ts(), 'x')
    ensureCoreTypes(sqliteCompanyData(db).forCompany(co).records, ts())
  }
  for (const m of [owner, member, colleague, owner2, member2]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.2.0', keyId: null })).ok).toBe(true)
  const on = await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })
  expect(on.ok, JSON.stringify(on)).toBe(true)
  expect((await services.plugins.install(owner2, 'sample-flow', { version: '0.3.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner2, 'sample-flow', { enabled: true })).ok).toBe(true)

  const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: '見本の案件', fields: { assignee: member.userId } })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  deal = made.value.record.id
  const t = services.recordEngine.create(member, { kind: 'human' }, { type: 'task', title: '見本のやること', fields: { assignee: member.userId } })
  expect(t.ok, JSON.stringify(t)).toBe(true)
  task = t.value.record.id
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe("the company's grant", () => {
  it('a listed version with a screen reads its own types', async () => {
    const r = await bridge(member, 'records.query', { type: 'deal' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.records.map((x: Json) => x.id)).toEqual([deal])
  })

  it('another version, another company, a plugin that does not exist: the same one answer', async () => {
    expect(await bridge(member, 'records.query', { type: 'deal' }, { version: '0.3.0' })).toEqual(REFUSED)
    expect(await bridge(member, 'records.query', { type: 'deal' }, { pluginId: 'no-such-plugin' })).toEqual(REFUSED)
    // The other company turned on 0.3.0, which has no screen: no bridge, though the plugin is on and listed.
    expect((await services.pluginDistribution.pluginsFor(CO2)).map((p: Json) => p.version)).toEqual(['0.3.0'])
    expect(await bridge(member2, 'records.query', { type: 'deal' }, { version: '0.3.0' })).toEqual(REFUSED)
    expect(await bridge(member2, 'records.query', { type: 'deal' })).toEqual(REFUSED)
  })

  it('turned off by the company, or stopped by the operator: nothing passes', async () => {
    expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: false })).ok).toBe(true)
    try {
      expect(await bridge(member, 'records.query', { type: 'deal' })).toEqual(REFUSED)
    } finally { expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true) }
    writeFileSync(join(shelfDir, 'stopped'), 'sample-flow@0.2.0\n')
    try {
      expect(await bridge(member, 'records.query', { type: 'deal' })).toEqual(REFUSED)
    } finally { rmSync(join(shelfDir, 'stopped'), { force: true }) }
    expect((await bridge(member, 'records.query', { type: 'deal' })).ok).toBe(true)
  })
})

describe('a screen of bridge 1', () => {
  it('cannot call the ops of bridge 2, even with their right arguments (an older app shows it and would refuse them)', async () => {
    const before = (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'deal'").get(CO) as Json).n
    for (const [op, args] of [
      ['records.count', { type: 'deal' }], ['records.sum', { type: 'deal', field: 'amount' }], ['people.names', { ids: [member.userId] }],
      ['me.roles', {}], ['records.create', { type: 'deal', title: '作らない', requestId: 'req-bridge1-0001' }],
      ['records.made_files', { recordId: deal }],
    ] as const) expect(await bridge(member, op, args), op).toEqual(REFUSED)
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'deal'").get(CO) as Json).n).toBe(before)
  })
})

describe("the operation's scope", () => {
  it("only the plugin's own types: another type's record is the same answer as a missing one", async () => {
    expect(await bridge(member, 'records.query', { type: 'task' })).toEqual(REFUSED)
    expect(await bridge(member, 'records.query', { type: 'deal', implements: 'work' })).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'BAD_REQUEST' } })
    expect(await bridge(member, 'records.get', { recordId: task })).toEqual(REFUSED)
    expect(await bridge(member, 'records.get', { recordId: 'deal-0000000000000000' })).toEqual(REFUSED)
    expect(await bridge(member, 'records.act', { recordId: task, action: 'complete', expectedVersion: 1 })).toEqual(REFUSED)
    const got = await bridge(member, 'records.get', { recordId: deal })
    expect(got.ok, JSON.stringify(got)).toBe(true)
    expect(got.value.value.record.id).toBe(deal)
  })

  it("a record's links reach only records of the plugin's types: a linked record of another type is left out", async () => {
    const linked = services.recordEngine.create(member, { kind: 'human' }, { type: 'task', title: '案件のやること', fields: { assignee: member.userId }, links: { bundle: [deal] } })
    expect(linked.ok, JSON.stringify(linked)).toBe(true)
    const core = services.records.detailNow(member, deal)
    expect(core.value.links.map((l: Json) => l.record?.id), 'the core screen shows the link').toContain(linked.value.record.id)
    const got = await bridge(member, 'records.get', { recordId: deal })
    expect(got.ok, JSON.stringify(got)).toBe(true)
    expect(got.value.value.links.map((l: Json) => l.record?.id)).not.toContain(linked.value.record.id)
  })

  it("an action only where its type's via names plugin; the default does not", async () => {
    const v = versionOf(deal)
    expect(await bridge(member, 'records.act', { recordId: deal, action: 'win', expectedVersion: v })).toEqual(REFUSED)
    expect(versionOf(deal)).toBe(v)
    const r = await bridge(member, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: v, args: { next_step: '見積を送る' } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(versionOf(deal)).toBe(v + 1)
  })

  it('a plugin operation only through its via, and only as a request (never run)', async () => {
    const before = approvalCount()
    // refresh_deal says no via (the default): the bridge refuses it before anything is asked.
    expect(await bridge(member, 'approvals.request', { recordId: deal, operation: 'refresh_deal', input: {} })).toEqual(REFUSED)
    expect(await bridge(member, 'approvals.request', { recordId: task, operation: 'update_deal', input: {} })).toEqual(REFUSED)
    // update_deal names plugin: it reaches the approval request's own checks (this company has no connector).
    const asked = await bridge(member, 'approvals.request', { recordId: deal, operation: 'update_deal', input: { expectedVersion: 1, fields: { amount: 5 } } })
    expect(asked.ok).toBe(false)
    expect(asked.body.code).not.toBe('PLUGIN_BRIDGE_REFUSED')
    expect(approvalCount()).toBe(before)
  })
})

describe('a frame read after the grant is awaited (second authorization review #3)', () => {
  it('a member removed while the grant is read gets the one answer, nothing of the record', async () => {
    const real = services.pluginDistribution.pluginsFor.bind(services.pluginDistribution)
    let open!: () => void
    const gate = new Promise<void>(resolve => { open = resolve })
    let arrived!: () => void
    const reached = new Promise<void>(resolve => { arrived = resolve })
    const spy = vi.spyOn(services.pluginDistribution, 'pluginsFor').mockImplementationOnce(async (companyId: string) => {
      const listed = await real(companyId)
      arrived()
      await gate
      return listed
    })
    try {
      const pending = bridge(member, 'records.get', { recordId: deal })
      await reached
      db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, member.userId)
      open()
      const got = await pending
      expect(got).toEqual(REFUSED)
      expect(JSON.stringify(got)).not.toContain('見本の案件')
    } finally {
      spy.mockRestore()
      db.prepare('INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${member.userId}`, member.userId, CO, member.role, ts(), ts())
    }
    // Back in the company, the same read works again.
    expect((await bridge(member, 'records.get', { recordId: deal })).ok).toBe(true)
  })
  it('the plugin turned off while the grant is read: the one answer (Codex round 1)', async () => {
    const real = services.pluginDistribution.pluginsFor.bind(services.pluginDistribution)
    let open!: () => void
    const gate = new Promise<void>(resolve => { open = resolve })
    let arrived!: () => void
    const reached = new Promise<void>(resolve => { arrived = resolve })
    const spy = vi.spyOn(services.pluginDistribution, 'pluginsFor').mockImplementationOnce(async (companyId: string) => {
      const listed = await real(companyId)
      arrived()
      await gate
      return listed
    })
    try {
      const pending = bridge(member, 'records.get', { recordId: deal })
      await reached
      db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-flow'").run(CO)
      open()
      expect(await pending).toEqual(REFUSED)
    } finally {
      spy.mockRestore()
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-flow'").run(CO)
    }
    expect((await bridge(member, 'records.get', { recordId: deal })).ok).toBe(true)
  })
})

describe('after a write is awaited, and the operator\'s stop (authorization review follow-up)', () => {
  it('the operator stops the version while the grant is read: once any read sees the stop, the bridge refuses', async () => {
    const real = services.pluginDistribution.pluginsFor.bind(services.pluginDistribution)
    let open!: () => void
    const gate = new Promise<void>(resolve => { open = resolve })
    let arrived!: () => void
    const reached = new Promise<void>(resolve => { arrived = resolve })
    const spy = vi.spyOn(services.pluginDistribution, 'pluginsFor').mockImplementationOnce(async (companyId: string) => {
      const listed = await real(companyId)
      arrived()
      await gate
      return listed
    })
    try {
      const pending = bridge(member, 'records.get', { recordId: deal })
      await reached
      writeFileSync(join(shelfDir, 'stopped'), 'sample-flow@0.2.0\n')
      // Another call reads the stop file meanwhile (every plugin call does).
      expect(await services.pluginShelf.isStopped('sample-flow', '0.2.0')).toBe(true)
      open()
      const got = await pending
      expect(got).toEqual(REFUSED)
      expect(JSON.stringify(got)).not.toContain('見本の案件')
    } finally {
      spy.mockRestore()
      rmSync(join(shelfDir, 'stopped'), { force: true })
      await services.pluginShelf.isStopped('sample-flow', '0.2.0')
    }
    expect((await bridge(member, 'records.get', { recordId: deal })).ok).toBe(true)
  })

  it('the plugin turned off while an action is written: done, but nothing of the record is answered', async () => {
    const real = services.recordEngine.act.bind(services.recordEngine)
    const spy = vi.spyOn(services.recordEngine, 'act').mockImplementationOnce(async (...a: Json[]) => {
      const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
      db.prepare("UPDATE plugin_installs SET enabled = 0 WHERE company_id = ? AND plugin_id = 'sample-flow'").run(CO)
      return r
    })
    const v = versionOf(deal)
    try {
      const got = await bridge(member, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: v, args: { next_step: '止められた後の一歩' } })
      expect(got).toEqual(REFUSED)
      expect(JSON.stringify(got)).not.toContain('止められた後の一歩')
      expect(versionOf(deal)).toBe(v + 1)
    } finally {
      spy.mockRestore()
      db.prepare("UPDATE plugin_installs SET enabled = 1 WHERE company_id = ? AND plugin_id = 'sample-flow'").run(CO)
    }
  })

  it('the engine\'s answer projected before the grant was read again: the record is the one read now, a field it no longer shows leaves the entry (Codex follow-up round 1)', async () => {
    const real = services.recordEngine.act.bind(services.recordEngine)
    // As if a source value (a quote) was shown when the engine answered and its source was taken away just after.
    const spy = vi.spyOn(services.recordEngine, 'act').mockImplementationOnce(async (...a: Json[]) => {
      const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
      if (!r.ok) return r
      return { ok: true, value: { ...r.value, record: { ...r.value.record, fields: { ...r.value.record.fields, basis: '前に見えていた引用' } }, entry: { ...r.value.entry, changes: [...r.value.entry.changes, { field: 'basis', before: null, after: '前に見えていた引用' }] } } }
    })
    try {
      const v = versionOf(deal)
      const got = await bridge(member, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: v, args: { next_step: '読み直した後の一歩' } })
      expect(got.ok, JSON.stringify(got)).toBe(true)
      expect(JSON.stringify(got)).not.toContain('前に見えていた引用')
      expect(got.value.value.entry.changes.map((c: Json) => c.field)).toContain('next_step')
    } finally { spy.mockRestore() }
  })

  it('a link line naming a record the person does not read leaves the entry (follow-up round 3)', async () => {
    const real = services.recordEngine.act.bind(services.recordEngine)
    const spy = vi.spyOn(services.recordEngine, 'act').mockImplementationOnce(async (...a: Json[]) => {
      const r = await (real as (...x: Json[]) => Promise<Json>)(...a)
      if (!r.ok) return r
      return { ok: true, value: { ...r.value, entry: { ...r.value.entry, changes: [...r.value.entry.changes, { field: 'links.related', before: null, after: 'deal-hidden0000000001' }] } } }
    })
    try {
      const v = versionOf(deal)
      const got = await bridge(member, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: v, args: { next_step: 'つながりの行' } })
      expect(got.ok, JSON.stringify(got)).toBe(true)
      expect(JSON.stringify(got)).not.toContain('deal-hidden0000000001')
      expect(got.value.value.entry.changes.map((c: Json) => c.field)).toContain('next_step')
    } finally { spy.mockRestore() }
  })

  it('the approval card is the one read for the person now, not the one made before the grant was read again (follow-up round 3)', async () => {
    const spy = vi.spyOn(services.approvals, 'request').mockImplementationOnce(async () => (
      { ok: true, value: { outcome: 'approval-requested', approval: { id: 'approval-not-theirs', summary: '前に読まれたカード' } } }
    ))
    try {
      const got = await bridge(member, 'approvals.request', { recordId: deal, operation: 'update_deal', input: { expectedVersion: 1, fields: { amount: 5 } } })
      expect(JSON.stringify(got)).not.toContain('前に読まれたカード')
    } finally { spy.mockRestore() }
  })

  it('the person removed while an approval request is made: nothing of it is answered', async () => {
    const spy = vi.spyOn(services.approvals, 'request').mockImplementationOnce(async () => {
      db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, member.userId)
      return { ok: true, value: { outcome: 'approval-requested', approval: { id: 'approval-made-meanwhile' } } }
    })
    try {
      const got = await bridge(member, 'approvals.request', { recordId: deal, operation: 'update_deal', input: { expectedVersion: 1, fields: { amount: 5 } } })
      expect(got).toEqual(REFUSED)
    } finally {
      spy.mockRestore()
      db.prepare('INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${member.userId}`, member.userId, CO, member.role, ts(), ts())
    }
  })
})

describe("the person's own rights", () => {
  it('who still decides: a colleague who is not the assignee cannot do it through the screen', async () => {
    const v = versionOf(deal)
    const r = await bridge(colleague, 'records.act', { recordId: deal, action: 'set_next', expectedVersion: v, args: { next_step: '別の人' } })
    expect(r).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'NOT_ALLOWED' } })
    expect(versionOf(deal)).toBe(v)
  })
})

describe('the ledger', () => {
  it("keeps the plugin and version for a change through the screen (cause plugin); a person's own click has none", async () => {
    const v = versionOf(deal)
    const viaBridge = await call(member.userId, `/api/companies/${CO}/plugin-bridge`,
      { pluginId: 'sample-flow', version: '0.2.0', op: 'records.act', args: { recordId: deal, action: 'pick_stage', expectedVersion: v, args: { stage: 'proposal' } } })
    expect(viaBridge.status, JSON.stringify(viaBridge.body)).toBe(200)
    const byHand = await call(member.userId, `/api/companies/${CO}/records/item/${deal}/actions/set_next`,
      { expectedVersion: v + 1, args: { next_step: '電話する' }, via: { plugin: 'forged', version: '9.9.9' } })
    expect(byHand.status, JSON.stringify(byHand.body)).toBe(200)
    const entries = services.recordEngine.history(member, deal).value.entries as Json[]
    expect(entries.find(e => e.version === v + 1)).toMatchObject({ action: 'pick_stage', actorKind: 'human', via: { plugin: 'sample-flow', version: '0.2.0' }, cause: 'plugin' })
    const own = entries.find(e => e.version === v + 2)
    expect(own).toMatchObject({ action: 'set_next', cause: 'person' })
    expect(own.via ?? null).toBeNull()
  })

  it('a refusal answers one shape over HTTP; a body of another shape is 400', async () => {
    const r = await call(member.userId, `/api/companies/${CO}/plugin-bridge`, { pluginId: 'sample-flow', version: '0.3.0', op: 'records.get', args: { recordId: deal } })
    expect(r).toEqual({ status: 403, body: { error: 'この画面からはできない操作です', code: 'PLUGIN_BRIDGE_REFUSED' } })
    const bad = await call(member.userId, `/api/companies/${CO}/plugin-bridge`, { pluginId: 'sample-flow', version: '0.2.0', op: 'files.read', args: {} })
    expect(bad).toEqual({ status: 400, body: { error: 'unknown op', code: 'UNKNOWN_OP' } })
    const large = (args: Json) => call(member.userId, `/api/companies/${CO}/plugin-bridge`, { pluginId: 'sample-flow', version: '0.2.0', op: 'approvals.request', args })
    const TOO_LARGE = { status: 413, body: { error: 'args too large', code: 'BAD_REQUEST' } }
    expect(await large({ recordId: deal, operation: 'update_deal', input: { note: 'x'.repeat(64_000) } })).toEqual(TOO_LARGE)
    // The whole request over its limit is refused before it is read: not even the op is told.
    expect(await call(member.userId, `/api/companies/${CO}/plugin-bridge`, { pluginId: 'sample-flow', version: '0.2.0', op: 'files.read', args: { x: 'x'.repeat(300_000) } })).toEqual(TOO_LARGE)
    // No arguments, another shape, and a key a plain object would drop.
    const raw = async (args: string) => {
      const res: Response = await app.request(`/api/companies/${CO}/plugin-bridge`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `{"pluginId":"sample-flow","version":"0.2.0","op":"me.roles"${args}}` })
      return { status: res.status, body: await res.json() as Json }
    }
    for (const args of ['', ',"args":null', ',"args":[]']) expect(await raw(args)).toEqual({ status: 400, body: { error: 'args must be an object', code: 'BAD_REQUEST' } })
    expect(await raw(',"args":{"__proto__":{"a":1}}')).toEqual({ status: 400, body: { error: 'unknown keys', code: 'BAD_REQUEST' } })
    // The app's press mark: only `true` is a shape (it rides on reads too, which it changes nothing for).
    expect(await raw(',"args":{},"pressed":true')).toEqual(await raw(',"args":{}'))
    for (const mark of ['false', '"yes"', '1']) expect((await raw(`,"args":{},"pressed":${mark}`)).status).toBe(400)
    // The widest arguments within the limit pass the size check.
    expect((await large({ recordId: deal, operation: 'nope', input: { note: 'あ'.repeat(63_000) } })).status).toBe(403)
  })
})

describe('via holds for every caller', () => {
  it("an action without screen is refused on the core's screens; one without run for a run-bound AI", async () => {
    const v = versionOf(deal)
    expect(await services.recordEngine.act(member, { kind: 'human' }, deal, 'pick_stage', { expectedVersion: v, args: { stage: 'quote' } }))
      .toMatchObject({ ok: false, body: { code: 'NOT_VIA' } })
    expect(await services.recordEngine.act(member, { kind: 'ai', source: 'claude-code', runId: 'pb-run' }, deal, 'hold', { expectedVersion: v, args: { next_step: 'x' } }))
      .toMatchObject({ ok: false, body: { code: 'NOT_VIA' } })
    expect(versionOf(deal)).toBe(v)
    // A consultation (no run) is the core's screen: `hold` lists it.
    const r = await services.recordEngine.act(member, { kind: 'ai', source: 'claude-code' }, deal, 'hold', { expectedVersion: v, args: { next_step: 'y' } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
  })
})

/**
 * The consultation AI (⑤: routes/records-ai.ts, a record token of the member's turn) and the door (here its bridge,
 * with a plugin that hands every field) for the same member and the same records (design 組み直し 12/20 §3-6,
 * step 2). What is the same is pinned as the same; each difference is pinned by name, so moving ⑤ onto the door
 * (planned right after step 3) shows, case by case, which difference it keeps and which it ends.
 */
describe('⑤ 相談の AI と口の答えを並べる（同じ人・同じ記録で、同じ所と違う所）', () => {
  let token: string
  let rec: string
  const ai = async (method: string, path: string, body?: unknown) => {
    currentUser.id = null
    const res: Response = await app.request(`/api/records-ai${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    return { status: res.status, body: await res.json().catch(() => null) as Json }
  }
  beforeAll(async () => {
    const issued = await call(member.userId, `/api/companies/${CO}/me/record-tokens`, { conversationId: 'conv-compare', agent: 'claude-code', scope: 'act', memberTurn: true })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    token = issued.body.data.token
    const made = services.recordEngine.create(member, { kind: 'human' }, { type: 'deal', title: '並べる案件', fields: { assignee: member.userId, owner: colleague.userId, stage: 'proposal' } })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    rec = made.value.record.id
  })

  it('同じ：1件を読むと、同じ記録の同じ中身（版・状態・欄）', async () => {
    const viaAi = await ai('GET', `/item/${rec}`)
    const viaDoor = await bridge(member, 'records.get', { recordId: rec })
    expect(viaAi.status, JSON.stringify(viaAi.body)).toBe(200)
    expect(viaDoor.ok, JSON.stringify(viaDoor)).toBe(true)
    const pick = (r: Json) => ({ id: r.id, type: r.type, title: r.title, state: r.state, version: r.version, fields: r.fields })
    expect(pick(viaDoor.value.value.record)).toEqual(pick(viaAi.body.data.record))
    expect(viaDoor.value.value.record).toMatchObject({ id: rec, state: 'open', version: 1, fields: { assignee: member.userId, owner: colleague.userId, stage: 'proposal' } })
  })

  it('同じ：一覧で読むと、同じ記録が同じ数だけ', async () => {
    const viaAi = await ai('POST', '/query', { type: 'deal' })
    const viaDoor = await bridge(member, 'records.query', { type: 'deal' })
    expect(viaDoor.ok, JSON.stringify(viaDoor)).toBe(true)
    expect(viaDoor.value.value.total).toBe(viaAi.body.data.total)
    expect(viaDoor.value.value.records.map((r: Json) => r.id).sort()).toEqual(viaAi.body.data.records.map((r: Json) => r.id).sort())
    expect(viaDoor.value.value.records.map((r: Json) => r.id)).toEqual(expect.arrayContaining([deal, rec]))
  })

  it('違う①：⑤は会社の記録なら型を問わず読める。口はプラグインの型だけ（範囲の付け方が違う）', async () => {
    expect((await ai('GET', `/item/${task}`)).status).toBe(200)
    expect(await bridge(member, 'records.get', { recordId: task })).toEqual(REFUSED)
  })

  it('違う②：名前は、⑤は答えの中の社員の ID すべてに付ける。口は名前を聞く操作だけで、橋の版2から', async () => {
    const viaAi = await ai('GET', `/item/${rec}`)
    expect(Object.keys(viaAi.body.data.people ?? {}).sort()).toEqual([colleague.userId, member.userId].sort())
    // This screen speaks bridge 1: no names from the door at all. On bridge 2 the door names only the ids asked that
    // sit in a handed person field of a record the person reads (operations-handed.test.ts, people.names).
    expect(await bridge(member, 'people.names', { ids: [member.userId, colleague.userId] })).toEqual(REFUSED)
    const viaDoor = await bridge(member, 'records.get', { recordId: rec })
    expect(viaDoor.ok, JSON.stringify(viaDoor)).toBe(true)
    expect('people' in viaDoor.value.value, 'the door adds no names to a read').toBe(false)
  })

  it('違う③：同じ操作でも、⑤は「本体の画面」、口（橋）は「プラグイン」として via で分かれる', async () => {
    // pick_stage: via [plugin] — the door's, not ⑤'s.
    const v = versionOf(rec)
    expect((await ai('POST', `/item/${rec}/actions/pick_stage`, { expectedVersion: v, args: { stage: 'quote' } })).body.code).toBe('NOT_VIA')
    const viaDoor = await bridge(member, 'records.act', { recordId: rec, action: 'pick_stage', expectedVersion: v, args: { stage: 'quote' } })
    expect(viaDoor.ok, JSON.stringify(viaDoor)).toBe(true)
    // win: no via (so screen and run) and `who` without ai — ⑤ is refused as an AI, the door as not via plugin.
    const w = versionOf(rec)
    expect((await ai('POST', `/item/${rec}/actions/win`, { expectedVersion: w })).body.code).toBe('NOT_ALLOWED')
    expect(await bridge(member, 'records.act', { recordId: rec, action: 'win', expectedVersion: w })).toEqual(REFUSED)
    expect(versionOf(rec)).toBe(w)
    // hold: via [screen, plugin] — ⑤ is the core's screen (a consultation, no run), so it may; a run may not (above).
    expect((await ai('POST', `/item/${rec}/actions/hold`, { expectedVersion: w, args: { next_step: '待つ' } })).status).toBe(200)
    // set_next: via [screen, plugin, run], who [assignee, ai] — both may, and the ledger tells them apart: the AI in
    // that conversation, or the person through the plugin.
    expect((await ai('POST', `/item/${rec}/actions/set_next`, { expectedVersion: w + 1, args: { next_step: '電話' } })).status).toBe(200)
    expect((await bridge(member, 'records.act', { recordId: rec, action: 'set_next', expectedVersion: w + 2, args: { next_step: '訪問' } })).ok).toBe(true)
    const h = services.recordEngine.history(member, rec)
    expect(h.ok, JSON.stringify(h)).toBe(true)
    const [byDoor, byAi] = h.value.entries.filter((e: Json) => e.action === 'set_next').slice(-2).reverse()
    expect({ kind: byAi.actorKind, cause: byAi.cause }).toEqual({ kind: 'ai', cause: 'ai' })
    expect({ kind: byDoor.actorKind, cause: byDoor.cause }).toEqual({ kind: 'human', cause: 'plugin' })
  })

  it('違う④：無い記録の断りの形が違う。⑤は理由の符号（RECORD_NOT_FOUND）、口は範囲の外と同じ1つの断り', async () => {
    expect((await ai('GET', '/item/deal-0000000000000000')).body.code).toBe('RECORD_NOT_FOUND')
    expect(await bridge(member, 'records.get', { recordId: 'deal-0000000000000000' })).toEqual(REFUSED)
  })
})

describe('an action whose arguments may be left out (`optional`)', () => {
  const act = (action: string, args: Json, who: Json = member) => bridge(who, 'records.act', { recordId: mine, action, expectedVersion: versionOf(mine), args })
  const fields = async () => (await bridge(member, 'records.get', { recordId: mine })).value.value.record.fields as Json
  let mine: string
  beforeAll(async () => {
    const made = services.recordEngine.create(member, { kind: 'human' }, {
      type: 'deal', title: '一部だけ直す案件', fields: { assignee: member.userId, next_step: '電話する', close_date: '2026-12-25', owner: colleague.userId },
    })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    mine = made.value.record.id
  })

  it('what is left out keeps its value, and is in neither the ledger nor the notice of the change', async () => {
    db.prepare('DELETE FROM notifications WHERE company_id = ?').run(CO)
    // The 責任者 changes it; the assignee is told.
    const r = await act('fix_some', { close_date: '2027-01-15' }, colleague)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.entry.changes).toEqual([{ field: 'close_date', before: '2026-12-25', after: '2027-01-15' }])
    const stored = db.prepare('SELECT changes FROM record_ledger WHERE record_id = ? ORDER BY version DESC LIMIT 1').get(mine) as { changes: string }
    expect(JSON.parse(stored.changes).map((c: Json) => c.field)).toEqual(['close_date'])
    expect(await fields()).toMatchObject({ next_step: '電話する', close_date: '2027-01-15', owner: colleague.userId })
    const told = db.prepare('SELECT * FROM notifications WHERE company_id = ? AND record_id = ?').all(CO, mine) as Json[]
    expect(told.map(n => n.user_id)).toEqual([member.userId])
    for (const n of told) for (const left of ['電話する', '次のアクション', 'next_step', '責任者']) expect(JSON.stringify(n)).not.toContain(left)
  })

  it('nothing given at all is refused and nothing is written; `null` is no way to empty a field', async () => {
    const v = versionOf(mine)
    for (const args of [{}, null]) expect(await (args ? act('fix_some', args) : bridge(member, 'records.act', { recordId: mine, action: 'fix_some', expectedVersion: v }))).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'ARG_REQUIRED' } })
    expect(await act('fix_some', { next_step: null })).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'ARG_REQUIRED' } })
    expect(await act('fix_some', { close_date: 'いつか' })).toMatchObject({ ok: false, body: { code: 'BAD_VALUE' } })
    expect(versionOf(mine)).toBe(v)
  })

  it('the same words again, with the rest left out, change nothing: no entry, no new version', async () => {
    const v = versionOf(mine)
    const r = await act('fix_words', { next_step: (await fields()).next_step })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.entry).toBeNull()
    expect(versionOf(mine)).toBe(v)
  })

  it('an action that says nothing of it needs every argument, as before', async () => {
    const v = versionOf(mine)
    expect(await act('hold', {})).toMatchObject({ ok: false, kind: 'bad-request', body: { code: 'ARG_REQUIRED' } })
    expect(versionOf(mine)).toBe(v)
  })

  it('who may do it is the same: another member who reads the record is refused', async () => {
    expect(await act('fix_some', { next_step: '横から' }, owner)).toMatchObject({ ok: false, kind: 'forbidden' })
  })

  it('back to the version before: the type keeps the later definition, and its old way of working still passes', async () => {
    const at = async (version: string) => {
      const r = await services.plugins.install(owner, 'sample-flow', { version, keyId: null })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      const on = await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })
      expect(on.ok, JSON.stringify(on)).toBe(true)
    }
    const winArgs = () => (JSON.parse((db.prepare("SELECT definition FROM record_types WHERE company_id = ? AND name = 'deal' ORDER BY version DESC LIMIT 1").get(CO) as Json).definition)).actions.win.args as Json
    await at('0.4.0')
    await at('0.2.0')
    expect(winArgs()).toEqual({ stage: 'choice' })
    // As the version before calls it: the record only moves.
    const r = await services.recordEngine.act(member, { kind: 'human' }, mine, 'win', { expectedVersion: versionOf(mine) })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.entry.changes.map((c: Json) => c.field)).toEqual(['state'])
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

// The gate: server/src/services/record-engine/create.ts
describe('作る時に入れられない欄（on_create: refuse）は、どの入口から作っても断る', () => {
  const deals = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'deal'").get(CO) as Json).n as number
  const body = (fields: Json) => ({ type: 'deal', title: '作る時の欄', folder: '企画部', fields: { assignee: member.userId, ...fields } })
  const NO = { code: 'FIELD_NOT_ON_CREATE', error: expect.stringContaining('段階') }
  let token: string
  const ways: Record<string, (fields: Json) => Promise<{ status: number; body: Json }>> = {
    '本体の画面': fields => call(member.userId, `/api/companies/${CO}/records/item`, body(fields)),
    '相談の AI': async fields => {
      currentUser.id = null
      const res: Response = await app.request('/api/records-ai/item', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body(fields)) })
      return { status: res.status, body: await res.json() as Json }
    },
    '直接の呼び出し（owner でも）': async fields => { const r = services.recordEngine.create(owner, { kind: 'human' }, body(fields)); return { status: r.ok ? 201 : 400, body: r.ok ? {} : r.body } },
  }
  beforeAll(async () => {
    db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('pb-d-plan', CO, '企画部', '企画部', ts(), ts())
    const issued = await call(member.userId, `/api/companies/${CO}/me/record-tokens`, { conversationId: 'conv-on-create', agent: 'claude-code', scope: 'act', memberTurn: true })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    token = issued.body.data.token
  })

  it('印の前は入れられる（今ある型は変わらない）。印の後は、値でも空でも作成ごと断り、入れなければ作れる', async () => {
    for (const [way, make] of Object.entries(ways)) { const r = await make({ stage: 'proposal' }); expect(r.status, `${way} ${JSON.stringify(r.body)}`).toBe(201) }
    await markNotOnCreate(CO, 'stage')
    const before = deals()
    for (const [way, make] of Object.entries(ways)) {
      for (const stage of ['proposal', null]) {
        const r = await make({ stage })
        expect(r.status, way).toBe(400)
        expect(r.body, way).toMatchObject(NO)
      }
    }
    expect(deals()).toBe(before)
    for (const [way, make] of Object.entries(ways)) expect((await make({ next_step: '電話' })).status, way).toBe(201)
  })

  it('作った後は、型の操作で入れられる', async () => {
    await markNotOnCreate(CO, 'stage')
    const made = services.recordEngine.create(member, { kind: 'human' }, body({}))
    const r = await bridge(member, 'records.act', { recordId: made.value.record.id, action: 'pick_stage', expectedVersion: 1, args: { stage: 'quote' } })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(r.value.value.record.fields.stage).toBe('quote')
  })
})
