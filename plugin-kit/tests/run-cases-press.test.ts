// What a case's steps send to the real server's plugin bridge: a `screen` step is a person's press on the screen, so it
// carries the app's press mark (a ui.app 3 screen's change without it is refused NOT_PRESSED); a `compute` step does not.
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { parseCase } from '../src/real/cases'
import { runCase } from '../src/real/run-cases'
import type { RealWorld } from '../src/real/world'

test('ケースの screen の手順は人が画面で押した呼び出しとして送り、compute の手順は押した印なしで送る', async () => {
  const sent: Array<{ path: string; body: Record<string, unknown> }> = []
  const req = async (method: string, path: string, body?: Record<string, unknown>) => {
    if (method === 'POST' && path.endsWith('/plugin-bridge')) sent.push({ path, body: body ?? {} })
    return { status: 200, body: { success: true, data: {} }, data: {} }
  }
  const w = {
    base: 'http://127.0.0.1:1', companyId: 'co', pluginId: 'p', userIds: { 'u-a': 'u1' }, recordIds: {}, hasOutside: false, outsideIds: {},
    as: () => req, sink: req, refusedOutside: () => [], serial: <T>(fn: () => Promise<T>) => fn(), notes: [], home: '/nowhere',
    reset: async () => {}, moveCore: async () => {}, close: async () => {},
  } as unknown as RealWorld
  const parsed = parseCase('c.yaml', 'name: 押した印\nkind: example\nsteps:\n  - { as: u-a, screen: { op: records.query, args: { type: deal } } }\n  - { as: u-a, compute: order, input: { a: 1 } }\n')
  assert.ok(parsed.ok, JSON.stringify(parsed))
  await runCase(w, parsed.value, '0.1.0')
  assert.deepEqual(sent.map(s => [s.body.op, s.body.pressed]), [['records.query', true], ['compute.run', undefined]])
})
