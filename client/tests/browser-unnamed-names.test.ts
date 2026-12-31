/**
 * A control the page attached no name to (no label, aria, placeholder, title or name) is given none by us: its name never
 * changes with the words around it, whatever they are and however they are laid out (owner decision 2026-12-28: which
 * words belong to which control is the operator's judgment, made from the screen; code does not assert it).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserPageSnapshot } from '../shared/browser-browse'

/** `say` gives the words of each place around the controls: the same page, only its words differ. */
const layouts = (say: () => string): Record<string, string> => ({
  'a column beside': `<div><div>${say()}</div><div><input></div></div><div><div>${say()}</div><div><input></div></div>`,
  'a line above': `<div><p>${say()}</p><input></div><div><p>${say()}</p><textarea></textarea></div>`,
  'flat': `<div><h2>${say()}</h2><p>${say()}</p><input><span>${say()}</span><input><small>${say()}</small></div>`,
  'a table': `<table><tr><th>${say()}</th><th>${say()}</th></tr><tr><td><input></td><td><input></td></tr><tr><td>${say()}</td><td><select><option>a</option></select></td></tr></table>`,
  'terms': `<dl><dt>${say()}</dt><dd><input></dd></dl>`,
  'ticks': `<div><p>${say()}</p><label><input type="checkbox"></label><input type="radio"><div>${say()}</div></div>`,
})

function namesOf(body: string): string[] {
  const w = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: 'https://app.example.test/form' }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  w.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 }) as DOMRect
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => null
  return readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), 'app.example.test')!.elements.filter(e => e.role !== 'item').map(e => `${e.role}:${e.name}`)
}

test('the words around a control never become or change its name', () => {
  const sayings = [() => '', () => '品名', () => '必須', () => '0/100', () => '申請者 架空 一郎', () => 'あ'.repeat(80), (n => () => `見出し${n++}`)(0)]
  for (const layout of Object.keys(layouts(sayings[0]))) {
    const bare = namesOf(layouts(sayings[0])[layout])
    assert.ok(bare.length > 0, layout)
    assert.deepEqual(bare.map(n => n.split(':')[1]), bare.map(() => ''), `${layout}: nothing attached, no name`)
    for (const say of sayings) assert.deepEqual(namesOf(layouts(say)[layout]), bare, `${layout}: ${say()}`)
  }
})
