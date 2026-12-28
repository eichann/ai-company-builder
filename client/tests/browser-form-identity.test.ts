/**
 * Whether a control is still the one the operator saw (client/shared/browser-browse-script.ts `same`): in a form one is
 * filling, text the page writes by itself does not make it another thing; where the words around it say which thing it is —
 * a question asked in a dialog, a row or a list item, a card among twins, another title — they still do.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserPageSnapshot } from '../shared/browser-browse'

const HOST = 'app.example.test'

/** The page looked at, changed, and asked whether the control of this name is still what was seen. jsdom has no layout: everything shown has a box. */
function stillSame(body: string, name: string, change: (d: Document) => void, nth = 0, before?: (d: Document) => void): boolean {
  const w = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: `https://${HOST}/form` }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  w.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 }) as DOMRect
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => null
  before?.(w.document)
  const page = readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!
  const found = page.elements.filter(e => e.name === name)[nth]
  assert.ok(found, `no control named ${name}`)
  assert.equal(w.eval(`window.__acbAim.same(${found.ref})`), true, 'unchanged, it is the same')
  change(w.document)
  return w.eval(`window.__acbAim.same(${found.ref})`) as boolean
}
const set = (id: string, text: string) => (d: Document) => { d.getElementById(id)!.textContent = text }
const add = (id: string, html: string) => (d: Document) => { d.getElementById(id)!.insertAdjacentHTML('beforeend', html) }

const fields = '<div><label>件名<input name="title"></label></div><div><label>内容<textarea name="body"></textarea></label><span id="count">0/100</span><span id="err"></span></div>'
const dialog = (inner: string, more = '') => `<div role="dialog" aria-modal="true" id="dlg"><h2 id="h">新規申請</h2><div id="top">1 秒前に保存</div>${inner}<div class="ft" id="ft"><button type="button">確認へ</button></div>${more}</div>`

test('in a form one is filling, what the page writes by itself changes nothing', () => {
  const changes: Array<[string, (d: Document) => void]> = [
    ['a save time above the fields', set('top', '2 秒前に保存')],
    ['a character counter', set('count', '12/100')],
    ['a validation message after input', set('err', '入力してください')],
    ['a countdown', add('top', '<p>あと 29:59</p>')],
    ['a toast notice', add('dlg', '<div role="status">保存しました</div>')],
  ]
  for (const [what, change] of changes) {
    for (const [where, html] of [['dialog', dialog(fields)], ['<form>', `<form id="dlg"><div id="top">x</div>${fields}<div><button type="button">確認へ</button></div></form>`]]) {
      assert.equal(stillSame(html, '確認へ', change), true, `${what} (${where})`)
    }
  }
  // Choices that load late into another field.
  assert.equal(stillSame(dialog(`${fields}<select name="kind" id="sel" aria-label="区分"><option>-</option></select>`), '確認へ', add('sel', '<option>出張</option>')), true, 'late choices')
  // A full page with no <form>: the button stands in the container of the fields.
  assert.equal(stillSame(`<div id="page"><span id="top">1分前</span>${fields}<button type="button">確認へ</button></div>`, '確認へ', set('top', '2分前')), true, 'no form element')
})

test('where the words around a control say which thing it is, they still do', () => {
  const kept: Array<[string, string, string, (d: Document) => void]> = [
    ['a question asked in a dialog', '<div role="dialog"><h2>削除</h2><p id="q">見本A を削除しますか</p><button type="button">OK</button></div>', 'OK', set('q', '見本B を削除しますか')],
    ['a question with one box', '<div role="dialog"><p id="q">見本A を削除する理由</p><input name="why"><button type="button">OK</button></div>', 'OK', set('q', '見本B を削除する理由')],
    ['a question answered by radios of one name', '<div role="dialog"><p id="q">見本A を送りますか</p><label><input type="radio" name="a">はい</label><label><input type="radio" name="a">いいえ</label><button type="button">OK</button></div>', 'OK', set('q', '見本B を送りますか')],
    ['a record beside its one button in a form', `<form><input name="a"><input name="b"><div><span id="q">見本A</span><button type="button">削除</button></div></form>`, '削除', set('q', '見本B')],
    ['a question with two boxes to tick', '<div role="dialog"><p id="q">見本A を削除しますか</p><label><input type="checkbox" name="a">控え</label><label><input type="checkbox" name="b">通知</label><div><button type="button">OK</button></div></div>', 'OK', set('q', '見本B を削除しますか')],
    ['a table row\'s button', `<form><input name="a"><input name="b"><table><tbody><tr><td id="q">見本A</td><td><button type="button">削除</button></td></tr></tbody></table></form>`, '削除', set('q', '見本B')],
    ['a list item\'s button', `<form><input name="a"><input name="b"><ul><li><span id="q">見本A</span><button type="button">削除</button></li></ul></form>`, '削除', set('q', '見本B')],
    ['one of two cards with the same button', `<form><input name="a"><input name="b"><div><span id="q">見本A</span><button type="button">削除</button></div><div><span>見本C</span><button type="button">削除</button></div></form>`, '削除', set('q', '見本B')],
    ['a card outside any form', `<main><input name="q"><input name="f"><div><section><div><div><span id="q">見本A</span><button type="button">選ぶ</button></div></div></section></div></main>`, '選ぶ', set('q', '見本B')],
    ['another title', dialog(fields), '確認へ', set('h', '申請の削除')],
    ['a card\'s heading in a form', `<form><input name="a"><input name="b"><div><h3 id="q">見本A</h3><button type="button">選ぶ</button></div></form>`, '選ぶ', set('q', '見本B')],
    ['other fields under the same title', dialog(`<div id="f">${fields}</div>`), '確認へ', d => { d.getElementById('f')!.innerHTML = '<input name="x"><input name="y">' }],
    ['the fields gone (a confirmation in the same dialog)', dialog(`<div id="f">${fields}</div>`), '確認へ', set('f', '以下の内容で申請します')],
    ['the control\'s own words', dialog(fields), '確認へ', d => { d.querySelector('button')!.textContent = '削除' }],
  ]
  for (const [what, html, name, change] of kept) assert.equal(stillSame(html, name, change), false, what)
})

test('a form whose field is named like one of its methods is still looked at', () => {
  // A browser puts such a field in the method's place on the form; jsdom does not, so it is put there here.
  const html = `<form id="dlg"><input name="a"><input name="b"><button type="button">確認へ</button></form>`
  const shadow = (w: any) => { for (const m of ['querySelectorAll', 'querySelector', 'contains']) Object.defineProperty(w.getElementById('dlg'), m, { value: w.querySelector('input'), configurable: true }) }
  assert.equal(stillSame(html, '確認へ', () => {}, 0, shadow), true)
})
