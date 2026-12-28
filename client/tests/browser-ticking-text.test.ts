/**
 * A page that counts the seconds by itself (「3秒前に保存」, a running clock) does not make its buttons other things
 * (client/shared/browser-browse-script.ts): the words around a button may differ from the look's only in a number that was
 * seen to count the seconds while nobody touched the page, and only by the time that went by. Everything else that says
 * which record it is — a name, an amount, a number that turned otherwise — still refuses the press.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserPageSnapshot } from '../shared/browser-browse'

function open(body: string) {
  const w = new JSDOM(`<!doctype html><html><body>${body}</body></html>`, { runScripts: 'outside-only', url: 'https://app.example.test/form' }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { configurable: true, get(this: HTMLElement) { return this.textContent } })
  w.Element.prototype.getBoundingClientRect = () => ({ x: 10, y: 10, left: 10, top: 10, right: 210, bottom: 40, width: 200, height: 30 }) as DOMRect
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => w.document.querySelector('button')
  w.Range.prototype.getClientRects = () => [] as unknown as DOMRectList
  let ms = 1_000
  Object.defineProperty(w.performance, 'now', { value: () => ms })
  const look = () => readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), 'app.example.test')!.elements
  const put = (id: string, text: string) => { w.document.getElementById(id)!.textContent = text }
  return {
    w, look, put,
    same: (ref: number) => w.eval(`window.__acbAim.same(${ref})`) as boolean,
    /** Time goes by; what changed at its end is heard then. */
    after: async (seconds: number, change: () => void = () => {}) => { ms += seconds * 1000; change(); await new Promise(resolve => setImmediate(resolve)) },
    touch: (kind = 'pointerdown') => w.dispatchEvent(new w.Event(kind)),
  }
}
type Page = ReturnType<typeof open>
const button = (p: Page, name = '保存') => p.look().find(e => e.name === name)!.ref
/** A page looked at, whose text #t is `says(n)` at each n-th second: watched for 5, looked at, and gone on for `then` more. */
async function ticking(body: string, says: (n: number) => string, then = 3, every = 1) {
  const p = open(body)
  p.look()
  for (let n = 1; n <= 5; n++) await p.after(every, () => p.put('t', says(n)))
  const ref = button(p)
  for (let n = 6; n < 6 + then; n++) await p.after(every, () => p.put('t', says(n)))
  return { p, ref, n: 5 + then }
}
const FORM = (words = '') => `<div role="dialog"><h2>評価の入力</h2><p id="q">対象: 見本 花子 (ID 1001)</p><p id="t">0秒前に保存</p>${words}<button type="button">保存</button></div>`
const ago = (n: number) => `${n}秒前に保存`

test('a button beside a text that counts the seconds is still the one looked at: up, down, and a clock with its date', async () => {
  for (const says of [ago, (n: number) => `残り ${100 - n} 秒`, (n: number) => `2026/12/28 14:05:${String(10 + n)}`]) {
    const { p, ref } = await ticking(FORM(), says)
    assert.equal(p.same(ref), true, says(8))
  }
})

test('beside it, a record, a person or an amount that changed is refused, in another text or in the same one', async () => {
  for (const other of ['対象: 見本 太郎 (ID 1001)', '対象: 見本 花子 (ID 1002)', '対象: 見本 花子 (ID 1004)']) {
    const { p, ref } = await ticking(FORM(), ago)
    assert.equal(p.same(ref), true)
    p.put('q', other)
    assert.equal(p.same(ref), false, other)
  }
  const says = (who: string, id: number) => (n: number) => `${who} ${id} 円 — ${n}秒前`
  for (const now of [says('見本B', 500)(8), says('見本A', 503)(8), says('見本A', 500)(8).replace('円', 'ドル')]) {
    const { p, ref } = await ticking(FORM(), says('見本A', 500))
    assert.equal(p.same(ref), true)
    p.put('t', now)
    assert.equal(p.same(ref), false, now)
  }
})

test('a number is never carried into the one beside it: the next record at the turn of a minute is another record', async () => {
  const p = open(FORM())
  p.look()
  for (let n = 55; n <= 59; n++) await p.after(1, () => p.put('t', `記録 7 — 経過 ${n}`))
  const ref = button(p)
  await p.after(1, () => p.put('t', '記録 8 — 経過 00'))
  assert.equal(p.same(ref), false)
})

test('what turns by itself but does not count the seconds is refused: records shown in turn, two a second, or of a sudden', async () => {
  for (const says of [(n: number) => `記録 ${100 + n * 2}`, (n: number) => `記録 ${100 + n * 3}`, (n: number) => (n % 2 ? '見本A' : '見本B'), (n: number) => `記録 ${[4, 9, 1, 7][n % 4]}`, (n: number) => `見本${n % 2 ? 'A' : 'B'} ${n}秒前`]) {
    const { p, ref } = await ticking(FORM(), says)
    assert.equal(p.same(ref), false, says(1))
  }
  const { p, ref, n } = await ticking(FORM(), ago)
  assert.equal(p.same(ref), true)
  await p.after(1, () => p.put('t', ago(n + 5)))
  assert.equal(p.same(ref), false, 'a jump')
  const still = await ticking(FORM(), ago)
  await still.p.after(5)
  assert.equal(still.p.same(still.ref), false, 'one that stopped')
  const back = await ticking(FORM(), ago)
  await back.p.after(1, () => back.p.put('t', ago(0)))
  assert.equal(back.p.same(back.ref), false, 'begun again: looked at once more')
})

test('every value seen is on the one line, the look\'s too: a number that came back to it, or was another record\'s at the look, is refused', async () => {
  const shows = async (looked: string, then: number[], every = 1) => {
    const p = open(FORM())
    p.look()
    await p.after(1, () => p.put('t', looked))
    const ref = button(p)
    for (const n of then) await p.after(every, () => p.put('t', `記録 ${n}`))
    return p.same(ref)
  }
  assert.equal(await shows('記録 5', [6, 7, 8]), true)
  assert.equal(await shows('記録 5', [6, 90, 8]), false)
  assert.equal(await shows('記録 900', [5, 6, 7, 8]), false)
  assert.equal(await shows('記録 5', [6, 5, 6, 5, 6], 0.1), false, 'a flicker of two is no count')
})

test('only the number that was seen counting may differ: another that turned by as much, in the row or by a clock elsewhere, is refused', async () => {
  const beside = await ticking(FORM('<p id="r">記録 5</p>'), ago)
  assert.equal(beside.p.same(beside.ref), true)
  beside.p.put('r', '記録 8')
  assert.equal(beside.p.same(beside.ref), false)
  const cut = await ticking(FORM().replace('</button></div>', '</button><b id="r">12</b></div>'), ago)
  assert.equal(cut.p.same(cut.ref), true)
  cut.p.put('r', '')
  assert.equal(cut.p.same(cut.ref), false, 'gone from the end')
  const hidden = open(`<div><b id="r">5</b><b id="t" style="display:none">4</b><button type="button">保存</button></div>`)
  Object.defineProperty(hidden.w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return [...this.childNodes].filter(c => (c as HTMLElement).id !== 't').map(c => c.textContent).join('') } })
  hidden.look()
  await hidden.after(1, () => hidden.put('t', '5'))
  const seen = button(hidden)
  for (let n = 6; n <= 8; n++) await hidden.after(1, () => hidden.put('t', String(n)))
  hidden.put('r', '8')
  assert.equal(hidden.same(seen), false, 'a count nobody sees')
  const alike = open(`<div><p id="r">記録 5</p><p id="t">記録 8</p><button type="button">保存</button></div>`)
  const at = button(alike)
  for (let n = 5; n <= 8; n++) await alike.after(1, () => alike.put('t', `記録 ${n}`))
  alike.put('r', '記録 8')
  assert.equal(alike.same(at), false, 'the same text twice')
  const elsewhere = await ticking(`<header><b id="t">0</b></header><div><b id="r">5</b><button type="button">保存</button></div>`, n => String(n))
  assert.equal(elsewhere.p.same(elsewhere.ref), true)
  elsewhere.p.put('r', '8')
  assert.equal(elsewhere.p.same(elsewhere.ref), false)
})

test('it must have been seen counting, untouched: a count half seen begins again once someone did something', async () => {
  const p = open(FORM())
  const ref = button(p)
  for (let n = 1; n <= 3; n++) { await p.after(1, () => p.put('t', ago(n))); assert.equal(p.same(ref), false, `${n} seen`) }
  for (const kind of ['pointerdown', 'keydown', 'input', 'change']) {
    const t = open(FORM())
    const at = button(t)
    for (let n = 1; n <= 3; n++) await t.after(1, () => t.put('t', ago(n)))
    t.touch(kind)
    for (let n = 4; n <= 6; n++) await t.after(1, () => t.put('t', ago(n)))
    assert.equal(t.same(at), false, kind)
    await t.after(1, () => t.put('t', ago(7)))
    assert.equal(t.same(at), true, `${kind}: seen again since`)
  }
})

test('what a press reached is judged as it was let: its own touch does not make the row another one, a changed record does', async () => {
  for (const [who, row] of [['対象: 見本 花子 (ID 1001)', 'same'], ['対象: 見本 太郎 (ID 1002)', 'changed']] as const) {
    const { p, ref, n } = await ticking(FORM(), ago)
    assert.equal((p.w.eval(`window.__acbAim.press(${ref})`) as { ok: boolean }).ok, true)
    p.touch()
    await p.after(1, () => p.put('t', ago(n + 1)))
    p.put('q', who)
    const told = p.w.eval(`window.__acbClick.judge(document.querySelector('button'))`) as { row?: string }
    assert.equal(told.row, row)
  }
})

test('a number that stands twice, or goes on past its text, is not told: refused', async () => {
  const twice = await ticking(FORM('<p id="u"></p>'), ago)
  twice.p.put('u', ago(8))
  assert.equal(twice.p.same(twice.ref), false)
  const { p, ref } = await ticking(FORM().replace('<p id="t">0秒前に保存</p>', '<p>残高 1<b id="t">0</b>円</p>'), n => String(n))
  assert.equal(p.same(ref), false)
})

test('a count once proven goes on through one field after another: by its own line alone', async () => {
  const { p, ref } = await ticking(FORM(), ago, 0)
  for (let n = 6; n <= 9; n++) { p.touch('input'); await p.after(1, () => p.put('t', ago(n))); assert.equal(p.same(ref), true, String(n)) }
  p.touch('input')
  await p.after(1, () => p.put('t', ago(0)))
  assert.equal(p.same(ref), false, 'saved anew')
  // Off its line once, or another text for a while: back on it, it is not the count it was.
  for (const other of [ago(90), '見本B 6秒前に保存', '']) {
    const t = await ticking(FORM(), ago, 0)
    t.p.touch('input')
    await t.p.after(1, () => t.p.put('t', other))
    await t.p.after(1, () => t.p.put('t', ago(7)))
    assert.equal(t.p.same(t.ref), false, other)
  }
})

test('a row of a list is held to the same: one row\'s clock says nothing of another record in it', async () => {
  const body = `<ul><li><span id="q">見本A</span><span id="t">0秒前</span><button>保存</button></li><li><span>見本B</span><button>開く</button></li></ul>`
  const { p, ref } = await ticking(body, n => `${n}秒前`)
  assert.equal(p.same(ref), true)
  p.put('q', '見本B')
  assert.equal(p.same(ref), false)
})
