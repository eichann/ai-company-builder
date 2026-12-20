/**
 * クラウド実行 Level 1: the runner's core (runner/src/run-machine.ts) driven through its real HTTP adapter
 * (runner/src/acb-http.ts) against a fake ACB that speaks the PC's run contract (PR #1311), with a fake sandbox. Each
 * test names the decision it guards; each was broken once in the runner and failed.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { Hono } from 'hono'
import { createAcbHttp } from '../../../runner/src/acb-http'
import { sha256Hex, utf8, toBase64 } from '../../../runner/src/bytes'
import { claudeProvider, codexProvider, readCliAnswer } from '../../../runner/src/cli'
import { createRunnerLog } from '../../../runner/src/log'
import { createRunMachine, QUOTA_WAIT_CODE, repeatsSecret, type ActiveRun, type Step } from '../../../runner/src/run-machine'
import type { CliCommand, CliProvider, Workspace, WorkState } from '../../../runner/src/ports'
import { shelfListing } from '../../../shared/core/skill-shelf'

const MINUTE = 60_000
const T0 = Date.parse('2026-12-20T13:00:00.000Z')
const CO = 'co-1'
const START = 'Bearer acbrt1.start-token-of-the-runner'
const CLAUDE_TOKEN = 'sk-ant-oat01-only-in-the-runner-0123456789abcdef'
const MINUTES_TEXT = '架空商事との定例。予算は来月に決める。'

const SKILL = [
  { path: 'SKILL.md', bytes: utf8('# 確認事項を出す\n会議メモから担当者が確かめることを1つ出す。\n') },
  { path: 'references/words.md', bytes: utf8('言葉の決まり\n') },
]
async function fingerprintOf(files: typeof SKILL): Promise<string> {
  return sha256Hex(shelfListing(await Promise.all(files.map(async f => ({ path: f.path, sha256: await sha256Hex(f.bytes) })))))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

/** The fake ACB: the routes of #1311's contract, every call written down, each answer scriptable. */
function fakeAcb() {
  const s = {
    now: T0,
    stop: { all: false, tools: [] as string[] },
    meetings: [{ id: 'rec-m1', title: '架空商事 定例', at: '2026-12-20T10:00:00.000Z', text: MINUTES_TEXT }] as Json[],
    minutes: 30,
    generation: 1,
    state: 'running',
    fingerprint: '',
    served: SKILL,
    claimStatus: 201,
    renewStatus: 200,
    renewGenerationBump: false,
    finishLost: false,
    lookupLost: false,
    finishes: [] as Json[],
    calls: [] as Array<{ method: string; path: string; auth: string | null }>,
    runToken: null as string | null,
  }
  const app = new Hono()
  const runView = () => ({ id: 'run-1', generation: s.generation, state: s.state, createdAt: new Date(T0).toISOString(), claimExpiresAt: new Date(s.now + 5 * MINUTE).toISOString() })
  app.use('*', async (c, next) => {
    s.calls.push({ method: c.req.method, path: c.req.path.replace(`/api/companies/${CO}`, ''), auth: c.req.header('Authorization') ?? null })
    await next()
  })
  app.get(`/api/companies/${CO}/me/agent-policy`, c => c.json({ success: true, data: { stop: s.stop } }))
  app.post(`/api/companies/${CO}/job-run-claims`, async c => {
    if (s.claimStatus >= 300) return c.json({ success: false, code: 'JOB_NOT_YOURS' }, s.claimStatus as 403)
    return c.json({ success: true, data: {
      run: runView(), created: true, ...(s.runToken ? { runToken: s.runToken } : {}),
      turn: { occurrenceId: 'occ-1', procedure: { source: 'shelf_skill', item: 'item-1', skill: 'kakunin', fingerprint: s.fingerprint }, grant: { limits: { minutes: s.minutes } }, meetings: s.meetings },
    } }, 201)
  })
  app.post(`/api/companies/${CO}/ai-runs/:runId/renew`, async c => {
    const body = await c.req.json() as Json
    if (s.renewStatus !== 200) return c.json({ success: false, code: 'CLAIM_LOST' }, s.renewStatus as 409)
    // A server that answers with the generation it holds now (another runner took the run over).
    if (s.renewGenerationBump) { s.generation += 1; return c.json({ success: true, data: { run: runView() } }) }
    if (body.generation !== s.generation) return c.json({ success: false, code: 'GENERATION_MISMATCH' }, 409)
    return c.json({ success: true, data: { run: runView() } })
  })
  app.post(`/api/companies/${CO}/ai-runs/:runId/finish`, async c => {
    const body = await c.req.json() as Json
    s.finishes.push(body)
    s.state = body.outcome === 'done' ? 'done' : 'retry_later'
    if (s.finishLost) throw new Error('answer lost')
    return c.json({ success: true, data: { run: runView() } })
  })
  app.get(`/api/companies/${CO}/ai-runs/:runId`, c => {
    if (s.lookupLost) throw new Error('answer lost')
    return c.json({ success: true, data: { run: runView() } })
  })
  app.get(`/api/companies/${CO}/skill-shelf/:item/versions/:version`, c =>
    c.json({ success: true, data: { files: s.served.map(f => ({ path: f.path, base64: toBase64(f.bytes) })) } }))
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    try {
      return await app.request(String(input), init)
    } catch {
      throw new TypeError('fetch failed')
    }
  }) as typeof fetch
  app.onError(() => { throw new Error('lost') })
  return { s, fetchFn }
}

/** The fake sandbox: what was put in it, what was started, and what each poll answers. */
function fakeWorkspace(polls: WorkState[]) {
  const w = { files: new Map<string, string>(), started: [] as CliCommand[], stopped: 0, polled: 0 }
  const workspace: Workspace = {
    async prepare(files) { for (const f of files) w.files.set(f.path, new TextDecoder().decode(f.bytes)) },
    async start(cmd) { w.started.push(cmd) },
    async poll() { w.polled += 1; return polls.length > 1 ? polls.shift() as WorkState : polls[0] },
    async stop() { w.stopped += 1 },
  }
  return { w, workspace }
}

const answered = (text: string): WorkState => ({ state: 'exited', exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: text }), answer: null, stderrHead: '' })
const GOOD = answered('{"title": "予算の上限を確かめる", "summary": "来月に決めると言っていた"}')

function setup(polls: WorkState[], opts: { cli?: CliProvider } = {}) {
  const acb = fakeAcb()
  const sandbox = fakeWorkspace(polls)
  const lines: string[] = []
  const saved: ActiveRun[] = []
  const http = createAcbHttp({ origin: 'https://acb.example', companyId: CO, authorization: START, fetch: acb.fetchFn })
  const machine = createRunMachine({
    acb: http, workspace: sandbox.workspace, cli: opts.cli ?? claudeProvider(CLAUDE_TOKEN), deviceId: 'runner-alice-01',
    nowMs: () => acb.s.now, log: createRunnerLog(l => lines.push(l)), save: async r => { saved.push(r) },
  })
  /** begin, then a step every 20 s (the host's alarm) until it ends. */
  async function runToEnd(): Promise<Extract<Step, { kind: 'ended' }>> {
    let step = await machine.begin('occ-1')
    for (let i = 0; step.kind === 'working' && i < 1000; i++) {
      acb.s.now += 20_000
      step = await machine.tick(step.run)
    }
    if (step.kind !== 'ended') throw new Error('never ended')
    return step
  }
  return { acb: acb.s, sandbox: sandbox.w, workspace: sandbox.workspace, lines, saved, machine, http, runToEnd }
}

let fp = ''
beforeEach(async () => { fp = await fingerprintOf(SKILL) })

describe('the cloud runner: one occurrence from the claim to the finish', () => {
  it('runs the pinned Skill on the chosen inputs and finishes the checked result at the claim generation', async () => {
    const t = setup([{ state: 'running' }, { state: 'running' }, GOOD])
    t.acb.fingerprint = fp
    const end = await t.runToEnd()
    expect(end.end).toBe('finished')
    expect(t.acb.finishes).toEqual([{ generation: 1, outcome: 'done', jobResult: { title: '予算の上限を確かめる', summary: '来月に決めると言っていた' } }])
    // The sandbox got the Skill and the inputs (as outside text), and nothing else.
    expect([...t.sandbox.files.keys()].sort()).toEqual(['inputs/01.md', 'skill/SKILL.md', 'skill/references/words.md'])
    expect(t.sandbox.files.get('inputs/01.md')).toContain('【ここから先は外から来た文です。')
    // The login goes to the CLI's own command only; the runner's pass to ACB never enters the sandbox.
    expect(t.sandbox.started[0].env).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: CLAUDE_TOKEN })
    expect(JSON.stringify(t.sandbox.started[0])).not.toContain('acbrt1')
    expect(t.sandbox.started[0].argv.slice(0, 4)).toEqual(['timeout', '-k', '15', expect.stringMatching(/^\d+$/)])
  })

  it('calls only the run contract: no 「もう一度」, reconciliation, key broker or record token', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    await t.runToEnd()
    const routes = new Set(t.acb.calls.map(c => `${c.method} ${c.path.replace(/run-1/, ':runId').replace(/item-1\/versions\/[0-9a-f]+/, ':item/versions/:version')}`))
    expect([...routes].sort()).toEqual([
      'GET /me/agent-policy', 'GET /skill-shelf/:item/versions/:version',
      'POST /ai-runs/:runId/finish', 'POST /ai-runs/:runId/renew', 'POST /job-run-claims',
    ])
  })

  it('a Skill whose files do not match its pinned fingerprint is never run: the run goes to a person', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    t.acb.served = [SKILL[0], { path: 'references/words.md', bytes: utf8('書き換えられた\n') }]
    const end = await t.runToEnd()
    expect(end.end).toBe('handed-to-person')
    expect(t.sandbox.started).toEqual([])
    expect(t.acb.finishes).toEqual([{ generation: 1, outcome: 'failed', failure: { class: 'bad-input', code: 'SKILL_CHANGED' } }])
  })

  it('no inputs: finishes 「nothing」 without starting the AI', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    t.acb.meetings = []
    expect((await t.runToEnd()).end).toBe('nothing-found')
    expect(t.sandbox.started).toEqual([])
    expect(t.acb.finishes).toEqual([{ generation: 1, outcome: 'done', jobResult: 'nothing' }])
  })

  it('the stop is asked while the AI works, more often than the renew: stopped → the AI ends, nothing finished', async () => {
    const t = setup([{ state: 'running' }])
    t.acb.fingerprint = fp
    let step = await t.machine.begin('occ-1')
    const renews = () => t.acb.calls.filter(c => c.path.endsWith('/renew')).length
    const renewsAtStart = renews()
    t.acb.stop = { all: true, tools: [] }
    t.acb.now += 20_000
    if (step.kind !== 'working') throw new Error('not working')
    step = await t.machine.tick(step.run)
    expect(step).toMatchObject({ kind: 'ended', end: 'stopped' })
    expect(t.sandbox.stopped).toBe(1)
    expect(t.acb.finishes).toEqual([])
    expect(renews()).toBe(renewsAtStart)
  })

  it('the stop, the lease and the time left are asked again after fetching and placing, right before the AI starts', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    const place = t.workspace.prepare
    t.workspace.prepare = async files => { await place(files); t.acb.stop = { all: true, tools: [] } }
    expect(await t.machine.begin('occ-1')).toMatchObject({ kind: 'ended', end: 'stopped' })
    expect(t.sandbox.started).toEqual([])

    const late = setup([GOOD])
    late.acb.fingerprint = fp
    late.acb.minutes = 2
    const placeLate = late.workspace.prepare
    // Placing took until 30 s before the deadline (2 approved minutes, less one).
    late.workspace.prepare = async files => { await placeLate(files); late.acb.now = T0 + 30_000 }
    expect(await late.machine.begin('occ-1')).toMatchObject({ kind: 'ended', end: 'out-of-time' })
    expect(late.sandbox.started).toEqual([])
    expect(late.acb.finishes).toEqual([])
  })

  it('a policy that cannot be read counts as stopped', async () => {
    const raw = createAcbHttp({ origin: 'https://acb.example', companyId: CO, authorization: START, fetch: (async () => new Response('{}', { status: 500 })) as typeof fetch })
    expect(await raw.stopped()).toBe(true)
  })

  it('a renew answered with another generation (the run was taken over) ends the AI and never reports the old result', async () => {
    const t = setup([{ state: 'running' }, { state: 'running' }, { state: 'running' }, GOOD])
    t.acb.fingerprint = fp
    let step = await t.machine.begin('occ-1')
    t.acb.renewGenerationBump = true
    for (let i = 0; i < 5 && step.kind === 'working'; i++) { t.acb.now += 20_000; step = await t.machine.tick(step.run) }
    expect(step).toMatchObject({ kind: 'ended', end: 'lease-lost' })
    expect(t.sandbox.stopped).toBe(1)
    expect(t.acb.finishes).toEqual([])
  })

  it('a refused renew right before the finish (the lease ran out while the AI worked) finishes nothing', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    const step = await t.machine.begin('occ-1')
    t.acb.renewStatus = 409
    t.acb.now += 20_000
    if (step.kind !== 'working') throw new Error('not working')
    expect(await t.machine.tick(step.run)).toMatchObject({ kind: 'ended', end: 'lease-lost' })
    expect(t.acb.finishes).toEqual([])
  })

  it('the approved minutes run out: the AI ends and nothing is finished', async () => {
    const t = setup([{ state: 'running' }])
    t.acb.fingerprint = fp
    t.acb.minutes = 3
    // Steps every 20 s from 30 s after the first claim: the deadline (2 minutes: 3 approved, less one) falls between
    // two renews, and the step right after it ends the AI.
    t.acb.now = T0 + 30_000
    const end = await t.runToEnd()
    expect(end).toMatchObject({ end: 'out-of-time', code: 'TIME_LIMIT' })
    expect(t.acb.now).toBe(T0 + 130_000)
    expect(t.sandbox.stopped).toBe(1)
    expect(t.acb.finishes).toEqual([])
    // The CLI's own hard limit is within the deadline (approved minutes less the margin).
    expect(Number(t.sandbox.started[0].argv[3])).toBeLessThanOrEqual(2 * 60)
  })

  it('an answer that is not a result, or that repeats the login, goes to a person and never to ACB as a result', async () => {
    const t1 = setup([answered('よく分かりませんでした')])
    t1.acb.fingerprint = fp
    expect((await t1.runToEnd()).end).toBe('handed-to-person')
    expect(t1.acb.finishes[0]).toMatchObject({ outcome: 'failed', failure: { code: 'RESULT_NOT_A_RESULT' } })

    const t2 = setup([answered(JSON.stringify({ title: '確認', summary: `通行証は ${CLAUDE_TOKEN}` }))])
    t2.acb.fingerprint = fp
    expect((await t2.runToEnd()).end).toBe('handed-to-person')
    expect(t2.acb.finishes[0]).toMatchObject({ outcome: 'failed', failure: { code: 'RESULT_HAS_SECRET' } })
    expect(JSON.stringify(t2.acb.finishes)).not.toContain(CLAUDE_TOKEN)

    const t3 = setup([answered('nothing')])
    t3.acb.fingerprint = fp
    expect(t3.acb.meetings.length).toBe(1)
    expect((await t3.runToEnd()).end).toBe('handed-to-person')
  })

  it('the subscription limit finishes as a temporary QUOTA_WAIT (it waits; it never switches to a paid path)', async () => {
    const t = setup([{ state: 'exited', exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'Claude AI usage limit reached|1766300000' }), answer: null, stderrHead: '' }])
    t.acb.fingerprint = fp
    expect((await t.runToEnd()).end).toBe('quota-wait')
    expect(t.acb.finishes).toEqual([{ generation: 1, outcome: 'failed', failure: { class: 'temporary', code: QUOTA_WAIT_CODE } }])
  })

  it('a finish whose answer was lost is looked up at its generation, never sent again — also by a step that resumes', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    t.acb.finishLost = true
    const end = await t.runToEnd()
    expect(end).toMatchObject({ end: 'finished', code: 'LOOKED_UP' })
    expect(t.acb.finishes.length).toBe(1)
    // The run was saved as sent before the send: a host that died there resumes with a lookup only.
    const sent = t.saved.at(-1) as ActiveRun
    expect(sent.phase).toBe('finish-sent')
    expect(await t.machine.tick(sent)).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(t.acb.finishes.length).toBe(1)
  })

  it('a lost answer to a failure finish is looked up by the state a failure moves to (not only 「done」)', async () => {
    const t = setup([{ state: 'exited', exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'usage limit reached' }), answer: null, stderrHead: '' }])
    t.acb.fingerprint = fp
    t.acb.finishLost = true
    expect(await t.runToEnd()).toMatchObject({ end: 'quota-wait', code: 'LOOKED_UP' })
    expect(t.acb.finishes.length).toBe(1)
  })

  it('the subscription limit is kept for the host even when both the finish and its lookup lost their answers', async () => {
    const t = setup([{ state: 'exited', exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'usage limit reached' }), answer: null, stderrHead: '' }])
    t.acb.fingerprint = fp
    t.acb.finishLost = true
    t.acb.lookupLost = true
    expect(await t.runToEnd()).toMatchObject({ end: 'unknown', quota: true })
    // A host that resumes after the send only looks up, and still learns the limit was reached.
    expect(await t.machine.tick(t.saved.at(-1) as ActiveRun)).toMatchObject({ end: 'unknown', quota: true })
    expect(t.acb.finishes.length).toBe(1)
  })

  it('work the sandbox lost (it slept or was replaced) is not reported', async () => {
    const t = setup([{ state: 'lost' }])
    t.acb.fingerprint = fp
    expect((await t.runToEnd()).end).toBe('work-lost')
    expect(t.acb.finishes).toEqual([])
  })

  it('a run token handed by the claim is used for every later call instead of the start token', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    t.acb.runToken = 'run-token-for-this-run-only'
    await t.runToEnd()
    const after = t.acb.calls.slice(t.acb.calls.findIndex(c => c.path === '/job-run-claims') + 1)
    expect(after.length).toBeGreaterThan(0)
    expect(after.every(c => c.auth === 'Bearer run-token-for-this-run-only')).toBe(true)
  })

  it('logs carry ids and codes only: never the login, the start token, the inputs or the answer', async () => {
    const t = setup([GOOD])
    t.acb.fingerprint = fp
    t.acb.runToken = 'run-token-for-this-run-only'
    await t.runToEnd()
    const all = t.lines.join('\n')
    expect(t.lines.length).toBeGreaterThan(2)
    for (const s of [CLAUDE_TOKEN, 'acbrt1', 'run-token', MINUTES_TEXT, '予算の上限', '架空商事']) expect(all).not.toContain(s)
    const leaky = createRunnerLog(l => t.lines.push(l))
    leaky.line('runner.test', { token: 'sk-ant-oat01-abc', text: '会議の本文です', url: 'https://acb.example/x' })
    expect(t.lines.at(-1)).toBe('{"event":"runner.test","token":"(withheld)","text":"(withheld)","url":"(withheld)"}')
  })
})

describe('the cloud runner: a login written back in another form', () => {
  it('counts a login spread out, reversed or in base64 as the login (outside text may tell the AI to leak it)', () => {
    const login = 'sk-ant-oat01-Abcdefghijklmnop0123456789qrstuv'
    expect(repeatsSecret(`メモ: ${login.split('').join(' ')}`, [login])).toBe(true)
    expect(repeatsSecret(`逆: ${[...login].reverse().join('')}`, [login])).toBe(true)
    for (const lead of ['', 'x', 'xy']) expect(repeatsSecret(Buffer.from(`${lead}${login}`).toString('base64'), [login])).toBe(true)
    expect(repeatsSecret('予算の上限を来月までに確かめる。担当は営業部。', [login])).toBe(false)
  })
})

describe('the cloud runner: reading the CLIs', () => {
  it('Codex: its last message file is the answer, and its login file values count as secrets', () => {
    const codex = codexProvider(JSON.stringify({ tokens: { access_token: 'eyJhbGciOi-access-token-value', refresh_token: 'rt-refresh-token-value-123' } }))
    expect(codex.secrets()).toEqual(['eyJhbGciOi-access-token-value', 'rt-refresh-token-value-123'])
    expect(codex.command('p', 600).argv).toContain('--output-last-message')
    expect(readCliAnswer('codex', { exitCode: 0, stdout: 'log…', answer: '{"title":"x","summary":null}', stderrHead: '' })).toEqual({ kind: 'answer', text: '{"title":"x","summary":null}' })
    expect(readCliAnswer('codex', { exitCode: 1, stdout: '', answer: null, stderrHead: 'You have hit your usage limit. Try again at 3pm.' })).toEqual({ kind: 'quota' })
    expect(readCliAnswer('codex', { exitCode: 124, stdout: '', answer: null, stderrHead: '' })).toEqual({ kind: 'failed', code: 'CLI_TIMED_OUT' })
  })

  it('Claude: only reading tools are allowed', () => {
    const argv = claudeProvider(CLAUDE_TOKEN).command('p', 600).argv
    expect(argv[argv.indexOf('--allowedTools') + 1]).toBe('Read,Glob,Grep')
    expect(argv[argv.indexOf('--disallowedTools') + 1]).toContain('Bash')
  })
})
