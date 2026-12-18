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
  store.retry('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  next = { success: false, offline: true, code: null, error: 'つながりません' }
  await store.change('u1', 'c1', 'tasks', 'on')
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  assert.equal(store.view('u1', 'c1').error, 'つながりません')
})

test('an older server is unsupported, with nothing to hide', async () => {
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => ({ success: false, offline: false, code: 'NOT_FOUND', error: '', unsupported: true }), setRecordSwitch: async () => ({ success: false, offline: true, code: null, error: '' }) })
  store.retry('u1', 'c1')
  await tick()
  assert.deepEqual(store.view('u1', 'c1'), { switches: null, status: 'unsupported', error: null, busy: null })
})

test('another account, or a sign-out, never sees the last one\'s switches: each account reads its own', async () => {
  let reads = 0
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => { reads++; return { success: true, switches: OFF_TASKS } }, setRecordSwitch: async () => ({ success: true, switches: OFF_TASKS }) })
  store.retry('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  assert.equal(store.view('u2', 'c1').switches, null, 'another account on the same company starts from nothing')
  store.retry('u2', 'c1')
  await tick()
  store.forget()
  assert.equal(store.view('u1', 'c1').switches, null, 'after a sign-out nothing is kept')
  store.retry('u1', 'c1')
  await tick()
  assert.equal(reads, 3)
})

test('a failed first read is not kept: asked again (the settings opened, the company back, back on line) it reads again', async () => {
  let next: RecordSwitchesResult = { success: false, offline: true, code: null, error: 'つながりません' }
  const store = createRecordSwitchesStore({ getRecordSwitches: async () => next, setRecordSwitch: async () => next })
  store.retry('u1', 'c1')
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
  store.retry('u1', 'c1')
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

// Review of #1185–#1194: drawing started reads (getSnapshot wrote the map and called main), and a read that once
// succeeded was never read again, so the company's changed 最初の値 showed only after a restart.
test('looking never reads; a known answer is read again when the window comes back, and a read during a change waits', async () => {
  const ON_TASKS = { switches: { tasks: { value: 'on', show: true, runs: true, chosen: 'on', companyDefault: 'on' } } } as unknown as MyRecordSwitches
  let next: RecordSwitchesResult = { success: true, switches: OFF_TASKS }
  let reads = 0
  let release: (() => void) | undefined
  const store = createRecordSwitchesStore({
    getRecordSwitches: async () => { reads++; return next },
    setRecordSwitch: () => new Promise(r => { release = () => r({ success: true, switches: ON_TASKS }) }),
  })
  store.view('u1', 'c1')
  await tick()
  assert.equal(reads, 0, 'drawing only looks')
  store.retry('u1', 'c1')
  await tick()
  assert.equal(store.view('u1', 'c1').switches, OFF_TASKS)
  next = { success: true, switches: ON_TASKS }
  store.reload()
  await tick()
  assert.equal(store.view('u1', 'c1').switches, ON_TASKS, 'read again after a success')
  next = { success: true, switches: OFF_TASKS }
  const changing = store.change('u1', 'c1', 'tasks', 'on')
  store.reload()
  await tick()
  assert.equal(reads, 2, 'no read while the change is on its way')
  release?.()
  await changing
  assert.equal(store.view('u1', 'c1').switches, ON_TASKS)
})

test('a company\'s records signal reads that company again, not the others', async () => {
  const asked: string[] = []
  const store = createRecordSwitchesStore({ getRecordSwitches: async c => { asked.push(c); return { success: true, switches: OFF_TASKS } }, setRecordSwitch: async () => ({ success: true, switches: OFF_TASKS }) })
  store.retry('u1', 'c1')
  store.retry('u1', 'c2')
  await tick()
  store.reload('c2')
  await tick()
  assert.deepEqual(asked, ['c1', 'c2', 'c2'])
})

// Codex review of this fix: every records signal started a fresh read and dropped the one under way, so with answers
// slower than the signals nothing was ever applied, and twenty signals were twenty reads at once.
test('signals during a read are one read after it; each answer is applied', async () => {
  const ON_TASKS = { switches: { tasks: { value: 'on', show: true, runs: true, chosen: 'on', companyDefault: 'on' } } } as unknown as MyRecordSwitches
  const pending: Array<(r: RecordSwitchesResult) => void> = []
  const store = createRecordSwitchesStore({ getRecordSwitches: () => new Promise(r => { pending.push(r) }), setRecordSwitch: async () => ({ success: true, switches: OFF_TASKS }) })
  store.retry('u1', 'c1')
  pending[0]({ success: true, switches: OFF_TASKS })
  await tick()
  for (let i = 0; i < 20; i++) store.reload('c1')
  assert.equal(pending.length, 2, 'one read under way')
  pending[1]({ success: true, switches: OFF_TASKS })
  await tick()
  assert.equal(pending.length, 3, 'the signals that came meanwhile: one read after it')
  pending[2]({ success: true, switches: ON_TASKS })
  await tick()
  assert.equal(store.view('u1', 'c1').switches, ON_TASKS)
  assert.equal(pending.length, 3)
})
