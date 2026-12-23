// A plugin screen's calls take turns (client/shared/bridge-turns.ts): a screen that reads a lot at once gets every
// answer, in order; what the person pressed never waits behind reads; the wait is bounded and gone with the screen.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { BRIDGE_MAX_RUNNING, BRIDGE_MAX_WAITING, BRIDGE_READ_OPS, createBridgeTurns, PRESS_WAITS_MS } from '../shared/bridge-turns'

const settle = () => new Promise(r => setImmediate(r))

/** Calls that stay open until told: `started` in the order they ran, `end(name)` finishes one. */
function held() {
  const started: string[] = []
  const ends = new Map<string, () => void>()
  return { started, run: (name: string) => () => { started.push(name); return new Promise<void>(r => { ends.set(name, r) }) }, end: async (name: string) => { ends.get(name)!(); await settle() } }
}

const never = () => { assert.fail('refused') }

test('reads past what runs at once wait and then run in the order asked; one that throws gives its place on', async () => {
  const turns = createBridgeTurns(2, 10)
  const h = held()
  turns.take('records.get', async () => { h.started.push('a'); throw new Error('x') }, never)
  for (const n of ['b', 'c', 'd', 'e']) turns.take('records.get', h.run(n), never)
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
  for (let i = 0; i < BRIDGE_MAX_RUNNING + BRIDGE_MAX_WAITING; i++) turns.take('records.trail', h.run(`r${i}`), never)
  h.started.length = 0
  for (const op of ['records.act', 'runs.stop', 'ui.open', 'records.later']) turns.take(op, h.run(op), never)
  assert.deepEqual(h.started, ['records.act', 'runs.stop', 'ui.open', 'records.later'])
  turns.close()
})

test('a stop runs at once past a full queue of presses; it never waits: past its own places it is refused', () => {
  const turns = createBridgeTurns()
  const h = held()
  for (let i = 0; i < BRIDGE_MAX_RUNNING + BRIDGE_MAX_WAITING; i++) turns.take('records.act', h.run(`p${i}`), never)
  let full = 0
  turns.take('records.act', h.run('one more'), () => { full++ })
  assert.equal(full, 1)
  h.started.length = 0
  for (let i = 0; i < BRIDGE_MAX_RUNNING; i++) turns.take('runs.stop', h.run('stop'), never)
  assert.equal(h.started.length, BRIDGE_MAX_RUNNING)
  turns.take('runs.stop', h.run('too many'), () => { full++ })
  assert.deepEqual([full, h.started.includes('too many')], [2, false])
  turns.close()
})

test('a press that waited over the limit is refused once and never run; a read waits as long as it takes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const turns = createBridgeTurns(1, 10)
  const h = held()
  const refused: string[] = []
  const take = (op: string, name: string) => { turns.take(op, h.run(name), () => { refused.push(name) }) }
  take('records.act', 'first'); take('records.get', 'read')
  take('records.act', 'old'); take('records.get', 'waiting read')
  t.mock.timers.tick(PRESS_WAITS_MS - 1)
  take('records.act', 'young')
  assert.deepEqual(refused, [])
  t.mock.timers.tick(1)
  assert.deepEqual(refused, ['old'])
  await h.end('first')
  await h.end('read')
  assert.deepEqual(h.started, ['first', 'read', 'young', 'waiting read'])
  t.mock.timers.tick(PRESS_WAITS_MS * 2)
  assert.deepEqual(refused, ['old'])
})

test('a press too old by the clock is refused when its turn comes, though its timer never ran (a PC that slept, a hidden screen); the next one runs', async () => {
  let clock = 1_000_000
  const turns = createBridgeTurns(1, 10, () => clock)
  const h = held()
  const refused: string[] = []
  const take = (name: string) => { turns.take('records.act', h.run(name), () => { refused.push(name) }) }
  take('first'); take('old')
  clock += PRESS_WAITS_MS + 1
  take('young')
  await h.end('first')
  assert.deepEqual([refused, h.started], [['old'], ['first', 'young']])
  // A clock set back tells nothing of how long it waited: not run either.
  take('unknown')
  clock -= 1
  await h.end('young')
  assert.deepEqual([refused, h.started], [['old', 'unknown'], ['first', 'young']])
})

test('the wait is bounded: one more read is refused; a closed screen\'s waiting calls never run', async () => {
  const turns = createBridgeTurns()
  const h = held()
  let refused = 0
  for (let i = 0; i < BRIDGE_MAX_RUNNING + BRIDGE_MAX_WAITING; i++) turns.take('records.get', h.run(`r${i}`), never)
  turns.take('records.get', h.run('one more'), () => { refused++ })
  assert.equal(refused, 1)
  assert.equal(h.started.length, BRIDGE_MAX_RUNNING)
  turns.close()
  await h.end('r0')
  turns.take('records.act', h.run('late'), never)
  assert.equal(h.started.length, BRIDGE_MAX_RUNNING)
})

test('the reads are the operations contract\'s: every op a screen has that writes nothing, and none that writes', () => {
  const { operations } = JSON.parse(readFileSync(new URL('../../shared/types/operations-contract.json', import.meta.url), 'utf8')) as { operations: Array<{ name: string; kind: string; surfaces: string[] }> }
  const writesNothing = operations.filter(o => o.surfaces.includes('bridge') && (o.kind === 'read' || o.kind === 'compute')).map(o => o.name)
  const appOwn = ['runs.events', 'consult.events', 'documents.read']
  assert.deepEqual([...BRIDGE_READ_OPS].sort(), [...writesNothing, ...appOwn].sort())
})
