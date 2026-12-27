/**
 * Rows of one name in a table (client/shared/browser-browse-script.ts): when the operator's session does not get a new
 * picture for a scroll on the same page, every duplicate field still carries the words of its own row; a name used once
 * gets none. The row's words are page text, so they reach the operator with the same `outside` mark as the rest of the page.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT, browseScrollScript } from '../shared/browser-browse-script'
import { pageMaterial, readBrowserPageSnapshot, type BrowserPageSnapshot } from '../shared/browser-browse'
import { operatorSessionMaterial, operatorSessionShows, operatorSightAfter, withoutPicture } from '../shared/browser-operator-session'

const HOST = 'shop.example.test'
const FRUITS = ['りんご', 'みかん', 'ぶどう', 'もも', '梨', '柿', '苺', '枇杷', '梅', '柚子', '栗', '無花果']

test('after a twelve-row table is scrolled down, every 数量 has its own row\'s words; a name used once has none', async () => {
  const rows = FRUITS.map((fruit, i) => `<tr><td>${fruit} </td><td><input aria-label="数量" name="q[]"></td><td><button type="button">編集</button></td>${i === 0 ? '<td><input aria-label="届け先" name="to"></td>' : ''}</tr>`).join('')
  const w = new JSDOM(`<!doctype html><html><body><table><tbody>${rows}</tbody></table></body></html>`, {
    runScripts: 'outside-only', url: `https://${HOST}/order`,
  }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })

  // jsdom has no layout: rows stand 80px apart under a small viewport, and the documentElement's own scrollBy moves them.
  const rowHeight = 80, viewHeight = 200, tableTop = 40
  let scrolled = 0
  const totalHeight = tableTop + FRUITS.length * rowHeight + 200
  const clamp = (n: number) => Math.max(0, Math.min(totalHeight - viewHeight, n))
  Object.defineProperty(w, 'innerHeight', { value: viewHeight, configurable: true })
  const scrolling = w.document.documentElement
  Object.defineProperty(scrolling, 'clientHeight', { get: () => viewHeight, configurable: true })
  Object.defineProperty(scrolling, 'scrollHeight', { get: () => totalHeight, configurable: true })
  Object.defineProperty(scrolling, 'scrollTop', { get: () => scrolled, set: (n: number) => { scrolled = clamp(n) }, configurable: true })
  Object.defineProperty(scrolling, 'scrollBy', { value: (options: { top?: number }) => { scrolled = clamp(scrolled + Number(options.top ?? 0)) }, configurable: true })
  const box = (top: number, height: number) => ({ x: 10, y: top, left: 10, top, right: 310, bottom: top + height, width: 300, height }) as DOMRect
  const tableRows = Array.from(w.document.querySelectorAll('tr'))
  const rowIndex = (row: HTMLTableRowElement) => tableRows.indexOf(row)
  w.Element.prototype.getBoundingClientRect = function () {
    const row = (this as Element).closest('tr')
    return box(row ? tableTop + rowIndex(row) * rowHeight - scrolled : 8 - scrolled, row ? rowHeight : 24)
  }
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => null
  w.requestAnimationFrame = f => { setTimeout(f); return 0 }

  const snap = () => readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!
  const first = snap()
  const fruitByRef = new Map<number, string>(first.elements.filter(e => e.name === '数量').map((e, i) => [e.ref, FRUITS[i]] as [number, string]))
  const editFruitByRef = new Map<number, string>(first.elements.filter(e => e.name === '編集').map((e, i) => [e.ref, FRUITS[i]] as [number, string]))
  assert.equal(fruitByRef.size, FRUITS.length)

  await w.eval(browseScrollScript({ to: 'down' }))
  assert.ok(scrolled > 0, 'the table was sent down')
  const afterScroll = snap()

  const material = (page: BrowserPageSnapshot) => ({ phase: 'work', page: pageMaterial(page), round: 1, roundsLeft: 9 })
  const before = material(first)
  const now = material(afterScroll)
  const sight = operatorSightAfter(null, before, '{"do":"scroll","to":"down"}')
  assert.equal(operatorSessionShows(sight, now), false, 'a scroll on the same page asks for no new picture')
  const told = withoutPicture(operatorSessionMaterial(before, now)) as { page: { elements: Array<{ ref: number; name: { outside: string }; row?: { outside: string } }> } }

  const quantities = told.page.elements.filter(e => e.name.outside === '数量')
  assert.equal(quantities.length, FRUITS.length)
  for (const e of quantities) {
    const fruit = fruitByRef.get(e.ref)!
    assert.ok(e.row, `no row words for ${fruit}`)
    assert.equal(e.row!.outside.startsWith(fruit), true, `${fruit}: ${e.row!.outside}`)
  }
  const edits = told.page.elements.filter(e => e.name.outside === '編集')
  assert.equal(edits.length, FRUITS.length)
  for (const e of edits) assert.equal(e.row?.outside.startsWith(editFruitByRef.get(e.ref)!), true, 'the repeated buttons are told apart too')
  assert.equal(told.page.elements.find(e => e.name.outside === '届け先')!.row, undefined, 'a name used once gets no row words')
  assert.deepEqual(FRUITS.map(fruit => quantities.filter(e => e.row?.outside.startsWith(fruit)).length), FRUITS.map(() => 1))
})
