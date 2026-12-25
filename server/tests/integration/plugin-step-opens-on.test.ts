/**
 * A step whose record opens by itself when the minutes of a meeting nothing is linked to were read (`opens_on`): by the
 * declaration alone, with two made-up businesses that have nothing in common (a hiring desk, a machine-repair crew).
 *
 * Guards (each mutation-checked):
 * - one record per meeting and step, however often and from however many PCs the reading ends (the record's id is the meeting's);
 * - which of the two a meeting starts is one rule: with a まとまり, 「まとまりはない」 said, nobody from outside, or it not being
 *   known who was there, nothing opens — and what was opened stops being the AI's turn once the meeting has its まとまり, at the
 *   list, at the claim and, for a run already going, at everything but closing its own record;
 * - only for one who may make the record (`create_who`), read by that person only, run by that person's AI only;
 * - a plugin without the line does as before;
 * - a declaration that would show the meeting to others, or could never run, is refused.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ensureCoreTypes } from '../../src/services/record-index'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { validatePluginPackage } from '../../../shared/core/plugins'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null), getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'oo-co'
const ts = () => new Date().toISOString()
const owner = { companyId: CO, userId: 'oo-owner', role: 'owner' }
const member = { companyId: CO, userId: 'oo-member', role: 'member' }
const other = { companyId: CO, userId: 'oo-other', role: 'member' }

const OPENS = 'opens_on: { minutes_read: { field: meeting } }'
const manifest = (id: string, label: string, type: string, opens = OPENS) => `id: ${id}
label: ${label}
version: 0.1.0
kind: official
contract: 2
types: [${type}]
steps:
  look:
    label: ${label}の下調べ
    for: { type: ${type}, state: fresh }
    start: ai_turn
    procedure: { default: steps/look.md }
    tools: [records, approvals]
    actions: [${type}.finish, task.set_due]
    creates: [task]
${opens === '' ? '' : `    ${opens}\n`}`
const typeFile = (label: string, extra = 'audience: [{ field: assignee }]') => `---
label: ${label}
version: 1
storage: server
fields:
  title:    { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
  meeting:  { label: もとの会議, kind: record, target: meeting, source: server }
states: [fresh, looked]
initial: fresh
final: [looked]
${extra}
actions:
  finish: { label: 終わり, from: [fresh], to: looked, who: [ai] }
---
# ${label}
`
const pkg = (m: string, type: string, t: string) => validatePluginPackage({ manifest: m, types: { [type]: t }, steps: { 'steps/look.md': '# 下調べ\n' }, mapping: null, ui: [], typeRules: true })

let services: Json, db: Json, handle: Json
let n = 0
beforeAll(async () => {
  const shelf = makeTempDir('acb-oo-shelf-')
  const put = (id: string, m: string, type: string, t: string) => {
    const dir = join(shelf, `${id}@0.1.0`)
    mkdirSync(join(dir, 'types'), { recursive: true })
    mkdirSync(join(dir, 'steps'))
    writeFileSync(join(dir, 'plugin.yaml'), m)
    writeFileSync(join(dir, 'types', `${type}.md`), t)
    writeFileSync(join(dir, 'steps', 'look.md'), '# 下調べ\n')
  }
  put('sample-hiring', manifest('sample-hiring', '応募の面談', 'applicant_look'), 'applicant_look', typeFile('応募の下調べ'))
  put('sample-repairs', manifest('sample-repairs', '機械の修理', 'repair_look'), 'repair_look', typeFile('修理の下調べ', 'create_who: [dept_manager, admin, ai]\naudience: [{ field: assignee }]'))
  put('sample-plain', manifest('sample-plain', '行がない手順', 'plain_look', ''), 'plain_look', typeFile('行がない'))
  process.env.PLUGINS_DIR = shelf
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  handle = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO)
  const loaded = await services.pluginShelf.load()
  expect(loaded.refused).toEqual([])
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  for (const m of [owner, member, other]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  db.prepare('INSERT INTO departments (id, company_id, name, folder, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('oo-d', CO, '現場', '現場', ts(), ts())
  for (const m of [owner, member, other]) db.prepare('INSERT INTO department_members (department_id, user_id, company_id, created_at) VALUES (?, ?, ?, ?)').run('oo-d', m.userId, CO, ts())
  ensureCoreTypes(handle.records, ts())
  for (const id of ['sample-hiring', 'sample-repairs', 'sample-plain']) {
    const i = await services.plugins.install(owner, id, { version: '0.1.0', keyId: null })
    expect(i.ok, JSON.stringify(i)).toBe(true)
    expect((await services.plugins.setEnabled(owner, id, { enabled: true })).ok).toBe(true)
  }
})
afterAll(() => { delete process.env.PLUGINS_DIR })

/** A members-only meeting being read by `who`'s AI; `external`: how many from outside (undefined: not known). */
function meeting(external: number | undefined, who: Json = member, bundle: string | null = null): string {
  const id = `meeting-oo${String(++n).padStart(8, '0')}`
  const typeVersion = db.prepare("SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = 'meeting'").get(CO).v
  handle.records.upsert({ id, type: 'meeting', typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members: [who.userId], title: `打ち合わせ ${n}`, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
  handle.records.addMembers(id, [who.userId], who.userId, ts())
  handle.records.writeState({ recordId: id, state: 'reading', fields: JSON.stringify({ assignee: who.userId, ...(external === undefined ? {} : { external_count: external }) }), version: 1, updatedAt: ts() }, 0)
  if (bundle) handle.records.replaceLinks(id, [{ sourceId: id, name: 'bundle', position: 0, targetId: bundle, targetPath: null }])
  return id
}
const ai = (who: Json, runId: string | null = null) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: `conv-oo-${who.userId}`, runId })
const finish = async (who: Json, id: string) => expect(await services.recordEngine.act(who, ai(who), id, 'finish_reading', { expectedVersion: 1, args: { summary_text: '要約' } })).toMatchObject({ ok: true })
/** What was opened for a meeting: `<type>` → its record's row. */
const opened = (id: string): Json[] => db.prepare("SELECT r.id, r.type, s.fields, s.version FROM records r JOIN record_state s ON s.company_id = r.company_id AND s.record_id = r.id WHERE r.company_id = ? AND r.type <> 'task' AND json_extract(s.fields, '$.meeting') = ? ORDER BY r.type").all(CO, id)
const turnsOf = (who: Json) => (services.pluginSteps.turns(who).value.turns as Json[]).map(t => t.recordId)
let project: string
function bundle(): string {
  if (!project) {
    const made = services.recordEngine.create(owner, { kind: 'human', source: null, conversationId: null, runId: null }, { type: 'project', title: '進んでいる仕事', place: 'company' })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    project = made.value.record.id
  }
  return project
}
const link = (id: string) => handle.records.replaceLinks(id, [{ sourceId: id, name: 'bundle', position: 0, targetId: bundle(), targetPath: null }])

describe('a meeting read without a まとまり opens the step that says so', () => {
  it('for the member whose AI read it, once, whatever the business is — and it is that AI’s turn', async () => {
    const id = meeting(1)
    await finish(member, id)
    // The repairs crew says who may make one (`create_who`): this member may not, so only the hiring desk's.
    const rows = opened(id)
    expect(rows.map(r => r.type)).toEqual(['applicant_look'])
    expect(JSON.parse(rows[0].fields)).toMatchObject({ assignee: member.userId, meeting: id })
    const first = handle.records.ledger(rows[0].id)[0]
    expect(first).toMatchObject({ actorId: member.userId, actorKind: 'ai' })
    expect(turnsOf(member)).toContain(rows[0].id)
    // Not another member's turn, nor theirs to read.
    expect(turnsOf(other)).not.toContain(rows[0].id)
    expect(services.records.detail?.(other, rows[0].id) ?? { ok: false }).toMatchObject({ ok: false })

    const boss = meeting(2, owner)
    await finish(owner, boss)
    expect(opened(boss).map(r => r.type)).toEqual(['applicant_look', 'repair_look'])
  })

  it('read again, from two PCs at once, or after it was finished: nothing more', async () => {
    const id = meeting(1)
    const done = { recordId: id, type: 'meeting', action: 'finish_reading', toState: 'read' }
    await finish(member, id)
    await Promise.all([1, 2].map(() => services.pluginSteps.afterAct(member, ai(member), done)))
    const [one] = opened(id)
    expect((await services.recordEngine.act(member, ai(member), one.id, 'finish', { expectedVersion: one.version })).ok).toBe(true)
    await services.pluginSteps.afterAct(member, ai(member), done)
    expect(opened(id)).toHaveLength(1)
    expect(turnsOf(member)).not.toContain(one.id)
  })

  it('nobody from outside, not known who was there, or with its まとまり: nothing', async () => {
    for (const id of [meeting(0), meeting(undefined), meeting(1, member, bundle())]) {
      await finish(member, id)
      expect(opened(id)).toEqual([])
    }
  })

  it('a meeting of one person alone (「持ち主だけ」): nothing, and one made so afterwards is no longer a turn', async () => {
    const own = (id: string) => db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(member.userId, CO, id)
    const alone = meeting(1)
    db.prepare('DELETE FROM record_viewers WHERE company_id = ? AND record_id = ?').run(CO, alone)
    own(alone)
    await finish(member, alone)
    expect(opened(alone)).toEqual([])
    const later = meeting(1)
    await finish(member, later)
    const [one] = opened(later)
    expect(turnsOf(member)).toContain(one.id)
    own(later)
    expect(turnsOf(member)).not.toContain(one.id)
  })
})

describe('a まとまり chosen after the step was opened: only one of the two goes on', () => {
  const claim = (id: string, step = 'sample-hiring__look') => services.aiRuns.claim(member, { recordId: id, step, deviceId: `device-oo-${++n}`, conversationId: `conv-oo-${member.userId}` })

  it('before its run: no longer a turn, and a claim is refused', async () => {
    const id = meeting(1)
    await finish(member, id)
    const [one] = opened(id)
    link(id)
    expect(turnsOf(member)).not.toContain(one.id)
    expect(await claim(one.id)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    expect(services.pluginSteps.claimRefusal(member, one.id, 'sample-hiring__look')).toMatchObject({ body: { code: 'NOT_AI_TURN' } })
  })

  it('「まとまりはない」 said: the same', async () => {
    const id = meeting(1)
    await finish(member, id)
    const [one] = opened(id)
    const version = handle.records.states([id])[0].version
    expect(services.minutes.noBundle(member, { kind: 'human', source: null }, id, { expectedVersion: version })).toMatchObject({ ok: true })
    expect(turnsOf(member)).not.toContain(one.id)
  })

  it('while its run is going: the run may close its own record and nothing else', async () => {
    const id = meeting(1)
    await finish(member, id)
    const [one] = opened(id)
    const run = await claim(one.id)
    expect(run.ok, JSON.stringify(run)).toBe(true)
    const step = async () => services.pluginSteps.stepOfRun(CO, handle.aiRuns.byId(run.value.run.id))
    expect(await step()).toMatchObject({ tools: ['records', 'approvals'], creates: ['task'], actions: ['applicant_look.finish', 'task.set_due'] })
    // What it asks is asked by nobody yet (approvals.ts: its person's alone until they press it) — by its token or its conversation; a consultation's is theirs.
    for (const runId of [run.value.run.id, null]) expect(services.pluginSteps.nobodyAsked(member, ai(member, runId))).toBe('opened')
    expect(services.pluginSteps.nobodyAsked(member, { kind: 'ai', conversationId: 'conv-oo-talk' })).toBe(false)
    link(id)
    expect(await step()).toMatchObject({ tools: ['records'], creates: [], actions: ['applicant_look.finish'] })
  })
})

describe('what a declaration may say', () => {
  const T = 'applicant_look'
  const say = (m: string, t = typeFile('応募の下調べ')) => { const r = pkg(m, T, t); return r.ok ? '' : r.errors.join('\n') }
  const M = manifest('sample-hiring', '応募の面談', T)

  it('the line as it is written here is taken; the step without it has none', () => {
    const r = pkg(M, T, typeFile('応募の下調べ'))
    expect(r.ok && r.value.manifest.steps.look.opensOn).toEqual({ event: 'minutes_read', field: 'meeting' })
    const plain = pkg(manifest('sample-hiring', '応募の面談', T, ''), T, typeFile('応募の下調べ'))
    expect(plain.ok && 'opensOn' in plain.value.manifest.steps.look).toBe(false)
  })

  it('refused: a person’s step, another shape, a field that is no meeting, not the first state, nobody’s, or read by more than its people', () => {
    expect(say(M.replace('start: ai_turn', 'start: person'))).toMatch(/for と start: ai_turn の手順だけ/)
    for (const bad of ['opens_on: minutes_read', 'opens_on: { mail_arrived: { field: meeting } }', 'opens_on: { minutes_read: { field: meeting, always: true } }']) expect(say(M.replace(OPENS, bad)), bad).toMatch(/の形で書いてください/)
    expect(say(M.replace('field: meeting', 'field: assignee'))).toMatch(/会議を入れる欄「assignee」/)
    expect(say(M, typeFile('x').replace('states: [fresh, looked]', 'states: [early, fresh, looked]').replace('initial: fresh', 'initial: early'))).toMatch(/for の state は initial/)
    expect(say(M, typeFile('x').replace(/ {2}assignee: .*\n/, '  asker: { label: 頼んだ人, kind: person, source: server }\n').replace('field: assignee', 'field: asker'))).toMatch(/担当（assignee）の欄がない/)
    expect(say(M, typeFile('x', ''))).toMatch(/audience（見られる人）に、人の欄だけ/)
    expect(say(`${M}roles:\n  crew: { label: 係 }\n`, typeFile('x', 'audience: [{ field: assignee }, { role: crew }]'))).toMatch(/audience（見られる人）に、人の欄だけ/)
  })
})
