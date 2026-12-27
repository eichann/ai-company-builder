/**
 * `on_result` of a plugin's step: work on a site ended → the record takes the action the step names for that result, as the
 * person who started the step, once. Real records, plugin shelf, consultations and the server's own ledger of site writes;
 * the app's word of the result is what the test says.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(async (r: Request) => { const id = r.headers.get('x-test-user'); return id ? { id, email: `${id}@example.test`, name: id, image: null } : null }),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'onr-co'
const sato = { companyId: CO, userId: 'onr-sato', role: 'member' as const }
const mori = { companyId: CO, userId: 'onr-mori', role: 'member' as const }
const owner = { companyId: CO, userId: 'onr-owner', role: 'owner' as const }
const T0 = '2026-12-20T00:00:00.000Z'

const ON_RESULT = '    on_result: { done: registered, absent: look, partial: look }\n'
const PLUGIN = `id: sample-courses
label: 講座の申し込み（見本）
version: 0.1.0
kind: official
contract: 2
description: 見本
types: [entry]
steps:
  register:
    label: サイトに申し込む
    for: { type: entry, state: to_register }
    start: person
    procedure: { default: steps/register.md }
    tools: [records]
    browser_skills: [course-entry]
${ON_RESULT}`
const ENTRY = `---
label: 申し込み
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
  memo: { label: 受付番号, kind: text, source: server }
states: [to_register, registered, to_look]
state_labels: { to_register: 申し込み前, registered: 登録ずみ, to_look: 確かめる }
initial: to_register
final: []
actions:
  registered: { label: 登録した, from: [to_register], to: registered, who: [assignee], ai_on_request: [assignee] }
  look: { label: 確かめに回す, from: [to_register], to: to_look, who: [assignee] }
  back: { label: 戻す, from: [registered, to_look], to: to_register, who: [assignee] }
  note: { label: 番号を残す, who: [assignee, ai], args: { memo: text } }
  hand: { label: 担当を替える, who: [assignee], args: { assignee: person } }
---
# 申し込み
`
let db: Json, services: Json, companyData: Json, shelfDir: string
let n = 0

beforeAll(async () => {
  shelfDir = makeTempDir('acb-onr-shelf-')
  // 0.0.9 did not move the record yet.
  for (const [version, text] of [['0.1.0', PLUGIN], ['0.0.9', PLUGIN.replace(ON_RESULT, '')]]) {
    const dir = join(shelfDir, `sample-courses@${version}`)
    mkdirSync(join(dir, 'types'), { recursive: true })
    mkdirSync(join(dir, 'steps'))
    writeFileSync(join(dir, 'plugin.yaml'), text.replace('version: 0.1.0', `version: ${version}`))
    writeFileSync(join(dir, 'types', 'entry.md'), ENTRY)
    writeFileSync(join(dir, 'steps', 'register.md'), '# 申し込む\n')
  }
  process.env.PLUGINS_DIR = shelfDir
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  const loaded = await services.pluginShelf.load()
  expect(loaded.loaded, JSON.stringify(loaded.refused)).toContain('sample-courses@0.1.0')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, T0, T0)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, T0, 'x')
  for (const m of [owner, sato, mori]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, T0, T0)
  const installed = await services.plugins.install(owner, 'sample-courses', { version: '0.1.0', keyId: null })
  expect(installed.ok, JSON.stringify(installed)).toBe(true)
  const on = await services.plugins.setEnabled(owner, 'sample-courses', { enabled: true })
  expect(on.ok, JSON.stringify(on)).toBe(true)
})
beforeEach(() => services.pluginShelf.refreshStops())
afterAll(() => { delete process.env.PLUGINS_DIR; rmSync(shelfDir, { recursive: true, force: true }) })

const stateOf = (id: string) => companyData.forCompany(CO).records.states([id])[0].state
const entries = (id: string) => companyData.forCompany(CO).records.ledger(id) as Json[]
const act = async (who: Json, id: string, action: string, args?: Json) => {
  const version = companyData.forCompany(CO).records.states([id])[0].version
  const r = await services.recordEngine.act(who, { kind: 'human' }, id, action, { expectedVersion: version, ...(args ? { args } : {}) })
  expect(r.ok, JSON.stringify(r)).toBe(true)
}
/** A record at the step, and Sato's consultation started from it. */
async function begun(): Promise<{ id: string; conv: string }> {
  const r = services.recordEngine.create(sato, { kind: 'human' }, { type: 'entry', title: `架空商事 ${++n}`, fields: { assignee: sato.userId } })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  const id = r.value.record.id, conv = `conv-onr-${n}`
  const started = await services.pluginSteps.startPerson(sato, id, 'sample-courses', 'register')
  expect(started.ok, JSON.stringify(started)).toBe(true)
  expect(services.pluginSteps.bindConsultation(sato, { conversationId: conv, recordId: id, pluginId: 'sample-courses', step: 'register' }).ok).toBe(true)
  return { id, conv }
}
const later = (ms = 1) => new Date(Date.now() + ms).toISOString()
/** Work of `conv` on a site, as the server's ledger holds it: `writes` in the states they came to. */
function work(conv: string, writes: string[], over: Json = {}): string {
  const id = `bf_${String(++n).padStart(32, '0')}`, at = over.at ?? later()
  const frames = companyData.forCompany(CO).browserFrames
  frames.insertRun({
    id, userId: over.userId ?? sato.userId, host: over.host ?? `courses${n}.acb-twin.test`, deviceId: null, conversationId: conv, source: 'skill', skill: over.skill ?? '.claude/skills/course-entry',
    declarationHash: 'sha256:x', files: '[]', approvalSeq: 1, planHash: 'sha256:p', approvalTokenHash: null, state: 'open', approval: 'pre_approved', approvedAt: at, endReason: null,
    createdAt: at, expiresAt: later(3_600_000), endedAt: null,
  }, [{ idx: 1, method: 'POST', path: '/entries', query: null, fields: '{}', max: 9, promise: null, confirm: null }])
  if (over.trial) frames.insertTrial(id, at)
  writes.forEach((state, i) => {
    frames.insertWrite(id, { seq: i + 1, frameIdx: 1, state: 'permitted', permittedAt: at, permittedMonoMs: null, permittedBoot: null })
    frames.insertLedger({ runId: id, seq: i + 1, userId: over.userId ?? sato.userId, host: `courses${n}.acb-twin.test`, account: `member:${over.userId ?? sato.userId}`, target: `sha256:${i}` }, at)
    if (state !== 'permitted') expect(frames.setWriteState(id, i + 1, 'permitted', state, { settledAt: at })).toBe(true)
  })
  if (over.state !== 'open') expect(frames.setRunState(id, 'open', 'ended', { endReason: 'finished', endedAt: at })).toBe(true)
  return id
}
const tell = async (conv: string, runId: string, result: Json, who: Json = sato) => {
  const r = await services.pluginSteps.moveOnResult(who, { conversationId: conv, runId, result })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return r.value.move
}
const DONE = { result: 'done' }

describe('work on a site ended: the record goes on by what came of it', () => {
  it('done: the action named for it, once, as the person who started the step', async () => {
    const { id, conv } = await begun()
    const run = work(conv, ['done'])
    expect(await tell(conv, run, DONE)).toMatchObject({ action: '登録した', state: '登録ずみ', moved: true })
    expect(stateOf(id)).toBe('registered')
    expect(entries(id).at(-1)).toMatchObject({ action: 'registered', actorId: sato.userId, actorKind: 'human', note: 'サイトでの作業の結果（できた）で進めました' })
    // Told again, and again once the person took it back: it stays where they put it.
    expect(await tell(conv, run, DONE)).toBeNull()
    await act(sato, id, 'back')
    expect(await tell(conv, run, DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('told twice at the same moment: one move', async () => {
    const { id, conv } = await begun()
    const run = work(conv, ['done'])
    await Promise.all([tell(conv, run, DONE), tell(conv, run, DONE)])
    expect(entries(id).filter(e => e.action === 'registered')).toHaveLength(1)
  })

  it('another result: the other action', async () => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, []), { result: 'absent' })).toMatchObject({ action: '確かめに回す', moved: true })
    expect(stateOf(id)).toBe('to_look')
  })

  it.each([
    ['not known', { result: 'unknown' }], ['a person\'s turn', { result: 'person', wait: 'sign_in' }], ['could not run', { result: 'failed' }], ['there already', { result: 'already' }],
    ['some of it, waiting for somebody', { result: 'partial', wait: 'sign_in' }], ['a result the step does not name', { result: 'refused' }],
  ])('%s: the record stays, the person\'s', async (_what, result) => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, ['done']), result)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('a word that is no known result is refused, never read as done', async () => {
    const { id, conv } = await begun()
    const run = work(conv, ['done'])
    for (const result of ['done', { result: 'ok' }, { result: 'done', wait: 'sign_in' }, { result: 'done', sure: true }, null]) {
      expect((await services.pluginSteps.moveOnResult(sato, { conversationId: conv, runId: run, result })).kind).toBe('bad-request')
    }
    expect(stateOf(id)).toBe('to_register')
  })
})

describe('what the server holds of the work must bear the result out', () => {
  it.each([
    ['nothing went in', []], ['one not known', ['done', 'unknown']], ['one still on its way', ['done', 'permitted']], ['none taken', ['not_sent']],
  ])('done, but %s: the record stays', async (_what, writes) => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, writes), DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('an earlier work of the consultation is in doubt: nothing moves, until somebody answered about it', async () => {
    const { id, conv } = await begun()
    const first = work(conv, ['unknown'])
    const second = work(conv, ['done'])
    expect(await tell(conv, second, DONE)).toBeNull()
    expect(await tell(conv, second, { result: 'absent' })).toBeNull()
    companyData.forCompany(CO).browserFrames.insertConfirm(first, { seq: 1, answer: 'not_done', confirmedBy: sato.userId, confirmedAt: later() })
    expect(await tell(conv, second, DONE)).toMatchObject({ moved: true })
    expect(stateOf(id)).toBe('registered')
  })

  it.each([
    ['another Skill\'s', { skill: '.claude/skills/other-entry' }], ['one still going', { state: 'open' }], ['another member\'s', { userId: mori.userId }],
    ['begun before the record came to the step', { at: T0 }],
  ])('the work is %s: the record stays', async (_what, over) => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, ['done'], over), DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('a test of the Skill found nothing: the record stays', async () => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, [], { trial: true }), { result: 'absent' })).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('another consultation\'s work, or another member asking: the record stays', async () => {
    const { id, conv } = await begun()
    const other = await begun()
    expect(await tell(conv, work(other.conv, ['done']), DONE)).toBeNull()
    expect(await tell(conv, work(conv, ['done']), DONE, mori)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('a Skill of a department is the one the step names too', async () => {
    const { conv } = await begun()
    expect(await tell(conv, work(conv, ['verified'], { skill: '講座/.claude/skills/course-entry' }), DONE)).toMatchObject({ moved: true })
  })

  it('the record had gone on before the work began: nothing to take', async () => {
    const { id, conv } = await begun()
    await act(sato, id, 'registered')
    expect(await tell(conv, work(conv, ['done'], { at: later(50) }), DONE)).toBeNull()
    expect(stateOf(id)).toBe('registered')
  })

  it('the operator stopped the plugin: the record stays', async () => {
    const { id, conv } = await begun()
    const run = work(conv, ['done'])
    const stopped = vi.spyOn(services.pluginShelf, 'stoppedNow').mockReturnValue(true)
    try { expect(await tell(conv, run, DONE)).toBeNull() } finally { stopped.mockRestore() }
    expect(stateOf(id)).toBe('to_register')
  })

  it('no longer theirs to press: the record stays, and the answer names what is left to press', async () => {
    const { id, conv } = await begun()
    await act(sato, id, 'hand', { assignee: mori.userId })
    expect(await tell(conv, work(conv, ['done']), DONE)).toMatchObject({ action: '登録した', moved: false })
    expect(stateOf(id)).toBe('to_register')
  })

  it('work begun by a version that did not say so follows that version', async () => {
    const { id, conv } = await begun()
    const handle = companyData.forCompany(CO)
    const pin = handle.pluginSteps.pin(id, 'sample-courses', 'register').pin
    const older = services.pluginShelf.find(CO, 'sample-courses', '0.0.9')
    expect(handle.pluginSteps.movePin(id, 'sample-courses', 'register', pin, { ...pin, version: '0.0.9', fingerprint: older.fingerprint }, T0)).toBe(true)
    expect(await tell(conv, work(conv, ['done']), DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })
})

describe('the AI moves the record nowhere itself', () => {
  const gate = async (conversationId: string, recordId: string, action: string) =>
    (await services.pluginRunGate.runWriteRefusal(sato, { runId: null, conversationId }, { kind: 'action', type: 'entry', action, recordId }))?.body.code ?? null
  it('in the step\'s consultation, on its record, while it stands there: only what does not move it', async () => {
    const { id, conv } = await begun()
    const other = await begun()
    expect(await gate(conv, id, 'registered')).toBe('STEP_MOVES_BY_RESULT')
    expect(await gate(conv, id, 'look')).toBe('STEP_MOVES_BY_RESULT')
    expect(await gate(conv, id, 'note')).toBeNull()
    // Another record, and an ordinary consultation: as before.
    expect(await gate(conv, other.id, 'registered')).toBeNull()
    expect(await gate('conv-onr-plain', id, 'registered')).toBeNull()
    await act(sato, id, 'registered')
    expect(await gate(conv, id, 'back')).toBeNull()
  })
})
