// A plugin screen's calls take turns (client/shared/bridge-turns.ts): a screen that reads a lot at once gets every
// answer, in order; what the person pressed never waits behind reads; the wait is bounded and gone with the screen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BRIDGE_MAX_RUNNING, BRIDGE_MAX_WAITING, BRIDGE_READ_OPS, createBridgeTurns } from '../shared/bridge-turns'

const settle = () => new Promise(r => setImmediate(r))

/** Calls that stay open until told: `started` in the order they ran, `end(name)` finishes one. */
function held() {
  const started: string[] = []
  const ends = new Map<string, () => void>()
  return { started, run: (name: string) => () => { started.push(name); return new Promise<void>(r => { ends.set(name, r) }) }, end: async (name: string) => { ends.get(name)!(); await settle() } }
}

test('reads past what runs at once wait and then run in the order asked; one that throws gives its place on', async () => {
  const turns = createBridgeTurns(2, 10)
  const h = held()
  assert.equal(turns.take('records.get', async () => { h.started.push('a'); throw new Error('x') }), true)
  for (const n of ['b', 'c', 'd', 'e']) assert.equal(turns.take('records.get', h.run(n)), true)
  assert.deepEqual(h.started, ['a', 'b'])
  await settle()
  assert.deepEqual(h.started, ['a', 'b', 'c'])
  await h.end('c')
  await h.end('b')
  assert.deepEqual(h.started, ['a', 'b', 'c', 'd', 'e'])
})

test('an action, a stop and an op this app does not know run at once, however many reads are open and waiting', () => {
  const turns = createBridgeTurns()
  const h = held()
  for (let i = 0; i < BRIDGE_MAX_RUNNING + BRIDGE_MAX_WAITING; i++) assert.equal(turns.take('records.trail', h.run(`r${i}`)), true)
  h.started.length = 0
  for (const op of ['records.act', 'runs.stop', 'ui.open', 'records.later']) assert.equal(turns.take(op, h.run(op)), true)
  assert.deepEqual(h.started, ['records.act', 'runs.stop', 'ui.open', 'records.later'])
})

test('the wait is bounded: one more read is refused; a closed screen\'s waiting calls never run', async () => {
  const turns = createBridgeTurns()
  const h = held()
  for (let i = 0; i < BRIDGE_MAX_RUNNING + BRIDGE_MAX_WAITING; i++) turns.take('records.get', h.run(`r${i}`))
  assert.equal(turns.take('records.get', h.run('one more')), false)
  assert.equal(h.started.length, BRIDGE_MAX_RUNNING)
  turns.close()
  await h.end('r0')
  assert.equal(h.started.length, BRIDGE_MAX_RUNNING)
  assert.equal(turns.take('records.act', h.run('late')), false)
})

test('the reads are the operations contract\'s: every op a screen has that writes nothing, and none that writes', () => {
  const { operations } = JSON.parse(readFileSync(new URL('../../shared/types/operations-contract.json', import.meta.url), 'utf8')) as { operations: Array<{ name: string; kind: string; surfaces: string[] }> }
  const writesNothing = operations.filter(o => o.surfaces.includes('bridge') && (o.kind === 'read' || o.kind === 'compute')).map(o => o.name)
  const appOwn = ['runs.events', 'consult.events', 'documents.read']
  assert.deepEqual([...BRIDGE_READ_OPS].sort(), [...writesNothing, ...appOwn].sort())
})
