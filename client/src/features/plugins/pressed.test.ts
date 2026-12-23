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
const notPressed = { isActive: false }

void test('a press on a screen that is seen lets it through', () => {
  assert.equal(pressedAndSeen(frame(true), pressed), true)
})

void test('no press (the screen\'s load, a timer, a press that lapsed) is refused, however seen the screen is', () => {
  assert.equal(pressedAndSeen(frame(true), notPressed), false)
  // An engine without the press state counts as no press, never as one.
  assert.equal(pressedAndSeen(frame(true), undefined), false)
})

void test('a hidden screen is refused even right after a press; hidden counts visibility and opacity too', () => {
  const hidden = frame(false)
  assert.equal(pressedAndSeen(hidden, pressed), false)
  assert.deepEqual(hidden.asked, [{ visibilityProperty: true, opacityProperty: true }])
  // A screen taken out of the window is not seen either.
  assert.equal(pressedAndSeen(frame(true, false), pressed), false)
})
