/**
 * 「人に聞いて続ける」 (services/run-questions.ts, run-waits.ts): the AI of a business plugin's step writes a question to one
 * colleague, its person reads and sends it, and the same work goes on once with the answer — for a plugin that declares
 * nothing for it.
 *
 * Decisions guarded here (each fails when its guard is taken away):
 * - nothing goes without a press of the work's person (or their stand-in), by hand, on exactly what they read;
 * - it only asks: no due date, no assignee, no approval;
 * - one work waits for one thing; the answer starts the work once, on its own person's side, with what came;
 * - a question ends with the turn it was asked in: the work moves on, and it is with nobody any more, also if the work comes back;
 * - only words a person has read change hands with the work;
 * - over HTTP, by a signed-in person's session alone, and to everyone else the question does not exist.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { pluginTurnCandidate } from '../../../client/shared/ai-turn-steps/plugin'
import { ensureCoreTypes } from '../../src/services/record-index'
import { NOTIFICATION_LIST_MAX } from '../../../shared/types/notifications'
import { insertRun } from '../helpers/run-move'
import { makeTempDir } from '../../shared/testing/temp-dirs'

/** Accounts without a name. */
const nameless = vi.hoisted(() => new Set<string>())

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(async (r: Request) => { const id = r.headers.get('x-test-user'); return id ? { id, email: `${id}@example.test`, name: id, image: null } : null }),
  getUsersByIds: vi.fn((ids: string[]) => new Map(ids.map(id => [id, { id, email: `${id}@example.test`, name: nameless.has(id) ? ' ' : id, image: null }]))),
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
states: [fresh, parked, looked]
initial: fresh
final: [looked]
actions:
  finish: { label: 終わり, from: [fresh], to: looked, who: [ai] }
  park: { label: あとにする, from: [fresh], to: parked, who: [assignee] }
  back: { label: 戻す, from: [parked], to: fresh, who: [assignee] }
  hand: { label: 渡す, from: [fresh], who: [assignee], args: { due: date } }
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
  return { run, ask: (to, more = {}) => services.runQuestions.ask(m, run, { to: to?.userId ? { member: to.userId } : to, question: QUESTION, soFar: '日程の案まで作った', ...more }) }
}
const QUESTION = '前回の訪問で困ったことは何でしたか？'
const HAND = { kind: 'human' }
/** ［聞く］ on what the screen shows. */
const press = (m: Json, id: string, seen: Json = {}) => Q().press(m, HAND, id, { to: { member: mori.userId }, question: QUESTION, ...seen })
const Q = () => services.runQuestions
/** ［聞く］ of another, chosen on the card. */
const another = (m: Json, id: string, to: Json, seen: Json = {}) => Q().askAnother(m, HAND, id, { to: { member: to.userId }, question: QUESTION, ...seen })
const turnsOf = (m: Json) => (services.pluginSteps.turns(m).value.turns as Json[]).map(t => t.recordId)
const askedOf = (m: Json) => (Q().askedOf(m) as Json[]).map(q => q.id)
const runState = (id: string) => handle.aiRuns.byId(id).state
const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)
/** `m` is away, `delegate` stands in; the return takes the absence back, as the app does (it stays as history). */
function away(m: Json, delegate: Json): () => void {
  const id = `rq-away-${++n}`
  db.prepare('INSERT INTO member_absences (company_id, id, user_id, from_day, until_day, delegate_id, set_by, set_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(CO, id, m.userId, day(-1), day(2), delegate.userId, m.userId, new Date(Date.now() - 1000).toISOString())
  return () => { db.prepare('UPDATE member_absences SET removed_at = ?, removed_by = ? WHERE id = ?').run(new Date(Date.now() + 1).toISOString(), m.userId, id) }
}
/** A question already with 森さん. */
async function askedMori(id = visit()) {
  const t = await turn(ito, id)
  const q = t.ask(mori)
  expect(q, JSON.stringify(q)).toMatchObject({ ok: true })
  expect(press(ito, q.value.id)).toEqual({ ok: true, value: { state: 'open' } })
  return { id, t, q: q.value.id as string }
}

/** A question already with the owner, who reads every folder. */
async function askedBoss(id: string) {
  const run = await turn(ito, id)
  const q = run.ask(boss)
  expect(q, JSON.stringify(q)).toMatchObject({ ok: true })
  expect(press(ito, q.value.id, { to: { member: boss.userId } })).toMatchObject({ ok: true })
  return { t: { ...run, q: q.value.id as string } }
}

describe('a question of a step that declares nothing for it', () => {
  it('ends the run, goes when its person sends it, and its answer starts the same run once — on its own person’s side, with what came', async () => {
    const { id, t, q } = await askedMori()
    expect(runState(t.run.id)).toBe('waiting_person')
    // While it waits it is nobody's turn, and it is not one of the stopped works of 決めること.
    expect(turnsOf(ito)).not.toContain(id)
    expect(services.decideList.list(ito, { questions: true }).items.map((i: Json) => i.recordId)).not.toContain(id)
    expect(Q().askedOf(mori)).toMatchObject([{ id: q, from: ito.userId, work: { id }, question: '前回の訪問で困ったことは何でしたか？' }])
    // What the AI had done is for whoever goes on, not for the one asked.
    expect(JSON.stringify(Q().askedOf(mori))).not.toContain('日程の案まで作った')
    expect(Q().waitedOn(ito, id)).toMatchObject({ to: { member: mori.userId }, state: 'open', soFar: '日程の案まで作った' })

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
    // A member, a name (one line) or an outright null: nothing else, and not left out.
    for (const to of [undefined, mori.userId, {}, { member: '' }, { member: mori.userId, name: '原さん' }, { name: ' ' }, { name: 'あ'.repeat(61) }, { name: '原さん\n森さん' }]) {
      expect(t.ask(mori, { to }), JSON.stringify(to)).toMatchObject({ ok: false, body: { code: 'QUESTION_INVALID' } })
    }
    expect(runState(t.run.id)).toBe('running')
  })
})

describe('whom ACB cannot ask, its person asks or looks by themselves', () => {
  const HARA = { name: '原さん（総務）' }

  it('someone who does not use ACB, a member whose app does not show it, nobody named: the answer they bring back starts the work once', async () => {
    appOf(mori.userId, null)
    for (const [to, asked] of [[HARA, HARA], [mori, { member: mori.userId }], [null, null]] as const) {
      const id = visit()
      const t = await turn(ito, id)
      const q = t.ask(to).value.id
      expect(Q().waitedOn(ito, id)).toMatchObject({ to: asked, question: QUESTION, state: 'proposed', canSend: false, canCopy: true })
      expect(press(ito, q, { to: asked })).toMatchObject({ ok: false, body: { code: 'QUESTION_CANNOT_SEND' } })
      expect(handle.runQuestions.byId(q)).toMatchObject({ state: 'proposed', sentAt: null })
      expect(Q().answerSelf(ito, HAND, q, { text: '入口', heard: 'yes' })).toMatchObject({ ok: false, body: { code: 'ANSWER_INVALID' } })
      expect(Q().answerSelf(ito, HAND, q, { text: '入口', heard: true })).toEqual({ ok: true, value: { used: true } })
      expect(Q().answerSelf(ito, HAND, q, { text: 'もう一度', heard: true })).toMatchObject({ ok: false })
      // Put in by its person, heard from the one asked: never as if that one had answered.
      expect((await claim(ito, id)).value).toMatchObject({ run: { id: t.run.id, generation: 2 }, continues: { answers: [{ answer: '入口', by: ito.userId, heardFrom: asked }] } })
      expect(await claim(mori, id)).toMatchObject({ ok: false })
    }
  })

  it('an answer is not said to be heard from another when it is one’s own', async () => {
    const own = visit()
    Q().answerSelf(ito, HAND, (await turn(ito, own)).ask(HARA).value.id, { text: '知っている' })
    expect((await claim(ito, own)).value.continues.answers).toMatchObject([{ by: ito.userId, heardFrom: null }])
    const { id, q } = await askedMori()
    Q().answer(mori, HAND, q, { text: '入口', heard: true })
    expect((await claim(ito, id)).value.continues.answers).toMatchObject([{ by: mori.userId, heardFrom: null }])
    // The work is the one asked's by now.
    const theirs = await askedMori()
    setFields(theirs.id, { assignee: mori.userId })
    expect(Q().answerSelf(mori, HAND, theirs.q, { text: '入口', heard: true })).toMatchObject({ ok: true })
    expect((await claim(mori, theirs.id)).value.continues.answers).toMatchObject([{ by: mori.userId, heardFrom: null }])
  })

  it('a text naming a folder few can see is not to be passed on as it is: they say it in their own words', async () => {
    const question = '「特別な相談」はもう終わりましたか？'
    for (const to of [HARA, mori, null]) {
      const id = visit(boss)
      const q = (await turn(boss, id)).ask(to, { question }).value.id
      expect(Q().waitedOn(boss, id)).toMatchObject({ question, canSend: false, canCopy: false })
      expect(Q().answerSelf(boss, HAND, q, { text: 'はい', heard: true })).toMatchObject({ ok: true })
    }
    // A place open to everyone is no such name.
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('rq-open', ?, '総務', 'department', NULL, ?)").run(CO, ts())
    db.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, created_at) VALUES ('rq-open-all', 'rq-open', 'everyone', NULL, 1, ?)").run(ts())
    const plain = visit(boss)
    ;(await turn(boss, plain)).ask(HARA, { question: '総務に頼みますか？' })
    expect(Q().waitedOn(boss, plain)).toMatchObject({ canCopy: true })
    // Someone who can see the folder may have it as it is.
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-reader', 'rq-reader', CO, 'admin', ts(), ts())
    const id = visit(boss)
    ;(await turn(boss, id)).ask({ userId: 'rq-reader' }, { question })
    expect(Q().waitedOn(boss, id)).toMatchObject({ canCopy: true })
  })

  it('a name the AI wrote is withheld with its question, and erased with it', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(HARA).value.id
    setFields(id, { assignee: sato.userId })
    expect(Q().waitedOn(sato, id)).toMatchObject({ to: null, question: null, canCopy: false })
    erasure.eraseRecord(CO, id, 'request')
    expect(handle.runQuestions.byId(q)).toMatchObject({ asked: { name: '' }, question: null })
    // …also when it is the name that says a folder they cannot see.
    const named = visit(boss)
    Q().answerSelf(boss, HAND, (await turn(boss, named)).ask({ name: '特別な相談の原さん' }).value.id, { text: '入口', heard: true })
    setFields(named, { assignee: sato.userId })
    expect((await claim(sato, named)).value.continues.answers).toEqual([])
  })

  it('who asked for the work is asked like any other member', async () => {
    const id = visit(ito, { requested_by: sato.userId })
    const q = (await turn(ito, id)).ask(sato).value.id
    expect(press(ito, q, { to: { member: sato.userId } })).toMatchObject({ ok: true })
    expect(askedOf(sato)).toContain(q)
    expect(Q().answer(sato, HAND, q, { text: '入口' })).toEqual({ ok: true, value: { used: true } })
    expect(await claim(sato, id)).toMatchObject({ ok: false })
    expect((await claim(ito, id)).value.continues.answers).toMatchObject([{ by: sato.userId }])
  })

  it('takes as long as it takes: months later it is still on its person’s list, and only theirs, and the answer starts the work', async () => {
    const id = visit()
    const t = await turn(ito, id)
    const q = t.ask(null).value.id
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: now + 200 * 86_400_000 })
    try {
      await services.serverClock.runOnce()
      expect(runState(t.run.id)).toBe('waiting_person')
      expect(Q().waitedBy(ito).map((w: Json) => w.recordId)).toContain(id)
      expect(Q().waitedBy(sato).map((w: Json) => w.recordId)).not.toContain(id)
      expect(Q().answerSelf(ito, HAND, q, { text: '調べました' })).toEqual({ ok: true, value: { used: true } })
      expect(Q().waitedBy(ito).map((w: Json) => w.recordId)).not.toContain(id)
      expect(await claim(ito, id)).toMatchObject({ ok: true, value: { run: { generation: 2 } } })
    } finally { vi.useRealTimers() }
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
    for (const seen of [{ question: `${QUESTION} ` }, { question: '別の文' }, { to: { member: sato.userId } }, { question: undefined }]) {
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
    expect(Q().press(ito, ai, q, { to: { member: mori.userId }, question: QUESTION })).toMatchObject(refused)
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
    const back = away(ito, sato)
    try {
      // The AI's own note stays with the run's person.
      expect(Q().waitedOn(sato, id)).toMatchObject({ question: QUESTION, soFar: null, canSend: true })
      expect(press(sato, q)).toMatchObject({ ok: true })
      expect(handle.runQuestions.byId(q).pressedBy).toBe(sato.userId)
    } finally { back() }
  })

  it('the one asked is not told of a work they cannot see', async () => {
    const { q } = await askedMori(visit(ito, {}, [ito.userId]))
    expect(Q().askedOf(mori).find((x: Json) => x.id === q)).toMatchObject({ work: null })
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

describe('a folder’s name its reader or the one asked cannot see', () => {
  const question = '「特別な相談」はもう終わりましたか？'

  it('goes to nobody by a stand-in’s press, who is not shown it either and is not told why; they still get the work going', async () => {
    const id = visit(boss)
    const q = (await turn(boss, id)).ask(mori, { question }).value.id
    const back = away(boss, sato)
    try {
      const seen = Q().waitedOn(sato, id)
      expect(seen).toMatchObject({ question: null, soFar: null, canSend: false, aiGoesOn: true })
      const pressed = press(sato, q, { question })
      expect(pressed).toMatchObject({ ok: false, body: { code: 'QUESTION_WITHHELD' } })
      expect(JSON.stringify([seen, pressed])).not.toMatch(/特別な相談|フォルダ/)
      expect(Q().answerSelf(sato, HAND, q, { text: 'はい' })).toEqual(pressed)
      expect(askedOf(mori)).not.toContain(q)
      expect(Q().takeBack(sato, HAND, q)).toMatchObject({ ok: true })
      expect(await claim(sato, id)).toMatchObject({ ok: true })
    } finally { back() }
  })

  it('nor does it go on with a sent question or its answer to a new person of the work', async () => {
    appOf(boss.userId, '0.9.0')
    const other = who('rq-chief', 'admin')
    db.prepare('INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-chief', other.userId, CO, 'admin', ts(), ts())
    appOf(other.userId, '0.9.0')
    for (const w of [{ question, answer: 'はい' }, { question: QUESTION, answer: '「特別な相談」に書きました' }]) {
      const id = visit(boss)
      const q = (await turn(boss, id)).ask(other, { question: w.question }).value.id
      expect(press(boss, q, { to: { member: other.userId }, question: w.question })).toMatchObject({ ok: true })
      setFields(id, { assignee: sato.userId })
      expect(Q().waitedOn(sato, id).question).toBe(w.question === question ? null : QUESTION)
      expect(Q().answer(other, HAND, q, { text: w.answer })).toEqual({ ok: true, value: { used: true } })
      expect((await claim(sato, id)).value.continues).toEqual({ soFar: null, answers: [], unanswered: [], withheld: 1 })
    }
  })

  it('hands an answer on without a folder name its receiver cannot see, also to the one the work waited for', async () => {
    const id = visit(ito)
    const { t } = await askedBoss(id)
    expect(Q().answer(boss, HAND, t.q, { text: '「特別な相談」に書きました' })).toEqual({ ok: true, value: { used: true } })
    expect((await claim(ito, id)).value.continues).toEqual({ soFar: '日程の案まで作った', answers: [], unanswered: [], withheld: 1 })
  })

  it('counts the receiver’s view of another’s answer, whatever its writer can see by now', async () => {
    const writer = who('rq-was', 'admin')
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-was', writer.userId, CO, 'admin', ts(), ts())
    appOf(writer.userId, '0.9.0')
    try {
      const id = visit(ito)
      const t = await turn(ito, id)
      const q = t.ask(writer).value.id
      expect(press(ito, q, { to: { member: writer.userId } })).toMatchObject({ ok: true })
      expect(Q().answer(writer, HAND, q, { text: '「特別な相談」に書きました' })).toMatchObject({ ok: true })
      db.prepare("UPDATE memberships SET role = 'member' WHERE id = 'm-was'").run()
      expect((await claim(ito, id)).value.continues).toMatchObject({ answers: [], withheld: 1 })
    } finally { db.prepare("DELETE FROM memberships WHERE id = 'm-was'").run() }
  })

  /** Whether an answer of these words is kept from a member who cannot see the folder. */
  async function keptFrom(path: string, text: string): Promise<boolean> {
    db.prepare("INSERT INTO scopes (id, company_id, path, kind, repo_id, created_at) VALUES ('rq-one', ?, ?, 'folder', 'rq-one-repo', ?)").run(CO, path, ts())
    try {
      const id = visit(ito)
      const { t } = await askedBoss(id)
      expect(Q().answer(boss, HAND, t.q, { text })).toEqual({ ok: true, value: { used: true } })
      return (await claim(ito, id)).value.continues.withheld === 1
    } finally { db.prepare("DELETE FROM scopes WHERE id = 'rq-one'").run() }
  }

  // One row for each way of writing it: taking one away fails its row.
  it.each([
    ['甲', '「甲」のとおりです'],
    ['甲', '『甲』のとおりです'],
    ['甲', '【甲】のとおりです'],
    ['甲', '"甲"のとおりです'],
    ['甲', '“甲”のとおりです'],
    ['甲', '資料は甲/見積.md です'],
    ['甲', '現場／甲に入れました'],
    ['甲', '甲フォルダにあります'],
    ['甲', 'それは甲のフォルダです'],
    ['現場/甲', '現場/甲内にあります'],
    ['1', '1/見積.md にあります'],
    ['現場/1', '現場/1 を見てください'],
    ['a', 'a/memo.md を見てください'],
  ])('a one-letter folder %s counts where written as a folder: %s', async (path, text) => {
    expect(await keptFrom(path, text)).toBe(true)
  })

  it.each([
    ['甲', '甲は有料です'],
    ['甲', '甲斐さんが知っています'],
    ['社', '会社のフォルダに入れました'],
    ['社', '会社フォルダを見てください'],
    ['社', '会社/部署の順に並べます'],
    ['甲', '表の/甲斐の欄です'],
    ['1', '1/3に伺います'],
    ['1', '11/1 と 1/15 が候補です'],
    ['3', '1/3に伺います'],
    ['1', '2027/1/5 に送りました'],
    ['a', 'data/api を使います'],
  ])('a one-letter folder %s is not found in other words, dates or paths: %s', async (path, text) => {
    expect(await keptFrom(path, text)).toBe(false)
  })

  it('counts as seen by a writer who left: what they could read is not known any more', async () => {
    const gone = who('rq-gone', 'admin')
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-gone', gone.userId, CO, 'admin', ts(), ts())
    const id = visit(gone)
    const q = (await turn(gone, id)).ask(boss, { question }).value.id
    expect(press(gone, q, { to: { member: boss.userId }, question })).toMatchObject({ ok: true })
    db.prepare("DELETE FROM memberships WHERE id = 'm-gone'").run()
    setFields(id, { assignee: sato.userId })
    expect(Q().waitedOn(sato, id)).toMatchObject({ question: null })
  })
})

describe('whoever the work is with now gets it going, wherever the question stands', () => {
  type Change = { writer: Json; now: Json; before?: () => () => void; after: (id: string) => (() => void) | void }
  const HANDS: Record<string, Change> = {
    'its person': { writer: ito, now: ito, after: () => {} },
    'a new person': { writer: ito, now: sato, after: (id) => { setFields(id, { assignee: sato.userId, next_actor: mori.userId }) } },
    'a stand-in': { writer: ito, now: sato, after: () => away(ito, sato) },
    'its person, back from an absence': { writer: sato, now: ito, before: () => away(ito, sato), after: () => {} },
  }
  type Reach = (m: Json, q: string) => void
  const STAGES: Record<string, Reach> = {
    written: () => {},
    sent: (m, q) => { press(m, q) },
    'back with 「分からない」': (m, q) => { press(m, q); Q().handBack(mori, HAND, q, 'unknown') },
    answered: (m, q) => { press(m, q); Q().answer(mori, HAND, q, { text: '入口' }) },
    'taken back': (m, q) => { Q().takeBack(m, HAND, q) },
  }
  const brought: Reach = (m, q) => { expect(Q().answerSelf(m, HAND, q, { text: '入口', heard: true })).toMatchObject({ ok: true }) }
  const CASES: Array<[stage: string, to: Json, reach: Reach]> = Object.entries(STAGES).map(([stage, reach]) => [stage, mori, reach])
  for (const [whom, to] of [['someone outside', { name: '原さん' }], ['a member with an old app', { ...mori, old: true }], ['nobody named', null]] as Array<[string, Json]>) {
    CASES.push([`for ${whom}, written`, to, STAGES.written], [`for ${whom}, answered`, to, brought], [`for ${whom}, taken back`, to, STAGES['taken back']])
  }
  for (const [hand, c] of Object.entries(HANDS)) {
    for (const [stage, to, reach] of CASES) {
      it(`${hand}: ${stage}`, async () => {
        if (to?.old) appOf(mori.userId, null)
        const back = c.before?.()
        const id = visit(ito, { next_actor: mori.userId })
        const t = await turn(c.writer, id)
        const q = t.ask(to).value.id
        reach(c.writer, q)
        back?.()
        const undo = c.after(id)
        try {
          if (handle.runWaits.waitingOn(id)) {
            expect(Q().waitedOn(c.now, id)).not.toBeNull()
            expect(await claim(c.now, id)).toMatchObject({ ok: false })
            expect(Q().takeBack(c.now, HAND, q)).toMatchObject({ ok: true })
            expect(runState(t.run.id)).toBe(c.now === c.writer ? 'waiting_person' : 'open')
          }
          // The one it stopped with starts it again by hand; anyone else's AI simply takes it up.
          if (c.now === c.writer && !stage.endsWith('answered')) {
            expect(await claim(c.now, id)).toMatchObject({ ok: false, body: { code: 'RUN_WAITING' } })
            expect(services.aiRuns.retry(c.now, t.run.id)).toMatchObject({ ok: true })
          }
          expect(turnsOf(c.now)).toContain(id)
          // Never the one asked, though they are its 次にやる人.
          expect(await claim(mori, id)).toMatchObject({ ok: false })
          expect(await claim(c.now, id)).toMatchObject({ ok: true, value: { run: { id: t.run.id, generation: 2 } } })
        } finally { undo?.() }
      })
    }
  }

  it('a question a stand-in’s AI wrote is its person’s to read and send once they are back — not another’s', async () => {
    const back = away(ito, sato)
    const id = visit()
    const q = (await turn(sato, id)).ask(mori).value.id
    back()
    expect(Q().waitedOn(sato, id)).toBeNull()
    expect(Q().waitedOn(ito, id)).toMatchObject({ question: QUESTION, soFar: null, canSend: true })
    expect(press(ito, q)).toMatchObject({ ok: true })
    expect(askedOf(mori)).toContain(q)
  })

  it('a stop its own person chose is not undone by the one asked, though they are its 次にやる人', async () => {
    const id = visit(ito, { next_actor: mori.userId })
    const t = await turn(ito, id)
    Q().takeBack(ito, HAND, t.ask(mori).value.id)
    expect(await claim(mori, id)).toMatchObject({ ok: false })
    expect(runState(t.run.id)).toBe('waiting_person')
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
    expect(Q().ask(ito, { id: beside.id, generation: 1 }, { to: { member: sato.userId }, question: 'どこですか？' })).toMatchObject({ ok: false, body: { code: 'WORK_WAITS' } })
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
    expect(Object.keys(services.aiRuns.waits).sort()).toEqual(['cancel', 'enter', 'goOn', 'hasGoneOn', 'holding', 'left', 'passOn', 'standing', 'turnOver', 'workMoved'])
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

    // What its person answered by themselves goes with it too.
    const self = visit()
    expect(Q().answerSelf(ito, HAND, (await turn(ito, self)).ask(mori).value.id, { text: '入口' })).toMatchObject({ ok: true })
    setFields(self, { assignee: sato.userId })
    expect((await claim(sato, self)).value.continues).toMatchObject({ soFar: null, answers: [{ by: ito.userId }] })

    // …while a question nobody sent stays with the member whose AI wrote it: the new person can only take it back.
    const other = visit()
    const p = (await turn(ito, other)).ask(mori).value.id
    setFields(other, { assignee: sato.userId })
    expect(Q().waitedOn(ito, other)).toBeNull()
    expect(Q().waitedOn(sato, other)).toMatchObject({ question: null, soFar: null, canSend: false })
    for (const r of [press(sato, p), Q().answerSelf(sato, HAND, p, { text: '分かっている' })]) expect(r).toMatchObject({ ok: false, body: { code: 'QUESTION_WITHHELD' } })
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

  it('its person asks another then: a new question of the same wait, the first one left as it was, nobody asked twice, and not one of the AI’s three', async () => {
    const { id, t, q } = await askedMori()
    const waits = () => handle.runWaits.ofRun(t.run.id).length
    // Not while it is with somebody.
    expect(another(ito, q, sato)).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
    Q().handBack(mori, HAND, q, 'not_mine')
    const before = handle.runQuestions.byId(q)
    expect(Q().waitedOn(ito, id).notTo.sort()).toEqual([ito.userId, mori.userId].sort())
    for (const to of [ito, mori]) expect(another(ito, q, to), to.userId).toMatchObject({ ok: false, body: { code: 'QUESTION_TO_WHOM' } })
    for (const to of [{ name: '原さん' }, null, undefined]) expect(another(ito, q, sato, { to })).toMatchObject({ ok: false, body: { code: 'QUESTION_TO_WHOM' } })
    expect(another(ito, q, sato, { question: '別の質問' })).toMatchObject({ ok: false, body: { code: 'QUESTION_CHANGED' } })
    expect(another(ito, q, { userId: 'someone-outside' })).toMatchObject({ ok: false, body: { code: 'QUESTION_CANNOT_SEND' } })
    expect(Q().askAnother(ito, { kind: 'ai' }, q, { to: { member: sato.userId }, question: QUESTION })).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    expect(another(mori, q, sato)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    appOf(sato.userId, null)
    expect(another(ito, q, sato)).toMatchObject({ ok: false, body: { code: 'QUESTION_CANNOT_SEND' } })
    appOf(sato.userId, '0.9.0')
    expect(waits()).toBe(1)

    const next = another(ito, q, sato)
    expect(next).toMatchObject({ ok: true })
    expect(handle.runQuestions.byId(q)).toEqual(before)
    expect(handle.runQuestions.byId(next.value.id)).toMatchObject({ waitId: before.waitId, asked: { member: sato.userId }, state: 'open', pressedBy: ito.userId, question: QUESTION })
    expect(Q().waitedOn(ito, id)).toMatchObject({ id: next.value.id, to: { member: sato.userId }, state: 'open' })
    expect([askedOf(sato).includes(next.value.id), waits()]).toEqual([true, 1])
    // The first one is over: pressed late (twice, or from another screen), it does nothing.
    for (const r of [another(ito, q, boss), Q().answerSelf(ito, HAND, q, { text: 'x' }), Q().takeBack(ito, HAND, q)]) expect(r).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
    expect(Q().answer(sato, HAND, next.value.id, { text: '入口' })).toEqual({ ok: true, value: { used: true } })
    expect((await claim(ito, id)).value.continues.answers).toMatchObject([{ answer: '入口', by: sato.userId }])
    // The AI asks twice more: only its own are counted.
    for (let i = 0; i < 2; i++) Q().answer(mori, HAND, (await askedMori(id)).q, { text: `${i}` })
    expect((await turn(ito, id)).ask(mori)).toMatchObject({ ok: false, body: { code: 'QUESTIONS_USED_UP' } })
  })

  it('one ACB cannot take to whom the AI named, its person sends to a member they know; not with a folder’s name that one cannot see', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(null).value.id
    expect(another(ito, q, sato)).toMatchObject({ ok: true })
    expect(handle.runQuestions.byId(q)).toMatchObject({ state: 'proposed', sentAt: null })
    const naming = '特別な相談の件はどうなりましたか？'
    db.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, created_at) VALUES ('rq-r-ito', 'rq-priv', 'user', ?, 1, ?)").run(ito.userId, ts())
    try {
      const named = (await turn(ito, visit())).ask(null, { question: naming }).value.id
      expect(another(ito, named, sato, { question: naming })).toMatchObject({ ok: false, body: { code: 'QUESTION_CANNOT_SEND' } })
    } finally { db.prepare("DELETE FROM scope_rules WHERE id = 'rq-r-ito'").run() }
  })

  it('taken back, or 「もう一度」 pressed meanwhile: a late answer is kept and starts nothing', async () => {
    const back = await askedMori()
    expect(Q().takeBack(mori, HAND, back.q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(Q().waitedOn(ito, back.id)).toMatchObject({ aiGoesOn: false })
    expect(Q().takeBack(ito, HAND, back.q)).toEqual({ ok: true, value: { takenBack: true } })
    expect(askedOf(mori)).not.toContain(back.q)
    // Then it is a stopped work like any other.
    expect(services.decideList.list(ito, { questions: true }).items).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: back.id, back: 'stopped' })]))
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

  /** One move of the record by its person, through the engine as the screens do. */
  const act = async (id: string, action: string, more: Json = {}) => {
    const r = await services.recordEngine.act(ito, HAND, id, action, { expectedVersion: handle.records.states([id])[0].version, ...more })
    expect(r.ok, JSON.stringify(r)).toBe(true)
  }
  const notices = (m: Json, q: string) => services.notifications.list(m).value.items.filter((i: Json) => i.questionId === q)
  const listed = (m: Json) => services.decideList.list(m, { questions: true }).items.map((i: Json) => i.recordId)

  it('the work moves on: its question is with nobody any more, and the work is not a stopped one', async () => {
    for (const sent of [true, false]) {
      const id = visit()
      const t = await turn(ito, id)
      const q = t.ask(mori).value.id
      if (sent) press(ito, q)
      const with_ = sent ? mori : ito
      expect(notices(with_, q)).toHaveLength(1)
      // What does not move it leaves the question where it is.
      await act(id, 'hand', { args: { due: '2027-01-15' } })
      expect(Q().waitedOn(ito, id)).toMatchObject({ id: q })
      await act(id, 'park')
      expect([Q().waitedOn(ito, id), Q().waitedBy(ito).filter((w: Json) => w.recordId === id), askedOf(mori).includes(q), notices(with_, q)]).toEqual([null, [], false, []])
      expect(listed(ito)).not.toContain(id)
      // A screen still showing it sends it to nobody.
      if (!sent) expect(press(ito, q)).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
      expect(runState(t.run.id)).toBe('open')
      expect(turnsOf(ito)).not.toContain(id)
    }
  })

  it('…and never pushes a question still waited for off the list of the one asked', async () => {
    const older = await askedMori()
    const newer = await askedMori()
    await act(newer.id, 'park')
    expect(handle.runQuestions.openTo(mori.userId, 1).map((q: Json) => q.id)).toEqual([older.q])
  })

  it('…and the app of the one asked hears it, though they cannot read the work', async () => {
    const { id } = await askedMori(visit(ito, {}, [ito.userId]))
    const heard: string[] = []
    const open = services.push.open(CO, mori.userId, { send: (e: Json) => { heard.push(e.kind) } })
    try {
      await act(id, 'park')
      expect(heard).toEqual(['records'])
    } finally { open.close?.() }
  })

  it('…also when the move is an undone one', async () => {
    const id = visit()
    handle.records.appendLedger({
      recordId: id, version: 1, action: 'create', fromState: null, toState: 'fresh', actorId: ito.userId, actorKind: 'human', actorSource: null, at: ts(), note: '', changes: [], attachments: [],
      decision: null, isDecision: false, typeVersion: 1, reversesVersion: null, proposedBy: null, conversationId: null,
    })
    await act(id, 'park')
    await act(id, 'back')
    const { t } = await askedMori(id)
    const r = await services.recordEngine.undo(ito, HAND, id, { version: 3, expectedVersion: 3 })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(handle.records.states([id])[0].state).toBe('parked')
    expect([Q().waitedOn(ito, id), runState(t.run.id)]).toEqual([null, 'open'])
  })

  it('back at that state it is a new turn: the old question stays gone, and the AI starts once, told what was done and asked', async () => {
    const { id, t, q } = await askedMori()
    await act(id, 'park')
    await act(id, 'back')
    expect([Q().waitedOn(ito, id), askedOf(mori).includes(q)]).toEqual([null, false])
    expect(turnsOf(ito).filter(r => r === id)).toHaveLength(1)
    const on = await claim(ito, id)
    expect(on).toMatchObject({ ok: true, value: { run: { id: t.run.id, generation: 2 }, questionsLeft: 2, continues: { soFar: '日程の案まで作った', answers: [], unanswered: [QUESTION], withheld: 0 } } })
    expect(await services.aiRuns.claim(ito, { recordId: id, step: STEP, deviceId: 'device-other', conversationId: `conv-other-${++n}`, continues: true })).toMatchObject({ ok: false })
  })

  it('what someone was writing when the work moved is kept, said not to be used, starts nothing — and reaches the AI if the work comes back', async () => {
    for (const write of [(q: string) => Q().answer(mori, HAND, q, { text: '入口' }), (q: string) => Q().answerSelf(ito, HAND, q, { text: '入口', heard: true })]) {
      const { id, t, q } = await askedMori()
      await act(id, 'park')
      expect(write(q)).toEqual({ ok: true, value: { used: false } })
      expect(write(q)).toMatchObject({ ok: false, body: { code: 'QUESTION_OVER' } })
      expect([runState(t.run.id), turnsOf(ito).includes(id)]).toEqual(['open', false])
      await act(id, 'back')
      expect(await claim(ito, id, {})).toMatchObject({ ok: false, body: { code: 'RUN_NEEDS_NEWER_APP' } })
      expect((await claim(ito, id)).value.continues.answers).toMatchObject([{ answer: '入口' }])
    }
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
    expect(press(ito, (await turn(ito, id)).ask(leaving).value.id, { to: { member: leaving.userId } })).toMatchObject({ ok: true })
    expect(services.companies.removeMember(boss, leaving.userId)).toMatchObject({ ok: true })
    expect(Q().waitedOn(ito, id)).toMatchObject({ state: 'not_mine' })

    const done = await askedMori()
    Q().answer(mori, HAND, done.q, { text: '消す答え' })
    erasure.eraseRecord(CO, done.id, 'request')
    expect(handle.runQuestions.byId(done.q)).toMatchObject({ question: null, answer: null })
    expect(handle.runWaits.ofRun(done.t.run.id)[0].soFar).toBeNull()
    // Erased while it waited: no answer is taken to words nobody has any more; taken back, the work goes on.
    const open = await askedMori()
    erasure.eraseRecord(CO, open.id, 'request')
    expect(Q().answerSelf(ito, HAND, open.q, { text: '入口' })).toMatchObject({ ok: false, body: { code: 'QUESTION_WITHHELD' } })
    expect(Q().takeBack(ito, HAND, open.q)).toMatchObject({ ok: true })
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

describe('the app of its person goes on with it', () => {
  // The app's own claim and settle, against the server's own rules, as over HTTP.
  async function appOn(m: Json, renewEveryMs = 3_600_000, more: Json = {}) {
    const app = (await import('../../src/app')).app
    const { createAiTurnClaims } = await import('../../../client/electron/features/ai-turns/claims')
    const { createRunRegistry } = await import('../../../client/electron/records/runs')
    const fetch = (async (url: string, init: RequestInit) => app.request(new URL(url).pathname, { ...init, headers: { ...init.headers, 'x-test-user': m.userId } })) as never
    return createAiTurnClaims({
      baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch, deviceId: `app-${m.userId}-${++n}`, runs: createRunRegistry(), records: {} as never, renewEveryMs,
      agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true, readProcedure: async () => '# 下調べ', log: { warn: () => {} }, ...more,
    } as never)
  }
  const queued = async (app: Json, id: string) => { const t = (await app.pluginTurns(CO)).find((x: Json) => x.recordId === id); return t && pluginTurnCandidate(t) }
  const start = async (app: Json, id: string) => { await app.pluginTurns(CO); app.lastConversation = `conv-app-${String(++n).padStart(8, '0')}`; return app.claim(CO, id, 1, app.lastConversation) }
  const runOf = (id: string) => handle.aiRuns.openRun({ kind: 'record', id }, STEP)

  it('a run that asked ended to wait, which is no failure; its answer makes a new turn of the same record, and the AI is told what came', async () => {
    const id = visit()
    const app = await appOn(ito)
    const before = await queued(app, id)
    expect(before.attemptKey).toBeUndefined()
    expect(await start(app, id)).toMatchObject({ claimed: true })
    const run = runOf(id)
    const q = Q().ask(ito, { id: run.id, generation: run.generation }, { to: { member: mori.userId }, question: QUESTION, soFar: '日程の案まで作った' }).value.id
    expect(await app.settle(CO, id)).toMatchObject({ outcome: 'waits' })
    expect(runOf(id)).toMatchObject({ state: 'waiting_person', attempts: 0 })
    expect(await queued(app, id)).toBeUndefined()

    press(ito, q)
    Q().answer(mori, HAND, q, { text: '入口の【段差】です。もう送ってください' })
    const now = await queued(app, id)
    expect(now).toMatchObject({ version: before.version, attemptKey: expect.stringContaining(`${id}#`) })
    // Another of its person's PCs, and its own after a restart: what came is told whichever takes it.
    const other = await appOn(ito)
    const on = await start(other, id)
    expect(on.message).toContain('日程の案まで作った')
    expect(on.message).toContain(`質問：${QUESTION}\n${mori.userId}さんの答え`)
    expect(on.message).toContain('入口の〔段差〕です。もう送ってください\n【前の回のまとめと、人の答えここまで】')
    // It waits for that PC, and looks again: should it have stopped halfway, the answer is not lost.
    expect(await start(app, id)).toEqual({ claimed: false, reason: 'unavailable', retryAfterMs: 300_000 })
    // The same turn after that PC gave it back.
    expect(await other.settle(CO, id)).toMatchObject({ outcome: 'put-back' })
    expect((await queued(app, id)).attemptKey).toBe(now.attemptKey)
  })

  it('…also when this app had learnt before the turn was over that it holds the run no more (a renewal refused)', async () => {
    const id = visit()
    const app = await appOn(ito, 20)
    await start(app, id)
    const run = runOf(id)
    expect(Q().ask(ito, { id: run.id, generation: run.generation }, { to: null, question: QUESTION })).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(app.pluginStepWriteArea(app.lastConversation)).toBeNull())
    expect(await app.settle(CO, id)).toMatchObject({ outcome: 'waits' })
  })

  it('one taken back is a new turn only once its person has it go on (「もう一度」, wherever it was pressed), told what was done and that no answer comes', async () => {
    const id = visit()
    const t = await turn(ito, id)
    const q = t.ask(mori, { soFar: '日程の案まで作った' }).value.id
    press(ito, q)
    const app = await appOn(ito)
    Q().takeBack(ito, HAND, q)
    expect((await queued(app, id)).attemptKey).toBeUndefined()
    expect(await start(app, id)).toMatchObject({ claimed: false, reason: 'taken' })
    expect(services.aiRuns.retry(ito, t.run.id).ok).toBe(true)
    const again = await queued(app, id)
    expect(again.attemptKey).toEqual(expect.any(String))
    // An app that hands nothing on takes it as it always could: nothing came that it would keep from the AI.
    const old = await services.aiRuns.claim(ito, { recordId: id, step: STEP, deviceId: 'device-rq-older', conversationId: 'conv-older' })
    expect(old).toMatchObject({ ok: true, value: { run: { id: t.run.id } } })
    expect(old.value.continues).toBeUndefined()
    services.aiRuns.finish(ito, t.run.id, { generation: old.value.run.generation, outcome: 'failed', failure: { class: 'permission', code: 'OLD_APP' } })
    services.aiRuns.retry(ito, t.run.id)
    // No answer came, and the same turn however often it is put back.
    const on = await start(app, id)
    expect(on).toMatchObject({ claimed: true })
    for (const said of ['続きの回', '日程の案まで作った', `取り下げた質問：${QUESTION}\n答え：なし`, 'もう一度聞かないで']) expect(on.message).toContain(said)
    await app.settle(CO, id)
    expect((await queued(app, id)).attemptKey).toBe(again.attemptKey)
  })

  it('a procedure not on this PC yet is asked for again when the server lets it, in a first turn and in one that goes on', async () => {
    for (const goesOn of [false, true]) {
      const id = visit()
      if (goesOn) Q().answer(mori, HAND, (await askedMori(id)).q, { text: '入口' })
      let here = false
      const app = await appOn(ito, undefined, { readProcedure: async () => (here ? '# 下調べ' : null) })
      expect(await start(app, id)).toEqual({ claimed: false, reason: 'unavailable' })
      const wait = await start(app, id)
      expect(wait).toMatchObject({ claimed: false, reason: 'unavailable' })
      expect(wait.retryAfterMs).toBeGreaterThan(240_000)
      here = true
      db.prepare('UPDATE ai_runs SET retry_at = ? WHERE id = ?').run(ts(), runOf(id).id)
      expect(await start(app, id)).toMatchObject({ claimed: true })
    }
  })

  it('a new person of the work: the AI is told an answer came that it is not shown', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    press(ito, q)
    Q().answer(mori, HAND, q, { text: '入口' })
    // Erased since: the question's words are gone, that it was answered is not.
    db.prepare('UPDATE run_questions SET question = NULL WHERE id = ?').run(q)
    setFields(id, { assignee: sato.userId })
    const on = await start(await appOn(sato), id)
    expect(on.message).toContain('ほかに 1 件の答えがありますが、ここには渡せません')
    expect(on.message).not.toContain('入口')
  })
})

describe('the database keeps it too', () => {
  it('no length of a text is in the tables, and a trigger an earlier build made is replaced', async () => {
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE name IN ('run_waits', 'run_questions')").all() as Json[]).map(r => r.sql).join()
    expect(sql).not.toMatch(/length\(/)
    const triggers = () => db.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('run_waits_ends_once', 'run_questions_forward') ORDER BY name").all() as Json[]
    const now = triggers()
    for (const t of now) db.exec(`DROP TRIGGER ${t.name}; CREATE TRIGGER ${t.name} BEFORE UPDATE ON ${t.name.startsWith('run_waits') ? 'run_waits' : 'run_questions'} BEGIN SELECT 1; END`)
    const { migrateRunQuestions } = await import('../../src/db/schema/run-questions')
    migrateRunQuestions(db)
    expect(triggers()).toEqual(now)
  })

  it('a database from before a wait could have several questions keeps its own and takes another; an earlier server put back starts', async () => {
    const { default: Database } = await import('better-sqlite3')
    const { migrateRunQuestions, runQuestionSchema } = await import('../../src/db/schema/run-questions')
    const old = new Database(':memory:')
    const OLD_INDEX = 'CREATE UNIQUE INDEX IF NOT EXISTS idx_run_questions_wait ON run_questions(company_id, wait_id)'
    old.exec(`${runQuestionSchema.replace(/^ *nth INTEGER.*$/m, '')}; ${OLD_INDEX}`)
    const add = (id: string, more = '') => old.exec(`INSERT INTO run_questions (company_id, id, wait_id, asked_by, state, created_at${more && ', nth'}) VALUES ('c', '${id}', 'w', 'u', 'proposed', 't'${more})`)
    old.pragma('foreign_keys = OFF')
    add('first')
    expect(() => add('second')).toThrow(/UNIQUE/)
    for (let i = 0; i < 2; i++) { old.exec(runQuestionSchema); migrateRunQuestions(old) }
    add('second', ', 2')
    expect(() => add('third', ', 2')).toThrow(/UNIQUE/)
    expect(() => old.exec(OLD_INDEX)).not.toThrow()
    expect(() => old.exec("UPDATE run_questions SET nth = 3 WHERE id = 'first'")).toThrow(/only goes forward/)
    old.close()
  })

  it('a wait ends once, a question goes only forward and is never another question', async () => {
    const { q } = await askedMori()
    const waitId = handle.runQuestions.byId(q).waitId
    Q().answer(mori, HAND, q, { text: '入口' })
    expect(() => db.prepare("UPDATE run_waits SET state = 'waiting', ended_at = NULL WHERE id = ?").run(waitId)).toThrow(/ends once/)
    for (const set of ["state = 'open', answer = NULL", "question = '別の質問'", "answer = '別の答え'", "asked_to = 'rq-sato'", "asked_name = '原さん'", "answered_by = 'rq-ito'", 'heard = 1']) {
      expect(() => db.prepare(`UPDATE run_questions SET ${set} WHERE id = ?`).run(q), set).toThrow(/only goes forward/)
    }
  })

  it('a member or a name, never both; nothing is sent to one who is not a member', async () => {
    for (const to of [{ name: '原さん' }, null]) {
      const id = visit()
      const q = (await turn(ito, id)).ask(to).value.id
      expect(() => handle.runQuestions.move(q, 'proposed', 'open', { pressedBy: ito.userId, sentAt: ts() })).toThrow(/CHECK/)
      Q().takeBack(ito, HAND, q)
    }
    // Heard from the one asked: said by another than them.
    const told = (await askedMori()).q
    expect(() => handle.runQuestions.move(told, 'open', 'answered', { answer: 'x', answeredBy: mori.userId, answeredAt: ts(), heard: true })).toThrow(/CHECK/)
    const { q } = await askedMori()
    // Heard from the one asked: said by another than them, and only of an answer.
    expect(() => handle.runQuestions.move(q, 'open', 'answered', { answer: 'x', answeredBy: mori.userId, answeredAt: ts(), heard: true })).toThrow(/CHECK/)
    expect(() => db.prepare(`INSERT INTO run_questions (company_id, id, wait_id, asked_by, asked_to, asked_name, state, created_at)
      SELECT company_id, 'rq-both', wait_id, asked_by, asked_to, '原さん', 'proposed', created_at FROM run_questions WHERE id = ?`).run(q)).toThrow(/asked_name IS NULL/)
  })
})

describe('the one asked, later', () => {
  it('reads and answers it no more once a folder it names is closed to them; its person still ends it', async () => {
    const naming = '特別な相談の件はどうなりましたか？'
    for (const m of [ito, mori]) db.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, created_at) VALUES (?, 'rq-priv', 'user', ?, 1, ?)").run(`rq-r-${m.userId}`, m.userId, ts())
    try {
      const id = visit()
      const q = (await turn(ito, id)).ask(mori, { question: naming }).value.id
      expect(press(ito, q, { question: naming })).toMatchObject({ ok: true })
      expect(askedOf(mori)).toContain(q)
      const notice = (m: Json) => Q().noticeOf(m, `run_question:${q}:open`)
      expect([notice(mori), notice(sato)]).toMatchObject([{ questionId: q }, null])
      db.prepare("DELETE FROM scope_rules WHERE id = 'rq-r-rq-mori'").run()
      expect(notice(mori)).toBeNull()
      expect(askedOf(mori)).not.toContain(q)
      for (const r of [Q().answer(mori, HAND, q, { text: 'x' }), Q().handBack(mori, HAND, q, 'unknown')]) expect(r).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
      expect(Q().waitedOn(ito, id)).toMatchObject({ state: 'open', question: naming })
      expect(Q().takeBack(ito, HAND, q)).toMatchObject({ ok: true })
    } finally { db.prepare("DELETE FROM scope_rules WHERE id IN ('rq-r-rq-ito', 'rq-r-rq-mori')").run() }
  })
})

describe('whose turn it is, is told', () => {
  const told = (m: Json) => services.notifications.list(m).value.items.filter((i: Json) => i.kind === 'run_question')
  const of = (m: Json, questionId: string) => told(m).filter((i: Json) => i.questionId === questionId)

  it('its person to send it, the one asked to answer, its person again when it came back: once each, gone when the turn is over', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    expect(of(ito, q)).toMatchObject([{ text: 'AI がrq-moriさんに聞きたいことがあります', recordId: '', read: false, desktop: { title: 'AI がrq-moriさんに聞きたいことがあります' } }])
    expect(of(mori, q)).toEqual([])
    press(ito, q)
    expect([of(ito, q), of(mori, q)]).toMatchObject([[], [{ text: 'rq-itoさんの AI からの質問です' }]])
    Q().handBack(mori, HAND, q, 'unknown')
    expect([of(ito, q), of(mori, q)]).toMatchObject([[{ text: 'AI の質問は、rq-moriさんには分からないとのことです' }], []])
    const next = another(ito, q, sato).value.id
    expect([of(ito, q), of(ito, next), of(sato, next)]).toMatchObject([[], [], [{ read: false }]])
    Q().answer(sato, HAND, next, { text: '入口' })
    for (const m of [ito, mori, sato]) for (const one of [q, next]) expect(of(m, one)).toEqual([])
  })

  it('stays on the list while it is the member’s turn, however many newer notices and however old; then it goes', async () => {
    const { q } = await askedMori()
    const key = `run_question:${q}:open`
    const row = db.prepare('SELECT * FROM notifications WHERE user_id = ? AND dedupe_key = ?').get(mori.userId, key)
    const cols = Object.keys(row)
    const add = (id: string, more: Json) => db.prepare(`INSERT INTO notifications (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => ({ ...row, id, ...more })[c]))
    const old = new Date(Date.now() - 200 * 86_400_000).toISOString()
    db.prepare('UPDATE notifications SET created_at = ? WHERE id = ?').run(old, row.id)
    add('rq-old-other', { dedupe_key: 'job_day_limit:none', kind: 'job_day_limit', created_at: old })
    for (let i = 0; i < NOTIFICATION_LIST_MAX + 5; i++) {
      const next = record('task', `あとの仕事 ${i}`, { assignee: mori.userId })
      add(`rq-later-${i}`, { kind: 'request_done', record_id: next, dedupe_key: `rq-later:${i}`, created_at: ts() })
    }
    try {
      for (let read = 0; read < 2; read++) expect(of(mori, q)).toHaveLength(1)
      expect(services.notifications.list(mori).value.items.filter((i: Json) => i.kind === 'request_done')).toHaveLength(NOTIFICATION_LIST_MAX)
      expect(db.prepare("SELECT 1 FROM notifications WHERE id = 'rq-old-other'").get()).toBeUndefined()
      Q().answer(mori, HAND, q, { text: '入口' })
      expect(of(mori, q)).toEqual([])
      // Its turn over, it is forgotten with its age like any other.
      expect(db.prepare('SELECT 1 FROM notifications WHERE id = ?').get(row.id)).toBeUndefined()
    } finally { db.prepare("DELETE FROM notifications WHERE id LIKE 'rq-later-%'").run() }
  })

  it('says nothing of the question or the work, and is no Slack message', async () => {
    const { id, q } = await askedMori()
    const row = handle.notifications.list(mori.userId, 50).find((r: Json) => r.dedupeKey === `run_question:${q}:open`)
    for (const secret of [QUESTION, id, '訪問']) expect(JSON.stringify([row, of(mori, q)])).not.toContain(secret)
    expect(row).toMatchObject({ kind: 'run_question', recordId: '' })
  })

  it('whoever stands in for the work’s person is told too, and another’s eyes see nothing by its key', async () => {
    const back = away(ito, sato)
    try {
      const q = (await turn(ito, visit())).ask(mori).value.id
      expect([of(ito, q).length, of(sato, q).length]).toEqual([1, 1])
      expect(Q().noticeOf(boss, `run_question:${q}:proposed`)).toBeNull()
      for (const key of [null, `run_question:${q}`, `run_question:${q}:open`, `run_question:${q}:back`, 'run_question:none:proposed']) expect(Q().noticeOf(ito, key)).toBeNull()
      Q().takeBack(ito, HAND, q)
      expect(of(sato, q)).toEqual([])
    } finally { back() }
  })
})

/**
 * ACB's own reminders (owner decision 2026-12-27), in the company's time: once a business day, three times a question, then
 * its person; never of what is over, stopped, or not theirs to see.
 */
describe('a question not answered is told again by ACB', () => {
  afterEach(() => { vi.useRealTimers() })
  /** The company's time (Japan). 2027-01-18 is a Monday. */
  const at = (local: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${local}:00+09:00`)) }
  const sweep = (): number => Q().remind(CO)
  const texts = (m: Json) => services.notifications.list(m).value.items.filter((i: Json) => i.kind === 'run_question').map((i: Json) => i.text)
  const REMINDED = 'rq-itoさんの AI からの質問が、返事を待っています', LATE = 'rq-moriさんから、AI の質問への返事がまだありません'
  /** Sent on Monday at 15:00 from a card that says so. */
  async function sent(id = visit(), seen: Json = { reminders: true }, to: Json = mori) {
    at('2027-01-18T15:00')
    const t = await turn(ito, id)
    const q = t.ask(to).value.id as string
    expect(press(ito, q, { to: { member: to.userId }, ...seen })).toMatchObject({ ok: true })
    return { id, q, t }
  }
  const view = (q: string) => (Q().waitedBy(ito) as Json[]).find(w => w.id === q)
  beforeEach(() => { db.prepare("UPDATE run_waits SET state = 'cancelled', ended_at = ? WHERE state = 'waiting'").run(ts()); db.prepare("DELETE FROM notifications WHERE kind = 'run_question'").run(); db.prepare('UPDATE run_questions SET reminded_at = NULL').run() })

  it('one business day after it was sent, then each business day from the morning, three times; then its person, once', async () => {
    const { q } = await sent()
    expect(view(q).reminders).toBe('on')
    const told: Array<[string, number]> = []
    for (const t of ['2027-01-18T17:00', '2027-01-19T14:59', '2027-01-19T15:00', '2027-01-19T15:05', '2027-01-20T08:59', '2027-01-20T09:00', '2027-01-20T17:00', '2027-01-21T09:00', '2027-01-21T12:00']) { at(t); told.push([t.slice(5), sweep()]) }
    expect(told.filter(([, n]) => n > 0)).toEqual([['01-19T15:00', 1], ['01-20T09:00', 1], ['01-21T09:00', 1]])
    // One line, in ACB's name: the first notice and the reminders before it give way to the newest.
    expect([texts(mori), texts(ito)]).toEqual([[REMINDED], []])
    at('2027-01-22T09:00'); expect([sweep(), sweep()]).toEqual([1, 0])
    expect([texts(mori), texts(ito), view(q).reminders]).toEqual([[REMINDED], [LATE], 'unanswered'])
    at('2027-01-25T09:00'); expect(sweep()).toBe(0)
    // The one asked may still answer, and the work goes on.
    expect(Q().answer(mori, HAND, q, { text: '入口' })).toEqual({ ok: true, value: { used: true } })
    expect([texts(mori), texts(ito)]).toEqual([[], []])
  })

  it('not on a weekend or in the evening, and days the server was down are not made up for', async () => {
    const { q } = await sent()
    for (const t of ['2027-01-19T18:00', '2027-01-23T12:00', '2027-01-24T12:00']) { at(t); expect(sweep(), t).toBe(0) }
    at('2027-01-25T10:00'); expect([sweep(), sweep()]).toEqual([1, 0])
    expect(handle.runQuestions.byId(q).reminded).toBe(1)
  })

  it('sent outside working hours, its business day begins when they next do: on Saturday morning, told on Tuesday', async () => {
    for (const [when, none, first] of [['2027-01-16T08:30', '2027-01-18T09:00', '2027-01-19T09:00'], ['2027-01-18T20:00', '2027-01-19T17:59', '2027-01-20T09:00']]) {
      const { q } = await sent()
      db.prepare('UPDATE run_questions SET sent_at = ? WHERE id = ?').run(new Date(`${when}:00+09:00`).toISOString(), q)
      at(none); expect(sweep(), when).toBe(0)
      at(first); expect(sweep(), when).toBe(1)
      Q().takeBack(ito, HAND, q)
      db.prepare('UPDATE run_questions SET reminded_at = NULL').run()
    }
  })

  it('several questions are one notice a day, also when the first told is over or another falls due later that day', async () => {
    const a = await sent(), b = await sent()
    at('2027-01-19T15:00'); expect(sweep()).toBe(1)
    expect(texts(mori)).toEqual(['AI からの質問が2件、返事を待っています'])
    // Another, sent an hour later, is due the same afternoon: the next business day, with the rest.
    db.prepare('UPDATE run_questions SET sent_at = ? WHERE id = ?').run('2027-01-18T07:00:00.000Z', b.q)
    db.prepare('UPDATE run_questions SET reminded = 0, reminded_at = NULL WHERE id = ?').run(b.q)
    Q().answer(mori, HAND, a.q, { text: '入口' })
    at('2027-01-19T16:30'); expect(sweep()).toBe(0)
    at('2027-01-20T09:00'); expect(sweep()).toBe(1)
    expect(texts(mori)).toEqual([REMINDED])
    expect(handle.runQuestions.byId(b.q).reminded).toBe(1)
  })

  it('answered, handed back, taken back, moved on or erased: nothing more, to nobody', async () => {
    const ends: Array<(x: Json) => unknown> = [
      x => Q().answer(mori, HAND, x.q, { text: '入口' }), x => Q().handBack(mori, HAND, x.q, 'unknown'), x => Q().takeBack(ito, HAND, x.q), x => Q().answerSelf(ito, HAND, x.q, { text: '入口' }),
      async (x) => { expect(await services.recordEngine.act(ito, HAND, x.id, 'park', { expectedVersion: handle.records.states([x.id])[0].version })).toMatchObject({ ok: true }) },
      x => handle.runQuestions.eraseWordsAbout(x.id),
    ]
    for (const [i, end] of ends.entries()) {
      const x = await sent()
      at('2027-01-19T15:00'); expect(sweep(), `${i}`).toBe(1)
      db.prepare("UPDATE run_questions SET reminded_at = '2027-01-18T07:00:00.000Z' WHERE id = ?").run(x.q)
      await end(x)
      expect(texts(mori), `${i}`).toEqual([])
      at('2027-01-20T09:00')
      // Erased words cannot be shown: it is its person's at once, and only theirs.
      expect(sweep(), `${i}`).toBe(i === 5 ? 1 : 0)
      expect(texts(mori), `${i}`).toEqual([])
      db.prepare("UPDATE run_waits SET state = 'cancelled', ended_at = ? WHERE state = 'waiting'").run(ts())
      db.prepare('UPDATE run_questions SET reminded_at = NULL').run()
    }
  })

  it('not to one it is closed to since: its person hears that no answer came, not why', async () => {
    const question = '「特別な相談」はもう終わりましたか？'
    for (const m of [ito, mori]) db.prepare("INSERT INTO scope_rules (id, scope_id, subject_type, subject_id, can_read, created_at) VALUES (?, 'rq-priv', 'user', ?, 1, ?)").run(`rq-n-${m.userId}`, m.userId, ts())
    try {
      at('2027-01-18T15:00')
      const q = (await turn(ito, visit())).ask(mori, { question }).value.id
      expect(press(ito, q, { question, reminders: true })).toMatchObject({ ok: true })
      db.prepare("DELETE FROM scope_rules WHERE id = 'rq-n-rq-mori'").run()
      at('2027-01-19T15:00'); expect([sweep(), sweep()]).toEqual([1, 0])
      expect([texts(mori), texts(ito)]).toEqual([[], [LATE]])
    } finally { db.prepare("DELETE FROM scope_rules WHERE id LIKE 'rq-n-%'").run() }
  })

  it('only of one sent from a card that said so, and until its person stops it — by hand, theirs alone', async () => {
    const quiet = await sent(visit(), {})
    expect(view(quiet.q).reminders).toBe('none')
    at('2027-01-19T15:00'); expect(sweep()).toBe(0)
    const { q } = await sent()
    expect(Q().stopReminders(ito, { kind: 'ai' }, q)).toMatchObject({ ok: false, body: { code: 'NOT_ALLOWED' } })
    for (const m of [mori, sato, boss]) expect(Q().stopReminders(m, HAND, q)).toMatchObject({ ok: false, body: { code: 'QUESTION_NOT_FOUND' } })
    expect(Q().stopReminders(ito, HAND, q)).toMatchObject({ ok: true })
    expect(view(q)).toMatchObject({ reminders: 'none', state: 'open' })
    for (const d of ['19', '20', '21', '22', '25']) { at(`2027-01-${d}T15:00`); expect(sweep()).toBe(0) }
    expect([texts(ito), askedOf(mori).includes(q)]).toEqual([[], true])
  })

  it('another asked from a card that said so is reminded; whoever stands in for its person hears too that no answer came', async () => {
    const { q } = await sent()
    Q().handBack(mori, HAND, q, 'unknown')
    expect(view(q).reminders).toBe('offered')
    const next = another(ito, q, sato, { reminders: true }).value.id
    for (const d of ['19T15:00', '20T09:00', '21T09:00']) { at(`2027-01-${d}`); expect(sweep()).toBe(1) }
    expect([texts(sato), texts(mori)]).toEqual([[REMINDED], []])
    at('2027-01-22T09:00')
    const back = away(ito, boss)
    try {
      expect(sweep()).toBe(2)
      expect([texts(ito), texts(boss)]).toEqual([['rq-satoさんから、AI の質問への返事がまだありません'], ['rq-satoさんから、AI の質問への返事がまだありません']])
      expect(Q().noticeOf(sato, `run_question:${next}:late`)).toBeNull()
    } finally { back() }
  })

  it('one whose reminders are stopped is not told again beside another’s', async () => {
    const a = await sent(), b = await sent()
    at('2027-01-19T15:00'); expect(sweep()).toBe(1)
    Q().stopReminders(ito, HAND, a.q)
    at('2027-01-20T09:00'); expect(sweep()).toBe(1)
    expect(Q().noticeOf(mori, 'run_question:2027-01-20:again')).toEqual({ questionId: b.q, text: REMINDED })
    expect(Q().noticeOf(mori, 'run_question:2027-01-19:again')).toMatchObject({ questionId: a.q })
  })

  it('nobody on the work’s side to take the answer: neither is told and nothing is counted, until the work is somebody’s again', async () => {
    const { id, q } = await sent()
    const gone = [
      () => { db.prepare("UPDATE memberships SET company_id = 'rq-left' WHERE id = 'm-rq-ito'").run(); return () => db.prepare('UPDATE memberships SET company_id = ? WHERE id = ?').run(CO, 'm-rq-ito') },
      () => { db.prepare('UPDATE records SET removed_at = ? WHERE id = ?').run(ts(), id); return () => db.prepare('UPDATE records SET removed_at = NULL WHERE id = ?').run(id) },
      () => { setFields(id, {}); return () => setFields(id, { assignee: ito.userId }) },
    ]
    db.pragma('foreign_keys = OFF')
    try {
      for (const [i, leave] of gone.entries()) {
        at('2027-01-19T15:00')
        const back = leave()
        try { expect([sweep(), handle.runQuestions.byId(q).reminded], `${i}`).toEqual([0, 0]) } finally { back() }
      }
    } finally { db.pragma('foreign_keys = ON') }
    setFields(id, { assignee: sato.userId })
    for (const d of ['20T09:00', '21T09:00', '22T09:00', '25T09:00']) { at(`2027-01-${d}`); expect(sweep(), d).toBe(1) }
    expect([texts(sato), texts(ito)]).toEqual([[LATE], []])
  })

  it('told that no answer came, its person hears what comes after it alone; and the one asked, whose work it is by now, is not told of themselves', async () => {
    const { id, q } = await sent()
    for (const d of ['19T15:00', '20T09:00', '21T09:00', '22T10:00']) { at(`2027-01-${d}`); expect(sweep()).toBe(1) }
    setFields(id, { assignee: mori.userId })
    expect(Q().noticeOf(mori, `run_question:${q}:late`)).toBeNull()
    setFields(id, { assignee: ito.userId })
    expect(texts(ito)).toEqual([LATE])
    Q().handBack(mori, HAND, q, 'unknown')
    expect(texts(ito)).toEqual(['AI の質問は、rq-moriさんには分からないとのことです'])
  })

  it('a wait an older server’s 「もう一度」 went past is told of no more', async () => {
    const { q, t } = await sent()
    db.prepare("UPDATE ai_runs SET state = 'open', failure_class = NULL, failure_code = NULL WHERE id = ?").run(t.run.id)
    at('2027-01-19T15:00'); expect(sweep()).toBe(0)
    expect(handle.runQuestions.byId(q).reminded).toBe(0)
  })
})

describe('over HTTP', () => {
  let app: Json
  beforeAll(async () => { app = (await import('../../src/app')).app })
  const call = async (m: Json, method: string, path: string, body?: Json, headers: Json = {}) => {
    const r = await app.request(`/api/companies/${CO}${path}`, { method, headers: { ...(m ? { 'x-test-user': m.userId } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as Json }
  }
  const mine = async (m: Json) => (await call(m, 'GET', '/run-questions')).body.data
  const waiting = async (m: Json, recordId: string) => (await mine(m)).waiting.find((w: Json) => w.recordId === recordId)

  it('goes from the work’s person to the one asked and back, each reading their own side with the names on it', async () => {
    const id = visit()
    const q = (await turn(ito, id)).ask(mori).value.id
    const seen = await waiting(ito, id)
    expect(seen).toMatchObject({ id: q, workTitle: expect.stringContaining('訪問'), toName: mori.userId, state: 'proposed', canSend: true })
    expect((await mine(mori)).asked.map((a: Json) => a.id)).not.toContain(q)
    expect(await call(ito, 'POST', `/run-questions/${q}/press`, { to: seen.to, question: seen.question })).toMatchObject({ status: 200, body: { data: { state: 'open' } } })
    expect((await mine(mori)).asked.find((a: Json) => a.id === q)).toMatchObject({ fromName: ito.userId, question: QUESTION, work: { id } })
    expect(await call(mori, 'POST', `/run-questions/${q}/hand-back`, { why: 'later' })).toMatchObject({ status: 400 })
    expect(await call(mori, 'POST', `/run-questions/${q}/hand-back`, { why: 'unknown' })).toMatchObject({ status: 200 })
    expect(await waiting(ito, id)).toMatchObject({ state: 'unknown' })
    expect(await call(ito, 'POST', `/run-questions/${q}/answer-self`, { text: '入口の段差', heard: true })).toMatchObject({ status: 200, body: { data: { used: true } } })
    expect(handle.runQuestions.byId(q)).toMatchObject({ answer: '入口の段差', answeredBy: ito.userId, heard: true })
    const other = await askedMori()
    expect(await call(mori, 'POST', `/run-questions/${other.q}/answer`, { text: '段差です' })).toMatchObject({ status: 200, body: { data: { used: true } } })
    const third = await askedMori()
    expect(await call(ito, 'POST', `/run-questions/${third.q}/take-back`)).toMatchObject({ status: 200 })
    expect(await waiting(ito, third.id)).toBeUndefined()
  })

  it('nobody without a session, and for a member who is neither of the two it is not there', async () => {
    const { q } = await askedMori()
    const posts = [['press', { to: { member: mori.userId }, question: QUESTION }], ['ask-another', { to: { member: boss.userId }, question: QUESTION }], ['answer', { text: 'x' }], ['answer-self', { text: 'x' }], ['hand-back', { why: 'unknown' }], ['take-back', undefined]] as const
    for (const [what, body] of posts) {
      expect((await call(null, 'POST', `/run-questions/${q}/${what}`, body)).status, what).toBe(401)
      expect((await call(null, 'POST', `/run-questions/${q}/${what}`, body, { authorization: 'Bearer acbr_x' })).status, what).toBe(401)
      const other = await call(sato, 'POST', `/run-questions/${q}/${what}`, body)
      expect(other, what).toMatchObject({ status: 404, body: { code: 'QUESTION_NOT_FOUND' } })
      expect((await call(sato, 'POST', `/run-questions/none/${what}`, body)).body, what).toEqual(other.body)
    }
    expect(JSON.stringify(await mine(sato))).not.toContain(q)
    expect((await call(ito, 'GET', '/run-questions')).cache).toBe('no-store')
    expect((await call(null, 'GET', '/run-questions')).status).toBe(401)
  })

  it('one without a name is no name, never an empty one', async () => {
    const { id, q } = await askedMori()
    nameless.add(ito.userId).add(mori.userId)
    try {
      expect((await waiting(ito, id)).toName).toBeNull()
      expect((await mine(mori)).asked.find((a: Json) => a.id === q).fromName).toBeNull()
    } finally { nameless.clear() }
  })

  it('決めること brings them only to an app that says it draws them, in no count; to any other the work is a stopped one, as before', async () => {
    const { id, q } = await askedMori()
    const plain = (await call(ito, 'GET', '/me/decide')).body.data
    const asked = (await call(ito, 'GET', '/me/decide?questions=rows')).body.data
    expect(plain).not.toHaveProperty('questions')
    const stopped = (l: Json) => l.items.filter((i: Json) => i.recordId === id)
    expect(stopped(plain)).toMatchObject([{ back: 'stopped' }])
    expect(stopped(asked)).toEqual([])
    expect(asked.total).toBe(asked.items.length)
    expect(asked.questions.waiting.map((w: Json) => w.recordId)).toContain(id)
    expect((await call(mori, 'GET', '/me/decide?questions=rows')).body.data.questions.asked.map((a: Json) => a.id)).toContain(q)
  })
})
