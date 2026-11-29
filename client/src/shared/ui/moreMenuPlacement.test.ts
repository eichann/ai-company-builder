// The 「…」 menu (MoreMenu) is fixed to the window: wherever its button is, the whole menu stays inside the window, and a
// window too low for it on either side still reaches its last item by scrolling inside it (Codex review of the
// clipped-menu fix). The UI check of the real list is frame-parity.spec.ts 「a row’s 「…」 menu is drawn whole…」.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { menuPlacement } from './moreMenuPlacement'

const button = (left: number, top: number) => ({ left, right: left + 24, top, bottom: top + 24 })
const inside = (at: { left: number; top: number; maxHeight: number }, size: { w: number; h: number }, view: { w: number; h: number }) =>
  at.left >= 0 && at.left + size.w <= view.w && at.top >= 0 && at.top + Math.min(size.h, at.maxHeight) <= view.h

test('a button near the left edge: the right-aligned menu moves right to stay whole in the window', () => {
  const at = menuPlacement(button(20, 100), { w: 280, h: 150 }, { w: 900, h: 800 }, 'right')
  assert.equal(at.left, 8)
  assert.equal(at.top, 128)
})

test('no room below but room above: it opens above the button, whole', () => {
  const size = { w: 280, h: 150 }
  const at = menuPlacement(button(400, 700), size, { w: 900, h: 800 }, 'right')
  assert.ok(at.top + size.h <= 700)
  assert.ok(inside(at, size, { w: 900, h: 800 }))
})

test('room on neither side: the roomier side, never past the window, scrolling inside (its height is the room left)', () => {
  const size = { w: 280, h: 400 }
  for (const top of [60, 150, 250]) {
    const at = menuPlacement(button(400, top), size, { w: 900, h: 330 }, 'right')
    assert.ok(inside(at, size, { w: 900, h: 330 }), `button at ${top}`)
    assert.ok(at.maxHeight < size.h && at.maxHeight > 0, `button at ${top}`)
  }
})
