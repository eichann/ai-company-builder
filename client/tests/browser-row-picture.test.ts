/** A row's picture (shared/browser-row-picture.ts): what was read off it must be in its own words; the answer that asks for one. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { browserRowScript, readRowPlace, rowSays, type RowAt } from '../shared/browser-row-picture'
import { parseBrowseAnswer, readBrowserPageSnapshot } from '../shared/browser-browse'

test('the day and the amount read off a row are in the row, each as a word of its own, sign and all', () => {
  const row = '2026/12/03\tみほん商店\t1,200円'
  assert.deepEqual(rowSays(row, { date: '2026-12-03', amount: 1200 }), { dateSure: true, amountSure: true })
  for (const text of ['12月3日 1,200', '12/3 ¥1200', '12/3 ￥ 1,200']) assert.ok(rowSays(text, { date: '2026-12-03', amount: 1200 }), text)
  for (const claim of [{ date: '2026-12-04', amount: null }, { date: '2025-12-03', amount: null }, { date: null, amount: 200 }, { date: null, amount: 12 }, { date: null, amount: 2026 }, { date: '2026-12-03', amount: 1300 }, { date: null, amount: -1200 }]) assert.equal(rowSays(row, claim), null, JSON.stringify(claim))
  for (const back of ['返金 -1,200', '返金 ▲1,200円', '返金 −¥1,200', '返金 - 1,200']) {
    assert.ok(rowSays(back, { date: null, amount: -1200 }), back)
    assert.equal(rowSays(back, { date: null, amount: 1200 }), null, back)
  }
  // A number that is part of a card number, a code or a name is no amount.
  for (const text of ['カード ****-1200', 'カード 4111 1111 1111 1200', 'No.1200', 'A1200', '1200-5']) assert.equal(rowSays(text, { date: null, amount: 1200 }), null, text)
})

test('with another number beside it (a balance), which is the amount is not for the app to say', () => {
  for (const amount of [98000, 1200]) assert.equal(rowSays('12/3 みほん商店 1,200円 残高 98,000円', { date: null, amount })?.amountSure, false)
})

/** The script on a page with no layout: every element stands where the test says, and what is on top is what it says. */
function onPage(html: string, at: RowAt, more: { top?: string } = {}) {
  const dom = new JSDOM(html, { runScripts: 'outside-only' })
  const w = dom.window as unknown as Window & typeof globalThis & { __acbBrowse: unknown[]; eval(code: string): unknown }
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  w.HTMLElement.prototype.scrollIntoView = () => {}
  w.Element.prototype.getBoundingClientRect = () => ({ left: 10, top: 10, width: 500, height: 30 }) as DOMRect
  w.__acbBrowse = [null, ...w.document.querySelectorAll('[data-ref]')]
  w.document.elementFromPoint = () => w.document.querySelector(more.top ?? '#row')
  return JSON.parse(w.eval(browserRowScript(at)) as string) as null | { no?: string; text?: string; hidden?: Array<{ whole: boolean }> }
}
const TABLE = '<table><tr id="row"><td data-ref>みほん商店</td><td>1,200</td><td><input type="password"></td></tr><tr><td>ほかの店</td></tr></table><p data-ref id="box">合計</p><div id="over">!</div>'

test('one row and nothing else, named by number or by words alike', () => {
  for (const at of [{ ref: 1 }, { words: 'みほん' }]) assert.match(onPage(TABLE, at)!.text!, /みほん商店/)
  assert.equal(onPage(TABLE, { ref: 2 }), null, 'a box outside any row')
  assert.equal(onPage(TABLE, { words: '店' }), null, 'two rows have them')
  const nested = '<ul><li id="row"><span data-ref>明細</span><ul><li>内訳</li></ul></li></ul>'
  assert.equal(onPage(nested, { ref: 1 }), null)
  assert.equal(onPage(nested, { words: '明細' }), null)
})

test('nothing lies over what is pictured, and what holds a secret is told to be covered', () => {
  assert.equal(onPage(TABLE, { ref: 1 }, { top: '#over' })!.no, 'covered')
  assert.equal(onPage(TABLE, { ref: 1 })!.hidden![0]!.whole, true)
})

test('a row is taken only with everything to be covered known', () => {
  const whole = { view: [800, 600], box: [0, 0, 600, 40], text: 'a', hidden: [{ whole: false, names: ['暗証番号'], box: [1, 1, 50, 20] }, { whole: false, names: ['個数'], box: [60, 1, 50, 20] }] }
  assert.deepEqual(readRowPlace(JSON.stringify(whole))?.covers, [[1, 1, 50, 20]])
  for (const bad of [{ ...whole, hidden: undefined }, { ...whole, box: [0, 0] }, { no: 'covered' }, null]) assert.equal(readRowPlace(JSON.stringify(bad)), null)
})

test('the answer names the row by one of the two, and says what was read off it', () => {
  const snapshot = readBrowserPageSnapshot(JSON.stringify({ address: 'https://op.test/', title: 't', text: 'x', truncated: false, elements: [{ ref: 1, role: 'link', name: '明細' }] }), 'op.test')!
  const read = (more: object) => parseBrowseAnswer(JSON.stringify({ do: 'keep_row', ...more }), { snapshot, items: 0 })
  assert.ok('answer' in read({ ref: 1, amount: 1200 }))
  assert.ok('answer' in read({ words: 'みほん商店', date: '2026-12-03' }))
  for (const bad of [{ amount: 1 }, { ref: 1, words: 'a', amount: 1 }, { ref: 9, amount: 1 }, { ref: 1 }, { ref: 1, date: '12/3' }, { words: ' ', amount: 1 }]) assert.ok('problem' in read(bad), JSON.stringify(bad))
})

test('a day without its year is not for certain, nor an amount of another money or paid in parts; each by itself', () => {
  const said = (text: string) => rowSays(text, { date: '2026-12-03', amount: 1200 })
  assert.deepEqual(said('2026/12/3 みほん商店 1,200円'), { dateSure: true, amountSure: true })
  for (const text of ['12/3 みほん商店 1,200円', '2026/12/3 利用 2026/12/27 支払 1,200円']) assert.deepEqual(said(text), { dateSure: false, amountSure: true }, text)
  for (const text of ['2026/12/3 みほん商店 USD 1200', '2026/12/3 みほん商店 1200 ドル', '2026/12/3 みほん商店 1200ドル', '2026/12/3 みほん商店 $1,200', '2026/12/3 みほん商店 分割払い 1,200円', '2026/12/3 みほん商店 3回払 1,200円']) assert.deepEqual(said(text), { dateSure: true, amountSure: false }, text)
})

test('an amount is for certain only where the row itself says yen, and no scale', () => {
  const sure = (text: string, amount = 3) => rowSays(text, { date: null, amount })?.amountSure
  for (const text of ['¥3', '3円', '3 円', '￥ 3']) assert.equal(sure(text), true, text)
  for (const text of ['3', '受付 3 件', '個数 3', '請求額 3 万円', '¥3 万', '単位：千円 3円']) assert.equal(sure(text), false, text)
})

test('a row with no day and no amount is named by its words alone; by an element, something has to be read off it', () => {
  assert.deepEqual(rowSays('R-0001 受付済み', { date: null, amount: null }), { dateSure: true, amountSure: true })
  const snapshot = readBrowserPageSnapshot(JSON.stringify({ address: 'https://op.test/', title: 't', text: 'x', truncated: false, elements: [{ ref: 1, role: 'link', name: '明細' }] }), 'op.test')!
  const read = (more: object) => parseBrowseAnswer(JSON.stringify({ do: 'keep_row', ...more }), { snapshot, items: 0 })
  assert.ok('answer' in read({ words: 'R-0001' }))
  assert.ok('problem' in read({ ref: 1 }))
})
