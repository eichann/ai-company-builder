/**
 * 任せた仕事 through the cloud dispatch (#1348's `WorkCloudHandoff`, services/jobs/cloud-dispatch.ts `offerWork`,
 * services/jobs/cloud-runs.ts): the works service offers a work; the dispatch reserves and starts the member's runner — at any
 * time of day by default (the company's window for works), within the member's runs at once and per day — and the runner's
 * route takes the work's way back (its hold, its turn, its end). The server runs no AI. Each test names the decision it
 * guards; each guard was broken once and its test failed.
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
import { sqliteMemberRunners } from '../../src/adapters/sqlite/member-runners'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds, sha256TokenDigest } from '../../src/adapters/system'
import { createCloudDispatch } from '../../src/services/jobs/cloud-dispatch'
import { createCloudRuns } from '../../src/services/jobs/cloud-runs'
import { companyCloudLimits, createCloudHandover } from '../../src/services/jobs/cloud-handover'
import { createAiRunService } from '../../src/services/ai-runs'
import { createRecordRunSubjects, runSubjectsByKind } from '../../src/services/run-subjects'
import { fakeCloudRunnerStarter } from '../helpers/fake-cloud-runner-starter'
import { Hono, type Context } from 'hono'
import { createAcbHttp } from '../../../runner/src/acb-http'
import { claudeProvider } from '../../../runner/src/cli'
import { createRunnerLog } from '../../../runner/src/log'
import { createRunMachine, type Step } from '../../../runner/src/run-machine'
import type { Workspace } from '../../../runner/src/ports'
import { CLOUD_RUNNER_HEADERS } from '../../../shared/types/cloud-runner'
import { WORK_BLOCKED_WORDS, WORK_KINDS, WORK_PLACES } from '../../../shared/core/works'
import { WORK_CLOUD_RUN_STEP } from '../../../shared/core/ai-runs'
import { execFileSync } from 'child_process'
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { runnerCompanyFiles } from '../../src/adapters/company-files'
import { createPrivateFolder } from '../../src/adapters/private-folders'
import { privateRepoPath } from '../../src/lib/private-folders'
import { makeTempDir } from '../../shared/testing/temp-dirs'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const CO = 'cw-co'
const TS = '2026-12-20T00:00:00.000Z'
const KEY = 'k'.repeat(40)
const alice = { companyId: CO, userId: 'u-cw-alice', role: 'member' as const }
const owner = { companyId: CO, userId: 'u-cw-owner', role: 'owner' as const }

let nowMs = Date.parse('2026-12-20T03:00:00.000Z') // 12:00 in Tokyo: daytime
const clock = { now: () => new Date(nowMs).toISOString(), nowMs: () => nowMs }
let stops: Record<string, { all: boolean; tools: string[] }> = {}
const log = { info: () => {}, warn: () => {} }
const memberRunners = sqliteMemberRunners(db)
const deliveries = sqliteCloudDeliveries(db)
const starter = fakeCloudRunnerStarter(r => ({ accepted: true, runnerId: memberRunners.numberOf(CO, r.userId) ?? 'runner-cw-alice', externalStartId: `start-${r.deliveryId}` }))
const aiStops = (who: { userId: string }) => stops[who.userId] ?? { all: false, tools: [] }
const memberOf = (companyId: string, userId: string) => services.access.memberOf(companyId, userId)

// The works service and the dispatch, each bound to the other (as composition.ts does).
// eslint-disable-next-line prefer-const
let dispatch: ReturnType<typeof createCloudDispatch>
const works = createWorkService({
  works: sqliteWorks(db), memberships: sqliteMembershipRepository(db), companyData: sqliteCompanyData(db), clock, ids: randomIds,
  aiStops, placeExists: async () => true, log: log as never, memberOf, transactions: sqliteTransactions(db),
  endRun: (co, id, code) => aiRuns.endOf(co, { kind: 'work', id }, WORK_CLOUD_RUN_STEP, code),
  handoff: { connected: () => true, offer: o => dispatch.offerWork(o) },
})
dispatch = createCloudDispatch({
  companyData: sqliteCompanyData(db), deliveries, starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
  timeZoneOf: () => 'Asia/Tokyo', memberOf, aiStops: aiStops as never, limitsOf: co => companyCloudLimits(deliveries, co),
  workHeld: (co, id, lease) => works.cloudHolds(co, id, lease), workMayStart: (co, id) => works.runMayStart(co, id), workRunHolds: (co, id, run) => works.runHolds(co, id, run), log,
})
// The run core, with the works as a run's subject (as composition.ts wires it): a work's run is a run of it.
const aiRuns = createAiRunService({
  companyData: sqliteCompanyData(db), clock, ids: randomIds, transactions: sqliteTransactions(db), tokenDigest: sha256TokenDigest, aiStops: aiStops as never,
  subjects: runSubjectsByKind({ record: createRecordRunSubjects({ aiTurnOf: () => 'not-found' }), work: works.runSubjects }),
})
const runs = createCloudRuns({
  deliveries, runs: aiRuns as never, jobRuns: services.jobRuns, clock, ids: randomIds, tokenDigest: sha256TokenDigest, runnerKey: () => KEY, runnerRemoved: memberRunners.removed,
  memberOf, aiStops: aiStops as never, minutesText: (() => { throw new Error('not a work\'s') }) as never, shelfContent: (() => { throw new Error('not a work\'s') }) as never,
  nextNightAfterQuota: () => new Date(nowMs + 10 * 60 * 60_000).toISOString(),
  works: { cloudMayContinue: works.cloudMayContinue, cloudTurn: works.cloudTurn, cloudReturned: works.cloudReturned, claimable: d => dispatch.workClaimable(d), cloudReaders: works.cloudReaders, runTurn: works.runTurn, runReaders: works.runReaders, runHolds: works.runHolds, runGaveBack: works.runGaveBack },
  transactions: sqliteTransactions(db), log,
  // The member's own view of the company files is lib/company-files.ts's (tested there); here what it would answer.
  companyFiles: {
    tree: async (_m, path) => { filesAsked.push(`tree:${path}`); return { commit: 'c', path, entries: FOLDER_FILES.filter(f => f.startsWith(`${path}/`)).map(f => ({ name: f.split('/').pop(), path: f, type: 'file', size: 10 })), truncated: false } },
    content: async (_m, path) => { filesAsked.push(`file:${path}`); whileReading(); return { commit: 'c', path, size: 10, startLine: 1, endLine: 1, hasMore: false, truncated: false, content: `${path} の本文` } },
  },
})
const filesAsked: string[] = []
/** What happens elsewhere while a file is read. */
let whileReading = () => {}
const FOLDER_FILES = ['営業部/競合/A社.md', '営業部/競合/B社.md']
const creds = (pass: string) => ({ key: KEY, runnerId: 'runner-cw-alice', authorization: `Bearer ${pass}` })

const ok = <T>(r: { ok: true; value: T } | { ok: false; body: unknown }): T => {
  if (!r.ok) throw new Error(JSON.stringify(r.body))
  return r.value
}
const work = async (o: Record<string, unknown> = {}): Promise<Json> => ok(await works.create(alice, {
  title: '競合30社の比較表', goal: '競合30社を調べて比較表にする', inputs: [], doneWhen: '30社の比較表がある', place: 'cloud', kind: 'company', source: 'chat', confirm: true, ...o,
}))
const workDeliveries = () => db.prepare("SELECT * FROM ai_cloud_deliveries WHERE company_id = ? AND subject_kind = 'work' ORDER BY created_at, rowid").all(CO) as Json[]
const setLimits = (l: Record<string, unknown>) => db.prepare('INSERT INTO ai_cloud_limits (company_id, limits, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (company_id) DO UPDATE SET limits = excluded.limits').run(CO, JSON.stringify(l), owner.userId, TS)

beforeAll(() => {
  initDatabase()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(CO, CO, CO, owner.userId, TS, TS)
  db.prepare("INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES (?, ?, '', 'company', ?)").run(`${CO}-root`, CO, TS)
  db.prepare("INSERT INTO scope_rules (id, company_id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, ?, ?, 'everyone', NULL, 1, 1, ?)").run(`${CO}-root-r`, CO, `${CO}-root`, TS)
  for (const [user, role] of [[alice.userId, 'member'], [owner.userId, 'owner']]) db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${user}`, user, CO, role, TS, TS)
  memberRunners.numberFor(CO, alice.userId, 'runner-cw-alice', TS)
})

beforeEach(() => {
  db.prepare("UPDATE ai_works SET state = 'stopped', runner = NULL WHERE company_id = ? AND state NOT IN ('done', 'stopped', 'dropped')").run(CO)
  for (const t of ['ai_cloud_deliveries', 'ai_cloud_limits', 'ai_cloud_quota_waits']) db.prepare(`DELETE FROM ${t} WHERE company_id = ?`).run(CO)
  nowMs += 24 * 60 * 60_000
  stops = {}
  starter.asked.length = 0
})

describe('任せた仕事は、クラウドへ配る仕組みに乗って本人の実行係へ渡る（サーバーでは動かさない）', () => {
  it('昼でも渡り、実行係は仕事の中身を受け取り、終わると確かめる人の確認を待つ', async () => {
    const w = await work()
    await works.sweep(CO)
    // Offered, not held: the runner's claim takes it through the run core.
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting' })
    expect(workDeliveries()).toMatchObject([{ occurrence_id: w.id, state: 'started', user_id: alice.userId, lease_id: null }])
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(claim).toMatchObject({ kind: 'work', run: { generation: 1 }, work: { workId: w.id, goal: '競合30社を調べて比較表にする', doneWhen: '30社の比較表がある' } })
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
    expect(ok(runs.renew(creds(claim.runToken), { generation: 1 }))).toMatchObject({ run: { id: claim.run.id, generation: 1 } })
    expect(ok(runs.stop(creds(claim.runToken)))).toEqual({ stopped: false })
    expect(ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '30社の比較表', progress: { done: 30, total: 30, unit: '社', step: '比較表' } }))).toMatchObject({ run: { state: 'done' } })
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', runner: null })
    expect(workDeliveries()[0]).toMatchObject({ state: 'ended', outcome_code: 'FINISHED' })
    // A lost answer is looked up, never sent twice.
    expect(ok(runs.run(creds(claim.runToken)))).toMatchObject({ run: { state: 'done' } })
  })

  it('仕事を夜だけにする会社の設定なら、昼は渡さない（仕事は待ちに戻る）', async () => {
    setLimits({ worksNightOnly: true })
    const w = await work()
    await works.sweep(CO)
    expect(workDeliveries()).toEqual([])
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting' })
  })

  it('1日の上限・同時の数は、予定の仕事と同じ会社の数え方で数える', async () => {
    setLimits({ runsPerDayPerMember: 1 })
    await work()
    await work({ title: '別の調べもの' })
    await works.sweep(CO)
    expect(workDeliveries()).toHaveLength(1)
    expect(starter.asked).toHaveLength(1)
  })

  it('同じ仕事のお願いを2回されても（答えが消えた・次の見回り）、開いている配る予約は1つ', async () => {
    const w = await work()
    await works.sweep(CO)
    expect(await dispatch.offerWork({ companyId: CO, userId: alice.userId, workId: w.id })).toEqual({ taken: true, already: true })
    await works.sweep(CO)
    expect(workDeliveries()).toHaveLength(1)
  })

  it('本人が［止める］を押した仕事は、実行係の延長も結果も断られ、配る予約は閉じる', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    ok(works.stop(alice, w.id))
    expect(runs.renew(creds(claim.runToken), { generation: 1 })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(ok(runs.stop(creds(claim.runToken)))).toEqual({ stopped: true })
    expect(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '結果' })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    // Looked up before the settle: a stopped run never answers "done".
    expect(runs.run(creds(claim.runToken)).ok).toBe(false)
    dispatch.scan(CO)
    expect(workDeliveries()[0]).toMatchObject({ state: 'ended', outcome_code: 'RUN_ENDED' })
    // Its run ended with it: no open run is left behind, and the stop is not a finish.
    expect(db.prepare("SELECT state, closed_at IS NOT NULL AS closed FROM ai_runs WHERE company_id = ? AND subject_kind = 'work' AND record_id = ?").get(CO, w.id)).toEqual({ state: 'done', closed: 1 })
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'stopped', result: null })
    expect(runs.run(creds(claim.runToken)).ok).toBe(false)
  })

  it('会社を離れた人の実行係の番号は、離れる前に渡した合言葉も、引き受けた仕事の印も通らない（戻ってきたあとも）', async () => {
    const carol = { companyId: CO, userId: 'u-cw-carol', role: 'member' as const }
    const join = () => { db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('m-carol', carol.userId, CO, 'member', TS, TS) }
    join()
    const old = memberRunners.numberFor(CO, carol.userId, 'm-old-number-of-carol', TS)
    const oldCreds = (pass: string) => ({ key: KEY, runnerId: old, authorization: `Bearer ${pass}` })
    const asCarol = async (title: string) => ok(await works.create(carol, { title, goal: '調べる', inputs: [], doneWhen: '表がある', place: 'cloud', kind: 'company', source: 'chat', confirm: true })) as Json
    setLimits({ runsAtOncePerMember: 2 })
    ok(await works.create(carol, { title: '1つめ', goal: '調べる', inputs: ['営業部/競合'], doneWhen: '表がある', place: 'cloud', kind: 'company', source: 'chat', confirm: true }))
    await works.sweep(CO)
    const claim = ok(await runs.claim(oldCreds(starter.asked[0].pass)) as never) as Json
    expect(ok(runs.stop(oldCreds(claim.runToken)))).toEqual({ stopped: false })
    await asCarol('2つめ')
    await works.sweep(CO)
    expect(starter.asked).toHaveLength(2)
    // They leave while a file is being read: what was read is not handed over.
    expect((await runs.workFiles(oldCreds(claim.runToken), 'content', '営業部/競合/A社.md', 1)).ok).toBe(true)
    whileReading = () => { ok(services.companies.removeMember(owner, carol.userId) as never) }
    expect(await runs.workFiles(oldCreds(claim.runToken), 'content', '営業部/競合/A社.md', 1)).toMatchObject({ ok: false, body: { code: 'RUNNER_UNKNOWN' } })
    whileReading = () => {}
    join()
    expect(await runs.claim(oldCreds(starter.asked[1].pass))).toMatchObject({ ok: false, body: { code: 'RUNNER_UNKNOWN' } })
    expect(runs.finish(oldCreds(claim.runToken), { generation: 1, outcome: 'done', result: '結果' })).toMatchObject({ ok: false, body: { code: 'RUNNER_UNKNOWN' } })
    db.prepare("DELETE FROM memberships WHERE id = 'm-carol'").run()
  })

  it('管理者が AI を止めた人は、仕事は断られたまま、つないだ実行係の番号は残る（消す印も付かない）', async () => {
    await work()
    await works.sweep(CO)
    // The admin's own stop (services/agent-stops.ts), as the runner's route reads it.
    ok(services.agentStops.stop(owner, { userId: alice.userId }) as never)
    stops = { [alice.userId]: services.agentStops.policyFor(alice) }
    expect(await runs.claim(creds(starter.asked[0].pass))).toMatchObject({ ok: false, body: { code: 'AI_STOPPED' } })
    expect(memberRunners.numberOf(CO, alice.userId)).toBe('runner-cw-alice')
    expect(memberRunners.removed('runner-cw-alice')).toBe(false)
    for (const s of (ok(services.agentStops.get(owner) as never) as Json).active) services.agentStops.release(owner, s.id)
  })

  it('仕事の配る予約では、自動の仕事の道（Skill・議事録・段）は通らない', async () => {
    await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(runs.skill(creds(claim.runToken))).toMatchObject({ ok: false, body: { code: 'DELIVERY_GONE' } })
    expect(runs.steps(creds(claim.runToken), { generation: 1, key: 'm', note: 'x' })).toMatchObject({ ok: false, body: { code: 'DELIVERY_GONE' } })
  })

  it('使える量が尽きたら、仕事は保存した分を持って待ちに戻り、その人には配らない', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(runs.quotaWait(creds(claim.runToken), { generation: 1 }).ok).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting' })
    nowMs += 5 * 60_000
    await works.sweep(CO)
    expect(workDeliveries()).toHaveLength(1)
  })
})

describe('配る予約と仕事の受け持ちの境目（Codex の点検）', () => {
  it('仕事の受け持ちの時間が切れた実行係は、延長も結果も通らない（見回りの前でも）', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    nowMs += 16 * 60_000 // the work's cloud hold (15 minutes) lapsed; no sweep yet
    expect(runs.renew(creds(claim.runToken), { generation: 1 })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '結果' })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
  })

  it('起動の答えより先に実行係が引き受けていたら、答えが無くても渡ったものとして扱い、PC には戻さない', async () => {
    const w = await work()
    starter.script = r => { void runs.claim(creds(r.pass)); return 'no-answer' }
    try {
      await works.sweep(CO)
    } finally {
      starter.script = r => ({ accepted: true, runnerId: 'runner-cw-alice', externalStartId: `start-${r.deliveryId}` })
    }
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
    expect(workDeliveries()[0]).toMatchObject({ state: 'claimed' })
  })

  it('日をまたいで引き受けようとしても、その日の上限と時間帯で確かめ直す（前の日の数で通さない）', async () => {
    nowMs = Date.parse('2026-12-31T21:59:00.000Z') // 06:59 in Tokyo: counted against the day that is ending
    await work()
    await works.sweep(CO)
    expect(workDeliveries()).toMatchObject([{ state: 'started' }])
    nowMs += 2 * 60_000 // 07:01: another day
    expect(await runs.claim(creds(starter.asked[0].pass))).toMatchObject({ ok: false, body: { code: 'DELIVERY_GONE' } })
  })

  it('完了で「使える量が尽きた」と言われたら、待ちに戻すだけでなく、その人の待ちも残す', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'QUOTA_WAIT' } }).ok).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting' })
    expect(deliveries.quotaWaitUntil(CO, alice.userId)).not.toBeNull()
    expect(workDeliveries()[0]).toMatchObject({ state: 'quota_wait' })
  })
})

describe('読めなくなったフォルダは、実行係に名前を出さない', () => {
  it('頼んだ後で本人がそのフォルダを読めなくなったら、クラウドは仕事を引き受けず、フォルダの名前も渡さない', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('cw-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-secret', 'cw-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    const w = await work({ inputs: ['人事部/秘密'] })
    await works.sweep(CO)
    expect(workDeliveries()).toHaveLength(1)
    // She loses the folder before her runner claims.
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
    const claim = await runs.claim(creds(starter.asked[0].pass))
    expect(claim).toMatchObject({ ok: false, body: { code: 'DELIVERY_GONE' } })
    expect(JSON.stringify(claim)).not.toContain('秘密')
    expect(works.runMayStart(CO, w.id)).toBe(false)
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
  })

  it('読めるうちは、そのフォルダが仕事の中身として渡る', async () => {
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('cw-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-secret', 'cw-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    await work({ inputs: ['人事部/秘密'] })
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(claim.work.inputs).toEqual(['人事部/秘密'])
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
  })
})

describe('実行係は、仕事が名指した会社のフォルダだけを、本人の読める範囲で読み、仕事を終わりまで運ぶ', () => {
  it('仕事のフォルダの外・「..」・別のフォルダは読めない', async () => {
    await work({ inputs: ['営業部/競合'] })
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect((await runs.workFiles(creds(claim.runToken), 'tree', '営業部/競合', 2)).ok).toBe(true)
    expect((await runs.workFiles(creds(claim.runToken), 'content', '営業部/競合/A社.md', 1)).ok).toBe(true)
    for (const path of ['営業部', '経理部/給与', '営業部/競合/../../経理部', '営業部/競合2/x.md', '']) {
      expect(await runs.workFiles(creds(claim.runToken), 'content', path, 1), path).toMatchObject({ ok: false, body: { code: 'MEETING_NOT_IN_TURN' } })
    }
  })

  it('端から端まで：実行係の本物の中身が、仕事のフォルダを読み、できたものを仕事に残し、確かめる人の確認待ちになる（会社のフォルダには書かない）', async () => {
    const w = await work({ inputs: ['営業部/競合'] })
    await works.sweep(CO)
    filesAsked.length = 0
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
    const put: string[] = []
    const workspace: Workspace = {
      async prepare(files) { for (const f of files) put.push(`${f.path}\n${new TextDecoder().decode(f.bytes)}`) },
      async start() {},
      async poll() { return { state: 'exited', exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: '{"result": "A社とB社の比較表：価格はA社が安い。"}' }), answer: null, stderrHead: '' } },
      async stop() {},
    }
    const acb = createAcbHttp({ origin: 'http://acb.local', runnerKey: KEY, runnerId: 'runner-cw-alice', pass: starter.asked[0].pass, fetch: ((url: string, init: RequestInit) => app.request(String(url).replace('http://acb.local', ''), init)) as never })
    const machine = createRunMachine({ acb, workspace, cli: claudeProvider('t'.repeat(40)), deviceId: 'runner-cw-alice', nowMs: () => nowMs, log: createRunnerLog(() => {}), save: async () => {} })
    let step: Step = await machine.begin(w.id)
    for (let i = 0; i < 3 && step.kind === 'working'; i++) step = await machine.tick(step.run)
    expect(step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(filesAsked).toEqual(['tree:営業部/競合', 'file:営業部/競合/A社.md', 'file:営業部/競合/B社.md'])
    expect(put.some(p => p.startsWith('inputs/files/営業部/競合/A社.md') && p.includes('営業部/競合/A社.md の本文'))).toBe(true)
    expect(put.some(p => p.startsWith('inputs/00-work.md') && p.includes('競合30社を調べて比較表にする'))).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', result: 'A社とB社の比較表：価格はA社が安い。' })
  })

  it('できたものの無い「終わった」は受けない（仕事は動いたまま）', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done' })).toMatchObject({ ok: false, body: { code: 'WORK_NO_RESULT' } })
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', result: null })
    // The run did not move either: the runner may still send its result.
    expect(ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '結果' }))).toMatchObject({ run: { state: 'done' } })
  })
})

describe('できたものを読める人', () => {
  it('確かめる人も頼んだ人も、仕事のフォルダを今読めるときだけ、できたものを読める', async () => {
    db.prepare(`INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-u-cw-bob', 'u-cw-bob', ?, 'member', ?, ?)`).run(CO, TS, TS)
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('cw-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id IN ('cw-r-secret', 'cw-r-secret-bob')`).run(CO)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-secret', 'cw-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-secret-bob', 'cw-s-secret', 'user', 'u-cw-bob', 1, 0, ?)`).run(CO, TS)
    const w = await work({ inputs: ['人事部/秘密'], checker: 'u-cw-bob' })
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '秘密の資料のまとめ' }))).toBeTruthy()
    const bob = { companyId: CO, userId: 'u-cw-bob', role: 'member' as const }
    expect(ok(works.get(alice, w.id))).toMatchObject({ result: '秘密の資料のまとめ' })
    expect(ok(works.get(bob, w.id))).toMatchObject({ state: 'check', result: '秘密の資料のまとめ' })
    // Bob is taken out of the folder: he no longer reads what was made from it.
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret-bob'`).run(CO)
    expect(ok(works.get(bob, w.id))).toMatchObject({ state: 'check', result: null })
    expect(ok(works.list(bob, 'check')).works.find(x => x.id === w.id)).toMatchObject({ result: null })
    // Alice is taken out of the folder too: she no longer reads it either (on her list or her phone).
    expect(ok(works.list(alice, 'mine')).works.find(x => x.id === w.id)).toMatchObject({ result: '秘密の資料のまとめ' })
    db.prepare(`UPDATE scope_rules SET can_read = 0 WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', result: null })
    expect(ok(works.list(alice, 'mine')).works.find(x => x.id === w.id)).toMatchObject({ result: null })
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
  })

  it('確かめる人が仕事のフォルダを読めないなら、クラウドは仕事を引き受けない（できても見せられない物を作らない）', async () => {
    db.prepare(`INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-u-cw-bob', 'u-cw-bob', ?, 'member', ?, ?)`).run(CO, TS, TS)
    db.prepare(`INSERT OR IGNORE INTO scopes (id, company_id, path, kind, created_at) VALUES ('cw-s-secret', ?, '人事部/秘密', 'folder', ?)`).run(CO, TS)
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id IN ('cw-r-secret', 'cw-r-secret-bob')`).run(CO)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-secret', 'cw-s-secret', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    // Bob reads it when it is handed over (else it is refused before it is made), and loses it before the cloud takes it.
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-secret-bob', 'cw-s-secret', 'user', 'u-cw-bob', 1, 0, ?)`).run(CO, TS)
    await work({ inputs: ['人事部/秘密'], checker: 'u-cw-bob' })
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret-bob'`).run(CO)
    await works.sweep(CO)
    // Not even offered: a run may not take it (what it made could never be shown to its checker).
    expect(workDeliveries()).toEqual([])
    expect(starter.asked).toEqual([])
    db.prepare(`DELETE FROM scope_rules WHERE company_id = ? AND id = 'cw-r-secret'`).run(CO)
  })
})

describe('実行係が読むのは、できたものを読む人みんなが読める物だけ（ほかの人の非公開フォルダの中身が、確かめる人に渡らない）', () => {
  // Real repositories and the real reader (adapters/company-files.ts): alice asks for a work on 総務, which bob checks.
  // Below 総務 are a private folder and a plain folder only alice reads, and a plain folder only bob reads; bob reads 総務 itself.
  const bob = { companyId: CO, userId: 'u-cw-bob', role: 'member' as const }
  const realRuns = () => createCloudRuns({
    deliveries, runs: aiRuns as never, jobRuns: services.jobRuns, clock, ids: randomIds, tokenDigest: sha256TokenDigest, runnerKey: () => KEY, runnerRemoved: memberRunners.removed,
    memberOf, aiStops: aiStops as never, minutesText: (() => { throw new Error('not a work\'s') }) as never, shelfContent: (() => { throw new Error('not a work\'s') }) as never,
    nextNightAfterQuota: () => new Date(nowMs + 10 * 60 * 60_000).toISOString(),
    works: { cloudMayContinue: works.cloudMayContinue, cloudTurn: works.cloudTurn, cloudReturned: works.cloudReturned, claimable: d => dispatch.workClaimable(d), cloudReaders: works.cloudReaders, runTurn: works.runTurn, runReaders: works.runReaders, runHolds: works.runHolds, runGaveBack: works.runGaveBack },
    transactions: sqliteTransactions(db), log,
    companyFiles: runnerCompanyFiles(sqliteCompanyData(db), () => true),
  })

  beforeAll(async () => {
    const tmp = makeTempDir('acb-cloud-works-')
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(tmp, 'gitconfig'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e' }
    writeFileSync(env.GIT_CONFIG_GLOBAL, '')
    const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString()
    const commitInto = (bare: string, files: Record<string, string>, name: string) => {
      const dir = join(tmp, name)
      const hasMain = (() => { try { git(bare, ['rev-parse', '--verify', '--quiet', 'refs/heads/main']); return true } catch { return false } })()
      if (hasMain) git(tmp, ['clone', '-q', bare, dir])
      else git(tmp, ['init', '-q', '-b', 'main', dir])
      for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, rel)), { recursive: true }); writeFileSync(join(dir, rel), text) }
      git(dir, ['add', '-A'])
      git(dir, ['commit', '-q', '-m', name])
      git(bare, ['fetch', '-q', dir, 'main:refs/heads/main'])
    }
    const bare = join(process.env.REPOS_DIR as string, `${CO}.git`)
    git(tmp, ['init', '-q', '--bare', '-b', 'main', bare])
    commitInto(bare, { '総務/規程.md': '総務の規程\n', '総務/限定/鍵の一覧.md': '限定の鍵の一覧\n', '総務/bob用/メモ.md': 'bob だけのメモ\n' }, 'seed')
    db.prepare(`INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-u-cw-bob', 'u-cw-bob', ?, 'member', ?, ?)`).run(CO, TS, TS)
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('cw-s-limited', ?, '総務/限定', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-limited', 'cw-s-limited', 'user', ?, 1, 0, ?)`).run(CO, alice.userId, TS)
    db.prepare(`INSERT INTO scopes (id, company_id, path, kind, created_at) VALUES ('cw-s-bobs', ?, '総務/bob用', 'folder', ?)`).run(CO, TS)
    db.prepare(`INSERT INTO scope_rules (company_id, id, scope_id, subject_type, subject_id, can_read, can_write, created_at) VALUES (?, 'cw-r-bobs', 'cw-s-bobs', 'user', 'u-cw-bob', 1, 0, ?)`).run(CO, TS)
    const hr = await createPrivateFolder(db, { companyId: CO, path: '総務/評価', rules: { viewers: [alice.userId], editors: [] }, createdBy: owner.userId })
    commitInto(privateRepoPath(CO, hr.repoId), { '査定.md': 'alice だけの査定の中身\n' }, 'private')
  })

  const runWork = async (checker: string) => {
    const w = await work({ inputs: ['総務'], checker })
    await works.sweep(CO)
    const r = realRuns()
    const claim = ok(await r.claim(creds(starter.asked[0].pass)) as never) as Json
    return { w, r, pass: creds(claim.runToken) }
  }

  it('確かめる人が別の人なら、本人だけが読める非公開フォルダ・限られたフォルダは、木にも中身にも出ない（名前も）', async () => {
    const { r, pass } = await runWork(bob.userId)
    const tree = ok(await r.workFiles(pass, 'tree', '総務', 5)) as Json
    expect(tree.entries.map((e: Json) => e.path)).toEqual(['総務/規程.md'])
    for (const path of ['総務/評価/査定.md', '総務/限定/鍵の一覧.md', '総務/bob用/メモ.md']) {
      const read = await r.workFiles(pass, 'content', path, 1)
      expect(read, path).toMatchObject({ ok: false, body: { code: 'FILE_NOT_READABLE' } })
    }
    for (const path of ['総務/評価', '総務/限定']) expect((await r.workFiles(pass, 'tree', path, 5)).ok, path).toBe(false)
    expect(ok(await r.workFiles(pass, 'content', '総務/規程.md', 1))).toMatchObject({ content: '総務の規程' })
  })

  it('確かめる人が本人なら、本人の読める物はそのまま読める（一人の仕事は狭めない）', async () => {
    const { r, pass } = await runWork(alice.userId)
    const tree = ok(await r.workFiles(pass, 'tree', '総務', 5)) as Json
    expect(tree.entries.map((e: Json) => e.path)).toEqual(expect.arrayContaining(['総務/規程.md', '総務/評価/査定.md', '総務/限定/鍵の一覧.md']))
    expect(ok(await r.workFiles(pass, 'content', '総務/評価/査定.md', 1))).toMatchObject({ content: 'alice だけの査定の中身' })
  })

  it('確かめる人が会社を離れていたら、実行係は何も読めない', async () => {
    const { r, pass } = await runWork(bob.userId)
    db.prepare(`DELETE FROM memberships WHERE company_id = ? AND user_id = 'u-cw-bob'`).run(CO)
    try {
      const read = await r.workFiles(pass, 'content', '総務/規程.md', 1)
      expect(read.ok).toBe(false)
      expect(JSON.stringify(read)).not.toContain('総務の規程')
    } finally {
      db.prepare(`INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-u-cw-bob', 'u-cw-bob', ?, 'member', ?, ?)`).run(CO, TS, TS)
    }
  })
})

describe('任せた仕事の実行は、実行の仕組み（ai_runs）が持つ：本物の世代と期限、動かす道はいつも1つ（概念の棚卸し 12-21 2-1）', () => {
  /** A work held under an older build's hold (what the builds before this one made when they offered it). */
  const OLD_LEASE = 'old0lease0of0an0older0build0000'
  const heldTheOldWay = (id: string) =>
    db.prepare("UPDATE ai_works SET state = 'running', runner = 'cloud', lease_id = ?, lease_until = ?, version = version + 1 WHERE company_id = ? AND id = ?").run(OLD_LEASE, new Date(nowMs + 15 * 60_000).toISOString(), CO, id)
  const runOfWork = (id: string) => db.prepare("SELECT * FROM ai_runs WHERE company_id = ? AND subject_kind = 'work' AND record_id = ? ORDER BY created_at DESC LIMIT 1").get(CO, id) as Json

  it('再現：実行係が見る世代と期限は本物（取り直すと世代が上がり、期限は問い合わせのたびに作り直さない）', async () => {
    const w = await work()
    await works.sweep(CO)
    const first = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(first.run).toMatchObject({ generation: 1, claimExpiresAt: runOfWork(w.id).claim_expires_at })
    const asked = ok(runs.run(creds(first.runToken))).run.claimExpiresAt
    nowMs += 60_000
    expect(ok(runs.run(creds(first.runToken))).run.claimExpiresAt).toBe(asked)
    // Its runner went silent: the run's lease runs out, the work waits again and the next claim takes the same run over.
    nowMs += 10 * 60_000
    dispatch.scan(CO)
    await works.sweep(CO)
    const second = ok(await runs.claim(creds(starter.asked[starter.asked.length - 1].pass)) as never) as Json
    expect(second.run).toMatchObject({ id: first.run.id, generation: 2 })
    expect(ok(works.get(alice, w.id)).state).toBe('running')
    // The older generation's writes are refused (fencing), the newer one's taken.
    expect(runs.finish(creds(first.runToken), { generation: 1, outcome: 'done', result: '古い結果' }).ok).toBe(false)
    expect(ok(runs.finish(creds(second.runToken), { generation: 2, outcome: 'done', result: '新しい結果' }))).toMatchObject({ run: { state: 'done' } })
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'check', result: '新しい結果' })
  })

  it('取り直した実行でも、実行係が数える時間は今回の引き受けから（何時間も前の最初の引き受けからではない）', async () => {
    await work()
    await works.sweep(CO)
    const first = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    ok(runs.quotaWait(creds(first.runToken), { generation: 1, until: new Date(nowMs + 3 * 60 * 60_000).toISOString() }))
    nowMs += 4 * 60 * 60_000
    starter.asked.length = 0
    await works.sweep(CO)
    const second = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(second.run).toMatchObject({ id: first.run.id, generation: 2, createdAt: new Date(nowMs).toISOString() })
  })

  it('終わりの答えが消えた実行係には、その引き受けの結果を答える（使える量の待ち・次の引き受けの後でも）', async () => {
    await work()
    await works.sweep(CO)
    const first = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    ok(runs.quotaWait(creds(first.runToken), { generation: 1, until: new Date(nowMs + 60_000).toISOString() }))
    expect(ok(runs.run(creds(first.runToken)))).toMatchObject({ run: { id: first.run.id, generation: 1, state: 'retry_later' } })
    nowMs += 5 * 60_000
    starter.asked.length = 0
    await works.sweep(CO)
    ok(await runs.claim(creds(starter.asked[0].pass)) as never)
    expect(ok(runs.run(creds(first.runToken)))).toMatchObject({ run: { generation: 1, state: 'retry_later' } })
  })

  it('動いている間に確かめる人が会社を離れたら、延長も結果も受けず、待ちに戻った仕事は本人に理由を言う', async () => {
    db.prepare(`INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-u-cw-gone', 'u-cw-gone', ?, 'member', ?, ?)`).run(CO, TS, TS)
    const w = await work({ checker: 'u-cw-gone' })
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    db.prepare(`DELETE FROM memberships WHERE company_id = ? AND user_id = 'u-cw-gone'`).run(CO)
    expect(ok(runs.stop(creds(claim.runToken)))).toEqual({ stopped: true })
    expect(runs.renew(creds(claim.runToken), { generation: 1 })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    expect(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '結果' })).toMatchObject({ ok: false, body: { code: 'RUN_SUPERSEDED' } })
    nowMs += 6 * 60_000
    starter.asked.length = 0
    await works.sweep(CO)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting', result: null, line: WORK_BLOCKED_WORDS.unreadable })
    expect(starter.asked).toEqual([])
  })

  it('人を待って止まった仕事がいくつたまっても、ほかの仕事の配布を止めない', async () => {
    const stuck = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'failed', failure: { class: 'bad-input', code: 'X' } }))
    nowMs += 1000
    const next = await work()
    // Left out before the limit: with room for one, the one that can go is the one read.
    expect(sqliteWorks(db).cloudCandidates(CO, 1).map(r => r.id)).toEqual([next.id])
    expect(ok(works.get(alice, stuck.id)).state).toBe('waiting')
  })

  it('進められない仕事が1ページぶん先に並んでいても、後ろの仕事まで見て渡す（1回の見回りで同じ仕事を2度は聞かない）', async () => {
    db.prepare(`INSERT OR IGNORE INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES ('m-u-cw-gone', 'u-cw-gone', ?, 'member', ?, ?)`).run(CO, TS, TS)
    const blocked = await work({ checker: 'u-cw-gone' })
    db.prepare(`DELETE FROM memberships WHERE company_id = ? AND user_id = 'u-cw-gone'`).run(CO)
    nowMs += 1000
    const next = await work()
    // Pages of one: the first holds only the work nothing can run.
    const real = sqliteWorks(db)
    const asked: string[] = []
    const small = createWorkService({
      works: { ...real, cloudCandidates: (co, _limit, after) => real.cloudCandidates(co, 1, after) }, memberships: sqliteMembershipRepository(db), companyData: sqliteCompanyData(db), clock, ids: randomIds,
      aiStops, placeExists: async () => true, log: log as never, memberOf, handoff: { connected: () => true, offer: async o => { asked.push(o.workId); nowMs += 1; return { taken: false, code: 'BUSY' } } },
    })
    await small.sweep(CO)
    expect(asked).toEqual([next.id])
    expect(ok(works.get(alice, blocked.id)).state).toBe('waiting')
  })

  it('引き受けの途中（実行が結びつく前）を読んだ見回りは、結びついた後の配る予約を期限切れにしない', async () => {
    await work()
    await works.sweep(CO)
    const [d] = deliveries.open(CO)
    const halfway = { ...d, state: 'claimed' as const, runId: null, deadlineAt: new Date(nowMs - 1).toISOString() }
    ok(await runs.claim(creds(starter.asked[0].pass)) as never)
    const late = createCloudDispatch({
      companyData: sqliteCompanyData(db), deliveries: { ...deliveries, open: () => [halfway] }, starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
      timeZoneOf: () => 'Asia/Tokyo', memberOf, aiStops: aiStops as never, workMayStart: (co, id) => works.runMayStart(co, id), workRunHolds: (co, id, run) => works.runHolds(co, id, run), log,
    })
    late.scan(CO)
    expect(workDeliveries()[0]).toMatchObject({ state: 'claimed' })
  })

  it('終わりは実行・仕事・配る予約がまとめて決まる（配る予約が動いていたら、どれも終わらない）', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    const strict = createCloudRuns({
      deliveries: { ...deliveries, move: (co, id, from, change, at) => (change.outcomeCode === 'FINISHED' ? false : deliveries.move(co, id, from, change, at)) }, runs: aiRuns as never, jobRuns: services.jobRuns, clock, ids: randomIds, tokenDigest: sha256TokenDigest, runnerKey: () => KEY, runnerRemoved: memberRunners.removed,
      memberOf, aiStops: aiStops as never, minutesText: (() => { throw new Error('x') }) as never, shelfContent: (() => { throw new Error('x') }) as never, nextNightAfterQuota: () => new Date(nowMs).toISOString(),
      works: { ...works, claimable: d => dispatch.workClaimable(d) }, transactions: sqliteTransactions(db), log,
    })
    expect(() => strict.finish(creds(claim.runToken), { generation: 1, outcome: 'done', result: '結果' })).toThrow()
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', result: null })
    expect(runOfWork(w.id).state).toBe('running')
  })

  it('見回りが読んだ直後に引き受けられた配る予約は、閉じない（別の処理との競合）', async () => {
    await work()
    await works.sweep(CO)
    const listed = deliveries.open(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    // A settle that read the delivery just before the claim (another process): what it writes finds it claimed.
    const late = createCloudDispatch({
      companyData: sqliteCompanyData(db), deliveries: { ...deliveries, open: () => listed }, starter, transactions: sqliteTransactions(db), clock, ids: randomIds, tokenDigest: sha256TokenDigest,
      timeZoneOf: () => 'Asia/Tokyo', memberOf, aiStops: aiStops as never, workMayStart: (co, id) => works.runMayStart(co, id), workRunHolds: (co, id, run) => works.runHolds(co, id, run), log,
    })
    late.scan(CO)
    expect(workDeliveries()[0]).toMatchObject({ state: 'claimed' })
    expect(runs.renew(creds(claim.runToken), { generation: 1 }).ok).toBe(true)
  })

  it('前の版の受け持ちで動いている仕事は、実行の仕組みでは取れない（その受け持ちの道だけが動かす）', async () => {
    const w = await work()
    await works.sweep(CO)
    // An older build's hold takes it first (the deploy's moment): the run core's claim is refused, the work untouched.
    heldTheOldWay(w.id)
    expect(await runs.claim(creds(starter.asked[0].pass))).toMatchObject({ ok: false })
    // The run core itself refuses it too (in the claim's transaction), whatever asked it.
    expect(await aiRuns.claimCloudWork(alice, w.id, 'runner-cw-alice')).toMatchObject({ ok: false, body: { code: 'WORK_NOT_RUNNABLE' } })
    expect(runOfWork(w.id)).toBeUndefined()
    expect(works.cloudMayContinue(CO, w.id, OLD_LEASE)).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', runner: 'cloud' })
  })

  it('実行が持っている仕事は、古い道（受け持ちの番号）では続けられず、終われない', async () => {
    const w = await work()
    await works.sweep(CO)
    ok(await runs.claim(creds(starter.asked[0].pass)) as never)
    expect(works.cloudMayContinue(CO, w.id, OLD_LEASE)).toBe(false)
    expect(works.cloudReturned(CO, w.id, OLD_LEASE, 'finished', undefined, '結果')).toBe(false)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'running', result: null })
  })

  it('一時的な失敗は、実行の待ち時間まで渡さない。人が見る失敗は渡し直さず、本人に止まったと言う', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    ok(runs.finish(creds(claim.runToken), { generation: 1, outcome: 'failed', failure: { class: 'temporary', code: 'CLI_FAILED' } }))
    expect(ok(works.get(alice, w.id)).state).toBe('waiting')
    starter.asked.length = 0
    await works.sweep(CO)
    expect(starter.asked).toEqual([])
    // Not asked at all (never refused): no reason is kept that would tell the member it could not start.
    expect(ok(works.get(alice, w.id)).cloudWait).toBeNull()
    nowMs += 6 * 60_000
    await works.sweep(CO)
    expect(starter.asked).toHaveLength(1)
    const again = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    ok(runs.finish(creds(again.runToken), { generation: again.run.generation, outcome: 'failed', failure: { class: 'bad-input', code: 'RESULT_NOT_A_RESULT' } }))
    const now = ok(works.get(alice, w.id))
    expect(now.state).toBe('waiting')
    expect(now.line).toBe(WORK_BLOCKED_WORDS.stuck)
    starter.asked.length = 0
    nowMs += 60 * 60_000
    await works.sweep(CO)
    expect(starter.asked).toEqual([])
  })

  it('使える量が尽きたら（実行の道）、失敗に数えずに実行を返し、仕事は待ちに戻り、その人の待ちが残る', async () => {
    const w = await work()
    await works.sweep(CO)
    const claim = ok(await runs.claim(creds(starter.asked[0].pass)) as never) as Json
    expect(runs.quotaWait(creds(claim.runToken), { generation: 1 }).ok).toBe(true)
    expect(ok(works.get(alice, w.id))).toMatchObject({ state: 'waiting' })
    expect(runOfWork(w.id)).toMatchObject({ state: 'open', attempts: 0 })
    expect(deliveries.quotaWaitUntil(CO, alice.userId)).not.toBeNull()
    expect(workDeliveries()[0]).toMatchObject({ state: 'quota_wait' })
  })
})

describe('任せた仕事の実行も、PC の［クラウドで続ける］（cloud-handover.ts）でクラウドへ渡る', () => {
  it('仕事の実行を返すと、仕事は待ちに戻り、続きの配る予約がすぐ作られて起動を頼む', async () => {
    const w = await work()
    // Held by a PC's run (no PC claims a work yet: the run core's hand-over is faked here; its own tests are the run core's).
    db.prepare("UPDATE ai_works SET state = 'running', runner = 'pc', version = version + 1 WHERE company_id = ? AND id = ?").run(CO, w.id)
    const handover = createCloudHandover({
      runs: { handOver: (_m, runId, _b, reserve) => { const refused = reserve({ id: runId, subject: { kind: 'work', id: w.id } } as never, new Date(nowMs).toISOString()); return refused ?? { ok: true, value: { run: { id: runId } as never } } } },
      dispatch, deliveries, jobRuns: services.jobRuns, clock, aiStops: aiStops as never, log,
      works: { runGaveBack: (co, id) => works.runGaveBack(co, id) },
    })
    expect(handover.handOver(alice, 'run-of-the-pc', { generation: 1 }).ok).toBe(true)
    expect(ok(works.get(alice, w.id)).state).toBe('waiting')
    await new Promise(r => setTimeout(r, 0))
    expect(workDeliveries()).toMatchObject([{ occurrence_id: w.id, reason: 'handover', lease_id: null }])
    expect(starter.asked.map(a => a.occurrenceId)).toEqual([w.id])
  })
})

describe('出している場所は、どれも任せれば本当に始まる（始まらない場所は出さない・約束しない）', () => {
  /** ［任せる］ at `place` → the next sweep → the member's runner claims it: whether it runs. */
  const starts = async (w: Json) => {
    starter.asked.length = 0
    await works.sweep(CO)
    if (starter.asked.length === 0) return false
    ok(await runs.claim(creds(starter.asked[0].pass)) as never)
    const running = ok(works.get(alice, w.id)).state === 'running'
    ok(works.stop(alice, w.id))
    dispatch.scan(CO)
    return running
  }

  it('出している場所それぞれで任せると、次の見回りで実行係へ渡り、引き受けて動き出す', async () => {
    const { places } = ok(await works.start(alice, 'company', null))
    expect(places.length).toBeGreaterThan(0)
    for (const place of places) expect(await starts(await work({ place })), place).toBe(true)
  })

  it('前の版のアプリが送る場所と種類は、どれも「始まる」か「作らずに断る」のどちらか（待ち続ける仕事を作らない）', async () => {
    for (const place of WORK_PLACES) {
      for (const kind of WORK_KINDS) {
        const before = ok(works.list(alice, 'mine')).works.length
        const r = await works.create(alice, { title: '調べもの', goal: '調べる', inputs: [], doneWhen: '表がある', place, kind, source: 'chat', confirm: true }) as Json
        expect(r.ok, `${place}/${kind}`).toBe(place !== 'pc' && kind === 'company')
        if (r.ok) expect(await starts(r.value), `${place}/${kind}`).toBe(true)
        else {
          expect(r.body.code, `${place}/${kind}`).toBe('WORK_CANNOT_START')
          expect(ok(works.list(alice, 'mine')).works, `${place}/${kind}`).toHaveLength(before)
        }
      }
    }
  })

  it('前から「このPCのみ」で待っている仕事は、黙って動かさず、本人が［クラウドで始める］を押すと始まる', async () => {
    const w = await work()
    db.prepare("UPDATE ai_works SET place = 'pc' WHERE company_id = ? AND id = ?").run(CO, w.id)
    await works.sweep(CO)
    expect(starter.asked).toEqual([])
    const kept = ok(works.get(alice, w.id))
    expect(kept).toMatchObject({ state: 'waiting', place: 'pc', can: { toCloud: true, stop: true } })
    expect(kept.line).toContain('［クラウドで始める］')
    const moved = ok(await works.confirm(alice, w.id, { version: kept.version, place: 'cloud' }))
    expect(moved).toMatchObject({ state: 'waiting', place: 'cloud', can: { toCloud: false } })
    expect(await starts(moved)).toBe(true)
  })
})
