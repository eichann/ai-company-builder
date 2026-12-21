/**
 * Integration Test: execution runs of 「AI の番」 (stage 2 S10b,
 * `.claude/rules/records.md` "Execution runs"): the server stores and checks
 * who runs a record's AI step; the AI runs on the member's PC.
 *
 * Guards (each mutation-checked):
 * - two app instances claiming the same step at once → exactly one claim;
 * - after a re-claim, every call with the older generation's token is refused
 *   and writes nothing (fencing), and its renewal is refused;
 * - the same idempotency key twice → one effect (the second answers what the
 *   first made); a run-bound create without a key is refused; a key is never
 *   reused for another request;
 * - an outside result that is unknown (a lost answer, or still in flight when
 *   the claim was taken over) blocks resuming until a person reconciles it,
 *   and the key is not run again; while one is, no other key of the run starts;
 * - the fence is asked again at the write (a lease run out, another generation, a stop pressed
 *   while the request awaited): nothing written, the key freed; an expired step cannot write
 *   beside another step's live claim, and its renew is refused;
 * - each failure class goes to its own place; none goes back to 「AI の番」
 *   without a person (temporary: only after its wait);
 * - the ledger says who caused a change: a person, their AI in a
 *   consultation, an automated run;
 * - an automated run's entries say which procedure it used (the step, the app
 *   build that claimed, the plugins on then — read by the server), copied when
 *   written: a later re-claim under a newer app or plugin never changes an
 *   earlier entry; a person's and a consultation's entries carry none;
 * - another member's or another company's run is a missing one.
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'

const currentUser = vi.hoisted(() => ({ id: null as string | null }))
vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true } : null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

import { Hono } from 'hono'
import { db, initDatabase } from '../../src/db'
import { recordsRoute } from '../../src/routes/records'
import { recordsAiRoute } from '../../src/routes/records-ai'
import { aiRunsRoute } from '../../src/routes/ai-runs'
import { services } from '../../src/composition'
import { storedWriteOutcome, WriteEffect } from '../../shared/core/send-outcome'

const app = new Hono()
app.route('/api/companies/:companyId', recordsRoute)
app.route('/api/companies/:companyId', aiRunsRoute)
app.route('/api/records-ai', recordsAiRoute)

const CO = 'run-co'
const OTHER = 'run-other'
const ts = () => new Date().toISOString()
const MINUTE = 60_000
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

async function call(opts: { user?: string | null; token?: string; key?: string; method: string; path: string; body?: unknown; headers?: Record<string, string> }) {
  currentUser.id = opts.user ?? null
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...opts.headers }
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`
  if (opts.key) headers['Idempotency-Key'] = opts.key
  const res = await app.request(opts.path, { method: opts.method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const session = (user: string, method: string, path: string, body?: unknown, company = CO) => call({ user, method, path: `/api/companies/${company}${path}`, body })
const ai = (token: string, method: string, path: string, body?: unknown, key?: string) => call({ token, key, method, path: `/api/records-ai${path}`, body })

const claim = (user: string, recordId: string, deviceId: string, conversationId = `conv-${deviceId}`) =>
  session(user, 'POST', '/ai-run-claims', { recordId, step: 'task-prep', deviceId, conversationId, stepsVersion: 'steps-1' })

async function runToken(user: string, run: { id: string; generation: number; conversationId: string }) {
  const r = await session(user, 'POST', '/me/record-tokens', { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: run.generation } })
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.token as string
}

/** A task in `preparing` (the AI's turn) assigned to bob. */
async function preparingTask(title: string, company = CO): Promise<string> {
  const r = await session('u-bob', 'POST', '/records/item', { type: 'task', title, state: 'preparing', fields: { assignee: 'u-bob' } }, company)
  if (r.status !== 201) throw new Error(JSON.stringify(r.body))
  return r.body.data.record.id
}
const ledger = async (id: string) => (await session('u-bob', 'GET', `/records/item/${id}/history`)).body.data.entries as Json[]
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

beforeAll(async () => {
  initDatabase()
  for (const co of [CO, OTHER]) {
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, 'u-owner', ts(), ts())
    for (const [user, role] of [['u-owner', 'owner'], ['u-bob', 'member'], ['u-carol', 'member']]) {
      db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${co}-${user}`, user, co, role, ts(), ts())
    }
    const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
    ensureCompanyScope(db, co)
    currentUser.id = 'u-owner'
    await app.request(`/api/companies/${co}/records/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
    await services.records.refreshIndex({ companyId: co, userId: 'u-owner', role: 'owner' })
  }
  vi.useFakeTimers({ toFake: ['Date'] })
})

afterEach(() => { later(0) })

describe('claiming a record’s AI step', () => {
  it('two app instances at once → exactly one claim; the other is told someone is running it', async () => {
    const id = await preparingTask('見積の下ごしらえ')
    const answers = await Promise.all([claim('u-bob', id, 'device-aaaa'), claim('u-bob', id, 'device-bbbb')])
    expect(answers.map(a => a.status).sort()).toEqual([201, 409])
    expect(answers.find(a => a.status === 409)!.body.code).toBe('RUN_CLAIMED')
    expect(answers.find(a => a.status === 201)!.body.data.run).toMatchObject({ state: 'running', generation: 1, stepsVersion: 'steps-1' })
    expect((db.prepare('SELECT COUNT(*) AS n FROM ai_runs WHERE company_id = ? AND record_id = ?').get(CO, id) as { n: number }).n).toBe(1)
  })

  it('only a record in the member’s 「AI の番」: someone else’s or one not in the AI’s turn cannot be claimed', async () => {
    const id = await preparingTask('段取りを考える')
    expect(await claim('u-carol', id, 'device-cccc')).toMatchObject({ status: 409, body: { code: 'NOT_AI_TURN' } })
    const todo = await session('u-bob', 'POST', '/records/item', { type: 'task', title: '人の番', fields: { assignee: 'u-bob' } })
    expect(await claim('u-bob', todo.body.data.record.id, 'device-aaaa')).toMatchObject({ status: 409, body: { code: 'NOT_AI_TURN' } })
  })
})

describe('a run whose record its member no longer reads (security review 2026-12-13 #11)', () => {
  it('is in neither the list nor the detail: no record, consultation or operation target is answered', async () => {
    const id = await preparingTask('読めなくなる下ごしらえ')
    const made = await claim('u-bob', id, 'device-hide')
    expect(made.status).toBe(201)
    const runId = made.body.data.run.id as string
    expect((await session('u-bob', 'GET', '/ai-runs')).body.data.runs.map((r: Json) => r.id)).toContain(runId)
    expect((await session('u-bob', 'GET', `/ai-runs/${runId}`)).status).toBe(200)
    // The task becomes someone else's own (持ち主だけ): bob reads it no more.
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('u-carol', CO, id)
    try {
      const list = await session('u-bob', 'GET', '/ai-runs')
      expect(list.status).toBe(200)
      expect(JSON.stringify(list.body)).not.toContain(runId)
      expect(JSON.stringify(list.body)).not.toContain(id)
      const missing = await session('u-bob', 'GET', '/ai-runs/run-does-not-exist')
      expect(await session('u-bob', 'GET', `/ai-runs/${runId}`)).toEqual(missing)
      // Every other route of theirs too answers the missing run (Codex round 1 on #1203): nothing of it comes back.
      const gen = made.body.data.run.generation
      for (const [path, body] of [
        ['renew', { generation: gen }], ['finish', { generation: gen, outcome: 'done' }], ['retry', undefined], ['operations/k1/reconcile', { done: true }],
      ] as const) {
        const none = await session('u-bob', 'POST', `/ai-runs/run-does-not-exist/${path}`, body)
        const r = await session('u-bob', 'POST', `/ai-runs/${runId}/${path}`, body)
        expect(r, path).toEqual(none)
        expect(JSON.stringify(r.body)).not.toContain(id)
      }
      const bind = await session('u-bob', 'POST', '/me/record-tokens', { conversationId: made.body.data.run.conversationId, agent: 'claude-code', scope: 'act', run: { id: runId, generation: gen } })
      expect(bind).toMatchObject({ status: 404, body: { code: 'RUN_NOT_FOUND' } })
    } finally {
      db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, id)
    }
  })
})

describe('an operation\'s target its member no longer reads (security review 2026-12-13 #11)', () => {
  it('the run is shown, the operation\'s ref to that record is not (list and detail)', async () => {
    const id = await preparingTask('参照を隠す下ごしらえ')
    const run = (await claim('u-bob', id, 'device-refs')).body.data.run
    const token = await runToken('u-bob', run)
    const made = await ai(token, 'POST', '/item', { type: 'task', title: '先方に確認する', fields: { assignee: 'u-bob' } }, 'make-ref-1')
    expect(made.status).toBe(201)
    const target = made.body.data.record.id as string
    const opOf = async () => {
      const detail = (await session('u-bob', 'GET', `/ai-runs/${run.id}`)).body.data.run
      const listed = (await session('u-bob', 'GET', '/ai-runs')).body.data.runs.find((r: Json) => r.id === run.id)
      return [detail.operations.find((o: Json) => o.key === 'make-ref-1'), listed.operations.find((o: Json) => o.key === 'make-ref-1')]
    }
    for (const op of await opOf()) expect(op.ref).toEqual({ kind: 'record', id: target })
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('u-carol', CO, target)
    try {
      for (const op of await opOf()) expect(op).toMatchObject({ key: 'make-ref-1', state: 'done', ref: null })
      // The run's own answers to its member hide it too (renew answers the run's view).
      const renewed = await session('u-bob', 'POST', `/ai-runs/${run.id}/renew`, { generation: run.generation })
      expect(renewed.status).toBe(200)
      expect(renewed.body.data.run.operations.find((o: Json) => o.key === 'make-ref-1').ref).toBeNull()
      expect(JSON.stringify((await session('u-bob', 'GET', `/ai-runs/${run.id}`)).body)).not.toContain(target)
    } finally {
      db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, target)
    }
  })
})

describe('one run per record', () => {
  it('a live claim of one step refuses another step of the same record, naming neither; once that claim expired, the other step may run', async () => {
    const id = await preparingTask('ひとつの記録に二つの手順')
    expect((await claim('u-bob', id, 'device-aaaa')).status).toBe(201)
    const core = (deviceId: string) => session('u-bob', 'POST', '/ai-run-claims', { recordId: id, step: 'task-other', deviceId, conversationId: `conv-${deviceId}` })
    // The same PC or another: refused while the first claim lives (a plugin's step goes through the same check).
    for (const answer of [await core('device-aaaa'), await core('device-bbbb')]) {
      expect(answer).toMatchObject({ status: 409, body: { code: 'RUN_CLAIMED' } })
      expect(answer.body).not.toHaveProperty('run')
      expect(JSON.stringify(answer.body)).not.toContain('task-prep')
    }
    expect((db.prepare('SELECT COUNT(*) AS n FROM ai_runs WHERE company_id = ? AND record_id = ?').get(CO, id) as { n: number }).n).toBe(1)
    later(6 * MINUTE)
    expect((await core('device-bbbb')).status).toBe(201)
  })
})

describe('a task whose wait is over (the PC\'s task-wait-over step)', () => {
  it('only a task the clock put in 準備中 is listed as such and claimable by that step; one a consultation made in 準備中 is not', async () => {
    const made = await preparingTask('相談で作った下ごしらえ')
    const t = await session('u-bob', 'POST', '/records/item', { type: 'task', title: '見積の返事', fields: { assignee: 'u-bob' } })
    const id = t.body.data.record.id as string
    // Task version 12: the 見込み goes with the wait (one action).
    expect((await session('u-bob', 'POST', `/records/item/${id}/actions/wait`, { expectedVersion: 1, args: { waiting_on: '先方の見積', wait_until: '2020-01-06' } })).status).toBe(200)
    // 自動で進める is on by default: the clock moves it to the AI's turn.
    await services.serverClock.runOnce()
    const list = (await session('u-bob', 'GET', '/records/ai-turn')).body.data.records as Json[]
    expect(list.find(r => r.id === id)).toMatchObject({ state: 'preparing', waitOver: true })
    expect(list.find(r => r.id === made)).not.toHaveProperty('waitOver')

    const wait = (recordId: string, deviceId: string) => session('u-bob', 'POST', '/ai-run-claims', { recordId, step: 'task-wait-over', deviceId, conversationId: `conv-${deviceId}` })
    expect(await wait(made, 'device-wwww')).toMatchObject({ status: 409, body: { code: 'NOT_AI_TURN' } })
    expect((await wait(id, 'device-wwww')).status).toBe(201)
  })
})

describe('fencing: a re-claim refuses the older generation', () => {
  it('after the claim expired and another PC took it over, the first PC’s token reaches nothing and writes nothing', async () => {
    const id = await preparingTask('お礼状の下ごしらえ')
    const a = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const tokenA = await runToken('u-bob', a)
    expect((await ai(tokenA, 'GET', `/item/${id}`)).status).toBe(200)
    // Still claimed: B cannot take it.
    expect(await claim('u-bob', id, 'device-bbbb')).toMatchObject({ status: 409, body: { code: 'RUN_CLAIMED' } })

    later(6 * MINUTE)
    const b = await claim('u-bob', id, 'device-bbbb')
    expect(b).toMatchObject({ status: 200, body: { data: { run: { generation: 2, deviceId: 'device-bbbb' } } } })
    const before = await ledger(id)
    expect(await ai(tokenA, 'POST', `/item/${id}/actions/hand_over`, { expectedVersion: 1, note: '情報が足りない' })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await ai(tokenA, 'GET', `/item/${id}`)).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await ledger(id)).toEqual(before)
    expect(await session('u-bob', 'POST', `/ai-runs/${a.id}/renew`, { generation: 1 })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await session('u-bob', 'POST', `/ai-runs/${a.id}/finish`, { generation: 1, outcome: 'done' })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    // An old generation cannot even get a new token.
    expect((await session('u-bob', 'POST', '/me/record-tokens', { conversationId: a.conversationId, agent: 'claude-code', scope: 'act', run: { id: a.id, generation: 1 } })).body.code).toBe('RUN_SUPERSEDED')

    // The new holder works, and its change is in the ledger as an automated run's.
    const tokenB = await runToken('u-bob', b.body.data.run)
    expect((await ai(tokenB, 'POST', `/item/${id}/actions/hand_over`, { expectedVersion: 1, note: '期限が近い' })).status).toBe(200)
    expect((await ledger(id)).at(-1)).toMatchObject({ action: 'hand_over', actorKind: 'ai', runId: a.id, cause: 'run' })
  })

  it('the ledger tells a person’s click, their AI in a consultation and an automated run apart', async () => {
    const id = await preparingTask('提案の下ごしらえ')
    const consult = await session('u-bob', 'POST', '/me/record-tokens', { conversationId: 'consult-1', agent: 'claude-code', scope: 'act' })
    expect((await ai(consult.body.data.token, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['急ぎ'] } })).status).toBe(200)
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    expect((await ai(await runToken('u-bob', run), 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 2, args: { tags: ['見積'] } })).status).toBe(200)
    expect((await session('u-bob', 'POST', `/records/item/${id}/actions/take_over`, { expectedVersion: 3 })).status).toBe(200)
    expect((await ledger(id)).map(e => [e.action, e.cause])).toEqual([['create', 'person'], ['set_tags', 'ai'], ['set_tags', 'run'], ['take_over', 'person']])
  })
})

describe('which procedure an automated run used', () => {
  const plugin = (version: string, enabled = true) => db.prepare(`
    INSERT INTO plugin_installs (company_id, plugin_id, version, fingerprint, service, connection_id, account_id, enabled, managed_since, key_id, mapping_version, updated_at, updated_by)
    VALUES (?, 'corporate-sales', ?, 'fp', 'hubspot', 'conn-1', NULL, ?, NULL, NULL, 1, ?, 'u-owner')
    ON CONFLICT(company_id, plugin_id) DO UPDATE SET version = excluded.version, enabled = excluded.enabled`).run(CO, version, enabled ? 1 : 0, ts())
  const claimAs = (app: string, recordId: string, deviceId: string) => call({
    user: 'u-bob', method: 'POST', path: `/api/companies/${CO}/ai-run-claims`, headers: { 'X-ACB-Client-Version': app },
    body: { recordId, step: 'task-prep', deviceId, conversationId: `conv-${deviceId}` },
  })

  it('each entry names the step, the app build and the plugins of its claim; a re-claim never rewrites earlier entries', async () => {
    plugin('0.3.0')
    const id = await preparingTask('見積の下ごしらえ（手順）')
    const consult = await session('u-bob', 'POST', '/me/record-tokens', { conversationId: 'consult-proc', agent: 'claude-code', scope: 'act' })
    expect((await ai(consult.body.data.token, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['相談'] } })).status).toBe(200)

    const a = (await claimAs('0.0.1+abc1234.20261101120000', id, 'device-pppp')).body.data.run
    expect(a.procedure).toEqual({ step: 'task-prep', app: '0.0.1+abc1234.20261101120000', plugins: [{ id: 'corporate-sales', version: '0.3.0' }] })
    expect((await ai(await runToken('u-bob', a), 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 2, args: { tags: ['見積'] } })).status).toBe(200)

    // The plugin is updated, the claim expires, a newer app takes it over.
    plugin('0.4.0')
    later(6 * MINUTE)
    const b = (await claimAs('0.0.2+def5678.20261102120000', id, 'device-qqqq')).body.data.run
    expect((await ai(await runToken('u-bob', b), 'POST', `/item/${id}/actions/hand_over`, { expectedVersion: 3, note: '情報が足りない' })).status).toBe(200)

    const entries = await ledger(id)
    expect(entries.map(e => [e.action, e.cause, e.procedure ?? null])).toEqual([
      ['create', 'person', null],
      ['set_tags', 'ai', null],
      ['set_tags', 'run', { step: 'task-prep', app: '0.0.1+abc1234.20261101120000', plugins: [{ id: 'corporate-sales', version: '0.3.0' }] }],
      ['hand_over', 'run', { step: 'task-prep', app: '0.0.2+def5678.20261102120000', plugins: [{ id: 'corporate-sales', version: '0.4.0' }] }],
    ])
  })

  it('a plugin turned off is not part of it; an app build that does not parse is not kept', async () => {
    plugin('0.4.0', false)
    const id = await preparingTask('お礼状（手順）')
    const run = (await claimAs('not a version; DROP', id, 'device-rrrr')).body.data.run
    expect(run.procedure).toEqual({ step: 'task-prep', app: null, plugins: [] })
  })
})

describe('idempotency keys on outside operations within a run', () => {
  it('the same key twice → one effect; no key → refused; a key is never reused for another request', async () => {
    const id = await preparingTask('下書きの準備')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const token = await runToken('u-bob', run)
    const body = { type: 'task', title: '先方に資料を送る', fields: { assignee: 'u-bob' } }
    const count = () => (db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND type = 'task' AND created_at IS NOT NULL").get(CO) as { n: number }).n
    const n0 = count()
    expect(await ai(token, 'POST', '/item', body)).toMatchObject({ status: 400, body: { code: 'OPERATION_KEY_REQUIRED' } })
    const first = await ai(token, 'POST', '/item', body, 'create-followup-1')
    expect(first.status).toBe(201)
    const again = await ai(token, 'POST', '/item', body, 'create-followup-1')
    expect(again).toMatchObject({ status: 200, body: { data: { replayed: true, operationKey: 'create-followup-1', ref: { kind: 'record', id: first.body.data.record.id } } } })
    expect(count()).toBe(n0 + 1)
    expect(await ai(token, 'POST', '/item', { ...body, title: '別の用件' }, 'create-followup-1')).toMatchObject({ status: 409, body: { code: 'OPERATION_KEY_REUSED' } })
    // Second authorization review #4: a replay is answered for the reader as they are now. Once what it made is no longer
    // theirs to read, the replay is the ordinary missing-record answer — never the stored id — and changes nothing.
    db.prepare('UPDATE records SET personal_owner = ? WHERE company_id = ? AND id = ?').run('u-owner', CO, first.body.data.record.id)
    const hidden = await ai(token, 'POST', '/item', body, 'create-followup-1')
    expect(hidden).toMatchObject({ status: 404, body: { code: 'RECORD_NOT_FOUND' } })
    expect(JSON.stringify(hidden.body)).not.toContain(first.body.data.record.id)
    expect(count()).toBe(n0 + 1)
    db.prepare('UPDATE records SET personal_owner = NULL WHERE company_id = ? AND id = ?').run(CO, first.body.data.record.id)
    // The token revoked after the guard read it (while the body was read): the replay is not answered from the guard's read.
    const auth = services.recordAiTokens.authenticate.bind(services.recordAiTokens)
    let seen = 0
    const spy = vi.spyOn(services.recordAiTokens, 'authenticate').mockImplementation((header) => {
      const r = auth(header)
      if (++seen === 1) db.prepare('UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND run_id = ?').run(ts(), CO, run.id)
      return r
    })
    try {
      const revoked = await ai(token, 'POST', '/item', body, 'create-followup-1')
      expect(revoked.status).toBe(401)
      expect(JSON.stringify(revoked.body)).not.toContain(first.body.data.record.id)
    } finally {
      spy.mockRestore()
      db.prepare('UPDATE record_ai_tokens SET revoked_at = NULL WHERE company_id = ? AND run_id = ?').run(CO, run.id)
    }
    // The run's route grant taken away after the guard asked it (a job's hard deadline, its step moved on): asked again
    // before the key is used (authorization review follow-up) — the replay is not answered, nothing new is made.
    const granted = services.aiRuns.routeRefusal.bind(services.aiRuns)
    let asked = 0
    const grant = vi.spyOn(services.aiRuns, 'routeRefusal').mockImplementation((...a: Parameters<typeof granted>) => {
      const r = granted(...a)
      return ++asked === 1 ? r : { ok: false, kind: 'forbidden', body: { error: 'x', code: 'NOT_IN_STEP' } }
    })
    try {
      const outOfGrant = await ai(token, 'POST', '/item', body, 'create-followup-1')
      expect(outOfGrant).toMatchObject({ status: 403, body: { code: 'NOT_IN_STEP' } })
      expect(JSON.stringify(outOfGrant.body)).not.toContain(first.body.data.record.id)
      expect(asked).toBe(2)
    } finally {
      grant.mockRestore()
    }
    expect(count()).toBe(n0 + 1)
    // A refused request had no effect: its key may be used again.
    expect((await ai(token, 'POST', '/item', { type: 'nope', title: 'x' }, 'create-2')).status).toBe(400)
    expect((await ai(token, 'POST', '/item', body, 'create-2')).status).toBe(201)
    expect(count()).toBe(n0 + 2)
  })
})

describe('a consultation\'s token read again before it writes (Codex follow-up round 1)', () => {
  async function consultationToken(user: string) {
    const r = await session(user, 'POST', '/me/record-tokens', { conversationId: 'conv-consult', agent: 'claude-code', scope: 'act' })
    if (r.status !== 201) throw new Error(JSON.stringify(r.body))
    return r.body.data.token as string
  }
  const count = (title: string) => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND title = ?').get(CO, title) as { n: number }).n
  const revokeAll = () => db.prepare("UPDATE record_ai_tokens SET revoked_at = ? WHERE company_id = ? AND conversation_id = 'conv-consult'").run(ts(), CO)

  it('revoked after the guard read it (while the body was read): nothing is made', async () => {
    const token = await consultationToken('u-bob')
    const auth = services.recordAiTokens.authenticate.bind(services.recordAiTokens)
    let seen = 0
    const spy = vi.spyOn(services.recordAiTokens, 'authenticate').mockImplementation((header) => {
      const r = auth(header)
      if (++seen === 1) revokeAll()
      return r
    })
    try {
      const r = await ai(token, 'POST', '/item', { type: 'task', title: '取り消された後の相談', fields: { assignee: 'u-bob' } })
      expect(r.status).toBe(401)
      expect(count('取り消された後の相談')).toBe(0)
    } finally { spy.mockRestore() }
  })

  it('revoked after the guard read it, while the body was read: a query, an action, an undo and a file link answer 401 and change nothing (follow-up round 3)', async () => {
    const id = await preparingTask('本文の読み込み中に取り消し')
    const auth = services.recordAiTokens.authenticate.bind(services.recordAiTokens)
    const revokedMeanwhile = async (method: string, path: string, body: unknown) => {
      const token = await consultationToken('u-bob')
      let seen = 0
      const spy = vi.spyOn(services.recordAiTokens, 'authenticate').mockImplementation((header) => {
        const r = auth(header)
        if (++seen === 1) revokeAll()
        return r
      })
      try { return await ai(token, method, path, body) } finally { spy.mockRestore() }
    }
    const version = () => (db.prepare('SELECT version FROM record_state WHERE company_id = ? AND record_id = ?').get(CO, id) as { version: number }).version
    const v = version()
    const query = await revokedMeanwhile('POST', '/query', { type: 'task' })
    expect(query.status).toBe(401)
    expect(JSON.stringify(query.body)).not.toContain('本文の読み込み中に取り消し')
    expect((await revokedMeanwhile('POST', `/item/${id}/actions/set_tags`, { expectedVersion: v, args: { tags: ['取消後'] } })).status).toBe(401)
    expect((await revokedMeanwhile('POST', `/item/${id}/undo`, { expectedVersion: v })).status).toBe(401)
    expect((await revokedMeanwhile('POST', `/item/${id}/file-links`, { path: '取消後/メモ.md', expectedVersion: v })).status).toBe(401)
    expect(version()).toBe(v)
  })

  it('revoked while the place was checked: nothing is made', async () => {
    const token = await consultationToken('u-bob')
    const real = services.recordEngine.checkPlace.bind(services.recordEngine)
    const spy = vi.spyOn(services.recordEngine, 'checkPlace').mockImplementation(async (member, body, byAi) => { const r = await real(member, body, byAi); revokeAll(); return r })
    try {
      const r = await ai(token, 'POST', '/item', { type: 'task', title: '置き場所の確認中に取り消し', fields: { assignee: 'u-bob' } })
      expect(r.status).toBe(401)
      expect(count('置き場所の確認中に取り消し')).toBe(0)
    } finally { spy.mockRestore() }
  })
})

describe('a write the caller may no longer see the answer of still holds its key (second authorization review #3)', () => {
  it('a refused answer that says something was sent keeps the key: the same key never sends again', async () => {
    const id = await preparingTask('外に書いたあと見えなくなった')
    const run = (await claim('u-bob', id, 'device-effect')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: run.id, generation: run.generation, target: null }
    let sent = 0
    // What answerFor gives someone who lost the record while the write went out: the missing-record answer, and the effect apart.
    const exec = async () => {
      sent++
      return { status: 404, body: { error: '記録が見つかりません', code: 'RECORD_NOT_FOUND' }, effect: WriteEffect.ofSend(storedWriteOutcome('plugin-write', 'applied'), { kind: 'plugin-operation', id: 'op-sent-1' }) ?? undefined }
    }
    const request = { method: 'POST', path: '/x', body: { a: 1 } }
    expect(await services.aiRuns.keyed(caller, 'write-1', request, 'plugin-operation', exec)).toMatchObject({ status: 404 })
    expect((db.prepare('SELECT state, ref_kind, ref_id FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND key = ?').get(CO, run.id, 'write-1') as Json))
      .toMatchObject({ state: 'done', ref_kind: 'plugin-operation', ref_id: 'op-sent-1' })
    // Asked again with the same key: a replay (here unreadable → the missing-record answer), never a second send.
    expect(await services.aiRuns.keyed(caller, 'write-1', request, 'plugin-operation', exec)).toMatchObject({ status: 404 })
    expect(sent).toBe(1)
  })
})

describe('「結果が分からない」 blocks resuming until reconciled', () => {
  it('an operation in flight when another PC takes over: no resume, no second send, until a person says what happened', async () => {
    const id = await preparingTask('HubSpot に記録する')
    const a = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const callerA = { companyId: CO, userId: 'u-bob', role: 'member', runId: a.id, generation: 1 }
    const request = { method: 'POST', path: '/x', body: { meeting: 1 } }
    let sends = 0
    let answerLate!: (v: { status: number; body: unknown }) => void
    const inFlight = services.aiRuns.keyed(callerA, 'log-meeting-1', request, 'plugin-operation', () => {
      sends++
      return new Promise(resolve => { answerLate = resolve })
    })
    later(6 * MINUTE)
    const b = await claim('u-bob', id, 'device-bbbb')
    expect(b).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE', run: { state: 'waiting_reconcile', needsPerson: true } } })
    expect(await session('u-bob', 'POST', `/ai-runs/${a.id}/retry`)).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE' } })
    answerLate({ status: 502, body: null })
    await inFlight
    expect(await claim('u-bob', id, 'device-bbbb')).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE' } })

    // The person looked in HubSpot: it was made. The run may go on; the key never sends again.
    const reconciled = await session('u-bob', 'POST', `/ai-runs/${a.id}/operations/log-meeting-1/reconcile`, { done: true })
    expect(reconciled).toMatchObject({ status: 200, body: { data: { run: { state: 'open' } } } })
    const resumed = await claim('u-bob', id, 'device-bbbb')
    expect(resumed).toMatchObject({ status: 200, body: { data: { run: { generation: 2 } } } })
    const replay = await services.aiRuns.keyed({ ...callerA, generation: 2 }, 'log-meeting-1', request, 'plugin-operation', async () => { sends++; return { status: 200, body: {} } })
    expect(replay.body).toMatchObject({ data: { replayed: true } })
    expect(sends).toBe(1)
  })

  it('a lost answer makes the run wait for reconciliation even when the app says it is done', async () => {
    const id = await preparingTask('お礼メールの下書き')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: run.id, generation: 1 }
    let sends = 0
    await services.aiRuns.keyed(caller, 'k1', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', async () => { sends++; return { status: 500, body: null } })
    const again = await services.aiRuns.keyed(caller, 'k1', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', async () => { sends++; return { status: 200, body: {} } })
    expect(again).toMatchObject({ status: 409, body: { code: 'OPERATION_RESULT_UNKNOWN' } })
    expect(sends).toBe(1)
    expect(await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' }))
      .toMatchObject({ status: 200, body: { data: { run: { state: 'waiting_reconcile', failure: { class: 'unknown-result' } } } } })
    // Not done after all: the key may run again once the run is resumed.
    expect((await session('u-bob', 'POST', `/ai-runs/${run.id}/operations/k1/reconcile`, { done: false })).body.data.run.state).toBe('open')
    expect((await claim('u-bob', id, 'device-aaaa')).status).toBe(200)
    await services.aiRuns.keyed({ ...caller, generation: 2 }, 'k1', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', async () => { sends++; return { status: 200, body: {} } })
    expect(sends).toBe(2)
  })
})

describe('a write sent with no answer yet is 分からない, never done (concept audit 12-21 §2-2)', () => {
  const opRow = (runId: string, key: string) => db.prepare('SELECT state, generation, ref_id FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND key = ?').get(CO, runId, key) as Json

  it('a plugin write answered while still `pending` holds the key for a person: never replayed as done, never sent again', async () => {
    const id = await preparingTask('送ったが返事がまだ')
    const run = (await claim('u-bob', id, 'device-pend')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: run.id, generation: run.generation }
    const request = { method: 'POST', path: '/x', body: { deal: 1 } }
    let sends = 0
    const exec = async () => { sends++; return { status: 200, body: { data: { operation: { id: 'op-pending-1', state: 'pending' } } } } }
    await services.aiRuns.keyed(caller, 'write-pending', request, 'plugin-operation', exec)
    expect(opRow(run.id, 'write-pending')).toMatchObject({ state: 'unknown' })
    expect(await services.aiRuns.keyed(caller, 'write-pending', request, 'plugin-operation', exec)).toMatchObject({ status: 409, body: { code: 'OPERATION_RESULT_UNKNOWN' } })
    expect(sends).toBe(1)
  })

  /** gen 1's call left in flight, the run taken over, a person said "not done", gen 2 sends the same key again (in flight). */
  async function secondAttemptInFlight(title: string) {
    const id = await preparingTask(title)
    const a = (await claim('u-bob', id, 'device-gen1')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: a.id, generation: 1 }
    const request = { method: 'POST', path: '/x', body: { meeting: 2 } }
    let answerFirst!: (v: { status: number; body: unknown }) => void
    let failFirst!: (e: Error) => void
    const first = services.aiRuns.keyed(caller, 'log-2', request, 'plugin-operation', () => new Promise((resolve, reject) => { answerFirst = resolve; failFirst = reject }))
    later(6 * MINUTE)
    expect(await claim('u-bob', id, 'device-gen2')).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE' } })
    expect((await session('u-bob', 'POST', `/ai-runs/${a.id}/operations/log-2/reconcile`, { done: false })).body.data.run.state).toBe('open')
    expect(await claim('u-bob', id, 'device-gen2')).toMatchObject({ status: 200, body: { data: { run: { generation: 2 } } } })
    let answerSecond!: (v: { status: number; body: unknown }) => void
    const second = services.aiRuns.keyed({ ...caller, generation: 2 }, 'log-2', request, 'plugin-operation', () => new Promise(resolve => { answerSecond = resolve }))
    expect(opRow(a.id, 'log-2')).toMatchObject({ state: 'in_progress', generation: 2 })
    return { runId: a.id, first, second, answerFirst, failFirst, answerSecond }
  }

  it('the first attempt’s late answer does not settle the second attempt’s key (a late "done" stays gen 1’s)', async () => {
    const t = await secondAttemptInFlight('遅れた返事は前の試み')
    t.answerFirst({ status: 201, body: { data: { record: { id: 'rec-from-gen-1' } } } })
    await t.first
    expect(opRow(t.runId, 'log-2')).toMatchObject({ state: 'in_progress', generation: 2, ref_id: null })
    t.answerSecond({ status: 201, body: { data: { record: { id: 'rec-from-gen-2' } } } })
    await t.second
    expect(opRow(t.runId, 'log-2')).toMatchObject({ state: 'done', generation: 2, ref_id: 'rec-from-gen-2' })
  })

  it('the first attempt’s late refusal or failure does not free or mark the second attempt’s key', async () => {
    const t = await secondAttemptInFlight('遅れた失敗は前の試み')
    t.answerFirst({ status: 400, body: { error: 'x' } })
    await t.first
    expect(opRow(t.runId, 'log-2')).toMatchObject({ state: 'in_progress', generation: 2 })
    t.answerSecond({ status: 502, body: null })
    await t.second
    expect(opRow(t.runId, 'log-2')).toMatchObject({ state: 'unknown', generation: 2 })
  })

  it('the first attempt’s late error does not mark the second attempt’s key unknown', async () => {
    const t = await secondAttemptInFlight('遅れた例外は前の試み')
    t.failFirst(new Error('connection reset'))
    await expect(t.first).rejects.toThrow('connection reset')
    expect(opRow(t.runId, 'log-2')).toMatchObject({ state: 'in_progress', generation: 2 })
    t.answerSecond({ status: 201, body: { data: { record: { id: 'rec-gen-2' } } } })
    await t.second
    expect(opRow(t.runId, 'log-2')).toMatchObject({ state: 'done', generation: 2 })
  })
})

describe('nothing outside is written twice within a run (found beside #1383)', () => {
  const opRow = (runId: string, key: string) => db.prepare('SELECT state, updated_at FROM ai_run_operations WHERE company_id = ? AND run_id = ? AND key = ?').get(CO, runId, key) as Json
  const start = async (title: string, device: string) => {
    const id = await preparingTask(title)
    const run = (await claim('u-bob', id, device)).body.data.run
    return { id, run, caller: { companyId: CO, userId: 'u-bob', role: 'member' as const, runId: run.id as string, generation: 1 } }
  }

  it('while an outside write waits for its answer, a reworded one of the same kind is not sent; one inside ACB still goes', async () => {
    const { caller } = await start('返事待ちの間の言い直し', 'device-inflight')
    let sends = 0
    let answerFirst!: (v: { status: number; body: unknown }) => void
    const first = services.aiRuns.keyed(caller, 'note-1', { method: 'POST', path: '/x', body: { note: '商談の記録' } }, 'plugin-operation', () => {
      sends++
      return new Promise(resolve => { answerFirst = resolve })
    })
    const reworded = () => services.aiRuns.keyed(caller, 'note-2', { method: 'POST', path: '/x', body: { note: '商談の記録です' } }, 'plugin-operation', async () => { sends++; return { status: 200, body: {} } })
    expect(await reworded()).toMatchObject({ status: 409, body: { code: 'OPERATION_IN_PROGRESS' } })
    expect(sends).toBe(1)
    expect(await services.aiRuns.keyed(caller, 'task-1', { method: 'POST', path: '/item', body: {} }, 'record-create', async () => ({ status: 201, body: {} }))).toMatchObject({ status: 201 })
    // Answered: the next one goes (its key was not used up by the refusal).
    answerFirst({ status: 200, body: { data: { operation: { id: 'op-n1', state: 'applied' } } } })
    await first
    expect(await reworded()).toMatchObject({ status: 200 })
    expect(sends).toBe(2)
    // The same for a key a person said did not happen: it may run again, but not beside one still waited for.
    db.prepare("UPDATE ai_run_operations SET state = 'not_done' WHERE company_id = ? AND run_id = ? AND key = 'note-2'").run(CO, caller.runId)
    db.prepare("UPDATE ai_run_operations SET state = 'in_progress' WHERE company_id = ? AND run_id = ? AND key = 'note-1'").run(CO, caller.runId)
    expect(await reworded()).toMatchObject({ status: 409, body: { code: 'OPERATION_IN_PROGRESS' } })
    expect(sends).toBe(2)
  })

  it('a person’s 「届いていなかった」 about an earlier attempt does not free the one after it', async () => {
    const { id, run, caller } = await start('古い画面からの答え', 'device-stale')
    const lost = async (generation: number) => {
      await services.aiRuns.keyed({ ...caller, generation }, 'k', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', async () => ({ status: 500, body: null }))
      await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation, outcome: 'done' })
    }
    const say = (body: Json) => session('u-bob', 'POST', `/ai-runs/${run.id}/operations/k/reconcile`, body)
    await lost(1)
    // What the screen showed the person.
    const shown = (await session('u-bob', 'GET', `/ai-runs/${run.id}`)).body.data.run.operations[0].updatedAt as string
    later(MINUTE)
    expect((await say({ done: false, seen: shown })).status).toBe(200)
    expect((await claim('u-bob', id, 'device-stale')).status).toBe(200)
    await lost(2)
    // The same screen, still open elsewhere, pressed late: it is about the first attempt.
    expect(await say({ done: false, seen: shown })).toMatchObject({ status: 409, body: { code: 'OPERATION_CHANGED' } })
    expect(opRow(run.id, 'k').state).toBe('unknown')
    expect(await say({ done: false, seen: 1 })).toMatchObject({ status: 400 })
    // What it shows now, and an app that does not say (released ones): as before.
    expect((await say({ done: true, seen: opRow(run.id, 'k').updated_at })).status).toBe(200)
  })

  it('an answer that comes after the run was stopped for it lets the run go on: nothing is left for a person', async () => {
    const { id, run, caller } = await start('止まった後に届いた答え', 'device-late')
    let answer!: (v: { status: number; body: unknown }) => void
    const inFlight = services.aiRuns.keyed(caller, 'k', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', () => new Promise(resolve => { answer = resolve }))
    later(6 * MINUTE)
    expect(await claim('u-bob', id, 'device-late2')).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE' } })
    answer({ status: 200, body: { data: { operation: { id: 'op-late', state: 'applied' } } } })
    await inFlight
    expect((await session('u-bob', 'GET', `/ai-runs/${run.id}`)).body.data.run).toMatchObject({ state: 'open', operations: [{ key: 'k', state: 'done' }] })
    expect(await claim('u-bob', id, 'device-late2')).toMatchObject({ status: 200, body: { data: { run: { generation: 2 } } } })
  })
})

describe('a late answer and a later generation', () => {
  it('an earlier attempt’s answer that settles nothing leaves a later generation’s stop to its person', async () => {
    const id = await preparingTask('後の回が止まっている')
    const run = (await claim('u-bob', id, 'device-old')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member' as const, runId: run.id as string, generation: 1 }
    let answer!: (v: { status: number; body: unknown }) => void
    const first = services.aiRuns.keyed(caller, 'k', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', () => new Promise(resolve => { answer = resolve }))
    later(6 * MINUTE)
    await claim('u-bob', id, 'device-new')
    await session('u-bob', 'POST', `/ai-runs/${run.id}/operations/k/reconcile`, { done: false })
    expect(await claim('u-bob', id, 'device-new')).toMatchObject({ status: 200, body: { data: { run: { generation: 2 } } } })
    // The app itself says it cannot tell what happened outside.
    const stopped = await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 2, outcome: 'failed', failure: { class: 'unknown-result' } })
    expect(stopped.body.data?.run.state, JSON.stringify(stopped.body)).toBe('waiting_reconcile')
    answer({ status: 200, body: {} })
    await first
    expect((await session('u-bob', 'GET', `/ai-runs/${run.id}`)).body.data.run.state).toBe('waiting_reconcile')
  })
})

describe('the fence again at the write (records.md "Execution runs": "Fenced at the write")', () => {
  const bob = { companyId: CO, userId: 'u-bob', role: 'member' as const }
  const owner = { companyId: CO, userId: 'u-owner', role: 'owner' as const }
  const aiOf = (run: { id: string }, generation = 1) => ({ kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-x', runId: run.id, runGeneration: generation })
  const opRows = (runId: string) => db.prepare('SELECT key, state FROM ai_run_operations WHERE company_id = ? AND run_id = ?').all(CO, runId) as Array<{ key: string; state: string }>

  it('a create whose place check was awaited while the lease ran out or the AI was stopped writes nothing, and its key is free (not unknown)', async () => {
    const id = await preparingTask('待っている間に期限切れ')
    const a = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const token = await runToken('u-bob', a)
    const real = services.recordEngine.checkPlace.bind(services.recordEngine)
    /** While the route awaits the place check (after the token was checked), `meanwhile` happens. */
    const during = async (meanwhile: () => void, title: string, key: string) => {
      const spy = vi.spyOn(services.recordEngine, 'checkPlace').mockImplementation(async (member, body, byAi) => { meanwhile(); return real(member, body, byAi) })
      try { return await ai(token, 'POST', '/item', { type: 'task', title, fields: { assignee: 'u-bob' } }, key) } finally { spy.mockRestore() }
    }
    const count = (title: string) => (db.prepare('SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND title = ?').get(CO, title) as { n: number }).n

    let release = () => {}
    const stopped = await during(() => {
      const s = services.agentStops.stop(owner, { userId: 'u-bob' })
      release = () => { for (const x of s.ok ? s.value.active : []) services.agentStops.release(owner, x.id) }
    }, '止められた後に作る', 'create-after-stop')
    release()
    expect(stopped).toMatchObject({ status: 403, body: { code: 'AI_STOPPED' } })
    expect(count('止められた後に作る')).toBe(0)

    const expired = await during(() => later(6 * MINUTE), '期限切れの後に作る', 'create-after-expiry')
    expect(expired).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(count('期限切れの後に作る')).toBe(0)
    // Both refusals are 4xx: the keys are free, nothing waits for a person.
    expect(opRows(a.id)).toEqual([])
  })

  it('an action whose AI token is gone by the write is not written, a consultation\'s included (Codex follow-up round 3)', async () => {
    const id = await preparingTask('書く時に資格を確かめる')
    const before = await ledger(id)
    const gone = { kind: 'ai' as const, source: 'claude-code', conversationId: 'conv-gone', runId: null, runGeneration: null, held: () => false }
    expect(await services.recordEngine.act(bob, gone, id, 'set_tags', { expectedVersion: 1, args: { tags: ['資格切れ'] } })).toMatchObject({ ok: false, kind: 'unauthorized' })
    expect(await ledger(id)).toEqual(before)
  })

  it('an action, a create or a file link of the AI in a run: refused at the write once the lease ran out or the run moved on, or while the AI is stopped; nothing in the ledger', async () => {
    const id = await preparingTask('書く直前に確かめる')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const tags = (actor: ReturnType<typeof aiOf>, version = 1) => services.recordEngine.act(bob, actor, id, 'set_tags', { expectedVersion: version, args: { tags: ['直前'] } })
    const create = (actor: ReturnType<typeof aiOf>) => services.recordEngine.createByAi(bob, actor, { type: 'task', title: '直前に作る', fields: { assignee: 'u-bob' } })
    const link = (actor: ReturnType<typeof aiOf>) => services.recordEngine.fileLink(bob, actor, id, 'link', { path: '直前/メモ.md', expectedVersion: 1 })
    const before = await ledger(id)

    // A generation that is not the run's (another PC claimed it).
    expect(await tags(aiOf(run, 2))).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(create(aiOf(run, 2))).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(link(aiOf(run, 2))).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    // The member's whole AI stopped (the company's stop included): 403, so a keyed operation is freed, never unknown.
    const stopped = services.agentStops.stop(owner, { userId: 'u-bob' })
    try {
      expect(await tags(aiOf(run))).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'AI_STOPPED' } })
      expect(create(aiOf(run))).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'AI_STOPPED' } })
      expect(link(aiOf(run))).toMatchObject({ ok: false, kind: 'forbidden', body: { code: 'AI_STOPPED' } })
    } finally { for (const s of stopped.ok ? stopped.value.active : []) services.agentStops.release(owner, s.id) }
    // The lease ran out, nobody re-claimed yet.
    later(6 * MINUTE)
    expect(await tags(aiOf(run))).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(create(aiOf(run))).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(link(aiOf(run))).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(await ledger(id)).toEqual(before)
    expect((db.prepare("SELECT COUNT(*) AS n FROM records WHERE company_id = ? AND title = '直前に作る'").get(CO) as { n: number }).n).toBe(0)

    // Claimed again by this PC: the new generation writes; a consultation (no run) and a person are never fenced.
    const again = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    expect(await tags(aiOf(again, again.generation))).toMatchObject({ ok: true })
    expect(await services.recordEngine.act(bob, { kind: 'ai', source: 'claude-code', conversationId: 'c', runId: null }, id, 'set_tags', { expectedVersion: 2, args: { tags: ['相談'] } })).toMatchObject({ ok: true })
  })

  it('the write fence holds only for the run’s own member', async () => {
    const id = await preparingTask('ほかの人の実行では書けない')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const carol = { companyId: CO, userId: 'u-carol', role: 'member' as const }
    expect(services.aiRuns.writeFence(bob, { id: run.id, generation: 1 })).toBeNull()
    expect(services.aiRuns.writeFence(carol, { id: run.id, generation: 1 })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    // Another company's member naming the run's id finds nothing either.
    expect(services.aiRuns.writeFence({ companyId: OTHER, userId: 'u-bob', role: 'member' }, { id: run.id, generation: 1 })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
  })

  it('an expired step cannot write while another step of the same record holds a live claim (its token and its renew are refused too)', async () => {
    const id = await preparingTask('期限切れの手順と新しい手順')
    const a = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const tokenA = await runToken('u-bob', a)
    later(6 * MINUTE)
    // Another step of the record claims (the expired one does not block it).
    expect((await session('u-bob', 'POST', '/ai-run-claims', { recordId: id, step: 'task-other', deviceId: 'device-bbbb', conversationId: 'conv-other' })).status).toBe(201)
    const before = await ledger(id)
    expect(await ai(tokenA, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['古い手順'] } })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await ai(tokenA, 'GET', `/item/${id}`)).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await session('u-bob', 'POST', `/ai-runs/${a.id}/renew`, { generation: 1 })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    // Nor can it get a fresh token bound to the run.
    expect((await session('u-bob', 'POST', '/me/record-tokens', { conversationId: a.conversationId, agent: 'claude-code', scope: 'act', run: { id: a.id, generation: 1 } })).body.code).toBe('RUN_SUPERSEDED')
    expect(await ledger(id)).toEqual(before)
  })
})

describe('an operation of unknown result holds every new outside operation of its run', () => {
  it('another key is refused (nothing sent) until a person reconciles; a done key still answers its replay', async () => {
    const id = await preparingTask('結果が分からない間は次を送らない')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: run.id, generation: 1 }
    let sends = 0
    const send = (key: string, status = 200) => services.aiRuns.keyed(caller, key, { method: 'POST', path: `/x/${key}`, body: {} }, 'plugin-operation', async () => { sends++; return { status, body: {} } })
    expect((await send('done-1')).status).toBe(200)
    expect((await send('lost-1', 502)).status).toBe(502)
    expect(sends).toBe(2)
    // A slightly different request is a new key: refused, nothing sent.
    expect(await send('retry-differently')).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE' } })
    expect(sends).toBe(2)
    expect(await send('done-1')).toMatchObject({ status: 200, body: { data: { replayed: true } } })
    expect(sends).toBe(2)
    // A person looked: it did not happen. New operations go on.
    expect((await session('u-bob', 'POST', `/ai-runs/${run.id}/operations/lost-1/reconcile`, { done: false })).status).toBe(200)
    expect((await send('retry-differently')).status).toBe(200)
    expect(sends).toBe(3)
  })

  it('a key confirmed not done is not run again while another operation of the run is unknown', async () => {
    const id = await preparingTask('確かめた後でも、ほかが分からない間は送らない')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: run.id, generation: 1 }
    let sends = 0
    const send = (key: string, status = 200) => services.aiRuns.keyed(caller, key, { method: 'POST', path: `/x/${key}`, body: {} }, 'plugin-operation', async () => { sends++; return { status, body: {} } })
    expect((await send('first', 502)).status).toBe(502)
    // Reconciled as not done while nothing else is unknown, then another operation's answer is lost.
    expect((await session('u-bob', 'POST', `/ai-runs/${run.id}/operations/first/reconcile`, { done: false })).status).toBe(200)
    expect((await send('second', 502)).status).toBe(502)
    expect(sends).toBe(2)
    expect(await send('first')).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE' } })
    expect(sends).toBe(2)
    expect((await session('u-bob', 'POST', `/ai-runs/${run.id}/operations/second/reconcile`, { done: true })).status).toBe(200)
    expect((await send('first')).status).toBe(200)
    expect(sends).toBe(3)
  })
})

describe('each failure goes to its own place', () => {
  it('permission → waiting for setup, bad input → waiting for a person: neither comes back without 「もう一度」; temporary → after its wait', async () => {
    const id = await preparingTask('段取りの確認')
    const finish = async (deviceId: string, failure: Json) => {
      const run = (await claim('u-bob', id, deviceId)).body.data.run
      return session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'failed', failure })
    }
    const perm = await finish('device-aaaa', { class: 'permission', code: 'MISSING_SCOPES' })
    expect(perm.body.data.run).toMatchObject({ state: 'waiting_setup', needsPerson: true, failure: { class: 'permission', code: 'MISSING_SCOPES' } })
    later(24 * 60 * MINUTE)
    expect(await claim('u-bob', id, 'device-aaaa')).toMatchObject({ status: 409, body: { code: 'RUN_WAITING' } })
    expect((await session('u-bob', 'POST', `/ai-runs/${perm.body.data.run.id}/retry`)).body.data.run.state).toBe('open')

    const bad = await finish('device-aaaa', { class: 'bad-input' })
    expect(bad.body.data.run).toMatchObject({ state: 'waiting_person', needsPerson: true })
    later(24 * 60 * MINUTE)
    expect(await claim('u-bob', id, 'device-aaaa')).toMatchObject({ status: 409, body: { code: 'RUN_WAITING' } })
    expect((await session('u-bob', 'POST', `/ai-runs/${bad.body.data.run.id}/retry`)).status).toBe(200)

    const temp = await finish('device-aaaa', { class: 'temporary', code: 'RATE_LIMITED' })
    expect(temp.body.data.run).toMatchObject({ state: 'retry_later', attempts: 1, needsPerson: false })
    expect(await claim('u-bob', id, 'device-aaaa')).toMatchObject({ status: 409, body: { code: 'RUN_WAITING' } })
    later(6 * MINUTE)
    expect((await claim('u-bob', id, 'device-aaaa')).status).toBe(200)
  })

  it('a temporary failure again and again goes to a person, not round and round', async () => {
    const id = await preparingTask('何度も失敗する')
    let last: Json
    for (let i = 0; i < 3; i++) {
      later(2 * 60 * MINUTE)
      const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
      last = await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: run.generation, outcome: 'failed', failure: { class: 'temporary' } })
    }
    expect(last.body.data.run).toMatchObject({ state: 'waiting_person', failure: { code: 'REPEATED_TEMPORARY' } })
  })
})

describe('a run is its member’s, inside its company', () => {
  it('another member, another company’s owner and a missing id get the same answer; nothing changes', async () => {
    const id = await preparingTask('他の人には見えない')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const missing = await session('u-carol', 'POST', '/ai-runs/no-such-run/retry')
    expect(missing.status).toBe(404)
    expect(await session('u-carol', 'POST', `/ai-runs/${run.id}/retry`)).toEqual(missing)
    expect(await session('u-carol', 'GET', `/ai-runs/${run.id}`)).toEqual(await session('u-carol', 'GET', '/ai-runs/no-such-run'))
    // The other company's member (same user id, other company) cannot reach it through their company.
    expect(await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' }, OTHER))
      .toEqual(await session('u-bob', 'POST', '/ai-runs/no-such-run/finish', { generation: 1, outcome: 'done' }, OTHER))
    expect((await session('u-bob', 'POST', '/me/record-tokens', { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: 1 } }, OTHER)).status).toBe(404)
    expect((await session('u-bob', 'GET', `/ai-runs/${run.id}`)).body.data.run).toMatchObject({ state: 'running', generation: 1 })
  })
})

describe('the emergency stop and runs with no person present (agent-stop.md "Runs with no person present")', () => {
  const owner = (company = CO) => ({ companyId: company, userId: 'u-owner', role: 'owner' })
  /** Stops and answers how to release exactly that stop. */
  const stop = (body: { userId?: string; tool?: string }, company = CO) => {
    const before = new Set(services.agentStops.get(owner(company)).value!.active.map(s => s.id))
    const after = services.agentStops.stop(owner(company), body)
    if (!after.ok) throw new Error(JSON.stringify(after.body))
    return () => { for (const s of after.value.active) if (!before.has(s.id)) services.agentStops.release(owner(company), s.id) }
  }
  const runsOf = (recordId: string, company = CO) =>
    (db.prepare('SELECT COUNT(*) AS n FROM ai_runs WHERE company_id = ? AND record_id = ?').get(company, recordId) as { n: number }).n
  const STOPPED = { status: 503, body: { code: 'AI_STOPPED', error: '管理者が AI の利用を一時停止しています。再開されるまで AI の番は進みません。' } }

  it('a company-wide stop: the claim is refused and nothing is made; another company goes on; released, it claims', async () => {
    const id = await preparingTask('止めている間の下ごしらえ')
    const elsewhere = await preparingTask('ほかの会社の下ごしらえ', OTHER)
    const release = stop({})
    try {
      expect(await claim('u-bob', id, 'device-aaaa')).toMatchObject(STOPPED)
      expect(runsOf(id)).toBe(0)
      // Still the AI's turn: nothing about the record moved.
      expect((await session('u-bob', 'GET', '/records/ai-turn')).body.data.records.map((r: Json) => r.id)).toContain(id)
      const other = await session('u-bob', 'POST', '/ai-run-claims', { recordId: elsewhere, step: 'task-prep', deviceId: 'device-aaaa', conversationId: 'conv-o' }, OTHER)
      expect(other.status).toBe(201)
    } finally { release() }
    expect((await claim('u-bob', id, 'device-aaaa')).status).toBe(201)
    expect(runsOf(id)).toBe(1)
  })

  it('a stop of one member refuses that member only', async () => {
    const bobs = await preparingTask('ボブの下ごしらえ')
    const c = await session('u-carol', 'POST', '/records/item', { type: 'task', title: 'キャロルの下ごしらえ', state: 'preparing', fields: { assignee: 'u-carol' } })
    const carols = c.body.data.record.id as string
    const release = stop({ userId: 'u-bob' })
    try {
      expect(await claim('u-bob', bobs, 'device-aaaa')).toMatchObject(STOPPED)
      expect(runsOf(bobs)).toBe(0)
      expect((await claim('u-carol', carols, 'device-cccc')).status).toBe(201)
    } finally { release() }
  })

  it('a stop of a kind an unattended run can reach (write, web, external MCP) refuses; a stop of commands does not', async () => {
    for (const tool of ['write', 'web', 'mcp-external']) {
      const id = await preparingTask(`止めた種類 ${tool}`)
      const release = stop({ tool })
      try {
        expect(await claim('u-bob', id, 'device-aaaa')).toMatchObject(STOPPED)
        expect(runsOf(id)).toBe(0)
      } finally { release() }
    }
    const id = await preparingTask('コマンドだけ止めた')
    const release = stop({ tool: 'command' })
    try {
      expect((await claim('u-bob', id, 'device-aaaa')).status).toBe(201)
    } finally { release() }
  })

  it('a running run’s token reaches nothing while the member’s AI is stopped (nothing written, no operation key taken); a kind stop leaves it (a consultation’s token is refused too, F3); released, it works', async () => {
    const id = await preparingTask('走っている間に止める')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const token = await runToken('u-bob', run)
    const consult = (await session('u-bob', 'POST', '/me/record-tokens', { conversationId: 'consult-stop', agent: 'claude-code', scope: 'act' })).body.data.token as string
    const before = await ledger(id)
    const opsOf = () => (db.prepare('SELECT COUNT(*) AS n FROM ai_run_operations WHERE company_id = ? AND run_id = ?').get(CO, run.id) as { n: number }).n

    const release = stop({ userId: 'u-bob' })
    try {
      expect(await ai(token, 'GET', `/item/${id}`)).toMatchObject(STOPPED)
      expect(await ai(token, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['止めた'] } })).toMatchObject(STOPPED)
      expect(await ai(token, 'POST', '/item', { type: 'task', title: '止めた間の作成', fields: { assignee: 'u-bob' } }, 'stop-create-1')).toMatchObject(STOPPED)
      expect(await ledger(id)).toEqual(before)
      expect(opsOf()).toBe(0)
      // The member's consultation token stops with their whole AI too (F3: before, the app alone stopped it).
      expect(await ai(consult, 'GET', `/item/${id}`)).toMatchObject({ status: 403, body: { code: 'ACB_STOPPED' } })
    } finally { release() }

    // The company's stop of the whole AI: the run's token gets the run's answer (503 AI_STOPPED), as for the member's own.
    const releaseAll = stop({})
    try {
      expect(await ai(token, 'GET', `/item/${id}`)).toMatchObject(STOPPED)
      expect(await ai(consult, 'GET', `/item/${id}`)).toMatchObject({ status: 403, body: { code: 'ACB_STOPPED' } })
    } finally { releaseAll() }

    // A kind stop refuses new claims only; the run's record calls are the AI's own tools, not that kind.
    const releaseWeb = stop({ tool: 'web' })
    try {
      expect((await ai(token, 'GET', `/item/${id}`)).status).toBe(200)
    } finally { releaseWeb() }

    expect((await ai(token, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['再開'] } })).status).toBe(200)
  })

  it('a renew while stopped still extends the lease (the token is what is stopped), so nobody else can claim the record the moment it is released; finish is never refused', async () => {
    const id = await preparingTask('止めている間も手放さない')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const release = stop({})
    try {
      later(4 * MINUTE)
      const renewed = await session('u-bob', 'POST', `/ai-runs/${run.id}/renew`, { generation: 1 })
      expect(renewed.status).toBe(200)
      expect(Date.parse(renewed.body.data.run.claimExpiresAt)).toBeGreaterThan(Date.parse(run.claimExpiresAt))
      later(2 * MINUTE)
    } finally { release() }
    // 6 minutes after the claim, past its first lease: still this PC's, another PC is told so.
    expect(await claim('u-bob', id, 'device-bbbb')).toMatchObject({ status: 409, body: { code: 'RUN_CLAIMED' } })
    const releaseBob = stop({ userId: 'u-bob' })
    try {
      expect((await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' })).body.data.run.state).toBe('done')
    } finally { releaseBob() }
  })
})

/**
 * The claim (実行の権利) is held only while its lease is unexpired and its generation is the run's — also when nobody
 * claimed the run again (Codex on #1311, owner 2026-12-19). A late call of a holder whose lease ran out is refused with
 * the plain `RUN_SUPERSEDED` (the app's "lost the claim": stop, do not finish again) and changes nothing: the run stays
 * as an expiry leaves it, for the next claim (or a job's clock) to take over like any expired run.
 */
describe('実行の権利が切れた後は、だれも引き受け直していなくても受け取らない', () => {
  /** The run as stored: its row, its operations and its events (what a late call must leave alone). */
  const runRow = (runId: string) => ({
    run: db.prepare('SELECT * FROM ai_runs WHERE company_id = ? AND id = ?').get(CO, runId),
    operations: db.prepare('SELECT * FROM ai_run_operations WHERE company_id = ? AND run_id = ? ORDER BY key').all(CO, runId),
    events: db.prepare('SELECT * FROM ai_run_events WHERE company_id = ? AND run_id = ? ORDER BY rowid').all(CO, runId),
  })

  it('実行の権利が切れた後の完了は受け取らない', async () => {
    const id = await preparingTask('眠っていた PC の完了')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const before = runRow(run.id)
    const entries = await ledger(id)
    later(6 * MINUTE)
    // Nobody claimed it again: still refused, done and failed alike, and nothing changes.
    expect(await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'failed', failure: { class: 'temporary' } })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect(runRow(run.id)).toEqual(before)
    expect(await ledger(id)).toEqual(entries)
    // The run is as an expiry left it: the next claim takes it over (a new generation), and that one may finish.
    const again = await claim('u-bob', id, 'device-aaaa')
    expect(again).toMatchObject({ status: 200, body: { data: { run: { generation: 2 } } } })
    expect((await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 2, outcome: 'done' })).body.data.run.state).toBe('done')
  })

  it('an operation still in flight when a late finish is refused is taken over as an expiry’s: it waits for a person', async () => {
    const id = await preparingTask('送った答えを待つ間に切れた')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const caller = { companyId: CO, userId: 'u-bob', role: 'member', runId: run.id, generation: 1 }
    let answer!: (v: { status: number; body: unknown }) => void
    const inFlight = services.aiRuns.keyed(caller, 'send-1', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', () => new Promise(resolve => { answer = resolve }))
    later(6 * MINUTE)
    const before = runRow(run.id)
    expect(await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    // The refused finish touched nothing (the send is still in flight); the takeover is what makes it unknown.
    expect(runRow(run.id)).toEqual(before)
    expect(await claim('u-bob', id, 'device-aaaa')).toMatchObject({ status: 409, body: { code: 'RUN_NEEDS_RECONCILE', run: { state: 'waiting_reconcile' } } })
    answer({ status: 200, body: {} })
    await inFlight
  })

  /**
   * Every call of the service, sorted into the holder's (acting on the run under its claim: refused once the lease ran
   * out) and the rest, each with why. A new call fails here until it is sorted — and a holder's gets a case below.
   */
  const NOT_THE_HOLDERS: Record<string, string> = {
    claim: 'makes a claim (an expired run is taken over there)',
    claimOccurrence: 'makes a claim',
    claimOutsideWork: 'makes a claim',
    claimCloud: 'makes a claim (the cloud runner, クラウド実行 Level 1)',
    retry: 'a person’s 「もう一度」 (an expired run may be given back)',
    reconcile: 'a person says what happened outside',
    reconcileFor: 'a person says what happened outside',
    askedAgain: 'a person asks for the step anew',
    list: 'reads',
    get: 'reads',
    claimedNow: 'asks whether a live claim holds',
    stoppedOn: 'asks whether the run stopped',
    runStopped: 'asks the emergency stop (the fence is asked first)',
    routeRefusal: 'a token’s route scope (the fence is asked first)',
  }
  it('every call that acts under the claim refuses an expired, unreclaimed run (the list of paths)', async () => {
    const id = await preparingTask('全部の経路で切れた権利を断る')
    const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
    const token = await runToken('u-bob', run)
    const bob = { companyId: CO, userId: 'u-bob', role: 'member' as const }
    later(6 * MINUTE)
    const holders: Record<string, () => Promise<unknown>> = {
      renew: async () => (await session('u-bob', 'POST', `/ai-runs/${run.id}/renew`, { generation: 1 })).body.code,
      finish: async () => {
        const codes = [
          (await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' })).body.code,
          (await session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'failed', failure: { class: 'permission' } })).body.code,
        ]
        return codes.every(c => c === 'RUN_SUPERSEDED') ? 'RUN_SUPERSEDED' : codes
      },
      bindable: async () => (await session('u-bob', 'POST', '/me/record-tokens', { conversationId: run.conversationId, agent: 'claude-code', scope: 'act', run: { id: run.id, generation: 1 } })).body.code,
      fence: async () => (await ai(token, 'POST', `/item/${id}/actions/set_tags`, { expectedVersion: 1, args: { tags: ['遅い'] } })).body.code,
      writeFence: async () => services.aiRuns.writeFence(bob, { id: run.id, generation: 1 })?.body.code,
      // クラウド実行 Level 2: an expired claim hands nothing over (and never reaches the continuation's reservation).
      handOver: async () => {
        const handed = services.aiRuns.handOver(bob, run.id, { generation: 1 }, () => { throw new Error('reserved for an expired claim') })
        return handed.ok ? 'handed' : handed.body.code
      },
      keyed: async () => {
        let sent = 0
        const a = await services.aiRuns.keyed({ ...bob, runId: run.id, generation: 1 }, 'late-1', { method: 'POST', path: '/x', body: {} }, 'plugin-operation', async () => { sent++; return { status: 200, body: {} } })
        return sent === 0 ? (a.body as Json).code : 'sent'
      },
    }
    expect(Object.keys(services.aiRuns).sort()).toEqual([...Object.keys(holders), ...Object.keys(NOT_THE_HOLDERS)].sort())
    const entries = await ledger(id)
    const before = runRow(run.id)
    for (const [path, act] of Object.entries(holders)) expect([path, await act()]).toEqual([path, 'RUN_SUPERSEDED'])
    expect(runRow(run.id)).toEqual(before)
    expect(await ledger(id)).toEqual(entries)
  })

  it('the lease ends at its expiry to the millisecond: a finish one before it is taken, one at it is refused', async () => {
    const at = async (offsetMs: number) => {
      const id = await preparingTask(`期限ちょうどの完了 ${offsetMs}`)
      const run = (await claim('u-bob', id, 'device-aaaa')).body.data.run
      vi.setSystemTime(Date.parse(run.claimExpiresAt) + offsetMs)
      return session('u-bob', 'POST', `/ai-runs/${run.id}/finish`, { generation: 1, outcome: 'done' })
    }
    expect((await at(-1)).body.data.run.state).toBe('done')
    expect(await at(0)).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
  })
})
