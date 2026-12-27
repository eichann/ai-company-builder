/**
 * One fictional case from end to end without a window: a person starts a business step from its record, the app's own code
 * (electron/features/browser/for-record.ts over its real HTTP client) does the site work for that record and tells how it
 * ended, and the record goes on so that the next step is there to start. Real route, records, plugin shelf and ledger of site
 * writes; the site, the AI and the run's start (tests/unit/browser-frames.test.ts) are stood in for.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { Hono } from 'hono'
import { makeTempDir } from '../../../shared/testing/temp-dirs'
import type { BrowserFramesApi, BrowserLinesAnswer } from '../../../client/electron/features/browser/lines-api'
import type { BrowserWorkInput } from '../../../client/electron/features/browser/work'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 90_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(async (r: Request) => { const id = /user=([a-z-]+)/.exec(r.headers.get('cookie') ?? '')?.[1]; return id ? { id, email: `${id}@example.test`, name: id, image: null } : null }),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'onra-co', SKILL = 'course-entry', T0 = '2026-12-20T00:00:00.000Z'
const sato = { companyId: CO, userId: 'onra-sato', role: 'member' as const }
const owner = { companyId: CO, userId: 'onra-owner', role: 'owner' as const }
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
    browser_skills: [${SKILL}]
    on_result: { done: registered }
  guide:
    label: 案内を用意する
    for: { type: entry, state: registered }
    start: person
    procedure: { default: steps/guide.md }
    tools: [records]
`
const ENTRY = `---
label: 申し込み
version: 1
storage: server
fields:
  title: { label: 件名, kind: text, source: file }
  assignee: { label: 担当, kind: person, source: server }
states: [to_register, registered]
state_labels: { to_register: 申し込み前, registered: 登録ずみ }
initial: to_register
final: []
actions:
  registered: { label: 登録した, from: [to_register], to: registered, who: [assignee], ai_on_request: [assignee] }
---
# 申し込み
`
let db: Json, services: Json, companyData: Json, shelf: string, forRecordOf: Json, http: Json, outcomeOf: Json

beforeAll(async () => {
  shelf = makeTempDir('acb-onra-shelf-')
  const dir = join(shelf, 'sample-courses@0.1.0')
  mkdirSync(join(dir, 'types'), { recursive: true })
  mkdirSync(join(dir, 'steps'))
  writeFileSync(join(dir, 'plugin.yaml'), PLUGIN)
  writeFileSync(join(dir, 'types', 'entry.md'), ENTRY)
  for (const step of ['register', 'guide']) writeFileSync(join(dir, 'steps', `${step}.md`), '# 見本\n')
  process.env.PLUGINS_DIR = shelf
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  companyData = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db)
  await services.pluginShelf.load()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, T0, T0)
  ;(await import('../../src/adapters/sqlite/permission-store')).ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, T0, 'x')
  for (const m of [owner, sato]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${m.userId}`, m.userId, CO, m.role, T0, T0)
  for (const r of [await services.plugins.install(owner, 'sample-courses', { version: '0.1.0', keyId: null }), await services.plugins.setEnabled(owner, 'sample-courses', { enabled: true })]) expect(r.ok, JSON.stringify(r)).toBe(true)
  const app = new Hono()
  app.route('/api/companies/:companyId', (await import('../../src/routes/plugin-steps')).pluginStepsRoute)
  const { createBrowserLinesHttp } = await import('../../../client/electron/features/browser/lines-api')
  http = createBrowserLinesHttp({ baseUrl: () => 'https://acb.example.test', cookies: () => [`user=${sato.userId}`], fetch: ((url: string, init: RequestInit) => app.request(url, init)) as unknown as typeof fetch })
  forRecordOf = (await import('../../../client/electron/features/browser/for-record')).createForRecord
  pendingEnds = (await import('../../../client/electron/features/browser/pending-ends')).createPendingEnds({ setTimer: (fn: () => void) => again.push(fn), clearTimer: () => {} })
  outcomeOf = (await import('../../../client/shared/browser-work-outcome')).workOutcomeOf
})
afterAll(() => { delete process.env.PLUGINS_DIR; rmSync(shelf, { recursive: true, force: true }) })

let n = 0
/** The tries again, by hand. */
const again: Array<() => void> = []
let pendingEnds: Json
/** The record at its first step, and the consultation the person began from it. */
async function begun() {
  const made = services.recordEngine.create(sato, { kind: 'human' }, { type: 'entry', title: `架空商事 ${++n}`, fields: { assignee: sato.userId } })
  const id = made.value.record.id as string, conv = `conv-onra-${n}`
  expect((await services.pluginSteps.startPerson(sato, id, 'sample-courses', 'register')).ok).toBe(true)
  expect(services.pluginSteps.bindConsultation(sato, { conversationId: conv, recordId: id, pluginId: 'sample-courses', step: 'register' }).ok).toBe(true)
  return { id, conv, title: `架空商事 ${n}` }
}

/** What was sent, and what of it the site shows when read again. */
interface Shown { sent: Record<string, string>; after: Array<[string, string]>; /** What the procedure promised of it (`bind`). */ promised?: Record<string, string>; counts?: Counts }
/** What was decided to go this time (null: no card said it), and what the procedure allows at most. */
interface Counts { decided: Array<{ line: string; times: number }> | null; approved: Array<{ line: string; max: number }> }
const ADD = 'POST /entries', CHANGE = 'PUT /entries/{n}'
const ONE: Shown = { sent: { 会社名: '架空商事' }, after: [['会社名', '架空商事']] }
const TWO: Shown = { sent: { 会社名: '架空商事', 人数: '3' }, after: [['会社名', '架空商事'], ['人数', '3']] }
/** The app's site work asked for `record`: one entry, taken by the site and read back as `shown` (null: not read back). */
async function siteWork(conv: string, record: string | null, shown: Shown | null = ONE, api: Json = http): Promise<{ words: string; line: string | null }> {
  const frames = companyData.forCompany(CO).browserFrames
  const runId = `bf_${String(++n).padStart(32, '0')}`, at = new Date().toISOString(), expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  // As the server's start does it: marked only where the step it was asked for fits.
  const start = async (body: Parameters<BrowserFramesApi['frameStart']>[1]): Promise<BrowserLinesAnswer> => {
    const asked = 'forStep' in body ? body.forStep : undefined
    const mark = asked ? services.pluginSteps.siteWorkFor(sato, conv, asked.record, `.claude/skills/${SKILL}`) : null
    frames.insertRun({
      id: runId, userId: sato.userId, host: `s${n}.courses.example.test`, deviceId: null, conversationId: conv, source: 'skill', skill: `.claude/skills/${SKILL}`, declarationHash: 'sha256:x', files: '[]', approvalSeq: 1,
      planHash: 'sha256:p', approvalTokenHash: null, state: 'open', approval: 'pre_approved', approvedAt: at, endReason: null, createdAt: at, expiresAt, endedAt: null,
    }, [{ idx: 1, method: 'POST', path: '/entries', query: null, fields: '{}', max: 1, promise: null, confirm: null }])
    if (mark) frames.insertRunStep(runId, { recordId: mark.recordId, pluginId: mark.pluginId, step: mark.step, arrival: mark.arrival, list: null }, at)
    return { kind: 'ok', value: { runId, expiresAt, frames: [], ...(mark ? { forStep: { record: mark.recordId, title: mark.title } } : {}) } }
  }
  let line: string | null = null
  const work = forRecordOf({ api, pendingEnds, userId: () => sato.userId }).work(async (input: BrowserWorkInput) => {
    const body = { skill: SKILL, conversationId: conv }
    await (input.forRecord ? input.forRecord.start(body, start) : start(body))
    line = input.forRecord?.line().line ?? null
    frames.insertWrite(runId, { seq: 1, frameIdx: 1, state: 'permitted', permittedAt: at, permittedMonoMs: null, permittedBoot: null })
    frames.setWriteState(runId, 1, 'permitted', 'done', { settledAt: at })
    const written = { line: ADD, outcome: 'done', path: '/entries/1', write: 1 } as never
    input.forRecord?.ended(outcomeOf({
      writes: [written], ran: { kind: 'answer', answer: { do: 'done' } }, inDoubt: false, leftUnrecorded: false, landed: false, personButtons: [],
      reads: shown ? [{ pattern: '/entries/1', before: 'created', after: shown.after, sent: shown.sent, promised: shown.promised ?? null, from: 0 }] : [],
    }), shown?.counts ?? { decided: [{ line: ADD, times: 1 }], approved: [{ line: ADD, max: 1 }] })
    frames.setRunState(runId, 'open', 'ended', { endReason: 'finished', endedAt: new Date().toISOString() })
    return { words: '登録しました' }
  })
  const got = await work({ companyId: CO, conversationId: conv, record } as never)
  return { words: got.words, line }
}
const stateOf = (id: string) => companyData.forCompany(CO).records.states([id])[0].state

it.each([
  ['the one field sent', ONE], ['both fields sent', TWO], ['two of three sent, the third not shown', { ...TWO, sent: { ...TWO.sent, 備考: '午後から' } }],
  ['the one field its procedure promised, another sent not shown', { ...TWO, after: TWO.after.slice(0, 1), promised: { 会社名: '架空商事' } }],
  ['the procedure can change one too, and this time adds one', { ...ONE, counts: { decided: [{ line: ADD, times: 1 }], approved: [{ line: ADD, max: 1 }, { line: CHANGE, max: 1 }] } }],
  ['up to three may go, and one was decided', { ...ONE, counts: { decided: [{ line: ADD, times: 1 }], approved: [{ line: ADD, max: 3 }] } }],
  ['no card was pressed, and the AI is through', { ...ONE, counts: { decided: null, approved: [{ line: ADD, max: 3 }, { line: CHANGE, max: 1 }] } }],
] as Array<[string, Shown]>)('entered on the site and read back, %s: the record goes on, and its next step can be started', async (_what, shown) => {
  const { id, conv, title } = await begun()
  expect((await services.pluginSteps.startPerson(sato, id, 'sample-courses', 'guide')).ok, 'not before').toBe(false)
  const got = await siteWork(conv, id, shown)
  expect(got.line).toBe(`この作業は「${title}」のためです。`)
  expect(got.words).toContain('元の仕事が次へ進みました（操作「登録した」）')
  expect(stateOf(id)).toBe('registered')
  expect((await services.pluginSteps.startPerson(sato, id, 'sample-courses', 'guide')).ok).toBe(true)
})

it('the answer is lost once: told again, the server says that it moved, and moves nothing twice', async () => {
  const { id, conv } = await begun()
  const answers: BrowserLinesAnswer[] = []
  const lossy = { stepResult: async (...args: Json[]) => { answers.push(await http.stepResult(...args)); return answers.length === 1 ? { kind: 'no-answer' } : answers[answers.length - 1] } }
  expect((await siteWork(conv, id, ONE, lossy)).words).toContain('まだ分かりません')
  expect(stateOf(id)).toBe('registered')
  again.pop()!()
  await vi.waitFor(() => expect(pendingEnds.size()).toBe(0))
  expect(answers[1]).toEqual(answers[0])
  expect(answers[1]).toMatchObject({ value: { move: { action: '登録した', moved: true } } })
  expect(companyData.forCompany(CO).records.ledger(id).filter((e: Json) => e.action === 'registered')).toHaveLength(1)
})

it.each([
  ['not read back', null], ['one of the two fields sent is not shown', { ...TWO, after: TWO.after.slice(0, 1) }], ['one of them is shown otherwise', { ...TWO, after: [TWO.after[0], ['人数', '4']] }],
  ['three were decided on the card and one went', { ...ONE, counts: { decided: [{ line: ADD, times: 3 }], approved: [{ line: ADD, max: 3 }] } }], ['the change decided with it never came', { ...ONE, counts: { decided: [{ line: ADD, times: 1 }, { line: CHANGE, times: 1 }], approved: [{ line: ADD, max: 1 }, { line: CHANGE, max: 1 }] } }], ['one its procedure promised is not shown', { ...TWO, after: TWO.after.slice(0, 1), promised: TWO.sent }], ['one sent beside the promised is shown otherwise', { ...TWO, after: [TWO.after[0], ['人数', '4']], promised: { 会社名: '架空商事' } }],
] as Array<[string, Shown | null]>)('entered, but %s: the record waits for the person, and the AI is told so', async (_what, shown) => {
  const { id, conv } = await begun()
  expect((await siteWork(conv, id, shown)).words).toContain('元の仕事は、まだ次へ進んでいません')
  expect(stateOf(id)).toBe('to_register')
})

it('work for another thing in the same consultation moves no record', async () => {
  const { id, conv } = await begun()
  const other = await begun()
  expect(await siteWork(conv, null)).toEqual({ words: '登録しました', line: null })
  expect((await siteWork(conv, other.id)).words).toContain('元の仕事は、まだ次へ進んでいません')
  expect([stateOf(id), stateOf(other.id)]).toEqual(['to_register', 'to_register'])
})
