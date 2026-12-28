// The layer over a site's page while the AI has its window (electron/browser-window-watch.ts), through the shell's real code
// over a stand-in for Electron: when it is there, what it keeps of the person's out, and that only a watched run waits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWindowWatch, watchCoverPage, type CoverView } from '../electron/browser-window-watch'
import { engine, opened, operated, until } from './browser-window-fake/window'

const layer = (win: InstanceType<typeof engine.BrowserWindow>) => win.layers

void test('the AI has the window: a layer lies over its page and the window takes no keyboard; given back, both end', async () => {
  const w = await operated()
  assert.equal(layer(w.win).length, 1)
  const view = layer(w.win)[0]!
  assert.deepEqual(view.bounds, { x: 0, y: 0, width: 800, height: 600 })
  assert.deepEqual([w.win.keyboard, w.win.resizable], [['not focusable'], false])
  assert.equal(view.options.webPreferences?.preload, undefined)
  assert.equal(view.options.webPreferences?.sandbox, true)
  assert.equal(view.options.webPreferences?.backgroundThrottling, false, 'painted behind other windows too: it is made there')
  assert.doesNotMatch(String(view.options.webPreferences?.partition), /^acb-browser-/, 'not a session the site is in')
  await w.window.browse.leave()
  assert.deepEqual([layer(w.win).length, view.closed, w.win.keyboard.at(-1), w.win.resizable], [0, true, 'focusable', true])
})

void test('while the person has the window (a login) there is no layer', async () => {
  const w = await opened()
  assert.equal(layer(w.win).length, 0)
  assert.deepEqual(w.win.keyboard, [])
})

void test('the person was typing in it when the AI took it: the keyboard is given up', async () => {
  const w = await opened()
  w.win.typingIn = true
  assert.equal(await w.window.browse.enter(() => false), true)
  assert.deepEqual(w.win.keyboard, ['not focusable', 'given up'])
})

void test('［見る］ while the AI has it: shown over the others without the keyboard; while the person has it: as before', async () => {
  const w = await operated()
  w.window.focus()
  assert.deepEqual(w.win.shown, ['behind', 'over the others'])
  assert.equal(w.win.focused, 0, 'never the keyboard')
  await w.window.browse.leave()
  w.window.focus()
  assert.equal(w.win.focused, 1)
})

void test('the site\'s second window is covered too, and its layer goes with it', async () => {
  const w = await operated()
  const second = w.second('https://op.test/pick')
  // As soon as it is made: no action of the AI's has come since (a page may open it on its own time).
  assert.equal(layer(second.win).length, 1)
  assert.deepEqual(second.win.keyboard, ['not focusable'])
  const view = layer(second.win)[0]!
  second.win.destroy()
  assert.equal(view.closed, true)
})

/** The watch alone, over plain things: what goes first, the pointer or the action. */
function world() {
  const order: string[] = []
  const asked: string[] = []
  const page2 = { shown: true }
  const view: CoverView = {
    setBounds: () => {}, setBackgroundColor: () => {},
    webContents: { loadURL: async () => {}, executeJavaScript: async code => { order.push(code) }, close: () => {} },
  }
  const win = {
    isDestroyed: () => false, isFocused: () => false, blur: () => {}, setFocusable: () => {}, setResizable: () => {},
    getContentSize: () => [800, 600], on: () => {}, removeListener: () => {}, contentView: { addChildView: () => {}, removeChildView: () => {} },
  }
  const contents = { getZoomFactor: () => 1.5 }
  const watch = createWindowWatch({
    windows: () => [{ win, showing: { toWatch: () => { order.push('brought') } }, contents, shown: page2.shown }], makeCover: () => view,
    glide: async () => { order.push('glide') },
  })
  const page = () => ({ contents, ask: async (code: string) => { order.push('asked'); asked.push(code); return JSON.stringify({ ok: true, x: 10, y: 20 }) } })
  const act = async () => { order.push('act'); return 'done' }
  return { order, asked, watch, page, act, window: page2 }
}

void test('not watched: the pointer goes there too, and the action starts in the same call, waiting for nothing', async () => {
  const w = world()
  w.watch.mode('ai')
  const done = w.watch.before({ do: 'click', ref: 1 }, w.page, w.act)
  assert.deepEqual(w.order, ['asked', 'act'], 'the page is asked before the action (which may leave it), not waited for')
  assert.equal(await done, 'done')
  await until(() => w.order.length > 2)
  assert.deepEqual(w.order, ['asked', 'act', 'go(15,30)'])
})

void test('not watched: what the page is asked for the pointer changes nothing in it and leaves the check of a press alone', async () => {
  const w = world()
  w.watch.mode('ai')
  await w.watch.before({ do: 'click', ref: 1 }, w.page, w.act)
  assert.equal(w.asked.length, 1)
  assert.doesNotMatch(w.asked[0]!, /__acbAim|__acbClick|scroll|focus|dispatch/)
})

void test('an action at no place of its own leaves the pointer where it was; a scroll at a point takes it there', async () => {
  const w = world()
  w.watch.mode('ai')
  for (const action of [{ do: 'key', key: 'Enter' }, { do: 'wait', seconds: 0 }, { do: 'back' }, { do: 'type', text: 'a' }, { do: 'scroll', to: 'down' }] as const) await w.watch.before(action, w.page, w.act)
  assert.deepEqual(w.order, ['act', 'act', 'act', 'act', 'act'])
  await w.watch.before({ do: 'scroll', to: 'down', x: 2, y: 4 }, w.page, w.act)
  assert.ok(w.order.includes('go(3,6)'))
})

void test('watched: the pointer goes there first, scaled by the window\'s zoom, then the action', async () => {
  const w = world()
  w.watch.mode('ai')
  assert.equal(w.watch.see(), true)
  assert.equal(await w.watch.before({ do: 'click', ref: 1 }, w.page, w.act), 'done')
  assert.deepEqual(w.order, ['brought', 'asked', 'go(15,30)', 'glide', 'act'])
})

void test('watched drag: the pointer goes to where it begins, then on to where it is let go', async () => {
  const w = world()
  w.watch.mode('ai')
  w.watch.see()
  await w.watch.before({ do: 'drag', x: 10, y: 20, toX: 30, toY: 40 }, w.page, w.act)
  assert.deepEqual(w.order, ['brought', 'go(15,30)', 'glide', 'go(45,60)', 'act'])
})

void test('an empty window is not brought up; once a page has come in it, it is, once', async () => {
  const w = world()
  w.window.shown = false
  w.watch.mode('ai')
  w.watch.see()
  assert.deepEqual(w.order, [])
  w.window.shown = true
  for (let i = 0; i < 2; i++) await w.watch.before({ do: 'wait', seconds: 0 }, w.page, w.act)
  assert.deepEqual(w.order, ['brought', 'act', 'act'])
})

void test('a pointer that cannot be placed never keeps the action from being done', async () => {
  const w = world()
  w.watch.mode('ai')
  w.watch.see()
  assert.equal(await w.watch.before({ do: 'click', ref: 1 }, () => ({ contents: {}, ask: async () => { throw new Error('gone') } }), w.act), 'done')
})

void test('the person takes the window into their own hands: the next run is not watched unless they ask again', async () => {
  const w = world()
  w.watch.mode('ai')
  w.watch.see()
  w.watch.mode('human')
  assert.equal(w.watch.see(), false, 'theirs: nothing to watch')
  w.watch.tookIt()
  w.watch.mode('ai')
  await w.watch.before({ do: 'click', ref: 1 }, w.page, w.act)
  assert.deepEqual(w.order.filter(did => did === 'brought' || did === 'glide'), ['brought'], 'brought up in the run they asked in; the next neither is nor waits')
})

void test('the layer is ACB\'s own page: the design tokens\' colours, nothing fetched, still for reduced motion', () => {
  const page = watchCoverPage()
  assert.match(page, /prefers-reduced-motion:reduce/)
  assert.doesNotMatch(page, /https?:|src=|url\(/)
  assert.ok(page.includes('oklch(from #1264a3'), 'the light is the primary colour\'s')
  assert.doesNotMatch(page, /visibility:hidden|display:none/, 'the pointer is there before the AI\'s first action')
})

void test('the pointer is drawn on the layer alone, never put into the site\'s page', async () => {
  const w = await operated()
  w.window.focus()
  const inPage: string[] = []
  w.contents.world = code => { inPage.push(code); return JSON.stringify({ ok: true, x: 5, y: 6 }) }
  await w.window.browse.act({ do: 'click', ref: 1 }, new AbortController().signal)
  await until(() => layer(w.win)[0]!.ran.length > 0)
  assert.deepEqual(layer(w.win)[0]!.ran, ['go(5,6)'])
  assert.ok(inPage.length > 0 && inPage.every(code => !code.includes('go(')))
})
