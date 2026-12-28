/**
 * A refused move of a site's window (a redirect, a link, a script of the page): the person is told which host, and never
 * more of the address than the host; the words reach them although the window was not yet in front of them. What is
 * refused is not decided here (browser-sign-ins.test.ts, browser-window-guards.test.ts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { engine, opened } from './browser-window-fake/window'
import { refusedMoveWords } from '../shared/browser-operation'
import type { BrowserWindowSpec } from '../electron/features/browser/controller'

const STATE = {
  site: { host: 'op.test', level: 'all', assetHosts: [] } as unknown as BrowserWindowSpec['site'],
  signIns: [{ host: 'idp.test', pathPrefixes: ['/login/'] }],
  helpers: [{ host: 'helper.test', pathPrefix: '/check/', frame: true, post: true }],
}
const SECRETS = '/path-SECRET/x?token=QUERY-SECRET#FRAGMENT-SECRET'
const said = (url: string, onSignIn = false) => refusedMoveWords(STATE, url, onSignIn)

void test('an unregistered host is named, on a sign-in page and from the site, and nothing else of the address is said', () => {
  for (const onSignIn of [true, false]) {
    const words = said(`https://Other.Example.com.${SECRETS}`, onSignIn)
    assert.match(words, /「other\.example\.com」へ移ろうとした/)
    assert.match(words, /足してもらって/)
    assert.doesNotMatch(words, /SECRET|token|path|https/i)
  }
})

void test('a host in other letters is shown as punycode; a very long one keeps its end', () => {
  // A Cyrillic 「а」 in place of the Latin one.
  assert.match(said('https://ex\u0430mple.com/'), /「xn--[a-z0-9-]+\.com」/)
  const long = `https://${'a'.repeat(60)}.${'b'.repeat(60)}.owner.example.com/`
  const words = said(long)
  assert.match(words, /「…[ab.]*b\.owner\.example\.com」/)
  assert.equal(words.includes('a'.repeat(10)), false)
})

void test('where adding the host would not let the move through, the words do not ask for it', () => {
  for (const url of [`http://other.test${SECRETS}`, `https://other.test:8443${SECRETS}`, `https://name:pass-SECRET@other.test/`, `custom-app://open${SECRETS}`, 'https://127.0.0.1/', 'not an address']) {
    assert.doesNotMatch(said(url), /足して|other\.test|SECRET|127/, url)
  }
  assert.doesNotMatch(said(`https://op.test/outside${SECRETS}`), /足して|登録していない|SECRET/)
  const outside = said(`https://idp.test/elsewhere${SECRETS}`, true)
  assert.match(outside, /「idp\.test」の、登録した範囲の外/)
  assert.doesNotMatch(outside, /登録していないアドレス|SECRET|elsewhere/)
  const parts = { ...STATE, site: { ...STATE.site!, assetHosts: ['parts.test'] } }
  for (const host of ['parts.test', 'helper.test']) assert.doesNotMatch(refusedMoveWords(parts, `https://${host}/`, true), /足して|登録していないアドレス/, host)
})

/** A window as the person opened it, with what it told them: `boxes` over the window, `notices` without taking the front. */
async function window() {
  const boxes: string[] = []
  const notices: string[] = []
  engine.dialog.showMessageBox = (async (_win: unknown, box: { message: string }) => { boxes.push(box.message); return { response: 0 } }) as typeof engine.dialog.showMessageBox
  const w = await opened({}, { notify: (_title, words) => { notices.push(words) } })
  return { ...w, boxes, notices }
}
const UNREGISTERED = `https://unregistered.test${SECRETS}`

void test('the first load redirected away: the notification names the host, and so does a box once the person is in the window, once', async () => {
  const w = await window()
  w.contents.url = ''
  assert.equal(w.contents.tells('will-redirect', { url: UNREGISTERED, isMainFrame: true }), true)
  assert.equal(w.notices.length, 1)
  assert.match(w.notices[0], /「unregistered\.test」/)
  assert.deepEqual(w.boxes, [], 'not over a window the person is not in')
  w.win.isFocused = () => true
  w.win.emit('focus')
  w.win.emit('focus')
  assert.deepEqual(w.boxes, w.notices)
  w.window.close()
})

void test('another page opened meanwhile: the old words are not said later', async () => {
  const w = await window()
  w.contents.tells('will-redirect', { url: UNREGISTERED, isMainFrame: true })
  w.contents.emit('did-navigate', {}, 'https://op.test/')
  w.win.isFocused = () => true
  w.win.emit('focus')
  assert.deepEqual(w.boxes, [])
  w.window.close()
})

void test('a move a page of the site starts itself is told too when it leaves for another site; its frames, its own host and the apps of the computer are not', async () => {
  const w = await window()
  w.contents.url = 'https://op.test/login'
  w.win.isFocused = () => true
  assert.equal(w.contents.tells('will-frame-navigate', { url: UNREGISTERED, isMainFrame: false }), true)
  assert.equal(w.contents.tells('will-frame-navigate', { url: 'mailto:someone@other.test', isMainFrame: true }), true)
  assert.equal(w.contents.tells('will-frame-navigate', { url: 'https://op.test:8443/', isMainFrame: true }), true)
  assert.deepEqual(w.boxes, [])
  assert.equal(w.contents.tells('will-frame-navigate', { url: UNREGISTERED, isMainFrame: true }), true)
  assert.equal(w.boxes.length, 1)
  assert.match(w.boxes[0], /このサイトが、登録していないアドレス「unregistered\.test」/)
  assert.doesNotMatch(w.boxes[0], /SECRET/)
  w.window.close()
})

void test('refused on a sign-in page: the words are the login\'s and name the host', async () => {
  const w = await window()
  w.contents.url = 'https://idp.test/login/start?state=SECRET'
  w.win.isFocused = () => true
  w.contents.tells('will-frame-navigate', { url: UNREGISTERED, isMainFrame: true })
  assert.equal(w.boxes.length, 1)
  assert.match(w.boxes[0], /ログインの途中で、登録していないアドレス「unregistered\.test」/)
  assert.doesNotMatch(w.boxes[0], /SECRET/)
  w.window.close()
})

void test('a second refusal right after the first: the person gets to the latest words; an http move is told too', async () => {
  const w = await window()
  w.contents.url = 'https://op.test/login'
  w.contents.tells('will-frame-navigate', { url: 'http://first.example.com/', isMainFrame: true })
  w.contents.tells('will-frame-navigate', { url: 'https://second.example.com/', isMainFrame: true })
  assert.equal(w.notices.length, 1, 'one notification')
  w.win.isFocused = () => true
  w.win.emit('focus')
  assert.equal(w.boxes.length, 1)
  assert.match(w.boxes[0], /second\.example\.com/)
  w.window.close()
})
