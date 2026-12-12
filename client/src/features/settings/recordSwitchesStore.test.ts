import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRecordSwitchesStore } from './recordSwitchesStore'
import type { RecordSwitchesResult } from '../../../shared/record-switches'
import type { MyRecordSwitches } from '../../../../shared/types/record-switches'

const OFF_TASKS = { switches: { tasks: { value: 'off', show: false, runs: false, chosen: 'off', companyDefault: 'on' } } } as unknown as MyRecordSwitches
const tick = () => new Promise(r => setTimeout(r, 0))

test('a change the server refused keeps what it answered last: a switch never flips back to shown by a failure', async () => {
  let next: RecordSwitchesResult = { success: true, switches: OFF_TASKS }
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => next, setRecordSwitch: async () => next })
  store.view('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  next = { success: false, offline: true, code: null, error: 'つながりません' }
  await store.change('u1', 'c1', 'tasks', 'on')
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  assert.equal(store.view('u1', 'c1').error, 'つながりません')
})

test('an older server is unsupported, with nothing to hide', async () => {
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => ({ success: false, offline: false, code: 'NOT_FOUND', error: '', unsupported: true }), setRecordSwitch: async () => ({ success: false, offline: true, code: null, error: '' }) })
  store.view('u1', 'c1')
  await tick()
  assert.deepEqual(store.view('u1', 'c1'), { switches: null, status: 'unsupported', error: null, busy: null })
})

test('another account, or a sign-out, never sees the last one\'s switches: each account reads its own', async () => {
  let reads = 0
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => { reads++; return { success: true, switches: OFF_TASKS } }, setRecordSwitch: async () => ({ success: true, switches: OFF_TASKS }) })
  store.view('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  assert.equal(store.view('u2', 'c1').switches, null, 'another account on the same company starts from nothing')
  await tick()
  store.forget()
  assert.equal(store.view('u1', 'c1').switches, null, 'after a sign-out nothing is kept')
  await tick()
  assert.equal(reads, 3)
})

test('a failed first read is not kept: asked again (the settings opened, the company back, back on line) it reads again', async () => {
  let next: RecordSwitchesResult = { success: false, offline: true, code: null, error: 'つながりません' }
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => next, setRecordSwitch: async () => next })
  store.view('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').status, 'failed')
  next = { success: true, switches: OFF_TASKS }
  store.retry('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
})

test('re-reads after a failure are one read, and a read begun before a change never overwrites what the change answered', async () => {
  const ON_TASKS = { switches: { tasks: { value: 'on', show: true, runs: true, chosen: 'on', companyDefault: 'on' } } } as unknown as MyRecordSwitches
  const pending: Array<(r: RecordSwitchesResult) => void> = []
  let reads = 0
  let first = true
  const store = createRecordSwitchesStore({
    getRecordSwitches: () => {
      reads++
      if (first) { first = false; return Promise.resolve({ success: false, offline: true, code: null, error: 'つながりません' }) }
      return new Promise(resolve => { pending.push(resolve) })
    },
    setRecordSwitch: async () => ({ success: true, switches: ON_TASKS }),
  })
  store.view('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').status, 'failed')
  store.retryFailed() // back on line
  store.retry('u1', 'c1') // the settings opened
  assert.equal(reads, 2, 'the two re-reads are one')
  await store.change('u1', 'c1', 'tasks', 'on')
  for (const resolve of pending) resolve({ success: true, switches: OFF_TASKS })
  await tick()
  assert.equal(store.view('u1', 'c1').switches, ON_TASKS, 'the older read is dropped')
})
