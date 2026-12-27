/**
 * The gate on a site's page while the AI works in it (the window's one DevTools connection): what a page sends waits for a
 * decision, a held write's own original can no longer leave once it is parked, and a connection that goes says whether one
 * may have. The shell's real code over a stand-in for Electron, so it runs in a pull request; what Chromium does with a
 * parked request is the real Electron's to show (browser-write-detach-electron.test.ts, macOS).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { withoutComments } from '../../shared/testing/module-imports'
import { engine, opened, until } from './browser-window-fake/window'
import type { GatedPage } from '../electron/browser-window-gate'
import { BROWSER_PRINT_SIGN } from '../shared/browser-browse-script'
import type { BrowserAiGate } from '../electron/browser-window'
import type { BrowserWorkHooks, HeldPageWrite, HeldPageWriteAnswer } from '../shared/browser-frame-writes'
import { BROWSER_RECORDING_BINDING, BROWSER_RECORDING_WORLD, type BrowserRecordingObservation } from '../shared/browser-recorder'

// After the stand-in for Electron is there (browser-window-fake/window).
const { createPageDebugger } = await import('../electron/browser-window-gate')

const SAVE = { url: 'https://op.test/save', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF': 'c', Cookie: 'sid=1', 'Sec-Fetch-Mode': 'cors' }, postData: '{"title":"a"}' }
const STEPS = { ready: async () => true, beforeSend: () => true }
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms))
let nextId = 0

type Window = Awaited<ReturnType<typeof opened>>
/** The page sends `request`; what the gate told Chromium to do with it, in order. */
async function sends(w: Window, request: Record<string, unknown>, more: Record<string, unknown> = {}, id = `r${++nextId}`) {
  const dbg = w.contents.debugger
  dbg.tells('Fetch.requestPaused', { requestId: id, request: { headers: {}, ...request }, resourceType: 'XHR', ...more })
  await tick()
  return dbg.sent.filter(c => c.params.requestId === id)
}
/** The parked write's failure, paused again: Chromium answers the parking with it. */
const comesBack = (w: Window, id: string) => { w.contents.debugger.tells('Fetch.requestPaused', { requestId: id, request: {}, responseErrorReason: 'UnsafePort' }) }

async function gated(gate: BrowserAiGate) {
  const w = await opened()
  await w.window.setMode('ai', gate)
  return w
}
/** A write run on the window: what it was handed, and what it was told when the connection went. */
async function working(hold: (held: HeldPageWrite) => Promise<HeldPageWriteAnswer>, more: Partial<BrowserWorkHooks> = {}, stopped = () => false) {
  const w = await opened()
  const gone: boolean[] = []
  assert.equal(await w.window.browse.enter(stopped, { holdWrite: hold, neverRead: () => false, detached: may => { gone.push(may) }, ...more }), true)
  return { ...w, gone }
}

void test('a write of the page waits for a yes: without a step, a no, a decider that fails, a stopped AI, another host or a method override, it is failed; a read goes on', async () => {
  const cases: Array<[Partial<BrowserAiGate>, Record<string, unknown>, string]> = [
    [{}, SAVE, 'Fetch.failRequest'],
    [{ decide: () => true }, SAVE, 'Fetch.continueRequest'],
    [{ decide: () => false }, SAVE, 'Fetch.failRequest'],
    [{ decide: () => { throw new Error('no') } }, SAVE, 'Fetch.failRequest'],
    [{ decide: () => true, stopped: () => true }, SAVE, 'Fetch.failRequest'],
    [{ decide: () => true }, { ...SAVE, url: 'https://evil.test/save' }, 'Fetch.failRequest'],
    [{ decide: () => true }, { ...SAVE, headers: { 'X-HTTP-Method-Override': 'DELETE' } }, 'Fetch.failRequest'],
    [{}, { url: 'https://op.test/list', method: 'GET' }, 'Fetch.continueRequest'],
    [{ decideRead: () => false }, { url: 'https://op.test/list', method: 'GET' }, 'Fetch.failRequest'],
  ]
  for (const [gate, request, told] of cases) {
    const w = await gated({ stopped: () => false, ...gate })
    assert.deepEqual((await sends(w, request)).map(c => c.method), [told], JSON.stringify([Object.keys(gate), request]))
    w.window.close()
  }
})

void test('a write run\'s page: its write is parked at an address that never connects before anything is awaited, handed over whole, sent once as the page made it, and answered with the site\'s answer without its cookies', async () => {
  const held: HeldPageWrite[] = []
  const out: Array<{ url: string; method: string; headers: Record<string, string> }> = []
  engine.network.answers = r => { out.push({ url: r.url, method: r.method, headers: r.headers }); return { status: 303, headers: { Location: '/done', 'Set-Cookie': 'sid=2', 'content-type': 'text/plain' }, body: 'ok' } }
  const w = await working(async h => {
    held.push(h)
    assert.deepEqual(await h.send(STEPS, new Uint8Array([1])), { sent: false, stage: 'prepare' }, 'nothing goes in place of what the page made')
    const o = await h.send(STEPS)
    assert.ok(o.sent && o.answer)
    return { kind: 'fulfill', status: o.answer.status, headers: [...o.answer.headers ?? [], ['Set-Cookie', 'x=1']], body: o.answer.bytes ?? new Uint8Array() }
  })
  const first = await sends(w, SAVE, {}, 'w1')
  assert.deepEqual(first.map(c => [c.method, c.params.url, c.params.interceptResponse]), [['Fetch.continueRequest', 'https://acb-parked-write.invalid:1/', true]])
  assert.deepEqual([held.length, out.length], [0, 0], 'nothing is decided or sent before it is parked')
  comesBack(w, 'w1')
  await until(() => w.contents.debugger.commands.includes('Fetch.fulfillRequest'))
  assert.deepEqual([held[0].method, held[0].url, held[0].contentType, held[0].body], ['POST', SAVE.url, 'application/json', { kind: 'text', text: SAVE.postData }])
  // Its own headers go along; the login is the session's to add, and what belongs to the connection stays behind.
  assert.deepEqual(out, [{ url: SAVE.url, method: 'POST', headers: { 'content-type': 'application/json', 'X-CSRF': 'c' } }])
  const answer = w.contents.debugger.sent.find(c => c.method === 'Fetch.fulfillRequest')!.params
  assert.equal(answer.responseCode, 303)
  assert.deepEqual(answer.responseHeaders, [{ name: 'Location', value: 'https://op.test/done' }, { name: 'content-type', value: 'text/plain' }])
  assert.equal(w.contents.debugger.sent.some(c => c.method === 'Fetch.continueRequest' && c.params.requestId === 'w1' && !c.params.url), false, 'the original never goes on')
  w.window.close()
})

void test('the connection goes: a parked write cannot have left, one whose parking was not answered or was refused may have, and the run hears which; nothing of it is sent after that', async () => {
  let handed = 0
  const parked = await working(async h => { handed++; return new Promise(() => { void h }) })
  await sends(parked, SAVE)
  parked.contents.debugger.goes()
  assert.deepEqual(parked.gone, [false])
  assert.equal(handed, 0)

  const early = await working(async () => ({ kind: 'fail' }))
  early.contents.debugger.answers = method => (method === 'Fetch.continueRequest' ? new Promise(() => {}) : {})
  await sends(early, SAVE)
  early.contents.debugger.goes()
  assert.deepEqual(early.gone, [true])

  const refused = await working(async () => ({ kind: 'fail' }))
  refused.contents.debugger.answers = method => { throw new Error(method.startsWith('Fetch.') ? 'Invalid InterceptionId.' : 'gone') }
  assert.deepEqual((await sends(refused, SAVE)).map(c => c.method), ['Fetch.continueRequest', 'Fetch.failRequest'])
  refused.contents.debugger.goes()
  assert.deepEqual(refused.gone, [true])

  // Refused for another reason than that there is no such request, the connection alive: what became of it is not known,
  // failed here or not.
  for (const refuses of [['Fetch.continueRequest', 'Fetch.failRequest'], ['Fetch.continueRequest']]) {
    const other = await working(async () => ({ kind: 'fail' }))
    other.contents.debugger.answers = method => { if (refuses.includes(method)) throw new Error('Internal error'); return {} }
    await sends(other, SAVE)
    other.contents.debugger.goes()
    assert.deepEqual(other.gone, [true], String(refuses))
  }

  // Never answered any more: not known either.
  const silent = await working(async () => ({ kind: 'fail' }))
  silent.contents.debugger.answers = method => { if (method.startsWith('Fetch.')) throw new Error('Invalid InterceptionId.'); return new Promise(() => {}) }
  await sends(silent, SAVE)
  silent.contents.debugger.goes()
  assert.deepEqual(silent.gone, [true])

  // The page gave it up while the connection lives: nothing can have left, now or when the window goes.
  for (const refuses of [['Fetch.continueRequest', 'Fetch.failRequest'], ['Fetch.continueRequest']]) {
    const lives = await working(async () => ({ kind: 'fail' }))
    lives.contents.debugger.answers = method => { if (refuses.includes(method)) throw new Error('Invalid InterceptionId.'); return {} }
    await sends(lives, SAVE)
    lives.contents.debugger.goes()
    assert.deepEqual(lives.gone, [], String(refuses))
  }

  // Held, its answer still open: the copy can no longer be sent.
  let send: HeldPageWrite['send'] | null = null
  const out: string[] = []
  engine.network.answers = r => { out.push(r.url); return { status: 200, headers: {}, body: '' } }
  const held = await working(h => { send = h.send; return new Promise(() => {}) })
  await sends(held, SAVE, {}, 'h1')
  comesBack(held, 'h1')
  await until(() => send !== null)
  held.contents.debugger.goes()
  assert.deepEqual(held.gone, [false])
  // It ends without having been let out by the session's own rule.
  const hook = async () => engine.sessions.get(`${held.partition}-write`)!.hooks.onBeforeRequest
  engine.network.answers = r => { r.session.hooks.onBeforeRequest({ method: r.method, url: r.url }, a => { if (!a.cancel) out.push(r.url) }); return { status: 200, headers: {}, body: '' } }
  await send!(STEPS)
  assert.ok(await hook())
  assert.deepEqual(out, [])
  for (const w of [parked, early, refused, held]) w.window.close()
})

void test('the gate lets the page go only after what it holds was failed; a write parked for an earlier run is never decided by a later one', async () => {
  const w = await working(() => new Promise(() => {}))
  await sends(w, SAVE, {}, 'a1')
  comesBack(w, 'a1')
  await tick()
  await sends(w, SAVE, {}, 'a2')
  const before = w.contents.debugger.sent.length
  await w.window.setMode('human')
  const told = w.contents.debugger.sent.slice(before).map(c => `${c.method} ${String(c.params.requestId ?? '')}`.trim())
  assert.deepEqual(told, ['Fetch.failRequest a1', 'Fetch.disable'])
  assert.equal(w.contents.debugger.attached, false)

  let late = 0
  const x = await working(async () => { late++; return { kind: 'fail' } })
  await sends(x, SAVE, {}, 'b1')
  await x.window.setMode('ai', { stopped: () => false, decide: () => false })
  comesBack(x, 'b1')
  await tick()
  assert.equal(late, 0)
  assert.equal(x.contents.debugger.sent.at(-1)!.method, 'Fetch.failRequest')
  w.window.close(); x.window.close()
})

void test('a write that cannot be read whole, one of a stopped AI and one carrying a file without the run\'s own copy are not sent', async () => {
  const out: string[] = []
  engine.network.answers = r => { out.push(r.url); return { status: 200, headers: {}, body: '' } }
  const kinds: string[] = []
  const results: unknown[] = []
  let stop = false
  const w = await working(async h => { kinds.push(h.body.kind); if (h.body.kind === 'parts') results.push(await h.send(STEPS)); return { kind: 'fail' } }, {}, () => stop)
  const text = (s: string) => ({ bytes: Buffer.from(s).toString('base64') })
  const hold = async (request: Record<string, unknown>) => { const id = `f${++nextId}`; await sends(w, request, {}, id); comesBack(w, id); await tick() }
  await hold({ ...SAVE, postData: undefined, hasPostData: true })
  await hold({ ...SAVE, postData: 'x'.repeat(1024 * 1024 + 1) })
  await hold({ ...SAVE, postData: undefined, postDataEntries: [text('a'), {}] })
  await hold({ ...SAVE, headers: { 'content-type': 'multipart/form-data; boundary=b' }, postData: undefined, postDataEntries: [text('--b'), {}, text('--b--')] })
  assert.deepEqual(kinds, ['unreadable', 'unreadable', 'unreadable', 'parts'])
  assert.deepEqual(results, [{ sent: false, stage: 'prepare' }])
  stop = true
  await hold(SAVE)
  assert.equal(kinds.length, 4, 'a stopped AI\'s write is handed to nobody')
  assert.deepEqual(out, [])
  w.window.close()
})

void test('a run under test has no way to send what it holds', async () => {
  const out: string[] = []
  engine.network.answers = r => { out.push(r.url); return { status: 200, headers: {}, body: '' } }
  let got: unknown = null
  const w = await working(async h => { got = await h.send(STEPS); return { kind: 'fail' } }, { trial: true })
  await sends(w, SAVE, {}, 't1')
  comesBack(w, 't1')
  await until(() => got !== null)
  assert.deepEqual([got, out], [{ sent: false, stage: 'prepare' }, []])
  w.window.close()
})

void test('while the AI works the page\'s questions are answered without a box, a file is never chosen and nothing is printed; the person gets the box as ever once they turn to the window', async () => {
  const w = await opened()
  const asks = (type: string, message: string) => { w.contents.debugger.tells('Page.javascriptDialogOpening', { type, message }) }
  const answers = () => w.contents.debugger.sent.filter(c => c.method === 'Page.handleJavaScriptDialog').map(c => c.params.accept)
  assert.equal(await w.window.browse.enter(() => false), true)
  for (const type of ['alert', 'confirm', 'prompt', 'beforeunload']) asks(type, 'よいですか？')
  asks('alert', BROWSER_PRINT_SIGN)
  await tick()
  assert.deepEqual(answers(), [false, false, false, true, false])
  assert.deepEqual(w.contents.debugger.sent.find(c => c.method === 'Page.setInterceptFileChooserDialog')?.params, { enabled: true })
  w.contents.debugger.tells('Page.fileChooserOpened', {})
  const box = () => { w.contents.emit('-run-dialog', { messageText: 'よいですか？' }, () => {}); return w.contents.boxes }
  assert.equal(box(), 0, 'no box while the gate answers')
  await w.window.browse.leave()
  assert.equal(box(), 0, 'given back behind their work: none before they turn to the window')
  w.win.emit('focus')
  assert.equal(box(), 1)
  w.window.close()
  assert.match(w.log.join('\n'), /\(file-chooser\)/)
  assert.match(w.log.join('\n'), /\(print\)/)
})

void test('the window given back while its connections could not be switched: the page there may still ask the person before it goes', async () => {
  const w = await opened()
  assert.equal(await w.window.browse.enter(() => false), true)
  await w.window.browse.act({ do: 'go', path: '/a' }, new AbortController().signal)
  const kept = () => { let prevented = false; w.contents.emit('will-prevent-unload', { preventDefault: () => { prevented = true } }); return !prevented }
  assert.equal(kept(), false, 'never while the AI has it')
  const { setProxy } = w.ses
  w.contents.on('did-navigate', () => { w.ses.setProxy = async () => { throw new Error('no switch') } })
  await assert.rejects(w.window.browse.leave(), /no switch/)
  w.ses.setProxy = setProxy
  assert.equal(kept(), true)
  w.window.close()
})

void test('one holder at a time: no recording while the AI has the window, no AI while it records; a recording only observes, and ends with its window or before a sign-in page', async () => {
  const seen: BrowserRecordingObservation[] = []
  const ended: string[] = []
  const observer = { observe: (o: BrowserRecordingObservation) => { seen.push(o) }, ended: (why: string) => { ended.push(why) } }
  const w = await opened()
  await w.window.setMode('ai', { stopped: () => false })
  assert.equal(await w.window.record.start(observer), false)
  await w.window.setMode('human')
  assert.equal(await w.window.record.start(observer), true)
  assert.equal(await w.window.browse.enter(() => false), false)
  await w.window.setMode('ai', { stopped: () => false })
  assert.equal(await w.window.run.enterAi({ stopped: () => false, pageRead: () => true, sessionRequest: () => ({ allow: true }) }), false)
  const dbg = w.contents.debugger
  const since = dbg.sent.slice(dbg.commands.lastIndexOf('Runtime.enable')).map(c => c.method)
  assert.equal(since.some(m => m.startsWith('Fetch.') || m.startsWith('Input.')), false, String(since))
  // Only what its own script says, from its own world.
  dbg.tells('Runtime.executionContextCreated', { context: { id: 1, name: BROWSER_RECORDING_WORLD } })
  dbg.tells('Runtime.executionContextCreated', { context: { id: 2, name: '' } })
  dbg.tells('Runtime.bindingCalled', { name: BROWSER_RECORDING_BINDING, executionContextId: 2, payload: 'the page\'s' })
  dbg.tells('Runtime.bindingCalled', { name: BROWSER_RECORDING_BINDING, executionContextId: 1, payload: 'own' })
  assert.deepEqual(seen.filter(o => o.kind === 'action'), [{ kind: 'action', payload: 'own' }])
  dbg.tells('Network.requestWillBeSent', { requestId: '1', request: { url: 'https://idp.test/login', method: 'POST', postData: 'password=x' } })
  assert.deepEqual(ended, ['sign-in'])
  assert.equal(JSON.stringify(seen).includes('password'), false)
  assert.equal(dbg.attached, false)
  assert.equal(await w.window.record.start(observer), true)
  w.window.close()
  assert.deepEqual(ended, ['sign-in', 'closed'])
})

void test('only the gate speaks to a page\'s DevTools connection: whoever else needs it asks the gate, which answers only while the AI has the page', () => {
  const dir = new URL('../electron/', import.meta.url)
  const speaking = fs.readdirSync(dir).filter(f => /^browser-.*\.ts$/.test(f)).filter(f => /\bsendCommand\b|\bisAttached\b/.test(withoutComments(fs.readFileSync(new URL(f, dir), 'utf8'), f)))
  assert.deepEqual(speaking, ['browser-window-gate.ts'])
})

/** The gate by itself on a page, without the window around it. */
function alone(options: Parameters<typeof createPageDebugger>[3] = {}) {
  const page = new engine.FakeContents(engine.session.fromPartition('gate alone'))
  const state = { site: { host: 'op.test', level: 'all', assetHosts: [] }, mode: 'human', aiGateReady: false, signIns: [], hold: null } as unknown as Parameters<typeof createPageDebugger>[1]
  return { page, state, gate: createPageDebugger(page as unknown as GatedPage, state, () => {}, options) }
}

void test('a command of the operator\'s reaches the page only while the gate holds it for the AI', async () => {
  const { page, gate } = alone({ alive: true })
  const may = () => gate.command('Input.insertText', { text: 'a' })
  assert.equal(await may(), false, 'the person has it')
  assert.equal(await gate.record.start({ observe() {}, ended() {} }), true)
  assert.equal(await may(), false, 'a recording has it')
  await gate.record.stop()
  await gate.setMode('ai', { stopped: () => false })
  assert.equal(await may(), true)
  page.debugger.goes()
  assert.equal(await may(), false, 'the connection is gone')
  assert.equal(page.debugger.commands.filter(c => c === 'Input.insertText').length, 1)
})

void test('the gate goes on with the window\'s first page, not before it, and not at all if the person has the window back by then', async () => {
  const { page, state, gate } = alone()
  await gate.setMode('ai', { stopped: () => false })
  assert.deepEqual([page.debugger.attached, state.aiGateReady], [false, false])
  await page.loadURL('https://op.test/')
  await until(() => state.aiGateReady)
  assert.deepEqual(page.debugger.commands, ['Fetch.enable'])
  const back = gate.setMode('human')
  assert.equal(state.aiGateReady, false, 'not on any more from the moment the person has it, whatever is still being taken off')
  await back

  const early = alone()
  await early.gate.setMode('ai', { stopped: () => false })
  await early.gate.setMode('human')
  await early.page.loadURL('https://op.test/')
  await tick()
  assert.deepEqual([early.page.debugger.attached, early.state.aiGateReady], [false, false])
})

void test('a yes to a page\'s dialog is given to a confirm only', async () => {
  const { page, gate } = alone({ alive: true })
  await gate.setMode('ai', { stopped: () => false, dismissDialogs: true, onDialog: () => true })
  for (const type of ['alert', 'prompt', 'confirm']) page.debugger.tells('Page.javascriptDialogOpening', { type, message: 'よいですか？' })
  await tick()
  assert.deepEqual(page.debugger.sent.filter(c => c.method === 'Page.handleJavaScriptDialog').map(c => c.params.accept), [false, false, true])
})
