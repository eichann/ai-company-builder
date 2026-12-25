/**
 * 「人に聞いて続ける」 (services/run-questions.ts, run-waits.ts): the AI of a business plugin's step asks one colleague one
 * fact, its run ends, and the same work goes on once with the answer — for a plugin that declares nothing for it.
 *
 * Decisions guarded here (each fails when its guard is taken away):
 * - it goes without a press only when everything the run read is known and the one asked reads all of it too;
 * - what is not known stays so: another route, a file's path, a part of the app that says nothing, a run that broke off;
 * - it only asks: no due date, no assignee, no approval;
 * - one work waits for one thing; the answer starts the work once, on its own person's side, with what came;
 * - who may see it is asked again each time; what a colleague cannot see is not told, nor why.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ensureCoreTypes } from '../../src/services/record-index'
import { insertRun } from '../helpers/run-move'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
const user = vi.hoisted(() => ({ id: 'rq-ito' }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () => ({ id: user.id, email: `${user.id}@example.test`, name: user.id })),
  getUsersByIds: vi.fn((ids: string[]) => new Map(ids.map(id => [id, { id, email: `${id}@example.test`, name: id, image: null }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
// The version that shows a question is set by the change that brings the card; here one is out already.
vi.mock('../../../shared/core/run-questions', async original => ({ ...await original<object>(), RUN_QUESTIONS_APP_VERSION: '0.9.0' }))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'rq-co'
const STEP = 'sample-visits__look'
const ts = () => new Date().toISOString()
const who = (userId: string, role = 'member') => ({ companyId: CO, userId, role })
const boss = who('rq-boss', 'owner'), ito = who('rq-ito'), mori = who('rq-mori'), sato = who('rq-sato')
const EVERYONE = [boss, ito, mori, sato]

let app: Json, services: Json, db: Json, handle: Json, erasure: Json
let n = 0

beforeAll(async () => {
  const shelf = makeTempDir('acb-rq-shelf-')
  const dir = join(shelf, 'sample-visits@0.1.0')
  mkdirSync(join(dir, 'types'), { recursive: true })
  mkdirSync(join(dir, 'steps'))
  // Nothing about questions is declared.
  writeFileSync(join(dir, 'plugin.yaml'), `id: sample-visits
label: 訪問の準備
version: 0.1.0
kind: official
contract: 2
types: [visit]
steps:
  look:
    label: 訪問の下調べ
    for: { type: visit, state: fresh }
    start: ai_turn
    procedure: { default: steps/look.md }
    tools: [records]
    creates: [task]
`)
  writeFileSync(join(dir, 'types', 'visit.md'), `---
label: 訪問
version: 1
implements: [work]
storage: server
fields:
  title:        { label: 件名, kind: text, source: file }
  requested_by: { label: 頼んだ人, kind: person, source: server }
  assignee:     { label: 担当, kind: person, source: server }
  next_actor:   { label: 次にやる人, kind: person, source: server }
  waiting_on:   { label: 待っているもの, kind: text, source: server }
  due:          { label: 期限, kind: date, source: server }
states: [fresh, looked]
initial: fresh
final: [looked]
actions:
  finish: { label: 終わり, from: [fresh], to: looked, who: [ai] }
---
# 訪問
`)
  writeFileSync(join(dir, 'steps', 'look.md'), '# 下調べ\n')
  process.env.PLUGINS_DIR = shelf
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  handle = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO)
  const { Hono } = await import('hono')
  app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/ai-runs')).aiRunsRoute)
  app.route('/api/records-ai', (await import('../../src/routes/records-ai')).recordsAiRoute)
  expect((await services.pluginShelf.load()).refused).toEqual([])
  const shared = { companyData: (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db), clock: { now: ts, nowMs: () => Date.now() }, transactions: (await import('../../src/adapters/sqlite/transactions')).sqliteTransactions(db) }
  erasure = (await import('../../src/services/record-contents')).createRecordContentErasure({
    ...shared, eraser: (await import('../../src/adapters/sqlite/record-contents')).sqliteRecordContentEraser(db), companyIds: () => [CO],
    writer: (await import('../../src/services/record-engine')).createServiceRecordWriter({ ...shared, notify: () => {}, ids: { newId: () => `rq-${++n}`, newToken: () => `rq-${++n}` }, isMember: () => true, roleOf: () => 'member' } as Json),
  } as Json)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, boss.userId, ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  for (const m of EVERYONE) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, ts(), ts())
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('rq-priv', ?, '現場/特別な相談', 'folder', 'rq-repo', ?)").run(CO, ts())
  ensureCoreTypes(handle.records, ts())
  const i = await services.plugins.install(boss, 'sample-visits', { version: '0.1.0', keyId: null })
  expect(i.ok, JSON.stringify(i)).toBe(true)
  expect((await services.plugins.setEnabled(boss, 'sample-visits', { enabled: true })).ok).toBe(true)
})
afterAll(() => { delete process.env.PLUGINS_DIR })

const appOf = (userId: string, version: string | null) => db.prepare(`INSERT INTO client_activity (user_id, company_id, client_version, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT(user_id, company_id) DO UPDATE SET client_version = excluded.client_version`).run(userId, CO, version, ts())
beforeEach(() => { db.prepare('DELETE FROM record_ai_tokens').run(); for (const m of EVERYONE) appOf(m.userId, '0.9.0') })

/** A record everyone in the company reads, or only `members`. */
function record(type: string, title: string, fields: Json = {}, members: string[] | null = null, state: string | null = null): string {
  const id = `${type}-rq${String(++n).padStart(8, '0')}`
  const typeVersion = db.prepare('SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = ?').get(CO, type).v
  handle.records.upsert({ id, type, typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members, title, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
  if (members) handle.records.addMembers(id, members, members[0], ts())
  handle.records.writeState({ recordId: id, state, fields: JSON.stringify(fields), version: 1, updatedAt: ts() }, 0)
  return id
}
const visit = (assignee: Json = ito, more: Json = {}, members: string[] | null = null) => record('visit', `訪問 ${n}`, { assignee: assignee.userId, ...more }, members, 'fresh')
const setFields = (id: string, fields: Json) => db.prepare('UPDATE record_state SET fields = ? WHERE company_id = ? AND record_id = ?').run(JSON.stringify(fields), CO, id)

const claim = (m: Json, recordId: string, more: Json = { continues: true }) =>
  services.aiRuns.claim(m, { recordId, step: STEP, deviceId: `device-${m.userId}`, conversationId: `conv-${recordId}-${++n}`, ...more })
interface Turn { m: Json; run: { id: string; generation: number }; conversationId: string; read(path: string, body?: unknown): Promise<{ status: number; body: Json }>; ask(to: Json, more?: Json): Json }
/** The turn of a claimed run: its AI's token, what it reads through the AI's routes, what it asks. */
async function turn(m: Json, recordId: string, claimed?: Json, bound = true): Promise<Turn> {
  const c = claimed ?? await claim(m, recordId)
  expect(c.ok, JSON.stringify(c)).toBe(true)
  const run = { id: c.value.run.id, generation: c.value.run.generation }
  const conversationId = c.value.run.conversationId
  user.id = m.userId
  const t = await app.request(`/api/companies/${CO}/me/record-tokens`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ conversationId, agent: 'claude-code', scope: 'act', ...(bound ? { run } : {}) }) })
  const issued = await t.json()
  expect(t.status, JSON.stringify(issued)).toBe(201)
  const { token } = issued.data
  return {
    m, run, conversationId,
    async read(path, body) {
      const r = await app.request(`/api/records-ai${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      return { status: r.status, body: await r.json() }
    },
    ask: (to, more = {}) => services.runQuestions.ask(m, run, { to: to.userId, question: '前回の訪問で困ったことは何でしたか？', soFar: '日程の案まで作った', reads: { elsewhere: 0 }, ...more }),
  }
}
const Q = () => services.runQuestions
const turnsOf = (m: Json) => (services.pluginSteps.turns(m).value.turns as Json[]).map(t => t.recordId)
const askedOf = (m: Json) => (Q().askedOf(m).value.questions as Json[]).map(q => q.id)
const runState = (id: string) => handle.aiRuns.byId(id).state
/** A question already with 森さん, from a run that read only its own work. */
async function askedMori(id = visit()) {
  const t = await turn(ito, id)
  expect((await t.read(`/item/${id}`)).status).toBe(200)
  const q = t.ask(mori)
  expect(q, JSON.stringify(q)).toMatchObject({ ok: true, value: { state: 'open' } })
  return { id, t, q: q.value.id as string }
}

describe('a question of a step that declares nothing for it', () => {
  it('goes by itself, ends the run, and its answer starts the same run once — on its own person’s side, with what came', async () => {
    const { id, t, q } = await askedMori()
    expect(runState(t.run.id)).toBe('waiting_person')
    // The run is over for its AI: its token reads nothing more.
    expect((await t.read(`/item/${id}`)).status).toBe(409)
    // While it waits it is nobody's turn, and it is not one of the stopped works of 決めること.
    expect(turnsOf(ito)).not.toContain(id)
    expect(services.decideList.list(ito).items.map((i: Json) => i.recordId)).not.toContain(id)
    expect(Q().askedOf(mori).value.questions).toMatchObject([{ id: q, from: ito.userId, work: { id }, question: '前回の訪問で困ったことは何でしたか？' }])
    // What the AI had done is for whoever goes on, not for the one asked.
    expect(JSON.stringify(Q().askedOf(mori))).not.toContain('日程の案まで作った')
    expect(Q().waitedOn(ito, id)).toMatchObject({ to: mori.userId, state: 'open', soFar: '日程の案まで作った' })

    expect(Q().answer(mori, q, { text: '入口が分かりにくかった' })).toEqual({ ok: true, value: { used: true } })
    expect(Q().answer(mori, q, { text: 'もう一度' })).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
    expect(runState(t.run.id)).toBe('open')
    expect(turnsOf(ito)).toContain(id)
    const on = await claim(ito, id)
    expect(on).toMatchObject({ ok: true, value: { run: { id: t.run.id, generation: 2 }, continues: { soFar: '日程の案まで作った', answers: [{ question: '前回の訪問で困ったことは何でしたか？', answer: '入口が分かりにくかった', by: mori.userId }] } } })
    // The app stopped right after the claim: the next claim gets it again.
    expect((await claim(ito, id)).value.continues.answers).toHaveLength(1)
    // The record itself is untouched by all of it.
    expect(handle.records.states([id])[0].version).toBe(1)
  })

  it('only asks: a due date, an assignee or an approval in it is refused, and so is asking oneself or someone outside', async () => {
    const id = visit()
    const t = await turn(ito, id)
    for (const more of [{ due: '2027-01-15' }, { assignee: mori.userId }, { approve: true }, { question: ' ' }, { question: 'あ'.repeat(301) }]) {
      expect(t.ask(mori, more), JSON.stringify(more)).toMatchObject({ ok: false, body: { code: 'QUESTION_INVALID' } })
    }
    for (const to of [ito, { userId: 'someone-outside' }]) expect(t.ask(to)).toMatchObject({ ok: false, body: { code: 'QUESTION_TO_WHOM' } })
    expect(runState(t.run.id)).toBe('running')
  })
})

describe('without a press only when everything read is known and theirs to read', () => {
  const stateAfter = async (reads: (t: Turn, id: string) => Promise<unknown>, more: Json = {}, id = visit()) => {
    const t = await turn(ito, id)
    await reads(t, id)
    const q = t.ask(mori, more)
    expect(q.ok, JSON.stringify(q)).toBe(true)
    return q.value.state as string
  }

  it('its work, a record beside it and a search whose every hit they read: by itself', async () => {
    const other = record('task', '資料をそろえる', { assignee: sato.userId }, null, 'todo')
    expect(await stateAfter(async (t, id) => {
      for (const r of [await t.read('/types'), await t.read(`/item/${id}`), await t.read(`/item/${other}`), await t.read('/query', { type: 'task', ids: [other] })]) expect(r.status).toBe(200)
      expect(handle.runWaits.opened(t.run.id).sort()).toEqual([id, other].sort())
    })).toBe('open')
  })

  it('a record they do not read — opened, or only among a search’s hits or a record’s links: its person presses', async () => {
    const mine = () => record('task', '内々の相談', { assignee: ito.userId }, [ito.userId], 'todo')
    expect(await stateAfter(t => t.read(`/item/${mine()}`))).toBe('proposed')
    const hit = mine()
    expect(await stateAfter(t => t.read('/query', { type: 'task', ids: [hit] }))).toBe('proposed')
    const linked = visit()
    handle.records.replaceLinks(mine(), [])
    const beside = mine()
    handle.records.replaceLinks(beside, [{ sourceId: beside, name: 'bundle', position: 0, targetId: linked, targetPath: null }])
    expect(await stateAfter(async (t, id) => { expect(JSON.stringify((await t.read(`/item/${id}`)).body)).toContain(beside) }, {}, linked)).toBe('proposed')
    // The work itself, though its AI opened nothing.
    expect(await stateAfter(async () => {}, {}, visit(ito, {}, [ito.userId]))).toBe('proposed')
  })

  it('a value copied from a record they do not read, in one they do: its person presses', async () => {
    const meeting = record('meeting', '打ち合わせ', { assignee: ito.userId }, [ito.userId], 'read')
    const task = record('task', '宿題', { assignee: ito.userId, basis: 'ここだけの話' }, null, 'todo')
    handle.records.replaceLinks(task, [{ sourceId: task, name: 'meeting', position: 0, targetId: meeting, targetPath: null }])
    expect(await stateAfter(async (t) => {
      expect(JSON.stringify((await t.read('/query', { type: 'task', ids: [task] })).body)).toContain('ここだけの話')
    })).toBe('proposed')
  })

  it('a route or an answer nobody told it about — a list of what is known, not of what is dangerous: its person presses', async () => {
    for (const path of ['/plugins', '/my-turn', '/approvals', '/outbound/none']) {
      expect(await stateAfter(async t => t.read(path)), path).toBe(path === '/outbound/none' ? 'open' : 'proposed')
    }
    expect(await stateAfter((t, id) => t.read(`/item/${id}/history`))).toBe('proposed')
    // A record with a file: the path may name a folder they cannot see.
    const id = visit()
    handle.records.replaceLinks(id, [{ sourceId: id, name: 'file', position: 0, targetId: null, targetPath: '現場/メモ.md' }])
    expect(await stateAfter(async (t) => { expect(JSON.stringify((await t.read(`/item/${id}`)).body)).toContain('現場/メモ.md') }, {}, id)).toBe('proposed')
  })

  it('an app that says nothing, or anything but “nothing elsewhere”: its person presses', async () => {
    for (const reads of [undefined, null, {}, { elsewhere: 1 }, { elsewhere: '0' }, { elsewhere: 0, slack: 1 }]) {
      expect(await stateAfter(async () => {}, { reads }), JSON.stringify(reads)).toBe('proposed')
    }
  })

  it('a token of the same conversation that says no run counts as the run’s', async () => {
    const id = visit()
    const c = await claim(ito, id)
    const beside = await turn(ito, id, c, false)
    await beside.read('/my-turn')
    expect(beside.ask(mori)).toMatchObject({ ok: true, value: { state: 'proposed' } })
  })

  it('once not known, never known again: a turn that broke off, an earlier question’s, a run from an older server', async () => {
    const broke = visit()
    await turn(ito, broke)
    expect((await turn(ito, broke)).ask(mori)).toMatchObject({ value: { state: 'proposed' } })

    const earlier = visit()
    const first = await turn(ito, earlier)
    const q = first.ask(mori, { reads: { elsewhere: 2 } }).value.id
    expect(Q().press(ito, q).ok).toBe(true)
    expect(Q().answer(mori, q, { text: '特にない' }).ok).toBe(true)
    expect((await turn(ito, earlier)).ask(sato)).toMatchObject({ value: { state: 'proposed' } })

    // The same, all of it known: the second question goes by itself.
    const known = await askedMori()
    Q().answer(mori, known.q, { text: '特にない' })
    expect((await turn(ito, known.id)).ask(sato)).toMatchObject({ value: { state: 'open' } })

    const old = visit()
    const t = await turn(ito, old)
    db.prepare('DELETE FROM run_reading WHERE run_id = ?').run(t.run.id)
    expect(t.ask(mori)).toMatchObject({ value: { state: 'proposed' } })
    // …or an older server claimed it in between: a generation nobody followed.
    const between = visit()
    const b = await turn(ito, between)
    db.prepare('UPDATE ai_runs SET generation = 2 WHERE id = ?').run(b.run.id)
    expect(services.runQuestions.ask(ito, { id: b.run.id, generation: 2 }, { to: mori.userId, question: 'どちらですか？', reads: { elsewhere: 0 } })).toMatchObject({ value: { state: 'proposed' } })
    // …or took a turn after an answer and gave it back, before this one claims again.
    const passed = await askedMori()
    Q().answer(mori, passed.q, { text: '特にない' })
    db.prepare('UPDATE ai_runs SET generation = 2 WHERE id = ?').run(passed.t.run.id)
    expect((await turn(ito, passed.id)).ask(sato)).toMatchObject({ value: { state: 'proposed' } })
    expect(() => db.prepare('UPDATE run_reading SET known = 1 WHERE run_id = ?').run(b.run.id)).toThrow(/never known again/)
  })

  it('what cannot be kept is not shown', async () => {
    const id = visit()
    const t = await turn(ito, id)
    db.exec("CREATE TEMP TRIGGER rq_full BEFORE INSERT ON run_opened_records BEGIN SELECT RAISE(ABORT, 'full'); END")
    try {
      const r = await t.read(`/item/${id}`)
      expect(r).toEqual({ status: 503, body: { error: expect.any(String), code: 'READ_NOT_KEPT' } })
    } finally { db.exec('DROP TRIGGER rq_full') }
  })
})

describe('its person’s press', () => {
  it('［聞く］ sends it to the one named, who is not told of a work they cannot see', async () => {
    const id = visit(ito, {}, [ito.userId])
    const q = (await turn(ito, id)).ask(mori).value.id
    expect(askedOf(mori)).not.toContain(q)
    expect(Q().answer(mori, q, { text: 'はい' })).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(Q().waitedOn(ito, id)).toMatchObject({ state: 'proposed', canSend: true })
    for (const m of [mori, sato]) expect(Q().press(m, q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(Q().press(ito, q)).toEqual({ ok: true, value: { state: 'open' } })
    expect(Q().askedOf(mori).value.questions.find((x: Json) => x.id === q)).toMatchObject({ work: null })
    expect(Q().answer(mori, q, { text: 'はい' })).toEqual({ ok: true, value: { used: true } })
  })

  it('never to an app that cannot show it, to someone who left, or naming a folder they cannot see — and it does not say which', async () => {
    const refused = { ok: false, body: { code: 'QUESTION_CANNOT_SEND' } }
    appOf(mori.userId, '0.8.9')
    const id = visit()
    const q = (await turn(ito, id)).ask(mori)
    expect(q.value.state).toBe('proposed')
    const old = Q().press(ito, q.value.id)
    expect(old).toMatchObject(refused)

    // The company's owner sees the folder; 森さん, whose app is new again, does not.
    appOf(mori.userId, '0.9.0')
    const theirs = visit(boss)
    const named = (await turn(boss, theirs)).ask(mori, { question: '「特別な相談」はもう終わりましたか？' })
    expect(named.value.state).toBe('proposed')
    expect(Q().press(boss, named.value.id)).toEqual(old)
    // Someone who does not see the folder either is not told by a refusal that it is there.
    expect((await turn(sato, visit(sato))).ask(mori, { question: '特別な相談はありましたか？' }).value.state).toBe('open')
  })
})

describe('one work, one wait, one person', () => {
  it('a second question waits for the first, and a run asks three times at most', async () => {
    const { id, t } = await askedMori()
    expect(t.ask(sato)).toMatchObject({ ok: false, body: { code: 'WORK_WAITS' } })
    // Another step's run on the same work.
    const beside = { id: 'rq-beside', userId: ito.userId, conversationId: 'conv-rq-beside', subject: { kind: 'record', id }, step: 'sample-visits__beside', state: 'running' as const,
      pluginVersion: null, stepsVersion: null, procedure: null, deviceId: 'device-rq-beside', claimExpiresAt: new Date(Date.now() + 600_000).toISOString(), createdAt: ts(), updatedAt: ts() }
    insertRun(handle.aiRuns, beside as Json)
    expect(Q().ask(ito, { id: beside.id, generation: 1 }, { to: sato.userId, question: 'どこですか？' })).toMatchObject({ ok: false, body: { code: 'WORK_WAITS' } })
    expect(runState(beside.id)).toBe('running')
    expect(() => handle.runWaits.insert({ ...handle.runWaits.waitingOn(id), id: 'rq-second' })).toThrow(/UNIQUE/)
    const many = visit()
    for (let i = 0; i < 3; i++) Q().answer(mori, (await turn(ito, many)).ask(mori).value.id, { text: `${i}` })
    expect((await turn(ito, many)).ask(mori)).toMatchObject({ ok: false, body: { code: 'QUESTIONS_USED_UP' } })
  })

  it('not from a claim that ran out or was taken over: nothing is kept (the one act of a wait under the claim)', async () => {
    const id = visit()
    const t = await turn(ito, id)
    db.prepare('UPDATE ai_runs SET claim_expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1).toISOString(), t.run.id)
    expect(t.ask(mori)).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect((await claim(ito, id)).value.run.generation).toBe(2)
    expect(t.ask(mori)).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(handle.runWaits.ofRun(t.run.id)).toEqual([])
    expect(runState(t.run.id)).toBe('running')
    // A new way in to a wait is looked at here: only `enter` acts for the holder.
    expect(Object.keys(services.aiRuns.waits).sort()).toEqual(['cancel', 'claimed', 'enter', 'goOn', 'hasGoneOn', 'known', 'left', 'noteAnswer', 'standing'])
  })

  it('not over an outside operation whose result nobody knows, not while the AI is stopped, not from a core step', async () => {
    const id = visit()
    const t = await turn(ito, id)
    handle.aiRuns.insertOperation({ runId: t.run.id, key: 'k', fingerprint: 'f', kind: 'record-create', state: 'unknown', generation: 1, refKind: null, refId: null, status: null, reconciledBy: null, createdAt: ts(), updatedAt: ts() })
    expect(t.ask(mori)).toMatchObject({ ok: false, body: { code: 'RUN_NEEDS_RECONCILE' } })
    expect(runState(t.run.id)).toBe('running')
    const stopped = await turn(ito, visit())
    const { active } = services.agentStops.stop(boss, { reason: '確認' }).value
    try { expect(stopped.ask(mori)).toMatchObject({ ok: false, body: { code: 'AI_STOPPED' } }) } finally { for (const s of active) services.agentStops.release(boss, s.id) }
    db.prepare("UPDATE ai_runs SET step = 'task-wait-over' WHERE id = ?").run(stopped.run.id)
    expect(stopped.ask(mori)).toMatchObject({ ok: false, body: { code: 'RUN_CANNOT_WAIT' } })
  })

  it('the one who answered does not take the work up, even as its 次にやる人; a new person for it does, without what they cannot read', async () => {
    const id = visit(ito, { next_actor: mori.userId })
    const { q } = await askedMori(id)
    Q().answer(mori, q, { text: '入口' })
    expect(turnsOf(mori)).not.toContain(id)
    expect(await claim(mori, id)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    expect(turnsOf(ito)).toContain(id)
    // Handed to 佐藤さん, who reads all it rests on: the answer comes with it.
    setFields(id, { assignee: sato.userId, next_actor: mori.userId })
    expect(await claim(mori, id)).toMatchObject({ ok: false })
    expect(await claim(ito, id)).toMatchObject({ ok: false })
    expect((await claim(sato, id)).value.continues.answers).toHaveLength(1)

    const other = visit()
    const mine = record('task', '内々の相談', { assignee: ito.userId }, [ito.userId], 'todo')
    const t = await turn(ito, other)
    await t.read(`/item/${mine}`)
    const p = t.ask(mori).value.id
    setFields(other, { assignee: sato.userId })
    expect(Q().waitedOn(ito, other)).toBeNull()
    expect(Q().waitedOn(sato, other)).toMatchObject({ question: null, soFar: null, canSend: false })
    expect(Q().press(sato, p)).toMatchObject({ ok: false, body: { code: 'QUESTION_CANNOT_SEND' } })
    expect(Q().answerSelf(sato, p, { text: '分かっている' })).toMatchObject({ ok: true })
    expect((await claim(sato, other)).value.continues).toEqual({ withheld: true })
  })

  it('an app that would not hand the AI the answer does not take the work', async () => {
    const { id, q, t } = await askedMori()
    Q().answer(mori, q, { text: '入口' })
    expect(await claim(ito, id, {})).toMatchObject({ ok: false, body: { code: 'RUN_NEEDS_NEWER_APP' } })
    expect(runState(t.run.id)).toBe('open')
    expect((await claim(ito, visit(), {})).ok).toBe(true)
  })
})

describe('when it does not come to an answer', () => {
  it('［分からない］［担当が違う］: back with its person, nobody else is asked; ［自分で答える］ goes on', async () => {
    for (const why of ['unknown', 'not_mine']) {
      const { id, t, q } = await askedMori()
      expect(Q().handBack(mori, q, why)).toEqual({ ok: true, value: { state: why } })
      expect(runState(t.run.id)).toBe('waiting_person')
      expect(askedOf(mori)).not.toContain(q)
      expect(Q().waitedOn(ito, id)).toMatchObject({ state: why })
      expect(Q().answerSelf(ito, q, { text: '入口' })).toEqual({ ok: true, value: { used: true } })
      expect((await claim(ito, id)).value.continues.answers).toMatchObject([{ by: ito.userId }])
    }
  })

  it('taken back, or 「もう一度」 pressed meanwhile: a late answer is kept and starts nothing', async () => {
    const back = await askedMori()
    expect(Q().takeBack(mori, back.q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(Q().takeBack(ito, back.q)).toEqual({ ok: true, value: { takenBack: true } })
    expect(askedOf(mori)).not.toContain(back.q)
    // Then it is a stopped work like any other.
    expect(services.decideList.list(ito).items).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: back.id, back: 'stopped' })]))
    expect(Q().answer(mori, back.q, { text: '入口' })).toEqual({ ok: true, value: { used: false } })
    expect(runState(back.t.run.id)).toBe('waiting_person')

    const again = await askedMori()
    expect(services.aiRuns.retry(ito, again.t.run.id).ok).toBe(true)
    expect(handle.runWaits.waitingOn(again.id)).toBeNull()
    const held = await claim(ito, again.id, {})
    expect(held).toMatchObject({ ok: true })
    expect(held.value.continues).toBeUndefined()
    expect(Q().answer(mori, again.q, { text: '入口' })).toEqual({ ok: true, value: { used: false } })
    expect(runState(again.t.run.id)).toBe('running')
  })

  it('a wait an older server’s 「もう一度」 went past holds nothing up', async () => {
    const { id, t, q } = await askedMori()
    db.prepare("UPDATE ai_runs SET state = 'open', failure_class = NULL, failure_code = NULL WHERE id = ?").run(t.run.id)
    expect(turnsOf(ito)).toContain(id)
    const next = await turn(ito, id)
    expect(next.ask(sato)).toMatchObject({ ok: true })
    expect(handle.runWaits.byId(handle.runQuestions.byId(q).waitId).state).toBe('cancelled')
    expect(Q().answer(mori, q, { text: '入口' })).toEqual({ ok: true, value: { used: false } })
  })

  it('who may see it is asked again: a work closed to them since is not shown, and not theirs to answer', async () => {
    const { id, q } = await askedMori()
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(ito.userId, CO, id)
    expect(askedOf(mori)).not.toContain(q)
    for (const r of [Q().answer(mori, q, { text: 'x' }), Q().handBack(mori, q, 'unknown')]) expect(r).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
  })

  it('someone who leaves gives it back; an erased record takes the words with it', async () => {
    const { q } = await askedMori()
    const leaving = who('rq-hara')
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-hara', leaving.userId, CO, 'member', ts(), ts())
    appOf(leaving.userId, '0.9.0')
    const id = visit()
    expect((await turn(ito, id)).ask(leaving).value.state).toBe('open')
    expect(services.companies.removeMember(boss, leaving.userId)).toMatchObject({ ok: true })
    expect(Q().waitedOn(ito, id)).toMatchObject({ state: 'not_mine' })

    const read = record('task', '消す物', { assignee: ito.userId }, null, 'todo')
    const other = visit()
    const t = await turn(ito, other)
    await t.read(`/item/${read}`)
    const about = t.ask(mori).value.id
    Q().answer(mori, about, { text: '消す答え' })
    erasure.eraseRecord(CO, read, 'request')
    expect(handle.runQuestions.byId(about)).toMatchObject({ question: null, answer: null })
    expect(handle.runWaits.ofRun(t.run.id)[0].soFar).toBeNull()
    // One line of a meeting it read: which run quoted it is not known, so the words of every run that read the meeting.
    const meeting = record('meeting', '打ち合わせ', { assignee: ito.userId }, [ito.userId], 'read')
    db.prepare(`INSERT INTO meeting_findings (company_id, id, record_id, read_version, position, text_content, quote_content, speaker_content, doc_version, read_by, created_at)
      VALUES (?, 'rq-line', ?, 1, 1, 'rq-c1', 'rq-c2', NULL, 'v1', ?, ?)`).run(CO, meeting, ito.userId, ts())
    const m = await turn(ito, visit())
    await m.read(`/item/${meeting}`)
    const quoted = m.ask(mori).value.id
    expect(erasure.eraseFinding(CO, 'rq-line', 'request')).not.toBeNull()
    expect(handle.runQuestions.byId(quoted)).toMatchObject({ question: null })
    // Another work's question stays.
    expect(handle.runQuestions.byId(q).question).not.toBeNull()
  })
})

describe('the database keeps it too', () => {
  it('a wait ends once, a question goes only forward and is never another question', async () => {
    const { q } = await askedMori()
    const waitId = handle.runQuestions.byId(q).waitId
    Q().answer(mori, q, { text: '入口' })
    expect(() => db.prepare("UPDATE run_waits SET state = 'waiting', ended_at = NULL WHERE id = ?").run(waitId)).toThrow(/ends once/)
    for (const set of ["state = 'open', answer = NULL", "question = '別の質問'", "answer = '別の答え'", "asked_to = 'rq-sato'"]) {
      expect(() => db.prepare(`UPDATE run_questions SET ${set} WHERE id = ?`).run(q), set).toThrow(/only goes forward/)
    }
  })
})
