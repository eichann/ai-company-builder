/**
 * The guards of a site's window, each seen to be on: every session and every window the shell makes for a site carries all
 * of them from the moment it is there. The shell's real code over a stand-in for Electron (browser-window-fake/electron.ts),
 * so a guard that falls off is found in a pull request's Linux run; what Chromium does with them is the real Electron's to
 * show (browser-window-electron.test.ts and its neighbours, macOS).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { withoutComments } from '../../shared/testing/module-imports'
import type * as Fake from './browser-window-fake/electron'
import { engine, newPartition, opened, operated, SITE, until } from './browser-window-fake/window'
import type { BrowserShellWindow } from '../electron/browser-window'
import type { BrowserWindowSpec } from '../electron/features/browser/controller'
import { BROWSER_RECORDING_BINDING, BROWSER_RECORDING_WORLD } from '../shared/browser-recorder'

/** What was refused since the window opened, as its log says it once it is closed. */
const refusals = (w: { window: BrowserShellWindow; log: string[] }) => { w.window.close(); return w.log.join('\n') }

/** What a site's window is made with, all of it: a setting added or left out is a decision about what a page can reach. */
const PREFERENCES = {
  sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false,
  webSecurity: true, allowRunningInsecureContent: false, plugins: false, navigateOnDragDrop: false, safeDialogs: true, spellcheck: false,
  backgroundThrottling: false, disableBlinkFeatures: 'FetchLaterAPI',
}

/** Everything a page can bring about that is refused, whichever of the site's windows it is in. */
function pageRefuses(contents: Fake.FakeContents) {
  assert.equal(contents.webrtc, 'disable_non_proxied_udp')
  assert.equal(contents.opens!({ url: 'https://evil.test/' }).action, 'deny')
  assert.equal(contents.tells('will-frame-navigate', { url: 'https://evil.test/', isMainFrame: true }), true)
  assert.equal(contents.tells('will-frame-navigate', { url: 'https://evil.test/', isMainFrame: false }), true)
  assert.equal(contents.tells('will-frame-navigate', { url: 'https://op.test/next', isMainFrame: true }), false)
  assert.equal(contents.tells('will-redirect', { url: 'https://evil.test/', isMainFrame: true }), true)
  assert.equal(contents.tells('will-redirect', { url: 'https://op.test/next', isMainFrame: true }), false)
  const answers: unknown[][] = []
  const answer = (...given: unknown[]) => { answers.push(given) }
  assert.equal(contents.tells('certificate-error', {}, 'https://op.test/', 'bad', {}, answer), true)
  assert.equal(contents.tells('select-client-certificate', {}, 'https://op.test/', [{ subjectName: 'own' }], answer), true)
  assert.equal(contents.tells('login', {}, {}, {}, answer), true)
  assert.deepEqual(answers, [[false], [], []], 'not trusted; no certificate of this computer; no name and password')
  assert.equal(contents.tells('will-attach-webview'), true)
}

void test('nothing loads before the session is guarded and its connections are limited to the site', async () => {
  const w = await opened()
  const own = engine.happened.filter(h => h.startsWith(`${w.partition} `))
  assert.deepEqual(own, [`${w.partition} proxy`, `${w.partition} load https://op.test/`])
  assert.match(w.ses.proxies[0].script, /op\.test/)
  for (const hook of ['onBeforeRequest', 'onBeforeSendHeaders', 'onHeadersReceived']) assert.ok(w.ses.hooks[hook], hook)
  w.window.close()
})

void test('the session refuses another host, and everything once its window is closed', async () => {
  const w = await opened()
  assert.equal((await w.ses.asks(w.from({ url: 'https://op.test/a' }))).cancel, false)
  assert.equal((await w.ses.asks(w.from({ url: 'http://evil.test/a' }))).cancel, true)
  assert.match(refusals(w), /to evil\.test \(scheme\)/)
  assert.equal((await w.ses.asks(w.from({ url: 'https://op.test/a' }))).cancel, true, 'a worker left running reaches nowhere')
})

void test('no download, no permission of any kind, no device', async () => {
  const w = await opened()
  let prevented = false
  w.ses.emit('will-download', { preventDefault: () => { prevented = true } }, { getURL: () => 'https://op.test/list.csv' }, w.contents)
  assert.equal(prevented, true)
  for (const permission of ['notifications', 'media', 'geolocation', 'clipboard-read', 'fileSystem', 'openExternal']) {
    assert.equal(await new Promise(resolve => { w.ses.permissions.request!(w.contents, permission, resolve) }), false, permission)
    assert.equal(w.ses.permissions.check!(w.contents, permission), false, permission)
  }
  assert.equal(w.ses.permissions.device!({ deviceType: 'usb' }), false)
  assert.match(refusals(w), /to op\.test \(download\)/)
})

void test('an answer registers no reporting address', async () => {
  const w = await opened()
  const { responseHeaders } = await w.ses.asks(w.from({ url: 'https://op.test/', resourceType: 'mainFrame', responseHeaders: { NEL: ['x'], 'content-type': ['text/html'] } }), 'onHeadersReceived')
  assert.deepEqual(responseHeaders, { 'content-type': ['text/html'], 'X-DNS-Prefetch-Control': ['off'] })
  w.window.close()
})

void test('a site\'s window is made with exactly these settings and refuses all a page can bring about; the site\'s own second window the same', async () => {
  const w = await operated()
  const madeWith = (win: Fake.BrowserWindow) => { const { session, ...rest } = win.options.webPreferences!; assert.equal(session, w.ses); return rest }
  assert.deepEqual(madeWith(w.win), PREFERENCES)
  pageRefuses(w.contents)
  const s = w.second('https://op.test/pick', { width: 400, height: 300, alwaysOnTop: true, fullscreen: true, x: 0, kiosk: true, show: true })
  assert.deepEqual(madeWith(s.win), PREFERENCES)
  // The size is the site's to ask for, nothing else of the window.
  assert.deepEqual(Object.keys(s.win.options).sort(), ['height', 'show', 'title', 'webContents', 'webPreferences', 'width'])
  assert.equal(s.win.options.show, false)
  pageRefuses(s.contents)
  const log = refusals(w)
  for (const why of ['popup', 'navigation', 'frame-navigation', 'redirect', 'certificate', 'client-certificate']) assert.match(log, new RegExp(`refused 2 request\\(s\\) to [a-z.]+ \\(${why}\\)`), why)
})

void test('the site\'s second window: only for a press, only while the operator has the window, only on the site', async () => {
  const w = await operated()
  const asks = (url: string, more = {}) => w.contents.opens!({ url, referrer: '', ...more }).action
  assert.equal(asks('https://op.test/pick'), 'deny', 'no press')
  w.press()
  assert.equal(asks('https://evil.test/'), 'deny')
  assert.equal(asks('https://op.test/pick', { postBody: {} }), 'deny', 'it would send before its gate is on')
  assert.equal(asks('https://op.test/pick'), 'allow')
  assert.equal(asks('https://op.test/pick'), 'deny', 'one window for one press')
  await w.window.browse.leave()
  // The person's own from here (browser-open-window.test.ts): no press of the operator's is asked, and nothing of the gate's.
  assert.equal(asks('https://op.test/pick'), 'allow')
  w.window.close()
})

void test('nothing of a second window leaves before its gate is on, nor once the first one\'s gate is gone; a move that set out early is stopped although the gate is on by then', async () => {
  const w = await operated()
  const s = w.second('')
  const read = (more = {}) => w.ses.asks({ url: 'https://op.test/a', webContentsId: s.contents.id, webContents: s.contents, frame: s.contents.mainFrame, ...more })
  assert.equal((await read()).cancel, true, 'its gate is not on yet')
  // The page moved before the gate was on; its request comes after.
  s.contents.tells('will-frame-navigate', { url: 'https://op.test/pick', isMainFrame: true })
  await until(() => s.contents.debugger.commands.includes('Page.addScriptToEvaluateOnNewDocument'))
  await new Promise(r => setTimeout(r, 20))
  assert.equal((await read()).cancel, false, 'its gate is on')
  assert.equal((await read({ url: 'https://op.test/pick', resourceType: 'mainFrame' })).cancel, true)
  await until(() => s.contents.loads.includes('https://op.test/pick'))
  assert.equal(s.contents.stopped, 1, 'broken off, then opened again behind the gate')
  assert.equal((await read({ url: 'https://op.test/pick', resourceType: 'mainFrame' })).cancel, false)
  w.contents.debugger.emit('detach')
  assert.equal((await read()).cancel, true, 'the first window\'s gate is gone')
  assert.match(refusals(w), /to op\.test \(ai-unchecked-window\)/)
})

void test('a second window whose first move sends is closed, never opened again as a read', async () => {
  const w = await operated()
  const s = w.second('')
  s.contents.tells('will-frame-navigate', { url: 'https://op.test/pick', isMainFrame: true })
  assert.equal((await w.ses.asks({ url: 'https://op.test/pick', method: 'POST', resourceType: 'mainFrame', webContentsId: s.contents.id, webContents: s.contents })).cancel, true)
  await until(() => s.win.destroyed)
  assert.deepEqual(s.contents.loads, [])
  w.window.close()
})

void test('a write of the page the AI operates passes only while the page is there to be held: not without the gate, not once the page is gone', async () => {
  const w = await operated()
  const send = async (gone: boolean) => {
    const details = w.from({ id: 9_000 + Number(gone), url: 'https://op.test/save', method: 'POST' })
    assert.equal((await w.ses.asks(details)).cancel, false, 'the page\'s gate holds it')
    return (await w.ses.asks({ ...details, webContents: gone ? { isDestroyed: () => true } : w.contents }, 'onBeforeSendHeaders')).cancel
  }
  assert.equal(await send(false), false)
  assert.equal(await send(true), true)
  w.contents.debugger.emit('detach')
  assert.equal((await w.ses.asks(w.from({ url: 'https://op.test/save', method: 'POST' }))).cancel, true)
  assert.match(refusals(w), /ai-unchecked-write/)
})

void test('with the AI the login helpers and the sign-in pages are off the way out, and the connections made before are closed; back with the person they are on it', async () => {
  const w = await opened()
  const wayOut = () => w.ses.proxies.at(-1)!.script
  assert.match(wayOut(), /helper\.test/)
  assert.match(wayOut(), /idp\.test/)
  engine.happened.length = 0
  await w.window.setMode('ai', { stopped: () => false })
  assert.doesNotMatch(wayOut(), /helper\.test|idp\.test/)
  assert.deepEqual(engine.happened, [`${w.partition} proxy`, `${w.partition} connections closed`])
  await w.window.setMode('human')
  assert.match(wayOut(), /helper\.test/)
  w.window.close()
})

void test('a window that was closed no longer has a say in the one opened after it on the same login', async () => {
  const w = await opened()
  w.window.close()
  const told: string[] = []
  const again = w.shell.open({ partition: w.partition, site: SITE, openedBy: 'person', onClosed: () => {}, onBlocked: found => { told.push(...found.map(f => f.host)) } }) as BrowserShellWindow
  const contents = again.webContents as unknown as Fake.FakeContents
  await until(() => contents.loads.length > 0)
  await w.ses.asks({ url: 'https://cdn.lan/a.js', resourceType: 'script', webContentsId: contents.id, webContents: contents })
  w.win.emit('closed')
  w.window.close()
  assert.equal((await w.ses.asks({ url: 'https://op.test/a', webContentsId: contents.id, webContents: contents })).cancel, false)
  assert.deepEqual(told, [])
  again.close()
  assert.deepEqual(told, ['cdn.lan'], 'what the one open now was refused is told to its own')
})

void test('a window opened while another one still has the login starts without a gate: nothing its page sends leaves before its own is on', async () => {
  const w = await operated()
  const save = (contents: Fake.FakeContents) => w.ses.asks(w.from({ method: 'POST', url: 'https://op.test/save', webContentsId: contents.id, webContents: contents, frame: contents.mainFrame }))
  assert.equal((await save(w.contents)).cancel, false, 'its gate holds it')
  const look = w.shell.open({ partition: w.partition, site: SITE, openedBy: 'ai', look: { path: '/page' }, onClosed: () => {} }) as BrowserShellWindow
  assert.equal((await save(look.webContents as unknown as Fake.FakeContents)).cancel, true)
  look.close()
  w.window.close()
})

void test('main\'s own requests: a session without a page, that lets out exactly the one asked for, with the login for that address only, and hands back no cookie', async () => {
  const w = await opened()
  const cookie = (name: string, path: string, domain = 'op.test') => ({ name, value: 'v', domain, path, hostOnly: true, secure: true, httpOnly: true, sameSite: 'lax' as const })
  w.ses.jar = [cookie('sid', '/'), cookie('admin', '/admin'), cookie('other', '/', 'evil.test')]
  assert.equal(await w.window.run.enterAi({ stopped: () => false, pageRead: () => true, sessionRequest: r => (r.url.endsWith('/list') || r.method === 'POST' ? { allow: true } : { allow: false, reason: 'no' }) }), true)
  const seen: Array<{ session: string; cookies: string[]; others: unknown[]; redirect: string; proxy: string }> = []
  engine.network.answers = r => {
    const others: unknown[] = []
    for (const [method, url] of [['GET', 'https://op.test/else'], ['GET', 'https://evil.test/'], [r.method, r.url]]) r.session.hooks.onBeforeRequest({ method, url }, a => others.push(a.cancel))
    r.session.permissions.request!(null, 'media', (ok: unknown) => others.push(ok))
    others.push(r.session.permissions.check!())
    seen.push({ session: r.session.name, cookies: r.session.jar.map(c => c.name), others, redirect: r.redirect, proxy: r.session.proxies.at(-1)!.script })
    return { status: 200, headers: { 'Set-Cookie': ['sid=new'], 'content-type': 'text/plain' }, body: 'rows' }
  }
  const answer = await w.window.run.request({ method: 'GET', path: '/list' }) as { status: number; body: string; headers?: unknown }
  assert.equal(answer.body, 'rows')
  assert.deepEqual(answer.headers, [['content-type', 'text/plain']])
  const wrote = await w.window.run.write({ method: 'POST', path: '/save', contentType: 'text/plain', body: 'a' }, { ready: async () => true, beforeSend: () => true, stopped: () => false })
  assert.equal(wrote.sent, true)
  assert.deepEqual(seen.map(s => s.session), [`${w.partition}-read`, `${w.partition}-write`])
  for (const s of seen) {
    assert.deepEqual(s.cookies, ['sid'])
    assert.deepEqual(s.others, [true, true, false, false, false])
    assert.equal(s.redirect, 'manual')
    assert.match(s.proxy, /op\.test/)
    assert.doesNotMatch(s.proxy, /helper\.test/)
  }
  // Told no at the last moment, nothing is ended.
  assert.deepEqual(await w.window.run.write({ method: 'POST', path: '/save', contentType: 'text/plain', body: 'a' }, { ready: async () => true, beforeSend: () => false, stopped: () => false }), { sent: false, stage: 'before-send' })
  assert.equal(seen.length, 2)
  for (const s of ['read', 'write']) assert.deepEqual(engine.sessions.get(`${w.partition}-${s}`)!.jar, [], 'nothing is left behind')
  w.window.close()
})

void test('main\'s own requests while the person has the window: their way out is the site\'s alone, without the window\'s login helpers, sign-in pages and kept-open connections', async () => {
  const w = await opened()
  assert.match(w.ses.proxies.at(-1)!.script, /helper\.test/, 'the window\'s own way has them (self-test)')
  await w.window.preview.read('/list', new AbortController().signal)
  const { script } = engine.sessions.get(`${w.partition}-read`)!.proxies.at(-1)!
  assert.match(script, /op\.test/)
  assert.doesNotMatch(script, /helper\.test|idp\.test/)
  assert.match(script, /wss\?/)
  w.window.close()
})

/** A window opened to show work without sending it, shown from here on: what the page's send made on purpose met, and who was asked. */
async function showing(sampleReaches = true, answer = true, spec: Partial<BrowserWindowSpec> = {}) {
  const asked: unknown[] = []
  const w = await opened({ loginFrom: newPartition(), ...spec }, { askSend: async (_win, about) => { asked.push(about); return answer } })
  const opening = w.ses.proxies.at(-1)!
  const met: Array<{ cancel: unknown; way: Fake.FakeSession['proxies'][number]; closedAfter: string }> = []
  w.contents.runs = async code => {
    const url = /fetch\("([^"]+)"/.exec(code)?.[1]
    if (!url || !sampleReaches) return
    met.push({ way: w.ses.proxies.at(-1)!, closedAfter: engine.happened.at(-1)!, cancel: (await w.ses.asks(w.from({ url, method: 'POST' }))).cancel })
  }
  const seen: Array<{ kind: string; stopped?: boolean }> = []
  const ok = await w.window.record.start({ observe: o => { seen.push(o) }, ended() {} })
  return { ...w, ok, asked, seen, met, opening }
}

void test('a window opened to show work: its page\'s writes wait for the person\'s yes, one stopped send first seen to be stopped with every way out closed, and no connection kept open from its opening on', async () => {
  const ordinary = await opened()
  assert.doesNotMatch(ordinary.ses.proxies.at(-1)!.script, /wss\?/, 'the person\'s ordinary window has them (self-test)')
  ordinary.window.close()
  const w = await showing()
  assert.equal(w.ok, true)
  assert.match(w.opening.script, /wss\?/, 'from its opening on')
  assert.equal(w.met.length, 1)
  assert.equal(w.met[0].cancel, true)
  assert.deepEqual([w.met[0].way.mode, w.met[0].way.bypass], ['fixed_servers', '<-loopback>'])
  assert.match(w.met[0].way.rules, /^127\.0\.0\.1:\d+$/)
  assert.equal(w.met[0].closedAfter, `${w.partition} connections closed`, 'the open ones too')
  assert.match(w.ses.proxies.at(-1)!.script, /op\.test/, 'the site is there again')
  const save = () => w.ses.asks(w.from({ url: 'https://op.test/save', method: 'POST' }))
  assert.equal((await w.ses.asks(w.from({ url: 'https://op.test/list' }))).cancel, false, 'a read goes')
  assert.equal((await save()).cancel, true, 'nobody pressed: the page\'s own')
  assert.equal(w.asked.length, 0)
  const dbg = w.contents.debugger
  dbg.tells('Runtime.executionContextCreated', { context: { id: 1, name: BROWSER_RECORDING_WORLD } })
  dbg.tells('Runtime.bindingCalled', { name: BROWSER_RECORDING_BINDING, executionContextId: 1, payload: JSON.stringify({ type: 'click', label: '保存' }) })
  assert.equal((await save()).cancel, false, 'the person let this one go')
  assert.equal(w.asked.length, 1)
  assert.equal((await w.ses.asks({ url: 'https://op.test/save', method: 'POST' })).cancel, true, 'a program without a page')
  assert.equal((await w.ses.asks(w.from({ url: 'wss://op.test/live', resourceType: 'webSocket' }))).cancel, true)
  w.window.close()

  const unseen = await showing(false)
  assert.deepEqual([unseen.ok, unseen.asked.length], [false, 0], 'a hold not seen to stop a send is no hold')
  await until(() => unseen.win.destroyed)
})

void test('a recording ends before the window\'s page moves to a sign-in page', async () => {
  for (const event of ['will-frame-navigate', 'will-redirect']) {
    const w = await opened()
    const ended: string[] = []
    assert.equal(await w.window.record.start({ observe() {}, ended: why => { ended.push(why) } }), true)
    assert.equal(w.contents.tells(event, { url: 'https://op.test/next', isMainFrame: true }), false)
    assert.deepEqual(ended, [])
    assert.equal(w.contents.tells(event, { url: 'https://idp.test/login', isMainFrame: true }), false, 'the person goes there')
    assert.deepEqual([ended, w.window.record.active()], [['sign-in'], false], event)
    w.window.close()
  }
})

void test('the admin changes the site: its connections are limited anew at once, and a window whose connections could not be is closed', async () => {
  const w = await opened()
  w.window.updateSite({ ...SITE, assetHosts: ['cdn.test'] } as BrowserWindowSpec['site'])
  await until(() => /cdn\.test/.test(w.ses.proxies.at(-1)!.script))
  assert.doesNotMatch(w.ses.proxies.at(-1)!.script, /helper\.test|idp\.test/, 'taken off the site')
  assert.equal(w.win.destroyed, false)
  w.ses.setProxy = async () => { throw new Error('no') }
  w.window.updateSite(SITE)
  await until(() => w.win.destroyed)
  assert.equal((await w.ses.asks(w.from({ url: 'https://op.test/a' }))).cancel, true)
})

void test('a window opened to show work gets the site\'s login only, and none of another site\'s', async () => {
  const from = newPartition()
  const c = (name: string, domain: string, hostOnly: boolean) => ({ name, value: 'v', domain, path: '/', hostOnly, secure: true, httpOnly: true, sameSite: 'lax' as const })
  engine.session.fromPartition(from).jar = [c('sid', 'op.test', true), c('all', '.test', false), c('idp', 'idp.test', true), c('sub', 'deep.op.test', true)]
  const w = await opened({ loginFrom: from })
  assert.deepEqual(w.ses.jar.map(x => x.name), ['sid', 'all'])
  assert.notEqual(w.ses, engine.sessions.get(from))
  assert.ok(engine.sessions.get(from)!.hooks.onBeforeRequest, 'the one it is copied from is guarded too')
  w.window.close()
})

void test('a login cleared leaves nothing: the window\'s session guarded, its page-less ones cleared too', async () => {
  const w = await opened()
  w.window.close()
  engine.happened.length = 0
  await w.shell.clearPartition(w.partition)
  for (const name of ['', '-read', '-write']) assert.ok(engine.happened.includes(`${w.partition}${name} cleared storage`), name)
  const never = newPartition()
  await w.shell.clearPartition(never)
  assert.equal((await engine.sessions.get(never)!.asks({ url: 'https://op.test/' })).cancel, true, 'a session only cleared is guarded all the same')
})

void test('a site\'s session and window are made in one file: the rest of the shell takes nothing from Electron it could make one with, nor reaches a page\'s session', () => {
  const dir = new URL('../electron/', import.meta.url)
  const code = (file: string) => withoutComments(fs.readFileSync(new URL(file, dir), 'utf8'), file)
  const others = fs.readdirSync(dir).filter(f => /^browser-.*\.ts$/.test(f) && f !== 'browser-window-guards.ts')
  assert.ok(others.includes('browser-window.ts'), 'they are found (self-test)')
  const taken = others.flatMap(f => [...code(f).matchAll(/^import\s+(type\s+)?([^;'"]*?)\s*from\s*['"]electron(?:\/[^'"]*)?['"]/gm)]
    .filter(m => !m[1]).flatMap(m => m[2].replace(/[{}]/g, '').split(',').map(n => n.trim()).filter(n => n && !n.startsWith('type '))))
  assert.deepEqual(taken.sort(), ['dialog', 'nativeImage', 'screen'], 'make it in browser-window-guards.ts')
  for (const f of others) {
    assert.deepEqual(code(f).match(/(?<!-)\bsession\b|\bfromPartition\b|\bwebRequest\b|\bsetProxy\b|\bset\w*Permission\w*\b|\bsetWindowOpenHandler\b|will-download|\brequire\s*\(|\bimport\s*\(/g) ?? [], [], f)
  }
})

void test('whether a page\'s gate is on is written in one place, whichever window and whoever ends it', () => {
  const dir = new URL('../electron/', import.meta.url)
  const files = fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts'))
  // Naming it to read it is `.aiGateReady`; anything else (a write, a key handed to assign or defineProperty) is its owner's.
  const writes = files.flatMap(f => (withoutComments(fs.readFileSync(new URL(f, dir), 'utf8'), f)
    .match(/\.aiGateReady\s*(?:[-+*/%&|^?<>]*=(?!=)|\+\+|--)|(?<![.\w])aiGateReady\b/g) ?? []).map(m => `${f}: ${m.replace(/\s+/g, ' ')}`))
  assert.deepEqual(writes.sort(), ['.aiGateReady =', 'aiGateReady', 'aiGateReady'].map(m => `browser-window-guards.ts: ${m}`),
    'say it with gateIsOn (browser-window-guards.ts); its two other places make the state')
})

/** A host that serves many things to one login: the window stays in one part of it (`within`), whoever operates. */
const LIMITED = { ...SITE, within: ['/forms/', '/static/forms/'] } as BrowserWindowSpec['site']

void test('a site with a limit starts in it and reaches nothing outside: no request, frame, move, redirect, socket or window, the person\'s own included', async () => {
  for (const w of [await opened({ site: LIMITED }), await operated(undefined, {}, { site: LIMITED })]) {
    assert.ok(w.contents.loads.every(url => url === 'https://op.test/forms/'), 'it starts at the first path')
    for (const [url, ok] of [
      ['https://op.test/forms/d/1', true], ['https://op.test/static/forms/a.js', true],
      ['https://op.test/document/d/1', false], ['https://op.test/', false], ['https://op.test/forms', false], ['https://op.test/formsx/1', false],
      ['https://op.test/forms/../document/1', false], ['https://op.test/forms/%2e%2e/document/1', false], ['https://op.test/forms/..%2fdocument/1', false],
      ['https://op.test/forms/..;/document/1', false], ['https://op.test/forms/.;x=1/a', false], ['https://op.test/forms/..%3b/document/1', false], ['https://op.test/forms/%252e%252e/document/1', false], ['https://op.test/forms/a..;b/1', true],
    ] as const) {
      assert.equal((await w.ses.asks(w.from({ url }))).cancel, !ok, `request ${url}`)
      for (const isMainFrame of [true, false]) {
        assert.equal(w.contents.tells('will-frame-navigate', { url, isMainFrame }), !ok, `move ${url}`)
        assert.equal(w.contents.tells('will-redirect', { url, isMainFrame }), !ok, `redirect ${url}`)
      }
      // A worker the page left running.
      if (!ok) assert.equal((await w.ses.asks({ url })).cancel, true, `worker ${url}`)
    }
    assert.equal((await w.ses.asks(w.from({ url: 'wss://op.test/document/live', resourceType: 'webSocket' }))).cancel, true)
    assert.match(refusals(w), /to op\.test \(outside-limit\)/)
  }
  const w = await operated(undefined, {}, { site: LIMITED })
  w.press()
  assert.equal(w.contents.opens!({ url: 'https://op.test/picker' }).action, 'deny')
  assert.equal(w.contents.opens!({ url: 'https://op.test/forms/picker' }).action, 'allow')
  w.window.close()
})

void test('main\'s own reads stay in the limit as well, whatever asks for them', async () => {
  const w = await opened({ site: LIMITED })
  const sent: string[] = []
  engine.network.answers = r => { r.session.hooks.onBeforeRequest({ method: r.method, url: r.url }, a => { if (!a.cancel) sent.push(r.url) }); return { status: 200, headers: {}, body: '' } }
  for (const path of ['/forms/a', '/document/a']) await w.window.preview.read(path, new AbortController().signal)
  assert.deepEqual(sent, ['https://op.test/forms/a'])
  w.window.close()
})

void test('an address outside the limit written in the bar without a request ends the window the AI operates, and is not where the AI begins', async () => {
  const w = await operated(undefined, {}, { site: LIMITED })
  w.contents.tells('did-navigate-in-page', {}, 'https://op.test/forms/d/2', true)
  assert.equal(w.win.destroyed, false)
  w.contents.tells('did-navigate-in-page', {}, 'https://op.test/document/d/1', true)
  assert.equal(w.win.destroyed, true)

  const person = await opened({ site: LIMITED })
  person.contents.url = 'https://op.test/document/d/1'
  person.contents.tells('did-navigate-in-page', {}, person.contents.url, true)
  assert.equal(person.win.destroyed, false, 'nothing of the outside can load there: the person goes on')
  assert.equal(await person.window.browse.enter(() => false), true)
  assert.equal(person.contents.getURL(), 'https://op.test/forms/')
  person.window.close()
})

void test('handed back after the AI\'s work, the window is loaded afresh where it is in the limit, else where the site starts', async () => {
  for (const [at, back] of [['https://op.test/forms/d/9', 'https://op.test/forms/d/9'], ['https://op.test/document/d/1', 'https://op.test/forms/']]) {
    const w = await operated(undefined, {}, { site: LIMITED })
    await w.window.browse.act({ do: 'key', key: 'Enter' }, new AbortController().signal)
    w.contents.url = at
    const before = w.contents.loads.length
    await w.window.browse.leave()
    assert.deepEqual(w.contents.loads.slice(before), [back])
    assert.equal(w.win.destroyed, false)
    w.window.close()
  }
})

void test('a window opened to show work starts on a site with a limit too: its stopped send is one the limit lets through', async () => {
  const w = await showing(true, true, { site: LIMITED })
  assert.deepEqual([w.ok, w.met.length, w.met[0]?.cancel], [true, 1, true])
  w.window.close()
})
