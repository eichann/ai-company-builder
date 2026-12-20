/**
 * クラウド実行 段階0: a mock runner (tests/helpers/mock-cloud-runner.ts) — no real cloud, no real AI — claims ONE
 * existing occurrence of a meeting job through the PC's contract (/job-run-claims, renew, finish) and the server's
 * guards stay where they are. Each test names the decision it guards; each was broken once in the runner and failed.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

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
import { companiesRoute } from '../../src/routes/companies'
import { recordsRoute } from '../../src/routes/records'
import { aiRunsRoute } from '../../src/routes/ai-runs'
import { jobsRoute } from '../../src/routes/jobs'
import { agentSandboxRoute } from '../../src/routes/agent-sandbox'
import { services } from '../../src/composition'
import { createServiceRecordWriter } from '../../src/services/record-engine/service-writer'
import { sqliteCompanyData } from '../../src/adapters/sqlite/company-data'
import { sqliteMembershipRepository } from '../../src/adapters/sqlite/memberships'
import { sqliteTransactions } from '../../src/adapters/sqlite/transactions'
import { randomIds } from '../../src/adapters/system'
import { occurrenceTaskId } from '../../../shared/core/jobs'
import { createMockCloudRunner, type AcbConnection, type MockAi } from '../helpers/mock-cloud-runner'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const app = new Hono()
app.route('/api/companies', companiesRoute)
app.route('/api/companies/:companyId', recordsRoute)
app.route('/api/companies/:companyId', aiRunsRoute)
app.route('/api/companies/:companyId', jobsRoute)
app.route('/api/companies/:companyId', agentSandboxRoute)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any
const MINUTE = 60_000
const count = (text: string, re: RegExp) => [...text.matchAll(new RegExp(re.source, 'g'))].length
let CO = ''

async function as(user: string, method: string, path: string, body?: unknown) {
  currentUser.id = user
  const res = await app.request(`/api/companies/${CO}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, body: await res.json().catch(() => null) as Json }
}
const owner = () => ({ companyId: CO, userId: 'cr-owner', role: 'owner' })
const alice = () => ({ companyId: CO, userId: 'cr-alice', role: 'member' })
const companyData = sqliteCompanyData(db)

/** The runner's one way to ACB: as `user`'s runner, every call written down. `lose` makes an answer lost after the server took it. */
function connection(user: string, calls: Array<{ method: string; path: string; body: unknown }>, lose?: (path: string) => boolean, before?: (path: string) => Promise<void>, after?: (path: string) => void): AcbConnection {
  return {
    async send(method, path, body) {
      await before?.(path)
      calls.push({ method, path, body })
      const answer = await as(user, method, path, body)
      after?.(path)
      if (lose?.(path)) throw new Error('connection lost')
      return answer
    },
  }
}

/** A scripted AI: works `minutes` minutes, then answers `result`; `onMinute(n)` runs after its n-th minute. */
function scriptedAi(minutes: number, result: unknown, onMinute?: (n: number) => Promise<void> | void): MockAi & { envs: Array<Record<string, string>>; stopped: () => boolean; worked: () => number } {
  let stopped = false
  let worked = 0
  const envs: Array<Record<string, string>> = []
  return {
    envs,
    stopped: () => stopped,
    worked: () => worked,
    start(_input, env) {
      envs.push({ ...env })
      let n = 0
      return {
        async minute() {
          if (stopped) return null
          n += 1
          worked = n
          await onMinute?.(n)
          return n >= minutes ? result : null
        },
        stop() { stopped = true },
      }
    },
  }
}

const SANDBOX_ENV = { PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-only-in-the-sandbox', ACB_RUNNER_PASS: 'acb-pass-of-the-runner' }

function runnerFor(user: string, ai: MockAi, opts: { deviceId?: string; lose?: (path: string) => boolean; before?: (path: string) => Promise<void>; after?: (path: string) => void } = {}) {
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  const lines: string[] = []
  const line = (tag: string, what: string, fields?: Record<string, unknown>) => { lines.push(`[${tag}] ${what} ${JSON.stringify(fields ?? {})}`) }
  const runner = createMockCloudRunner({
    acb: connection(user, calls, opts.lose, opts.before, opts.after), ai, sandboxEnv: SANDBOX_ENV, acbPassVariable: 'ACB_RUNNER_PASS',
    deviceId: opts.deviceId ?? `mock-${user}-1`, // never `cloud-…`: that device is the cloud runner's own route's alone (クラウド実行 Level 2)
    waitMinute: async () => { vi.setSystemTime(Date.now() + MINUTE) },
    nowMs: () => Date.now(),
    log: { info: line, warn: line } as Json,
  })
  return { runner, calls, lines }
}

const meetingWriter = createServiceRecordWriter({
  companyData, transactions: sqliteTransactions(db), clock: { now: () => new Date().toISOString(), nowMs: () => Date.now() }, ids: randomIds,
  isMember: (co, user) => sqliteMembershipRepository(db).roleOf(co, user) !== null,
  roleOf: (co, user) => sqliteMembershipRepository(db).roleOf(co, user),
  notify: () => {}, recordChanged: () => {},
})
function meeting(title: string, members: string[], at: number): string {
  const r = meetingWriter.create(CO, {
    type: 'meeting', title, members, fields: { assignee: members[0], meeting_at: new Date(at).toISOString() },
    actor: { id: 'acb:minutes', kind: 'external', source: 'minutes' }, quiet: true,
  })
  if (!r.ok) throw new Error(r.reason)
  return r.record.id
}

/** A meeting job alice runs (approved minutes `minutes`), one meeting of hers after it, and one occurrence due now. */
async function meetingTurn(minutes = 30): Promise<{ occ: string; meetingId: string }> {
  const shelf = services.skillShelf.publish(owner(), {
    kind: 'skill', departmentId: null, name: 'meeting-check', files: [{ path: 'SKILL.md', base64: Buffer.from('# 会議の確認\n確認事項を出す。').toString('base64') }],
    expectedVersion: (db.prepare("SELECT current_version FROM shelf_items WHERE company_id = ? AND name = 'meeting-check'").get(CO) as Json)?.current_version ?? null,
  })
  if (!shelf.ok) throw new Error(JSON.stringify(shelf.body))
  const made = await services.jobs.create(owner(), {
    definition: {
      schema: 1, name: '会議の確認事項', actingUser: 'cr-alice',
      trigger: { every: 'day', at: '09:00', businessDaysOnly: false },
      check: { kind: 'new_meetings', titleWords: ['商談'] },
      run: { kind: 'procedure', procedure: { source: 'shelf_skill', item: shelf.value.item.id } },
      placement: 'a',
      missed: { policy: 'latest_only', expiresAfterMinutes: 1440 },
      grant: {
        tools: ['records'], creates: ['task'], routes: ['GET /item/:recordId', 'GET /minutes/:recordId/text'],
        reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes, runsPerDay: 1 },
      },
    },
  })
  if (!made.ok) throw new Error(JSON.stringify(made.body))
  const job = made.value.id
  if (!(await services.jobs.approve(owner(), job, { version: 1 })).ok) throw new Error('approve')
  if (!(await services.jobs.accept(alice(), job, { version: 1 }, undefined, true)).ok) throw new Error('accept')
  vi.setSystemTime(Date.now() + 10 * MINUTE)
  const meetingId = meeting('商談：A社', ['cr-alice'], Date.now() - 5 * MINUTE)
  vi.setSystemTime(Date.now() + 10 * MINUTE)
  const occ = `occ.${randomIds.newId().replace(/[^0-9a-f]/g, '').padEnd(32, '0').slice(0, 32)}`
  const now = Date.now()
  db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, 'Asia/Tokyo', ?, ?, 'due', ?, ?)`).run(CO, occ, job, new Date(now).toISOString().slice(0, 16),
    new Date(now - MINUTE).toISOString(), new Date(now + 24 * 60 * MINUTE).toISOString(), new Date(now).toISOString(), new Date(now).toISOString())
  vi.setSystemTime(Date.now() + MINUTE)
  return { occ, meetingId }
}

const tasks = () => db.prepare("SELECT id, personal_owner FROM records WHERE company_id = ? AND type = 'task'").all(CO) as Json[]
/** A やること's title as alice reads it (the stored row holds a reference to its text, not the text). */
const titleOf = async (id: string) => (await as('cr-alice', 'GET', `/records/item/${id}`)).body?.data?.record?.title
const occState = (id: string) => (db.prepare('SELECT state FROM ai_job_occurrences WHERE company_id = ? AND id = ?').get(CO, id) as Json).state
const finishes = (calls: Array<{ path: string }>) => calls.filter(c => c.path.endsWith('/finish'))
const RESULT = { title: 'A社：予算の上限を確かめる', summary: '商談で予算の話が出ませんでした。' }

beforeAll(async () => {
  initDatabase()
  process.env.OPERATOR_USER_IDS = 'cr-owner'
  currentUser.id = 'cr-owner'
  const res = await app.request('/api/companies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cloud Runner Co', folderKind: 'none' }) })
  CO = ((await res.json()) as Json).data.id
  const at = new Date().toISOString()
  for (const [user, role] of [['cr-alice', 'member'], ['cr-bob', 'member']]) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(`m-${CO}-${user}`, user, CO, role, at, at)
  }
  vi.useFakeTimers({ toFake: ['Date'] })
})

beforeEach(() => {
  for (const t of ['ai_job_occurrences', 'ai_job_versions', 'ai_jobs', 'notifications', 'agent_stops']) db.prepare(`DELETE FROM ${t}`).run()
  db.prepare("DELETE FROM ai_runs WHERE subject_kind = 'occurrence'").run()
  db.prepare("DELETE FROM record_state WHERE record_id IN (SELECT id FROM records WHERE type IN ('task', 'meeting'))").run()
  db.prepare("DELETE FROM records WHERE type IN ('task', 'meeting')").run()
})

describe('クラウドの実行係は、PC と同じ受け口で実行回を1件だけ引き受ける', () => {
  it('結果は担当者だけのやること1つになり、持ち主の管理者にも見えない', async () => {
    const { occ } = await meetingTurn()
    const ai = scriptedAi(2, RESULT)
    const { runner } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('finished')
    expect(tasks()).toEqual([{ id: occurrenceTaskId(occ), personal_owner: 'cr-alice' }])
    expect(await titleOf(occurrenceTaskId(occ))).toBe(RESULT.title)
    expect((await as('cr-owner', 'GET', `/records/item/${occurrenceTaskId(occ)}`)).status).toBe(404)
  })

  it('ほかの社員の実行係は、担当者の実行回を引き受けられない（AI も動かない）', async () => {
    const { occ } = await meetingTurn()
    const ai = scriptedAi(1, RESULT)
    const { runner } = runnerFor('cr-bob', ai)
    expect(await runner.runOccurrence(occ)).toBe('refused')
    expect(ai.envs).toEqual([])
    expect(tasks()).toEqual([])
  })

  it('同じ実行回が2つの実行係に届いても、引き受けるのは1つで、結果も1つ', async () => {
    const { occ } = await meetingTurn()
    let second: Promise<string> | null = null
    const secondAi = scriptedAi(1, { title: '二つ目' })
    const ai = scriptedAi(2, RESULT, n => {
      if (n === 1) second = runnerFor('cr-alice', secondAi, { deviceId: 'mock-cr-alice-2' }).runner.runOccurrence(occ)
    })
    expect(await runnerFor('cr-alice', ai).runner.runOccurrence(occ)).toBe('finished')
    expect(await second).toBe('refused')
    expect(secondAi.envs).toEqual([])
    expect(tasks()).toHaveLength(1)
  })
})

describe('止める・期限・世代', () => {
  it('承認された時間を過ぎる前に AI を止め、結果を送らない', async () => {
    const { occ } = await meetingTurn(2)
    const ai = scriptedAi(5, RESULT)
    const { runner, calls } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('out-of-time')
    // A minute before the approved two, as the PC's app: after one minute of work.
    expect(ai.worked()).toBe(1)
    expect(ai.stopped()).toBe(true)
    expect(finishes(calls)).toEqual([])
    expect(tasks()).toEqual([])
  })

  it('途中で担当者の AI が止められたら、AI を止めて結果を送らない（止める判定は1か所）', async () => {
    const { occ } = await meetingTurn()
    const ai = scriptedAi(3, RESULT, n => { if (n === 1) expect(services.agentStops.stop(owner(), { userId: 'cr-alice' }).ok).toBe(true) })
    const { runner, calls } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('stopped')
    expect(ai.stopped()).toBe(true)
    expect(finishes(calls)).toEqual([])
    expect(tasks()).toEqual([])
  })

  it('書き込みだけを止めても、無人の実行は止まる（引き受ける前に聞く）', async () => {
    const { occ } = await meetingTurn()
    expect(services.agentStops.stop(owner(), { userId: 'cr-alice', tool: 'write' }).ok).toBe(true)
    const ai = scriptedAi(1, RESULT)
    const { runner, calls } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('stopped')
    expect(calls.map(c => c.path)).toEqual(['/me/agent-policy'])
  })

  it('眠っている間にほかの実行係が引き受け直したら、古い世代は続きも完了も書けない', async () => {
    const { occ } = await meetingTurn()
    let newer: Json = null
    // The sandbox sleeps past its lease (5 minutes without a renew); a new sandbox claims the run again (and is still working).
    const ai = scriptedAi(3, { title: '古い世代の結果' }, async n => {
      if (n !== 1) return
      vi.setSystemTime(Date.now() + 6 * MINUTE)
      newer = (await as('cr-alice', 'POST', '/job-run-claims', { occurrenceId: occ, deviceId: 'mock-cr-alice-2', conversationId: 'cloud-cloud-cr-alice-2', checks: ['new_meetings'] })).body.data.run
    })
    const { runner, calls } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('lease-lost')
    // Found at the next renew: the AI is ended then, not left working to the end.
    expect(ai.worked()).toBe(1)
    expect(ai.stopped()).toBe(true)
    expect(newer.generation).toBe(2)
    expect(finishes(calls)).toEqual([])
    // Even sent by hand at the old generation while the new one runs, a finish is refused; the new one's lands.
    expect(await as('cr-alice', 'POST', `/ai-runs/${newer.id}/finish`, { generation: 1, outcome: 'done', jobResult: { title: '古い世代の結果' } })).toMatchObject({ status: 409, body: { code: 'RUN_SUPERSEDED' } })
    expect((await as('cr-alice', 'POST', `/ai-runs/${newer.id}/finish`, { generation: 2, outcome: 'done', jobResult: RESULT })).status).toBe(200)
    expect(tasks()).toHaveLength(1)
    expect(await titleOf(occurrenceTaskId(occ))).toBe(RESULT.title)
  })

  it('完了の直前の確かめの間に止められても、完了を送らない', async () => {
    const { occ } = await meetingTurn()
    // The stop is pressed while the last renew is on its way.
    const before = async (path: string) => { if (path.endsWith('/renew')) services.agentStops.stop(owner(), { userId: 'cr-alice' }) }
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, RESULT), { before })
    expect(await runner.runOccurrence(occ)).toBe('stopped')
    expect(finishes(calls)).toEqual([])
    expect(tasks()).toEqual([])
  })

  it('直前の確かめの答えが遅れて実行権が切れていたら、完了を送らない', async () => {
    const { occ } = await meetingTurn()
    const after = (path: string) => { if (path.endsWith('/renew')) vi.setSystemTime(Date.now() + 6 * MINUTE) }
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, RESULT), { after })
    expect(await runner.runOccurrence(occ)).toBe('lease-lost')
    expect(finishes(calls)).toEqual([])
    expect(tasks()).toEqual([])
  })

  it('結果ができた時に眠りで実行権が切れていたら、だれも引き受け直していなくても完了を送らない', async () => {
    const { occ } = await meetingTurn()
    const ai = scriptedAi(1, RESULT, () => { vi.setSystemTime(Date.now() + 6 * MINUTE) })
    const { runner, calls } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('lease-lost')
    expect(finishes(calls)).toEqual([])
    expect(tasks()).toEqual([])
  })
})

describe('完了の送り方', () => {
  it('完了の答えが失われても二度は送らず、実行の記録を見て確かめる', async () => {
    const { occ } = await meetingTurn()
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, RESULT), { lose: path => path.endsWith('/finish') })
    expect(await runner.runOccurrence(occ)).toBe('finished')
    expect(finishes(calls)).toHaveLength(1)
    expect(calls.at(-1)).toMatchObject({ method: 'GET', path: expect.stringMatching(/^\/ai-runs\/[^/]+$/) })
    expect(tasks()).toHaveLength(1)
  })

  it('答えが失われた完了は、同じ世代で終わっていた時だけ自分の結果と数える（ほかの世代が終えていたら分からないのまま）', async () => {
    const { occ } = await meetingTurn()
    let runId = ''
    // Right before its finish leaves, the run is taken over and finished by a newer runner; then this finish's answer is lost.
    const before = async (path: string) => {
      if (!path.endsWith('/finish') || runId) return
      runId = path.split('/')[2]
      vi.setSystemTime(Date.now() + 6 * MINUTE)
      expect(await runnerFor('cr-alice', scriptedAi(1, RESULT), { deviceId: 'mock-cr-alice-2' }).runner.runOccurrence(occ)).toBe('finished')
    }
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, { title: '古い世代の結果' }), { lose: path => path.endsWith('/finish'), before })
    expect(await runner.runOccurrence(occ)).toBe('unknown')
    expect(finishes(calls)).toHaveLength(1)
    expect(await titleOf(occurrenceTaskId(occ))).toBe(RESULT.title)
  })

  it('AI が決まった形以外を答えたら、結果にせず人に回す', async () => {
    const { occ } = await meetingTurn()
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, { title: 'x'.repeat(10), summary: 'y'.repeat(301), sendTo: 'someone@example.com' }))
    expect(await runner.runOccurrence(occ)).toBe('finished')
    expect(finishes(calls)[0].body).toMatchObject({ outcome: 'failed', failure: { class: 'bad-input', code: 'RESULT_NOT_A_RESULT' } })
    expect(occState(occ)).toBe('needs_person')
    expect(tasks()).toEqual([])
  })

  it('会議が見つかったのに AI が「何もない」と答えたら、閉じずに人に回す', async () => {
    const { occ } = await meetingTurn()
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, 'nothing'))
    expect(await runner.runOccurrence(occ)).toBe('finished')
    expect(finishes(calls)[0].body).toMatchObject({ outcome: 'failed', failure: { class: 'bad-input', code: 'RESULT_NOT_A_RESULT' } })
    expect(occState(occ)).toBe('needs_person')
  })

  it('AI の答えにサンドボックスのログイン情報が入っていたら、ACB に送らず人に回す', async () => {
    const { occ } = await meetingTurn()
    const { runner, calls } = runnerFor('cr-alice', scriptedAi(1, { title: 'メモ', summary: `使ったもの：${SANDBOX_ENV.CLAUDE_CODE_OAUTH_TOKEN}` }))
    expect(await runner.runOccurrence(occ)).toBe('finished')
    expect(JSON.stringify(calls)).not.toContain(SANDBOX_ENV.CLAUDE_CODE_OAUTH_TOKEN)
    expect(finishes(calls)[0].body).toMatchObject({ outcome: 'failed', failure: { class: 'bad-input', code: 'RESULT_HAS_SECRET' } })
    expect(tasks()).toEqual([])
  })
})

describe('ログインの置き場とログ', () => {
  it('AI には実行係の ACB への通行証を渡さない。AI のログインも結果の中身も ACB にもログにも出ない', async () => {
    const { occ } = await meetingTurn()
    const ai = scriptedAi(1, RESULT)
    const { runner, calls, lines } = runnerFor('cr-alice', ai)
    expect(await runner.runOccurrence(occ)).toBe('finished')
    expect(ai.envs).toEqual([{ PATH: '/usr/bin', CLAUDE_CODE_OAUTH_TOKEN: SANDBOX_ENV.CLAUDE_CODE_OAUTH_TOKEN }])
    const sent = JSON.stringify(calls)
    for (const secret of [SANDBOX_ENV.CLAUDE_CODE_OAUTH_TOKEN, SANDBOX_ENV.ACB_RUNNER_PASS]) expect(sent).not.toContain(secret)
    const logged = lines.join('\n')
    expect(lines.length).toBeGreaterThan(0)
    for (const text of [SANDBOX_ENV.CLAUDE_CODE_OAUTH_TOKEN, SANDBOX_ENV.ACB_RUNNER_PASS, RESULT.title, RESULT.summary, '商談：A社']) expect(logged).not.toContain(text)
  })

  it('実行係が使う道は決めた5つだけ（もう一度・照合・鍵の代理人・記録のトークンには行かない）', () => {
    const text = readFileSync(resolve(__dirname, '../helpers/mock-cloud-runner.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    // Every call is written the one way the scan reads (a call it cannot read fails here, not silently).
    expect(count(text, /acb\.send\(/)).toBe(count(text, /acb\.send\('(?:GET|POST)', [`'][^`']*[`']/))
    const used = [...text.matchAll(/acb\.send\('(GET|POST)', [`'](\/[^`'$]*(?:\$\{[^}]+\}[^`']*)?)[`']/g)].map(m => `${m[1]} ${m[2].replace(/\$\{[^}]+\}/g, ':id')}`)
    expect([...new Set(used)].sort()).toEqual([
      'GET /ai-runs/:id', 'GET /me/agent-policy', 'POST /ai-runs/:id/finish', 'POST /ai-runs/:id/renew', 'POST /job-run-claims',
    ])
  })
})
