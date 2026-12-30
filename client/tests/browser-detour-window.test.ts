/**
 * The observed failure and what bounds its answer (owner decision 2026-12-30): a press of the AI's was about to take the
 * window to another host, which hands out a file. The window stays where it is, the app asks for that address itself and
 * takes the answer only when it is a file. The shell's and the receiver's real code over the stand-in for Electron; what
 * the receiver holds a file to is browser-detour-file.test.ts's.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import type * as Fake from './browser-window-fake/electron'
import { engine, opened, until } from './browser-window-fake/window'
import { createFileReceiver, createReceiveStore } from '../electron/features/browser/receive-file'
import { browserWindowSiteFrom } from '../shared/browser-operation'
import { BROWSER_SNAPSHOT_SCRIPT, BROWSE_CLICKED_SCRIPT, browsePointScript } from '../shared/browser-browse-script'
import type { BrowserWorkHooks } from '../shared/browser-frame-writes'
import type { BrowserFileDoor } from '../shared/browser-receive'

const go = () => new AbortController().signal
const CSV = 'item,left\r\n0012,48\r\n'
const AWAY = 'https://files.example.com/r/1'
const file = { status: 200, headers: { 'content-disposition': 'attachment; filename="r.csv"' }, body: CSV }
const MAIN = { origin: 'https://op.test', parent: null }
type Answers = Record<string, unknown>

const running: Array<{ door: { end(): void } }> = []
test.afterEach(() => { for (const run of running.splice(0)) run.door.end(); engine.elsewhere.length = 0; engine.network.answers = () => ({ status: 200, headers: {}, body: '' }) })

function receiver(now?: () => number) {
  const got: string[] = []
  const from: Array<string | undefined> = []
  const made = createFileReceiver({
    companyId: 'c1', accepts: ['text'], signal: new AbortController().signal, current: () => true, timeLeft: () => 300_000, log: { info: () => {} },
    ...(now ? { now } : {}),
    store: createReceiveStore({ enclosed: { mayHold: () => true, beforeUnenclosed: () => {} }, root: path.join(makeTempDir('acb-detour-'), 'received'), mine: true, free: () => 10 ** 12 }),
    async use(f) { let all = ''; for await (const piece of f.read()) all += piece.toString('utf8'); got.push(all); from.push(f.from); return true },
  })
  running.push(made)
  return { ...made, got, from }
}

/** A reading run at the window; `press`: what the page does when the AI presses its one button. */
async function reading(files: BrowserFileDoor = receiver().door, work?: BrowserWorkHooks, answers?: Answers, spec: Parameters<typeof opened>[0] = {}) {
  const w = await opened(spec)
  let does: (contents: Fake.FakeContents) => void = () => {}
  const script: Record<string, unknown> = {
    [BROWSER_SNAPSHOT_SCRIPT]: { address: 'https://op.test/', elements: [{ ref: 1, role: 'button', name: '出力' }] },
    [browsePointScript(1)]: { ok: true, x: 10, y: 20 },
    [BROWSE_CLICKED_SCRIPT]: { el: { role: 'button', name: '出力' } },
    ...answers,
  }
  w.contents.world = asked => {
    const code = asked.endsWith(BROWSER_SNAPSHOT_SCRIPT) ? BROWSER_SNAPSHOT_SCRIPT : asked
    return code in script ? JSON.stringify(script[code]) : null
  }
  assert.equal(await w.window.browse.enter(() => false, work, files), true)
  await w.window.browse.snapshot()
  w.contents.onInput = type => { if (type === 'mouseUp') does(w.contents) }
  const press = async (then: (contents: Fake.FakeContents) => void) => { does = then; return w.window.browse.act({ do: 'click', ref: 1 }, go()) }
  return { ...w, press }
}
const moves = (url = AWAY, initiator: unknown = MAIN, more: object = {}) => (contents: Fake.FakeContents) => { contents.tells('will-frame-navigate', { url, isMainFrame: true, initiator, ...more }) }
const redirects = (url = AWAY, initiator: unknown = MAIN) => (contents: Fake.FakeContents) => { contents.tells('will-redirect', { url, isMainFrame: true, initiator }) }
const popsUp = (url = AWAY, referrer: unknown = { url: 'https://op.test/' }) => (contents: Fake.FakeContents) => { assert.equal(contents.opens!({ url, referrer }).action, 'deny') }

void test('a press that moves, is redirected or opens a window to another host brings its file, told with the host that answered', async () => {
  for (const [name, then] of [['move', moves()], ['redirect', redirects()], ['new window', popsUp()]] as const) {
    engine.network.answers = () => file
    const r = receiver()
    const w = await reading(r.door)
    let prevented: boolean | undefined
    const done = await w.press(contents => {
      if (name === 'new window') { then(contents); return }
      prevented = contents.tells(name === 'move' ? 'will-frame-navigate' : 'will-redirect', { url: AWAY, isMainFrame: true, initiator: MAIN })
    })
    assert.deepEqual(done.appStopped, name === 'new window' ? ['new-window-not-opened'] : ['move-to-other-site-stopped'], `${name}: told as ever (taken back only once a file came)`)
    if (name !== 'new window') assert.equal(prevented, true, 'the window stays on its site')
    assert.deepEqual(w.contents.loads.filter(u => u.includes('files.example.com')), [], name)
    assert.equal(await r.outcome(), 'file-received', name)
    assert.deepEqual([r.got, r.from], [[CSV], ['files.example.com']], name)
    w.window.close()
  }
})

void test('what is asked is a bare GET through a session of its own that connects to public addresses alone', async () => {
  engine.network.answers = () => file
  const r = receiver()
  const w = await reading(r.door)
  await w.press(moves())
  assert.equal(await r.outcome(), 'file-received')
  const [asked] = engine.elsewhere
  assert.deepEqual(
    [asked.method, asked.url, asked.credentials, asked.redirect, asked.referrerPolicy, asked.cache, asked.headers],
    ['GET', AWAY, 'omit', 'manual', 'no-referrer', 'no-store', {}],
  )
  const away = asked.session
  assert.notEqual(away, w.ses)
  assert.deepEqual(away.jar, [])
  const [proxy] = away.proxies
  const publicOnes = /PROXY (127\.0\.0\.1:\d+)/g
  const theWindows = [...w.ses.proxies.at(-1)!.script.matchAll(publicOnes)].map(m => m[1])
  assert.equal(proxy.bypass, '<-loopback>', 'not even this computer goes round it')
  assert.ok(theWindows.includes(proxy.rules), 'the same way out as the window\'s public parts')
  assert.ok(engine.happened.includes(`${away.name} cleared storage`))
  assert.equal(await new Promise(resolve => { away.permissions.request!(null, 'media', resolve) }), false)
  assert.equal(away.permissions.check!(null, 'media'), false)
  assert.equal((await away.asks({ url: AWAY, method: 'POST' })).cancel, true)
  assert.equal((await away.asks({ url: AWAY, method: 'GET' })).cancel, false)
  w.window.close()
  assert.equal((await away.asks({ url: AWAY, method: 'GET' })).cancel, true, 'nothing once the window is closed')
})

void test('every address it is sent on to passes the same rule before it is asked, five times at most', async () => {
  const sentTo = (to: (n: number) => string, times = 1) => {
    let n = 0
    engine.network.answers = () => (n++ < times ? { status: 302, headers: { location: to(n) }, body: '' } : file)
  }
  const run = async () => {
    engine.elsewhere.length = 0
    const r = receiver()
    const w = await reading(r.door)
    await w.press(moves())
    const said = await r.outcome()
    const asked = engine.elsewhere[0].hops
    w.window.close()
    return { said, asked, from: r.from }
  }
  sentTo(n => `https://cdn.example.net/${n}`, 5)
  const five = await run()
  assert.deepEqual([five.said, five.from], ['file-received', ['cdn.example.net']], 'the host that answered, not the one first asked')
  sentTo(n => `https://cdn.example.net/${n}`, 6)
  const six = await run()
  assert.deepEqual([six.said, six.asked.length], [null, 6])
  for (const bad of ['http://cdn.example.net/f', 'https://op.test/f', 'https://idp.test/f', 'https://helper.test/check/', 'https://127.0.0.1/f', 'https://printer.local/f', 'https://u:p@cdn.example.net/f', 'https://cdn.example.net:8443/f']) {
    sentTo(() => bad)
    const got = await run()
    assert.deepEqual([got.said, got.asked], [null, [AWAY]], bad)
  }
})

void test('only an answer that is a file is taken: anything else is said nothing of, and a file cut off is told so', async () => {
  const run = async (answer: Awaited<ReturnType<typeof engine.network.answers>>) => {
    engine.elsewhere.length = 0
    engine.network.answers = () => answer
    const r = receiver()
    const w = await reading(r.door)
    await w.press(moves())
    const said = await r.outcome()
    w.window.close()
    return { said, got: r.got, aborted: engine.elsewhere[0].aborted }
  }
  for (const answer of [{ status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html>' }, { ...file, status: 403 }, { status: 204, headers: {}, body: '' }]) {
    assert.deepEqual(await run(answer), { said: null, got: [], aborted: true })
  }
  assert.equal((await run({ ...file, cutOff: true })).said, 'broken-off')
  assert.equal((await run({ ...file, body: '<!doctype html><p>log in' })).said, 'kind-not-readable', 'handed out as a file, and a page by its bytes')
})

void test('asked only for the site\'s own main frame, in a run that only reads, while its gate holds the window', async () => {
  const stopped = ['move-to-other-site-stopped']
  const cases: Array<[string, (contents: Fake.FakeContents) => void, string[] | undefined]> = [
    ['a form sent into a new window', contents => { assert.equal(contents.opens!({ url: AWAY, referrer: { url: 'https://op.test/' }, postBody: { data: [], contentType: 'application/x-www-form-urlencoded' } }).action, 'deny') }, ['new-window-not-opened']],
    ['another site\'s frame moves the page', moves(AWAY, { origin: 'https://ads.example.net', parent: MAIN }), stopped],
    ['a frame of the site moves the page', moves(AWAY, { origin: 'https://op.test', parent: MAIN }), stopped],
    ['another site\'s own page', moves(AWAY, { origin: 'https://ads.example.net', parent: null }), stopped],
    ['nobody known', moves(AWAY, null), stopped],
    ['a redirect of nobody known', redirects(AWAY, null), stopped],
    ['a frame\'s own move', moves(AWAY, MAIN, { isMainFrame: false }), undefined],
    ['the site\'s own host', moves('http://op.test/f'), stopped],
    ['a sign-in provider', moves('https://idp.test/f'), stopped],
    ['a new window without a referrer', popsUp(AWAY, { url: '' }), ['new-window-not-opened']],
    ['a new window another site\'s frame opens', popsUp(AWAY, { url: 'https://ads.example.net/' }), ['new-window-not-opened']],
  ]
  engine.network.answers = () => file
  for (const [name, then, told] of cases) {
    const w = await reading()
    const done = await w.press(then)
    assert.deepEqual([done.appStopped, engine.elsewhere.length], [told, 0], name)
    w.window.close()
  }
  const writes = await reading(receiver().door, { holdWrite: async () => ({ kind: 'fail' }), neverRead: () => false } as BrowserWorkHooks)
  assert.deepEqual([(await writes.press(moves())).appStopped, engine.elsewhere.length], [stopped, 0], 'a run that may write')
  writes.window.close()
})

void test('not without a press, not for a press long past, not once the person has the window, and the gate going drops it', async () => {
  engine.network.answers = () => file
  const none = await reading()
  moves()(none.contents)
  assert.equal(engine.elsewhere.length, 0, 'the page\'s own move')
  none.window.close()

  const theirs = await reading()
  await theirs.press(() => {})
  await theirs.window.browse.leave()
  moves()(theirs.contents)
  assert.equal(engine.elsewhere.length, 0, 'the person has it')
  theirs.window.close()

  let let_go: () => void = () => {}
  engine.network.answers = () => new Promise(resolve => { let_go = () => resolve(file) })
  const r = receiver()
  const w = await reading(r.door)
  await w.press(moves())
  await until(() => engine.elsewhere[0]?.hops.length === 1)
  w.contents.debugger.goes()
  await until(() => engine.elsewhere[0].aborted)
  let_go()
  assert.equal(await r.outcome(), null)
  assert.deepEqual(r.got, [])
  w.window.close()
})

void test('giving a press up is heard while the session is still being made ready', async () => {
  let at = 0
  const r = receiver(() => at)
  const w = await reading(r.door)
  const away = engine.session.fromPartition(`acb-elsewhere:${w.partition}`)
  away.setProxy = () => new Promise<void>(() => {})
  await w.press(moves())
  at = 60_000
  assert.equal(await Promise.race([r.outcome(), new Promise(resolve => setTimeout(() => resolve('still waited for'), 2_000))]), null)
  assert.equal(engine.elsewhere.length, 0)
  w.window.close()
})

/** The window's site as the controller composes it for a company that also lists `files.example.com`. */
const besideListed = () => browserWindowSiteFrom(
  { host: 'op.test', level: 'write', assetHosts: [] }, { company: undefined, bundled: { assetHosts: [], loginHelpers: [] } }, false, ['op.test', 'files.example.com'],
).site

void test('one press, one answer: an address of a site the company lists is never asked for without a login, by a window, a move or a redirect', async () => {
  for (const [name, then] of [['move', moves()], ['redirect', redirects()], ['new window', popsUp()], ['new window, spelled otherwise', popsUp('https://FILES.example.com/r/1')]] as const) {
    engine.network.answers = () => file
    engine.elsewhere.length = 0
    const told: string[] = []
    const r = receiver()
    const w = await reading(r.door, undefined, undefined, { site: besideListed(), onElsewhere: url => { told.push(url) } })
    await w.press(then)
    assert.deepEqual(engine.elsewhere.map(e => e.url), [], name)
    assert.equal(told.length, name.startsWith('new window') ? 1 : 0, `${name}: a new window is still kept for that site's read`)
    w.window.close()
  }
})

void test('an outside host that sends the request on to a listed site is not followed there', async () => {
  for (const to of ['https://files.example.com/r/1', 'https://Files.Example.com/r/1', 'https://files.example.com./r/1']) {
    let n = 0
    engine.network.answers = () => (n++ === 0 ? { status: 302, headers: { location: to }, body: '' } : file)
    engine.elsewhere.length = 0
    const r = receiver()
    const w = await reading(r.door, undefined, undefined, { site: besideListed() })
    await w.press(moves('https://cdn.example.net/r/1'))
    assert.equal(await r.outcome(), null, to)
    assert.deepEqual(engine.elsewhere[0].hops, ['https://cdn.example.net/r/1'], to)
    w.window.close()
  }
})
