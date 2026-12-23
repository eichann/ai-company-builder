// What a tick box, radio, switch or option is now, as the operator sees it (client/shared/browser-browse-script.ts
// `stateOf` / `stateNow`, client/shared/browser-browse.ts): the forms many sites draw themselves (Google Forms among
// them) say it only in aria-checked / aria-selected. Without it every such radio read as "not ticked", and an operator
// pressing it again would un-tick what the person asked for.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT, browseStateScript } from '../shared/browser-browse-script'
import { browseHistoryEntry, browseMaterial, readBrowserPageSnapshot, readBrowserState } from '../shared/browser-browse'

const HOST = 'forms.example.test'

function page(body: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${body}<script>
    function tog(el){el.setAttribute('aria-checked',el.getAttribute('aria-checked')==='true'?'false':'true')}
  </script></body></html>`, { runScripts: 'dangerously', url: `https://${HOST}/form` })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown; document: Document }
  // jsdom has no layout: every element a small box on screen unless hidden.
  const box = { x: 10, y: 10, left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }
  w.Element.prototype.getClientRects = function (this: { closest(s: string): unknown }) { return this.closest('[hidden]') ? [] : [box] }
  w.Element.prototype.getBoundingClientRect = function () { return box }
  ;(w.document as unknown as { elementFromPoint(): null }).elementFromPoint = () => null
  const snap = () => readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!
  return { w, snap }
}
const by = (s: ReturnType<ReturnType<typeof page>['snap']>, name: string) => s.elements.find(e => e.name === name)!

test('a radio, tick box or switch the page draws itself shows its state; an option its being chosen; native fields as before', () => {
  const { snap } = page(`
    <div role="radio" aria-checked="true" aria-label="会場" tabindex="0"></div>
    <div role="radio" aria-checked="false" aria-label="オンライン" tabindex="0"></div>
    <div role="checkbox" aria-checked="true" aria-label="営業" tabindex="0"></div>
    <div role="switch" aria-checked="false" aria-label="通知" tabindex="0"></div>
    <button role="switch" aria-checked="true" aria-label="自動で保存"></button>
    <div role="checkbox" aria-label="言わない" tabindex="0"></div>
    <div role="listbox"><div role="option" aria-selected="true" aria-label="東日本"></div><div role="option" aria-selected="false" aria-label="西日本"></div></div>
    <input type="checkbox" checked aria-label="同意する">`)
  const s = snap()
  assert.equal(by(s, '会場').checked, true)
  assert.equal(by(s, 'オンライン').checked, false)
  assert.equal(by(s, '営業').checked, true)
  assert.deepEqual([by(s, '通知').role, by(s, '通知').checked], ['checkbox', false], 'a switch is a tick box')
  assert.deepEqual([by(s, '自動で保存').role, by(s, '自動で保存').checked], ['checkbox', true], 'a switch drawn on a button too')
  assert.equal(by(s, '言わない').checked, undefined, 'not said: not guessed')
  assert.equal(by(s, '東日本').selected, true)
  assert.equal(by(s, '西日本').selected, false)
  assert.equal(by(s, '同意する').checked, true)
  // The operator's material carries both.
  const m = browseMaterial({ task: 't', items: [], page: s, history: [], round: 1 }) as { page: { elements: Array<{ name: unknown; checked?: boolean; selected?: boolean }> } }
  const named = (n: string) => m.page.elements.find(e => JSON.stringify(e.name).includes(n))!
  assert.equal(named('会場').checked, true)
  assert.equal(named('東日本').selected, true)
})

test('after a press the state is read again and told in the history\'s own words: a second press would un-tick it', () => {
  const { w, snap } = page('<div role="checkbox" aria-checked="false" aria-label="経理" tabindex="0" onclick="tog(this)"></div>')
  const ref = by(snap(), '経理').ref
  ;(w.document.querySelector('[role=checkbox]') as HTMLElement).click()
  const state = readBrowserState(w.eval(browseStateScript(ref)))
  assert.deepEqual(state, { role: 'checkbox', on: true })
  assert.equal(browseHistoryEntry({ do: 'click', ref }, { outcome: 'ok', state }).state, 'now-ticked')
  ;(w.document.querySelector('[role=checkbox]') as HTMLElement).click()
  assert.equal(browseHistoryEntry({ do: 'click', ref }, { outcome: 'ok', state: readBrowserState(w.eval(browseStateScript(ref))) }).state, 'now-not-ticked')
  // Gone from the page: not told.
  w.document.querySelector('[role=checkbox]')!.remove()
  assert.equal(readBrowserState(w.eval(browseStateScript(ref))), undefined)
})

test('the state is read strictly: only a tick box, radio or option with a yes or no', () => {
  for (const bad of [null, '', '{', '{"role":"button","on":true}', '{"role":"radio","on":"true"}', '{"role":"radio"}']) assert.equal(readBrowserState(bad), undefined, String(bad))
  assert.deepEqual(readBrowserState('{"role":"option","on":false}'), { role: 'option', on: false })
  assert.equal(browseHistoryEntry({ do: 'click', ref: 1 }, { outcome: 'ok', state: { role: 'option', on: true } }).state, 'now-chosen')
})
