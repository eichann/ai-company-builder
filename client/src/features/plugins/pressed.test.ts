// "A person has just pressed and the screen is seen" (pressed.ts): what lets a plugin's screen open the person's browser.
// The frame and the press state are stand-ins here; the plugin-frame UI test shows a press inside the real sandboxed
// frame counting in the app's window, and a screen's own load not counting.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pressedAndSeen, type SeenFrame } from './pressed'

const frame = (seen: boolean, connected = true): SeenFrame & { asked: CheckVisibilityOptions[] } => {
  const asked: CheckVisibilityOptions[] = []
  return { isConnected: connected, asked, checkVisibility: options => { asked.push(options ?? {}); return seen } }
}
const pressed = { isActive: true }
// The frame the window's focus is on (a press inside it put it there).
let focusedOf: unknown = null
const inFocus = (seen: boolean) => { const f = frame(seen); focusedOf = f; return f }
const notPressed = { isActive: false }

void test('a press on a screen that is seen lets it through', () => {
  assert.equal(pressedAndSeen(inFocus(true), pressed, focusedOf), true)
})

void test('no press (the screen\'s load, a timer, a press that lapsed) is refused, however seen the screen is', () => {
  assert.equal(pressedAndSeen(inFocus(true), notPressed, focusedOf), false)
  // An engine without the press state counts as no press, never as one.
  assert.equal(pressedAndSeen(inFocus(true), undefined, focusedOf), false)
})

void test('a hidden screen is refused even right after a press; hidden counts visibility and opacity too', () => {
  const hidden = frame(false)
  assert.equal(pressedAndSeen(hidden, pressed, hidden), false)
  assert.deepEqual(hidden.asked, [{ visibilityProperty: true, opacityProperty: true }])
  // A screen taken out of the window is not seen either.
  const gone = frame(true, false)
  assert.equal(pressedAndSeen(gone, pressed, gone), false)
})

void test('a press elsewhere in ACB (typing in the consultation beside the screen) is not a press on the screen', () => {
  const screen = frame(true)
  const consultField = {}
  assert.equal(pressedAndSeen(screen, pressed, consultField), false)
  assert.equal(pressedAndSeen(screen, pressed, null), false)
  assert.equal(pressedAndSeen(screen, pressed, screen), true)
})
