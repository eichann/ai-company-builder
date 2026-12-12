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
  store.view('c1')
  await tick()
  assert.equal(store.view('c1').switches, OFF_TASKS)
  next = { success: false, offline: true, code: null, error: 'つながりません' }
  await store.change('c1', 'tasks', 'on')
  assert.equal(store.view('c1').switches, OFF_TASKS)
  assert.equal(store.view('c1').error, 'つながりません')
})

test('an older server is unsupported, with nothing to hide', async () => {
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => ({ success: false, offline: false, code: 'NOT_FOUND', error: '', unsupported: true }), setRecordSwitch: async () => ({ success: false, offline: true, code: null, error: '' }) })
  store.view('c1')
  await tick()
  assert.deepEqual(store.view('c1'), { switches: null, status: 'unsupported', error: null, busy: null })
})
