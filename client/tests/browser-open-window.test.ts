/**
 * The person's window may be anywhere public (browser-open-network.test.ts); what happens as that meets the AI and a
 * recording. The shell's real code over the stand-in for Electron: each line fails when its guard goes.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import vm from 'node:vm'
import { BrowserWindow, FakeContents } from './browser-window-fake/electron'
import { opened, until } from './browser-window-fake/window'
import type { BrowserRecordingObserver } from '../shared/browser-recorder'

const AWAY = 'https://login.vendor.net/authorize'
const hooks = { stopped: () => false, pageRead: () => true, sessionRequest: () => ({ allow: true }) as const }

void test('the AI takes the window from the person\'s way out: every connection open to an unlisted host is closed', async () => {
  const w = await opened()
  const port = Number([...w.ses.proxies.at(-1)!.script.matchAll(/PROXY 127\.0\.0\.1:(\d+)/g)].at(-1)![1])
  const socket = net.connect(port, '127.0.0.1')
  let closed = false
  socket.on('error', () => {})
  socket.once('close', () => { closed = true })
  await new Promise<void>(resolve => socket.once('connect', resolve))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(closed, false)
  await w.window.setMode('ai', { stopped: () => false })
  await until(() => closed)
  w.window.close()
})

void test('left on another site by the person, the window goes back to its own before the AI has it; on a listed sign-in screen the AI does not start', async () => {
  const w = await opened()
  w.contents.url = AWAY
  assert.equal(await w.window.browse.enter(() => false), true)
  assert.equal(w.contents.getURL(), 'https://op.test/')
  w.window.close()

  const signingIn = await opened()
  signingIn.contents.url = 'https://idp.test/login'
  assert.equal(await signingIn.window.browse.enter(() => false), false)
  assert.equal(signingIn.contents.getURL(), 'https://idp.test/login')
  signingIn.window.close()
})

void test('the person\'s earlier move does not keep the AI out once the app has brought the window back, its page still loading', async () => {
  const w = await opened()
  w.contents.tells('will-frame-navigate', { url: AWAY, isMainFrame: true })
  w.contents.url = AWAY
  // The site's page the app brings back is still loading its parts when the AI is let in.
  const load = w.contents.loadURL.bind(w.contents)
  w.contents.loadURL = async url => { await load(url); w.contents.loading = true }
  assert.equal(await w.window.run.enterAi(hooks), true)
  assert.equal(w.contents.getURL(), 'https://op.test/')
  w.window.close()
})

void test('a run begins on a fresh page when a frame of another site was left in it, and not otherwise', async () => {
  const clean = await opened()
  const before = clean.contents.loads.length
  assert.equal(await clean.window.run.enterAi(hooks), true)
  assert.equal(clean.contents.loads.length, before)
  clean.window.close()

  const w = await opened()
  const frames = w.contents.mainFrame.framesInSubtree
  frames.push({ origin: 'https://widgets.vendor.net', processId: 9 })
  const loads = w.contents.loads.length
  assert.equal(await w.window.run.enterAi(hooks), true)
  assert.deepEqual(w.contents.loads.slice(loads), ['https://op.test/'])
  w.window.close()
})

async function recording() {
  const w = await opened()
  const ended: string[] = []
  const observer: BrowserRecordingObserver = { observe() {}, ended: reason => { ended.push(reason) } }
  assert.equal(await w.window.record.start(observer), true)
  return { ...w, ended }
}

void test('a recording is discarded before the window moves to another site, however the move is heard of', async () => {
  const moved = await recording()
  moved.contents.tells('will-frame-navigate', { url: AWAY, isMainFrame: false })
  assert.deepEqual(moved.ended, [], 'a frame of the page')
  assert.equal(moved.contents.tells('will-frame-navigate', { url: AWAY, isMainFrame: true }), false, 'the person may go')
  assert.deepEqual(moved.ended, ['sign-in'])
  moved.window.close()

  const seen = await recording()
  seen.contents.debugger.tells('Page.frameNavigated', { frame: { id: 'f', parentId: 'p', url: AWAY } })
  assert.deepEqual(seen.ended, [])
  seen.contents.debugger.tells('Page.frameNavigated', { frame: { id: 'm', url: AWAY } })
  assert.deepEqual(seen.ended, ['sign-in'])
  seen.window.close()
})

void test('the recording\'s page script runs in the site\'s own documents only: nothing typed in another host\'s frame is heard', async () => {
  const w = await recording()
  const source = String(w.contents.debugger.sent.find(c => c.method === 'Page.addScriptToEvaluateOnNewDocument')!.params.source)
  /** Whether the script began to look at the document of a page of this origin. */
  const runsOn = (origin: string): boolean => {
    let looked = false
    const touch: object = new Proxy(function () {}, { get: () => { looked = true; return touch }, apply: () => touch })
    try { vm.runInNewContext(source, { self: { origin }, document: touch, window: touch, addEventListener: touch }) } catch { /* no real page here */ }
    return looked
  }
  assert.equal(runsOn('https://op.test'), true)
  assert.equal(runsOn('https://sub.op.test'), false)
  w.window.close()
})

void test('the title says the address whenever the window is on another site', async () => {
  const w = await opened()
  const titles: string[] = []
  w.win.setTitle = (title: string) => { titles.push(title) }
  await w.contents.loadURL(AWAY)
  assert.match(titles.at(-1)!, /^今のアドレス: login\.vendor\.net — /)
  await w.contents.loadURL('https://op.test/home')
  assert.doesNotMatch(titles.at(-1)!, /今のアドレス/)
  w.window.close()
})

void test('while the AI operates, another host is asked before a read and never before a send', async () => {
  const w = await opened()
  await w.window.setMode('ai', { stopped: () => false })
  let id = 0
  /** What the session's two hooks answer an OPTIONS to `url`: true when it leaves. */
  const leaves = (url: string, headers: Record<string, string>, more: Record<string, unknown> = {}): boolean => {
    const details = { id: ++id, url, method: 'OPTIONS', resourceType: 'xhr', webContentsId: w.contents.id, requestHeaders: headers, ...more }
    let cancelled = false
    w.ses.hooks.onBeforeRequest(details, answer => { cancelled ||= answer.cancel === true })
    if (!cancelled) w.ses.hooks.onBeforeSendHeaders(details, answer => { cancelled ||= answer.cancel === true })
    return !cancelled
  }
  const asks = (method: string) => ({ 'Access-Control-Request-Method': method })
  assert.equal(leaves('https://api.vendor.net/rows', asks('GET')), true)
  assert.equal(leaves('https://api.vendor.net/rows', { 'access-control-request-method': 'HEAD' }), true)
  assert.equal(leaves('https://api.vendor.net/rows', asks('POST')), false)
  assert.equal(leaves('https://api.vendor.net/rows', asks('DELETE')), false)
  assert.equal(leaves('https://api.vendor.net/rows', {}), false, 'an OPTIONS that asks nothing')
  assert.equal(leaves('https://api.vendor.net/rows', asks('GET'), { uploadData: [{ bytes: Buffer.from('x') }] }), false, 'something sent with it')
  assert.equal(leaves('https://api.vendor.net/rows', asks('GET'), { uploadData: [{ blobUUID: 'b' }] }), false, 'a blob sent with it')
  assert.equal(leaves('https://10.0.0.1/rows', asks('GET')), false)
  assert.equal(leaves('https://api.vendor.net/rows', asks('GET'), { webContentsId: undefined }), false, 'not the page\'s')
  w.window.close()
})

/** What the page's `window.open` of `url` gets: the window made for it, or null (refused). */
function pageOpens(w: Awaited<ReturnType<typeof opened>>, url: string) {
  const answer = w.contents.opens!({ url, disposition: 'new-window' })
  if (answer.action !== 'allow') return null
  const contents = new FakeContents(w.ses)
  answer.createWindow!({ ...answer.overrideBrowserWindowOptions, webContents: contents, fullscreen: true })
  return BrowserWindow.made.at(-1)!
}

void test('while the person browses, the page may open one window on a public address; it says where it is and goes before the AI has the window', async () => {
  const w = await opened()
  const popup = pageOpens(w, AWAY)!
  assert.ok(popup)
  assert.equal(popup.options.title, '今のアドレス: login.vendor.net')
  assert.equal(popup.options.fullscreen, undefined, 'only the size is the page\'s to ask')
  assert.equal(popup.options.show, false, 'a shell told to show nothing shows this one neither')
  assert.equal(popup.webContents.tells('will-frame-navigate', { url: 'https://10.0.0.1/', isMainFrame: true }), true, 'no private address from it either')
  assert.equal(popup.webContents.opens!({ url: AWAY }).action, 'deny', 'it opens none of its own')
  assert.equal(pageOpens(w, AWAY), null, 'one at a time')
  await w.window.setMode('ai', { stopped: () => false })
  assert.equal(popup.destroyed, true)
  assert.equal(pageOpens(w, AWAY), null, 'none while the AI operates')
  w.window.close()
})

void test('no window for an address inside this computer\'s network, for plain http, or left open when the site\'s window closes', async () => {
  const w = await opened()
  for (const url of ['https://10.0.0.1/', 'http://login.vendor.net/', 'https://printer.local/', 'about:blank']) assert.equal(pageOpens(w, url), null, url)
  const popup = pageOpens(w, AWAY)!
  w.window.close()
  assert.equal(popup.destroyed, true)
})
