// What of a run's log its server is sent (electron/features/browser/run-log.ts). A server refuses a whole log for one step,
// one key or one place past what it knows, so what an older one is sent is held here to its very limits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runLogFor } from '../electron/features/browser/run-log'
import { browserRunLogProblem, browserRunWritesProblem, isBrowserRunStepsLeftOut, type BrowserRunLogStep, type BrowserRunWriteStep } from '../../shared/core/browser-run-log'

const steps = (n: number): BrowserRunLogStep[] => Array.from({ length: n }, (_, i) => ({ page: i % 2 ? '/a' : '/b', action: 'type', label: '数量' }))
const write = (after: number): BrowserRunWriteStep => ({ after, frame: 1, method: 'POST', page: '/orders', outcome: 'done' })

test('a server that told no number: at most 60 steps, no count, no write after a step it does not have', () => {
  for (const started of [{ runId: 'r', leaseMs: 1 }, null, { logSteps: '300' }, { logSteps: 0 }, { logSteps: 1.5 }]) {
    const log = runLogFor(started, steps(200), [write(3), write(180)])
    assert.deepEqual(Object.keys(log).sort(), ['steps', 'writes'], JSON.stringify(started))
    assert.deepEqual([log.steps.length, log.writes?.map(w => w.after)], [60, [3, 60]])
  }
  // What it had no room for before is as before.
  assert.deepEqual(runLogFor({}, steps(12)), { steps: steps(12) })
})

test('a server that told how many it keeps: that many, the rest counted, all of it in the form the server checks', () => {
  const log = runLogFor({ logSteps: 300 }, steps(420), [write(200), write(420)])
  assert.deepEqual([log.steps, log.stepsLeftOut, log.writes?.map(w => w.after)], [steps(420).slice(0, 300), 120, [200, 300]])
  assert.equal(browserRunLogProblem(log.steps), null)
  assert.equal(browserRunWritesProblem(log.writes, log.steps.length), null)
  assert.ok(isBrowserRunStepsLeftOut(log.stepsLeftOut))
  assert.deepEqual(runLogFor({ logSteps: 300 }, steps(300)), { steps: steps(300) }, 'nothing left out is not said')
})
