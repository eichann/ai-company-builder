/**
 * ［続けて頼む］ (クラウド実行 付録F 「計算は使い捨て、会話は続く」): the requester adds a request to a 任せた仕事 waiting for its check;
 * it waits again as its next turn, goes on in the cloud only, and the member's runner is told this turn's request, the earlier
 * ones, what the previous turn made and the attempt ACB took for it (the runner carries that attempt's conversation on). A
 * runner that does not know follow-ups cannot answer one. The server runs no AI and keeps no conversation record of the AI's.
 * Each test names the decision it guards; each guard was broken once and its test failed.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockResolvedValue(null),
  getUsersByIds: vi.fn().mockReturnValue(new Map()),
  auth: { handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })), api: { getSession: vi.fn().mockResolvedValue(null) } },
}))
import { db, initDatabase } from '../../src/db'
import { services } from '../../src/composition'
import { createWorkService } from '../../src/services/works'
import { sqliteWorks } from '../../src/adapters/sqlite/works'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteCloudDeliveries } from '../../src/adapters/sqlite/cloud-deliveries'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds, sha256TokenDigest } from '../../src/adapters/system'
import { createCloudDispatch } from '../../src/services/jobs/cloud-dispatch'
import { createCloudRuns } from '../../src/services/jobs/cloud-runs'
import { companyCloudLimits } from '../../src/services/jobs/cloud-handover'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'
import { WORK_FRESH_WORDS, WORK_TURNS_MAX } from '../../../shared/core/works'
import { Hono, type Context } from 'hono'
import { createAcbHttp } from '../../../runner/src/acb-http'
import { claudeProvider } from '../../../runner/src/cli'
import { createRunnerLog } from '../../../runner/src/log'
import { createRunMachine, type Step } from '../../../runner/src/run-machine'
import { createMemoryStore } from '../../../runner/src/work-memory'
import type { Workspace } from '../../../runner/src/ports'
import { CLOUD_RUNNER_HEADERS } from '../../../shared/types/cloud-runner'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'wf-co'
const TS = '2026-12-21T00:00:00.000Z'
const KEY = 'k'.repeat(40)
const alice = { companyId: CO, userId: 'u-wf-alice', role: 'member' as const }
const bob = { companyId: CO, userId: 'u-wf-bob', role: 'member' as const }
const owner = { companyId: CO, userId: 'u-wf-owner', role: 'owner' as const }

let nowMs = Date.parse('2026-12-21T03:00:00.000Z')
const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
const log = { info: () => {}, warn: () => {} }
const deliveries = sqliteCloudDeliveries(db)
const starter = fakeCloudRunnerStarter(r => ({ accepted: true, runnerId: 'runner-wf-alice', externalStartId: `start-${r.deliveryId}` }))
const aiStops = () => ({ all: false, tools: [] })
const memberOf = (companyId: string, userId: string) => services.access.memberOf(companyId, userId)
/** The deployment's switch (`CLOUD_RUNNER_FOLLOW_UPS=on`), read at each call. */
const flags = { followUps: true }

// eslint-disable-next-line prefer-const
let dispatch: ReturnType<typeof createCloudDispatch>
const works = createWorkService({
  works: sqliteWorks(db), memberships: sqliteMembershipRepository(db), companyData: sqliteCompanyData(db), clock, ids: randomIds,
  aiStops, placeExists: async () => true, log: log as never, memberOf,
  handoff: { connected: () => true, offer: o => dispatch.offerWork(o) },
  get followUps() { return flags.followUps },
})
dispatch = createCloudDispatch({
  companyData: sqliteCompanyData(db), deliveries, starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
  timeZoneOf: () => 'Asia/Tokyo', memberOf, aiStops: aiStops as never, limitsOf: co => companyCloudLimits(deliveries, co),
  workHeld: (co, id, lease) => works.cloudHolds(co, id, lease), log,
})
const runs = createCloudRuns({
  deliveries, runs: services.aiRuns as never, jobRuns: services.jobRuns, clock, ids: randomIds, tokenDigest: sha256TokenDigest, runnerKey: () => KEY,
  memberOf, aiStops: aiStops as never, minutesText: (() => { throw new Error('not a work\'s') }) as never, shelfContent: (() => { throw new Error('not a work\'s') }) as never,
  nextNightAfterQuota: () => new Date(nowMs + 10 * 60 * 60_000).toISOString(),
  works: { cloudMayContinue: works.cloudMayContinue, cloudTurn: works.cloudTurn, cloudReturned: works.cloudReturned, claimable: d => dispatch.workClaimable(d), cloudReaders: works.cloudReaders },
  transactions: sqliteTransactions(db), log,
  companyFiles: {
    tree: async (_m, path) => ({ commit: 'c', path, entries: [{ name: 'A社.md', path: `${path}/A社.md`, type: 'file', size: 10 }], truncated: false }),
    content: async (_m, path) => ({ commit: 'c', path, size: 10, startLine: 1, endLine: 1, hasMore: false, truncated: false, content: 'A社は安い' }),
  },
})
const creds = (pass: string) => ({ key: KEY, runnerId: 'runner-wf-alice', authorization: `Bearer ${pass}` })

const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const code = (r: { ok: boolean; body?: unknown }) => (r.ok ? 'OK' : (r.body as { code?: string }).code)
const work = async (o: Record<string, unknown> = {}): Promise<Json> => ok(await works.create(alice, {
  title: '競合の比較表', goal: '競合を調べて比較表にする', inputs: [], doneWhen: '比較表がある', place: 'cloud', kind: 'company', source: 'chat', confirm: true, ...o,
}))
/** The cloud takes the work's current turn: its delivery claimed by the member's runner. */
const claimed = async (): Promise<Json> => {
  starter.asked.length = 0
  await works.sweep(CO)
  return ok(await runs.claim(creds(starter.asked[0].pass)) as never)
}
/** A work whose first turn the cloud finished (attempt `att-turn-1`): waiting for its check. */
const finishedWork = async (o: Record<string, unknown> = {}): Promise<Json> => {
  const w = await work(o)
  const claim = await claimed()
  ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '比較表 v1', continuity: { attempt: 'att-turn-1' } }))
  return ok(works.get(alice, w.id))
}
const followUp = (who: typeof alice, w: Json, note = '価格の列を足してください', version = w.version) => works.followUp(who, w.id, { version, note })

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, CO, `${CO}-root`, TS)
  for (const [user, role] of [[alice.userId, 'member'], [bob.userId, 'member'], [owner.userId, 'owner']]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, role, TS, TS)
})

beforeEach(() => {
  db.prepare("UPDATE ai_works SET state = 'stopped', runner = NULL WHERE company_id = ? AND state NOT IN ('done', 'stopped', 'dropped')").run(CO)
  for (const t of ['ai_cloud_deliveries', 'ai_cloud_limits', 'ai_cloud_quota_waits']) db.prepare(`DELETE FROM ${t} WHERE company_id = ?`).run(CO)
  nowMs += 24 * 60 * 60_000
  flags.followUps = true
  starter.asked.length = 0
})

describe('続けて頼めるのは、頼んだ本人が、確認待ちの、クラウドに出せる仕事に、見せた版で', () => {
  it('頼んだ本人だけが続けて頼める（確かめる人・ほかの人は断る）', async () => {
    const w = await finishedWork({ checker: bob.userId })
    expect(w.can.followUp).toBe(true)
    expect(ok(works.get(bob, w.id)).can.followUp).toBe(false)
    expect(code(followUp(bob, w))).toBe('WORK_NOT_REQUESTER')
    expect(ok(followUp(alice, w))).toMatchObject({ state: 'waiting', turn: 2 })
  })

  it('確認待ちでない仕事（待ち・動いている・止めた）には続けて頼めない', async () => {
    const w = await work()
    expect(w.can.followUp).toBe(false)
    expect(code(followUp(alice, w))).toBe('WORK_STATE')
    await claimed()
    expect(code(followUp(alice, ok(works.get(alice, w.id))))).toBe('WORK_STATE')
  })

  it('表示のあとに変わった仕事（2回押した）は断る', async () => {
    const w = await finishedWork()
    ok(followUp(alice, w))
    expect(code(followUp(alice, w, 'もう一度'))).toBe('WORK_CHANGED')
    expect(ok(works.get(alice, w.id)).turn).toBe(2)
  })

  it('実行係が続きを扱えると運用者が入れるまで（CLOUD_RUNNER_FOLLOW_UPS）、続けて頼めない', async () => {
    const w = await finishedWork()
    flags.followUps = false
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(followUp(alice, w))).toBe('WORK_FOLLOW_UP')
  })

  it('PCだけの仕事には続けて頼めない（続きはクラウドでしか動かない）', async () => {
    const w = await work({ place: 'pc' })
    const held = ok(works.claim(alice, w.id))
    ok(works.finish(alice, w.id, { leaseId: held.leaseId }))
    const v = ok(works.get(alice, w.id))
    expect(v).toMatchObject({ state: 'check', can: { followUp: false } })
    expect(code(followUp(alice, v))).toBe('WORK_FOLLOW_UP')
  })

  it(`続けて頼めるのは ${WORK_TURNS_MAX - 1} 回まで`, async () => {
    let w = await finishedWork()
    for (let turn = 2; turn <= WORK_TURNS_MAX; turn++) {
      w = ok(followUp(alice, w, `${turn}回目の依頼`))
      // A day apart: the member's runs per day are the company's limit, not this test's.
      nowMs += 24 * 60 * 60_000
      const claim = await claimed()
      ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: `比較表 v${turn}`, turn, continuity: { from: 'memory', attempt: `att-turn-${turn}` } }))
      w = ok(works.get(alice, w.id))
    }
    expect(w).toMatchObject({ turn: WORK_TURNS_MAX, can: { followUp: false } })
    expect(code(followUp(alice, w))).toBe('WORK_TURNS')
  })

  it('仕事が読むフォルダを本人が今読めなければ、続けて頼めない（クラウドが受けられず待つだけになる）', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('wf-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'wf-r-secret', 'wf-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    const w = await finishedWork({ inputs: ['人事部/秘密'] })
    expect(w.can.followUp).toBe(true)
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(followUp(alice, w))).toBe('WORK_FOLLOW_UP')
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
  })

  it('確かめる人がフォルダを今読めない・会社を離れたなら、続けて頼めない（クラウドが受けられない）', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('wf-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'wf-r-secret', 'wf-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'wf-r-secret-bob', 'wf-s-secret', 'user', ?, 1, 0, ?)`).run(CO, bob.userId, TS)
    const w = await finishedWork({ inputs: ['人事部/秘密'], checker: bob.userId })
    expect(w.can.followUp).toBe(true)
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'wf-r-secret-bob'`).run(CO)
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(followUp(alice, w))).toBe('WORK_FOLLOW_UP')
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id IN ('wf-r-secret', 'wf-r-secret-bob')`).run(CO)
  })

  it('依頼の文が無い・長すぎるものは断る', async () => {
    const w = await finishedWork()
    expect(code(followUp(alice, w, ''))).toBe('BAD_WORK')
    expect(code(followUp(alice, w, 'あ'.repeat(1001)))).toBe('BAD_WORK')
  })
})

describe('続けて頼むと、次の回として待ちに戻り、クラウドだけで続く', () => {
  it('前の回のできたものは回に残り、今のできたものと進み具合は空になる', async () => {
    const w = await finishedWork()
    const v = ok(followUp(alice, w))
    expect(v).toMatchObject({ state: 'waiting', result: null, progress: null, turn: 2 })
    expect(v.line).toBe('続けて頼んだ内容で、クラウドが続きを始めるのを待っています。PCを閉じていても進みます。')
    expect(v.turns).toEqual([
      { turn: 1, request: null, result: '比較表 v1', answeredAt: expect.any(String), note: null },
      { turn: 2, request: '価格の列を足してください', result: null, answeredAt: null, note: null },
    ])
  })

  it('2回目からの回は、PCが受け取れず、PCを待たずにクラウドへ渡る（「自動」の仕事でも）', async () => {
    const w = await work({ place: 'auto' })
    // The first turn: the PC took it and let go; the cloud finished it.
    const held = ok(works.claim(alice, w.id))
    ok(works.release(alice, w.id, { leaseId: held.leaseId }))
    const first = await claimed()
    ok(runs.finish(creds(first.runToken), { generation: 1, outcome: 'done', result: '比較表 v1' }))
    const v = ok(followUp(alice, ok(works.get(alice, w.id))))
    expect(code(works.claim(alice, v.id))).toBe('WORK_NOT_FOR_PC')
    // No grace for a PC: the next sweep hands it to the cloud at once.
    starter.asked.length = 0
    await works.sweep(CO)
    expect(starter.asked).toHaveLength(1)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
  })

  it('実行係の引き受けには、今回の依頼・それまでの依頼・前の回のできたもの・採った試みが入る', async () => {
    const w = await finishedWork()
    ok(followUp(alice, w, '価格の列を足して'))
    const second = await claimed()
    expect(second.work).toMatchObject({ turn: 2, followUp: { request: '価格の列を足して', earlier: [], previous: '比較表 v1', previousAttempt: 'att-turn-1' } })
    ok(runs.finish(creds(second.runToken), { generation: 1, outcome: 'done', result: '比較表 v2', turn: 2, continuity: { from: 'memory', attempt: 'att-turn-2' } }))
    ok(followUp(alice, ok(works.get(alice, w.id)), '並びを価格順に'))
    const third = await claimed()
    expect(third.work).toMatchObject({ turn: 3, followUp: { request: '並びを価格順に', earlier: [{ turn: 2, request: '価格の列を足して' }], previous: '比較表 v2', previousAttempt: 'att-turn-2' } })
  })

  it('最初の回の引き受けには続きが無い（turn 1、followUp なし）', async () => {
    await work()
    const claim = await claimed()
    expect(claim.work).toMatchObject({ turn: 1, followUp: null })
  })
})

describe('2回目からの終わりは、続きを知っている実行係のものだけ受ける', () => {
  it('回と continuity の無い終わり（続きを知らない実行係）は受けず、仕事は動いたまま', async () => {
    const w = await finishedWork()
    ok(followUp(alice, w))
    const claim = await claimed()
    expect(code(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '比較表 v1（もう一度）' }))).toBe('RUN_SUPERSEDED')
    expect(code(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: 'x', turn: 1, continuity: { from: 'memory' } }))).toBe('RUN_SUPERSEDED')
    expect(code(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: 'x', turn: 2, continuity: { attempt: 'att-xxxxxx' } }))).toBe('RUN_SUPERSEDED')
    expect(code(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: 'x', turn: 2, continuity: { from: 'somewhere' } }))).toBe('RUN_SUPERSEDED')
    // Without its try's id the next turn could not carry the conversation on.
    expect(code(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: 'x', turn: 2, continuity: { from: 'memory' } }))).toBe('RUN_SUPERSEDED')
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', result: null })
  })

  it('最初から読み直した回には、本人だけに一言が出る（確かめる人には回は見えない）', async () => {
    const w = await finishedWork({ checker: bob.userId })
    ok(followUp(alice, w))
    const claim = await claimed()
    ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '比較表 v2', turn: 2, continuity: { from: 'fresh', attempt: 'att-turn-2' } }))
    const mine = ok(works.get(alice, w.id))
    expect(mine).toMatchObject({ state: 'check', result: '比較表 v2', turn: 2 })
    expect(mine.turns[1]).toMatchObject({ turn: 2, result: '比較表 v2', note: WORK_FRESH_WORDS })
    expect(ok(works.get(bob, w.id))).toMatchObject({ result: '比較表 v2', turns: [] })
  })

  it('前の回のできたものも、今のできたものと同じく、頼んだ人がフォルダを今読める間だけ見える', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('wf-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'wf-r-secret', 'wf-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    const w = await finishedWork({ inputs: ['人事部/秘密'] })
    ok(followUp(alice, w))
    expect(ok(works.get(alice, w.id)).turns[0]).toMatchObject({ turn: 1, result: '比較表 v1' })
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
    expect(ok(works.get(alice, w.id)).turns.map((t: Json) => t.result)).toEqual([null, null])
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
  })

  it('採った試みは回に残り、次の回の引き受けで渡る（渡された試みの記録だけが続きに使われる）', async () => {
    const w = await finishedWork()
    ok(followUp(alice, w))
    // The first try of turn 2 is given back (its record is not the one ACB took).
    const tryA = await claimed()
    ok(runs.finish(creds(tryA.runToken), { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'CLI_FAILED' } }))
    const tryB = await claimed()
    ok(runs.finish(creds(tryB.runToken), { generation: 1, outcome: 'done', result: '比較表 v2', turn: 2, continuity: { from: 'memory', attempt: 'att-try-b' } }))
    ok(followUp(alice, ok(works.get(alice, w.id))))
    expect((await claimed()).work.followUp.previousAttempt).toBe('att-try-b')
  })
})

describe('前からある仕事の表にも、回の列が足される', () => {
  it('回の列の無い表に足すと、今ある仕事は 1 回目になる（もう一度足しても変わらない）', async () => {
    const { default: Database } = await import('better-sqlite3')
    const { migrateWorkTurn } = await import('../../src/db/schema/works')
    const old = new Database(':memory:')
    old.exec("CREATE TABLE ai_works (company_id TEXT, id TEXT, state TEXT); INSERT INTO ai_works VALUES ('c', 'wk_1', 'check')")
    migrateWorkTurn(old)
    migrateWorkTurn(old)
    expect(old.prepare('SELECT turn FROM ai_works').get()).toEqual({ turn: 1 })
    old.close()
  })
})

describe('端から端まで：実行係の本物の中身が、ACB の本物の受け口で、2回目を前の会話の続きとして答える', () => {
  it('1回目の会話の記録を本人の実行係に残し、2回目はそれを戻して --resume で続け、ACB は「続きから」と受ける', async () => {
    const app = new Hono()
    const cr = (c: Context) => ({ key: c.req.header(CLOUD_RUNNER_HEADERS.key) ?? null, runnerId: c.req.header(CLOUD_RUNNER_HEADERS.runner) ?? null, authorization: c.req.header(CLOUD_RUNNER_HEADERS.authorization) ?? null })
    const send = (c: Context, r: Json, status = 200) => (r.ok ? c.json({ success: true, data: r.value }, status as 200) : c.json({ success: false, ...r.body }, 409))
    app.post('/api/cloud-runner/claim', async c => send(c, await runs.claim(cr(c)), 201))
    app.get('/api/cloud-runner/stop', c => send(c, runs.stop(cr(c))))
    app.post('/api/cloud-runner/renew', async c => send(c, runs.renew(cr(c), await c.req.json())))
    app.get('/api/cloud-runner/files', async c => send(c, await runs.workFiles(cr(c), 'tree', c.req.query('path'), 5)))
    app.get('/api/cloud-runner/file', async c => send(c, await runs.workFiles(cr(c), 'content', c.req.query('path'), 1)))
    app.post('/api/cloud-runner/finish', async c => send(c, runs.finish(cr(c), await c.req.json())))
    app.get('/api/cloud-runner/run', c => send(c, runs.run(cr(c))))
    const map = new Map<string, unknown>()
    const store = createMemoryStore({ kv: { get: k => map.get(k), put: (k, v) => { map.set(k, v) }, delete: k => { map.delete(k) } }, root: btoa('r'.repeat(32)), runner: 'runner-wf-alice', nowMs: () => nowMs })
    const home = new Map<string, string>()
    const started: string[][] = []
    /** One turn on a fresh sandbox (the run folder is new; the home holds only what the runner puts back). */
    const turn = async (result: string, said: string) => {
      home.clear()
      let session = ''
      const workspace: Workspace = {
        async prepare() {},
        async start(cmd) { started.push(cmd.argv); session = cmd.argv[cmd.argv.indexOf(cmd.argv.includes('--resume') ? '--resume' : '--session-id') + 1]; const p = `.claude/projects/-workspace-run/${session}.jsonl`; home.set(p, (home.get(p) ?? '') + said) },
        async poll() { return { state: 'exited', exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ result }) }), answer: null, stderrHead: '' } },
        async stop() {},
        async readHome(patterns) { const files = [...home.entries()].filter(([p]) => patterns.includes(p)).map(([path, text]) => ({ path, text })); return files.length ? { ok: true, files } : { ok: false, code: 'MISSING' } },
        async writeHome(files) { for (const f of files) home.set(f.path, f.text) },
      }
      const acb = createAcbHttp({ origin: 'http://acb.local', runnerKey: KEY, runnerId: 'runner-wf-alice', pass: starter.asked[0].pass, fetch: ((url: string, init: RequestInit) => app.request(String(url).replace('http://acb.local', ''), init)) as never })
      const machine = createRunMachine({ acb, workspace, cli: claudeProvider('t'.repeat(40)), deviceId: 'runner-wf-alice', nowMs: () => nowMs, log: createRunnerLog(() => {}), save: async () => {}, memory: store })
      let step: Step = await machine.begin(starter.asked[0].occurrenceId)
      for (let i = 0; i < 3 && step.kind === 'working'; i++) step = await machine.tick(step.run)
      return { step, home: new Map(home) }
    }
    const w = await work({ inputs: ['営業部/競合'] })
    starter.asked.length = 0
    await works.sweep(CO)
    expect((await turn('比較表 v1', '1回目の会話')).step).toMatchObject({ kind: 'ended', end: 'finished' })
    ok(followUp(alice, ok(works.get(alice, w.id)), '価格の列を足して'))
    starter.asked.length = 0
    await works.sweep(CO)
    const second = await turn('比較表 v2', '／2回目の会話')
    expect(second.step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(started[1]).toContain('--resume')
    expect([...second.home.values()]).toEqual(['1回目の会話／2回目の会話'])
    const v = ok(works.get(alice, w.id))
    expect(v).toMatchObject({ state: 'check', result: '比較表 v2', turn: 2 })
    expect(v.turns[1]).toMatchObject({ request: '価格の列を足して', result: '比較表 v2', note: null })
    // ACB keeps no conversation: nothing of it is in the database.
    expect(JSON.stringify(db.prepare('SELECT * FROM ai_work_turns WHERE work_id = ?').all(w.id))).not.toContain('会話')
  })
})
