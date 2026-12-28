// How a site's window comes on the screen (electron/browser-window-show.ts): what the AI opened stays behind every app's
// windows until the person asks for it, and nothing else in the shell shows a window or brings one to the front.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { windowShowing, type ShowableWindow } from '../electron/browser-window-show'

const place = { x: 1, y: 2, width: 700, height: 600 }
function world(openedBy: 'person' | 'ai', platform: NodeJS.Platform = 'darwin') {
  const calls: string[] = []
  let focused: () => void = () => {}
  const win: ShowableWindow = {
    isDestroyed: () => false, isMinimized: () => false, restore: () => calls.push('restore'),
    show: () => calls.push('show'), showInactive: () => calls.push('showInactive'), focus: () => calls.push('focus'), moveTop: () => calls.push('moveTop'),
    setBounds: at => calls.push(`at ${at.x}`), setAlwaysOnTop: (on, _level, step) => calls.push(on ? `level ${step}` : 'ordinary'),
    once: (_event, listener) => { focused = listener },
  }
  return { calls, click: () => focused(), showing: windowShowing(win, { openedBy, place: () => place, platform }) }
}

void test('the AI\'s window: under every ordinary window before it is shown; the person\'s press brings it beside ACB, once', () => {
  const w = world('ai')
  w.showing.first()
  assert.deepEqual(w.calls, ['level -1', 'showInactive'])
  w.showing.toFront()
  assert.deepEqual(w.calls.splice(0), ['level -1', 'showInactive', 'ordinary', 'at 1', 'show', 'focus'])
  w.showing.toFront()
  assert.deepEqual(w.calls, ['show', 'focus'], 'from then on it is where the person puts it')
})

void test('the person clicked the AI\'s window themselves: an ordinary window from then on, not moved', () => {
  const w = world('ai')
  w.showing.first()
  w.click()
  assert.deepEqual(w.calls.splice(0), ['level -1', 'showInactive', 'ordinary'])
  w.showing.toFront()
  assert.deepEqual(w.calls, ['show', 'focus'])
})

void test('the person asked before the page was there: the late first showing does not put the window back behind', () => {
  const w = world('ai')
  w.showing.toFront()
  w.calls.length = 0
  w.showing.first()
  assert.deepEqual(w.calls, [])
})

void test('not on a Mac: the level is never touched (there it would keep the window on top); still without the keyboard', () => {
  const w = world('ai', 'win32')
  w.showing.first()
  assert.deepEqual(w.calls, ['showInactive'])
})

void test('asked to watch the AI: over the other windows and beside ACB, never with the keyboard', () => {
  const w = world('ai')
  w.showing.first()
  w.calls.length = 0
  w.showing.toWatch()
  assert.deepEqual(w.calls, ['ordinary', 'at 1', 'showInactive', 'moveTop'])
})

void test('the person\'s window comes in front', () => {
  const w = world('person')
  w.showing.first()
  assert.deepEqual(w.calls, ['show'])
})

/** The shell's files of a site's window, this one's own (which shows them) left out. */
const electronDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'electron')
const files = fs.readdirSync(electronDir).filter(f => /^browser-window(-[a-z]+)*\.ts$/.test(f) && f !== 'browser-window-show.ts')
const source = files.map(f => fs.readFileSync(path.join(electronDir, f), 'utf8')).join('\n')

void test('a site\'s window keeps going from the start and is never set back: one put away and stopped takes no presses', () => {
  const code = source
  assert.equal(code.match(/^\s*backgroundThrottling: false,$/gm)?.length, 1)
  assert.doesNotMatch(code, /setBackgroundThrottling\(/)
})

void test('no other file of a site\'s window shows, raises or focuses one itself, or says anything in a box of its own', () => {
  assert.ok(files.includes('browser-window.ts') && files.includes('browser-window-guards.ts'), 'they are found (self-test)')
  const code = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
  assert.deepEqual(code.match(/\.(show|showInactive|focus|moveTop|moveAbove|restore|setAlwaysOnTop)\(|bringToFront/g) ?? [], [])
  assert.equal(code.match(/showMessageBox\(/g)?.length, 1, 'only `tell`, over the window the person is in')
  assert.match(code, /!win\.isFocused\(\)\) \{ options\.notify/)
})
