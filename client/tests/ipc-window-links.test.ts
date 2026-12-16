// Links in the app's windows (electron-adapter.ts `keepAppPageInWindow`, wired
// for the main window and the consultation windows): a `target="_blank"` link
// in a chat answer or a markdown preview, or a navigation away from the app,
// opens the member's own browser for web pages only and never another app
// window; file:, javascript:, mailto: and custom schemes are only refused.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { loadMain, type MainHarness } from './ipc-harness/main-harness.ts'
import { BrowserWindow, fake } from './ipc-harness/fake-electron.ts'

let h: MainHarness

before(async () => {
  h = await loadMain()
  await h.startApp()
})
after(() => h.shutdown())

const notWeb = ['file:///Users/me/.zshrc', 'javascript:alert(1)', 'mailto:a@example.com', 'vscode://file/etc/passwd', 'local-file:///x', 'not a url']

test('the main window opens web links in the member\'s browser, never in a new app window, and refuses every other scheme', () => {
  const main = BrowserWindow.all[0].webContents
  const windowsBefore = BrowserWindow.getAllWindows().length
  fake.openedExternal.length = 0

  assert.deepEqual(main.windowOpenHandler?.({ url: 'https://example.com/a?b=1' }), { action: 'deny' })
  assert.deepEqual(main.windowOpenHandler?.({ url: 'http://localhost:3000/' }), { action: 'deny' })
  for (const url of notWeb) assert.deepEqual(main.windowOpenHandler?.({ url }), { action: 'deny' }, url)
  assert.deepEqual(fake.openedExternal, ['https://example.com/a?b=1', 'http://localhost:3000/'])
  assert.equal(BrowserWindow.getAllWindows().length, windowsBefore)
})

test('the main window never navigates away from the app\'s page; a web link goes to the browser', () => {
  const main = BrowserWindow.all[0].webContents
  fake.openedExternal.length = 0
  // The app's own page (a reload, a query) stays.
  const appPage = pathToFileURL(String(main.loaded)).href
  assert.equal(main.navigate(`${appPage}?window=chat`), false)

  assert.equal(main.navigate('https://example.com/'), true)
  for (const url of notWeb) assert.equal(main.navigate(url), true, url)
  assert.equal(main.navigate('file:///Users/me/Downloads/dropped.html'), true)
  assert.deepEqual(fake.openedExternal, ['https://example.com/'])
})

// A plugin's screen (plugin-frame.md): the acb-plugin scheme never bypasses the frame's CSP and is
// served by the package protocol; a frame showing a plugin's page navigates nowhere, and nothing it
// asks to open reaches the browser.
test('acb-plugin:// is registered without CSP bypass or fetch, and served once the app is ready', () => {
  assert.deepEqual(fake.privilegedSchemes.find(s => (s as { scheme: string }).scheme === 'acb-plugin'),
    { scheme: 'acb-plugin', privileges: { standard: true, secure: true, corsEnabled: true } })
  assert.ok(fake.protocolHandlers.get('acb-plugin'))
})

// The HTML viewer (doc-frame.md): acb-doc gets the plugin scheme's privileges and nothing more, and
// the app's own (default) session never serves it: documents live on their own session (doc-view.ts).
test('acb-doc:// is registered without CSP bypass or fetch, and never served on the app\'s session', () => {
  assert.deepEqual(fake.privilegedSchemes.find(s => (s as { scheme: string }).scheme === 'acb-doc'),
    { scheme: 'acb-doc', privileges: { standard: true, secure: true, corsEnabled: true } })
  assert.equal(fake.protocolHandlers.has('acb-doc'), false)
})

// ACB's player over a document's Drive videos (doc-frame.md "plan 4"): standard + secure only (no stream,
// fetch, CORS or CSP bypass), served on the players' own session, never on the app's.
test('acb-drive-video:// is registered standard and secure only, and never served on the app\'s session', () => {
  assert.deepEqual(fake.privilegedSchemes.find(s => (s as { scheme: string }).scheme === 'acb-drive-video'),
    { scheme: 'acb-drive-video', privileges: { standard: true, secure: true } })
  assert.equal(fake.protocolHandlers.has('acb-drive-video'), false)
})

test('a plugin\'s frame cannot navigate, and its window.open never reaches the browser', () => {
  const main = BrowserWindow.all[0].webContents
  const frameNavigate = (frameUrl: string, url: string) => {
    let prevented = false
    main.emit('will-frame-navigate', { url, isMainFrame: false, frame: { url: frameUrl }, preventDefault: () => { prevented = true } })
    return prevented
  }
  const page = 'acb-plugin://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ui/index.html'
  assert.equal(frameNavigate('', page), false)
  for (const url of ['acb-plugin://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ui/b.html', 'acb-plugin://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/ui/index.html', 'https://example.com/', 'file:///etc/passwd']) {
    assert.equal(frameNavigate(page, url), true, url)
  }
  assert.equal(frameNavigate('', 'acb-plugin://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/plugin.yaml'), true)

  fake.openedExternal.length = 0
  assert.deepEqual(main.windowOpenHandler?.({ url: 'https://example.com/', referrer: { url: page } } as { url: string }), { action: 'deny' })
  assert.deepEqual(main.windowOpenHandler?.({ url: page } as { url: string }), { action: 'deny' })
  assert.equal(main.navigate(page), true)
  assert.deepEqual(fake.openedExternal, [])
})

// A rich reply's frame (chat-ui-and-history.md "Rich replies: the reply's closed frame"): a frame showing a srcdoc
// stays on it — main's backstop behind the renderer's guards; a new srcdoc from the app still loads, and the plugin
// frames and the PDF preview keep their own rules. The real engine: tests/reply-frame-electron.test.ts.
test('a frame showing a srcdoc never navigates away from it; a new srcdoc, plugin frames and the PDF preview are unchanged', () => {
  const main = BrowserWindow.all[0].webContents
  const appPage = { url: 'file:///app/dist/index.html', parent: null }
  const frameNavigate = (frameUrl: string, url: string, { parentUrl, initiatorUrl }: { parentUrl?: string; initiatorUrl?: string } = {}) => {
    let prevented = false
    const parent = parentUrl ? { url: parentUrl, parent: appPage } : appPage
    main.emit('will-frame-navigate', { url, isMainFrame: false, frame: { url: frameUrl, parent }, initiator: initiatorUrl ? { url: initiatorUrl } : undefined, preventDefault: () => { prevented = true } })
    return prevented
  }
  // After an in-page jump (a reply's table of contents) the frame is at about:srcdoc#…: still the reply's frame.
  assert.equal(frameNavigate('about:srcdoc#sec', 'https://evil.example/'), true)
  // A frame put inside a reply's frame by a missed way, and a navigation a reply's frame starts in another frame
  // (independent review).
  assert.equal(frameNavigate('about:blank', 'https://evil.example/', { parentUrl: 'about:srcdoc' }), true)
  assert.equal(frameNavigate('about:blank', 'https://evil.example/', { initiatorUrl: 'about:srcdoc' }), true)
  assert.equal(frameNavigate('', 'about:srcdoc', { parentUrl: 'about:srcdoc' }), false)
  for (const url of ['https://evil.example/x', 'http://127.0.0.1:3001/', 'about:blank', 'data:text/html,x', 'file:///etc/passwd', 'acb-plugin://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ui/index.html', 'javascript:alert(1)']) {
    assert.equal(frameNavigate('about:srcdoc', url), true, url)
  }
  assert.equal(frameNavigate('about:srcdoc', 'about:srcdoc'), false, 'the app gives it a new reply')
  assert.equal(frameNavigate('', 'about:srcdoc'), false, 'a new frame loads its srcdoc')
  assert.equal(frameNavigate('about:blank', 'about:srcdoc'), false)
  // The PDF preview's frame navigates itself (Chromium's viewer).
  assert.equal(frameNavigate('', 'local-file:///Users/me/会社/資料.pdf'), false)
  assert.equal(frameNavigate('local-file:///Users/me/会社/資料.pdf', 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html'), false)
  assert.equal(frameNavigate('', 'acb-plugin://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ui/index.html'), false)
  assert.equal(frameNavigate('acb-plugin://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/ui/index.html', 'https://example.com/'), true)
})
