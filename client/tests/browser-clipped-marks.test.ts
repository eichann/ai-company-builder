/**
 * What a scrolling box cuts off gets no place on the screen (client/shared/browser-browse-script.ts): a dialog with its own
 * scroll holds fields below its edge but inside the window, and a numbered mark drawn there stands over the page behind —
 * a press at it lands on that page, not on the field. A part that shows keeps the part that shows.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { BROWSER_SNAPSHOT_SCRIPT } from '../shared/browser-browse-script'
import { readBrowserPageSnapshot } from '../shared/browser-browse'

const HOST = 'app.example.test'

test('a field a dialog\'s own scroll has cut off has no box; one partly shown has that part; a box not placed in the scroller is not cut', () => {
  // The dialog's scroller shows 100..500 of an 800px window; jsdom has no layout, so each element's place is said in it.
  const at = (top: number, height = 40) => `data-top="${top}" data-height="${height}"`
  const w = new JSDOM(`<!doctype html><html><body>
    <div role="dialog" ${at(60, 480)}><div style="overflow-x: auto; overflow-y: auto" ${at(100, 400)}>
      <input aria-label="shown" ${at(200)}>
      <input aria-label="half" ${at(480)}>
      <input aria-label="below" ${at(600)}>
      <input aria-label="floating" style="position: fixed" ${at(700)}>
    </div></div></body></html>`, { runScripts: 'outside-only', url: `https://${HOST}/form` }).window
  Object.defineProperty(w.HTMLElement.prototype, 'innerText', { get(this: HTMLElement) { return this.textContent } })
  Object.defineProperty(w, 'innerWidth', { value: 1200, configurable: true })
  Object.defineProperty(w, 'innerHeight', { value: 800, configurable: true })
  w.Element.prototype.getBoundingClientRect = function () {
    const top = Number((this as Element).getAttribute('data-top') ?? 0), height = Number((this as Element).getAttribute('data-height') ?? 800)
    return { x: 100, y: top, left: 100, top, right: 500, bottom: top + height, width: 400, height } as DOMRect
  }
  w.Element.prototype.getClientRects = function () { return [(this as Element).getBoundingClientRect()] as unknown as DOMRectList }
  w.document.elementFromPoint = () => null

  const page = readBrowserPageSnapshot(w.eval(BROWSER_SNAPSHOT_SCRIPT), HOST)!
  const boxes = Object.fromEntries(page.elements.filter(e => e.role === 'textbox').map(e => [e.name, e.box ?? null]))
  assert.deepEqual(boxes, { shown: [100, 200, 400, 40], half: [100, 480, 400, 20], below: null, floating: [100, 700, 400, 40] })
})
