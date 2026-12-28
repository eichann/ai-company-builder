/**
 * `on_result` of a plugin's step: work on a site ended → the record takes the action the step names for that result, as the
 * person who started the step, once. Real records, plugin shelf, consultations and the server's own ledger of site writes;
 * the app's word of the result is what the test says.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { Hono } from 'hono'
import { insertRun } from '../helpers/run-move'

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
  look:
    label: 確かめる
    for: { type: entry, state: to_look }
    start: person
    procedure: { default: steps/register.md }
    tools: [records]
    browser_skills: [course-entry]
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
let app: Json, db: Json, services: Json, companyData: Json, shelfDir: string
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
  const { recordsAiRoute } = await import('../../src/routes/records-ai')
  app = new Hono()
  app.route('/api/records-ai', recordsAiRoute)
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
const framesOf = () => companyData.forCompany(CO).browserFrames
const COUNTED = { done: 0, already: 0, refused: 0, unknown: 0, person: 0, absent: 0, failed: 0, left_out: 0, not_yet: 0 }
const counts = (over: Json) => ({ ...COUNTED, ...over })
/**
 * Work of `conv` on a site for `forId`, as the server's ledger holds it: `writes` in the states they came to (`target` tells
 * two items apart). Marked as a start marks it (`siteWorkFor`); `forId` null: marked for nothing.
 */
function work(conv: string, writes: string[], over: Json = {}): string {
  const id = `bf_${String(++n).padStart(32, '0')}`, at = over.at ?? later(), who = over.who ?? sato
  const forId = over.for === undefined ? companyData.forCompany(CO).pluginSteps.consultationStep(who.userId, conv)?.recordId ?? null : over.for
  const skill = over.skill ?? '.claude/skills/course-entry', host = 'courses.acb-twin.test'
  const frames = framesOf()
  frames.insertRun({
    id, userId: who.userId, host: `s${n}.${host}`, deviceId: null, conversationId: conv, source: 'skill', skill,
    declarationHash: 'sha256:x', files: '[]', approvalSeq: 1, planHash: 'sha256:p', approvalTokenHash: null, state: 'open', approval: 'pre_approved', approvedAt: at, endReason: null,
    createdAt: at, expiresAt: later(3_600_000), endedAt: null,
  }, [{ idx: 1, method: 'POST', path: '/entries', query: null, fields: '{}', max: 9, promise: null, confirm: null }])
  const mark = forId === null ? null : services.pluginSteps.siteWorkFor(who, conv, forId, skill)
  if (mark) frames.insertRunStep(id, { recordId: mark.recordId, pluginId: mark.pluginId, step: mark.step, arrival: mark.arrival, list: over.list ?? null }, at)
  writes.forEach((state, i) => {
    frames.insertWrite(id, { seq: i + 1, frameIdx: 1, state: 'permitted', permittedAt: at, permittedMonoMs: null, permittedBoot: null })
    frames.insertLedger({ runId: id, seq: i + 1, userId: who.userId, host: `s${n}.${host}`, account: `member:${who.userId}`, target: over.target ?? 'sha256:entries' }, at)
    if (state !== 'permitted') expect(frames.setWriteState(id, i + 1, 'permitted', state, { settledAt: at })).toBe(true)
  })
  if (over.state !== 'open') expect(frames.setRunState(id, 'open', 'ended', { endReason: 'finished', endedAt: at })).toBe(true)
  return id
}
const said = (runId: string, answer: 'done' | 'not_done') => framesOf().insertConfirm(runId, { seq: 1, answer, confirmedBy: sato.userId, confirmedAt: later() })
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
    expect(entries(id).at(-1)).toMatchObject({ action: 'registered', actorId: sato.userId, actorKind: 'human', note: expect.stringMatching(/^サイト（s\d+\.courses\.acb-twin\.test）での作業の結果「できた」で進みました$/), siteRunId: run })
    // Told again (its answer was lost): the same answer, and no second move; only to the one whose work it was.
    const moves = entries(id).length
    expect(await tell(conv, run, DONE)).toEqual({ record: expect.stringMatching(/^架空商事/), action: '登録した', state: '登録ずみ', moved: true })
    expect(await tell(conv, run, DONE, mori)).toBeNull()
    expect(await tell(`${conv}-x`, run, DONE)).toBeNull()
    expect(await tell(conv, work(conv, ['done']), DONE), 'another work of it moved nothing').toBeNull()
    expect(entries(id)).toHaveLength(moves)
    // The person took it back: it stays where they put it.
    await act(sato, id, 'back')
    expect(await tell(conv, run, DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('nobody pressed it: it starts no work as pressed by them, and is counted as no press', async () => {
    const { pressedBy } = await import('../../src/services/plugins/plugin-steps')
    const { sqliteScreenPressCounts } = await import('../../src/adapters/sqlite/record-press-counts')
    const pressed = () => sqliteScreenPressCounts(db).screens(CO, T0).find((x: Json) => x.action === 'registered')?.count ?? 0
    const { id, conv } = await begun()
    const before = pressed()
    expect(await tell(conv, work(conv, ['done']), DONE)).toMatchObject({ moved: true })
    expect(pressed()).toBe(before)
    const arrival = () => companyData.forCompany(CO).records.arrivals([id])[0]
    expect(pressedBy(sato, arrival(), () => null)).toBe(false)
    await act(sato, id, 'back')
    expect(pressedBy(sato, arrival(), () => null)).toBe(true)
  })

  it('the person takes it back from the history', async () => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, ['done']), DONE)).toMatchObject({ moved: true })
    const version = entries(id).at(-1).version
    expect(services.recordEngine.undo(sato, { kind: 'human' }, id, { version, expectedVersion: version }).ok).toBe(true)
    expect(stateOf(id)).toBe('to_register')
  })

  it('told twice at the same moment: one move', async () => {
    const { id, conv } = await begun()
    const run = work(conv, ['done'])
    for (const move of await Promise.all([tell(conv, run, DONE), tell(conv, run, DONE)])) expect(move).toMatchObject({ action: '登録した', moved: true })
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

  it('an earlier work for it is in doubt: nothing moves, until somebody answered about it', async () => {
    const { id, conv } = await begun()
    const first = work(conv, ['unknown'])
    const second = work(conv, ['done'])
    expect(await tell(conv, second, DONE)).toBeNull()
    expect(await tell(conv, second, { result: 'absent' })).toBeNull()
    said(first, 'done')
    expect(await tell(conv, second, DONE)).toMatchObject({ moved: true })
    expect(stateOf(id)).toBe('registered')
  })

  it('the doubt of the one who had it before holds it for the next person too', async () => {
    const { id, conv } = await begun()
    work(conv, ['unknown'])
    await act(sato, id, 'hand', { assignee: mori.userId })
    const mine = `${conv}-mori`
    expect((await services.pluginSteps.startPerson(mori, id, 'sample-courses', 'register')).ok).toBe(true)
    expect(services.pluginSteps.bindConsultation(mori, { conversationId: mine, recordId: id, pluginId: 'sample-courses', step: 'register' }).ok).toBe(true)
    expect(await tell(mine, work(mine, ['done'], { who: mori }), DONE, mori)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('a doubt of work marked for nothing holds it, whoever\'s consultation about this record it was; one about another does not', async () => {
    const { conv } = await begun()
    work(conv, ['unknown'], { for: null })
    expect(await tell(conv, work(conv, ['done']), DONE)).toBeNull()
    const { id, conv: before } = await begun()
    work(before, ['unknown'], { for: null })
    await act(sato, id, 'hand', { assignee: mori.userId })
    const mine = `${before}-mori`
    await services.pluginSteps.startPerson(mori, id, 'sample-courses', 'register')
    expect(services.pluginSteps.bindConsultation(mori, { conversationId: mine, recordId: id, pluginId: 'sample-courses', step: 'register' }).ok).toBe(true)
    expect(await tell(mine, work(mine, ['done'], { who: mori }), DONE, mori)).toBeNull()
    const other = await begun(), free = await begun()
    work(other.conv, ['unknown'], { for: null })
    expect(await tell(free.conv, work(free.conv, ['done']), DONE)).toMatchObject({ moved: true })
  })

  it.each([
    ['turned down, put right', ['refused'], { result: 'refused' }, null],
    ['not known, answered as not there', ['unknown'], { result: 'unknown', wait: 'unknown_write' }, 'not_done'],
    ['not known, answered as there', ['unknown'], { result: 'unknown', wait: 'unknown_write' }, 'done'],
    ['partly, then a login', ['done'], { result: 'partial', wait: 'sign_in' }, null],
    ['needed a login', [], { result: 'person', wait: 'sign_in' }, null],
  ] as const)('an ordinary second try goes on: %s, and then done', async (_what, writes, first, answer) => {
    const { id, conv } = await begun()
    const before = work(conv, [...writes])
    if (writes[0] === 'refused') framesOf().insertRefusalCheck(before, 1, later())
    expect(await tell(conv, before, first)).toBeNull()
    const second = work(conv, ['done'])
    if (answer) {
      // The first's own write is still in doubt: the second, sure as it is, does not go on over it.
      expect(await tell(conv, second, DONE)).toBeNull()
      expect(stateOf(id)).toBe('to_register')
      said(before, answer)
    }
    expect(await tell(conv, second, DONE)).toMatchObject({ moved: true })
    expect(stateOf(id)).toBe('registered')
  })

  it('tried again after a login: what it then finds not to be there still counts; after another answer it does not', async () => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, []), { result: 'person', wait: 'sign_in' })).toBeNull()
    expect(await tell(conv, work(conv, []), { result: 'absent' })).toMatchObject({ moved: true })
    expect(stateOf(id)).toBe('to_look')
    const other = await begun()
    expect(await tell(other.conv, work(other.conv, []), { result: 'already' })).toBeNull()
    expect(await tell(other.conv, work(other.conv, []), { result: 'absent' })).toBeNull()
  })

  it('a result word this server does not know is another result, never none', async () => {
    const { conv } = await begun()
    const before = work(conv, [])
    db.prepare('UPDATE browser_frame_run_steps SET result = ? WHERE run_id = ?').run('later-word', before)
    expect(await tell(conv, work(conv, ['done']), DONE)).toBeNull()
  })

  it('many rows told of by work no list marked: every one done, or it stays', async () => {
    const { conv } = await begun()
    const run = work(conv, ['done'])
    expect(await tell(conv, run, { result: 'done', counts: counts({ done: 1, not_yet: 1, total: 2 }) })).toBeNull()
    expect(await tell(conv, run, { result: 'done', counts: counts({ total: 0 }) })).toBeNull()
    expect(await tell(conv, run, { result: 'done', counts: counts({ done: 2, total: 2 }) })).toMatchObject({ moved: true })
  })

  it.each([
    ['refused', async (conv: string) => { const x = work(conv, ['refused']); framesOf().insertRefusalCheck(x, 1, later()) }],
    ['not sent', async (conv: string) => { work(conv, ['not_sent']) }],
    ['not done, says the person', async (conv: string) => { said(work(conv, ['unknown']), 'not_done') }],
  ])('what was %s and not put in since holds a done; put in since, it does not', async (_what, before) => {
    const a = await begun()
    await before(a.conv)
    expect(await tell(a.conv, work(a.conv, ['done'], { target: 'sha256:another' }), DONE)).toBeNull()
    const b = await begun()
    await before(b.conv)
    expect(await tell(b.conv, work(b.conv, ['done']), DONE)).toMatchObject({ moved: true })
  })

  it('two works of one wait that came to different results are the person\'s; one that sent nothing and could not run is no second answer', async () => {
    const a = await begun()
    expect(await tell(a.conv, work(a.conv, []), { result: 'already' })).toBeNull()
    expect(await tell(a.conv, work(a.conv, ['done']), DONE)).toBeNull()
    const b = await begun()
    expect(await tell(b.conv, work(b.conv, []), { result: 'person', wait: 'sign_in' })).toBeNull()
    expect(await tell(b.conv, work(b.conv, ['done']), DONE)).toMatchObject({ moved: true })
  })

  it('still going: said so, to be told again after its end', async () => {
    const { id, conv } = await begun()
    const run = work(conv, ['done'], { state: 'open' })
    expect((await services.pluginSteps.moveOnResult(sato, { conversationId: conv, runId: run, result: DONE })).value).toEqual({ move: null, notEnded: true })
    expect(stateOf(id)).toBe('to_register')
    framesOf().setRunState(run, 'open', 'ended', { endReason: 'finished', endedAt: later() })
    expect(await tell(conv, run, DONE)).toMatchObject({ moved: true })
  })

  it('another work of the same wait is still going: the record stays', async () => {
    const { conv } = await begun()
    work(conv, [], { state: 'open' })
    expect(await tell(conv, work(conv, ['done']), DONE)).toBeNull()
  })

  it('marked for no step: another record named, none named, another Skill, a consultation from the wait before', async () => {
    const { id, conv } = await begun()
    const other = await begun()
    for (const over of [{ for: other.id }, { for: null }, { skill: '.claude/skills/other-entry' }]) expect(await tell(conv, work(conv, ['done'], over), DONE)).toBeNull()
    expect(services.pluginSteps.siteWorkFor(mori, conv, id, '.claude/skills/course-entry')).toBeNull()
    await act(sato, id, 'registered')
    // The clock set back between the two: the state alone says it is no longer there.
    const bound = (at: string) => db.prepare('UPDATE plugin_step_consultations SET bound_at = ? WHERE conversation_id = ?').run(at, conv)
    const { bound_at: before } = db.prepare('SELECT bound_at FROM plugin_step_consultations WHERE conversation_id = ?').get(conv)
    bound(later(60_000))
    expect(services.pluginSteps.siteWorkFor(sato, conv, id, '.claude/skills/course-entry')).toBeNull()
    bound(before)
    await act(sato, id, 'back')
    expect(services.pluginSteps.siteWorkFor(sato, conv, id, '.claude/skills/course-entry')).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('a step that goes on by no result marks nothing', async () => {
    const { id } = await begun()
    await act(sato, id, 'look')
    expect((await services.pluginSteps.startPerson(sato, id, 'sample-courses', 'look')).ok).toBe(true)
    const conv = `conv-onr-look-${n}`
    expect(services.pluginSteps.bindConsultation(sato, { conversationId: conv, recordId: id, pluginId: 'sample-courses', step: 'look' }).ok).toBe(true)
    expect(services.pluginSteps.siteWorkFor(sato, conv, id, '.claude/skills/course-entry')).toBeNull()
  })

  it('another consultation\'s work, or another member asking: the record stays', async () => {
    const { id, conv } = await begun()
    const other = await begun()
    expect(await tell(conv, work(other.conv, ['done']), DONE)).toBeNull()
    expect(await tell(conv, work(conv, ['done']), DONE, mori)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('a list: one row\'s work never moves it; every row in does, a row the person says is in too', async () => {
    const { id, conv } = await begun()
    const row = (i: number, writes: string[]) => work(conv, writes, { list: { id: 'list-1', row: i } })
    const first = row(0, ['done'])
    expect(await tell(conv, first, DONE)).toBeNull()
    expect(await tell(conv, first, { result: 'absent' })).toBeNull()
    expect(await tell(conv, first, { result: 'done', counts: counts({ done: 1, not_yet: 2, total: 3 }) })).toBeNull()
    const second = row(1, ['unknown']), third = row(2, ['done'])
    said(second, 'done')
    // Counted as three by the app, two here: not borne out.
    expect(await tell(conv, first, { result: 'done', counts: counts({ done: 4, total: 4 }) })).toBeNull()
    expect(await tell(conv, first, { result: 'done', counts: counts({ done: 2, already: 1, total: 3 }) })).toBeNull()
    expect(stateOf(id)).toBe('to_register')
    expect(await tell(conv, third, { result: 'done', counts: counts({ done: 3, total: 3 }) })).toMatchObject({ moved: true })
  })

  it('a list\'s row that did not go in is not made good by another row\'s; its own second try does', async () => {
    const { conv } = await begun()
    const row = (i: number, writes: string[]) => work(conv, writes, { list: { id: 'list-1', row: i } })
    row(0, ['done', 'not_sent'])
    const all = { result: 'done', counts: counts({ done: 2, total: 2 }) }
    expect(await tell(conv, row(1, ['done']), all)).toBeNull()
    expect(await tell(conv, row(0, ['done']), all)).toMatchObject({ moved: true })
  })

  it('one list through does not move while another list of the same wait stands part-way; through both, it does', async () => {
    const { id, conv } = await begun()
    const row = (list: string, i: number) => work(conv, ['done'], { list: { id: list, row: i } })
    row('list-a', 0)
    expect(await tell(conv, row('list-a', 1), { result: 'unknown', wait: 'unknown_write', counts: counts({ done: 2, not_yet: 3, total: 5 }) })).toBeNull()
    row('list-b', 0)
    const allOfB = { result: 'done', counts: counts({ done: 2, total: 2 }) }
    expect(await tell(conv, row('list-b', 1), allOfB)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
    for (const i of [2, 3]) row('list-a', i)
    expect(await tell(conv, row('list-a', 4), { result: 'done', counts: counts({ done: 5, total: 5 }) })).toMatchObject({ moved: true })
    expect(stateOf(id)).toBe('registered')
  })

  it('a list done its count does not bear out is no ground for a later work to count that list as through', async () => {
    const { id, conv } = await begun()
    const row = (i: number) => work(conv, ['done'], { list: { id: 'list-short', row: i } })
    const first = row(0)
    const all = { result: 'done', counts: counts({ done: 3, total: 3 }) }
    expect(await tell(conv, first, all)).toBeNull()
    expect(await tell(conv, work(conv, ['done']), DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
    row(1)
    row(2)
    expect(await tell(conv, first, all), 'the same answer once the rows are there').toMatchObject({ moved: true })
  })

  it('a done not borne out is still an answer: a later "not there" does not move the record', async () => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, ['done'], { list: { id: 'list-absent', row: 0 } }), { result: 'done', counts: counts({ done: 3, total: 3 }) })).toBeNull()
    expect(await tell(conv, work(conv, []), { result: 'absent' })).toBeNull()
    expect(stateOf(id)).toBe('to_register')
  })

  it('after a list stood still, one thing done by itself does not move the record: the person can, and so can the list once it is through', async () => {
    const { id, conv } = await begun()
    const of = (i: number) => work(conv, ['done'], { list: { id: 'list-2', row: i } })
    of(0)
    expect(await tell(conv, of(1), { result: 'unknown', wait: 'unknown_write', counts: counts({ done: 2, not_yet: 3, total: 5 }) })).toBeNull()
    expect(await tell(conv, work(conv, ['done']), DONE)).toBeNull()
    expect(stateOf(id)).toBe('to_register')
    await act(sato, id, 'registered')
    expect(stateOf(id)).toBe('registered')
    const last = await begun()
    const one = work(last.conv, ['done'], { list: { id: 'list-3', row: 0 } })
    expect(await tell(last.conv, work(last.conv, ['done']), DONE), 'a list nobody told the end of').toBeNull()
    expect(await tell(last.conv, one, { result: 'done', counts: counts({ done: 1, total: 1 }) })).toMatchObject({ moved: true })
  })

  it('a list of which some went in: the action named for that', async () => {
    const { id, conv } = await begun()
    expect(await tell(conv, work(conv, ['done'], { list: { id: 'list-1', row: 0 } }), { result: 'partial', counts: counts({ done: 1, absent: 1, total: 2 }) })).toMatchObject({ moved: true })
    expect(stateOf(id)).toBe('to_look')
  })

  it('a Skill of a department is the one the step names too', async () => {
    const { conv } = await begun()
    expect(await tell(conv, work(conv, ['verified'], { skill: '講座/.claude/skills/course-entry' }), DONE)).toMatchObject({ moved: true })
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
    // The AI repeats these words to the member, for whom it is a piece of work, not a "record".
    expect((await services.pluginRunGate.runWriteRefusal(sato, { runId: null, conversationId: conv }, { kind: 'action', type: 'entry', action: 'registered', recordId: id }))?.body.error).not.toContain('記録')
    expect(await gate(conv, id, 'look')).toBe('STEP_MOVES_BY_RESULT')
    expect(await gate(conv, id, 'note')).toBeNull()
    // Another record, and an ordinary consultation: as before.
    expect(await gate(conv, other.id, 'registered')).toBeNull()
    expect(await gate('conv-onr-plain', id, 'registered')).toBeNull()
    await act(sato, id, 'registered')
    expect(await gate(conv, id, 'back')).toBeNull()
  })

  it('through the AI\'s own door too, an undo that would move it included; also when its token was issued before the run it works in', async () => {
    const { id, conv } = await begun()
    await act(sato, id, 'registered')
    await act(sato, id, 'back')
    const back = entries(id).at(-1).version
    await act(sato, id, 'note', { memo: 'A-1' })
    const noted = entries(id).at(-1).version
    const ask = async (conversationId: string, path: string, body: Json) => {
      const token = services.recordAiTokens.issue(sato, { conversationId, agent: 'claude-code', scope: 'act', memberTurn: true })
      expect(token.ok, JSON.stringify(token)).toBe(true)
      const res = await app.request(`/api/records-ai/item/${id}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.value.token}` }, body: JSON.stringify({ expectedVersion: noted, ...body }) })
      return (await res.json() as Json).code ?? res.status
    }
    expect(await ask(conv, 'undo', { version: back })).toBe('STEP_MOVES_BY_RESULT')
    expect(await ask(conv, 'actions/registered', {})).toBe('STEP_MOVES_BY_RESULT')
    expect(await ask('conv-onr-plain', 'undo', { version: back })).not.toBe('STEP_MOVES_BY_RESULT')
    expect(await ask(conv, 'undo', { version: noted })).not.toBe('STEP_MOVES_BY_RESULT')
    const at = new Date().toISOString(), inRun = 'conv-onr-run'
    insertRun(companyData.forCompany(CO).aiRuns, {
      id: 'onr-run-1', subject: { kind: 'record', id }, step: 'sample-courses__register', userId: sato.userId, state: 'running', generation: 1, deviceId: 'device-onr-0001',
      conversationId: inRun, claimExpiresAt: later(3_600_000), failureClass: null, failureCode: null, retryAt: null, attempts: 0, pluginVersion: null, stepsVersion: null,
      procedure: null, createdAt: at, updatedAt: at, closedAt: null,
    })
    expect(await ask(inRun, 'actions/registered', {})).toBe('STEP_MOVES_BY_RESULT')
    expect(stateOf(id)).toBe('to_register')
  })
})
