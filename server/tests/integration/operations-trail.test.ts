/**
 * A record's own 経緯 for its plugin's screen (`records.trail`, bridge 4) on the real engine and door: 「前 → 後」, putting
 * a value back and 「AI がしたこと」 for a plugin in ACB alone (`records.history` tells only of writes to an outside system).
 *
 * Guards: only a record the person reads; of each change only the handed fields' and the state's values (never a
 * hidden field, the title line, a link or a place); a change of hidden fields alone is not told nor counted toward
 * `more`; the reason only when all of a change is shown; a name only of someone who reads the record now; who caused
 * it as the 経緯 says (a person through the screen, the AI).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) => new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `名前-${id}` }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'tr-co'
const ts = () => new Date().toISOString()
const FIXTURES = join(__dirname, '../fixtures/plugins')
const REFUSED = { ok: false, kind: 'forbidden', body: { code: 'PLUGIN_BRIDGE_REFUSED', error: 'この画面からはできない操作です' } }
const HANDED = ['stage', 'next_step', 'assignee']

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let services: any, db: any
let shelfDir: string
const owner = { companyId: CO, userId: 'tr-owner', role: 'owner' }
const member = { companyId: CO, userId: 'tr-member', role: 'member' }
const colleague = { companyId: CO, userId: 'tr-colleague', role: 'member' }
const leaver = { companyId: CO, userId: 'tr-leaver', role: 'member' }

const HANDS = `
hands:
  bridge:
    deal:
      fields: [${HANDED.join(', ')}]
`
const ACTIONS = `actions:
  set_next:       { label: 次のアクションを決める, from: [open], who: [assignee, ai], args: { next_step: text }, via: [screen, plugin, run] }
  set_purpose:    { label: 目的を書く, from: [open], who: [assignee], args: { purpose: text }, via: [screen] }
  set_next_and_purpose: { label: 次と目的を書く, from: [open], who: [assignee], args: { next_step: text, purpose: text }, via: [screen] }
  hand_over:      { label: 担当を替える, from: [open], who: [assignee], args: { assignee: person }, via: [screen, plugin] }
  win:            { label: 受注にする, from: [open], to: won, who: [assignee], via: [screen, plugin] }
  next_with_customer: { label: 次と顧客を決める, from: [open], who: [anyone], args: { next_step: text }, links: [customer], via: [screen] }
---`

const bridge = (m: Json, op: string, args: Json) => services.operationsDoor.bridge(m, { pluginId: 'sample-flow', version: '0.6.0', op, args })
const versionOf = (id: string) => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as Json).version
const act = async (m: Json, id: string, action: string, args: Json, note?: string) => {
  const r = await bridge(m, 'records.act', { recordId: id, action, expectedVersion: versionOf(id), args, ...(note ? { note } : {}) })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
/** A change on ACB's own screen (an action the plugin's screen may not use: it writes a field not handed). */
const actOnAcb = async (m: Json, id: string, action: string, args: Json, note?: string) => {
  const r = await services.recordEngine.act(m, { kind: 'human' }, id, action, { expectedVersion: versionOf(id), args, ...(note ? { note } : {}) })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
const trail = async (m: Json, recordId: string) => bridge(m, 'records.trail', { recordId })
const make = (as: Json, title: string, fields: Json, folder?: string) => {
  const made = services.recordEngine.create(as, { kind: 'human' }, { type: 'deal', title, ...(folder ? { folder } : {}), fields })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  return made.value.record.id as string
}

beforeAll(async () => {
  shelfDir = makeTempDir('acb-tr-shelf-')
  const dir = join(shelfDir, 'sample-flow@0.6.0')
  cpSync(join(FIXTURES, 'sample-flow'), dir, { recursive: true })
  const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8').replace('version: 0.2.0', 'version: 0.6.0').replace('\nupgrade:', `${HANDS}\nupgrade:`).replace('  bridge: 1\n', '  bridge: 4\n')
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
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-flow@0.6.0')

  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  const { sqliteCompanyData } = await import('../../src/adapters/sqlite/company-data')
  const { ensureCoreTypes } = await import('../../src/services/record-index')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'x', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  ensureCoreTypes(sqliteCompanyData(db).forCompany(CO).records, ts())
  for (const m of [owner, member, colleague, leaver]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, m.companyId, m.role, ts(), ts())
  }
  // 営業部: only the colleague reads it (and the owner).
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('tr-d-sales', CO, '営業部', '営業部', ts(), ts())
  db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('tr-s-sales', ?, '営業部', 'folder', ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'tr-r1', 'tr-s-sales', 'everyone', NULL, 0, 0, ?)`).run(CO, ts())
  db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'tr-r2', 'tr-s-sales', 'user', ?, 1, 1, ?)`).run(CO, colleague.userId, ts())
  expect((await services.plugins.install(owner, 'sample-flow', { version: '0.6.0', keyId: null })).ok).toBe(true)
  expect((await services.plugins.setEnabled(owner, 'sample-flow', { enabled: true })).ok).toBe(true)
})

afterAll(() => {
  rmSync(shelfDir, { recursive: true, force: true })
  delete process.env.PLUGINS_DIR
})

describe('records.trail：記録の経緯を、画面に渡した欄だけ', () => {
  it('前 → 後・だれが・理由を、新しい順に。渡していない欄・題名は出ず、渡していない欄だけの変更は行ごと出ない', async () => {
    const id = make(member, '見本の案件', { assignee: member.userId, stage: 'proposal', purpose: '見せない目的', confidence: 'b' })
    await act(member, id, 'set_next', { next_step: '見積もりを送る' }, '会議で決めた')
    await actOnAcb(member, id, 'set_purpose', { purpose: '見せない目的2' }, '目的の理由（見せない）')
    await actOnAcb(member, id, 'set_next_and_purpose', { next_step: '電話する', purpose: '見せない目的3' }, '両方の理由（見せない欄も変えた）')
    const ai = await services.recordEngine.act(member, { kind: 'ai', source: 'claude-code', conversationId: 'c', runId: null }, id, 'set_next', { expectedVersion: versionOf(id), args: { next_step: 'AI の案：資料を足す' } })
    expect(ai.ok, JSON.stringify(ai)).toBe(true)

    const r = await trail(member, id)
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const { entries, more } = r.value.value
    expect(more).toBe(false)
    expect(JSON.stringify(r)).not.toContain('見せない')
    expect(entries.map((e: Json) => e.action)).toEqual(['set_next', 'set_next_and_purpose', 'set_next', 'create'])
    // The AI's change: who caused it, with the owner's name (their AI).
    expect(entries[0]).toMatchObject({ by: 'ai', byName: `名前-${member.userId}`, changes: [{ field: 'next_step', before: '電話する', after: 'AI の案：資料を足す' }] })
    // A change of a hidden field too: only the handed part, and no reason (it may speak of the hidden one).
    expect(entries[1]).toMatchObject({ by: 'person', changes: [{ field: 'next_step', before: '見積もりを送る', after: '電話する' }], note: null })
    expect(entries[2]).toMatchObject({ by: 'plugin', byName: `名前-${member.userId}`, note: '会議で決めた', changes: [{ field: 'next_step', before: null, after: '見積もりを送る' }] })
    // The create: the handed fields it set, never the hidden ones.
    for (const c of entries[3].changes) expect(['stage', 'assignee', 'state']).toContain(c.field)
    for (const e of entries) {
      expect(Object.keys(e).sort()).toEqual(['action', 'at', 'by', 'byName', 'changes', 'from', 'note', 'version'])
      for (const c of e.changes) expect(c.field === 'state' || HANDED.includes(c.field), c.field).toBe(true)
    }
  })

  it('状態の変わり目も出る（画面がもう読める物）', async () => {
    const id = make(member, '受注する案件', { assignee: member.userId, stage: 'final' })
    await act(member, id, 'win', {})
    const { entries } = (await trail(member, id)).value.value
    expect(entries[0]).toMatchObject({ action: 'win', changes: [{ field: 'state', before: 'open', after: 'won' }] })
  })

  it('読めない記録・ない記録は同じ断り。読めなくなった人の名前は出ない', async () => {
    const hidden = make(colleague, '見えない案件', { assignee: colleague.userId, stage: 'proposal' }, '営業部')
    expect(await trail(member, hidden)).toEqual(REFUSED)
    expect(await trail(member, 'deal-0000000000000000')).toEqual(REFUSED)
    expect((await trail(colleague, hidden)).ok).toBe(true)

    const id = make(member, '担当が替わる案件', { assignee: leaver.userId, stage: 'proposal' })
    await act(leaver, id, 'set_next', { next_step: '辞める前の一歩' })
    db.prepare('DELETE FROM memberships WHERE company_id = ? AND user_id = ?').run(CO, leaver.userId)
    const { entries } = (await trail(member, id)).value.value
    expect(entries[0]).toMatchObject({ action: 'set_next', byName: null })
  })

  it('見せない物（読めない記録へのつながり）も一緒に変えた版は、見せる欄の前 → 後だけで、理由は出さない', async () => {
    const id = make(member, '顧客をつなぐ案件', { assignee: member.userId, stage: 'proposal' })
    const made = services.recordEngine.create(colleague, { kind: 'human' }, { type: 'customer', title: '見えない顧客', folder: '営業部', fields: {} })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const linked = await services.recordEngine.act(colleague, { kind: 'human' }, id, 'next_with_customer', {
      expectedVersion: versionOf(id), args: { next_step: '見えない顧客に電話' }, links: { customer: made.value.record.id }, note: '見えない顧客の部長に会うため',
    })
    expect(linked.ok, JSON.stringify(linked)).toBe(true)
    const { entries } = (await trail(member, id)).value.value
    expect(entries[0]).toMatchObject({ action: 'next_with_customer', changes: [{ field: 'next_step', after: '見えない顧客に電話' }], note: null })
    // The one who reads the customer is told the reason (nothing of it was left out for them).
    expect(JSON.stringify(entries)).not.toContain('部長に会う')
  })

  it('いちばん新しい 50 件まで。見せない変更は数えない（more は見せる物だけで決まる）', async () => {
    const id = make(member, '何度も直す案件', { assignee: member.userId, stage: 'proposal' })
    for (let i = 0; i < 49; i++) await act(member, id, 'set_next', { next_step: `一歩 ${i}` })
    // Hidden-only changes after them: they must neither take a place nor make `more` true.
    for (let i = 0; i < 3; i++) await actOnAcb(member, id, 'set_purpose', { purpose: `目的 ${i}` })
    const fifty = (await trail(member, id)).value.value
    expect(fifty.entries).toHaveLength(50) // 49 set_next and the create
    expect(fifty.more).toBe(false)
    await act(member, id, 'set_next', { next_step: '一歩 49' })
    const more = (await trail(member, id)).value.value
    expect(more.entries).toHaveLength(50)
    expect(more.more).toBe(true)
    expect(more.entries[0].changes[0].after).toBe('一歩 49')
  })
})
