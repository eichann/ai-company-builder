/**
 * The picture on the card of a write about to be sent (client/shared/browser-filled-picture.ts): what part of the page it
 * takes, what is covered on it, and that a page which moved, went on or does not answer gives none. The shell's real code
 * over a stand-in for Electron; the pixels of a real page are browser-filled-picture-electron.test.ts's.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { operated, until } from './browser-window-fake/window'
import { BROWSER_FILLED_PLACES_SCRIPT, closedFieldNodes, FILLED_PICTURE_LIMITS, filledPicturePlan, paintFilledPicture, readFilledPicture, readFilledPlaces, type FilledPlaces } from '../shared/browser-filled-picture'
import { browserEnteringScript } from '../shared/browser-entered'
import type { HeldPageWrite } from '../shared/browser-frame-writes'

const places = (over: Partial<FilledPlaces> = {}): FilledPlaces => ({ view: [1000, 700], scroll: [0, 0], fields: [{ name: 'who', box: [300, 100, 200, 30], around: [100, 90, 420, 50] }], covers: [], ...over })
const plan = (over: Partial<FilledPlaces> = {}, sent = ['who']) => {
  const p = filledPicturePlan(places(over), new Set(sent))
  assert.ok(p !== null && p !== 'failed')
  return p
}

test('the part taken is the filled fields with the words around them, not the whole page', () => {
  const p = plan()
  assert.deepEqual([p.part, p.beyond, p.missing], [[88, 78, 444, 74], false, 0])
  assert.deepEqual(plan({ fields: [{ name: 'who', box: [300, 100, 200, 30], around: [0, 0, 1000, 5000] }] }).part, [8, 8, 664, 174], 'words around it that hold the whole page')
  assert.deepEqual(plan({ fields: [{ name: 'who', box: [300, 100, 200, 30], around: [0, 0, 1000, 0] }] }).part, [8, 8, 664, 174], 'a page that places each element by itself: its label is on it all the same')
})

test('a field of another form on the page is left out; one with no name stays; nothing filled is no picture', () => {
  const field = (name: string, y: number) => ({ name, box: [300, y, 200, 30] as const, around: null })
  assert.equal(plan({ fields: [field('who', 100), field('newsletter', 600)] }).lines.length, 1)
  assert.equal(plan({ fields: [field('who', 100), field('', 200)] }).lines.length, 2)
  assert.equal(plan({ fields: [field('a', 100), field('b', 200)] }, ['of-the-page-itself']).lines.length, 2, 'a page that sends other names than its fields have')
  assert.equal(filledPicturePlan(places({ fields: [] }), new Set()), null)
})

test('fields that are not to be seen are counted, and with none of them there is no picture', () => {
  const there = { name: 'who', box: [300, 100, 200, 30] as const, around: null }, gone = { name: 'when', box: null, around: null }
  assert.equal(plan({ fields: [there, gone] }, ['who', 'when']).missing, 1)
  assert.equal(filledPicturePlan(places({ fields: [gone] }), new Set(['when'])), 'failed')
})

test('past the screen the page is drawn larger, never with something to cover on it, and never without end', () => {
  const far = (y: number) => ({ name: 'who', box: [300, y, 200, 30] as const, around: null })
  const long = plan({ scroll: [0, 50], fields: [far(100), far(1500)] })
  assert.deepEqual([long.beyond, long.part[3] > 1400, long.lines.length], [true, true, 2])
  const covered = plan({ fields: [far(100), far(1500)], covers: [[300, 800, 200, 30]] })
  assert.deepEqual([covered.beyond, covered.part[1] + covered.part[3] <= 700, covered.missing], [false, true, 1])
  const endless = plan({ fields: [far(100), far(9000)] })
  assert.deepEqual([endless.part[3], endless.missing], [FILLED_PICTURE_LIMITS.height, 1])
})

test('what is painted: a whole cover over a secret, a line around a field and its value left to be read', () => {
  const [w, h] = [200, 100]
  const bitmap = new Uint8Array(w * h * 4).fill(255)
  for (let x = 20; x < 60; x++) bitmap.set([0, 0, 0, 255], (30 * w + x) * 4) // the secret's own pixels
  for (let x = 120; x < 160; x++) bitmap.set([0, 0, 0, 255], (30 * w + x) * 4) // a value's
  paintFilledPicture(bitmap, w, h, { part: [50, 50, 100, 50], covers: [[60.3, 62.2, 19.5, 5.1]], lines: [[108, 60, 25, 10]] })
  const at = (x: number, y: number) => [...bitmap.slice((y * w + x) * 4, (y * w + x) * 4 + 3)]
  for (let x = 20; x < 60; x++) assert.notDeepEqual(at(x, 30), [0, 0, 0])
  assert.deepEqual([at(19, 24), at(60, 35)], [at(30, 30), at(30, 30)], 'outwards to whole pixels')
  assert.deepEqual(at(140, 30), [0, 0, 0])
  assert.deepEqual([at(115, 20), at(140, 17)], [[0xea, 0xb0, 0x6c], [0xea, 0xb0, 0x6c]])
})

/** A page as main's own world finds it; each element stands where its `data-at` says. */
function open(body: string) {
  const w = new JSDOM(`<!doctype html><body>${body}</body>`, { runScripts: 'outside-only', url: 'https://op.test/' }).window
  w.Element.prototype.getBoundingClientRect = function () {
    const [x, y, width, height] = (this.getAttribute('data-at') ?? '0,0,500,500').split(',').map(Number)
    return { left: x, top: y, width, height, right: x + width, bottom: y + height, x, y } as DOMRect
  }
  const doc = w.document
  const type = (id: string, value: string) => {
    ;(w as unknown as Record<string, unknown>).__acbBrowse = [doc.getElementById(id)]
    w.eval(browserEnteringScript({ do: 'enter', ref: 0, text: value }))
    ;(doc.getElementById(id) as HTMLInputElement).value = value
    ;(w as unknown as { __acbEntered: { took(words: string): unknown } }).__acbEntered.took('')
  }
  return { doc, w, type, text: () => w.eval(BROWSER_FILLED_PLACES_SCRIPT) as string, read: () => readFilledPlaces(w.eval(BROWSER_FILLED_PLACES_SCRIPT)) }
}

test('a secret is covered by every way the card knows one: its kind, its name, and each way a page writes a heading', () => {
  const at = 'data-at="10,10,50,20"'
  for (const secret of [
    `<input type="password" ${at}>`, `<input name="user_password" ${at}>`, `<input autocomplete="one-time-code" ${at}>`, `<input autocomplete="billing cc-number" ${at}>`,
    `<label>暗証番号<input name="x" ${at}></label>`, `<table><tr><th>パスワード</th><td><input name="x" ${at}></td></tr></table>`, `<dl><dt>パスワード</dt><dd><input name="x" ${at}></dd></dl>`,
    `<span id="h">トークン</span><input aria-labelledby="h" ${at}>`, `<input placeholder="パスコード" ${at}>`, `<input title="APIキー" ${at}>`, `<label>暗証番号<input aria-label="番号" ${at}></label>`,
    `<iframe ${at}></iframe>`,
  ]) {
    const p = open(`<input id="a" name="who" data-at="100,100,200,30">${secret}`)
    p.type('a', '見本')
    assert.deepEqual(p.read()?.covers, [[10, 10, 50, 20]], secret)
  }
  const shadow = open('<input id="a" data-at="100,100,200,30"><x-box id="s"></x-box>')
  shadow.doc.getElementById('s')!.attachShadow({ mode: 'open' }).innerHTML = `<input type="password" ${at}>`
  shadow.type('a', '見本')
  assert.deepEqual(shadow.read()?.covers, [[10, 10, 50, 20]])
  const plain = open(`<input id="a" data-at="100,100,200,30"><label>氏名<input name="passenger_name" ${at}></label>`)
  plain.type('a', '見本')
  assert.deepEqual(plain.read()?.covers, [])
})

test('only a field that still holds what the AI put in it is drawn around, and no value leaves the page', () => {
  const p = open('<input id="a" name="who" data-at="100,100,200,30"><input id="b" data-at="100,200,200,30" value="前からの値">')
  assert.deepEqual(p.read()?.fields, [], 'nothing was put in')
  p.type('a', '見本 花子')
  assert.deepEqual(p.read()?.fields.map(f => [f.name, f.box]), [['who', [100, 100, 200, 30]]])
  assert.equal(/見本|前からの値/.test(p.text()), false)
  ;(p.doc.getElementById('a') as HTMLInputElement).value = '別の人'
  assert.deepEqual(p.read()?.fields.map(f => f.box), [null])
})

test('a tick the page took back is not drawn as one the AI made', () => {
  const p = open('<input type="checkbox" id="c" name="ok" value="1" data-at="100,100,20,20">')
  const box = p.doc.getElementById('c') as HTMLInputElement
  ;(p.w as unknown as Record<string, unknown>).__acbBrowse = [box]
  p.w.eval(browserEnteringScript({ do: 'press', ref: 0 }))
  box.checked = true
  ;(p.w as unknown as { __acbEntered: { took(words: string): unknown } }).__acbEntered.took('')
  assert.deepEqual(p.read()?.fields.map(f => f.box), [[100, 100, 20, 20]])
  box.checked = false
  assert.deepEqual(p.read()?.fields.map(f => f.box), [null])
})

test('a field scrolled out of its box is counted, not said to be on the picture', () => {
  const p = open('<div style="overflow:auto" data-at="0,0,500,90"><input id="a" data-at="100,100,200,30"></div>')
  p.type('a', '見本')
  assert.deepEqual(p.read()?.fields.map(f => f.box), [null])
})

test('what is out of shape is no picture: nothing is covered by guess', () => {
  const good = JSON.parse(open('<input id="a">').text()) as Record<string, unknown>
  assert.ok(readFilledPlaces(JSON.stringify(good)))
  for (const bad of [null, 'null', '{', JSON.stringify({ ...good, hidden: undefined }), JSON.stringify({ ...good, hidden: [{ whole: true, box: [1, 2, 3], names: [] }] }), JSON.stringify({ ...good, view: [0, 10] })]) assert.equal(readFilledPlaces(bad), null)
  const screen = { mediaType: 'image/jpeg', base64: 'AAAA' }
  assert.deepEqual(readFilledPicture({ screen, missing: 1 }), { screen, missing: 1 })
  for (const bad of [{ screen }, { screen, missing: -1 }, { screen, missing: 0, path: '/x' }, { screen: { ...screen, mediaType: 'image/svg+xml' }, missing: 0 }, 'x', null]) assert.equal(readFilledPicture(bad), null)
})

/** What the page's own connection answers: a drawing, and a page with no closed part. */
const drawn = (method: string): unknown => (method === 'Page.captureScreenshot' ? { data: 'AAAA' } : method === 'DOM.getDocument' ? { root: { localName: '' } } : {})
/** A window whose page holds a write, its fields standing where `at` says at each asking. */
async function held(at: () => unknown) {
  const held: HeldPageWrite[] = []
  const w = await operated({ holdWrite: h => { held.push(h); return new Promise(() => {}) }, neverRead: () => false })
  w.contents.world = code => (code === BROWSER_FILLED_PLACES_SCRIPT ? JSON.stringify(at()) : null)
  w.contents.debugger.answers = drawn
  w.contents.debugger.tells('Fetch.requestPaused', { requestId: 'a', request: { url: 'https://op.test/save', method: 'POST', headers: {}, postData: 'who=a' }, resourceType: 'XHR' })
  w.contents.debugger.tells('Fetch.requestPaused', { requestId: 'a', request: {}, responseErrorReason: 'UnsafePort' })
  await until(() => held.length > 0)
  const shots = () => w.contents.debugger.sent.filter(c => c.method === 'Page.captureScreenshot')
  return { w, shots, picture: () => held[0].page!.picture!(new Set(['who'])) }
}
const raw = (y = 100) => ({ view: [1000, 700], scroll: [0, 40], fields: [{ name: 'who', box: [300, y, 200, 30], around: null }], hidden: [] })

test('the picture is of the page that holds the write, as it stood before and after; one that moves is taken once more, then none', async () => {
  const still = await held(() => raw())
  assert.deepEqual(await still.picture(), { screen: { mediaType: 'image/jpeg', base64: Buffer.from('jpeg').toString('base64') }, missing: 0 })
  assert.equal(still.shots().length, 1)
  still.w.window.close()
  let y = 100
  const moving = await held(() => raw(y++))
  assert.equal(await moving.picture(), 'failed')
  assert.equal(moving.shots().length, 2)
  moving.w.window.close()
  let asked = 0
  const once = await held(() => raw(asked++ === 0 ? 100 : 200))
  assert.notEqual(await once.picture(), 'failed')
  once.w.window.close()
})

test('past the screen the part is asked for by its place in the document; a zoomed page gives none there', async () => {
  const far = { ...raw(), fields: [...raw().fields, { name: 'who', box: [300, 1500, 200, 30], around: null }] }
  const w = await held(() => far)
  assert.notEqual(await w.picture(), 'failed')
  const [{ params }] = w.shots()
  assert.equal(params.captureBeyondViewport, true)
  assert.deepEqual(params.clip, { x: 8, y: 48, width: 664, height: 1574, scale: 1 })
  w.w.contents.zoom = 1.25
  assert.equal(await w.picture(), 'failed')
  assert.equal(w.shots().length, 1)
  w.w.window.close()
})

test('every field inside a closed part of the page is covered, a part with other children and a plain element\'s too; one whose place is not known gives no picture', async () => {
  const input = (backendNodeId: number) => ({ localName: 'input', backendNodeId })
  const root = { localName: 'html', children: [
    input(1),
    { localName: 'x-login', children: [{ localName: 'span' }], shadowRoots: [{ shadowRootType: 'closed', children: [{ localName: 'p', children: [input(2)] }, { localName: 'x-in', shadowRoots: [{ shadowRootType: 'open', children: [input(3)] }] }] }] },
    { localName: 'div', shadowRoots: [{ shadowRootType: 'closed', children: [{ localName: 'iframe', backendNodeId: 4 }] }] },
    { localName: 'x-open', shadowRoots: [{ shadowRootType: 'open', children: [input(5)] }] },
    { localName: 'video', shadowRoots: [{ shadowRootType: 'user-agent', children: [input(6)] }] },
  ] }
  assert.deepEqual(closedFieldNodes(root), [2, 3, 4])
  for (const bad of [undefined, null, 'x', { children: [null] }]) assert.equal(closedFieldNodes(bad), null)
  const w = await held(() => raw())
  let box: unknown = { model: { border: [300, 150, 360, 150, 360, 170, 300, 170] } }
  w.w.contents.debugger.answers = method => (method === 'DOM.getDocument' ? { root } : method === 'DOM.getBoxModel' ? box : drawn(method))
  w.w.contents.zoom = 1.25
  assert.equal(await w.picture(), 'failed', 'a zoomed page\'s places are not told alike by both')
  w.w.contents.zoom = 1
  assert.notEqual(await w.picture(), 'failed')
  assert.deepEqual(w.w.contents.debugger.sent.filter(c => c.method === 'DOM.getBoxModel').slice(0, 3).map(c => c.params), [2, 3, 4].map(backendNodeId => ({ backendNodeId })))
  const shots = w.shots().length
  // It moved between the two readings, each time.
  let x = 0
  w.w.contents.debugger.answers = method => (method === 'DOM.getDocument' ? { root } : method === 'DOM.getBoxModel' ? { model: { border: [++x, 150, 360, 150, 360, 170, x, 170] } } : drawn(method))
  assert.equal(await w.picture(), 'failed')
  const moved = w.shots().length
  assert.equal(moved, shots + 2)
  box = null
  w.w.contents.debugger.answers = method => (method === 'DOM.getDocument' ? { root } : method === 'DOM.getBoxModel' ? box : drawn(method))
  assert.equal(await w.picture(), 'failed')
  w.w.contents.debugger.answers = method => (method === 'DOM.getDocument' ? null : drawn(method))
  assert.equal(await w.picture(), 'failed')
  assert.equal(w.shots().length, moved, 'none is even drawn')
  w.w.window.close()
})

test('a page that went on, or a drawing that does not come, gives no picture and keeps nobody waiting', { timeout: 10_000 }, async () => {
  const gone = await held(() => raw())
  gone.w.contents.debugger.answers = method => { if (method === 'Page.captureScreenshot') gone.w.contents.emit('did-navigate', {}, 'https://op.test/next'); return drawn(method) }
  assert.equal(await gone.picture(), 'failed')
  gone.w.window.close()
  const hung = await held(() => raw())
  hung.w.contents.debugger.answers = method => (method === 'Page.captureScreenshot' ? new Promise(() => {}) : drawn(method))
  const began = performance.now()
  assert.equal(await hung.picture(), 'failed')
  assert.ok(performance.now() - began < FILLED_PICTURE_LIMITS.ms + 1_000)
  hung.w.window.close()
  const nothing = await held(() => ({ ...raw(), fields: [] }))
  assert.equal(await nothing.picture(), null)
  assert.equal(nothing.shots().length, 0)
  nothing.w.window.close()
})
