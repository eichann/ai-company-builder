/**
 * ［続けて頼む］ (クラウド実行 付録F 「計算は使い捨て、会話は続く」): the requester adds a request to a 任せた仕事 waiting for its check;
 * it waits again as its next turn, goes on in the cloud only, and the member's runner is told this turn's request and which
 * conversation of its own it is to carry on. Without that conversation nothing is taken and nothing runs. The server runs no AI and keeps no conversation record of the AI's.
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
import { sqliteMemberRunners } from '../../src/adapters/sqlite/member-runners'
import { createAiRunService } from '../../src/services/ai-runs'
import { createRecordRunSubjects, runSubjectsByKind } from '../../src/services/run-subjects'
import { WORK_CONVERSATION_KEPT_MS, WORK_TURNS_MAX } from '../../../shared/core/works'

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
const memberRunners = sqliteMemberRunners(db)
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
  handoff: { connected: () => true, offer: o => dispatch.offerWork(o), conversationKept: async (co, user, id, conversation) => starter.conversationKept!(co, user, id, conversation) },
  transactions: sqliteTransactions(db),
  get followUps() { return flags.followUps },
})
dispatch = createCloudDispatch({
  companyData: sqliteCompanyData(db), deliveries, starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
  timeZoneOf: () => 'Asia/Tokyo', memberOf, aiStops: aiStops as never, limitsOf: co => companyCloudLimits(deliveries, co),
  workHeld: (co, id, lease) => works.cloudHolds(co, id, lease), workMayStart: (co, id) => works.runMayStart(co, id), workRunHolds: (co, id, run) => works.runHolds(co, id, run), log,
})
// The run core, with the works as a run's subject (as composition.ts wires it): each turn is answered by a run of it.
const aiRuns = createAiRunService({
  companyData: sqliteCompanyData(db), clock, ids: randomIds, transactions: sqliteTransactions(db), tokenDigest: sha256TokenDigest, aiStops: aiStops as never,
  subjects: runSubjectsByKind({ record: createRecordRunSubjects({ aiTurnOf: () => 'not-found' }), work: works.runSubjects }),
})
const runs = createCloudRuns({
  deliveries, runnerRemoved: id => memberRunners.removed(id), runs: aiRuns as never, jobRuns: services.jobRuns, clock, ids: randomIds, tokenDigest: sha256TokenDigest, runnerKey: () => KEY,
  memberOf, aiStops: aiStops as never, minutesText: (() => { throw new Error('not a work\'s') }) as never, shelfContent: (() => { throw new Error('not a work\'s') }) as never,
  nextNightAfterQuota: () => new Date(nowMs + 10 * 60 * 60_000).toISOString(),
  works: { ...works, claimable: d => dispatch.workClaimable(d) },
  transactions: sqliteTransactions(db), log,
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
/** A work whose first turn the cloud finished (its conversation kept as `conv-turn-1`): waiting for its check. */
const finishedWork = async (o: Record<string, unknown> = {}): Promise<Json> => {
  const w = await work(o)
  const claim = await claimed()
  ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '比較表 v1', conversation: 'conv-turn-1' }))
  return ok(works.get(alice, w.id))
}
/** A follow-up's answer, as a runner that carried `continued` on gives it. */
const answer = (claim: Json, result: string, conversation = `conv-turn-${claim.work.turn}`) => runs.finish(creds(claim.runToken), {
  generation: claim.run.generation, outcome: 'done', result, turn: claim.work.turn, continued: claim.work.followUp.conversation, conversation,
})
const kept = () => db.prepare('SELECT work_id, conversation_id FROM ai_work_conversations WHERE company_id = ?').all(CO)
const followUp = (who: typeof alice, w: Json, note = '価格の列を足してください', version = w.version) => works.followUp(who, w.id, { version, note })

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, CO, `${CO}-root`, TS)
  for (const [user, role] of [[alice.userId, 'member'], [bob.userId, 'member'], [owner.userId, 'owner']]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, role, TS, TS)
})

let runnerCount = 0
beforeEach(() => {
  // Alice has a runner (a new number: each test starts connected).
  db.prepare('DELETE FROM ai_cloud_member_runners WHERE company_id = ?').run(CO)
  memberRunners.numberFor(CO, alice.userId, `runner-wf-${++runnerCount}-alice`, clock.now())
  starter.kept = true
  starter.keptAsked.length = 0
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
    expect(code(await followUp(bob, w))).toBe('WORK_NOT_REQUESTER')
    expect(ok(await followUp(alice, w))).toMatchObject({ state: 'waiting', turn: 2 })
  })

  it('確認待ちでない仕事（待ち・動いている・止めた）には続けて頼めない', async () => {
    const w = await work()
    expect(w.can.followUp).toBe(false)
    expect(code(await followUp(alice, w))).toBe('WORK_STATE')
    await claimed()
    expect(code(await followUp(alice, ok(works.get(alice, w.id))))).toBe('WORK_STATE')
  })

  it('表示のあとに変わった仕事（2回押した）は断る', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    expect(code(await followUp(alice, w, 'もう一度'))).toBe('WORK_CHANGED')
    expect(ok(works.get(alice, w.id)).turn).toBe(2)
  })

  it('実行係が続きを扱えると運用者が入れるまで（CLOUD_RUNNER_FOLLOW_UPS）、続けて頼めない', async () => {
    const w = await finishedWork()
    flags.followUps = false
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(await followUp(alice, w))).toBe('WORK_FOLLOW_UP')
  })

  it('続けて頼んだ後に運用者がその設定を外したら、その回は渡さない（答えを断られるやり直しをくり返さない）。戻せば渡る', async () => {
    const w = await finishedWork()
    const asked = ok(await followUp(alice, w))
    flags.followUps = false
    starter.asked.length = 0
    await works.sweep(CO)
    expect(starter.asked).toEqual([])
    expect(works.runMayStart(CO, w.id)).toBe(false)
    expect(ok(works.get(alice, w.id)).line).toContain('続けて頼んだ分は、今は始められません。')
    // Not even offered: the work is not marked as refused, minute after minute.
    expect(ok(works.get(alice, w.id)).version).toBe(asked.version)
    flags.followUps = true
    await works.sweep(CO)
    expect(starter.asked).toHaveLength(1)
  })

  it('PCだけの仕事には続けて頼めない（続きはクラウドでしか動かない）', async () => {
    const w = await finishedWork()
    db.prepare("UPDATE ai_works SET place = 'pc', version = version + 1 WHERE company_id = ? AND id = ?").run(CO, w.id)
    const v = ok(works.get(alice, w.id))
    expect(v).toMatchObject({ state: 'check', can: { followUp: false } })
    expect(code(await followUp(alice, v))).toBe('WORK_FOLLOW_UP')
  })

  it(`続けて頼めるのは ${WORK_TURNS_MAX - 1} 回まで`, async () => {
    let w = await finishedWork()
    for (let turn = 2; turn <= WORK_TURNS_MAX; turn++) {
      w = ok(await followUp(alice, w, `${turn}回目の依頼`))
      // A day apart: the member's runs per day are the company's limit, not this test's.
      nowMs += 24 * 60 * 60_000
      const claim = await claimed()
      ok(answer(claim, `比較表 v${turn}`))
      w = ok(works.get(alice, w.id))
    }
    expect(w).toMatchObject({ turn: WORK_TURNS_MAX, can: { followUp: false } })
    expect(code(await followUp(alice, w))).toBe('WORK_TURNS')
  })

  it('仕事が読むフォルダを本人が今読めなければ、続けて頼めない（クラウドが受けられず待つだけになる）', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('wf-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'wf-r-secret', 'wf-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    const w = await finishedWork({ inputs: ['人事部/秘密'] })
    expect(w.can.followUp).toBe(true)
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(await followUp(alice, w))).toBe('WORK_FOLLOW_UP')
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
    expect(code(await followUp(alice, w))).toBe('WORK_FOLLOW_UP')
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id IN ('wf-r-secret', 'wf-r-secret-bob')`).run(CO)
  })

  it('依頼の文が無い・長すぎるものは断る', async () => {
    const w = await finishedWork()
    expect(code(await followUp(alice, w, ''))).toBe('BAD_WORK')
    expect(code(await followUp(alice, w, 'あ'.repeat(1001)))).toBe('BAD_WORK')
  })
})

describe('続けて頼むと、次の回として待ちに戻り、クラウドだけで続く', () => {
  it('前の回のできたものは回に残り、今のできたものと進み具合は空になる', async () => {
    const w = await finishedWork()
    const v = ok(await followUp(alice, w))
    expect(v).toMatchObject({ state: 'waiting', result: null, progress: null, turn: 2 })
    expect(v.line).toBe('続けて頼んだ内容で、クラウドが続きを始めるのを待っています。PCを閉じていても進みます。')
    expect(v.turns).toEqual([
      { turn: 1, request: null, result: '比較表 v1' },
      { turn: 2, request: '価格の列を足してください', result: null },
    ])
  })

  it('次の回は新しい実行が答え、実行係には今回の依頼と、続ける会話だけが渡る。前の回のできたものは回に移り、2か所には残らない', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w, '価格の列を足して'))
    const second = await claimed()
    expect(second.work).toMatchObject({ turn: 2, followUp: { request: '価格の列を足して', conversation: 'conv-turn-1' } })
    ok(answer(second, '比較表 v2'))
    const done = ok(works.get(alice, w.id))
    expect(done).toMatchObject({ state: 'check', result: '比較表 v2', turn: 2 })
    expect(done.turns).toEqual([{ turn: 1, request: null, result: '比較表 v1' }, { turn: 2, request: '価格の列を足して', result: null }])
    ok(await followUp(alice, done, '並びを価格順に'))
    const third = await claimed()
    expect(third.run.id).not.toBe(second.run.id)
    expect(third.work).toMatchObject({ turn: 3, followUp: { request: '並びを価格順に', conversation: 'conv-turn-2' } })
    expect(ok(works.get(alice, w.id)).turns[1]).toEqual({ turn: 2, request: '価格の列を足して', result: '比較表 v2' })
  })

  it('途中で返された試みのあとは、同じ会話からやり直す（次に続けるのは、答えた試みの会話だけ）', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    const tryA = await claimed()
    ok(runs.finish(creds(tryA.runToken), { generation: 1, outcome: 'failed', conversation: 'conv-try-a', failure: { class: 'temporary', code: 'CLI_FAILED' } }))
    nowMs += 6 * 60_000
    const tryB = await claimed()
    expect(tryB.work.followUp.conversation).toBe('conv-turn-1')
    ok(answer(tryB, '比較表 v2', 'conv-try-b'))
    expect(kept()).toEqual([{ work_id: w.id, conversation_id: 'conv-try-b' }])
  })

  it('承認や送信のしるしは次の回に引き継がれない（どの回の実行も、承認のしるしを持てない）', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    const claim = await claimed()
    const run = sqliteCompanyData(db).forCompany(CO).aiRuns.byId(claim.run.id)!
    expect(works.runSubjects.bindsTokens!(alice as never, run as never)).toBe(false)
    expect(works.runSubjects.routeRefusal!(alice as never, run as never, {} as never)).not.toBeNull()
    expect(Object.keys(claim.work.followUp).sort()).toEqual(['conversation', 'request'])
  })

  it('最初の回の引き受けには続きが無い（turn 1、followUp なし）', async () => {
    await work()
    const claim = await claimed()
    expect(claim.work).toMatchObject({ turn: 1, followUp: null })
  })
})

describe('2回目からの終わりは、その会話を続けた実行係のものだけ受ける', () => {
  it('回と続けた会話を言わない終わり（続きを知らない実行係・最初からやり直した答え）は受けず、仕事は動いたまま', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    const claim = await claimed()
    const said = (extra: Json) => code(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: 'x', ...extra }))
    expect(said({})).toBe('RUN_SUPERSEDED')
    expect(said({ turn: 1, continued: 'conv-turn-1' })).toBe('RUN_SUPERSEDED')
    expect(said({ turn: 2 })).toBe('RUN_SUPERSEDED')
    expect(said({ turn: 2, continued: 'conv-other' })).toBe('RUN_SUPERSEDED')
    db.prepare('DELETE FROM ai_work_conversations WHERE company_id = ?').run(CO)
    expect(said({ turn: 2, continued: null })).toBe('RUN_SUPERSEDED')
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', result: null })
  })
})

describe('回の文は、仕事の「できたもの」と同じ決まりで見え、同じように消える', () => {
  it('確かめる人には最新のできたものだけが見え、続けて頼んだことも前の回も見えない', async () => {
    const w = await finishedWork({ checker: bob.userId })
    ok(await followUp(alice, w))
    ok(answer(await claimed(), '比較表 v2'))
    expect(ok(works.get(bob, w.id))).toMatchObject({ result: '比較表 v2', turns: [] })
  })

  it('前の回のできたものも、今のできたものと同じく、頼んだ人がフォルダを今読める間だけ見える', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('wf-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT OR REPLACE INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'wf-r-secret', 'wf-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    const w = await finishedWork({ inputs: ['人事部/秘密'] })
    ok(await followUp(alice, w))
    expect(ok(works.get(alice, w.id)).turns[0]).toMatchObject({ turn: 1, result: '比較表 v1' })
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
    expect(ok(works.get(alice, w.id)).turns.map((t: Json) => t.result)).toEqual([null, null])
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'wf-r-secret'`).run(CO)
  })

  it('会社を消すと、回も会話の手がかりも仕事と一緒に消える', () => {
    const co = 'wf-gone'
    db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(co, co, co, alice.userId, TS, TS)
    db.prepare("INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-gone', ?, ?, 'member', ?, ?)").run(alice.userId, co, TS, TS)
    memberRunners.numberFor(co, alice.userId, 'runner-wf-gone', TS)
    db.prepare(`INSERT INTO ai_works (${'company_id, id, user_id, title, goal, inputs, done_when, checker_id, place, kind, source, state, result, version, created_at, updated_at'})
      SELECT ?, id, user_id, title, goal, '[]', done_when, user_id, place, kind, source, 'check', 'v1', 1, created_at, updated_at FROM ai_works WHERE company_id = ? LIMIT 1`).run(co, CO)
    const { id } = db.prepare('SELECT id FROM ai_works WHERE company_id = ?').get(co) as { id: string }
    const repo = sqliteWorks(db)
    repo.keepConversation(co, id, 'conv-turn-1', TS)
    expect(repo.followUp(co, id, 1, '足して', TS)).toBe(true)
    const rows = () => ['ai_works', 'ai_work_turns', 'ai_work_conversations'].map(t => (db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE company_id = ?`).get(co) as { n: number }).n)
    expect(rows()).toEqual([1, 2, 1])
    db.prepare('DELETE FROM companies WHERE id = ?').run(co)
    expect(rows()).toEqual([0, 0, 0])
  })
})

describe('前のやりとりが残っていない仕事は、続けて頼めず、頼んだあとでも始めない（最初からやり直して続けたふりをしない）', () => {
  const ENDED = '続けて頼んだ分は、前のやりとりがもう残っていないため、始められません。［止める］を押して、新しく頼み直してください。'
  const neverStarts = async (id: string) => {
    starter.asked.length = 0
    await works.sweep(CO)
    expect(starter.asked).toEqual([])
    expect(works.runMayStart(CO, id)).toBe(false)
    expect(ok(works.get(alice, id))).toMatchObject({ state: 'waiting', line: ENDED, can: { stop: true } })
  }

  it('実行係が残したと言わなかった仕事（8MB を超えた・残せなかった・今までの実行係）には出さない', async () => {
    const w = await work()
    const claim = await claimed()
    ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '比較表 v1', conversation: 'x' }))
    const v = ok(works.get(alice, w.id))
    expect(v).toMatchObject({ state: 'check', result: '比較表 v1', can: { followUp: false } })
    expect(code(await followUp(alice, v))).toBe('WORK_CONVERSATION_ENDED')
    expect(starter.keptAsked).toEqual([])
  })

  it('前の回の会話は、次の回が残せなかったら続きに使わない', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    const claim = await claimed()
    ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: 'v2', turn: 2, continued: 'conv-turn-1' }))
    expect(kept()).toEqual([])
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
  })

  it('つながりを切ると手がかりも消え、つなぎ直しても続けて頼めない', async () => {
    const w = await finishedWork()
    expect(w.can.followUp).toBe(true)
    memberRunners.disconnect(CO, alice.userId)
    expect(kept()).toEqual([])
    memberRunners.numberFor(CO, alice.userId, `runner-wf-again-${runnerCount}`, clock.now())
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(await followUp(alice, w))).toBe('WORK_CONVERSATION_ENDED')
  })

  it('続けて頼んだあと、始まる前につながりを切ったら、その回は始めず、前回のできたものは残る', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    memberRunners.disconnect(CO, alice.userId)
    memberRunners.numberFor(CO, alice.userId, `runner-wf-again-${runnerCount}`, clock.now())
    await neverStarts(w.id)
    ok(works.stop(alice, w.id))
    expect(ok(works.get(alice, w.id)).turns[0].result).toBe('比較表 v1')
  })

  it('残しておく期間（7日）を過ぎたら出さず、断り、待っている回も始めず、手がかりも消える', async () => {
    const w = await finishedWork()
    const other = await finishedWork()
    ok(await followUp(alice, other))
    nowMs += WORK_CONVERSATION_KEPT_MS - 1
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(true)
    nowMs += 1
    expect(ok(works.get(alice, w.id)).can.followUp).toBe(false)
    expect(code(await followUp(alice, w))).toBe('WORK_CONVERSATION_ENDED')
    await neverStarts(other.id)
    expect(kept()).toEqual([])
  })

  it('動いている間に期間が過ぎても、その回の答えは受ける', async () => {
    const w = await finishedWork()
    nowMs += WORK_CONVERSATION_KEPT_MS - 1000
    ok(await followUp(alice, w))
    const claim = await claimed()
    nowMs += 2000
    await works.sweep(CO)
    ok(answer(claim, '比較表 v2'))
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', result: '比較表 v2', can: { followUp: true } })
  })

  it('受ける前に、実行係に続けられるか尋ねる。続けられない（つなぎ直して別の AI になった等）なら断って手がかりを消す', async () => {
    const w = await finishedWork()
    starter.kept = false
    expect(code(await followUp(alice, w))).toBe('WORK_CONVERSATION_ENDED')
    expect(starter.keptAsked).toEqual(['conv-turn-1'])
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', turn: 1, result: '比較表 v1', can: { followUp: false } })
    expect(kept()).toEqual([])
  })

  it('実行係が答えない（尋ね方を知らない今までの実行係も）なら受けない。手がかりは残り、あとで押せる', async () => {
    const w = await finishedWork()
    starter.kept = null
    expect(code(await followUp(alice, w))).toBe('WORK_CONVERSATION_UNKNOWN')
    starter.kept = true
    ok(await followUp(alice, w))
  })

  it('実行係に尋ねている間に、つながりを切った・止めたなら受けない', async () => {
    const w = await finishedWork()
    const asked = followUp(alice, w)
    memberRunners.disconnect(CO, alice.userId)
    expect(code(await asked)).toBe('WORK_CONVERSATION_ENDED')
    const second = await (async () => { memberRunners.numberFor(CO, alice.userId, `runner-wf-again-${runnerCount}`, clock.now()); return finishedWork() })()
    const pressed = followUp(alice, second)
    ok(works.stop(alice, second.id))
    expect(code(await pressed)).toBe('WORK_CHANGED')
  })

  it('頼みを受けたあと、始める前にも尋ねる。続けられなくなっていたら始めずに伝え、答えが無ければ待つ', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    starter.asked.length = 0
    starter.kept = null
    await works.sweep(CO)
    expect(starter.asked).toEqual([])
    expect(kept()).toHaveLength(1)
    starter.kept = false
    await works.sweep(CO)
    expect(kept()).toEqual([])
    starter.kept = true
    await neverStarts(w.id)
  })

  it('引き受けた実行係が「もう無い」と返したら、何も動かさずにそう伝える', async () => {
    const w = await finishedWork()
    ok(await followUp(alice, w))
    const claim = await claimed()
    ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'CONVERSATION_GONE' } }))
    expect(kept()).toEqual([])
    nowMs += 60 * 60_000
    await neverStarts(w.id)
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
