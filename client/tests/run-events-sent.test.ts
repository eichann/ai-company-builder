// The kinds the plugin kit takes as sent by the app (shared/run-events-sent.ts) are the ones plugin-steps/runs.ts writes.
// A kind written there and not listed is a type error (`write`); one listed that nothing writes is refused here, so the
// kit's demo never leaves the 「これから使えるようになります」 mark off for something the app does not send.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { APP_KINDS_AFTER_CONFIRM, APP_RUN_EVENT_KINDS } from '../shared/run-events-sent'

test('アプリが届けると言っている出来事は、どれも本当に書き出している', () => {
  const source = readFileSync(join(import.meta.dirname, '../electron/features/plugin-steps/runs.ts'), 'utf8').replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '')
  const written = new Set([
    // write(run, { kind: 'x' … }) and its two-way form, and end(run, 'x', …).
    ...[...source.matchAll(/write\(run,[^\n]*?\{ kind: '(\w+)'/g)].map(m => m[1]),
    ...[...source.matchAll(/^\s*[?:] \{ kind: '(\w+)', waitId/gm)].map(m => m[1]),
    ...[...source.matchAll(/\bend\(run, '(\w+)'/g)].map(m => m[1]),
  ])
  assert.deepEqual([...APP_RUN_EVENT_KINDS].sort(), [...written].sort())
  assert.deepEqual(APP_KINDS_AFTER_CONFIRM.filter(k => !APP_RUN_EVENT_KINDS.includes(k)), [])
})
