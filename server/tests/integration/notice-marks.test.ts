/**
 * Whether a question, an approval request or a set ready to press may wait for the day's next gathering of Mac
 * notifications (services/notice-marks.ts): the server looks at the due of the work they hold up, and says that alone.
 *
 * Decisions guarded here (each fails when its guard is taken away):
 * - who it waits for gets the mark though they cannot read that work, and nothing else of it — no due, name, reason or id;
 * - "no" is one answer: a far due, none, a work over or gone, a due of what is no work, nothing held up;
 * - an app that does not know the mark gets the answer it always got, and the AI's look-up gets no mark.
 */
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { ensureCoreTypes } from '../../src/services/record-index'
import { insertRun } from '../helpers/run-move'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn(async (r: Request) => { const id = r.headers.get('x-test-user'); return id ? { id, email: `${id}@example.test`, name: id, image: null } : null }),
  getUsersByIds: vi.fn((ids: string[]) => new Map(ids.map(id => [id, { id, email: `${id}@example.test`, name: id, image: null }]))),
  auth: { handler: vi.fn(), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'nm-co'
const ITO = 'nm-ito', MORI = 'nm-mori'
/** Monday 2026-12-21, 13:20 in the company: the next gathering is 16:00. */
const NOW = '2026-12-21T04:20:00.000Z'
const NEAR = '2026-12-21T15:00'
const SECRET = '極秘の買収の準備'

let services: Json, db: Json, handle: Json, app: Json
let n = 0

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) })
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {})
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  db = dbModule.db
  services = (await import('../../src/composition')).services
  app = (await import('../../src/app')).app
  handle = (await import('../../src/adapters/sqlite/company-data')).sqliteCompanyData(db).forCompany(CO)
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, ITO, NOW, NOW)
  ensureCompanyScope(db, CO)
  db.prepare('INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)').run(CO, NOW, 'x')
  for (const u of [ITO, MORI]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${u}`, u, CO, u === ITO ? 'owner' : 'member', NOW, NOW)
  ensureCoreTypes(handle.records, NOW)
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { vi.setSystemTime(new Date(NOW)) })

function record(type: string, title: string, state: string, fields: Json, members: string[] | null = null): string {
  const id = `${type}-nm${String(++n).padStart(8, '0')}`
  const typeVersion = db.prepare('SELECT MAX(version) AS v FROM record_types WHERE company_id = ? AND name = ?').get(CO, type).v
  handle.records.upsert({ id, type, typeVersion, scopeId: null, path: null, folder: null, personalOwner: null, members, title, summary: '', createdAt: NOW, updatedAt: NOW, removedAt: null })
  if (members) handle.records.addMembers(id, members, members[0], NOW)
  handle.records.writeState({ recordId: id, state, fields: JSON.stringify(fields), version: 1, updatedAt: NOW }, 0)
  return id
}
/** 伊藤さん's own work: nobody else reads it. */
const work = (due: string | null, state = 'in_progress') => record('task', SECRET, state, { assignee: ITO, due }, [ITO])
const run = (recordId: string): string => {
  const id = `nm-run-${++n}`
  insertRun(handle.aiRuns, { id, subject: { kind: 'record', id: recordId }, step: 'sample__look', userId: ITO, deviceId: 'device-nm-0001', claimExpiresAt: null, conversationId: null, pluginVersion: null, stepsVersion: null, procedure: null, state: 'done', createdAt: NOW, updatedAt: NOW } as Json)
  return id
}
/** An approval request with 森さん: about `about`, or made by the AI at work on `madeOn`. */
function request(about: string | null, madeOn: string | null = null, canonical: string | null = null): string {
  const id = record('approval', '見積の確認', 'pending', { assignee: MORI, next_actor: MORI, requested_by: ITO, operation: 'sample.send', approver_rule: 'admin' })
  handle.fixedPayloads.insert({ ownerKind: 'approval', ownerId: id, version: 1, canonical: canonical ?? JSON.stringify({ record: about === null ? null : { id: about, version: 1 } }), hash: `sha256:${'0'.repeat(64)}`, createdAt: NOW })
  handle.records.appendLedger({ recordId: id, version: 1, action: 'create', fromState: null, toState: 'pending', actorId: ITO, actorKind: 'ai', actorSource: 'claude', at: NOW, note: '', changes: [], attachments: [], decision: null, isDecision: false, typeVersion: null, reversesVersion: null, proposedBy: null, conversationId: null, runId: madeOn === null ? null : run(madeOn) })
  return id
}
/** A question of 伊藤さん's AI, with 森さん. */
function question(recordId: string): string {
  const k = ++n
  const id = `nm-question-${k}`
  handle.runWaits.insert({ id: `nm-wait-${k}`, recordId, runId: run(recordId), generation: 1, userId: ITO, state: 'waiting', soFar: null, createdAt: NOW, endedAt: null })
  handle.runQuestions.propose({ id, waitId: `nm-wait-${k}`, askedBy: ITO, asked: { member: MORI }, question: 'ご都合はいかがですか？', createdAt: NOW })
  handle.runQuestions.move(id, 'proposed', 'open', { pressedBy: ITO, sentAt: NOW })
  handle.notifications.insert([{ id: `nm-notice-${k}`, userId: MORI, kind: 'run_question', recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: 'ai', dedupeKey: `run_question:${id}:open`, createdAt: NOW, readAt: null }])
  return id
}
const get = async (path: string, user = MORI) => (await app.request(`/api/companies/${CO}${path}`, { headers: { 'x-test-user': user } })).json() as Promise<Json>
const turnOf = async (id: string) => (await get('/records/my-turn')).data.records.find((r: Json) => r.id === id)
const noticeOf = async (id: string) => (await get('/me/notifications')).data.items.find((i: Json) => i.questionId === id)

it('tells whom it waits for only that it cannot wait, never what of', async () => {
  const id = work(NEAR)
  const [asked, about, made] = [question(id), request(id), request(null, id)]
  const answers = [await noticeOf(asked), await turnOf(about), await turnOf(made)]
  expect(answers.map(a => a?.tellNow)).toEqual([true, true, true])
  // The whole of both answers: neither the work's id, name nor due, nor a word on why.
  expect((await get(`/records/item/${id}`)).data).toBeUndefined()
  for (const text of [await get('/records/my-turn'), await get('/me/notifications')].map(a => JSON.stringify(a))) {
    for (const no of [SECRET, id, NEAR, '15:00', '急ぎ', '期限']) expect(text).not.toContain(no)
  }
})

it('says no in one way: far, without a due, over, gone, no work, nothing held up, unreadable content', async () => {
  const gone = work(NEAR)
  db.prepare('UPDATE records SET removed_at = ? WHERE company_id = ? AND id = ?').run(NOW, CO, gone)
  const held = [work('2026-12-25'), work(null), work(NEAR, 'done'), gone, record('meeting', SECRET, 'received', { due: NEAR }, [ITO]), 'task-nm99999999']
  const ids = [...held.map(h => request(h)), request(null), request(null, null, '{')]
  for (const id of ids) expect((await turnOf(id))?.tellNow, id).toBe(false)
  const q = question(held[0])
  expect((await noticeOf(q)).tellNow).toBe(false)
  // One near work of two is enough.
  expect((await turnOf(request(held[0], work(NEAR)))).tellNow).toBe(true)
})

it('is worked out at every read: it turns only as a gathering passes or the due is moved', async () => {
  const id = work('2026-12-21') // 18:00: 16:00 is just in time
  const asked = question(id)
  const at = async (time: string) => { vi.setSystemTime(new Date(`2026-12-21T${time}:00+09:00`)); return (await noticeOf(asked)).tellNow }
  expect([await at('13:20'), await at('15:59'), await at('16:00')]).toEqual([false, false, true])
  handle.records.writeState({ recordId: id, state: 'in_progress', fields: JSON.stringify({ assignee: ITO, due: '2026-12-28' }), version: 2, updatedAt: NOW }, 1)
  expect(await at('16:05')).toBe(false)
})

it('marks a set by the record it was prepared on', async () => {
  const near = work(NEAR), far = work(null)
  const own = [near, far].map(h => record('approval', '見積の確認', 'pending', { assignee: ITO, next_actor: ITO, requested_by: ITO, operation: 'sample.send', approver_rule: 'admin' }) + `|${h}`)
  vi.spyOn(services.preparedPress, 'pendingSets').mockResolvedValue(own.map((o, i) => ({ runId: `nm-set-${i}`, recordId: o.split('|')[1], itemIds: [o.split('|')[0]], at: NOW })))
  const { items } = (await get('/me/decide?sets=rows', ITO)).data
  expect(own.map(o => items.find((i: Json) => i.recordId === o.split('|')[0])?.set)).toMatchObject([{ key: 'set:nm-set-0', tellNow: true }, { key: 'set:nm-set-1', tellNow: false }])
})

it('adds one field and changes nothing else: an app without it reads what it always read, and the AI gets none', async () => {
  const id = request(work(NEAR))
  const member = { companyId: CO, userId: MORI, role: 'member' }
  const plain = services.records.myTurn(member).value
  expect(plain.records.find((r: Json) => r.id === id)).not.toHaveProperty('tellNow')
  const { data } = await get('/records/my-turn')
  expect({ ...data, records: data.records.map((r: Json) => ({ ...r, tellNow: undefined })) }).toEqual(JSON.parse(JSON.stringify(plain)))
  // Only what has no due of its own is marked.
  expect((await get('/records/my-turn', ITO)).data.records.filter((r: Json) => 'tellNow' in r && r.type !== 'approval')).toEqual([])
})
