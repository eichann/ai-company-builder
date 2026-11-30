import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catchCallKey, CALL_KEY_NEEDS_MOD } from './tomariCallKey'
import { formatCallKey } from '../../../shared/tomari-settings'

// The key that calls とまり (T14): it never steals typing, a key the app or the OS already uses, or the voice key.

const press = (code: string, key: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  code, key, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift,
})
const voice = { code: 'KeyM', meta: true, ctrl: false, alt: false, shift: true }

test('⌘⇧Space is taken as the key', () => {
  assert.deepEqual(catchCallKey(press('Space', ' ', { meta: true, shift: true }), voice), { key: { code: 'Space', meta: true, ctrl: false, alt: false, shift: true } })
})

test('a key without ⌘ or Ctrl is refused (it would steal what the member types)', () => {
  assert.deepEqual(catchCallKey(press('KeyA', 'a', { shift: true }), voice), { refused: CALL_KEY_NEEDS_MOD })
  assert.deepEqual(catchCallKey(press('Enter', 'Enter', { meta: true }), voice), { refused: CALL_KEY_NEEDS_MOD })
})

test('the voice key, an app shortcut and the OS\'s own keys are refused', () => {
  assert.match((catchCallKey(press('KeyM', 'm', { meta: true, shift: true }), voice) as { refused: string }).refused, /音声入力/)
  assert.match((catchCallKey(press('KeyK', 'k', { meta: true }), voice) as { refused: string }).refused, /使っています/)
  assert.match((catchCallKey(press('KeyQ', 'q', { meta: true }), voice) as { refused: string }).refused, /パソコン/)
  assert.match((catchCallKey(press('Space', ' ', { ctrl: true }), voice) as { refused: string }).refused, /パソコン/)
})

test('a modifier alone, a held key or Japanese input waits for the real press', () => {
  assert.equal(catchCallKey(press('MetaLeft', 'Meta', { meta: true }), voice), null)
  assert.equal(catchCallKey({ ...press('Space', ' ', { meta: true, shift: true }), repeat: true }, voice), null)
  assert.equal(catchCallKey({ ...press('Space', ' ', { meta: true, shift: true }), isComposing: true }, voice), null)
})

test('the key reads as the member knows it on each system', () => {
  const key = { code: 'Space', meta: true, ctrl: false, alt: false, shift: true }
  assert.equal(formatCallKey(key, true), '⇧⌘Space')
  assert.equal(formatCallKey({ ...key, meta: false, ctrl: true }, false), 'Ctrl + Shift + Space')
})
