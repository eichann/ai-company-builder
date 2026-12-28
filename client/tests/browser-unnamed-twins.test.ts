/**
 * Boxes that say nothing of themselves, deep in wrappers with their headings in another column: each is still the one it
 * was seen as (client/shared/browser-browse-script.ts), and one that shares all the words around it with a twin is not.
 * Nothing here names a box: which is which the operator reads off the screen.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserPageSnapshot } from '../shared/browser-browse'

function open(body: string) {
  const w = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: 'https://app.example.test/form' }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  w.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 }) as DOMRect
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => null
  const elements = readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), 'app.example.test')!.elements
  const same = () => elements.map(e => w.eval(`window.__acbAim.same(${e.ref})`))
  return { w, elements, same }
}
const deep = (inner: string) => '<div>'.repeat(5) + inner + '</div>'.repeat(5)
const row = (head: string) => `<div><div id="${head}">${head}</div><div>${deep('<input>')}</div></div>`

test('a box whose heading is far out is pressed, and no name is made up for it', () => {
  const { w, elements, same } = open(row('品名') + row('用途'))
  assert.deepEqual(elements.map(e => [e.name, e.row ?? '']), [['', ''], ['', '']])
  assert.deepEqual(same(), [true, true])
  w.document.getElementById('用途')!.textContent = '納品先'
  assert.deepEqual(same(), [true, false], 'the words it was told apart by changed')
})

test('twins that share every word around them are still not pressed', () => {
  assert.deepEqual(open(`<div><p>見本</p><div>${deep('<input>')}${deep('<input>')}</div></div>`).same(), [false, false])
  assert.deepEqual(open(deep('<input>') + deep('<input>')).same(), [false, false])
})
