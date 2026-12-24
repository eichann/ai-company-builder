// Where a site's window opens (electron/browser-window-place.ts): beside ACB when there is room, else on another screen,
// else over ACB with the card where the member pressed left in sight. In points, as macOS and Windows give them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { siteWindowPlace, type Rect } from '../electron/browser-window-place'

const wide: Rect = { x: 0, y: 25, width: 2560, height: 1330 }
const laptop: Rect = { x: 0, y: 25, width: 1440, height: 805 }
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
const within = (r: Rect, area: Rect) => r.x >= area.x && r.y >= area.y && r.x + r.width <= area.x + area.width && r.y + r.height <= area.y + area.height
/** The card's row of buttons around the press. */
const buttons = (p: { x: number; y: number }): Rect => ({ x: p.x - 170, y: p.y - 20, width: 500, height: 40 })

void test('room beside ACB: on the wider free side, nothing of ACB covered', () => {
  for (const app of [{ x: 0, y: 25, width: 1300, height: 1000 }, { x: 1200, y: 25, width: 1360, height: 1000 }, { x: 700, y: 200, width: 1000, height: 800 }]) {
    const at = siteWindowPlace(app, [wide], { x: app.x + 500, y: 400 })!
    assert.ok(within(at, wide) && !overlaps(at, app), JSON.stringify(at))
    assert.ok(at.width >= 640)
  }
})

void test('no room beside, two screens: on the other one, whole — also when ACB fills its screen (maximized, full screen)', () => {
  const second: Rect = { x: -1920, y: 0, width: 1920, height: 1080 }
  for (const app of [laptop, { x: 0, y: 0, width: 1440, height: 900 }]) {
    const at = siteWindowPlace(app, [laptop, second], { x: 700, y: 400 })!
    assert.ok(within(at, second), JSON.stringify(at))
  }
})

void test('one screen without the room: the buttons where the member pressed stay in sight, on either side of the chat', () => {
  for (const app of [laptop, { x: 0, y: 0, width: 1440, height: 900 }]) for (const pointer of [{ x: 520, y: 600 }, { x: 1080, y: 500 }]) {
    const at = siteWindowPlace(app, [laptop], pointer)!
    assert.ok(within(at, laptop), JSON.stringify(at))
    assert.equal(overlaps(at, buttons(pointer)), false, JSON.stringify(at))
    assert.ok(at.width >= 480)
  }
})

void test('nobody pressed inside ACB, and no room: the system places it', () => {
  assert.equal(siteWindowPlace(laptop, [laptop], { x: 700, y: 840 }), null)
  assert.equal(siteWindowPlace(laptop, [], { x: 700, y: 400 }), null)
})
