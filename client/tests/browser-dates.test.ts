// A date field takes no typing (client/shared/browser-browse.ts `dateFieldValue`, the window's `type`): the date the
// person's words name goes in, in the field's own form, and only that — a year left out is never guessed, a day that does
// not exist is not one, and what could not be read is said (`date-not-understood`), never typed as it is (which leaves
// the field empty, unseen). The real window's part: tests/browser-window-electron.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dateFieldValue, fieldNow, readBrowserDateKind, readBrowserFieldsNow, typedIn, typedResult } from '../shared/browser-browse'

test('the words become the field\'s own form, keeping the very day, month, year and time', () => {
  const cases: Array<[Parameters<typeof dateFieldValue>[0], string, string]> = [
    ['date', '2027-01-20', '2027-01-20'], ['date', '2027/1/20', '2027-01-20'], ['date', '２０２７年１月２０日', '2027-01-20'],
    ['date', '2027年 1月 20日', '2027-01-20'], ['date', '2028/2/29', '2028-02-29'],
    ['month', '2027年1月', '2027-01'], ['month', '2027/12', '2027-12'],
    ['time', '13:05', '13:05'], ['time', '9時', '09:00'], ['time', '9時5分', '09:05'],
    ['datetime-local', '2027/1/20 13:05', '2027-01-20T13:05'], ['datetime-local', '2027-01-20T9:5', '2027-01-20T09:05'],
  ]
  for (const [kind, words, want] of cases) assert.equal(dateFieldValue(kind, words), want, `${kind} ${words}`)
})

test('words that name no whole date put nothing in: no year guessed, no day that does not exist, nothing extra read past', () => {
  const cases: Array<[Parameters<typeof dateFieldValue>[0], string]> = [
    ['date', '1月20日'], ['date', '来週の月曜'], ['date', '2027/2/30'], ['date', '2027/13/1'], ['date', '2027-01-20 だいたい'],
    ['month', '2027/13'], ['time', '24:00'], ['time', '12:60'], ['datetime-local', '2027/1/20'], ['date', ''],
  ]
  for (const [kind, words] of cases) assert.equal(dateFieldValue(kind, words), null, `${kind} ${words}`)
})

test('the window\'s answer about the field is read strictly, and a date is judged against the form it went in as', () => {
  assert.equal(readBrowserDateKind('"date"'), 'date')
  for (const bad of [null, '', '"text"', '"week"', '{', '1']) assert.equal(readBrowserDateKind(bad), null, String(bad))
  assert.deepEqual(typedResult('2027-01-20', '2027-01-20'), { result: 'value-same' })
  assert.deepEqual(typedResult('2027-01-20', ''), { result: 'value-empty' })
})

test('in the window: a field that is no text field any more once it has the focus is not typed into; a hint shown on focus changes nothing', async () => {
  const { JSDOM } = await import('jsdom')
  const { BROWSER_SNAPSHOT_SCRIPT, browseFocusScript } = await import('../shared/browser-browse-script')
  const { readBrowserPageSnapshot } = await import('../shared/browser-browse')
  const dom = new JSDOM(`<!doctype html><body>
    <input aria-label="会社名" onfocus="this.setAttribute('aria-describedby','h');document.getElementById('h').hidden=false"><p id="h" hidden>正式な名前で</p>
    <input aria-label="部署" onfocus="this.type='password'"><input aria-label="役職" onfocus="this.readOnly=true"></body>`, { runScripts: 'dangerously', url: 'https://forms.example.test/' })
  const w = dom.window as unknown as { eval(s: string): unknown; Element: { prototype: Record<string, unknown> }; document: { elementFromPoint?: unknown } }
  const box = { x: 10, y: 10, left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }
  w.Element.prototype.getClientRects = function () { return [box] }
  w.Element.prototype.getBoundingClientRect = function () { return box }
  w.Element.prototype.scrollIntoView = function () {}
  w.document.elementFromPoint = () => null
  const snap = readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), 'forms.example.test')!
  const focus = (name: string) => w.eval(browseFocusScript(snap.elements.find(e => e.name === name)!.ref))
  assert.deepEqual(['会社名', '部署', '役職'].map(focus), [true, 'password', 'not-editable'])
})

test('in the window: a date field gets its value as a person\'s choice is (the page hears it); a read-only or disabled one is never set', async () => {
  const { JSDOM } = await import('jsdom')
  const { BROWSER_SNAPSHOT_SCRIPT, BROWSE_DATE_KIND_SCRIPT, browseFieldsNowScript, browseFocusScript, browsePutDateScript } = await import('../shared/browser-browse-script')
  const { readBrowserPageSnapshot } = await import('../shared/browser-browse')
  const dom = new JSDOM(`<!doctype html><body>
    <input type="date" aria-label="希望日"><input type="date" aria-label="締め日" readonly><input type="date" aria-label="開始日"><input type="text" aria-label="お名前">
    <script>document.querySelector('[aria-label=希望日]').addEventListener('change', e => { window.heard = e.target.value })</script></body>`, { runScripts: 'dangerously', url: 'https://forms.example.test/' })
  const w = dom.window as unknown as { eval(s: string): unknown; heard?: string; document: Document; Element: { prototype: Record<string, unknown> } }
  const box = { x: 10, y: 10, left: 10, top: 10, right: 20, bottom: 20, width: 10, height: 10 }
  w.Element.prototype.getClientRects = function () { return [box] }
  w.Element.prototype.getBoundingClientRect = function () { return box }
  w.Element.prototype.scrollIntoView = function () {}
  ;(w.document as unknown as { elementFromPoint(): null }).elementFromPoint = () => null
  const snap = readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), 'forms.example.test')!
  const kindOf = (name: string) => {
    const ref = snap.elements.find(e => e.name === name)!.ref
    w.eval(browseFocusScript(ref))
    return w.eval(BROWSE_DATE_KIND_SCRIPT)
  }
  // Disabled after the snapshot listed it (a disabled field is not listed at all).
  ;(w.document.querySelector('[aria-label=開始日]') as HTMLInputElement).disabled = true
  assert.equal(kindOf('希望日'), '"date"')
  assert.equal(w.eval(browsePutDateScript('2027-01-20')), true)
  assert.equal((w.document.querySelector('[aria-label=希望日]') as HTMLInputElement).value, '2027-01-20')
  assert.equal(w.heard, '2027-01-20')
  for (const name of ['締め日', '開始日', 'お名前']) {
    assert.equal(kindOf(name), null, name)
    assert.equal(w.eval(browsePutDateScript('2027-01-20')), false, name)
  }
  assert.equal((w.document.querySelector('[aria-label=締め日]') as HTMLInputElement).value, '')
  // What fields hold later, in one read: a password's value never, nor that of one taken away.
  const el = (name: string) => w.document.querySelector(`[aria-label=${name}]`) as HTMLInputElement
  el('お名前').value = '見本'
  const refs = ['希望日', 'お名前', '開始日'].map(n => snap.elements.find(e => e.name === n)!.ref)
  const held = () => readBrowserFieldsNow(w.eval(browseFieldsNowScript(refs)), 3)
  assert.deepEqual(held(), ['2027-01-20', '見本', ''])
  el('お名前').type = 'password'
  el('開始日').remove()
  assert.deepEqual(held(), ['2027-01-20', null, null])
})

test('a field read again later: a date in its field\'s own form is what was typed, another date, an emptied field and another choice are not', () => {
  const cases: Array<[Parameters<typeof fieldNow>[0], string | null, boolean]> = [
    [{ text: '2027/1/20' }, '2027-01-20', true], [{ text: '2027/1/20' }, '2027-01-21', false], [{ text: '2027/1/20' }, '', false], [{ text: '13時5分' }, '13:05', true],
    [{ text: '1500' }, '1,500', true], [{ text: '1500' }, '900', false], [{ text: '' }, '', true], [{ text: 'あ' }, null, false],
    [{ option: '継続' }, '継続', true], [{ option: '継続' }, '新規', false], [{ option: '継続' }, null, false],
  ]
  for (const [want, value, is] of cases) assert.equal(typedIn(fieldNow(want, value)), is, `${JSON.stringify(want)} ${value}`)
  for (const bad of [null, '{}', '["a"]', '["a",1]', 'x']) assert.equal(readBrowserFieldsNow(bad, 2), null, String(bad))
})
