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
  // `data-off`: scrolled away above.
  w.Element.prototype.getBoundingClientRect = function (this: Element) { const y = this.hasAttribute('data-off') ? -500 : 10; return { x: 10, y, left: 10, top: y, right: 210, bottom: y + 30, width: 200, height: 30 } as DOMRect }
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
    'a line above': '<div><div><p>品名</p><input></div><div><p>用途</p><input></div></div>',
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
  // (their shared `name` repeats, so the row is the surrounding words, the heading among them)
  assert.deepEqual(told('<div><p>緊急度</p><input type="radio" name="u">通常<input type="radio" name="u">至急</div>').map(e => e[2]), ['緊急度通常至急', '緊急度通常至急'])
  assert.deepEqual(told('<div><div>品名</div><div><input></div></div><div><div></div><div><input></div></div>').map(e => e[1]), ['品名', ''])
  assert.deepEqual(told(`<div><p>${'長い説明の文章です。'.repeat(10)}</p><input></div>`).map(e => e[1]), [''])
})

test('a choice is told with its group\'s heading, and lists that read alike are told apart by theirs', () => {
  const radios = (head: string, a: string, b: string) => `<div><div>${head}</div><div><x-radio style="cursor:pointer"><label><i tabindex="-1"></i>${a}</label></x-radio><x-radio style="cursor:pointer"><label><i tabindex="-1"></i>${b}</label></x-radio></div></div>`
  const list = (head: string) => `<div><div>${head}</div><div><x-select><div tabindex="0"><span>選んでください</span></div></x-select></div></div>`
  assert.deepEqual(told(radios('緊急度', '通常', '至急') + list('費用区分') + list('担当部署') + radios('支払方法', 'はい', 'いいえ')), [
    ['item', '通常', '緊急度'], ['item', '至急', '緊急度'], ['item', '選んでください', '費用区分選んでください'], ['item', '選んでください', '担当部署選んでください'], ['item', 'はい', '支払方法'], ['item', 'いいえ', '支払方法'],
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

// Independent review of #2357: each of these gave a control a wrong name, or made one pressable that was not.
test('words that may be another field\'s, or nobody\'s, are no name', () => {
  const names = (html: string) => look(html).map(e => e.name)
  assert.deepEqual(names('<div><p>金額</p><input>円<input></div>'), ['金額', ''], 'a unit after a field')
  assert.deepEqual(names('<div><input><small>姓</small><input><small>名</small></div>'), ['', ''], 'words after their fields')
  assert.deepEqual(names('<div>期間 <input> 〜 <input></div>'), ['期間', ''], 'a range')
  assert.deepEqual(names('<div><div><span style="opacity:0">隠し文</span><input></div></div>'), [''], 'transparent words')
  assert.deepEqual(names('<div><span>0/100</span><input></div>'), [''], 'a counter')
  assert.deepEqual(names('<table><tr><th>氏名</th><th>住所</th></tr><tr><td><input></td><td><input></td></tr></table>'), ['', ''], 'a header row')
  assert.deepEqual(names('<div><h2>申請者</h2><div><input></div><div><input></div></div>'), ['', ''], 'a title over several fields')
  assert.deepEqual(names('<div><div><span>必須</span><input></div></div><div><div><span>必須</span><input></div></div>'), ['', ''], 'one word for two fields')
  assert.deepEqual(names('<div><label for="email">Email</label><input></div><input id="email" aria-label="x">'), ['', 'x'], 'another field\'s label')
  assert.deepEqual(names('<div><span>USD</span><input name="amount"></div>'), ['amount'], 'the field\'s own name stays')
  assert.deepEqual(names('<div><span style="clip-path:inset(100%)">削除する</span><input></div>'), [''], 'clipped words')
  assert.deepEqual(names('<div><span style="font-size:0px">削除する</span><input></div>'), [''], 'words of no size')
})

test('a badge inside the field\'s cell does not take the place of the field\'s own heading', () => {
  const row = (head: string) => `<div><div>${head}</div><div><span>必須</span><input></div></div>`
  assert.deepEqual(look(row('品名') + row('用途')).map(e => e.name), ['品名 必須', '用途 必須'])
})

test('a field the list leaves out still ends a heading: its words never go to the next one', () => {
  const names = look('<div><p>氏名</p><input></div><div><input></div>' + '<div><button>b</button></div>'.repeat(400)).filter(e => e.role === 'textbox').map(e => e.name)
  assert.deepEqual(names.filter(n => n === '氏名').length <= 1, true)
  // The named field is off the screen, so the cap leaves it out: the next one stays nameless.
  assert.deepEqual(look('<div><p>氏名</p><input data-off></div><div><input></div>' + '<div><button>b</button></div>'.repeat(400)).filter(e => e.role === 'textbox').map(e => e.name), [''])
})

test('same-named controls keep the words around them', () => {
  const cards = ['見本A', '見本B'].map(n => `<div><div>${n}</div><div>未対応</div><div style="cursor:pointer">削除</div></div>`).join('')
  assert.deepEqual(look(cards).map(e => e.row), ['見本A未対応削除', '見本B未対応削除'])
  assert.deepEqual(look(cards).map(e => /見本[AB]/.exec(e.row ?? '')?.[0]), ['見本A', '見本B'])
  const ticks = ['見本A', '見本B'].map(n => `<div><b>${n}</b><span>未対応</span><input type="checkbox" aria-label="選ぶ"></div>`).join('')
  assert.deepEqual(look(ticks).map(e => /見本[AB]/.exec(e.row ?? '')?.[0]), ['見本A', '見本B'])
})

test('twins with no words around them are not pressed, whatever heading stands further out', () => {
  const deep = (s: string) => '<div>'.repeat(5) + s + '</div>'.repeat(5)
  const { w, elements } = open(`<div><p>見本</p><div>${deep('<input type="checkbox" aria-label="x">')}${deep('<input type="checkbox" aria-label="x">')}</div></div>`)
  assert.deepEqual(elements.map(e => w.eval(`window.__acbAim.same(${e.ref})`)), [false, false])
})
