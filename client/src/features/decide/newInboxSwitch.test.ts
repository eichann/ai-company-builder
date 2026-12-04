// The new 受け箱's switch: on unless this PC chose 使わない for this very company (owner 2026-12-04: on from the start).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NEW_INBOX_KEY_PREFIX, readNewInbox, writeNewInbox } from './newInboxSwitch'

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial))
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
    data,
  }
}

test('on when never chosen, for another company\'s choice, and when storage cannot be read; no company → off', () => {
  assert.equal(readNewInbox(memory(), 'c1'), true)
  assert.equal(readNewInbox(memory({ [`${NEW_INBOX_KEY_PREFIX}c2`]: 'off' }), 'c1'), true)
  assert.equal(readNewInbox({ getItem: () => { throw new Error('SecurityError') } }, 'c1'), true)
  assert.equal(readNewInbox(undefined, 'c1'), true)
  assert.equal(readNewInbox(memory(), undefined), false)
})

test('使わない chosen for one company stays off after a restart, for that company only; 使う turns it back on', () => {
  const store = memory()
  assert.equal(writeNewInbox(store, 'c1', false), true)
  assert.equal(readNewInbox(store, 'c1'), false)
  assert.equal(readNewInbox(store, 'c2'), true)
  writeNewInbox(store, 'c1', true)
  assert.equal(readNewInbox(store, 'c1'), true)
})

test('storage refusing a write does not throw', () => {
  assert.equal(writeNewInbox({ setItem: () => { throw new Error('QuotaExceeded') } }, 'c1', false), false)
  assert.equal(writeNewInbox(undefined, 'c1', false), false)
})
