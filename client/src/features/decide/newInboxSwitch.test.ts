// The new 受け箱's switch: off unless this PC turned it on for this very company (off = today's screens exactly).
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

test('off by default, for another company, for anything but on, and when storage cannot be read', () => {
  assert.equal(readNewInbox(memory(), 'c1'), false)
  assert.equal(readNewInbox(memory({ [`${NEW_INBOX_KEY_PREFIX}c2`]: 'on' }), 'c1'), false)
  assert.equal(readNewInbox(memory({ [`${NEW_INBOX_KEY_PREFIX}c1`]: 'true' }), 'c1'), false)
  assert.equal(readNewInbox(memory({ [`${NEW_INBOX_KEY_PREFIX}c1`]: 'on' }), undefined), false)
  assert.equal(readNewInbox({ getItem: () => { throw new Error('SecurityError') } }, 'c1'), false)
  assert.equal(readNewInbox(undefined, 'c1'), false)
})

test('turned on for one company it stays on after a restart, for that company only; off forgets it', () => {
  const store = memory()
  assert.equal(writeNewInbox(store, 'c1', true), true)
  assert.equal(readNewInbox(store, 'c1'), true)
  assert.equal(readNewInbox(store, 'c2'), false)
  writeNewInbox(store, 'c1', false)
  assert.equal(readNewInbox(store, 'c1'), false)
  assert.equal(store.data.size, 0)
})

test('storage refusing a write does not throw', () => {
  assert.equal(writeNewInbox({ setItem: () => { throw new Error('QuotaExceeded') }, removeItem: () => {} }, 'c1', true), false)
  assert.equal(writeNewInbox(undefined, 'c1', true), false)
})
