/**
 * A form whose fields say nothing of themselves (client/shared/browser-browse-script.ts): the operator is told the heading the
 * layout gives each — a column, a cell, a term, a line above —, the group a choice belongs to, and never another field's.
 * Page words go to the operator only: the run's stored label stays empty.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserPageSnapshot } from '../shared/browser-browse'

const HOST = 'app.example.test'

/** jsdom has no layout: everything shown has a box; `cursor:pointer` in a style is read as it is written. */
function open(body: string) {
  const w = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: `https://${HOST}/form` }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  w.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 }) as DOMRect
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => null
  return { w, elements: readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!.elements }
}
const look = (body: string) => open(body).elements
const told = (body: string) => look(body).map(e => [e.role, e.name, e.row ?? ''])

test('a field with no name of its own takes the heading the layout gives it, in any of these shapes', () => {
  const shapes: Record<string, string> = {
    'a heading column': '<div><div>品名</div><div><div><x-box><input></x-box></div><p>書き方の説明</p></div></div><div><div>用途</div><div><input></div></div>',
    'a table': '<table><tr><th>品名</th><td><input></td></tr><tr><th>用途</th><td><input></td></tr></table>',
    'terms': '<dl><dt>品名</dt><dd><input></dd><dt>用途</dt><dd><input></dd></dl>',
    'a line above': '<div><p>品名</p><input><p>用途</p><input></div>',
    'words beside': '<div><span>品名</span><input></div><div>用途 <input></div>',
  }
  for (const [what, html] of Object.entries(shapes)) assert.deepEqual(told(html).map(e => e[1]), ['品名', '用途'], what)
})

test('no heading rather than another field\'s', () => {
  assert.deepEqual(told('<div><p>氏名</p><input><input></div>').map(e => e[1]), ['氏名', ''])
  // Wrappers of one tag are not one group: another field's heading never goes to a tick box, nor one dropdown's to the next.
  assert.deepEqual(told('<div><p>氏名</p><input></div><div><input type="checkbox" name="subscribe"></div>').map(e => e[1]), ['氏名', 'subscribe'])
  assert.deepEqual(told('<div><div><span>費用区分</span><div tabindex="0">選ぶ</div></div><div><div tabindex="0">決める</div></div></div>').map(e => e[2]), ['費用区分', ''])
  // Words after a radio are its own, not the next one's heading.
  assert.deepEqual(told('<div><p>緊急度</p><input type="radio" name="u">通常<input type="radio" name="u">至急</div>').map(e => e[1]), ['緊急度', '緊急度'])
  assert.deepEqual(told('<div><div>品名</div><div><input></div></div><div><div></div><div><input></div></div>').map(e => e[1]), ['品名', ''])
  assert.deepEqual(told(`<div><p>${'長い説明の文章です。'.repeat(10)}</p><input></div>`).map(e => e[1]), [''])
})

test('a choice is told with its group\'s heading, and lists that read alike are told apart by theirs', () => {
  const radios = (head: string, a: string, b: string) => `<div><div>${head}</div><div><x-radio style="cursor:pointer"><label><i tabindex="-1"></i>${a}</label></x-radio><x-radio style="cursor:pointer"><label><i tabindex="-1"></i>${b}</label></x-radio></div></div>`
  const list = (head: string) => `<div><div>${head}</div><div><x-select><div tabindex="0"><span>選んでください</span></div></x-select></div></div>`
  assert.deepEqual(told(radios('緊急度', '通常', '至急') + list('費用区分') + list('担当部署') + radios('支払方法', 'はい', 'いいえ')), [
    ['item', '通常', '緊急度'], ['item', '至急', '緊急度'], ['item', '選んでください', '費用区分'], ['item', '選んでください', '担当部署'], ['item', 'はい', '支払方法'], ['item', 'いいえ', '支払方法'],
  ])
})

test('the heading is page words: it is not the label the run keeps', () => {
  assert.deepEqual(look('<table><tr><th>見本商事 様</th><td><input></td></tr></table>').map(e => [e.name, e.logLabel]), [['見本商事 様', '']])
})

test('a choice whose group heading changed is not the one that was seen', () => {
  const { w, elements } = open('<div><p id="h">見本A を削除しますか</p><div><label><input type="radio" name="a">はい</label><label><input type="radio" name="a">いいえ</label></div></div>')
  const yes = elements.find(e => e.name === 'はい')!
  assert.equal(yes.row, '見本A を削除しますか')
  assert.equal(w.eval(`window.__acbAim.same(${yes.ref})`), true)
  w.document.getElementById('h')!.textContent = '見本B を削除しますか'
  assert.equal(w.eval(`window.__acbAim.same(${yes.ref})`), false)
})
