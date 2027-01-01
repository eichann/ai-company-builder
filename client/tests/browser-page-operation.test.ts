/**
 * The operator's look → ask → act loop as seen from outside (a write task run through `wireBrowserWork`, everything
 * around it a fake): the order the server, the window and the operator are asked in, the material's very letters, and
 * each way the loop stops — with why, and with nothing more done after it. A fictional site only.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - before every step the server is asked, then the page is read, then its screen taken, then the operator asked;
 * - a stop at any point between two of these does nothing further (no answer asked for, no action done);
 * - "a write may have been sent" is told as unknown, ahead of a stop at the same moment.
 * - many fields in one answer (`fill`) are that many of today's typings: all are checked before the first, it stops at the
 *   first that is not surely in or that the page or the app answered with something, and tells how many are in.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBrowserContext } from '../electron/features/browser/context'
import type { RunAttachments } from '../electron/features/browser/attach-files'
import type { BrowserLinesAnswer } from '../electron/features/browser/lines-api'
import type { PreviewOperator } from '../electron/features/browser/preview'
import { wireBrowserWork } from '../electron/features/browser/work'
import { BROWSER_BROWSE_LIMITS, fieldNow, readBrowserPageSnapshot, typedResult, type BrowserActHow, type BrowserActResult, type BrowserAim, type BrowserBrowseAction, type BrowserBrowseSurface, type BrowserWorkHooks } from '../shared/browser-browse'
import type { WorkTried } from '../shared/browser-work-tried'
import { BROWSER_WORK_WORDS as WORK_WORDS, WORK_NOT_PRESSED_WHILE_SENDING, WORK_SAVE_UNKNOWN, workRetrySentence, workWordsForAi, type HeldPageWrite } from '../shared/browser-frame-writes'
import type { WorkStopReason } from '../shared/browser-work-outcome'

const COMPANY = '11111111-2222-4333-8444-555555555555'
const HOST = 'shop.example'
const RUN = `bo_${'a'.repeat(32)}`
const FRAME_RUN = `bf_${'b'.repeat(32)}`

/** A field's name without digits (the kept words mask them). */
const FIELD = (i: number) => `欄${String.fromCodePoint(0x4e00 + i)}`

interface World {
  /** The values the person gave. */
  values?: Array<{ label: string; value: string }>
  /** The server's answer when asked between two of a fill's fields (`{ wait: true }`: no step taken). */
  still?: (n: number) => BrowserLinesAnswer
  /** What the page's fields hold now, by ref (null: gone, or none of the app's to read). */
  fieldsNow?: (refs: readonly number[]) => Array<string | null> | null
  frames?: unknown[]
  /** How many log steps the server says it keeps (absent: a server from before it told). */
  logSteps?: number
  answers: string[]
  /** Told every call as it is made (its name and which time this is), before it answers. */
  on?: (call: string, w: { stopAi(): void; endTurn(): void; hooks: BrowserWorkHooks }) => void
  continued?: (n: number) => BrowserLinesAnswer
  /** From this look on: the page cannot be read / holds a frame the write gate does not see. */
  unreadableFrom?: number
  uncleanFrom?: number
  /** What the window's try at the frames leaves: true = the page is clean after it. Absent: the window has no such try. */
  drops?: boolean
  stoppedInDrop?: true
  signInFrom?: number
  /** The operator is shown a window the site opened. */
  siteWindow?: true
  /** The asks (from 1) that get no answer (`true`: every one). */
  operatorFails?: true | number[]
  aim?: (a: BrowserBrowseAction) => BrowserAim
  act?: (a: BrowserBrowseAction, signal: AbortSignal, how?: BrowserActHow) => BrowserActResult | Promise<BrowserActResult>
  /** The page has these text fields too (refs from 11), and a select (ref 10). */
  fields?: number
  now?: () => number
  operateMs?: number
  /** The Skill waits for the card: the preview's loop comes first. */
  preview?: true
  /** The request names one file (the operator knows it as 「ファイル1」). */
  file?: true
  attach?: () => { ok: true; field: string } | { ok: false; why: 'moved' }
  writeStartMs?: number
  pressGapMs?: number
  /** The agent's operator stays for the whole piece of work. */
  stays?: true
  /** The operator is not sent the picture. */
  unseen?: true
  /** A one-off plan's run, on a server with the promise, the press and one more target. */
  adhoc?: true
  /** The same server, for a Skill's run. */
  adds?: true
}

/** A pre-approved Skill's run (no card, no preview): only the work's loop. */
function world(o: World) {
  const calls: string[] = []
  const jobs: Array<Parameters<PreviewOperator['step']>[0]> = []
  const logged: Array<{ steps: unknown[]; outcome: string; reason?: string }> = []
  let hooks: BrowserWorkHooks = undefined as never
  let aiStopped = false
  const turn = new AbortController()
  const actSignals: AbortSignal[] = []
  const seen = new Map<string, number>()
  const call = (name: string) => {
    const n = (seen.get(name) ?? 0) + 1
    seen.set(name, n)
    calls.push(name)
    o.on?.(`${name} ${n}`, { stopAi: () => { aiStopped = true }, endTurn: () => turn.abort(), hooks })
    return n
  }
  let cleanAsked = 0
  let cleared = false
  /** What each field holds after its typing or choice, as the window told it. */
  const holds = new Map<number, string>()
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
          ...(o.fields ? [{ ref: 10, role: 'select', name: '色', options: ['赤', '青'], logLabel: '色' }, ...Array.from({ length: o.fields }, (_, i) => ({ ref: 11 + i, role: 'textbox', name: FIELD(i), value: '', logLabel: FIELD(i) }))] : []),
          ...(o.attach ? [{ ref: 4, role: 'file', name: '見積書', logLabel: '見積書' }] : []),
          ...(signIn ? [{ ref: 3, role: 'password', name: 'パスワード', logLabel: 'パスワード' }] : []),
        ],
      }), HOST)
    },
    async screenshot() { call('screen'); return { mediaType: 'image/jpeg', data: new Uint8Array([1]), width: 800, height: 600 } },
    ...(o.aim ? { async aim(a: BrowserBrowseAction) { call('aim'); return o.aim!(a) } } : {}),
    async act(a, signal, how) {
      actSignals.push(signal); call(`act ${a.do}`)
      const r = await o.act?.(a, signal, how) ?? { outcome: 'ok' as const }
      if ((a.do === 'type' || a.do === 'select') && a.ref !== undefined) holds.set(a.ref, a.do === 'select' ? a.option : r.typed?.value ?? a.text)
      return r
    },
    ...(o.attach ? { async attach() { call('attach'); return o.attach!() } } : {}),
    async fieldsNow(refs) { call('fields now'); return o.fieldsNow ? o.fieldsNow(refs) : refs.map(r => holds.get(r) ?? null) },
    pageClean: () => o.uncleanFrom === undefined || cleared || ++cleanAsked < o.uncleanFrom,
    ...(o.drops === undefined ? {} : { async dropRefusedFrames() { call('drop frames'); cleared = o.drops!; if (o.stoppedInDrop) turn.abort() } }),
    ...(o.siteWindow ? { inSiteWindow: () => true } : {}),
    closed: () => false,
  }
  const ok = (value: unknown): BrowserLinesAnswer => ({ kind: 'ok', value })
  const api = {
    async runStart() { return ok({ runId: RUN, leaseMs: 120_000, ...(o.operateMs !== undefined ? { operateMs: o.operateMs } : {}), ...(o.logSteps !== undefined ? { logSteps: o.logSteps } : {}) }) },
    async runContinue(_c: string, _r: string, opts?: { wait: true }) {
      if (opts?.wait) { const n = call('still'); return o.still?.(n) ?? ok({}) }
      const n = call('continue'); return o.continued?.(n) ?? ok({})
    },
    async runFinish(_c: string, _r: string, body: never) { logged.push(body); return ok({}) },
    async frameStart() {
      return ok({
        runId: FRAME_RUN, state: o.preview ? 'waiting' : 'open', endReason: null, host: HOST, source: o.adhoc ? 'adhoc' : 'skill', skill: 'items', planHash: 'c'.repeat(64), needsApproval: o.preview ?? false, approval: o.preview ? null : 'pre_approved',
        createdAt: '', expiresAt: '', endedAt: null, frames: o.frames ?? [{ frame: 1, method: 'POST', path: '/items', fields: {}, max: 1, used: 0, left: 1 }], writes: [], approvalToken: o.preview ? 'd'.repeat(64) : null, afterRead: [], neverRead: [],
      })
    },
    async framePermit(_c: string, _r: string, body: { frame: number }) { return ok({ write: 1, frame: body.frame, permittedAt: new Date().toISOString(), validMs: 5000 }) },
    async frameReport() { return ok({}) },
    async frameGet() { return { kind: 'no-answer' } as BrowserLinesAnswer },
    async frameApprove() { return ok({}) },
    async frameEnd() { return ok({}) },
    ...(o.adhoc || o.adds ? {
    async framePromise() { return ok({ made: true }) },
    async framePressRegister() { return ok({ press: 1, pressToken: 'e'.repeat(64), expiresAt: new Date(Date.now() + 60_000).toISOString() }) },
    async framePress() { return ok({ press: 1, expiresAt: new Date(Date.now() + 60_000).toISOString() }) },
    async frameAdd(_c: string, _r: string, q: { method: string; path: string }) {
      call(`add ${q.method} ${q.path}`)
      return ok({ frames: [{ frame: 1, method: 'POST', path: '/items', fields: {}, max: 1, used: 0, left: 1 }, { frame: 2, ...q, max: 1, used: 0, left: 1, confirm: 'person', showAll: true }] })
    },
    } : {}),
  }
  let n = 0
  const operator: PreviewOperator = {
    model: 'm-1',
    async resolve() { return { ok: true, cli: { path: '/bin/operator', pathDirs: ['/bin'] } } },
    async step(job) {
      call('ask'); jobs.push(job)
      return o.operatorFails === true || o.operatorFails?.includes(jobs.length) ? { ok: false, code: 'cancelled' } : { ok: true, text: o.answers[n++] ?? '{"do":"stop","why":"blocked","unread":[]}', ...(o.unseen ? { unseen: true as const } : {}) }
    },
  }
  /** The staying operator, as it was opened, asked and closed. */
  const staying: string[] = []
  if (o.stays) operator.open = () => {
    staying.push('open')
    return { step: job => { staying.push(job.prompt!); return operator.step(job) }, async close() { staying.push('close') } }
  }
  const wiring = wireBrowserWork({
    aiSwitch: () => true, userId: () => 'u-1', context: createBrowserContext({ userId: () => 'u-1', aiSwitch: () => true }), stopped: () => aiStopped,
    window: () => win, registered: () => true, reader: () => ({ async read() { return { status: 404, body: '' } }, closed: () => false }), api: api as never, operator: () => operator, cliPath: () => '/bin/operator', parentEnv: () => ({ LANG: 'ja' }),
    againMs: [1, 1], writeStartMs: o.writeStartMs ?? 1, pressGapMs: o.pressGapMs ?? 1, attachments: oneFile, ...(o.now ? { now: o.now } : {}),
  })
  const run = async () => (await wiring.work({
    companyId: COMPANY, conversationId: 'conv-1', companyRoot: o.file ? '/company' : null, site: HOST, task: '品物を1つ登録する', skill: 'items', said: ['1つだけ'], values: o.values ?? [{ label: '名前', value: '冬の\n箱' }], items: ['番号'], ...(o.file ? { files: ['営業/見積.pdf'] } : {}),
    signal: turn.signal, onCard: () => {},
  })).words
  const card = () => { const c = wiring.card(COMPANY, FRAME_RUN); assert.ok(c?.ok); return c.view }
  const trail = () => card().trail?.at(-1)
  const view = () => { const c = wiring.card(COMPANY, FRAME_RUN); return c?.ok ? c.view : null }
  const press = (seq: number) => wiring.press(COMPANY, FRAME_RUN, seq, true)
  const no = (seq: number) => wiring.press(COMPANY, FRAME_RUN, seq, false)
  return { view, press, no, staying, calls, jobs, actSignals, logged, run, card, trail, ready: () => { const c = wiring.card(COMPANY, FRAME_RUN); return c?.ok === true && c.view.phase === 'ready' }, approve: () => wiring.approve(COMPANY, FRAME_RUN, 'c'.repeat(64)), previewCard: () => wiring.previewCard('u-1', COMPANY, RUN) }
}

/** One small file, read by main (no disk). */
const oneFile = (): RunAttachments => ({
  prepareSend(f) { return this.prepare(f) },
  async prepare() { return { ok: true, prepared: { file: { name: '見積.pdf', type: 'application/pdf', bytes: new Uint8Array([1]), sha256: 'a'.repeat(64), folder: '', modified: '2026-12-20T00:00:00.000Z' }, standIn: '/stand-in.pdf', privateFolders: [] } } },
  async preparePicked() { return { ok: false, why: 'missing' } as never },
  keep: () => () => {}, approved: () => new Map(), async dispose() {},
})

/** The page's save, taken by the site `ms` after it leaves. */
const save = (ms: number): HeldPageWrite => ({
  method: 'POST', url: `https://${HOST}/items`, contentType: 'application/json', body: { kind: 'text', text: '{"name":"箱"}' },
  async send(steps) {
    if (!(await steps.ready())) return { sent: false, stage: 'ready' }
    if (!steps.beforeSend()) return { sent: false, stage: 'before-send' }
    await new Promise(resolve => setTimeout(resolve, ms))
    return { sent: true, answer: { status: 201, body: '{}', headers: [], bytes: new Uint8Array([123, 125]) } }
  },
})

const stoppedWords = (why: WorkStopReason, last: WorkTried['last'] = null) => workWordsForAi({ kind: 'stopped', why, nothingWritten: true }, ['番号'], [], [], false, [], { now: ['見る'], later: [] }, false, { phase: 'work', last })
const GOLDEN = '{"phase":"work","person":{"said":["1つだけ"],"values":[{"number":1,"label":"名前","value":"冬の\\n箱"}]},"steps":null,"plan":null,"request":"品物を1つ登録する","items":[{"number":1,"heading":{"outside":"番号"}}],"frames":[{"frame":1,"method":"POST","path":"/items","fields":{},"left":1}],"page":{"address":{"outside":"/items/new?from=menu"},"title":{"outside":"品物の登録"},"text":{"outside":"品物を登録します"},"truncated":false,"elements":[{"ref":1,"role":"button","name":{"outside":"登録"}},{"ref":2,"role":"textbox","name":{"outside":"名前"}}],"screen":{"width":800,"height":600}},"history":[{"number":1,"do":"wait","outcome":"ok"},{"number":2,"do":"type","ref":2,"outcome":"ok"}],"writes":[],"notes":{"outside":"名前はまだ"},"round":3,"roundsLeft":17}'
const GOLDEN_PREVIEW = '{"phase":"preview","person":{"said":["1つだけ"],"values":[{"number":1,"label":"名前","value":"冬の\\n箱"}]},"steps":null,"request":"品物を1つ登録する","items":[{"number":1,"heading":{"outside":"番号"}}],"frames":[{"frame":1,"method":"POST","path":"/items","fields":{},"left":1}],"page":{"address":{"outside":"/items/new?from=menu"},"title":{"outside":"品物の登録"},"text":{"outside":"品物を登録します"},"truncated":false,"elements":[{"ref":1,"role":"button","name":{"outside":"登録"}},{"ref":2,"role":"textbox","name":{"outside":"名前"}}],"screen":{"width":800,"height":600}},"history":[{"number":1,"do":"click","ref":1,"outcome":"ok"}],"writes":[],"notes":{"outside":""},"round":2,"roundsLeft":18}'
const TRAIL = '{"phase":"work","steps":[{"action":"type","page":"/items/new?from","label":"名前","reason":"名前を入れる"}],"more":0,"end":{"kind":"stop","reason":"押せない"},"notes":"あと1つ","unlisted":"色の欄"}'
const LOOK = ['continue', 'look', 'screen', 'ask']
const CLICK = '{"do":"click","ref":1}'
const DONE = '{"do":"done","result":"登録しました","unread":[]}'

test('each step asks the server, reads the page, takes its screen, asks the operator, then acts; the operator is started with the run\'s own settings', async () => {
  const w = world({ answers: ['{"do":"wait","seconds":1,"notes":"名前はまだ"}', '{"do":"type","ref":2,"text":"<<値1>>","reason":"名前を入れる"}', DONE] })
  await w.run()
  assert.deepEqual(w.calls, [...LOOK, 'act wait', ...LOOK, 'act type', ...LOOK])
  for (const j of w.jobs) {
    assert.deepEqual([j.cli, j.model, j.prompt, j.parentEnv, j.timeoutMs, j.image?.data], [{ path: '/bin/operator', pathDirs: ['/bin'] }, 'm-1', 'work', { LANG: 'ja' }, 90_000, new Uint8Array([1])])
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

test('an operator that stays is opened once for the preview and the work and closed however they end; what is asked, done and told is what a new one per step gets', async () => {
  const PLAN = '{"do":"plan","summary":"登録する","affects":"なし","values":[],"unread":[]}'
  for (const [name, over, asked] of [
    ['done', { answers: ['{"do":"type","ref":2,"text":"<<値1>>"}', CLICK, DONE] }, ['work', 'work', 'work']],
    ['the preview stops', { preview: true, answers: [CLICK, '{"do":"stop","why":"blocked","unread":[]}'] }, ['work-preview', 'work-preview']],
    ['the AI stop', { answers: [CLICK, CLICK], on: (c: string, w: { stopAi(): void }) => { if (c === 'look 2') w.stopAi() } }, ['work']],
    ['no answer', { answers: [], operatorFails: true }, ['work', 'work', 'work']],
  ] as Array<[string, World, string[]]>) {
    const [stays, anew] = [world({ ...over, stays: true }), world(over)]
    assert.equal(await stays.run(), await anew.run(), name)
    assert.deepEqual(stays.staying, ['open', ...asked, 'close'], name)
    assert.deepEqual([stays.calls, stays.logged, stays.jobs.map(j => j.material)], [anew.calls, anew.logged, anew.jobs.map(j => j.material)], name)
  }
  // Both parts of one piece of work, the person's answer between them.
  const both = world({ preview: true, answers: [PLAN, DONE], stays: true })
  const words = both.run()
  for (let i = 0; i < 200 && !both.ready(); i++) await new Promise(r => setTimeout(r, 5))
  await both.approve()
  await words
  assert.deepEqual(both.staying, ['open', 'work-preview', 'work', 'close'])
})

test('a picture the operator was not sent: a press by position is refused, nothing is pressed, and it is told why; by number it presses as ever', async () => {
  const aim = (): BrowserAim => ({ ok: true, role: 'button', logLabel: '登録' })
  const POINT = '{"do":"click","x":10,"y":20}'
  const presses = (w: ReturnType<typeof world>) => w.calls.filter(c => c.startsWith('act click')).length
  const [sent, unsent, byRef] = [world({ answers: [POINT, DONE], aim }), world({ answers: [POINT, DONE], aim, unseen: true }), world({ answers: [CLICK, DONE], unseen: true })]
  for (const w of [sent, unsent, byRef]) await w.run()
  assert.deepEqual([sent, unsent, byRef].map(presses), [1, 0, 1], JSON.stringify([sent.calls, unsent.calls]))
  assert.match(String((unsent.jobs[1].material as { retry?: string }).retry), /画像/)
})

test('a drag and a delete key are the staying operator\'s alone', async () => {
  const acted = async (answer: string, stays: boolean) => {
    const did: BrowserBrowseAction[] = []
    await world({
      answers: [answer, DONE], ...(stays ? { stays: true as const } : {}),
      aim: () => ({ ok: true, role: 'textbox', logLabel: '名前' }), act: a => { did.push(a); return { outcome: 'ok' } },
    }).run()
    return did
  }
  assert.deepEqual(await acted('{"do":"key","key":"Delete"}', true), [{ do: 'key', key: 'Delete' }])
  assert.deepEqual(await acted('{"do":"key","key":"Delete"}', false), [])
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
    assert.equal(await w.run(), stoppedWords(why, { do: 'wait', outcome: 'ok' }), name)
    assert.deepEqual(w.calls, [...LOOK, 'act wait', ...after], name)
    assert.deepEqual(w.logged.map(l => [l.outcome, l.reason]), [['stopped', reason]], name)
  }
  const failed = world({ answers: [], operatorFails: true })
  assert.equal(await failed.run(), stoppedWords('operator'))
  assert.deepEqual([failed.calls, failed.logged.map(l => l.reason)], [[...LOOK, ...LOOK, ...LOOK], ['operator-failed']])
})

test('a use stopped while the frames are looked at ends as stopped, not on the frame', async () => {
  const w = world({ answers: ['{"do":"wait","seconds":1}', CLICK, DONE], uncleanFrom: 2, drops: false, stoppedInDrop: true })
  await w.run().catch(() => {})
  const said = JSON.stringify(w.logged)
  assert.match(said, /context-changed/)
  assert.doesNotMatch(said, /other-frames/)
})

test('the guard stopping on a frame asks the window once to take it out, then asks the guard again: the guard decides', async () => {
  for (const [drops, ends] of [[true, false], [false, true]] as const) {
    const w = world({ answers: ['{"do":"wait","seconds":1}', CLICK, DONE], uncleanFrom: 2, drops })
    await w.run().catch(() => {})
    assert.equal(w.calls.filter(c => c.startsWith('drop frames')).length, 1, String(drops))
    assert.equal(w.calls.some(c => c.startsWith('act click')), !ends, String(drops))
  }
})

test('an operator that gives no answer once or twice in a row (busy, too slow) is asked again on a fresh look, and the work goes on; the third in a row ends it', async () => {
  for (const fails of [1, 2]) {
    const w = world({ answers: [CLICK, DONE], operatorFails: fails === 1 ? [1] : [1, 2] })
    assert.notEqual(await w.run(), stoppedWords('operator'), String(fails))
    assert.deepEqual(w.calls.slice(0, 4 * (fails + 1) + 1), [...Array(fails + 1).fill(LOOK).flat(), 'act click'], String(fails))
    assert.equal(w.calls.filter(c => c === 'act click').length, 1)
    assert.deepEqual(w.logged.map(l => l.outcome), ['done'])
  }
  // Counted in a row: an answer in between starts the count again.
  const apart = world({ answers: [CLICK, DONE], operatorFails: [1, 3, 4] })
  await apart.run()
  assert.deepEqual(apart.logged.map(l => l.outcome), ['done'])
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
    assert.equal(await w.run(), workWordsForAi({ kind: 'unknown' }, ['番号'], [], [], false, [], { now: ['見る'], later: [] }), at)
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

test('a sign-in page ends the run before its screen is taken: the trail says it stopped, with no reason of the operator\'s', async () => {
  const w = world({ answers: ['{"do":"wait","seconds":1}'], signInFrom: 2 })
  await w.run()
  assert.deepEqual(w.calls, [...LOOK, 'act wait', 'continue', 'look'])
  assert.deepEqual([w.trail()?.end?.kind, w.trail()?.end?.reason ?? null, w.logged[0].reason], ['stop', null, 'need-login'])
})

test('a login asked for in a window the site opened ends the run for good: no login card to come back from, and the words say what the person can do', async () => {
  for (const o of [{ answers: [], signInFrom: 1 }, { answers: ['{"do":"stop","why":"need-login","unread":[]}'] }]) {
    const w = world({ ...o, siteWindow: true })
    const words = await w.run()
    assert.ok(words.startsWith(WORK_WORDS.stoppedBy['site-window-login']), words)
    assert.deepEqual([w.logged[0].outcome, w.logged[0].reason, w.card().next ?? null], ['stopped', 'blocked', null])
  }
})

test('a stop that asks the person shows them the screen it was given on', async () => {
  const w = world({ answers: ['{"do":"stop","why":"need-person","unread":[],"question":"どちらの箱ですか"}'] })
  await w.run()
  assert.equal(w.card().screen?.base64, Buffer.from([1]).toString('base64'))
})

test('a plan that names a file the operator\'s way at the last step is not asked again: the run ends on it, the trail naming why', async () => {
  const plan = '{"do":"plan","summary":"登録します","affects":"","values":[{"label":"件名","value":"ファイル1 の件"}],"unread":[]}'
  for (const answers of [[plan, plan], [...new Array(19).fill('{"do":"wait","seconds":1}'), plan]]) {
    const w = world({ answers, preview: true, file: true })
    await w.run()
    assert.equal(w.jobs.length, answers.length)
    assert.deepEqual([w.logged[0].outcome, w.logged[0].reason, w.previewCard()?.trail?.[0].problem], ['stopped', 'bad-answer', 'plan-label'])
  }
})

test('a file put into the page counts as an action that may write: its write is waited for and names it, and the next press waits for a late one', async () => {
  type Told = { history: Array<{ do: string; outcome: string; why?: string; result?: string }>; writes: Array<{ afterAction: number; sending?: true }> }
  const attach = () => ({ ok: true as const, field: 'quote' })
  const ATTACH = '{"do":"attach","ref":4,"file":1}'
  // The page saves a moment after the file went in: the next look shows that write done, as made by action 2.
  const soon = world({
    answers: ['{"do":"wait","seconds":1}', ATTACH, DONE], file: true, attach, writeStartMs: 400,
    on: (c, { hooks }) => { if (c === 'attach 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 20) },
  })
  await soon.run()
  assert.deepEqual((soon.jobs[2].material as Told).writes.map(x => [x.afterAction, x.sending ?? false]), [[2, false]])
  // It saves only after that moment: the next press waits for the save and is not done.
  const late = world({
    answers: [ATTACH, CLICK, DONE], file: true, attach, writeStartMs: 1, pressGapMs: 1000,
    on: (c, { hooks }) => { if (c === 'attach 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 150) },
  })
  await late.run()
  assert.equal(late.calls.includes('act click'), false)
  assert.equal((late.jobs[2].material as Told).history[1].result, WORK_NOT_PRESSED_WHILE_SENDING)
  // A save on its way when the operator asks for the file: not put in, told so.
  const busy = world({ answers: [ATTACH, DONE], file: true, attach, on: (c, { hooks }) => { if (c === 'ask 1') void hooks.holdWrite(save(100)) } })
  await busy.run()
  assert.equal(busy.calls.includes('attach'), false)
  // The field moved meanwhile: said as such.
  const moved = world({ answers: [ATTACH, DONE], file: true, attach: () => ({ ok: false, why: 'moved' }) })
  await moved.run()
  assert.deepEqual((moved.jobs[1].material as Told).history.map(h => [h.do, h.outcome, h.why]), [['attach', 'refused', 'moved']])
})

test('going to a page only reads: it never waits for a press\'s late write, and nothing is waited for after it', async () => {
  const GO = '{"do":"go","path":"/items"}'
  const pressed = world({
    answers: [CLICK, GO, DONE], writeStartMs: 1, pressGapMs: 2000,
    on: (c, { hooks }) => { if (c === 'act click 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 400) },
  })
  await pressed.run()
  assert.ok(pressed.calls.includes('act go'), 'done at once, not held back until the write')
  const after = world({
    answers: [GO, DONE], writeStartMs: 1000,
    on: (c, { hooks }) => { if (c === 'act go 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 200) },
  })
  await after.run()
  assert.deepEqual((after.jobs[1].material as { writes: unknown }).writes, [], 'the next look comes at once')
})

test('Enter is a press: checked by the window first, its write waited for and named, and not done while a write is being sent', async () => {
  const ENTER = '{"do":"key","key":"Enter"}'
  const aim = (): BrowserAim => ({ ok: true, role: 'textbox', logLabel: '名前' })
  const t = world({
    answers: [ENTER, DONE], writeStartMs: 1000, aim,
    on: (c, { hooks }) => { if (c === 'act key 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 200) },
  })
  await t.run()
  assert.deepEqual((t.jobs[1].material as { writes: Array<{ afterAction: number }> }).writes.map(w => w.afterAction), [1])
  assert.equal(t.trail()?.steps[0].action, 'key')
  assert.equal((t.logged.at(-1)!.steps[0] as { action: string }).action, 'click', 'the stored log keeps it as the press it is')
  const moved = world({ answers: [ENTER, DONE], aim: () => ({ ok: false, why: 'moved' }) })
  await moved.run()
  assert.equal(moved.calls.includes('act key'), false)
  // A press's write comes late: the Enter after it is held back until it is known.
  const late = world({
    answers: [CLICK, ENTER, DONE], writeStartMs: 1, pressGapMs: 2000, aim,
    on: (c, { hooks }) => { if (c === 'act click 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 400) },
  })
  await late.run()
  assert.equal(late.calls.includes('act key'), false)
})

test('a scroll counts as an action that may write (a page may save as it is scrolled): its write is waited for and names it', async () => {
  const t = world({
    answers: ['{"do":"scroll","to":"down"}', DONE], writeStartMs: 1000,
    on: (c, { hooks }) => { if (c === 'act scroll 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 200) },
  })
  await t.run()
  const writes = (t.jobs[1].material as { writes: Array<{ afterAction: number }> }).writes
  assert.deepEqual(writes.map(w => w.afterAction), [1])
  assert.equal(t.trail()?.steps[0].action, 'scroll')
})

test('the member\'s stop cuts the operator\'s answer and the action on their way, at once', async () => {
  const asking = world({ answers: [CLICK], on: (c, { endTurn }) => { if (c === 'ask 1') endTurn() } })
  assert.equal(await asking.run(), stoppedWords('stop-button'))
  assert.deepEqual([asking.jobs[0].signal.aborted, asking.calls], [true, LOOK])
  const acting = world({ answers: [CLICK, CLICK], on: (c, { endTurn }) => { if (c === 'act click 1') endTurn() } })
  assert.equal(await acting.run(), stoppedWords('stop-button'))
  assert.deepEqual([acting.actSignals[0].aborted, acting.calls], [true, [...LOOK, 'act click']])
})

// ── Many fields in one answer (shared/browser-operator-answer.ts) ─────────────────────────────────────

type Entry = { do: string; ref?: number; outcome: string; why?: string; filled?: number; of?: number; typed?: string; changed?: unknown; gone?: number[]; unsure?: number[]; pageWrite?: string; result?: string; dialogs?: unknown }
const fields = (n: number, text = (i: number) => `値${i + 1}`) => Array.from({ length: n }, (_, i) => ({ ref: 11 + i, text: text(i) }))
const FILL = (list: unknown[], more: object = {}) => JSON.stringify({ do: 'fill', fields: list, ...more })
const same = (): BrowserActResult => ({ outcome: 'ok', typed: { result: 'value-same' } })
/** A fill run: what was done, what the operator and the card are told. */
async function filled(o: Partial<World> & { answers: string[] }) {
  const w = world({ fields: 5, act: same, ...o })
  const words = await w.run()
  const told = (n: number) => ((w.jobs[n]?.material as { history?: Entry[] } | undefined)?.history ?? [])
  return { ...w, words, told, typed: w.calls.filter(c => c.startsWith('act ')).length }
}
const trailOf = (w: { trail(): { steps: unknown[] } | undefined }) => w.trail()?.steps

test('fill: forty fields and a choice go in on one answer, in order, each through the window\'s own act, with one look before and one after', async () => {
  const acts: BrowserBrowseAction[] = []
  const w = await filled({ fields: 40, answers: [FILL([{ ref: 10, option: '青' }, ...fields(39)], { reason: '全部入れる', notes: '入れた' }), DONE], act: a => { acts.push(a); return same() } })
  assert.deepEqual(acts, [{ do: 'select', ref: 10, option: '青' }, ...fields(39).map(f => ({ do: 'type', ...f }))])
  assert.equal(w.jobs.length, 2)
  assert.deepEqual(w.told(1), [{ number: 1, do: 'fill', outcome: 'ok', filled: 40, of: 40 }])
  assert.deepEqual(trailOf(w), [{ action: 'fill', page: '/items/new?from', label: null, reason: '全部入れる', fill: { names: ['色', ...fields(39).map((_, i) => FIELD(i))], of: 40 } }])
  assert.equal(w.trail()?.notes, '入れた')
  assert.equal(w.logged[0].steps.length, 40, 'the stored log keeps each field as the typing it is')
})

test('fill: a run of more than 60 steps is told whole to a server that keeps them, and only its first 60 to one from before', async () => {
  const answers = [FILL(fields(40)), FILL(fields(40, i => `次${i}`)), DONE]
  for (const [logSteps, sent] of [[300, 80], [undefined, 60]] as const) {
    const w = await filled({ fields: 40, answers, ...(logSteps ? { logSteps } : {}) })
    assert.equal(w.typed, 80)
    const [body] = w.logged as Array<{ steps: Array<{ label: string }>; stepsLeftOut?: number }>
    assert.deepEqual(body.steps.map(s => s.label), Array.from({ length: sent }, (_, i) => FIELD(i % 40)), String(logSteps))
    assert.equal('stepsLeftOut' in body, false)
  }
})

test('fill: a slip in the answer enters nothing at all, and the rule it broke is told', async () => {
  const cases: Array<[string, unknown[], object?, Partial<World>?]> = [
    ['fill', fields(41), {}, { fields: 45 }], ['fill', []], ['fill', [{ ref: 11, text: 'a' }, { ref: 11, text: 'b' }]], ['fill', [{ ref: 11 }]], ['fill', [{ text: 'a' }]],
    ['fill', [{ ref: 11, text: 'a', option: '赤' }]], ['fill', [{ ref: 11, text: 'a', submit: true }]], ['fill', ['a']],
    ['ref', [...fields(2), { ref: 1, text: 'a' }]], ['ref', [...fields(2), { ref: 99, text: 'a' }]], ['option', [...fields(2), { ref: 10, option: '緑' }]], ['text', [...fields(2), { ref: 13, text: 'あ'.repeat(BROWSER_BROWSE_LIMITS.typeText + 1) }]],
    ['keys', fields(2), { submit: true }], ['reason', fields(2), { reason: 1 }],
  ]
  for (const [problem, list, more, over] of cases) {
    const w = await filled({ answers: [FILL(list, more), DONE], ...over })
    assert.equal(w.typed, 0, problem)
    assert.equal((w.jobs[1].material as { retry?: string }).retry, workRetrySentence(problem as never), `${problem} ${JSON.stringify(list).slice(0, 60)}`)
  }
})

test('the person\'s values by number and a file\'s name: the same for one typing and for fill, and in fill one bad field leaves every field empty', async () => {
  const cases: Array<[string, string | null, string?]> = [['<<値1>>', '冬の\n箱'], ['<<値9>>', null, 'no-value'], ['名前は<<値1>>', null, 'value-mixed'], ['ファイル1', null, 'label']]
  for (const [text, typed, why] of cases) {
    for (const many of [false, true]) {
      const texts: string[] = []
      const answer = many ? FILL([{ ref: 11, text: '先' }, { ref: 12, text }]) : JSON.stringify({ do: 'type', ref: 12, text })
      const w = await filled({ answers: [answer, DONE], file: true, attach: () => ({ ok: true, field: 'q' }), act: a => { if (a.do === 'type') texts.push(a.text); return same() } })
      assert.deepEqual(texts, typed === null ? [] : many ? ['先', typed] : [typed], `${text} ${many}`)
      const entry = w.told(1)[0]
      assert.equal(entry.outcome, why ? 'refused' : 'ok')
      if (why) {
        assert.equal(entry.ref, 12)
        const one = await filled({ answers: [JSON.stringify({ do: 'type', ref: 12, text }), DONE], file: true, attach: () => ({ ok: true, field: 'q' }) })
        assert.equal(entry.result, one.told(1)[0].result)
      }
    }
  }
})

test('fill stops at the first field that is not surely in, or after which something happened: the count is true, nothing after it is entered, nothing is tried again', async () => {
  const at3 = (r: BrowserActResult) => { let n = 0; return () => (++n === 3 ? r : same()) }
  // What the third field answers → how many are in, what the operator is told, whether the card says it is not known.
  const cases: Array<[string, BrowserActResult, number, Partial<Entry>, false | 'unknown' | 'cut' | 'changed']> = [
    ['the field changed', { outcome: 'refused', why: 'moved' }, 2, { outcome: 'refused', why: 'moved', ref: 13 }, false],
    ['no answer', { outcome: 'failed' }, 2, { outcome: 'failed', ref: 13 }, 'unknown'],
    ['not read back', { outcome: 'ok', typed: { result: 'value-unknown' } }, 2, { outcome: 'failed', ref: 13 }, 'unknown'],
    ['nothing said of it', { outcome: 'ok' }, 2, { outcome: 'failed', ref: 13 }, 'unknown'],
    ['cut by the field', { outcome: 'ok', typed: typedResult('値あいう', '値あ') }, 2, { outcome: 'stopped', typed: 'value-cut', ref: 13 }, 'cut'],
    ['put back to what it was', { outcome: 'ok', typed: typedResult('1500', '900') }, 2, { outcome: 'stopped', typed: 'value-changed', ref: 13 }, 'changed'],
    ['empty after', { outcome: 'ok', typed: { result: 'value-empty' } }, 2, { outcome: 'stopped', typed: 'value-empty', ref: 13 }, false],
    ['a date it cannot read', { outcome: 'ok', typed: { result: 'date-not-understood' } }, 2, { outcome: 'stopped', typed: 'date-not-understood', ref: 13 }, false],
    ['a question of the page', { ...same(), dialogs: [{ kind: 'confirm', text: '消しますか' }] as never }, 3, { outcome: 'stopped', ref: 13 }, false],
    ['the app stopped something', { ...same(), appStopped: ['page-send-stopped'] }, 3, { outcome: 'stopped', ref: 13 }, false],
    ['another window', { ...same(), window: 'site-window-opened' as never }, 3, { outcome: 'stopped', ref: 13 }, false],
  ]
  for (const [name, r, n, entry, last] of cases) {
    const w = await filled({ answers: [FILL(fields(5)), DONE], act: at3(r) })
    assert.equal(w.typed, 3, name)
    const got = w.told(1)[0]
    assert.deepEqual([got.filled, got.of], [n, 5], name)
    for (const [k, v] of Object.entries(entry)) assert.equal(got[k as keyof Entry], v, `${name} ${k}`)
    assert.deepEqual(trailOf(w), [{ action: 'fill', page: '/items/new?from', label: FIELD(2), reason: null, fill: { names: [0, 1, 2].slice(0, n).map(FIELD), of: 5, ...(last ? { last } : {}) } }], name)
  }
})

test('fill goes on past a field the site keeps in another form of what was typed, and tells which; the card says how many', async () => {
  let n = 0
  const w = await filled({ answers: [FILL(fields(3, () => '1500')), DONE], act: () => (++n === 2 ? { outcome: 'ok', typed: typedResult('1500', '1,500') } : same()) })
  assert.deepEqual(w.told(1), [{ number: 1, do: 'fill', outcome: 'ok', filled: 3, of: 3, changed: [{ ref: 12, typed: 'value-changed', value: { outside: '1,500' } }] }])
  assert.deepEqual((trailOf(w)?.[0] as { fill: unknown }).fill, { names: [0, 1, 2].map(FIELD), of: 3, otherForm: 1 })
  assert.ok(!JSON.stringify(w.trail()).includes('1,500'), 'never a value on the card')
})

test('fill: a write the page makes meanwhile stops it, told once with the write; the next look waits for it', async () => {
  for (const when of ['act type 2', 'between'] as const) {
    const w = await filled({
      answers: [FILL(fields(5)), DONE], writeStartMs: 50,
      on: (c, { hooks }) => { if (c === 'act type 2') { if (when === 'between') queueMicrotask(() => { void hooks.holdWrite(save(20)) }); else void hooks.holdWrite(save(20)) } },
    })
    assert.equal(w.typed, 2, when)
    const [entry] = w.told(1)
    assert.deepEqual([entry.outcome, entry.filled, entry.pageWrite], ['stopped', 2, 'page-wrote'], when)
    assert.deepEqual((w.jobs[1].material as { writes: Array<{ afterAction: number; sending?: true }> }).writes.map(x => [x.afterAction, x.sending ?? false]), [[1, false]], when)
  }
})

test('fill waits for a press\'s late write before its first field, as a typing does, and never between fields', async () => {
  const late = await filled({
    answers: [CLICK, FILL(fields(5)), DONE], writeStartMs: 1, pressGapMs: 1000,
    on: (c, { hooks }) => { if (c === 'act click 1') setTimeout(() => { void hooks.holdWrite(save(0)) }, 150) },
  })
  assert.equal(late.typed, 1, 'the press only')
  assert.deepEqual([late.told(2)[1].outcome, late.told(2)[1].result], ['refused', WORK_NOT_PRESSED_WHILE_SENDING])
  const times: number[] = []
  await filled({ answers: [FILL(fields(5)), DONE], pressGapMs: 300, act: () => { times.push(performance.now()); return same() } })
  assert.ok(times[4] - times[0] < 300, `${times[4] - times[0]} ms for five fields`)
  // What a field starts late is waited for by the press after the fill.
  const after = await filled({
    answers: [FILL(fields(2)), CLICK, DONE], writeStartMs: 1, pressGapMs: 1000,
    on: (c, { hooks }) => { if (c === 'act type 2') setTimeout(() => { void hooks.holdWrite(save(0)) }, 150) },
  })
  assert.equal(after.calls.includes('act click'), false)
})

test('fill: the person\'s stop, the AI stop, the time and a frame the app does not see each end it between two fields; the card says how many are in', async () => {
  let t = 1_000_000
  const cases: Array<[string, Partial<World>, number, string, boolean]> = [
    ['stop button', { on: (c, { endTurn }) => { if (c === 'act type 2') endTurn() } }, 2, FIELD(2), false],
    ['AI stop', { on: (c, { stopAi }) => { if (c === 'act type 2') stopAi() } }, 2, FIELD(2), false],
    ['time', { operateMs: 100_000, now: () => t, on: c => { if (c === 'act type 2') t += 200_000 } }, 2, FIELD(2), false],
    ['another frame', { uncleanFrom: 4 }, 2, FIELD(2), false],
    ['the window gave up', { act: a => { if (a.do === 'type' && a.ref === 12) throw new Error('gone'); return same() } }, 1, FIELD(1), true],
  ]
  for (const [name, over, n, label, unsure] of cases) {
    const w = world({ fields: 5, act: same, answers: [FILL(fields(5)), CLICK, DONE], ...over })
    await w.run().catch(() => {})
    assert.equal(w.calls.filter(c => c.startsWith('act ')).length, 2, name)
    if (/stop/i.test(name)) assert.ok(!w.calls.includes('fields now'), `${name}: nothing of the page is read once the use is over`)
    assert.deepEqual((w.trail()?.steps[0] as { label: string; fill: unknown } | undefined) && [w.trail()!.steps[0].label, w.trail()!.steps[0].fill], [label, { names: [0, 1].slice(0, n).map(FIELD), of: 5, ...(unsure ? { last: 'unknown' } : {}) }], name)
  }
})

test('fill: a login asked for in the middle ends the run at the next look: the count kept, nothing entered again, nothing said to be sent', async () => {
  let n = 0
  const w = await filled({ answers: [FILL(fields(5)), FILL(fields(5)), DONE], signInFrom: 2, act: () => (++n === 3 ? { outcome: 'failed' } : same()) })
  assert.deepEqual([w.typed, w.jobs.length, w.logged[0].outcome, w.logged[0].reason], [3, 1, 'stopped', 'need-login'])
  assert.deepEqual(trailOf(w), [{ action: 'fill', page: '/items/new?from', label: FIELD(2), reason: null, fill: { names: [0, 1].map(FIELD), of: 5, last: 'unknown' } }])
})

test('the same form by single typings and by one fill: the same fields go in, one same send, the same record and card', async () => {
  for (const [list, body] of [[fields(3), '{"name":"箱"}'], [[{ ref: 10, option: '赤' }, { ref: 12, text: '<<値1>>' }], '{"color":"赤"}']] as Array<[Array<Record<string, unknown>>, string]>) {
    const singles = list.map(f => JSON.stringify('text' in f ? { do: 'type', ...f } : { do: 'select', ...f }))
    const runs = []
    for (const answers of [singles, [FILL(list)]]) {
      const acts: BrowserBrowseAction[] = []
      let sent = 0
      const w = await filled({
        answers: [...answers, CLICK, DONE], writeStartMs: 300, act: a => { acts.push(a); return a.do === 'click' ? { outcome: 'ok' } : same() },
        on: (c, { hooks }) => { if (c === 'act click 1') void hooks.holdWrite({ ...save(0), body: { kind: 'text', text: body }, send: async steps => { sent++; return save(0).send(steps) } }) },
      })
      // The card but its trail (the operator's own account, which says how it was entered) and its times.
      runs.push({ acts, sent, words: w.words, steps: w.logged[0].steps, card: JSON.stringify(w.card(), (k, v) => (k === 'trail' || /At$/.test(k) ? null : v)) })
    }
    assert.equal(runs[0].sent, 1)
    assert.deepEqual(runs[1], runs[0])
  }
})

// ── What stops a `fill` in the middle ────────────────────────────────────────────────────────────────────────────────

test('fill: the use taken back in the middle is heard before the next field, through the server\'s own continue, and ends the run as a step refused; no step of the run is used up', async () => {
  for (const [answer, reason] of [[{ kind: 'refused', code: 'BROWSER_AI_STOPPED' }, 'refused'], [{ kind: 'no-answer' }, 'no-answer']] as Array<[BrowserLinesAnswer, string]>) {
    const w = await filled({ answers: [FILL(fields(5)), DONE], still: n => (n === 2 ? answer : { kind: 'ok', value: {} }) })
    assert.deepEqual([w.typed, w.jobs.length, w.logged[0].reason], [2, 1, reason])
    assert.deepEqual((trailOf(w)?.[0] as { fill: unknown }).fill, { names: [0, 1].map(FIELD), of: 5 })
    assert.equal(w.calls.filter(c => c === 'continue').length, 1, 'the run ends on the answer it got, not on a second one')
  }
  const whole = await filled({ answers: [FILL(fields(5)), DONE] })
  assert.deepEqual([whole.calls.filter(c => c === 'still').length, whole.calls.filter(c => c === 'continue').length], [4, 2])
})

test('fill: a field a later one emptied or changed is not counted, and is named; all are read once, after the last', async () => {
  const held = new Map<number, string>()
  const put = (after: (ref: number) => void) => (a: BrowserBrowseAction) => { if (a.do === 'type' && a.ref !== undefined) { held.set(a.ref, a.text); after(a.ref) } return same() }
  const now = (refs: readonly number[]) => refs.map(r => held.get(r) ?? null)
  const cases: Array<[string, (ref: number) => void, string[], string[], string[]?]> = [
    ['emptied', r => { if (r === 14) held.set(11, '') }, [1, 2, 3].map(FIELD), [FIELD(0)]],
    ['changed', r => { if (r === 14) held.set(12, '別の値') }, [0, 2, 3].map(FIELD), [FIELD(1)]],
    ['gone', r => { if (r === 14) held.delete(13) }, [0, 1, 3].map(FIELD), [], [FIELD(2)]],
    ['its own form', r => { if (r === 14) held.set(11, '値１') }, [0, 1, 2, 3].map(FIELD), []],
  ]
  for (const [name, after, names, gone, unsure = []] of cases) {
    held.clear()
    const w = await filled({ answers: [FILL(fields(4)), DONE], act: put(after), fieldsNow: now })
    assert.equal(w.calls.filter(c => c === 'fields now').length, 1, name)
    assert.deepEqual([w.told(1)[0].filled, w.told(1)[0].outcome], [names.length, names.length < 4 ? 'stopped' : 'ok'], name)
    const { fill } = trailOf(w)?.[0] as { fill: { names: string[]; gone?: string[]; unsure?: string[] } }
    assert.deepEqual([fill.names, fill.gone ?? [], fill.unsure ?? []], [names, gone, unsure], name)
  }
})

test('a page that saves each field a while after it (a new item until it has heard its number): one item is made, by single typings and by one fill', async () => {
  const made: Record<string, number> = {}
  for (const [name, answers] of [['singles', fields(4).map(f => JSON.stringify({ do: 'type', ...f }))], ['fill', [FILL(fields(4))]]] as Array<[string, string[]]>) {
    for (const delay of [60, 250]) {
      let number: string | null = null
      let posts = 0
      let hooks: BrowserWorkHooks = undefined as never
      const saveNow = () => {
        // The page's own rule: a new item while it has no number; once it has one, it changes that one.
        const isNew = number === null
        void hooks!.holdWrite({ ...save(0), method: isNew ? 'POST' : 'PUT', url: `https://${HOST}/items${isNew ? '' : `/${number}`}`,
          async send(steps) { const a = await save(150).send(steps); if (a.sent && isNew) posts++; return a } })
          .then(a => { if (a.kind === 'fulfill' && isNew) number = '7' })
      }
      await filled({
        answers: [...answers, DONE], writeStartMs: 50, pressGapMs: 600,
        frames: [{ frame: 1, method: 'POST', path: '/items', fields: {}, max: 5, used: 0, left: 5 }, { frame: 2, method: 'PUT', path: '/items/{n}', fields: {}, max: 5, used: 0, left: 5 }],
        on: (_c, x) => { hooks = x.hooks },
        act: async a => { await new Promise(r => setTimeout(r, 100)); if (a.do === 'type') setTimeout(saveNow, delay); return same() },
      })
      made[`${name} ${delay}`] = posts
    }
  }
  assert.deepEqual(made, { 'singles 60': 1, 'singles 250': 1, 'fill 60': 1, 'fill 250': 1 })
})

test('a page that saves each field on its own: a save kept back is told as not saved, none of that fill is counted as in, and the rest goes on by single typings until every field is saved', async () => {
  const saved = new Map<number, string>()
  let hooks: BrowserWorkHooks = undefined as never
  const type = (a: BrowserBrowseAction) => {
    if (a.do !== 'type' || a.ref === undefined) return same()
    const { ref, text } = a
    setTimeout(() => { void hooks!.holdWrite({ ...save(0), method: 'PATCH', url: `https://${HOST}/items/7`, body: { kind: 'text', text: JSON.stringify({ field: `f${ref}`, value: text }) },
      async send(steps) { const s = await save(50).send(steps); if (s.sent) saved.set(ref, text); return s } }) }, 60)
    return same()
  }
  const run = async (answers: string[], left = 20) => {
    saved.clear()
    return filled({
      answers: [...answers, DONE], fields: 4, writeStartMs: 150, pressGapMs: 300, on: (_c, x) => { hooks = x.hooks },
      frames: [{ frame: 1, method: 'PATCH', path: '/items/7', fields: {}, max: left, used: 0, left }], act: async a => { await new Promise(r => setTimeout(r, 40)); return type(a) },
    })
  }
  const first = await run([FILL(fields(4))])
  const [entry] = first.told(1)
  assert.ok(saved.size < 4 && (entry.filled ?? 0) <= saved.size, `${entry.filled} told as in, ${saved.size} saved`)
  assert.equal(entry.outcome, 'stopped')
  const { writes } = first.jobs[1].material as { writes: Array<{ state?: string; outcome?: string }> }
  assert.match(JSON.stringify(writes), /保存されていません/)
  assert.deepEqual((trailOf(first)?.[0] as { fill: { names: string[] } }).fill.names.length, entry.filled)
  // The same when the first save took the only unit.
  const once = await run([FILL(fields(4)), FILL(fields(4))], 1)
  assert.deepEqual([saved.size, once.told(1)[0].filled, once.told(2)[1].outcome, (trailOf(once)?.[0] as { fill: unknown }).fill], [1, 0, 'refused', { names: [], of: 4, last: 'unsaved' }])
  // Filling again would only lose saves again: refused, by singles all of it is saved.
  const whole = await run([FILL(fields(4)), FILL(fields(4)), ...fields(4).map(f => JSON.stringify({ do: 'type', ...f }))])
  assert.equal(whole.told(2)[1].outcome, 'refused')
  assert.deepEqual([...saved].sort(), fields(4).map(f => [f.ref, f.text]))
})

test('fill: a save the page starts while the server is asked between two fields stops it before the next one', async () => {
  const w = await filled({ answers: [FILL(fields(5)), DONE], writeStartMs: 50, on: (c, { hooks }) => { if (c === 'still 2') void hooks.holdWrite(save(20)) } })
  assert.deepEqual([w.typed, w.told(1)[0].filled, w.told(1)[0].outcome, w.told(1)[0].pageWrite], [2, 2, 'stopped', 'page-wrote'])
})

test('fill: when the fields cannot be read at its end, none is counted as in', async () => {
  const w = await filled({ answers: [FILL(fields(3)), DONE], fieldsNow: () => null })
  assert.deepEqual([w.told(1)[0].outcome, w.told(1)[0].filled, w.told(1)[0].gone, w.told(1)[0].unsure], ['stopped', 0, undefined, [11, 12, 13]])
})

test('a fill in the preview enters nothing: one sentence says what to do instead', async () => {
  const w = await filled({ answers: [FILL(fields(3)), '{"do":"type","ref":11,"text":"箱"}', '{"do":"stop","why":"blocked","unread":[]}'], preview: true })
  assert.equal((w.jobs[1].material as { retry?: string }).retry, '下見で入れた文字は消えます。欄の一覧ができたら、計画を出してください。')
  assert.equal(w.typed, 1, 'one typing (a search) still goes')
})

/** A write of the page's with this body, counted once it leaves. */
const counted = (left: string[], method: string, path: string, body: object): HeldPageWrite => ({
  ...save(0), method, url: `https://${HOST}${path}`, body: { kind: 'text', text: JSON.stringify(body) },
  async send(steps) { const s = await save(20).send(steps); if (s.sent) left.push(`${method} ${path} ${JSON.stringify(body)}`); return s },
})

test('one fill sends one write to an address, also where two frames fit it; two answers of their own send two', async () => {
  const frames = [{ frame: 1, method: 'POST', path: '/items', fields: { kind: 'a' }, max: 1, used: 0, left: 1 }, { frame: 2, method: 'POST', path: '/items', fields: {}, max: 1, used: 0, left: 1 }]
  const bodies = (left: string[], hooks: BrowserWorkHooks) => { for (const kind of ['a', 'b']) void hooks.holdWrite(counted(left, 'POST', '/items', { kind })) }
  const left: string[] = []
  const w = await filled({ answers: [FILL(fields(3)), DONE], writeStartMs: 100, frames: structuredClone(frames), on: (c, { hooks }) => { if (c === 'act type 3') bodies(left, hooks) } })
  assert.deepEqual([left, w.told(1)[0].filled], [['POST /items {"kind":"a"}'], 0])
  // One frame for a path with a varying part is one target too.
  const varied: string[] = []
  await filled({ answers: [FILL(fields(3)), DONE], writeStartMs: 100, frames: [{ frame: 1, method: 'POST', path: '/items/{n}', fields: {}, max: 5, used: 0, left: 5 }], on: (c, { hooks }) => { if (c === 'act type 3') for (const n of [7, 8]) void hooks.holdWrite(counted(varied, 'POST', `/items/${n}`, {})) } })
  assert.equal(varied.length, 1)
  // What the press after a fill makes is not the fill's.
  const pressed: string[] = []
  const after = await filled({ answers: [FILL(fields(3)), CLICK, DONE], writeStartMs: 100, frames: structuredClone(frames), on: (c, { hooks }) => { if (c === 'act click 1') bodies(pressed, hooks) } })
  assert.deepEqual([pressed.length, after.told(2)[0].filled], [2, 3])
})

test('a write of a fill refused for whatever reason (no frame fits it) counts none of its fields, and no fill follows', async () => {
  const left: string[] = []
  const w = await filled({ answers: [FILL(fields(3)), FILL(fields(3)), DONE], writeStartMs: 100, on: (c, { hooks }) => { if (c === 'act type 3') void hooks.holdWrite(counted(left, 'PUT', '/drafts', { a: '1' })) } })
  assert.deepEqual([left, w.told(1)[0].filled, w.told(2)[1].outcome, w.typed], [[], 0, 'refused', 3])
  assert.deepEqual((trailOf(w)?.[0] as { fill: unknown }).fill, { names: [], of: 3, last: 'unsure' })
  // With a save of the plan's lost too, before it or after it: not saved is what is known.
  for (const paths of [['/items', '/items', '/drafts'], ['/drafts', '/items', '/items']]) {
    const both = await filled({ answers: [FILL(fields(3)), DONE], writeStartMs: 100, on: (c, { hooks }) => { if (c === 'act type 3') for (const p of paths) void hooks.holdWrite(counted([], 'POST', p, { a: '1' })) } })
    assert.equal((trailOf(both)?.[0] as { fill: { last?: string } }).fill.last, 'unsaved', paths.join(' '))
  }
})

test('two fills each send their own write to one address', async () => {
  const left: string[] = []
  const list = fields(2)
  const w = await filled({
    answers: [FILL(list), FILL(list.slice(1)), DONE], writeStartMs: 100,
    frames: [{ frame: 1, method: 'PATCH', path: '/items/7', fields: {}, max: 5, used: 0, left: 5 }],
    on: (c, { hooks }) => { if (c === 'act type 1' || c === 'act type 2') void hooks.holdWrite(counted(left, 'PATCH', '/items/7', { n: c })) },
    act: async () => { await new Promise(r => setTimeout(r, 20)); return same() },
  })
  assert.deepEqual([left.length, w.told(1)[0].filled, w.told(2)[1].filled], [2, 1, 1])
})

test('the same value put again after a fill with a lost write, and no write after it: the field is never emptied and never told as saved; opened again, its fields one by one are saved', async () => {
  const PATCH = (max: number) => [{ frame: 1, method: 'PATCH', path: '/items/7', fields: {}, max, used: 0, left: max }]
  // What the page does with a typing → what is told of it, by the frames of the plan.
  for (const [name, hearsSame, frames, saved, trail, atOnce = false] of [
    ['hears a change only', false, PATCH(20), 'reopen', 'unsaved'],
    ['hears every typing', true, PATCH(20), null, 'unsaved'],
    ['writes before the typing is over, refused at once', true, undefined, null, 'unsure', true],
    ['a write that is none of the plan\'s', false, undefined, 'unknown', 'unsure'],
  ] as const) {
    const site = new Map<number, string>()
    let holds = new Map<number, string>()
    const texts: string[] = []
    const opened: Array<boolean | undefined> = []
    let filledOnce = false
    let hooks: BrowserWorkHooks = undefined as never
    const act = async (a: BrowserBrowseAction, _signal: AbortSignal, how?: BrowserActHow): Promise<BrowserActResult> => {
      await new Promise(r => setTimeout(r, 30))
      if (a.do === 'go') { opened.push(how?.reopen); holds = new Map(site); return { outcome: 'ok' } }
      if (a.do !== 'type' || a.ref === undefined) return { outcome: 'ok' }
      const { ref, text } = a
      texts.push(text)
      const was = holds.get(ref)
      holds.set(ref, text)
      if (ref !== 15 && (was !== text || hearsSame)) {
        setTimeout(() => void hooks.holdWrite({ ...save(0), method: 'PATCH', url: `https://${HOST}/items/7`, body: { kind: 'text', text: JSON.stringify({ [`f${ref}`]: text }) }, async send(steps) { const s = await save(30).send(steps); if (s.sent) site.set(ref, text); return s } }), atOnce && filledOnce ? 0 : 50)
      }
      if (atOnce && filledOnce) await new Promise(r => setTimeout(r, 90))
      return same()
    }
    const list = fields(3)
    const one = list.map(f => JSON.stringify({ do: 'type', ...f }))
    const reopened = saved === 'reopen'
    const GO = '{"do":"go","path":"/items/7"}'
    const w = await filled({
      answers: [FILL(list), ...(reopened ? [one[1], GO, ...one.slice(1), one[0], GO] : one), '{"do":"type","ref":15,"text":"メモ"}', DONE], writeStartMs: 80, pressGapMs: 150, act, on: (c, x) => { hooks = x.hooks; if (c === 'ask 2') filledOnce = true }, fieldsNow: refs => refs.map(r => holds.get(r) ?? null), ...(frames ? { frames: structuredClone(frames) as never } : {}),
    })
    assert.equal(texts.includes(''), false, name)
    assert.deepEqual([w.told(1)[0].outcome, w.told(1)[0].filled], ['stopped', 0], name)
    const again = w.told(2)[1] as Entry & { saved?: string }
    assert.deepEqual([again.outcome, again.saved], saved ? ['stopped', WORK_SAVE_UNKNOWN[reopened ? 'unknown-reopen' : 'unknown']] : ['ok', undefined], name)
    const steps = trailOf(w) as Array<{ fill?: { last?: string }; saveUnknown?: true }>
    assert.deepEqual([steps[0].fill?.last, steps[1].saveUnknown], [trail, saved ? true : undefined], name)
    // A field of its own, never filled, on which the page saves nothing: told as any typing.
    const own = (w.jobs.at(-1)!.material as { history: Entry[] }).history.at(-1) as Entry & { saved?: string }
    assert.deepEqual([own.ref, own.outcome, own.saved], [15, 'ok', undefined], name)
    if (frames) assert.deepEqual([...site].sort(), list.map(f => [f.ref, f.text]), name)
    // What a field holds once the page was opened again came from the site: the same words are not told twice.
    if (reopened) assert.deepEqual((w.told(7) as Array<{ outcome: string; saved?: string }>).slice(2).filter(e => e.outcome !== 'ok' || e.saved !== undefined), [])
    assert.deepEqual(opened, reopened ? [true, false] : [], name)
  }
})

test('after a fill with a lost write, a page gone back to, or one that did not open again, does not count as opened: the same value put again is told', async () => {
  const list = fields(3)
  const same1 = JSON.stringify({ do: 'type', ...list[1] })
  const GO = '{"do":"go","path":"/items/7"}'
  for (const [name, after, goes, asked] of [
    ['another page, then back to the kept one', ['{"do":"go","path":"/items"}', '{"do":"back"}', same1], ['ok'], [false]],
    ['opened again, away and back', [same1, GO, '{"do":"back"}', same1], ['ok'], [true]],
    ['the page did not open', [same1, GO, same1, GO], ['failed', 'ok'], [true, true]],
  ] as const) {
    const kept = new Map<number, string>()
    let holds = kept
    const opened: Array<boolean | undefined> = []
    let hooks: BrowserWorkHooks = undefined as never
    const w = await filled({
      answers: [FILL(list), ...after, DONE], writeStartMs: 80, pressGapMs: 150,
      frames: [{ frame: 1, method: 'PATCH', path: '/items/7', fields: {}, max: 20, used: 0, left: 20 }] as never,
      on: (_c, x) => { hooks = x.hooks },
      fieldsNow: refs => refs.map(r => holds.get(r) ?? null),
      // The page hears a change only; back shows it as it was left.
      act: async (a: BrowserBrowseAction, _signal: AbortSignal, how?: BrowserActHow): Promise<BrowserActResult> => {
        await new Promise(r => setTimeout(r, 30))
        if (a.do === 'back') { holds = kept; return { outcome: 'ok' } }
        if (a.do === 'go') {
          const outcome = goes[opened.push(how?.reopen) - 1]
          if (outcome === 'ok') holds = new Map()
          return { outcome }
        }
        if (a.do !== 'type' || a.ref === undefined) return { outcome: 'ok' }
        const { ref, text } = a
        if (holds.get(ref) !== text) setTimeout(() => void hooks.holdWrite({ ...save(0), method: 'PATCH', url: `https://${HOST}/items/7`, body: { kind: 'text', text: JSON.stringify({ [`f${ref}`]: text }) }, send: steps => save(30).send(steps) }), 50)
        holds.set(ref, text)
        return same()
      },
    })
    const last = (w.jobs.at(-1)!.material as { history: Array<Entry & { do: string; saved?: string }> }).history.filter(e => e.do === 'type').at(-1)
    assert.deepEqual([last?.outcome, last?.saved], ['stopped', WORK_SAVE_UNKNOWN['unknown-reopen']], name)
    assert.deepEqual(opened, asked, name)
  }
})

test('a choice the page put back, or that cannot be read after it settled: a fill stops there without counting it, a single choice is told so', async () => {
  const choice = { ref: 10, option: '青' }
  for (const [now, outcome, typed] of [['赤', 'stopped', 'value-changed'], ['', 'stopped', 'value-empty'], [null, 'failed', 'value-unknown']] as const) {
    const act = (a: BrowserBrowseAction): BrowserActResult => (a.do === 'select' ? { outcome: 'ok', typed: fieldNow(a, now) } : same())
    const w = await filled({ answers: [FILL([...fields(2), choice, { ref: 13, text: '後' }]), DONE], act })
    assert.deepEqual([w.typed, w.told(1)[0].outcome, w.told(1)[0].filled, w.told(1)[0].ref, w.told(1)[0].typed], [3, outcome, 2, 10, typed], String(now))
    const one = await filled({ answers: [JSON.stringify({ do: 'select', ...choice }), DONE], act })
    assert.equal(one.told(1)[0].typed, typed)
  }
})

test('an answer that came after the time was up is not done, a file neither: the run ends for its time', async () => {
  for (const [answer, act] of [[CLICK, 'act click'], ['{"do":"attach","ref":4,"file":1}', 'attach']]) {
    let t = 1_000_000
    const w = world({ answers: [answer, DONE], file: true, attach: () => ({ ok: true, field: 'q' }), operateMs: 100_000, now: () => t, on: c => { if (c === 'ask 1') t += 200_000 } })
    assert.equal(await w.run(), stoppedWords('timeout'))
    assert.deepEqual([w.calls.includes(act), w.logged[0].reason, w.logged[0].steps.length], [false, 'timeout', 0], act)
  }
})

const PAGE_SEND = (over: Partial<HeldPageWrite> = {}): HeldPageWrite => ({
  method: 'POST', url: `https://${HOST}/api/items/check`, contentType: 'application/json', body: { kind: 'text', text: '{"name":"ひみつの箱"}' },
  send: () => { throw new Error('a preview never sends') }, ...over,
})

test('what the page tries to send in the preview is failed and told to the operator: after which press, where to, never what', async () => {
  let answered: unknown
  const w = world({
    preview: true, answers: [CLICK, '{"do":"stop","why":"blocked","unread":[]}'],
    on: (c, { hooks }) => { if (c === 'act click 1') void hooks.holdWrite(PAGE_SEND()).then(a => { answered = a }) },
  })
  const words = await w.run()
  assert.deepEqual(answered, { kind: 'fail' })
  assert.equal('stoppedSends' in (w.jobs[0].material as object), false, 'nothing said while nothing was stopped')
  const told = (w.jobs[1].material as { stoppedSends: { list: unknown[] } }).stoppedSends
  assert.deepEqual(told.list, [{ afterAction: 1, method: 'POST', path: { outside: '/api/items/check' } }])
  assert.equal(JSON.stringify(w.jobs[1].material).includes('ひみつの箱'), false)
  // The consultation AI hears that it happened, in the app's words alone.
  assert.ok(words.includes('計画を作る前の下見') && words.includes('最後の操作は「押した」で、できました') && words.includes('承認の前なのでアプリが止めています'), words)
  assert.equal(words.includes('/api/'), false)
})

test('a preview whose page may have sent before its send was stopped ends as not known, and nothing is asked or done after it', async () => {
  const w = world({ preview: true, answers: [CLICK, CLICK, DONE], on: (c, { hooks }) => { if (c === 'act click 1') hooks.detached?.(true) } })
  assert.equal((await w.run()).startsWith(WORK_WORDS.unknown), true)
  assert.deepEqual([w.jobs.length, w.calls.filter(c => c === 'act click').length], [1, 1])
})

test('an action the app would not do is told: to the consultation AI in fixed words, and on the card beside the step', async () => {
  const w = world({ answers: [CLICK, '{"do":"stop","why":"blocked","unread":[]}'], act: () => ({ outcome: 'refused', why: 'covered' }) })
  const words = await w.run()
  assert.ok(words.includes('最後の操作は「押した」で、できませんでした（上に別の物が重なっていました）'), words)
  assert.equal(words.includes('登録」'), false, 'no name of the page\'s')
  assert.equal(w.trail()?.steps[0].refused, 'covered')
  const aimed = world({ answers: ['{"do":"click","x":5,"y":5}', '{"do":"stop","why":"blocked","unread":[]}'], aim: () => ({ ok: false, why: 'moved' }) })
  assert.ok((await aimed.run()).includes('見た時から画面が変わっていました'))
  assert.deepEqual(aimed.trail()?.steps.map(s => [s.action, s.refused]), [['click', 'moved']])
})

test('a one-off work: the send its plan did not name is put before the person when the operator says which, and goes with their press; a Skill\'s work is not told of it', async () => {
  const other = (sent: string[]): HeldPageWrite => ({ ...save(0), url: `https://${HOST}/items/submit`, page: { headings: async () => new Map(), behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null, words: async () => null },
    send: async steps => { const r = await save(0).send(steps); if (r.sent) sent.push('/items/submit'); return r } })
  for (const adhoc of [true, undefined]) {
    const sent: string[] = []
    const w = world({ ...(adhoc ? { adhoc } : { adds: true }), answers: [CLICK, '{"do":"ask_send","write":1}', CLICK, DONE], on: (c, { hooks }) => { if (c.startsWith('act click')) void hooks.holdWrite(other(sent)) } })
    const running = w.run()
    let over = false
    void running.finally(() => { over = true })
    let card = null
    while (!over && !card) { await new Promise(resolve => setTimeout(resolve, 5)); const c = w.view(); if (c?.press) card = c.press }
    if (adhoc) {
      assert.deepEqual([sent, card?.address], [[], '/items/submit'], 'nothing left before the press')
      await w.press(card!.seq)
    }
    await running
    const told = (n: number) => w.jobs[n].material as { askSend?: { writes: number[] }; history: Array<{ do: string; outcome: string }> }
    assert.deepEqual(told(1).askSend?.writes, adhoc ? [1] : undefined)
    assert.deepEqual(told(2).history.at(-1)?.outcome, adhoc ? 'ok' : 'refused')
    assert.deepEqual(w.calls.filter(c => c.startsWith('add ')), adhoc ? ['add POST /items/submit'] : [])
    assert.deepEqual(sent, adhoc ? ['/items/submit'] : [])
  }
})

test('a send outside the plan that the person was then asked about and refused is not said on the card as one the app stopped; unanswered by ask_send, it is', async () => {
  const other: HeldPageWrite = { ...save(0), url: `https://${HOST}/items/submit`, page: { headings: async () => new Map(), behind: () => false, gone: () => false, siteWindow: false, snapshot: async () => null, words: async () => null } }
  for (const asked of [true, false]) {
    const w = world({ adhoc: true, values: [{ label: '品名', value: '箱' }], answers: asked ? [CLICK, '{"do":"ask_send","write":1}', CLICK, DONE] : [CLICK, DONE], on: (c, { hooks }) => { if (c.startsWith('act click')) void hooks.holdWrite(other) } })
    const running = w.run()
    let over = false
    void running.finally(() => { over = true })
    while (asked && !over) {
      await new Promise(resolve => setTimeout(resolve, 5))
      const press = w.view()?.press
      if (press) { await w.no(press.seq); break }
    }
    await running
    assert.deepEqual(w.view()?.result?.tried, asked ? undefined : ['品名「箱」'])
  }
})
