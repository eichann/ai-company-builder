/**
 * The run player and the fake bridge's run ops: a script of events comes out as the run engine will send it (in order,
 * stopping at a question until it is answered once, at a confirm until the core's sheet settles it), a run is the
 * person's who started it, and a screen reaches only runs of records it reads, of steps a person starts for the
 * record's type and state. Without a player the bridge answers run ops as the app does today (UNKNOWN_OP).
 */
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { test } from 'node:test'
import { createFakeBridge } from '../src/fake-bridge'
import { loadPlugin } from '../src/load'
import { createWorld } from '../src/world'
import { SAMPLE_DATA, SAMPLE_DIR } from '../src/create'
import { createRunPlayer, type RunScript, type SheetRequest } from '../src/run-player'
import { RUN_OPS, runEventsProblems, type RunEvent } from '../src/contract'
import { checkFolder, uiFindings } from '../src/checker'

const SCRIPT: RunScript = {
  step: 'prepare_proposal', label: '提案書を用意する',
  items: [
    { pause: 500, event: { kind: 'activity', text: '過去の提案を読んでいます', icon: 'read' } },
    { pause: 500, event: { kind: 'show', shape: 'plan_cards', data: [{ title: '2案' }, { title: '1案' }] } },
    {
      pause: 0, event: { kind: 'ask', question: 'どちらで作りますか？', choices: [{ id: 'two', label: '2案で' }, { id: 'one', label: '1案で' }], freeText: true },
      branches: { two: [{ pause: 100, event: { kind: 'said_ai', text: '2案で作ります' } }], text: [{ pause: 100, event: { kind: 'said_ai', text: '書いてくれたとおりに作ります' } }] },
    },
    { pause: 100, act: { action: 'set_next', args: { next_step: '提案書を金曜に送る' } } },
    { pause: 100, event: { kind: 'deliverable', id: 'doc1', form: 'mail_draft', title: '提案書を送るメール' } },
    {
      pause: 100, event: { kind: 'confirm', action: 'send', ref: { kind: 'mail_draft', id: 'doc1' }, title: '提案書を送る' },
      sheet: { to: 'tanaka@example.com', subject: '提案書', body: '本文' },
      branches: { discarded: [{ pause: 0, event: { kind: 'said_ai', text: '送らずに止めました' } }] },
    },
  ],
}
/** A step the AI's turn runs by itself (start: ai_turn): never the screen's to start. */
const AUTO: RunScript = { step: 'reflect_meeting', label: '反映', items: [{ pause: 0, event: { kind: 'said_ai', text: 'x' } }] }

function setup(opts: { app?: number; player?: boolean; sealed?: boolean; act?: () => Promise<string | null>; sheet?: boolean } = {}) {
  const loaded = loadPlugin(SAMPLE_DIR, SAMPLE_DATA)
  // `app`: a screen of that `ui.app` (3 on asks for the person's press).
  const world = opts.app === undefined ? loaded.world : createWorld({ manifest: { ...loaded.check.manifest!, ui: { ...loaded.check.manifest!.ui!, app: opts.app } }, data: loaded.data, types: loaded.world.types })
  let now = 1_000_000
  const sheets: SheetRequest[] = []
  const player = createRunPlayer([{ ...SCRIPT, ...(opts.sealed ? { sealed: true } : {}) }, AUTO], {
    now: () => now,
    act: opts.act ?? (async (recordId, act) => {
      const member = world.memberOf(world.data.viewer)!
      const got = world.get(member, recordId)
      if (!got.ok) return '記録がありません'
      const r = await world.act(member, { kind: 'ai' }, recordId, act.action, { expectedVersion: got.value.record.version, args: act.args })
      return r.ok ? null : String(r.body.error)
    }),
    ...(opts.sheet === false ? {} : { openSheet: (s: SheetRequest) => { sheets.push(s) } }),
  })
  const bridge = createFakeBridge(world, opts.player === false ? {} : { runs: player })
  let id = 0
  const call = async (op: string, args: Record<string, unknown>) => {
    const r = await bridge.onFrameMessage({ id: ++id, op, args })
    if (!r) throw new Error('no reply')
    return r
  }
  const data = <T>(r: Awaited<ReturnType<typeof call>>) => { if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`); return r.data as T }
  const code = (r: Awaited<ReturnType<typeof call>>) => (r.ok ? 'ok' : r.error.code)
  const start = async (requestId = 'req-00000001') => data<{ runId: string; reused?: boolean }>(await call('runs.start', { recordId: 'deal-000001', step: 'prepare_proposal', requestId }))
  const step = async (ms: number, times = 1) => { for (let i = 0; i < times; i++) { now += ms; await player.pump() } }
  const waitOf = (kind: 'ask' | 'confirm') => (player.all()[0].events.filter(e => e.kind === kind).at(-1) as { waitId: string }).waitId
  return { world, player, bridge, call, data, code, start, step, waitOf, sheets, tick: (ms: number) => { now += ms } }
}

const kinds = (events: RunEvent[]) => events.map(e => e.kind)

test('アプリと同じく、実行の台本が無い橋は runs.* を「知らない操作」で断る', async () => {
  const { call, code } = setup({ player: false })
  assert.equal(code(await call('runs.start', { recordId: 'deal-000001', step: 'prepare_proposal', requestId: 'req-00000001' })), 'UNKNOWN_OP')
})

test('始められるのは、人が始める宣言した手順を、記録の型と状態が合う時だけ（ほかは橋の1つの断り）', async () => {
  const { call, code } = setup()
  const startWith = async (args: Record<string, unknown>) => code(await call('runs.start', { recordId: 'deal-000001', step: 'prepare_proposal', requestId: 'req-00000001', ...args }))
  assert.equal(await startWith({ recordId: 'deal-000002' }), 'PLUGIN_BRIDGE_REFUSED') // after_meeting, not open
  assert.equal(await startWith({ step: 'no_such_step' }), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(await startWith({ recordId: 'customer-000001' }), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(await startWith({ requestId: 'short' }), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(await startWith({ actor: 'ai' }), 'PLUGIN_BRIDGE_REFUSED')
  // The AI's turn runs reflect_meeting by itself on deal-000002 (after_meeting): a screen may not start it.
  assert.equal(await startWith({ recordId: 'deal-000002', step: 'reflect_meeting' }), 'PLUGIN_BRIDGE_REFUSED')
})

test('同じ頼みはいつでも同じ実行を返し、同じ記録と手順の実行は同時に1本', async () => {
  const { start, step, waitOf, call, data, player } = setup()
  const first = await start('req-00000001')
  assert.deepEqual(await start('req-00000001'), { runId: first.runId, reused: true })
  assert.equal((await start('req-00000002')).runId, first.runId)
  // Even after the run is over, the same request answers the same run (never a second one).
  await step(1000)
  data(await call('runs.answer', { runId: first.runId, waitId: waitOf('ask'), choice: 'one' }))
  await step(100, 4)
  await player.settle(first.runId, waitOf('confirm'), 'sent')
  await step(100)
  assert.equal(player.all()[0].state, 'ended')
  assert.deepEqual(await start('req-00000001'), { runId: first.runId, reused: true })
  assert.notEqual((await start('req-00000003')).runId, first.runId)
})

test('実行は始めた人のもの: ほかの人には見えず、答えも止めもできず、同時には始められない', async () => {
  const { start, bridge, call, code, data, waitOf, step } = setup()
  const { runId } = await start()
  await step(1000)
  bridge.viewAs('u-ogawa')
  assert.equal(code(await call('runs.events', { runId, after: 0, version: 1 })), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(code(await call('runs.answer', { runId, waitId: waitOf('ask'), choice: 'two' })), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(code(await call('runs.stop', { runId })), 'PLUGIN_BRIDGE_REFUSED')
  assert.deepEqual(data(await call('runs.list', { recordId: 'deal-000001' })), { runs: [] })
  assert.equal(code(await call('runs.start', { recordId: 'deal-000001', step: 'prepare_proposal', requestId: 'req-00000009' })), 'PLUGIN_BRIDGE_REFUSED')
})

test('出来事は間を置いて順に出て、問いで止まり、1回だけ答えられ、答えで枝が選ばれる', async () => {
  const { call, data, code, start, tick } = setup()
  const { runId } = await start()
  const read = async (after = 0) => data<{ events: RunEvent[]; state: string }>(await call('runs.events', { runId, after, version: 1 }))
  assert.deepEqual(kinds((await read()).events), ['run_started'])
  tick(500)
  assert.deepEqual(kinds((await read(1)).events), ['activity'])
  tick(500)
  const waiting = await read(2)
  assert.deepEqual(kinds(waiting.events), ['show', 'ask'])
  assert.equal(waiting.state, 'waiting')
  tick(60_000)
  assert.deepEqual((await read(4)).events, [], 'nothing comes while the question waits')
  const ask = waiting.events[1] as Extract<RunEvent, { kind: 'ask' }>
  assert.equal(code(await call('runs.answer', { runId, waitId: ask.waitId, choice: 'three' })), 'BAD_REQUEST')
  assert.equal(code(await call('runs.answer', { runId, waitId: ask.waitId, choice: 'two', text: 'それと' })), 'PLUGIN_BRIDGE_REFUSED')
  assert.equal(code(await call('runs.events', { runId, version: 1 })), 'PLUGIN_BRIDGE_REFUSED', 'after is required')
  data(await call('runs.answer', { runId, waitId: ask.waitId, choice: 'two' }))
  assert.equal(code(await call('runs.answer', { runId, waitId: ask.waitId, text: '2回目' })), 'RUN_NOT_WAITING')
  tick(100)
  assert.deepEqual((await read(4)).events.map(e => (e.kind === 'said_ai' ? e.text : e.kind)), ['answered', '2案で作ります'])
})

test('確かめは本体のシートが開き、画面の答えでは閉じず、送った結果でだけ閉じる。AI の作業は記録に書かれる', async () => {
  const { call, data, code, start, step, waitOf, sheets, world, player } = setup()
  const { runId } = await start()
  await step(1000)
  data(await call('runs.answer', { runId, waitId: waitOf('ask'), text: '短めに' }))
  await step(100, 4)
  const member = world.memberOf(world.data.viewer)!
  const deal = world.get(member, 'deal-000001')
  assert.ok(deal.ok && deal.value.record.fields.next_step === '提案書を金曜に送る')
  // The core opened its sheet once, by itself.
  assert.equal(sheets.length, 1)
  const waitId = sheets[0].waitId
  assert.equal(code(await call('runs.answer', { runId, waitId, choice: 'two' })), 'RUN_NOT_WAITING')
  // The screen may ask for the sheet again; it learns only whether it opened.
  assert.deepEqual(data(await call('ui.confirm', { runId, waitId })), { opened: true })
  assert.equal(sheets.length, 2)
  assert.equal((await player.settle(runId, waitId, 'approved')).ok, false, 'a send is settled as sent, never approved')
  assert.ok((await player.settle(runId, waitId, 'sent')).ok)
  await step(100)
  const all = player.all()[0]
  assert.equal(all.state, 'ended')
  assert.deepEqual(kinds(all.events).slice(-3), ['confirm', 'confirmed', 'run_done'])
  assert.deepEqual(runEventsProblems(all.events), [])
})

test('下書きを捨てると cancelled になり、その枝へ進む', async () => {
  const { call, data, start, step, waitOf, player } = setup()
  const { runId } = await start()
  await step(1000)
  data(await call('runs.answer', { runId, waitId: waitOf('ask'), choice: 'one' }))
  await step(100, 4)
  assert.ok((await player.settle(runId, waitOf('confirm'), 'discarded')).ok)
  await step(100)
  assert.deepEqual(kinds(player.all()[0].events).slice(-4), ['confirm', 'cancelled', 'said_ai', 'run_done'])
  assert.deepEqual(runEventsProblems(player.all()[0].events), [])
})

test('止めると何も出なくなり、確かめは開いたまま（送った結果は事実として残る）', async () => {
  const { call, data, code, start, step, waitOf, player } = setup()
  const { runId } = await start()
  await step(1000)
  data(await call('runs.answer', { runId, waitId: waitOf('ask'), choice: 'one' }))
  await step(100, 4)
  assert.deepEqual(data(await call('runs.stop', { runId })), { stopped: true })
  await step(10_000)
  assert.equal(player.all()[0].state, 'stopped')
  assert.ok((await player.settle(runId, waitOf('confirm'), 'discarded')).ok)
  await step(10_000)
  assert.deepEqual(kinds(player.all()[0].events).slice(-3), ['confirm', 'run_stopped', 'cancelled'])
  assert.deepEqual(runEventsProblems(player.all()[0].events), [])
  // Going on is the core's: the screen has no op for it; the core's resume lets the rest out.
  assert.equal(code(await call('runs.resume', { runId })), 'UNKNOWN_OP')
  assert.ok(player.resume(runId).ok)
  await step(100, 2)
  assert.deepEqual(kinds(player.all()[0].events).slice(-4), ['cancelled', 'run_resumed', 'said_ai', 'run_done'])
  assert.deepEqual(runEventsProblems(player.all()[0].events), [])
})

test('同じ頼みは、記録が次の状態に進んだ後でも、同じ実行を返す', async () => {
  const { call, data, start, step, waitOf, player } = setup()
  const first = await start()
  await step(1000)
  data(await call('runs.answer', { runId: first.runId, waitId: waitOf('ask'), choice: 'one' }))
  await step(100, 4)
  await player.settle(first.runId, waitOf('confirm'), 'sent')
  await step(100)
  // Move the deal out of `open` (as a person would), then retry the same request.
  const deal = await call('records.get', { recordId: 'deal-000001' })
  data(await call('records.act', { recordId: 'deal-000001', action: 'meeting_held', expectedVersion: (data<{ record: { version: number } }>(deal)).record.version }))
  assert.deepEqual(await start(), { runId: first.runId, reused: true })
})

test('隠れた出来事が多くても、画面に渡す出来事が答えの上限を使い切らない', async () => {
  let now = 0
  const many: RunScript = { step: 'prepare_proposal', label: 'x', sealed: true, items: Array.from({ length: 600 }, () => ({ pause: 0, event: { kind: 'said_ai', text: '中身' } })) }
  const player = createRunPlayer([many], { now: () => now, act: () => null })
  const r = await player.start('deal-000001', 'prepare_proposal', 'req-00000001', 'u-tamura')
  assert.ok(r.ok)
  now += 1
  const read = await player.events(r.runId, 'u-tamura', 1, 1, 'screen')
  assert.ok(read.ok)
  assert.deepEqual(kinds(read.events), ['run_done'])
})

test('シートを開けない時は opened: false。AI の作業が書けない・落ちた時は、実行は失敗で終わる', async () => {
  const noSheet = setup({ sheet: false })
  const a = await noSheet.start()
  await noSheet.step(1000)
  noSheet.data(await noSheet.call('runs.answer', { runId: a.runId, waitId: noSheet.waitOf('ask'), choice: 'one' }))
  await noSheet.step(100, 4)
  assert.deepEqual(noSheet.data(await noSheet.call('ui.confirm', { runId: a.runId, waitId: noSheet.waitOf('confirm') })), { opened: false })

  const broken = setup({ act: async () => { throw new Error('書けません') } })
  const b = await broken.start()
  await broken.step(1000)
  broken.data(await broken.call('runs.answer', { runId: b.runId, waitId: broken.waitOf('ask'), choice: 'one' }))
  await broken.step(100, 3)
  const last = broken.player.all()[0].events.at(-1)!
  assert.equal(last.kind, 'run_failed')
  assert.match((last as { text: string }).text, /書けません/)
})

test('メールを読む実行（封をした実行）の画面には中身が届かず、その問いに画面からは答えられない', async () => {
  const { call, data, code, start, step, waitOf, player } = setup({ sealed: true })
  const { runId } = await start()
  await step(1000)
  const seen = data<{ events: RunEvent[] }>(await call('runs.events', { runId, after: 0, version: 1 })).events
  assert.deepEqual(kinds(seen), ['run_started'])
  assert.equal(code(await call('runs.answer', { runId, waitId: waitOf('ask'), choice: 'two' })), 'RUN_NOT_WAITING')
  // The core answers it (the person, in the core's own place).
  assert.ok((await player.answer(runId, waitOf('ask'), { choice: 'two' }, { by: null, from: 'core' })).ok)
  await step(100, 5)
  const later = data<{ events: RunEvent[] }>(await call('runs.events', { runId, after: 1, version: 1 })).events
  assert.deepEqual(kinds(later), ['deliverable', 'confirm'])
  assert.doesNotMatch(JSON.stringify(later), /提案書を送るメール|提案書を送る"|2案/)
})

test('画面が使う AI の実行の操作は、どれもアプリが答える物なので、check は何も言わない（runs.open も）。無い操作は誤り、無い部品は案内', () => {
  const { manifest, types, pkg } = checkFolder(SAMPLE_DIR, SAMPLE_DATA)
  assert.ok(manifest?.ui)
  const newest = { ...manifest, ui: { ...manifest.ui, bridge: 4 } }
  const told = (text: string) => uiFindings(newest, types, { ...pkg, files: [{ path: 'ui/x.js', bytes: new TextEncoder().encode(text) }] })
    .filter(f => f.where.startsWith('ui/x.js')).map(f => [f.severity, f.where])
  const ops = Object.keys(RUN_OPS)
  assert.deepEqual(told(ops.map(op => `acb.call('${op}', {})`).join('\n')), [])
  assert.deepEqual(told(`// acb-kit ops: ${ops.join(', ')}\nacb.call(OPS[0], {})`), [])
  assert.deepEqual(told("acb.screen.context({})\nacb.runs.start(id, 'prepare_proposal')\nacb.runs.watch(id, f)"), [])
  assert.deepEqual(told("acb.runs.open(id)"), [['info', 'ui/x.js:1']])
  assert.deepEqual(told("acb.call('runs.resume', {})"), [['error', 'ui/x.js:1']])
})

/** The screen's acb.runs.watch, run in a bare context with a scripted `acb.call` and timers stepped by hand. */
function watchHarness(answers: Array<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }>) {
  const timers: Array<() => void> = []
  const calls: unknown[] = []
  const window: Record<string, unknown> = { addEventListener: () => {} }
  const context = {
    window, crypto: { getRandomValues: (a: Uint8Array) => a }, document: {},
    setTimeout: (f: () => void) => { timers.push(f); return timers.length }, clearTimeout: () => {},
  }
  runInNewContext(readFileSync(new URL('../ui-parts/acb-bridge.js', import.meta.url), 'utf8'), context)
  const acb = window.acb as { call: unknown; runs: { watch: (id: string, on: (e: unknown) => void, o?: unknown) => () => void } }
  acb.call = (op: string, args: unknown) => { calls.push({ op, args }); return Promise.resolve(answers.shift() ?? { ok: true, data: { events: [], state: 'running', retryAfterMs: 300 } }) }
  const flush = () => new Promise(r => setImmediate(r))
  return { acb, calls, timers, flush }
}

test('acb.runs.watch: 1つずつ順に渡し、知らない種類は notYet、止めている間も読み、終わって読み切ったら止まる。直らない断りでも止まる', async () => {
  const ev = (seq: number, kind: string) => ({ seq, at: 'x', runId: 'r', kind })
  const h = watchHarness([
    { ok: true, data: { events: [ev(1, 'run_started'), ev(2, 'wait_for_reply')], state: 'running', retryAfterMs: 300 } },
    { ok: true, data: { events: [ev(2, 'wait_for_reply'), ev(3, 'run_stopped')], state: 'stopped', retryAfterMs: 300 } },
    { ok: true, data: { events: [ev(4, 'run_resumed'), ev(5, 'run_done')], state: 'ended', retryAfterMs: 300 } },
    { ok: true, data: { events: [], state: 'ended', retryAfterMs: 300 } },
  ])
  const got: Array<{ kind: string; notYet?: boolean }> = []
  h.acb.runs.watch('r', e => got.push(e as { kind: string }))
  for (let i = 0; i < 6; i++) { await h.flush(); const t = h.timers.shift(); if (t) t() }
  assert.deepEqual(got.map(e => e.notYet ? `${e.kind}?` : e.kind), ['run_started', 'wait_for_reply?', 'run_stopped', 'run_resumed', 'run_done'])
  assert.equal(h.calls.length, 4, 'reads on while stopped, stops once ended and read to the last')
  assert.equal((h.calls[1] as { args: { after: number } }).args.after, 2)

  const refused = watchHarness([{ ok: false, error: { code: 'PLUGIN_BRIDGE_REFUSED', message: '' } }])
  refused.acb.runs.watch('r', () => {})
  await refused.flush()
  assert.equal(refused.timers.length, 0, 'a refusal that will not change is not asked again')
  const busy = watchHarness([{ ok: false, error: { code: 'BUSY', message: '' } }])
  busy.acb.runs.watch('r', () => {})
  await busy.flush()
  assert.equal(busy.timers.length, 1, 'a passing trouble is read again')
})

test('答える・送る前の確かめを開く、の押しはアプリの入口で確かめ、送られた先では聞き直さない。始める押しは送られた先が確かめる（本物のアプリとサーバーと同じ）', async () => {
  const { bridge, code, data, waitOf, step } = setup({ app: 3 })
  const start = { recordId: 'deal-000001', step: 'prepare_proposal', requestId: 'req-00000001' }
  assert.equal(code({ id: 1, ...await bridge.serverCall('runs.start', start) }), 'NOT_PRESSED')
  const { runId } = data<{ runId: string }>({ id: 1, ...await bridge.serverCall('runs.start', start, true) })
  await step(600, 3)
  const answer = { runId, waitId: waitOf('ask'), choice: 'two' }
  // From the screen with nobody pressing: stopped before it is sent on.
  assert.equal(code((await bridge.onFrameMessage({ id: 2, op: 'runs.answer', args: answer }))!), 'NOT_PRESSED')
  assert.equal(code((await bridge.onFrameMessage({ id: 3, op: 'ui.confirm', args: { runId, waitId: 'w' } }))!), 'NOT_PRESSED')
  // The app lets a pressed one through and sends it on without the mark, which is the server's ops' alone (bridge-host.ts).
  assert.equal(code({ id: 4, ...await bridge.serverCall('runs.answer', answer) }), 'ok')
})
