import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APP_FRAME_KEY, frameSwitch, readFrameChoice, writeFrameChoice } from './frameChoice'

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial))
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, data }
}

test('the new frame is the default when this PC chose nothing, something unknown, or storage cannot be read', () => {
  assert.equal(readFrameChoice(memory()), 'destinations')
  assert.equal(readFrameChoice(memory({ [APP_FRAME_KEY]: 'beta' })), 'destinations')
  assert.equal(readFrameChoice(undefined), 'destinations')
  assert.equal(readFrameChoice({ getItem: () => { throw new Error('SecurityError') } }), 'destinations')
})

test('a member who went back to the classic frame keeps it after a restart', () => {
  const store = memory()
  assert.equal(writeFrameChoice(store, 'classic'), true)
  assert.equal(readFrameChoice(store), 'classic')
  writeFrameChoice(store, 'destinations')
  assert.equal(readFrameChoice(store), 'destinations')
})

test('storage refusing a write does not throw (the screen still switches for this session)', () => {
  assert.equal(writeFrameChoice({ setItem: () => { throw new Error('QuotaExceeded') } }, 'classic'), false)
  assert.equal(writeFrameChoice(undefined, 'classic'), false)
})

test('the menu offers the way back from the new frame and the way forward from the classic one', () => {
  assert.deepEqual(frameSwitch('destinations'), { label: '前の画面の形に戻す', to: 'classic' })
  assert.deepEqual(frameSwitch('classic'), { label: '新しい画面の形にする', to: 'destinations' })
})
