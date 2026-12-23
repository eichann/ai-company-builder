// The core app's end of a plugin screen's bridge (plugin-frame.md): the frame is handed one port,
// once; only messages on that port are read; the app's own ops (ui.*) stay in the core screen, the
// others are the server's to answer.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createBridgeHost, type FrameTarget } from './bridge-host'
import { BRIDGE_LOCAL_OPS } from '../../../shared/plugin-bridge-ops'

const REC = 'program_plan-abc123'

function frame() {
  const posts: Array<{ message: unknown; origin: string; ports: MessagePort[] }> = []
  const target: FrameTarget = { postMessage: (message, origin, transfer) => { posts.push({ message, origin, ports: transfer as MessagePort[] }) } }
  return { target, posts }
}

/** The frame's side: send a call on its port and wait for the answer. */
function ask(port: MessagePort, data: unknown): Promise<unknown> {
  return new Promise(resolve => {
    port.onmessage = (event: MessageEvent) => resolve(event.data)
    port.postMessage(data)
  })
}

test('the port is handed once, with the hello and nothing else', () => {
  const host = createBridgeHost({ call: async () => ({ ok: true, data: null }), open: () => ({ ok: true, data: null }) })
  const f = frame()
  assert.equal(host.handOver(f.target), true)
  assert.equal(host.handOver(f.target), false)
  assert.equal(host.handOver(frame().target), false)
  assert.equal(f.posts.length, 1)
  assert.deepEqual(f.posts[0].message, { type: 'acb-bridge', bridge: 1, appOps: ['ui.open', 'screen.context', 'consult.events', 'documents.read', 'consult.open', 'ui.confirm', 'ui.open_mail', 'documents.make'] })
  assert.equal(f.posts[0].ports.length, 1)
  f.posts[0].ports[0].close()
  host.close()
})

test('a slot\'s frame gets only its place in the hello: the record id, or the chosen company path (A6)', () => {
  for (const context of [{ slot: 'record_section' as const, recordId: REC }, { slot: 'file_action' as const, path: '企画/台本.pdf', isFolder: false }]) {
    const host = createBridgeHost({ call: async () => ({ ok: true, data: null }), open: () => ({ ok: true, data: null }), context })
    const f = frame()
    host.handOver(f.target)
    assert.deepEqual(f.posts[0].message, { type: 'acb-bridge', bridge: 1, appOps: ['ui.open', 'screen.context', 'consult.events', 'documents.read', 'consult.open', 'ui.confirm', 'ui.open_mail', 'documents.make'], context })
    f.posts[0].ports[0].close()
    host.close()
  }
})

test('a server op goes to main as it was asked; an op of the app is never sent there; one nobody has is told to the screen\'s place', async () => {
  const calls: Array<[string, unknown]> = []
  const opened: unknown[] = []
  const missing: string[] = []
  const host = createBridgeHost({
    call: async (op, args) => {
      calls.push([op, args])
      return op === 'records.query' ? { ok: true, data: { total: 0 } } : { ok: false, error: { code: 'UNKNOWN_OP', message: 'the server has no such op' } }
    },
    open: target => { opened.push(target); return { ok: true, data: null } },
    onMissing: where => { missing.push(where) },
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  try {
    assert.deepEqual(await ask(port, { id: 1, op: 'records.query', args: { type: 'program_plan' } }), { id: 1, ok: true, data: { total: 0 } })
    // Which ops there are is the server's to say: its answer comes back as it is.
    assert.deepEqual(await ask(port, { id: 2, op: 'approvals.approve', args: {} }), { id: 2, ok: false, error: { code: 'UNKNOWN_OP', message: 'the server has no such op' } })
    assert.deepEqual(missing, ['server'])
    assert.deepEqual(await ask(port, { id: 3, op: 'ui.open', args: { target: 'record', recordId: REC } }), { id: 3, ok: true, data: null })
    const refused = async (id: number, message: object) => (await ask(port, { id, ...message }) as { error: { code: string } }).error.code
    assert.equal(await refused(4, { op: 'ui.somethingNew', args: {} }), 'UNKNOWN_OP')
    assert.deepEqual(missing, ['server', 'app'])
    assert.equal(await refused(5, { op: 'ui.open', args: { target: 'record', recordId: REC, more: 1 } }), 'BAD_REQUEST')

    assert.deepEqual(calls, [['records.query', { type: 'program_plan' }], ['approvals.approve', {}]])
    assert.deepEqual(opened, [{ target: 'record', recordId: REC }])
  } finally {
    // An open port would keep the test file running after a failure.
    port.close()
    host.close()
  }
})

test('screen.context stays in the app: kept as read, answered { accepted: true } without asking anyone; never sent to main', async () => {
  const sent: string[] = []
  const kept: unknown[] = []
  const host = createBridgeHost({
    call: async op => { sent.push(op); return { ok: true, data: null } },
    open: () => ({ ok: true, data: null }),
    screenContext: c => { kept.push(c) },
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  try {
    assert.deepEqual(await ask(port, { id: 1, op: 'screen.context', args: { recordId: REC, fields: ['title'] } }), { id: 1, ok: true, data: { accepted: true } })
    assert.deepEqual(kept, [{ recordId: REC, fields: ['title'], selected: [] }])
    assert.equal(((await ask(port, { id: 2, op: 'screen.context', args: { recordId: REC, values: { title: 'x' } } })) as { error: { code: string } }).error.code, 'BAD_REQUEST')
    assert.equal(kept.length, 1)
    assert.deepEqual(sent, [])
  } finally {
    port.close()
    host.close()
  }
  // A screen with no consultation beside it (no keeper): the op is not there, quietly (it is a hint, nothing broke).
  const missing: string[] = []
  const sentBare: string[] = []
  const bare = createBridgeHost({ call: async op => { sentBare.push(op); return { ok: true, data: null } }, open: () => ({ ok: true, data: null }), onMissing: w => { missing.push(w) } })
  const g = frame()
  bare.handOver(g.target)
  try {
    assert.equal(((await ask(g.posts[0].ports[0], { id: 3, op: 'screen.context', args: {} })) as { error: { code: string } }).error.code, 'UNKNOWN_OP')
    assert.deepEqual(sentBare, [])
    assert.deepEqual(missing, [])
  } finally {
    g.posts[0].ports[0].close()
    bare.close()
  }
})

test('an app op this app does not have (ui.later) is refused as unknown and never reaches main — unless the kit\'s demo page hands its stand-in, which the hello then lists', async () => {
  const calls: string[] = []
  const deps = { call: async (op: string) => { calls.push(op); return { ok: true as const, data: null } }, open: () => ({ ok: true as const, data: null }) }
  const plain = createBridgeHost(deps)
  const f = frame()
  plain.handOver(f.target)
  const refused = await ask(f.posts[0].ports[0], { id: 1, op: 'ui.later', args: { runId: 'run-0001', waitId: 'wait-0001' } }) as { ok: boolean; error?: { code: string } }
  assert.equal(refused.error?.code, 'UNKNOWN_OP')
  assert.deepEqual(calls, [])
  f.posts[0].ports[0].close()
  plain.close()

  const stood: string[] = []
  const demo = createBridgeHost({ ...deps, demoStandIns: { names: ['ui.later', 'screen.context'], call: async (op: string) => { stood.push(op); return { ok: true, data: { opened: true } } } }, screenContext: () => {} })
  const g = frame()
  demo.handOver(g.target)
  // The hello says the app has the stand-in's op, as an app that had it would (the screen asks appOps first).
  assert.deepEqual((g.posts[0].message as { appOps: string[] }).appOps, [...BRIDGE_LOCAL_OPS, 'ui.later'])  // the app's own ops first, then the stand-in's
  assert.deepEqual(await ask(g.posts[0].ports[0], { id: 2, op: 'ui.later', args: {} }), { id: 2, ok: true, data: { opened: true } })
  // An op this app answers itself is the app's, never the stand-in's: once the app says it can, it is the real one.
  assert.deepEqual(await ask(g.posts[0].ports[0], { id: 3, op: 'screen.context', args: {} }), { id: 3, ok: true, data: { accepted: true } })
  // Only the names it was handed: anything else is read as before.
  const other = await ask(g.posts[0].ports[0], { id: 4, op: 'ui.someday', args: {} }) as { ok: boolean; error?: { code: string } }
  assert.equal(other.error?.code, 'UNKNOWN_OP')
  assert.deepEqual(stood, ['ui.later'])
  assert.deepEqual(calls, [])
  g.posts[0].ports[0].close()
  demo.close()
})

test('ui.open_mail stays in the app: opens ACB\'s own window for a mail id only, answers the same whatever it found, sends nothing to main', async () => {
  const sent: string[] = []
  const opened: unknown[] = []
  const host = createBridgeHost({
    call: async op => { sent.push(op); return { ok: true, data: null } },
    open: () => { throw new Error('not ui.open') },
    openMail: t => { opened.push(t) },
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  const MAIL = 'outbound_message-abc123'
  try {
    assert.deepEqual(await ask(port, { id: 1, op: 'ui.open_mail', args: { recordId: MAIL } }), { id: 1, ok: true, data: null })
    assert.deepEqual(opened, [{ recordId: MAIL }])
    // Not a mail's id, an id with more beside it, or no id: refused before anything opens.
    for (const [id, args] of [[2, { recordId: REC }], [3, { recordId: MAIL, send: true }], [4, {}], [5, { recordId: 'outbound_message-' }]] as const) {
      assert.equal(((await ask(port, { id, op: 'ui.open_mail', args })) as { error: { code: string } }).error.code, 'BAD_REQUEST', JSON.stringify(args))
    }
    assert.equal(opened.length, 1)
    assert.deepEqual(sent, [])
  } finally {
    port.close()
    host.close()
  }
  // A screen where the window cannot be opened: the op is not there.
  const bare = createBridgeHost({ call: async () => ({ ok: true, data: null }), open: () => ({ ok: true, data: null }) })
  const g = frame()
  bare.handOver(g.target)
  try {
    assert.equal(((await ask(g.posts[0].ports[0], { id: 6, op: 'ui.open_mail', args: { recordId: MAIL } })) as { error: { code: string } }).error.code, 'UNKNOWN_OP')
  } finally {
    g.posts[0].ports[0].close()
    bare.close()
  }
})

test('consult.events stays in the app: the frame\'s own marks after `after`, with when to ask again; never sent to main', async () => {
  const sent: string[] = []
  const asked: number[] = []
  const host = createBridgeHost({
    call: async op => { sent.push(op); return { ok: true, data: null } },
    open: () => ({ ok: true, data: null }),
    consultEvents: after => { asked.push(after); return [{ seq: after + 1 }] },
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  try {
    assert.deepEqual(await ask(port, { id: 1, op: 'consult.events', args: { after: 3, version: 2 } }), { id: 1, ok: true, data: { events: [{ seq: 4 }], retryAfterMs: 2000 } })
    assert.equal(((await ask(port, { id: 2, op: 'consult.events', args: { after: -1, version: 2 } })) as { error: { code: string } }).error.code, 'BAD_REQUEST')
    assert.deepEqual([sent, asked], [[], [3]])
  } finally {
    port.close()
    host.close()
  }
})

test('a screen that reads four things of each of its records gets every answer (12/23: the calls past eight were refused); far too many are told so in words', async () => {
  const open: Array<() => void> = []
  const host = createBridgeHost({
    call: (op, args) => (op === 'records.act' ? Promise.resolve({ ok: true, data: 'acted' }) : new Promise(r => { open.push(() => { r({ ok: true, data: args }) }) })),
    open: () => ({ ok: true, data: null }),
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  const got: Array<{ id: number; ok: boolean; error?: { code: string; message: string } }> = []
  port.onmessage = (event: MessageEvent) => { got.push(event.data) }
  const until = async (n: number) => { for (let i = 0; got.length < n && i < 200; i++) { open.splice(0).forEach(done => { done() }); await new Promise(r => setTimeout(r, 1)) } }
  try {
    for (let id = 0; id < 16; id++) port.postMessage({ id, op: 'records.trail', args: { recordId: REC } })
    await until(16)
    assert.deepEqual(got.map(a => [a.id, a.ok]), Array.from({ length: 16 }, (_, id) => [id, true]))

    got.length = 0
    for (let id = 0; id < 73; id++) port.postMessage({ id, op: 'records.trail', args: { recordId: REC } })
    port.postMessage({ id: 100, op: 'records.act', args: {} })
    for (let i = 0; got.length < 2 && i < 200; i++) await new Promise(r => setTimeout(r, 1))
    // With every read still open: the one too many is told so, the press is answered.
    assert.deepEqual(got.map(a => [a.id, a.error?.code ?? a.ok, a.error?.message]), [[72, 'BUSY', '少し待ってから、もう一度お試しください。'], [100, true, undefined]])
  } finally {
    port.close()
    host.close()
  }
})

test('［外で開く］ asks whether it was pressed as the call arrives: a press while it waits opens nothing, a press before it still does', async () => {
  let pressed = false
  const opened: string[] = []
  const acts: Array<() => void> = []
  const host = createBridgeHost({
    call: () => new Promise(r => { acts.push(() => { r({ ok: true, data: null }) }) }),
    open: () => ({ ok: true, data: null }),
    pressed: () => pressed,
    openOutside: { open: async id => { opened.push(id); return { ok: true, data: null } } },
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  const got: Array<{ id: number; ok: boolean; error?: { code: string } }> = []
  port.onmessage = (event: MessageEvent) => { got.push(event.data) }
  const until = async (done: () => boolean) => { for (let i = 0; !done() && i < 200; i++) await new Promise(r => setTimeout(r, 1)) }
  const outside = (id: number) => { port.postMessage({ id, op: 'ui.open', args: { target: 'outside', recordId: REC } }) }
  try {
    // Every place for a press is taken, so an accepted ［外で開く］ waits.
    for (let id = 0; id < 8; id++) port.postMessage({ id, op: 'records.act', args: {} })
    await until(() => acts.length === 8)
    outside(20)
    await until(() => got.length === 1)
    assert.deepEqual([got[0].id, got[0].error?.code], [20, 'NOT_PRESSED'])
    pressed = true
    outside(21)
    port.postMessage({ id: 22, op: 'consult.events', args: { after: 0, version: 2 } })
    await until(() => got.length === 2)
    pressed = false
    acts.forEach(done => { done() })
    await until(() => got.some(a => a.id === 21))
    assert.deepEqual([got.find(a => a.id === 21)?.ok, opened], [true, [REC]])
  } finally {
    port.close()
    host.close()
  }
})

test('documents.make: only on a press, only a record and a document\'s name, and never the server\'s own op from a screen', async () => {
  let pressed = false
  const asked: unknown[] = []
  const sent: string[] = []
  const host = createBridgeHost({
    call: async op => { sent.push(op); return { ok: true, data: null } },
    open: () => ({ ok: true, data: null }),
    pressed: () => pressed,
    makeDocument: args => { asked.push(args); return { ok: true, data: { name: '見積書.html' } } },
  })
  const f = frame()
  host.handOver(f.target)
  const port = f.posts[0].ports[0]
  const code = (r: unknown) => (r as { error?: { code: string } }).error?.code
  try {
    const args = { recordId: REC, document: 'quote' }
    assert.equal(code(await ask(port, { id: 1, op: 'documents.make', args })), 'NOT_PRESSED')
    pressed = true
    assert.deepEqual(await ask(port, { id: 2, op: 'documents.make', args }), { id: 2, ok: true, data: { name: '見積書.html' } })
    for (const [i, bad] of [{ ...args, total: 1 }, { ...args, html: '<p>' }, { recordId: 'x', document: 'quote' }, { recordId: REC }].entries())
      assert.equal(code(await ask(port, { id: 10 + i, op: 'documents.make', args: bad })), 'BAD_REQUEST', JSON.stringify(bad))
    assert.equal(code(await ask(port, { id: 20, op: 'compute.document', args })), 'UNKNOWN_OP')
    assert.deepEqual([asked, sent], [[args], []])
  } finally {
    port.close()
    host.close()
  }
})

/** A host for a screen of `pressFirst`, the person's press as `press` says, and what reached main (op and its mark). */
function pressHost(opts: { pressFirst: boolean; press: () => boolean; call?: (op: string) => Promise<{ ok: true; data: null }> }) {
  const sent: Array<[string, boolean]> = []
  const opened: unknown[] = []
  const host = createBridgeHost({
    pressFirst: opts.pressFirst,
    pressed: opts.press,
    call: async (op, _args, pressed) => { sent.push([op, pressed]); return opts.call ? opts.call(op) : { ok: true, data: null } },
    open: target => { opened.push(target); return { ok: true, data: null } },
    openMail: () => { opened.push('mail') },
  })
  const f = frame()
  host.handOver(f.target)
  return { host, port: f.posts[0].ports[0], sent, opened }
}

test('ui.app 3 on: a call that arrives with the person\'s press is marked for main and the server; one without is sent unmarked', async () => {
  let pressed = false
  const h = pressHost({ pressFirst: true, press: () => pressed })
  try {
    await ask(h.port, { id: 1, op: 'records.act', args: {} })
    pressed = true
    await ask(h.port, { id: 2, op: 'records.act', args: {} })
    await ask(h.port, { id: 3, op: 'runs.start', args: { recordId: REC, step: 'draft', requestId: 'req-00000001' } })
    // A read right after the press carries no mark: a server from before the mark would refuse the field.
    await ask(h.port, { id: 5, op: 'records.query', args: { type: 'deal' } })
    // The screen cannot say it was pressed: such a message is refused and goes nowhere.
    pressed = false
    assert.equal((await ask(h.port, { id: 4, op: 'records.act', args: {}, pressed: true }) as { error: { code: string } }).error.code, 'BAD_REQUEST')
    assert.deepEqual(h.sent, [['records.act', false], ['records.act', true], ['runs.start', true], ['records.query', false]])
  } finally {
    h.port.close()
    h.host.close()
  }
})

test('before ui.app 3 nothing is marked and the app\'s own ops go as they did: a released screen keeps working', async () => {
  const h = pressHost({ pressFirst: false, press: () => true })
  try {
    await ask(h.port, { id: 1, op: 'records.act', args: {} })
    assert.deepEqual(await ask(h.port, { id: 2, op: 'ui.open', args: { target: 'record', recordId: REC } }), { id: 2, ok: true, data: null })
    assert.deepEqual(h.sent, [['records.act', false]])
    assert.deepEqual(h.opened, [{ target: 'record', recordId: REC }])
  } finally {
    h.port.close()
    h.host.close()
  }
})

test('ui.app 3 on: the app\'s ops that change something or take the person somewhere need their press; reading and stopping never do', async () => {
  let pressed = false
  const h = pressHost({ pressFirst: true, press: () => pressed })
  const code = async (id: number, op: string, args: unknown) => {
    const a = await ask(h.port, { id, op, args }) as { ok: boolean; error?: { code: string; message: string } }
    return a.ok ? 'ok' : a.error!.code
  }
  const RUN = 'run-00000001'
  const MAIL = 'outbound_message-abc123'
  try {
    assert.equal(await code(1, 'ui.open', { target: 'record', recordId: REC }), 'NOT_PRESSED')
    assert.equal(await code(2, 'ui.open_mail', { recordId: MAIL }), 'NOT_PRESSED')
    assert.equal(await code(3, 'ui.confirm', { runId: RUN, waitId: 'w1' }), 'NOT_PRESSED')
    assert.equal(await code(4, 'runs.answer', { runId: RUN, waitId: 'w1', choice: 'a' }), 'NOT_PRESSED')
    assert.equal(await code(5, 'runs.open', { runId: RUN }), 'NOT_PRESSED')
    assert.deepEqual([h.sent, h.opened], [[], []])
    // Stopping always goes through, and reading needs no press.
    assert.equal(await code(6, 'runs.stop', { runId: RUN }), 'ok')
    assert.equal(await code(7, 'runs.list', { recordId: REC }), 'ok')
    assert.deepEqual(h.sent, [['runs.stop', false], ['runs.list', false]])
    // With the press, each goes.
    pressed = true
    assert.equal(await code(8, 'ui.open', { target: 'record', recordId: REC }), 'ok')
    assert.equal(await code(9, 'runs.answer', { runId: RUN, waitId: 'w1', choice: 'a' }), 'ok')
    // Answered by the app itself (held back above without a press): no mark goes on.
    assert.deepEqual(h.sent.at(-1), ['runs.answer', false])
    const refused = await ask(h.port, { id: 10, op: 'ui.open_mail', args: { recordId: MAIL } })
    assert.equal((refused as { ok: boolean }).ok, true)
  } finally {
    h.port.close()
    h.host.close()
  }
})

test('the press is asked as a call arrives: a call queued behind others keeps it, a press while it waited does not count', async () => {
  // What the person's press is at each arrival, in order: the 8 reads, then the change pressed, then one not.
  const presses = [...Array(8).fill(false), true, false]
  const acts: Array<() => void> = []
  const h = pressHost({ pressFirst: true, press: () => presses.shift() ?? true, call: () => new Promise(r => { acts.push(() => { r({ ok: true, data: null }) }) }) })
  const got: Array<{ id: number }> = []
  h.port.onmessage = (event: MessageEvent) => { got.push(event.data) }
  const until = async (done: () => boolean) => { for (let i = 0; !done() && i < 200; i++) await new Promise(r => setTimeout(r, 1)) }
  try {
    // Every place is taken: the next ones wait their turn.
    for (let id = 0; id < 8; id++) h.port.postMessage({ id, op: 'records.query', args: {} })
    await until(() => acts.length === 8)
    h.port.postMessage({ id: 20, op: 'records.act', args: {} })
    h.port.postMessage({ id: 21, op: 'records.act', args: {} })
    await until(() => presses.length === 0)
    // Pressed now (`?? true`), while both wait: it is not theirs.
    acts.splice(0).forEach(done => { done() })
    await until(() => h.sent.length === 10)
    acts.splice(0).forEach(done => { done() })
    assert.deepEqual(h.sent.slice(8), [['records.act', true], ['records.act', false]])
  } finally {
    h.port.close()
    h.host.close()
  }
})
