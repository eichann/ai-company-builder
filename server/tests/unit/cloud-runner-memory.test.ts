/**
 * クラウド実行 付録F 「計算は使い捨て、会話は続く」: the runner keeps a 任せた仕事's conversation record (the CLI's own files) in the
 * member's runner between runs — sealed, bounded, expiring — and the next turn's fresh sandbox carries that conversation on,
 * or starts over (every request and the previous result read again) when it cannot. The runner's core
 * (runner/src/run-machine.ts) and its store (runner/src/work-memory.ts) with a fake ACB and a fake sandbox. Each test names
 * the decision it guards; each guard was broken once and its test failed.
 */
import { describe, it, expect } from 'vitest'
import { claudeProvider, codexProvider } from '../../../runner/src/cli'
import { createRunnerLog } from '../../../runner/src/log'
import { createRunMachine, type Step } from '../../../runner/src/run-machine'
import { createMemoryStore, MEMORY_LIMITS, type MemoryKv } from '../../../runner/src/work-memory'
import type { AcbApi, CliCommand, ClaimedRun, FinishBody, HomeFiles, WorkMemory, Workspace } from '../../../runner/src/ports'

const ROOT = btoa('r'.repeat(32))
const OTHER_ROOT = btoa('o'.repeat(32))
const WORK = 'wk_' + 'a'.repeat(32)
const T0 = Date.parse('2026-12-21T03:00:00.000Z')
const CLAUDE_TOKEN = 'sk-ant-oat01-only-in-the-runner-0123456789abcdef'
const SESSION = '11111111-2222-3333-4444-555555555555'

const kvOf = (): MemoryKv & { map: Map<string, unknown> } => {
  const map = new Map<string, unknown>()
  return { map, get: k => map.get(k), put: (k, v) => { map.set(k, v) }, delete: k => { map.delete(k) } }
}
const record = (o: Partial<WorkMemory> = {}): WorkMemory => ({
  attempt: 'try-turn-1', turn: 1, cli: 'claude', session: SESSION,
  files: [{ path: `.claude/projects/-workspace-run/${SESSION}.jsonl`, text: '{"type":"user","message":"比較表を作る"}\n' }],
  read: { '営業部/A社.md': 'h-a' }, ...o,
})

describe('会話の記録は、本人の実行係の中に封をして置き、ほかの人・ほかの仕事・ほかの試みでは開かない', () => {
  it('置いた記録は同じ実行係・同じ仕事・同じ試みでだけ開く', async () => {
    const kv = kvOf()
    const now = T0
    const store = createMemoryStore({ kv, root: ROOT, runner: 'runner-alice', nowMs: () => now })
    expect(await store.keep(WORK, record())).toBe('KEPT')
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: true, memory: { session: SESSION, turn: 1 } })
    // Sealed: nothing of the conversation is readable in the storage itself.
    expect(JSON.stringify([...kv.map.values()].map(v => (v as { data?: Uint8Array }).data ? new TextDecoder().decode((v as { data: Uint8Array }).data) : v))).not.toContain('比較表')
    // Another member's runner (its own key) on the same storage, another work, another try: not opened.
    expect(await createMemoryStore({ kv, root: ROOT, runner: 'runner-bob', nowMs: () => now }).load(WORK, 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_UNREADABLE' })
    expect(await store.keep(WORK, record())).toBe('KEPT')
    expect(await createMemoryStore({ kv, root: OTHER_ROOT, runner: 'runner-alice', nowMs: () => now }).load(WORK, 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_UNREADABLE' })
    expect(await store.keep(WORK, record())).toBe('KEPT')
    expect(await store.load('wk_' + 'b'.repeat(32), 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    expect(await store.load(WORK, 'try-turn-9')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
  })

  it('切れをほかの仕事の所へ移しても開かない（付け足しの印に仕事・試み・位置が入る）', async () => {
    const kv = kvOf()
    const store = createMemoryStore({ kv, root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const other = 'wk_' + 'd'.repeat(32)
    // The same try id on two works (as a runner could reuse one): the pieces of one do not open as the other's.
    await store.keep(WORK, record({ attempt: 'try-same-00', files: [{ path: '.claude/projects/-workspace-run/x.jsonl', text: 'この仕事の会話A' }] }))
    await store.keep(other, record({ attempt: 'try-same-00', files: [{ path: '.claude/projects/-workspace-run/x.jsonl', text: 'この仕事の会話B' }] }))
    // The other work's whole record put in this work's place (its pieces and its size in the index).
    const index = kv.get('memory:index') as Array<{ work: string; bytes: number; pieces: number }>
    const theirs = index.find(e => e.work === other)!
    kv.put('memory:index', index.map(e => (e.work === WORK ? { ...e, bytes: theirs.bytes, pieces: theirs.pieces } : e)))
    for (let i = 0; i < theirs.pieces; i++) kv.put(`memory:${WORK}:try-same-00:${i}`, kv.get(`memory:${other}:try-same-00:${i}`))
    expect(await store.load(WORK, 'try-same-00')).toMatchObject({ ok: false, code: 'MEMORY_UNREADABLE' })
  })

  it('CLI のフォルダの外のファイル（..・ほかの場所）は、置きも開きもしない', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    for (const path of ['.claude/../.bashrc', '.ssh/id_rsa', '/etc/passwd', '.codex/auth.json/../../x']) {
      expect(await store.keep(WORK, record({ files: [{ path, text: 'x' }] })), path).toBe('MEMORY_NOT_KEPT')
    }
  })
})

describe('記録は狭い上限と期限で消える', () => {
  it('最後に使ってから7日で消え、見回りは次に消える時刻を答える', async () => {
    let now = T0
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => now })
    await store.keep(WORK, record())
    expect(store.sweep()).toBe(T0 + MEMORY_LIMITS.keepMs)
    now = T0 + MEMORY_LIMITS.keepMs
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_EXPIRED' })
    await store.keep(WORK, record())
    now += MEMORY_LIMITS.keepMs
    expect(store.sweep()).toBeNull()
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
  })

  it('大きすぎる記録は置かない（前の記録も上書きしない）', async () => {
    const limits = { ...MEMORY_LIMITS, rawBytes: 1000 }
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0, limits })
    await store.keep(WORK, record())
    expect(await store.keep(WORK, record({ attempt: 'try-big-000', files: [{ path: '.claude/projects/-workspace-run/b.jsonl', text: 'x'.repeat(1001) }] }))).toBe('MEMORY_TOO_LARGE')
    expect(await store.load(WORK, 'try-big-000')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: true })
  })

  it('1つの仕事には、新しい2つの試みの記録まで', async () => {
    let now = T0
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => now })
    for (const a of ['try-1aaaaaa', 'try-2aaaaaa', 'try-3aaaaaa']) { now += 1; await store.keep(WORK, record({ attempt: a })) }
    expect(await store.load(WORK, 'try-1aaaaaa')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    expect(await store.load(WORK, 'try-2aaaaaa')).toMatchObject({ ok: true })
    expect(await store.load(WORK, 'try-3aaaaaa')).toMatchObject({ ok: true })
  })

  it('1人の合計を超えたら、使っていない古い記録から消す', async () => {
    let now = T0
    const random = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => String.fromCharCode(33 + (b % 90))).join('')
    const limits = { ...MEMORY_LIMITS, totalBytes: 9000, pieceBytes: 1000 }
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => now, limits })
    const big = (attempt: string) => record({ attempt, files: [{ path: '.claude/projects/-workspace-run/s.jsonl', text: random(4000) }] })
    for (const a of ['try-1aaaaaa', 'try-2aaaaaa', 'try-3aaaaaa']) { now += 1; expect(await store.keep(WORK, big(a))).toBe('KEPT') }
    expect(await store.load(WORK, 'try-1aaaaaa')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    // Another work's record pushes out the least recently used one (try-2 is older than try-3).
    now += 1
    expect(await store.keep('wk_' + 'c'.repeat(32), big('try-cccccccc'))).toBe('KEPT')
    expect(await store.load(WORK, 'try-2aaaaaa')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    expect(await store.load(WORK, 'try-3aaaaaa')).toMatchObject({ ok: true })
  })

  it('実行係を止めた後は、封をしている途中だった記録も残さない', async () => {
    let alive = true
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0, alive: () => alive })
    const keeping = store.keep(WORK, record())
    alive = false
    store.forgetAll()
    expect(await keeping).toBe('MEMORY_NOT_KEPT')
    expect(store.sweep()).toBeNull()
  })

  it('ほかの試みの記録を捨てる・全部忘れる（実行係を止めた時）', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    await store.keep(WORK, record({ attempt: 'try-keep00' }))
    await store.keep(WORK, record({ attempt: 'try-drop00' }))
    await store.forgetOthers(WORK, 'try-keep00')
    expect(await store.load(WORK, 'try-drop00')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    expect(await store.load(WORK, 'try-keep00')).toMatchObject({ ok: true })
    store.forgetAll()
    expect(await store.load(WORK, 'try-keep00')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
  })
})

// ---- the run machine on a work's turn -------------------------------------------------------------------------------

const FILES: Record<string, string> = { '営業部/A社.md': 'A社は安い', '営業部/B社.md': 'B社は速い' }

function fakeAcb(work: NonNullable<ClaimedRun['work']>, files: Record<string, string> = FILES) {
  const s = { finishes: [] as FinishBody[], now: T0 }
  const lease = () => ({ status: 200, code: null, data: { generation: 1, claimExpiresAt: new Date(s.now + 15 * 60_000).toISOString() } })
  const acb: AcbApi = {
    async stopped() { return false },
    async claim() { return { status: 201, code: null, data: { runId: work.workId, generation: 1, createdAt: new Date(s.now).toISOString(), claimExpiresAt: new Date(s.now + 15 * 60_000).toISOString(), minutes: 60, procedure: null, inputs: [], work } } },
    async renew() { return lease() },
    async finish(_r, _g, body) { s.finishes.push(body); return { status: 200, code: null, data: null } },
    async lookup() { return { status: 200, code: null, data: { state: 'done', generation: 1 } } },
    async skillFiles() { return null },
    async workFiles() { return Object.keys(files) },
    async workFile(path) { return path in files ? { text: files[path], binary: false } : null },
  }
  return { s, acb }
}

/** The fake sandbox: the run folder, the home (the CLI's records), the commands started, what each command answers. */
function fakeSandbox(answers: Array<{ exitCode: number; stdout: string; answer?: string | null; writes?: HomeFiles }>) {
  const w = { files: new Map<string, string>(), home: new Map<string, string>(), started: [] as CliCommand[] }
  let current: (typeof answers)[number] | null = null
  const glob = (p: string) => new RegExp(`^${p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')}$`)
  const workspace: Workspace = {
    async prepare(files) { for (const f of files) w.files.set(f.path, new TextDecoder().decode(f.bytes)) },
    async start(cmd) { w.started.push(cmd); current = answers.shift() ?? null; for (const f of current?.writes ?? []) w.home.set(f.path, (w.home.get(f.path) ?? '') + f.text) },
    async poll() { return current ? { state: 'exited', exitCode: current.exitCode, stdout: current.stdout, answer: current.answer ?? null, stderrHead: '' } : { state: 'lost' } },
    async stop() {},
    async readHome(patterns) {
      const found = [...w.home.entries()].filter(([p]) => patterns.some(g => glob(g).test(p))).map(([path, text]) => ({ path, text }))
      return found.length ? { ok: true, files: found } : { ok: false, code: 'MISSING' }
    },
    async writeHome(files) { for (const f of files) w.home.set(f.path, f.text) },
  }
  return { w, workspace }
}

const claudeAnswer = (result: string, writes: HomeFiles = []) => ({ exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ result }) }), writes })
const claudeRecord = (id: string, text: string): HomeFiles => [{ path: `.claude/projects/-workspace-run/${id}.jsonl`, text }]

function workOf(o: Partial<NonNullable<ClaimedRun['work']>> = {}): NonNullable<ClaimedRun['work']> {
  return { workId: WORK, title: '比較表', goal: '競合を比べる', doneWhen: '表がある', inputs: ['営業部'], progress: null, turn: 1, followUp: null, ...o }
}

async function runTurn(opts: { work: NonNullable<ClaimedRun['work']>; store: ReturnType<typeof createMemoryStore>; answers: Parameters<typeof fakeSandbox>[0]; attempt: string; files?: Record<string, string>; codex?: boolean; laterMs?: number; onFinish?: () => void; finishStatus?: number }) {
  const { s, acb } = fakeAcb(opts.work, opts.files)
  const finish = acb.finish.bind(acb)
  acb.finish = async (r, g, b) => { opts.onFinish?.(); if (opts.finishStatus) { s.finishes.push(b); return { status: opts.finishStatus, code: 'RUN_SUPERSEDED', data: null } } return finish(r, g, b) }
  const { w, workspace } = fakeSandbox(opts.answers)
  const lines: string[] = []
  let ids = 0
  const cli = opts.codex ? codexProvider(JSON.stringify({ tokens: { access_token: 'codex-access-token-0123456789abcdef' } })) : { ...claudeProvider(CLAUDE_TOKEN), conversation: { ...claudeProvider(CLAUDE_TOKEN).conversation!, newId: () => `${SESSION.slice(0, -1)}${ids++}` } }
  const machine = createRunMachine({
    acb, workspace, cli, deviceId: 'runner-alice', nowMs: () => s.now, log: createRunnerLog(l => lines.push(l)), save: async () => {},
    memory: opts.store, newAttempt: () => opts.attempt,
  })
  let step: Step = await machine.begin(WORK)
  // The CLI answers this much later (the clock moves on while it works).
  s.now += opts.laterMs ?? 0
  for (let i = 0; i < 5 && step.kind === 'working'; i++) step = await machine.tick(step.run)
  return { step, s, w, lines }
}

const followUp = (o: Partial<NonNullable<NonNullable<ClaimedRun['work']>['followUp']>> = {}) =>
  ({ request: '価格の列を足して', earlier: [], previous: '比較表 v1', previousAttempt: 'try-turn-1', ...o })

describe('1回目の答えの前に会話の記録を残し、2回目はその続きとして答える', () => {
  it('1回目：新しい会話で始め、終わりを送る前にその会話の記録を残し、回と試みを添えて終える', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const first = await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(`${SESSION.slice(0, -1)}0`, '1回目の会話'))] })
    expect(first.step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(first.w.started[0].argv).toContain('--session-id')
    expect(first.s.finishes).toEqual([{ outcome: 'done', result: '比較表 v1', turn: 1, continuity: { attempt: 'try-turn-1' } }])
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: true, memory: { turn: 1, session: `${SESSION.slice(0, -1)}0`, files: [{ text: '1回目の会話' }] } })
  })

  it('2回目：ACB が採った試みの記録を新しいサンドボックスに戻し、同じ会話を --resume で続け、変わったファイルの名前を伝える', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const id = `${SESSION.slice(0, -1)}0`
    await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(id, '1回目の会話'))] })
    const second = await runTurn({
      work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', files: { ...FILES, '営業部/A社.md': 'A社は値上げした' },
      answers: [claudeAnswer('比較表 v2', claudeRecord(id, '\n2回目の会話'))],
    })
    expect(second.step).toMatchObject({ kind: 'ended', end: 'finished' })
    const argv = second.w.started[0].argv
    expect(argv.slice(argv.indexOf('--resume'), argv.indexOf('--resume') + 2)).toEqual(['--resume', id])
    expect(second.w.home.get(`.claude/projects/-workspace-run/${id}.jsonl`)).toBe('1回目の会話\n2回目の会話')
    const prompt = argv[argv.indexOf('-p') + 1]
    // Every changed file is named, in a file of its own (never cut short in the prompt).
    expect(prompt).toContain('inputs/03-changed.md')
    expect(second.w.files.get('inputs/03-changed.md')).toContain('inputs/files/営業部/A社.md')
    expect(second.w.files.get('inputs/03-changed.md')).not.toContain('B社.md')
    // The member's words reach the AI as a file of outside data, never as the prompt itself.
    expect(prompt).not.toContain('価格の列を足して')
    expect(second.w.files.get('inputs/02-follow-up.md')).toContain('価格の列を足して')
    expect(second.s.finishes).toEqual([{ outcome: 'done', result: '比較表 v2', turn: 2, continuity: { from: 'memory', attempt: 'try-turn-2' } }])
  })

  it('記録が無ければ、それまでの依頼と前回のできたものを渡して最初から答え、fresh と添える', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const r = await runTurn({ work: workOf({ turn: 3, followUp: followUp({ earlier: [{ turn: 2, request: '単位を円に' }], previous: '比較表 v2' }) }), store, attempt: 'try-turn-3', answers: [claudeAnswer('比較表 v3')] })
    expect(r.w.started[0].argv).not.toContain('--resume')
    expect(r.w.files.get('inputs/01-earlier.md')).toContain('単位を円に')
    expect(r.w.files.get('inputs/01-earlier.md')).toContain('比較表 v2')
    expect(r.s.finishes[0]).toMatchObject({ turn: 3, continuity: { from: 'fresh', attempt: 'try-turn-3' } })
    expect(r.lines.some(l => l.includes('"code":"MEMORY_MISSING"'))).toBe(true)
  })

  it('ACB が採らなかった試みの記録は使わない（同じ仕事のほかの記録は捨てる）', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    await store.keep(WORK, record({ attempt: 'try-not-taken' }))
    const r = await runTurn({ work: workOf({ turn: 2, followUp: followUp({ previousAttempt: 'try-taken-00' }) }), store, attempt: 'try-turn-2', answers: [claudeAnswer('比較表 v2')] })
    expect(r.w.started[0].argv).not.toContain('--resume')
    expect(await store.load(WORK, 'try-not-taken')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
  })

  it('前に読んだファイルが今は渡されない（読めなくなった・消えた）なら、記録を使わず最初から', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const id = `${SESSION.slice(0, -1)}0`
    await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(id, '1回目の会話（B社の中身を含む）'))] })
    const r = await runTurn({ work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', files: { '営業部/A社.md': FILES['営業部/A社.md'] }, answers: [claudeAnswer('比較表 v2')] })
    expect(r.w.started[0].argv).not.toContain('--resume')
    expect(r.w.home.size).toBe(0)
    expect(r.lines.some(l => l.includes('"code":"MEMORY_INPUTS_GONE"'))).toBe(true)
  })

  it('前と違う AI の契約で動くときは、記録を使わず最初から', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    await store.keep(WORK, record())
    const r = await runTurn({ work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', codex: true, answers: [{ exitCode: 0, stdout: '', answer: '{"result": "比較表 v2"}' }] })
    expect(r.w.started[0].argv).not.toContain('resume')
    expect(r.lines.some(l => l.includes('"code":"MEMORY_OTHER_AI"'))).toBe(true)
  })

  it('続きの CLI が失敗したら、同じ実行の中で1回だけ最初からやり直す（前の答えは拾わない）', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const id = `${SESSION.slice(0, -1)}0`
    await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(id, '1回目の会話'))] })
    const r = await runTurn({
      work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2',
      answers: [{ exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'No conversation found with session ID: x' }) }, claudeAnswer('比較表 v2（最初から）')],
    })
    expect(r.w.started).toHaveLength(2)
    expect(r.w.started[0].argv).toContain('--resume')
    expect(r.w.started[1].argv).toContain('--session-id')
    expect(r.s.finishes).toEqual([{ outcome: 'done', result: '比較表 v2（最初から）', turn: 2, continuity: { from: 'fresh', attempt: 'try-turn-2' } }])
  })

  it('続きの CLI が時間切れ・答え無し・使える量の上限で終わったら、最初からやり直さない', async () => {
    const id = `${SESSION.slice(0, -1)}0`
    for (const failed of [{ exitCode: 124, stdout: '' }, { exitCode: 0, stdout: JSON.stringify({ type: 'result', is_error: false }) }, { exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'usage limit reached' }) }]) {
      const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
      await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(id, '1回目の会話'))] })
      const r = await runTurn({ work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', answers: [failed, claudeAnswer('やり直しの答え')] })
      expect(r.w.started, String(failed.exitCode)).toHaveLength(1)
      expect(r.s.finishes[0]).toMatchObject({ outcome: 'failed' })
    }
  })

  it('続きの CLI がほかの理由で失敗したら（通信の失敗など）、最初からやり直さない', async () => {
    const id = `${SESSION.slice(0, -1)}0`
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(id, '1回目の会話'))] })
    const r = await runTurn({ work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', answers: [{ exitCode: 1, stdout: JSON.stringify({ is_error: true, result: 'API Error: Connection error.' }) }, claudeAnswer('やり直しの答え')] })
    expect(r.w.started).toHaveLength(1)
    expect(r.s.finishes[0]).toMatchObject({ outcome: 'failed' })
  })

  it('できたものを先に返し、そのあと（サンドボックスを壊す前）に会話の記録を残す。終わりが断られたら残さない', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const order: string[] = []
    const keep = store.keep.bind(store)
    store.keep = async (w, m) => { order.push('keep'); return keep(w, m) }
    const r = await runTurn({ work: workOf(), store, attempt: 'try-turn-1', laterMs: 58 * 60_000, answers: [claudeAnswer('比較表 v1', claudeRecord(`${SESSION.slice(0, -1)}0`, '1回目の会話'))], onFinish: () => order.push('finish') })
    expect(r.step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(order).toEqual(['finish', 'keep'])
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: true })
    // A finish ACB refused: no record of that try.
    const refused = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    await runTurn({ work: workOf(), store: refused, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(`${SESSION.slice(0, -1)}0`, '1回目の会話'))], finishStatus: 409 })
    expect(await refused.load(WORK, 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
  })

  it('ログインを含む会話の記録は残さない（できたものは返す）', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const r = await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(`${SESSION.slice(0, -1)}0`, `env: ${CLAUDE_TOKEN}`))] })
    expect(r.step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: false, code: 'MEMORY_MISSING' })
    expect(r.lines.some(l => l.includes('MEMORY_HAS_SECRET'))).toBe(true)
  })

  it('ログには依頼の文・会話・セッションの id・ファイルの名前を出さない', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const id = `${SESSION.slice(0, -1)}0`
    const a = await runTurn({ work: workOf(), store, attempt: 'try-turn-1', answers: [claudeAnswer('比較表 v1', claudeRecord(id, '1回目の会話'))] })
    const b = await runTurn({ work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', answers: [claudeAnswer('比較表 v2', claudeRecord(id, '2回目'))] })
    const log = [...a.lines, ...b.lines].join('\n')
    for (const secret of ['価格の列を足して', '1回目の会話', id, 'A社', '比較表']) expect(log).not.toContain(secret)
    expect(log).toContain('runner.memory-kept')
    expect(log).toContain('runner.memory-restored')
  })
})

describe('Codex の会話は、出力の thread.started で id を知り、読むだけのまま resume で続ける', () => {
  it('1回目の出力から id を取って記録を残し、2回目は --sandbox read-only を resume の前に置いて続ける', async () => {
    const store = createMemoryStore({ kv: kvOf(), root: ROOT, runner: 'runner-alice', nowMs: () => T0 })
    const id = '019b0000-aaaa-bbbb-cccc-000000000001'
    const rollout = `.codex/sessions/2026/12/21/rollout-2026-12-21T03-00-00-${id}.jsonl`
    const started = `${JSON.stringify({ type: 'thread.started', thread_id: id })}\n${JSON.stringify({ type: 'turn.completed' })}\n`
    await runTurn({ work: workOf(), store, attempt: 'try-turn-1', codex: true, answers: [{ exitCode: 0, stdout: started, answer: '{"result": "v1"}', writes: [{ path: rollout, text: '1回目' }] }] })
    expect(await store.load(WORK, 'try-turn-1')).toMatchObject({ ok: true, memory: { cli: 'codex', session: id } })
    const r = await runTurn({ work: workOf({ turn: 2, followUp: followUp() }), store, attempt: 'try-turn-2', codex: true, answers: [{ exitCode: 0, stdout: started, answer: '{"result": "v2"}', writes: [{ path: rollout, text: '\n2回目' }] }] })
    const argv = r.w.started[0].argv
    expect(argv.indexOf('--sandbox')).toBeLessThan(argv.indexOf('resume'))
    expect(argv[argv.indexOf('--sandbox') + 1]).toBe('read-only')
    expect(argv).toContain(id)
    expect(r.w.home.get(rollout)).toBe('1回目\n2回目')
    expect(r.s.finishes[0]).toMatchObject({ turn: 2, continuity: { from: 'memory' } })
  })
})

describe('今までの実行（記録の店が無い・最初の回）は変わらない', () => {
  it('記録の店が無い実行係でも1回目は今までどおり終わり、回と試みだけを添える', async () => {
    const { s, acb } = fakeAcb(workOf())
    const { w, workspace } = fakeSandbox([claudeAnswer('比較表 v1')])
    const machine = createRunMachine({ acb, workspace, cli: claudeProvider(CLAUDE_TOKEN), deviceId: 'runner-alice', nowMs: () => s.now, log: createRunnerLog(() => {}), save: async () => {}, newAttempt: () => 'try-plain-1' })
    let step: Step = await machine.begin(WORK)
    for (let i = 0; i < 3 && step.kind === 'working'; i++) step = await machine.tick(step.run)
    expect(step).toMatchObject({ kind: 'ended', end: 'finished' })
    expect(s.finishes).toEqual([{ outcome: 'done', result: '比較表 v1', turn: 1, continuity: { attempt: 'try-plain-1' } }])
    expect(w.started).toHaveLength(1)
  })
})
