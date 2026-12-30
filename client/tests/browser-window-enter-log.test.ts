/**
 * A refused `browse.enter` says in the log which step refused it, in fixed words and Chromium's error name alone: a run
 * that stopped before the operator began could not be told apart (a load that ran out of time, one that failed, …).
 * The real shell over the stand-in for Electron (browser-window-fake): no window.
 */
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { opened } from './browser-window-fake/window'

const SECRET = 'https://op.test/private/path?token=abc'
const lines = (log: string[]) => log.filter(line => line.startsWith('[browser] the operator did not get the page'))
const only = (log: string[], words: RegExp) => {
  assert.equal(lines(log).length, 1, log.join('\n'))
  assert.match(lines(log)[0]!, words)
  assert.ok(!log.join('\n').includes('private') && !log.join('\n').includes('token'), 'nothing of the page\'s in the log')
}
const failure = (code: string) => Object.assign(new Error(`${code} (-3) loading '${SECRET}'`), { code })
const enter = (w: Awaited<ReturnType<typeof opened>>) => w.window.browse.enter(() => false)

test('a page that enters writes no line', async () => {
  const w = await opened()
  assert.equal(await enter(w), true)
  assert.deepEqual(lines(w.log), [])
})

test('a load that runs out of time: load-timeout, and whether the document was ready', async (t: TestContext) => {
  for (const dom of ['ready', 'not'] as const) {
    const w = await opened()
    let loading = false
    w.contents.loadURL = () => { if (dom === 'ready') w.contents.emit('dom-ready'); loading = true; return new Promise<never>(() => {}) }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const entering = enter(w)
    while (!loading) await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(10_000)
    assert.equal(await entering, false)
    t.mock.timers.reset()
    only(w.log, new RegExp(`step=load-timeout error=- dom=${dom} ms=\\d+$`))
    assert.equal(w.contents.listenerCount('dom-ready'), 0, 'its listener goes with the load')
  }
})

test('a load that failed: load-failed with Chromium\'s name of it, never the message or the address', async () => {
  const w = await opened()
  w.contents.loadURL = () => Promise.reject(failure('ERR_ABORTED'))
  assert.equal(await enter(w), false)
  only(w.log, /step=load-failed error=ERR_ABORTED dom=not ms=\d+$/)
})

test('an error name that is not Chromium\'s is not written', async () => {
  const w = await opened()
  w.contents.loadURL = () => Promise.reject(Object.assign(new Error('x'), { code: SECRET }))
  assert.equal(await enter(w), false)
  only(w.log, /step=load-failed error=- /)
})

test('a load that ended on the same document: no-new-page', async () => {
  const w = await opened()
  w.contents.loadURL = async () => {}
  assert.equal(await enter(w), false)
  only(w.log, /step=no-new-page error=- dom=not /)
})

test('the site\'s worker not taken away: worker-not-removed, no load asked', async () => {
  const w = await opened()
  w.ses.clearStorageData = () => Promise.reject(new Error(SECRET))
  assert.equal(await enter(w), false)
  only(w.log, /step=worker-not-removed error=- dom=- /)
})

test('an address seen to go and not opened again: not-reopened, with what that open saw', async () => {
  const w = await opened()
  w.contents.url = 'https://op.test/#here'
  const load = w.contents.loadURL.bind(w.contents)
  w.contents.loadURL = url => (url.startsWith('https://op.test/') ? Promise.reject(failure('ERR_CONNECTION_RESET')) : load(url))
  assert.equal(await enter(w), false)
  only(w.log, /step=not-reopened error=ERR_CONNECTION_RESET dom=not /)
})

test('a window already gone: window-closed', async () => {
  const w = await opened()
  w.win.destroy()
  assert.equal(await enter(w), false)
  only(w.log, /step=window-closed error=- dom=- /)
})
