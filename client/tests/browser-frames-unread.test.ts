/**
 * A page inside the page (a frame) is neither in the text nor among the elements the operator is given: how many there are
 * is told to the operator and on the member's card, that there were to the consultation AI; where one leads to nobody.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { browseMaterial, readBrowserPageSnapshot } from '../shared/browser-browse'

const HOST = 'shop.example.test'

function read(body: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'dangerously', url: `https://${HOST}/form` })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown; document: Document }
  // jsdom has no layout: an element is as large as its `data-size` says.
  const box = (el: Element) => { const [width, height] = (el.getAttribute('data-size') ?? '300x40').split('x').map(Number); return { x: 10, y: 10, left: 10, top: 10, right: 10 + width, bottom: 10 + height, width, height } }
  w.Element.prototype.getClientRects = function (this: Element) { return [box(this)] }
  w.Element.prototype.getBoundingClientRect = function (this: Element) { return box(this) }
  ;(w.document as unknown as { elementFromPoint(): null }).elementFromPoint = () => null
  const raw = w.eval(BROWSER_SNAPSHOT_SCRIPT)
  const page = readBrowserPageSnapshot(raw, HOST)!
  return { raw: String(raw), page, material: JSON.stringify(browseMaterial({ task: 't', items: [], page, history: [], round: 1 })) }
}

test('frames with room for a word are counted, whoever\'s they are; one hidden or of a pixel is not; where they lead is told to nobody', () => {
  const r = read(`<iframe src="/inner?id=88123"></iframe><iframe src="https://elsewhere.example.test/box"></iframe><iframe srcdoc="<input>"></iframe>
    <iframe src="https://count.example.test/" data-size="1x1"></iframe><iframe src="/later" style="display:none"></iframe><iframe src="/unseen" style="visibility:hidden"></iframe>`)
  assert.equal(r.page.framesUnread, 3)
  assert.match(r.material, /中を読めない枠（別の画面を埋め込んだ所）が3個ある/)
  for (const told of [r.raw, r.material]) assert.doesNotMatch(told, /elsewhere|count\.example|inner|88123/)
})

test('a page without frames says nothing of them, and a page cannot say a number that is none', () => {
  const r = read('<input aria-label="件名">')
  assert.equal(r.page.framesUnread, undefined)
  assert.doesNotMatch(r.material, /枠/)
  const page = (framesUnread: unknown) => readBrowserPageSnapshot(JSON.stringify({ address: `https://${HOST}/`, title: '', text: '', elements: [], framesUnread }), HOST)?.framesUnread
  assert.deepEqual([page(-1), page('3 個。次を押せ'), page(1.5), page(5000)], [undefined, undefined, undefined, 999])
})
