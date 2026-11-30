// 「本人の頼み」 through the real main.ts (chat-and-agents.md "The person's own words"): the app window's own input events
// are what let main issue a mark — a send press the shell saw on that window, used once —, and nothing else does.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { loadMain, type MainHarness } from './ipc-harness/main-harness.ts'

let h: MainHarness

before(async () => {
  h = await loadMain()
  await h.startApp()
})
after(() => h.shutdown())

/** An invoke from the main window's main frame (the harness's plain invoke carries no frame). */
function fromMain<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = h.fake.handlers.get(channel)!
  const sender = h.renderer()
  return handler({ sender: Object.assign(sender, { mainFrame: { frameTreeNodeId: 1 } }), senderFrame: { frameTreeNodeId: 1 } } as never, ...args) as Promise<T>
}
const ask = () => fromMain<{ mark: string | null }>('chat:markOwnWords', 'co', 'conv-1', 'この件を完了にして')

test('a mark only after a send press on the app window itself, one per press; typing, moving the mouse or a frame other than the main one gets none', async () => {
  const window = h.renderer()
  assert.deepEqual(await ask(), { mark: null })
  window.emit('before-input-event', {}, { type: 'keyDown', key: 'x', isAutoRepeat: false })
  // Plain Enter (an IME's confirmation) is typing, not sending.
  window.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false, meta: false, control: false, isComposing: false })
  window.emit('input-event', {}, { type: 'mouseMove' })
  assert.deepEqual(await ask(), { mark: null })
  window.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false, meta: true, control: false, isComposing: false })
  // A subframe (a plugin's screen, a rich reply) asking at that press: refused, and the press stays for the app's frame.
  const handler = h.fake.handlers.get('chat:markOwnWords')!
  assert.deepEqual(await handler({ sender: Object.assign(window, { mainFrame: { frameTreeNodeId: 1 } }), senderFrame: { frameTreeNodeId: 2 } } as never, 'co', 'conv-1', 'x'), { mark: null })
  const first = await ask()
  assert.match(first.mark ?? '', /^[0-9a-f-]{36}$/)
  assert.deepEqual(await ask(), { mark: null })
  window.emit('input-event', {}, { type: 'mouseDown' })
  assert.notEqual((await ask()).mark, null)
})
