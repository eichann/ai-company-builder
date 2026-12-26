/**
 * 「人に聞いて続ける」 from end to end: a business plugin that says nothing about questions (a training's preparation), the
 * server's own rules over HTTP, the app's own claim, settle and tools of a run, and an AI that follows a script.
 *
 * Decisions guarded here:
 * - in the middle of the step the AI asks one colleague and stops; what it had made stays; its person sends the question by
 *   one press; the answer starts the same work once, on its person's side, with what was done and what came;
 * - from the question on, the run changes nothing;
 * - it can only be told for certain: no answer to the request never lets the AI go on as if nothing was asked, or asked;
 * - the turn after a question (answered or taken back) that its AI ended short of the end goes to its person at once, with its last words; one cut off is
 *   tried again, and a turn nobody was asked before is judged as ever;
 * - an AI that may not ask is not shown the tool (an older server, no app that shows a question, asked three times).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { ensureCoreTypes } from '../../src/services/record-index'
import { pluginTurnCandidate } from '../../../client/shared/ai-turn-steps/plugin'
import { makeTempDir } from '../../shared/testing/temp-dirs'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const NAMES: Record<string, string> = vi.hoisted(() => ({ 'ap-boss': '青木 一', 'ap-sato': '佐藤 花', 'ap-tanaka': '田中 実', 'ap-hara1': '原 歩', 'ap-hara2': '原 光' }))
const version = vi.hoisted(() => ({ now: '0.9.0' as string | null }))
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(async (r: Request) => { const id = r.headers.get('x-test-user'); return id ? { id, email: `${id}@example.test`, name: NAMES[id], image: null } : null }),
  getUsersByIds: vi.fn((ids: string[]) => new Map(ids.map(id => [id, { id, email: `${id}@example.test`, name: NAMES[id], image: null }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
vi.mock('../../../shared/core/run-questions', async original => ({ ...await original<object>(), get RUN_QUESTIONS_APP_VERSION() { return version.now } }))

const CO = 'ap-co'
const ts = () => new Date().toISOString()
let app: Json, db: Json, handle: Json, services: Json, n = 0

const PROCEDURE = `# 研修の準備
1. 商談の議事録を確認する
2. 研修の内容を整理する
3. 教材を作る
4. 受講者のアカウントを頼む
5. 案内メールの下書きを作る
`
beforeAll(async () => {
  const shelf = makeTempDir('acb-ap-shelf-')
  const dir = join(shelf, 'sample-training@0.1.0')
  mkdirSync(join(dir, 'types'), { recursive: true })
  mkdirSync(join(dir, 'steps'))
  // Nothing about questions, in the declaration or in the procedure.
  writeFileSync(join(dir, 'plugin.yaml'), `id: sample-training
label: 研修の準備
version: 0.1.0
kind: official
contract: 2
types: [training]
steps:
  prepare:
    label: 研修の準備
    for: { type: training, state: preparing }
    start: ai_turn
    procedure: { default: steps/prepare.md }
    tools: [records]
    creates: [task]
  guide:
    label: 案内の用意
    for: { type: training, state: guiding }
    start: person
    procedure: { default: steps/prepare.md }
    tools: [records]
    creates: [task]
`)
  writeFileSync(join(dir, 'types', 'training.md'), `---
label: 研修
version: 1
implements: [work, bundle]
storage: server
fields:
  title:        { label: 件名, kind: text, source: file }
  requested_by: { label: 頼んだ人, kind: person, source: server }
  assignee:     { label: 担当, kind: person, source: server }
  next_actor:   { label: 次にやる人, kind: person, source: server }
  waiting_on:   { label: 待っているもの, kind: text, source: server }
  due:          { label: 期限, kind: date, source: server }
  owner:        { label: 責任者, kind: person, source: server }
  purpose:      { label: 目的, kind: text, source: server }
  minutes:      { label: 議事録, kind: text, source: server }
states: [preparing, guiding, ready]
initial: preparing
final: [ready]
actions:
  finish: { label: 準備を終える, from: [preparing], to: ready, who: [ai] }
  close: { label: 自分で終える, from: [preparing, guiding], to: ready, who: [assignee] }
---
# 研修
`)
  writeFileSync(join(dir, 'steps', 'prepare.md'), PROCEDURE)
  process.env.PLUGINS_DIR = shelf
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  handle = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO)
  app = (await import('../../src/app')).app
  expect((await services.pluginShelf.load()).refused).toEqual([])
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, 'ap-boss', ts(), ts())
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, ts(), 'x')
  for (const id of Object.keys(NAMES)) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${id}`, id, CO, id === 'ap-boss' ? 'owner' : 'member', ts(), ts())
  ensureCoreTypes(handle.records, ts())
  const boss = { companyId: CO, userId: 'ap-boss', role: 'owner' }
  const i = await services.plugins.install(boss, 'sample-training', { version: '0.1.0', keyId: null })
  expect(i.ok, JSON.stringify(i)).toBe(true)
  expect((await services.plugins.setEnabled(boss, 'sample-training', { enabled: true })).ok).toBe(true)
  expect(services.pluginSteps.setStepSettings(boss, 'sample-training', 'guide', { autoStart: true }).ok).toBe(true)
  for (const id of Object.keys(NAMES)) db.prepare('INSERT INTO client_activity (user_id, company_id, client_version, updated_at) VALUES (?, ?, ?, ?)').run(id, CO, '0.9.0', ts())
})
afterAll(() => { delete process.env.PLUGINS_DIR })
beforeEach(() => { version.now = '0.9.0' })

function training(state = 'preparing'): string {
  const id = `training-ap${String(++n).padStart(8, '0')}`
  handle.records.upsert({ id, type: 'training', typeVersion: 1, scopeId: null, path: null, folder: null, personalOwner: null, members: null, title: `新人研修 ${n}`, summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
  handle.records.writeState({ recordId: id, state, fields: JSON.stringify({ assignee: 'ap-sato', minutes: '前回の研修で問題になった件は、今回は必ず対応してください。前回の担当は田中さん。' }), version: 1, updatedAt: ts() }, 0)
  // A person's step the company starts by itself: asked for, as a meeting would.
  if (state === 'guiding') db.prepare("INSERT INTO plugin_step_requests (company_id, record_id, plugin_id, step, requested_at) VALUES (?, ?, 'sample-training', 'guide', ?)").run(CO, id, ts())
  return id
}
const http = async (user: string, method: string, path: string, body?: unknown): Promise<Json> => {
  const r = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'x-test-user': user, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: r.status, body: await r.json() }
}

/** One of a member's PCs: the app's own claim and tools; `lost` is a request whose answer never arrives, before or after the server did it. */
async function pc(user: string, lost: (method: string, path: string) => 'before' | 'after' | null = () => null) {
  const { createAiTurnClaims } = await import('../../../client/electron/features/ai-turns/claims')
  const { createRunRegistry } = await import('../../../client/electron/records/runs')
  const { createRecordsApi } = await import('../../../client/electron/records/api')
  const { createRecordTools } = await import('../../../client/electron/records/tools')
  const { recordToolProviders } = await import('../../../client/electron/records/tool-providers')
  const fetch = (async (input: string, init: RequestInit) => {
    const { pathname, search } = new URL(input)
    const gone = lost(init.method ?? 'GET', pathname)
    if (gone === 'before') throw new TypeError('offline')
    const auth = new Headers(init.headers)
    const answer = await app.request(pathname + search, { ...init, headers: { ...Object.fromEntries(auth), ...(auth.has('authorization') ? {} : { 'x-test-user': user }) } })
    if (gone === 'after') throw new TypeError('offline')
    return answer
  }) as never
  const runs = createRunRegistry()
  const base = { baseUrl: () => 'https://acb.example', cookies: () => ['s=1'], fetch }
  const records = createRecordsApi({ ...base, runOf: runs.runOf } as Json)
  const stopped: string[][] = []
  const claims = createAiTurnClaims({
    ...base, records, runs, deviceId: `app-${user}-${++n}`, renewEveryMs: 3_600_000,
    agent: () => 'claude-code', windowOpen: () => true, aiAllowed: () => true, stopPolicyConfirmed: async () => true, readProcedure: async () => PROCEDURE, log: { warn: () => {} },
    jobs: { stopTurn: (conversation: string, reason: string) => { stopped.push([conversation, reason]) } },
  } as never) as Json

  return {
    claims, stopped,
    queued: async (id: string) => { const t = (await claims.pluginTurns(CO)).find((x: Json) => x.recordId === id); return t && pluginTurnCandidate(t) },
    /** The AI starts on the work: its message, and only the tools its step gives it, as the chat server hands them over. */
    async start(id: string) {
      await claims.pluginTurns(CO)
      const conversationId = `conv-ap-${String(++n).padStart(8, '0')}`
      const claimed = await claims.claim(CO, id, 1, conversationId)
      if (!claimed.claimed) return { claimed, conversationId }
      const ceiling = (claims.pluginStepTools(conversationId, 'sample-training__prepare') ?? claims.pluginStepTools(conversationId, 'sample-training__guide'))
      const access = await records.openTurn(CO, { conversationId, agent: 'claude-code', scope: 'act' })
      const providers = recordToolProviders({ privateFolders: { readable: () => [] }, runTools: (c: string) => claims.runTools(c) } as Json, { companyId: CO, companyRoot: null, conversationId })
      const tools = await createRecordTools(access!, undefined, { companyId: CO, conversationId, toolProviders: providers } as Json) as Json
      return {
        claimed, conversationId, message: claimed.message as string, ceiling,
        specs: tools.specs.filter((s: Json) => ceiling.allowsRecordTool(s.name)) as Json[],
        get tools(): string[] { return this.specs.map(s => s.name) },
        /** Asks, though it made nothing: it is told once to do first what it can. */
        async asks(input: Json): Promise<string> { await this.use('ask_person', input); return this.use('ask_person', input) },
        async use(name: string, input: Json): Promise<string> {
          expect(ceiling.allowsRecordTool(name), name).toBe(true)
          return tools.execute(name, input)
        },
      }
    },
  }
}
const QUESTION = '前回の研修では、何が問題になりましたか？'
const ASKED = { to: '田中さん', question: QUESTION, looked: '前回の研修の記録と議事録を見たが、中身が書かれていなかった', done: '研修の内容を整理し、教材のたたき台を作った' }
const runOf = (id: string) => handle.aiRuns.openRun({ kind: 'record', id }, 'sample-training__prepare') ?? handle.aiRuns.openRun({ kind: 'record', id }, 'sample-training__guide')
const tasksOf = async (id: string) => {
  const tasks = db.prepare("SELECT r.id FROM records r JOIN record_links l ON l.company_id = r.company_id AND l.source_id = r.id WHERE r.company_id = ? AND l.target_id = ? AND r.type = 'task'").all(CO, id) as Json[]
  return (await Promise.all(tasks.map(async t => (await http('ap-sato', 'GET', `/records/item/${t.id}`)).body.data.record.title))).sort()
}
const task = (id: string, title: string) => ({ type: 'task', title, fields: { assignee: 'ap-sato', prep_summary: '確かめる点はありません' }, links: { bundle: id } })
/** The person's lists, as their screens read them. */
const mine = async (user: string) => (await http(user, 'GET', '/run-questions')).body.data

describe('a training whose minutes name something nobody wrote down', () => {
  it('the AI does what it can, asks the one who knows, and finishes the same work once the answer is there', async () => {
    const id = training()
    const sato = await pc('ap-sato')
    const ai = await sato.start(id) as Json
    const run = runOf(id).id
    expect(ai.message).toContain('人に聞く（ask_person）：')
    expect(await ai.use('records_get', { id })).toContain('前回の研修で問題になった件')
    // What needs no answer is done first: asked before anything was made, it is told so, once, and goes on.
    expect(JSON.parse(await ai.use('ask_person', ASKED)).error).toContain('先に作る')
    expect([sato.stopped, ai.ceiling.over(), runOf(id).state]).toEqual([[], null, 'running'])
    expect(JSON.parse(await ai.use('records_create', task(id, '教材のたたき台を見る'))).error).toBeUndefined()
    expect(JSON.parse(await ai.use('ask_person', ASKED))).toMatchObject({ ok: true })

    // It stops there, and changes nothing more.
    expect(sato.stopped).toEqual([[ai.conversationId, 'asked-person']])
    expect(ai.ceiling.over()).toContain('もう何もしないで')
    await ai.use('records_create', task(id, '勝手に作ったやること')).catch(() => '')
    expect(await tasksOf(id)).toEqual(['教材のたたき台を見る'])
    sato.claims.turnEnded(ai.conversationId, null)
    expect(await sato.claims.settle(CO, id)).toMatchObject({ outcome: 'waits' })
    expect(await sato.queued(id)).toBeUndefined()

    // It is with nobody before its person sends it, and names the one member it can mean.
    expect((await mine('ap-tanaka')).asked).toEqual([])
    const [waiting] = (await mine('ap-sato')).waiting
    expect(waiting).toMatchObject({ recordId: id, toName: '田中 実', question: QUESTION, canSend: true })
    expect(waiting.soFar).toBe(`探した所：${ASKED.looked}\n済ませたこと：${ASKED.done}`)
    expect((await http('ap-sato', 'POST', `/run-questions/${waiting.id}/press`, { to: waiting.to, question: waiting.question })).status).toBe(200)
    const [asked] = (await mine('ap-tanaka')).asked
    expect((await http('ap-tanaka', 'POST', `/run-questions/${asked.id}/answer`, { text: '会場の回線が細く、動画が止まりました' })).status).toBe(200)

    // Two of the person's PCs: one goes on, in a new consultation, with what was done and what came.
    const other = await pc('ap-sato')
    const both = await Promise.all([sato.start(id), other.start(id)]) as Json[]
    expect(both.filter(s => s.claimed.claimed)).toHaveLength(1)
    const on = both.find(s => s.claimed.claimed)
    const at = both[0] === on ? sato : other
    for (const said of [ASKED.done, QUESTION, '会場の回線が細く、動画が止まりました', '続きの回']) expect(on.message).toContain(said)
    expect(JSON.parse(await on.use('records_create', task(id, '会場の回線を頼む'))).error).toBeUndefined()
    expect(JSON.parse(await on.use('training__finish', { id, expectedVersion: 1 })).error).toBeUndefined()
    at.claims.turnEnded(on.conversationId, '終わりました')
    expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'done' })
    expect(await tasksOf(id)).toEqual(['会場の回線を頼む', '教材のたたき台を見る'].sort())
    // The same work all along.
    expect(handle.aiRuns.byId(run)).toMatchObject({ state: 'done', generation: 2 })
    expect(await at.queued(id)).toBeUndefined()
  })

  it('no answer to the request: asked when the server has it, told so when it has not, and stopped when it cannot be known', async () => {
    const question = (path: string) => path.endsWith('/question')
    const reads = (method: string, path: string) => method === 'GET' && /\/ai-runs\/[^/]+$/.test(path)
    for (const [lost, stops, waits] of [
      [(_m: string, p: string) => (question(p) ? 'after' : null), 'asked-person', true],
      [(_m: string, p: string) => (question(p) ? 'before' : null), null, false],
      [(m: string, p: string) => (question(p) ? 'after' : reads(m, p) ? 'before' : null), 'job-ended', true],
      [(m: string, p: string) => (question(p) || reads(m, p) ? 'before' : null), 'job-ended', false],
    ] as const) {
      const id = training()
      const at = await pc('ap-sato', lost)
      const ai = await at.start(id) as Json
      await ai.use('records_create', task(id, '先に作ったやること'))
      const said = JSON.parse(await ai.use('ask_person', ASKED))
      expect(at.stopped).toEqual(stops ? [[ai.conversationId, stops]] : [])
      expect(ai.ceiling.over() === null).toBe(stops === null)
      expect('error' in said).toBe(stops === null)
      expect(runOf(id).state === 'waiting_person').toBe(waits)
    }
  })

  it('the app stops right after asking: nothing is lost, and the answer starts it on whichever PC is open', async () => {
    const id = training()
    // By the id the AI read in a record, too.
    await ((await (await pc('ap-sato')).start(id)) as Json).asks({ ...ASKED, to: 'ap-tanaka' })
    const [waiting] = (await mine('ap-sato')).waiting.filter((q: Json) => q.recordId === id)
    await http('ap-sato', 'POST', `/run-questions/${waiting.id}/answer-self`, { text: '回線が細かった', heard: true })
    const on = await (await pc('ap-sato')).start(id) as Json
    expect(on.message).toContain('佐藤 花さんが田中 実さんから聞いた答え')
  })

  it('a question the server refuses leaves the run going, with the reason; a third is the last', async () => {
    const id = training()
    for (let i = 0; i < 3; i++) {
      const at = await pc('ap-sato')
      const ai = await at.start(id) as Json
      expect(ai.tools).toContain('ask_person')
      if (i === 0) {
        // Two members have the name: which are they is not said. Itself cannot be asked.
        const two = JSON.parse(await ai.asks({ ...ASKED, to: '原さん' }))
        expect(two.error).toContain('同じ名前の人が複数います')
        expect(JSON.stringify(two)).not.toMatch(/歩|光|ap-hara/)
        expect(JSON.parse(await ai.use('ask_person', { ...ASKED, to: '佐藤' })).error).toContain('その人には聞けません')
        expect([at.stopped, ai.ceiling.over()]).toEqual([[], null])
        // Without where it looked there is no question.
        expect(JSON.parse(await ai.use('ask_person', { ...ASKED, looked: ' ' })).error).toContain('looked')
      }
      // With nothing it could make first, it asks all the same.
      expect(JSON.parse(await (i === 0 ? ai.use('ask_person', { ...ASKED, to: null }) : ai.asks({ ...ASKED, to: null })))).toMatchObject({ ok: true })
      const [q] = (await mine('ap-sato')).waiting.filter((w: Json) => w.recordId === id)
      await http('ap-sato', 'POST', `/run-questions/${q.id}/answer-self`, { text: `答え${i}` })
    }
    // A request with nothing in it is refused, not a failure of the server.
    expect((await http('ap-sato', 'POST', `/ai-runs/${runOf(id).id}/question`, null)).status).toBe(400)
    const last = await (await pc('ap-sato')).start(id) as Json
    expect(last.tools).not.toContain('ask_person')
    expect(last.message).not.toContain('ask_person')
    expect(last.message).toContain('足りない情報があっても止まらず')
    expect(last.message).toContain('答え2')
  })

  it('while no app shows a question, no AI may ask, whoever sends it', async () => {
    version.now = null
    const id = training()
    const ai = await (await pc('ap-sato')).start(id) as Json
    expect(ai.tools).not.toContain('ask_person')
    expect(ai.message).not.toContain('ask_person')
    const { id: run, generation } = runOf(id)
    const send = () => http('ap-sato', 'POST', `/ai-runs/${run}/question`, { generation, to: null, question: QUESTION })
    expect(await send()).toMatchObject({ status: 403, body: { code: 'RUN_CANNOT_WAIT' } })
    version.now = '0.9.0'
    // Another member's app, or a holder the run is no longer with, ends nothing.
    expect((await http('ap-tanaka', 'POST', `/ai-runs/${run}/question`, { generation, to: null, question: QUESTION })).status).toBe(403)
    expect((await http('ap-sato', 'POST', `/ai-runs/${run}/question`, { generation: generation + 1, to: null, question: QUESTION })).status).toBe(409)
    expect((await http('ap-sato', 'POST', `/ai-runs/${run}/question`, { to: null, question: QUESTION })).status).toBe(409)
    expect(runOf(id).state).toBe('running')
    expect((await send()).status).toBe(201)
  })

  it('an app that does not hand on what came is not told it may ask, nor one that claims a step of ACB itself', async () => {
    const claim = await http('ap-sato', 'POST', '/ai-run-claims', { recordId: training(), step: 'sample-training__prepare', deviceId: 'device-ap-old', conversationId: 'conv-ap-old1' })
    expect(claim.status).toBe(201)
    expect(claim.body.data.questionsLeft).toBeUndefined()
    const meeting = `meeting-ap${String(++n).padStart(8, '0')}`
    const typeVersion = db.prepare("SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = 'meeting'").get(CO).v
    handle.records.upsert({ id: meeting, type: 'meeting', typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members: ['ap-sato'], title: '打ち合わせ', summary: '', createdAt: ts(), updatedAt: ts(), removedAt: null })
    handle.records.addMembers(meeting, ['ap-sato'], 'ap-sato', ts())
    handle.records.writeState({ recordId: meeting, state: 'received', fields: JSON.stringify({ assignee: 'ap-sato' }), version: 1, updatedAt: ts() }, 0)
    const core = await http('ap-sato', 'POST', '/ai-run-claims', { recordId: meeting, step: 'minutes-reading', deviceId: 'device-ap-core', conversationId: 'conv-ap-core1', continues: true })
    expect(core.status, JSON.stringify(core.body)).toBe(201)
    expect(core.body.data.questionsLeft).toBeUndefined()
  })
})

describe('the turn after an answer ends short of the end', () => {
  const STUCK = '人数が分からないので進められません。先方には「何名ですか」と聞いてください。'
  /** A run whose AI asked once and has its answer; `on` is the turn that goes on from it. */
  async function answered(state?: string, lost?: Parameters<typeof pc>[1]) {
    const id = training(state)
    const first = await pc('ap-sato')
    const ai = await first.start(id) as Json
    await ai.use('records_create', task(id, '先に作ったやること'))
    await ai.use('ask_person', { ...ASKED, to: null })
    await http('ap-sato', 'POST', `/run-questions/${(await waitingOf(id)).id}/answer-self`, { text: '分かりません' })
    const at = await pc('ap-sato', lost)
    return { id, at, on: await at.start(id) as Json }
  }
  const waitingOf = async (id: string) => (await mine('ap-sato')).waiting.find((w: Json) => w.recordId === id)
  /** What it made is told by its time: a turn as long as a real one. */
  const later = () => new Promise(resolve => setTimeout(resolve, 5))

  it.each(['preparing', 'guiding'])('%s: ended by its AI with nothing made, its person has it at once, with the AI\'s last words; the answer goes on once', async state => {
    const { id, at, on } = await answered(state)
    at.claims.turnEnded(on.conversationId, STUCK)
    expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'waits' })
    const q = await waitingOf(id)
    expect(q).toMatchObject({ to: null, question: '続きの回は終わりましたが、仕事が終わったかは確かめられませんでした。仕事のようすを確かめて、足りないことがあれば書いてください' })
    expect(q.soFar).toContain(STUCK)
    expect(q.soFar).toContain(ASKED.done)
    expect(await at.queued(id)).toBeUndefined()
    await http('ap-sato', 'POST', `/run-questions/${q.id}/answer-self`, { text: '20名です' })
    const next = await at.start(id) as Json
    for (const said of ['20名です', STUCK]) expect(next.message).toContain(said)
  })

  it('it made something: a step of the AI is not over and says so; a person\'s step run by itself is done', async () => {
    for (const [state, outcome] of [['preparing', 'waits'], ['guiding', 'done']] as const) {
      const { id, at, on } = await answered(state)
      await later()
      expect(JSON.parse(await on.use('records_create', task(id, '続きで作ったやること'))).error).toBeUndefined()
      at.claims.turnEnded(on.conversationId, '作りました')
      expect(await at.claims.settle(CO, id)).toMatchObject({ outcome })
      const q = await waitingOf(id)
      if (outcome === 'done') { expect(q).toBeUndefined(); continue }
      expect(q.question).toContain('続きは済ませましたが、仕事はまだ終わっていません')
      // Nothing is missing: its person moves the work on; the question goes with it, and what they still write starts nothing.
      const moved = await http('ap-sato', 'POST', `/records/item/${id}/actions/close`, { expectedVersion: 1 })
      expect(moved.status, JSON.stringify(moved.body)).toBe(200)
      expect(await waitingOf(id)).toBeUndefined()
      expect((await http('ap-sato', 'POST', `/run-questions/${q.id}/answer-self`, { text: '足りています' })).body.data).toMatchObject({ used: false })
      expect(await at.queued(id)).toBeUndefined()
      expect((await at.start(id)).claimed.claimed).toBe(false)
    }
  })

  it('taken back and started again by its person: ended by its AI, they have it at once too, and nothing says an answer came', async () => {
    const id = training()
    const at = await pc('ap-sato')
    const ai = await at.start(id) as Json
    await ai.asks(ASKED)
    await http('ap-sato', 'POST', `/run-questions/${(await waitingOf(id)).id}/take-back`)
    expect((await http('ap-sato', 'POST', `/ai-runs/${runOf(id).id}/retry`)).status).toBe(200)
    const on = await at.start(id) as Json
    at.claims.turnEnded(on.conversationId, STUCK)
    expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'waits' })
    const q = await waitingOf(id)
    expect(q).toMatchObject({ to: null, question: expect.stringContaining('続きの回は終わりましたが') })
    expect(q.soFar).toContain(STUCK)
    expect(q.question + q.soFar).not.toContain('答え')
    expect(await at.queued(id)).toBeUndefined()
  })

  it('cut off, or a turn nobody was asked before: tried again by itself, as ever', async () => {
    const { id, at, on } = await answered()
    at.claims.turnEnded(on.conversationId, null)
    expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'put-back' })
    expect([await waitingOf(id), runOf(id).state]).toEqual([undefined, 'retry_later'])
    const plain = training()
    const first = await pc('ap-sato')
    first.claims.turnEnded((await first.start(plain)).conversationId, STUCK)
    expect(await first.claims.settle(CO, plain)).toMatchObject({ outcome: 'put-back' })
    expect([await waitingOf(plain), runOf(plain).state]).toEqual([undefined, 'retry_later'])
  })

  it('no question left: it stops with its person all the same, and is not tried again', async () => {
    const { id, at, on } = await answered()
    let turn = on
    for (let i = 0; i < 2; i++) {
      at.claims.turnEnded(turn.conversationId, STUCK)
      expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'waits' })
      await http('ap-sato', 'POST', `/run-questions/${(await waitingOf(id)).id}/answer-self`, { text: '分かりません' })
      turn = await at.start(id) as Json
    }
    at.claims.turnEnded(turn.conversationId, STUCK)
    expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'put-back' })
    expect(await waitingOf(id)).toBeUndefined()
    expect((await http('ap-sato', 'GET', `/ai-runs/${runOf(id).id}`)).body.data.run).toMatchObject({ state: 'waiting_person', failure: { code: 'STUCK_AFTER_ANSWER' } })
    expect((await at.start(id)).claimed).toMatchObject({ claimed: false, reason: 'taken' })
  })

  it('the question\'s own answer lost: the run is read, and one question is what its person has', async () => {
    const { id, at, on } = await answered(undefined, (_m, p) => (p.endsWith('/question') ? 'after' : null))
    at.claims.turnEnded(on.conversationId, STUCK)
    expect(await at.claims.settle(CO, id)).toMatchObject({ outcome: 'waits' })
    expect((await mine('ap-sato')).waiting.filter((w: Json) => w.recordId === id)).toHaveLength(1)
  })
})
