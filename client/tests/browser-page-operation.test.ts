/**
 * The operator's look → ask → act loop as seen from outside (a write task run through `wireBrowserWork`, everything
 * around it a fake): the order the server, the window and the operator are asked in, the material's very letters, and
 * each way the loop stops — with why, and with nothing more done after it. A fictional site only.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - before every step the server is asked, then the page is read, then its screen taken, then the operator asked;
 * - a stop at any point between two of these does nothing further (no answer asked for, no action done);
 * - "a write may have been sent" is told as unknown, ahead of a stop at the same moment.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserContext } from '../electron/features/browser/context'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { wireBrowserWork } from '../electron/features/browser/work'
import { readBrowserPageSnapshot, type BrowserAim, type BrowserBrowseAction, type BrowserBrowseSurface, type BrowserWorkHooks } from '../shared/browser-browse'
import type { BrowserOperatorToolset } from '../shared/browser-operator-toolsets'
import { workWordsForAi, type WorkStopReason } from '../shared/browser-frame-writes'

const COMPANY = '11111111-2222-4333-8444-555555555555'
const HOST = 'shop.example'
const RUN = `bo_${'a'.repeat(32)}`
const FRAME_RUN = `bf_${'b'.repeat(32)}`

interface World {
  answers: string[]
  /** Told every call as it is made (its name and which time this is), before it answers. */
  on?: (call: string, w: { stopAi(): void; hooks: BrowserWorkHooks }) => void
  continued?: (n: number) => BrowserLinesAnswer
  /** From this look on: the page cannot be read / holds a frame the write gate does not see. */
  unreadableFrom?: number
  uncleanFrom?: number
  signInFrom?: number
  operatorFails?: boolean
  aim?: (a: BrowserBrowseAction) => BrowserAim
  act?: (a: BrowserBrowseAction) => { outcome: 'ok' } | { outcome: 'failed' }
  now?: () => number
  operateMs?: number
  toolset?: BrowserOperatorToolset
  /** The Skill waits for the card: the preview's loop comes first. */
  preview?: true
}

/** A pre-approved Skill's run (no card, no preview): only the work's loop. */
function world(o: World) {
  const calls: string[] = []
  const jobs: Array<Parameters<PreviewOperator['step']>[0]> = []
  const logged: Array<{ steps: unknown[]; outcome: string; reason?: string }> = []
  let hooks: BrowserWorkHooks = undefined as never
  let aiStopped = false
  const seen = new Map<string, number>()
  const call = (name: string) => {
    const n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    calls.push(name)
    o.on?.(`${name} ${n}`, { stopAi: () => { aiStopped = true }, hooks })
    return n
  }
  let cleanAsked = 0
  const win: BrowserBrowseSurface = {
    async enter(_stopped, h) { hooks = h!; return true },
    async leave() {},
    async snapshot() {
      const n = call('look')
      if (o.unreadableFrom !== undefined && n >= o.unreadableFrom) return null
      const signIn = o.signInFrom !== undefined && n >= o.signInFrom
      return readBrowserPageSnapshot(JSON.stringify({
        address: `https://${HOST}/items/new?from=menu`, title: '品物の登録', viewport: [800, 600], text: '品物を登録します', truncated: false,
        elements: [
          { ref: 1, role: 'button', name: '登録', logLabel: '登録' }, { ref: 2, role: 'textbox', name: '名前', value: '', logLabel: '名前' },
          ...(signIn ? [{ ref: 3, role: 'password', name: 'パスワード', logLabel: 'パスワード' }] : []),
        ],
      }), HOST)
    },
    async screenshot() { call('screen'); return { mediaType: 'image/jpeg', data: new Uint8Array([1]), width: 800, height: 600 } },
    ...(o.aim ? { async aim(a: BrowserBrowseAction) { call('aim'); return o.aim!(a) } } : {}),
    async act(a, signal) { call(`act ${a.do}`); assert.equal(signal.aborted, false); return o.act?.(a) ?? { outcome: 'ok' } },
    pageClean: () => o.uncleanFrom === undefined || ++cleanAsked < o.uncleanFrom,
    closed: () => false,
  }
  const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })
  const api = {
    async runStart() { return ok({ runId: RUN, leaseMs: 120_000, ...(o.operateMs !== undefined ? { operateMs: o.operateMs } : {}) }) },
    async runContinue() { const n = call('continue'); return o.continued?.(n) ?? ok({}) },
    async runFinish(_c: string, _r: string, body: never) { logged.push(body); return ok({}) },
    async frameStart() {
      return ok({
        runId: FRAME_RUN, state: o.preview ? 'waiting' : 'open', endReason: null, host: HOST, source: 'skill', skill: 'items', planHash: 'c'.repeat(64), needsApproval: o.preview ?? false, approval: o.preview ? null : 'pre_approved',
        createdAt: '', expiresAt: '', endedAt: null, frames: [{ frame: 1, method: 'POST', path: '/items', fields: {}, max: 1, used: 0, left: 1 }], writes: [], approvalToken: o.preview ? 'd'.repeat(64) : null, afterRead: [], neverRead: [],
      })
    },
    async framePermit() { return ok({ write: 1, frame: 1, permittedAt: new Date().toISOString(), validMs: 5000 }) },
    async frameReport() { return ok({}) },
    async frameGet() { return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameEnd() { return ok({}) },
  }
  let n = 0
  const operator: PreviewOperator = {
    model: 'm-1',
    async resolve() { return { ok: true, cli: { path: '/bin/operator', pathDirs: ['/bin'] } } },
    async step(job) {
      call('ask'); jobs.push(job)
      return o.operatorFails ? { ok: false, code: 'cancelled' } : { ok: true, text: o.answers[n++] ?? '{"do":"stop","why":"blocked","unread":[]}' }
    },
  }
  const wiring = wireBrowserWork({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => aiStopped,
    window: () => win, registered: () => true, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }), api: api as never, operator: () => operator, cliPath: () => '/bin/operator', parentEnv: () => ({ LANG: 'ja' }),
    writeStartMs: 1, pressGapMs: 1, ...(o.now ? { now: o.now } : {}), ...(o.toolset ? { toolset: () => o.toolset! } : {}),
  })
  const run = async () => (await wiring.work({
    companyId: COMPANY, conversationId: 'conv-1', companyRoot: null, site: HOST, task: '品物を1つ登録する', skill: 'items', said: ['1つだけ'], values: [{ label: '名前', value: '冬の\n箱' }], items: ['番号'],
    signal: new AbortController().signal, onCard: () => {},
  })).words
  const trail = () => { const c = wiring.card(COMPANY, FRAME_RUN); assert.ok(c?.ok); return c.view.trail?.at(-1) }
  return { calls, jobs, logged, run, trail }
}

const stoppedWords = (why: WorkStopReason) => workWordsForAi({ kind: 'stopped', why }, ['番号'], [])
const GOLDEN = '{"phase":"work","person":{"said":["1つだけ"],"values":[{"number":1,"label":"名前","value":"冬の\\n箱"}]},"steps":null,"plan":null,"request":"品物を1つ登録する","items":[{"number":1,"heading":{"outside":"番号"}}],"frames":[{"frame":1,"method":"POST","path":"/items","fields":{},"left":1}],"page":{"address":{"outside":"/items/new?from=menu"},"title":{"outside":"品物の登録"},"text":{"outside":"品物を登録します"},"truncated":false,"elements":[{"ref":1,"role":"button","name":{"outside":"登録"}},{"ref":2,"role":"textbox","name":{"outside":"名前"}}],"screen":{"width":800,"height":600}},"history":[{"number":1,"do":"wait","outcome":"ok"},{"number":2,"do":"type","ref":2,"outcome":"ok"}],"writes":[],"notes":{"outside":"名前はまだ"},"round":3,"roundsLeft":17}'
const GOLDEN_PREVIEW = '{"phase":"preview","person":{"said":["1つだけ"],"values":[{"number":1,"label":"名前","value":"冬の\\n箱"}]},"steps":null,"request":"品物を1つ登録する","items":[{"number":1,"heading":{"outside":"番号"}}],"frames":[{"frame":1,"method":"POST","path":"/items","fields":{},"left":1}],"page":{"address":{"outside":"/items/new?from=menu"},"title":{"outside":"品物の登録"},"text":{"outside":"品物を登録します"},"truncated":false,"elements":[{"ref":1,"role":"button","name":{"outside":"登録"}},{"ref":2,"role":"textbox","name":{"outside":"名前"}}],"screen":{"width":800,"height":600}},"history":[{"number":1,"do":"click","ref":1,"outcome":"ok"}],"writes":[],"notes":{"outside":""},"round":2,"roundsLeft":18}'
const TRAIL = '{"phase":"work","steps":[{"action":"type","page":"/items/new?from","label":"名前","reason":"名前を入れる"}],"more":0,"end":{"kind":"stop","reason":"押せない"},"notes":"あと1つ","unlisted":"色の欄","toolset":"current"}'
const LOOK = ['continue', 'look', 'screen', 'ask']
const CLICK = '{"do":"click","ref":1}'
const DONE = '{"do":"done","result":"登録しました","unread":[]}'

test('each step asks the server, reads the page, takes its screen, asks the operator, then acts; the operator is started with the run\'s own settings', async () => {
  const w = world({ answers: ['{"do":"wait","seconds":1,"notes":"名前はまだ"}', '{"do":"type","ref":2,"text":"<<値1>>","reason":"名前を入れる"}', DONE] })
  await w.run()
  assert.deepEqual(w.calls, [...LOOK, 'act wait', ...LOOK, 'act type', ...LOOK])
  for (const j of w.jobs) {
    assert.deepEqual([j.cli, j.model, j.prompt, j.toolset, j.parentEnv, j.timeoutMs, j.image?.data], [{ path: '/bin/operator', pathDirs: ['/bin'] }, 'm-1', 'work', 'current', { LANG: 'ja' }, 90_000, new Uint8Array([1])])
  }
  assert.deepEqual(w.logged.map(l => [l.outcome, l.reason ?? null, l.steps.length]), [['done', null, 2]])
})

test('the material\'s very letters: what a step is told after a noted wait and a typing', async () => {
  const w = world({ answers: ['{"do":"wait","seconds":1,"notes":"名前はまだ"}', '{"do":"type","ref":2,"text":"<<値1>>"}', DONE] })
  await w.run()
  assert.equal(JSON.stringify(w.jobs[2].material), GOLDEN)
})

test('the preview\'s material, letter by letter: the same loop, told it is the preview; no plan of its own', async () => {
  const w = world({ answers: ['{"do":"click","ref":1}', '{"do":"stop","why":"blocked","unread":[]}'], preview: true })
  await w.run()
  assert.deepEqual(w.jobs.map(j => j.prompt), ['work-preview', 'work-preview'])
  assert.equal(JSON.stringify(w.jobs[1].material), GOLDEN_PREVIEW)
})

test('a stop between two calls does nothing further: no more reading, no answer asked for, no action done', async () => {
  // Where the AI stop comes (as this call is made) → the last call made.
  const points: Array<[string, string[]]> = [
    ['act click 1', [...LOOK, 'act click']],
    ['look 2', [...LOOK, 'act click', 'continue', 'look']],
    ['screen 2', [...LOOK, 'act click', 'continue', 'look', 'screen']],
    ['ask 2', [...LOOK, 'act click', ...LOOK]],
  ]
  for (const [at, calls] of points) {
    const w = world({ answers: [CLICK, CLICK, DONE], on: (c, { stopAi }) => { if (c === at) stopAi() } })
    assert.equal(await w.run(), stoppedWords('ai-stopped'), at)
    assert.deepEqual(w.calls, calls, at)
    assert.deepEqual(w.logged.map(l => [l.outcome, l.reason]), [['stopped', 'context-changed']], at)
  }
})

test('each way a step cannot go on: why the person is told, why the log says, and nothing after it', async () => {
  const refused = (code: string): BrowserLinesAnswer => ({ kind: 'refused', code } as never)
  const cases: Array<[string, Partial<World>, WorkStopReason, string, string[]]> = [
    ['a frame the write gate does not see', { uncleanFrom: 2 }, 'blocked', 'other-frames', []],
    ['the server does not answer', { continued: n => (n < 2 ? { kind: 'ok', value: {} } : { kind: 'no-answer' }) }, 'network', 'no-answer', ['continue']],
    ['the server says the AI stop', { continued: n => (n < 2 ? { kind: 'ok', value: {} } : refused('BROWSER_AI_STOPPED')) }, 'ai-stopped', 'refused', ['continue']],
    ['the server says the run is over', { continued: n => (n < 2 ? { kind: 'ok', value: {} } : refused('BROWSER_RUN_ENDED')) }, 'timeout', 'refused', ['continue']],
    ['the server refuses otherwise', { continued: n => (n < 2 ? { kind: 'ok', value: {} } : refused('BROWSER_NOT_ALLOWED')) }, 'server-refused', 'refused', ['continue']],
    ['the page cannot be read', { unreadableFrom: 2 }, 'blocked', 'blocked', ['continue', 'look']],
  ]
  for (const [name, over, why, reason, after] of cases) {
    const w = world({ answers: ['{"do":"wait","seconds":1}', CLICK, DONE], ...over })
    assert.equal(await w.run(), stoppedWords(why), name)
    assert.deepEqual(w.calls, [...LOOK, 'act wait', ...after], name)
    assert.deepEqual(w.logged.map(l => [l.outcome, l.reason]), [['stopped', reason]], name)
  }
  const failed = world({ answers: [], operatorFails: true })
  assert.equal(await failed.run(), stoppedWords('operator'))
  assert.deepEqual([failed.calls, failed.logged.map(l => l.reason)], [LOOK, ['operator-failed']])
})

test('a write that may have been sent is unknown, whichever moment it is found at, ahead of a stop at that same moment', async () => {
  for (const at of ['act click 1', 'ask 2']) {
    const w = world({ answers: [CLICK, CLICK, DONE], on: (c, { stopAi, hooks }) => { 
      if (c !== at) return
      // The page's save is on its way with no answer yet when the window loses its hold on the page.
      void hooks.holdWrite({ method: 'POST', url: `https://${HOST}/items`, contentType: 'application/json', body: { kind: 'text', text: '{"name":"箱"}' }, send: () => new Promise(() => {}) })
      hooks.detached?.(true)
      stopAi()
     } })
    assert.equal(await w.run(), workWordsForAi({ kind: 'unknown' }, ['番号'], []), at)
    assert.deepEqual(w.logged.map(l => [l.outcome, l.reason]), [['failed', 'write-unknown']], at)
    assert.equal(w.calls.filter(c => c === 'act click').length, 1, at)
  }
})

test('an answer is waited for no longer than the run\'s time left', async () => {
  let t = 1_000_000
  const w = world({ answers: ['{"do":"wait","seconds":1}', DONE], operateMs: 100_000, now: () => t, on: c => { if (c === 'act wait 1') t += 70_000 } })
  await w.run()
  assert.deepEqual(w.jobs.map(j => j.timeoutMs), [90_000, 30_000])
})

test('a press by position the window refuses, or cannot aim, is not done; the operator is told, the log and the trail keep no step', async () => {
  for (const aim of [() => ({ ok: false, why: 'nothing' }) as BrowserAim, undefined]) {
    const w = world({ answers: ['{"do":"click","x":10,"y":10}', DONE], ...(aim ? { aim } : {}) })
    await w.run()
    assert.deepEqual(w.calls.filter(c => c.startsWith('act')), [])
    assert.deepEqual((w.jobs[1].material as { history: unknown }).history, [{ number: 1, do: 'click', outcome: 'refused', why: 'nothing' }])
    assert.deepEqual(w.logged[0].steps, [])
  }
})

test('the card\'s trail keeps the operator\'s reasons and notes in order, and how it ended', async () => {
  const w = world({ answers: ['{"do":"type","ref":2,"text":"箱","reason":"名前を入れる","notes":"あと1つ","unlisted":"色の欄"}', '{"do":"stop","why":"blocked","unread":[],"reason":"押せない"}'] })
  await w.run()
  assert.equal(JSON.stringify(w.trail()), TRAIL)
})
