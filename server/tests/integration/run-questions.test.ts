/**
 * 「人に聞いて続ける」 (services/run-questions.ts, run-waits.ts): the AI of a business plugin's step writes a question to one
 * colleague, its person reads and sends it, and the same work goes on once with the answer — for a plugin that declares
 * nothing for it.
 *
 * Decisions guarded here (each fails when its guard is taken away):
 * - nothing goes without a press of the work's person (or their stand-in), by hand, on exactly what they read;
 * - it only asks: no due date, no assignee, no approval;
 * - one work waits for one thing; the answer starts the work once, on its own person's side, with what came;
 * - only words a person has read change hands with the work.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ensureCoreTypes } from '../../src/services/record-index'
import { insertRun } from '../helpers/run-move'
import { makeTempDir } from '../../shared/testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(),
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

let services: Json, db: Json, handle: Json, erasure: Json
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
beforeEach(() => { for (const m of EVERYONE) appOf(m.userId, '0.9.0') })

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
interface Turn { run: { id: string; generation: number }; ask(to: Json, more?: Json): Json }
/** The turn of a claimed run, and what its AI asks. */
async function turn(m: Json, recordId: string): Promise<Turn> {
  const c = await claim(m, recordId)
  expect(c.ok, JSON.stringify(c)).toBe(true)
  const run = { id: c.value.run.id, generation: c.value.run.generation }
  return { run, ask: (to, more = {}) => services.runQuestions.ask(m, run, { to: to.userId, question: QUESTION, soFar: '日程の案まで作った', ...more }) }
}
const QUESTION = '前回の訪問で困ったことは何でしたか？'
const HAND = { kind: 'human' }
/** ［聞く］ on what the screen shows. */
const press = (m: Json, id: string, seen: Json = {}) => Q().press(m, HAND, id, { to: mori.userId, question: QUESTION, ...seen })
const Q = () => services.runQuestions
const turnsOf = (m: Json) => (services.pluginSteps.turns(m).value.turns as Json[]).map(t => t.recordId)
const askedOf = (m: Json) => (Q().askedOf(m).value.questions as Json[]).map(q => q.id)
const runState = (id: string) => handle.aiRuns.byId(id).state
/** A question already with 森さん. */
async function askedMori(id = visit()) {
  const t = await turn(ito, id)
  const q = t.ask(mori)
  expect(q, JSON.stringify(q)).toMatchObject({ ok: true })
  expect(press(ito, q.value.id)).toEqual({ ok: true, value: { state: 'open' } })
  return { id, t, q: q.value.id as string }
}

describe('a question of a step that declares nothing for it', () => {
  it('ends the run, goes when its person sends it, and its answer starts the same run once — on its own person’s side, with what came', async () => {
    const { id, t, q } = await askedMori()
    expect(runState(t.run.id)).toBe('waiting_person')
    // While it waits it is nobody's turn, and it is not one of the stopped works of 決めること.
    expect(turnsOf(ito)).not.toContain(id)
    expect(services.decideList.list(ito).items.map((i: Json) => i.recordId)).not.toContain(id)
    expect(Q().askedOf(mori).value.questions).toMatchObject([{ id: q, from: ito.userId, work: { id }, question: '前回の訪問で困ったことは何でしたか？' }])
    // What the AI had done is for whoever goes on, not for the one asked.
    expect(JSON.stringify(Q().askedOf(mori))).not.toContain('日程の案まで作った')
    expect(Q().waitedOn(ito, id)).toMatchObject({ to: mori.userId, state: 'open', soFar: '日程の案まで作った' })

    expect(Q().answer(mori, HAND, q, { text: '入口が分かりにくかった' })).toEqual({ ok: true, value: { used: true } })
    expect(Q().answer(mori, HAND, q, { text: 'もう一度' })).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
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

describe('its person’s press', () => {
  it('nothing goes without it: until then the one asked sees nothing and answers nothing, and no way writes a sent one', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    expect(handle.runQuestions.byId(q)).toMatchObject({ state: 'proposed', pressedBy: null, sentAt: null })
    expect(askedOf(mori)).not.toContain(q)
    for (const r of [Q().answer(mori, HAND, q, { text: 'はい' }), Q().handBack(mori, HAND, q, 'unknown')]) expect(r).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(handle.runQuestions.move(q, 'proposed', 'answered', { answer: 'x', answeredBy: 'rq-ito', answeredAt: ts() })).toBe(true)
    const other = (await turn(ito, visit())).ask(mori).value.id
    expect(() => handle.runQuestions.move(other, 'proposed', 'open', { sentAt: ts() })).toThrow(/CHECK/)
  })

  it('sends exactly what its person read: another person or other words are not sent, and asked again', async () => {
    const q = (await turn(ito, visit())).ask(mori).value.id
    for (const seen of [{ question: `${QUESTION} ` }, { question: '別の文' }, { to: sato.userId }, { question: undefined }]) {
      expect(press(ito, q, seen), JSON.stringify(seen)).toMatchObject({ ok: false, body: { code: 'QUESTION_CHANGED' } })
    }
    expect(Q().press(ito, HAND, q, null)).toMatchObject({ ok: false, body: { code: 'QUESTION_CHANGED' } })
    expect(askedOf(mori)).not.toContain(q)
    expect(press(ito, q)).toMatchObject({ ok: true })
    expect(askedOf(mori)).toContain(q)
    expect(press(ito, q)).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
  })

  it('is a person’s own: an AI’s token presses, answers and takes back nothing', async () => {
    const ai = { kind: 'ai' }
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    const refused = { ok: false, body: { code: 'NOT_ALLOWED' } }
    expect(Q().press(ito, ai, q, { to: mori.userId, question: QUESTION })).toMatchObject(refused)
    press(ito, q)
    for (const r of [Q().answer(mori, ai, q, { text: 'x' }), Q().handBack(mori, ai, q, 'unknown'), Q().answerSelf(ito, ai, q, { text: 'x' }), Q().takeBack(ito, ai, q)]) expect(r).toMatchObject(refused)
    expect(Q().waitedOn(ito, id)).toMatchObject({ state: 'open' })
  })

  it('only the work’s person, or whoever stands in for them: not who asked for the work, the one asked, nor the owner', async () => {
    const id = visit(ito, { requested_by: sato.userId, next_actor: mori.userId })
    const q = (await turn(ito, id)).ask(mori).value.id
    for (const m of [mori, sato, boss]) {
      expect(press(m, q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
      expect(Q().waitedOn(m, id)).toBeNull()
    }
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
    db.prepare('INSERT INTO member_absences (company_id, id, user_id, from_day, until_day, delegate_id, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(CO, 'rq-away', ito.userId, day(-1), day(2), sato.userId, ito.userId, ts())
    try {
      // The AI's own note stays with the run's person.
      expect(Q().waitedOn(sato, id)).toMatchObject({ question: QUESTION, soFar: null, canSend: true })
      expect(press(sato, q)).toMatchObject({ ok: true })
      expect(handle.runQuestions.byId(q).pressedBy).toBe(sato.userId)
    } finally { db.prepare("DELETE FROM member_absences WHERE id = 'rq-away'").run() }
  })

  it('the one asked is not told of a work they cannot see', async () => {
    const { q } = await askedMori(visit(ito, {}, [ito.userId]))
    expect(Q().askedOf(mori).value.questions.find((x: Json) => x.id === q)).toMatchObject({ work: null })
    expect(Q().answer(mori, HAND, q, { text: 'はい' })).toEqual({ ok: true, value: { used: true } })
  })

  it('never to an app that cannot show it, to someone who left, or naming a folder they cannot see — and it does not say which', async () => {
    appOf(mori.userId, '0.8.9')
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    expect(Q().waitedOn(ito, id)).toMatchObject({ canSend: false })
    const old = press(ito, q)
    expect(old).toMatchObject({ ok: false, body: { code: 'QUESTION_CANNOT_SEND' } })

    // The company's owner sees the folder; 森さん, whose app is new again, does not.
    appOf(mori.userId, '0.9.0')
    const question = '「特別な相談」はもう終わりましたか？'
    const named = (await turn(boss, visit(boss))).ask(mori, { question })
    expect(press(boss, named.value.id, { question })).toEqual(old)
    // Someone who does not see the folder either is not told by a refusal that it is there.
    expect(press(sato, (await turn(sato, visit(sato))).ask(mori, { question }).value.id, { question })).toMatchObject({ ok: true })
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
    for (let i = 0; i < 3; i++) Q().answer(mori, HAND, (await askedMori(many)).q, { text: `${i}` })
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
    expect(Object.keys(services.aiRuns.waits).sort()).toEqual(['cancel', 'enter', 'goOn', 'hasGoneOn', 'left', 'standing'])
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

  it('the one who answered does not take the work up, even as its 次にやる人; a new person for it does, with the words a person has read', async () => {
    const id = visit(ito, { next_actor: mori.userId })
    const { q } = await askedMori(id)
    Q().answer(mori, HAND, q, { text: '入口' })
    expect(turnsOf(mori)).not.toContain(id)
    expect(await claim(mori, id)).toMatchObject({ ok: false, body: { code: 'NOT_AI_TURN' } })
    expect(turnsOf(ito)).toContain(id)
    // Handed to 佐藤さん: what was sent and answered goes with the work, the AI's own note to itself does not.
    setFields(id, { assignee: sato.userId, next_actor: mori.userId })
    expect(await claim(mori, id)).toMatchObject({ ok: false })
    expect(await claim(ito, id)).toMatchObject({ ok: false })
    expect((await claim(sato, id)).value.continues).toMatchObject({ soFar: null, answers: [{ answer: '入口' }] })

    // …while a question nobody sent stays with the member whose AI wrote it: the new person can only take it back.
    const other = visit()
    const p = (await turn(ito, other)).ask(mori).value.id
    setFields(other, { assignee: sato.userId })
    expect(Q().waitedOn(ito, other)).toBeNull()
    expect(Q().waitedOn(sato, other)).toMatchObject({ question: null, soFar: null, canSend: false })
    for (const r of [press(sato, p), Q().answerSelf(sato, HAND, p, { text: '分かっている' })]) expect(r).toMatchObject({ ok: false, body: { code: 'QUESTION_HANDED_OVER' } })
    expect(Q().takeBack(sato, HAND, p)).toMatchObject({ ok: true })
  })

  it('an app that would not hand the AI the answer does not take the work', async () => {
    const { id, q, t } = await askedMori()
    Q().answer(mori, HAND, q, { text: '入口' })
    expect(await claim(ito, id, {})).toMatchObject({ ok: false, body: { code: 'RUN_NEEDS_NEWER_APP' } })
    expect(runState(t.run.id)).toBe('open')
    expect((await claim(ito, visit(), {})).ok).toBe(true)
  })
})

describe('when it does not come to an answer', () => {
  it('［分からない］［担当が違う］: back with its person, nobody else is asked; ［自分で答える］ goes on', async () => {
    for (const why of ['unknown', 'not_mine']) {
      const { id, t, q } = await askedMori()
      expect(Q().handBack(mori, HAND, q, why)).toEqual({ ok: true, value: { state: why } })
      expect(runState(t.run.id)).toBe('waiting_person')
      expect(askedOf(mori)).not.toContain(q)
      expect(Q().waitedOn(ito, id)).toMatchObject({ state: why })
      expect(Q().answerSelf(ito, HAND, q, { text: '入口' })).toEqual({ ok: true, value: { used: true } })
      expect((await claim(ito, id)).value.continues.answers).toMatchObject([{ by: ito.userId }])
    }
  })

  it('taken back, or 「もう一度」 pressed meanwhile: a late answer is kept and starts nothing', async () => {
    const back = await askedMori()
    expect(Q().takeBack(mori, HAND, back.q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(Q().takeBack(ito, HAND, back.q)).toEqual({ ok: true, value: { takenBack: true } })
    expect(askedOf(mori)).not.toContain(back.q)
    // Then it is a stopped work like any other.
    expect(services.decideList.list(ito).items).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: back.id, back: 'stopped' })]))
    expect(Q().answer(mori, HAND, back.q, { text: '入口' })).toEqual({ ok: true, value: { used: false } })
    expect(runState(back.t.run.id)).toBe('waiting_person')

    const again = await askedMori()
    expect(services.aiRuns.retry(ito, again.t.run.id).ok).toBe(true)
    expect(handle.runWaits.waitingOn(again.id)).toBeNull()
    const held = await claim(ito, again.id, {})
    expect(held).toMatchObject({ ok: true })
    expect(held.value.continues).toBeUndefined()
    expect(Q().answer(mori, HAND, again.q, { text: '入口' })).toEqual({ ok: true, value: { used: false } })
    expect(runState(again.t.run.id)).toBe('running')
  })

  it('a wait an older server’s 「もう一度」 went past holds nothing up', async () => {
    const { id, t, q } = await askedMori()
    db.prepare("UPDATE ai_runs SET state = 'open', failure_class = NULL, failure_code = NULL WHERE id = ?").run(t.run.id)
    expect(turnsOf(ito)).toContain(id)
    const next = await turn(ito, id)
    expect(next.ask(sato)).toMatchObject({ ok: true })
    expect(handle.runWaits.byId(handle.runQuestions.byId(q).waitId).state).toBe('cancelled')
    expect(Q().answer(mori, HAND, q, { text: '入口' })).toEqual({ ok: true, value: { used: false } })
  })

  it('who the work is for is asked again: one closed to its person since is no longer theirs to send', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run(boss.userId, CO, id)
    expect(Q().waitedOn(ito, id)).toBeNull()
    expect(press(ito, q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
  })

  it('someone who leaves gives it back; an erased record takes the words with it', async () => {
    const { q } = await askedMori()
    const leaving = who('rq-hara')
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-hara', leaving.userId, CO, 'member', ts(), ts())
    appOf(leaving.userId, '0.9.0')
    const id = visit()
    expect(press(ito, (await turn(ito, id)).ask(leaving).value.id, { to: leaving.userId })).toMatchObject({ ok: true })
    expect(services.companies.removeMember(boss, leaving.userId)).toMatchObject({ ok: true })
    expect(Q().waitedOn(ito, id)).toMatchObject({ state: 'not_mine' })

    const done = await askedMori()
    Q().answer(mori, HAND, done.q, { text: '消す答え' })
    erasure.eraseRecord(CO, done.id, 'request')
    expect(handle.runQuestions.byId(done.q)).toMatchObject({ question: null, answer: null })
    expect(handle.runWaits.ofRun(done.t.run.id)[0].soFar).toBeNull()
    // One line of a meeting the work comes from: which question quoted it is not known, so those of the works linked with it.
    const meeting = record('meeting', '打ち合わせ', { assignee: ito.userId }, [ito.userId], 'read')
    db.prepare(`INSERT INTO meeting_findings (company_id, id, record_id, read_version, position, text_content, quote_content, speaker_content, doc_version, read_by, created_at)
      VALUES (?, 'rq-line', ?, 1, 1, 'rq-c1', 'rq-c2', NULL, 'v1', ?, ?)`).run(CO, meeting, ito.userId, ts())
    const from = visit()
    handle.records.replaceLinks(from, [{ sourceId: from, name: 'meeting', position: 0, targetId: meeting, targetPath: null }])
    const quoted = (await askedMori(from)).q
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
    Q().answer(mori, HAND, q, { text: '入口' })
    expect(() => db.prepare("UPDATE run_waits SET state = 'waiting', ended_at = NULL WHERE id = ?").run(waitId)).toThrow(/ends once/)
    for (const set of ["state = 'open', answer = NULL", "question = '別の質問'", "answer = '別の答え'", "asked_to = 'rq-sato'"]) {
      expect(() => db.prepare(`UPDATE run_questions SET ${set} WHERE id = ?`).run(q), set).toThrow(/only goes forward/)
    }
  })
})
