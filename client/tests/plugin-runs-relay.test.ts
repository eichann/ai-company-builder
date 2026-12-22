// A screen's runs (design 「係 B：AI の動きを画面に」 12/22): the server answers `runs.start` with what the app needs to start
// the person's consultation (the procedure's place, its pin, the folder), not what a screen may read. So an app that shows
// screens written for runs (`ui.app` ≥ RUNS_NEED_UI_APP) must take those calls itself, never relay the answer to the frame.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { APP_UI_VERSION, BRIDGE_LOCAL_OPS, parseBridgeCall } from '../shared/plugin-bridge-ops'
import { RUNS_NEED_UI_APP } from '../../shared/types/plugin-bridge'

test('an app that shows screens written for runs never relays a run call to the server as a plain call', () => {
  for (const op of ['runs.start', 'runs.list']) {
    const parsed = parseBridgeCall(op, { recordId: 'r1', step: 's', requestId: 'req-00000001' })
    const relayed = parsed.ok && parsed.value.to === 'server'
    if (APP_UI_VERSION >= RUNS_NEED_UI_APP) assert.equal(relayed, false, op)
    // Until then the app shows no such screen (screens.ts), and the server refuses runs to any other.
    else assert.equal(relayed, true, op)
  }
})

test('ui.confirm is the app\'s and goes to main\'s run holder: never to the server, listed in the hello so a screen may call it', () => {
  const parsed = parseBridgeCall('ui.confirm', { runId: 'run-1', waitId: 'w-1' })
  assert.ok(parsed.ok && parsed.value.to === 'runs')
  assert.ok((BRIDGE_LOCAL_OPS as readonly string[]).includes('ui.confirm'))
})
