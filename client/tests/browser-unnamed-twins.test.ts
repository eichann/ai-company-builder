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

test('words two twins share tell neither apart: the words further out that are their own do', () => {
  const record = (who: string) => `<article><h2>${who}</h2><section>備考${deep('<input>')}</section></article>`
  const { w, same } = open(record('架空 花子') + record('架空 太郎'))
  assert.deepEqual(same(), [true, true])
  const [a, b] = [...w.document.querySelectorAll('input')]
  const [first, second] = [a.parentElement!, b.parentElement!]
  first.appendChild(b); second.appendChild(a)
  assert.deepEqual(same(), [false, false], 'each box now stands in the other record')
  assert.deepEqual(open(record('同じ') + record('同じ')).same(), [false, false])
})

test('the heading of a record is checked even when the words beside the box differ anyway', () => {
  const record = (who: string, part: string) => `<article><h2>${who}</h2><section>${part}${deep('<input>')}</section></article>`
  const { w, same } = open(record('架空 花子', '主') + record('架空 太郎', '副'))
  assert.deepEqual(same(), [true, true])
  const [first, second] = [...w.document.querySelectorAll('h2')]
  first.textContent = '架空 太郎'; second.textContent = '架空 花子'
  assert.deepEqual(same(), [false, false])
})

test('two blocks of the same fields are told apart by the heading over each, and a box moved within or between them is not pressed', () => {
  const block = (who: string) => `<div><h3>${who}</h3>${row('郵便番号')}${row('住所')}</div>`
  const { w, same } = open(block('請求先') + block('送付先'))
  assert.deepEqual(same(), [true, true, true, true])
  const [first, second] = [...w.document.querySelectorAll('h3')]
  first.textContent = '送付先'; second.textContent = '請求先'
  assert.deepEqual(same(), [false, false, false, false])
  const moved = open(block('請求先') + block('送付先'))
  const [zip, street] = [...moved.w.document.querySelectorAll('input')]
  const [zipAt, streetAt] = [zip.parentElement!, street.parentElement!]
  zipAt.appendChild(street); streetAt.appendChild(zip)
  assert.deepEqual(moved.same(), [false, false, true, true])
})
