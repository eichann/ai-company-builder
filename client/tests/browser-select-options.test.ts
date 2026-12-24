// A select with more options than the operator is shown one by one (a list of clients): the operator is told how many were
// left out and may still name one by its exact text, in every tool set; the window's script takes that very option or
// nothing — a name the select does not have, or one that several different options share, chooses nothing and says so.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT, browseSelectScript } from '../shared/browser-browse-script'
import { BROWSER_BROWSE_LIMITS, browseMaterial, parseBrowseAnswer, readBrowserPageSnapshot, type BrowserPageSnapshot } from '../shared/browser-browse'
import { workMaterial } from '../shared/browser-frame-writes'
import { BROWSER_OPERATOR_TOOLSETS, readToolsetAnswer, type BrowserOperatorToolset } from '../shared/browser-operator-toolsets'

const HOST = 'forms.example.test'
const SHOWN = BROWSER_BROWSE_LIMITS.options
const clients = (n: number) => Array.from({ length: n }, (_, i) => `<option value="c${i}">架空商事${i}</option>`).join('')

function page(options: string) {
  const dom = new JSDOM(`<!doctype html><html><body><select aria-label="取引先">${options}</select></body></html>`, { runScripts: 'dangerously', url: `https://${HOST}/form` })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown; document: Document }
  // jsdom has no layout: every element a small box on screen.
  const box = { x: 10, y: 10, left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }
  w.Element.prototype.getClientRects = () => [box]
  w.Element.prototype.getBoundingClientRect = () => box
  ;(w.document as unknown as { elementFromPoint(): null }).elementFromPoint = () => null
  const snapshot = readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!
  const select = w.document.querySelector('select')!
  let changes = 0
  select.addEventListener('change', () => { changes++ })
  const field = snapshot.elements.find(e => e.role === 'select')!
  return { snapshot, field, select, changes: () => changes, choose: (name: string) => w.eval(browseSelectScript(field.ref, name)) }
}

const said = (set: BrowserOperatorToolset, ref: number, option: string): string => JSON.stringify(
  set === 'compact' ? { do: 'set', ref, value: option }
    : set === 'playwright' ? { do: 'browser_select_option', target: ref, values: [option] }
      : { do: 'select', ref, option })
const parsed = (set: BrowserOperatorToolset, snapshot: BrowserPageSnapshot, ref: number, option: string) => {
  const read = readToolsetAnswer(set, said(set, ref, option), { page: snapshot, history: [], host: HOST })
  return 'problem' in read ? read : parseBrowseAnswer(read.text, { snapshot, items: 0 })
}

test('a select with more options than listed tells the operator how many were left out, in both runs; a short one says nothing', () => {
  const { snapshot, field } = page(clients(SHOWN + 170))
  assert.equal(field.options?.length, SHOWN)
  const read = browseMaterial({ task: 't', items: [], page: snapshot, history: [], round: 0 })
  const work = workMaterial({ phase: 'preview', person: { said: [], values: [] }, steps: null, plan: null, request: '', skill: false, items: [], frames: null, page: snapshot, history: [], writes: [], notes: '', round: 0, rounds: 10 } as unknown as Parameters<typeof workMaterial>[0])
  for (const m of [read, work] as Array<{ page: { elements: Array<{ optionsLeftOut?: string }> } }>) assert.equal(m.page.elements[field.ref].optionsLeftOut, 'ほか170件。候補の名前をそのまま書けば選べる')
  const short = page(clients(SHOWN))
  assert.ok(!JSON.stringify(browseMaterial({ task: 't', items: [], page: short.snapshot, history: [], round: 0 })).includes('optionsLeftOut'))
})

test('an option past the listed ones is chosen by its exact name, in every tool set', () => {
  for (const set of BROWSER_OPERATOR_TOOLSETS) {
    const p = page(clients(200))
    const a = parsed(set, p.snapshot, p.field.ref, '架空商事150')
    assert.ok('answer' in a && a.answer.do === 'select', set)
    assert.equal(p.choose(a.answer.option), true, set)
    assert.equal(p.select.value, 'c150', set)
    assert.equal(p.changes(), 1, set)
  }
})

test('a name copied from the page\'s text with a full-width space finds its option', () => {
  const p = page(`${clients(SHOWN)}<option value="x">株式会社\u3000架空</option>`)
  const a = parsed('current', p.snapshot, p.field.ref, '株式会社\u3000架空')
  assert.ok('answer' in a && a.answer.do === 'select')
  assert.equal(p.choose(a.answer.option), true)
  assert.equal(p.select.value, 'x')
})

test('a name the select does not have chooses nothing and says so; when every option is listed it is refused before the window', () => {
  const p = page(clients(200))
  for (const name of ['架空商事', '架空商事999']) assert.equal(p.choose(name), 'no-such-option', name)
  assert.equal(p.select.value, 'c0')
  assert.equal(p.changes(), 0)
  for (const set of BROWSER_OPERATOR_TOOLSETS) {
    const short = page(clients(3))
    assert.deepEqual(parsed(set, short.snapshot, short.field.ref, '架空商事999'), { problem: 'option' }, set)
  }
  for (const bad of ['', '\u3000', 'あ'.repeat(BROWSER_BROWSE_LIMITS.typeText + 1)]) assert.deepEqual(parsed('current', p.snapshot, p.field.ref, bad), { problem: 'option' })
})

test('a name several different options share chooses none of them (never the first silently); the same option written twice is chosen', () => {
  const p = page(`${clients(2)}<option value="tokyo">架空物産</option><option value="osaka">架空物産</option>`)
  assert.equal(p.choose('架空物産'), 'several-options')
  assert.equal(p.select.value, 'c0')
  assert.equal(p.changes(), 0)
  const same = page(`${clients(2)}<option value="t">架空物産</option><option value="t">架空物産</option>`)
  assert.equal(same.choose('架空物産'), true)
  assert.equal(same.select.value, 't')
})
