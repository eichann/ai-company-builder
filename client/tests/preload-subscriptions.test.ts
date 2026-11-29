// The renderer's event subscriptions (preload.ts `subscribe`): every open consultation tab stays mounted and listens
// to the chat events, so ~30 tabs once meant ~30 ipcRenderer listeners per channel and MaxListenersExceededWarning
// (staging 2026-11-29). One ipcRenderer listener per channel is shared, and the count goes back to none when the
// tabs close.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as electronFake from './ipc-harness/fake-electron.ts'
import type { ElectronAPI } from '../shared/ipc-contract'

const CLIENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

async function loadPreload(): Promise<ElectronAPI> {
  const realRequire = createRequire(path.join(CLIENT, 'electron/preload.ts'))
  // preload.ts is CommonJS in the app (`require('electron')`); give it one (as tests/ipc-harness/inventory.ts does).
  ;(globalThis as { require?: unknown }).require = (id: string) => (id === 'electron' ? electronFake : realRequire(id))
  await import('../electron/preload.ts')
  return electronFake.renderer.exposed.electronAPI as ElectronAPI
}

const CHAT_CHANNELS = ['chatHistory:changed', 'handoff:changed', 'voice:event', 'agent-interaction:request', 'agent-interaction:closed', 'tool-approval-request'] as const

test('thirty open consultations share one ipcRenderer listener per channel, and none is left once they close', async () => {
  const api = await loadPreload()
  const { renderer } = electronFake
  const baseline = CHAT_CHANNELS.map(c => renderer.listenerCount(c))
  const seen: number[] = []
  const tabs = Array.from({ length: 30 }, (_, i) => [
    api.onChatHistoryChanged(() => { seen.push(i) }),
    api.onHandoffChanged(() => {}),
    api.voiceInput.onEvent(() => {}),
    api.onAgentInteraction(() => {}),
    api.onAgentInteractionClosed(() => {}),
    api.onToolApprovalRequest(() => {}),
  ])
  for (const channel of CHAT_CHANNELS) assert.ok(renderer.listenerCount(channel) <= 1, `${channel}: ${renderer.listenerCount(channel)} listeners`)
  renderer.emit('chatHistory:changed', { companyId: 'c1', sessionId: 's1', kind: 'save' })
  assert.equal(seen.length, 30, 'every tab still hears the event')
  for (const offs of tabs) for (const off of offs) off()
  assert.deepEqual(CHAT_CHANNELS.map(c => renderer.listenerCount(c)), baseline)
})

test('an unsubscribed tab hears nothing more; the others still do, even when one of them throws', async () => {
  const api = await loadPreload()
  const heard: string[] = []
  const offA = api.onHandoffChanged(() => { heard.push('a') })
  const offB = api.onHandoffChanged(() => { throw new Error('a broken tab') })
  const offC = api.onHandoffChanged(() => { heard.push('c') })
  // The thrown error is still reported (thrown again on a timer: an uncaught error in the window), never swallowed.
  const rethrown: Array<() => void> = []
  const realSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = ((fn: () => void) => { rethrown.push(fn); return 0 }) as unknown as typeof setTimeout
  try {
    electronFake.renderer.emit('handoff:changed', { companyId: 'c1', sessionId: 's1' })
    assert.deepEqual(heard, ['a', 'c'])
    assert.equal(rethrown.length, 1)
    assert.throws(rethrown[0], /a broken tab/)
    offA(); offA()
    electronFake.renderer.emit('handoff:changed', { companyId: 'c1', sessionId: 's1' })
    assert.deepEqual(heard, ['a', 'c', 'c'], 'a second unsubscribe of the same tab removes nothing else')
  } finally { globalThis.setTimeout = realSetTimeout }
  offB(); offC()
  assert.equal(electronFake.renderer.listenerCount('handoff:changed'), 0)
})

test('one callback subscribed twice is two subscriptions: it hears each event twice until both are removed', async () => {
  const api = await loadPreload()
  let calls = 0
  const callback = () => { calls++ }
  const first = api.onChatHistoryChanged(callback)
  const second = api.onChatHistoryChanged(callback)
  electronFake.renderer.emit('chatHistory:changed', { companyId: 'c1', sessionId: 's1', kind: 'save' })
  assert.equal(calls, 2)
  first()
  electronFake.renderer.emit('chatHistory:changed', { companyId: 'c1', sessionId: 's1', kind: 'save' })
  assert.equal(calls, 3)
  second()
  assert.equal(electronFake.renderer.listenerCount('chatHistory:changed'), 0)
})
