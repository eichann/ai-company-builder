// The preload functions that do more than forward their arguments (the rest is
// pinned by ipc-contract.test.ts, which records the IPC each one makes but not
// what it hands back to the renderer). Moving the preload into area files must
// keep these bodies as they are.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as electronFake from './ipc-harness/fake-electron.ts'
import type { ElectronAPI, FileChangeEvent } from '../shared/ipc-contract'
import type { ChatSaveReceipt, ChatSession } from '../shared/chat-history'

const CLIENT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

async function loadPreload(): Promise<ElectronAPI> {
  const realRequire = createRequire(path.join(CLIENT, 'electron/preload.ts'))
  // preload.ts is CommonJS in the app (`require('electron')`); give it one (as tests/ipc-harness/inventory.ts does).
  ;(globalThis as { require?: unknown }).require = (id: string) => (id === 'electron' ? electronFake : realRequire(id))
  await import('../electron/preload.ts')
  return electronFake.renderer.exposed.electronAPI as ElectronAPI
}

const realSendSync = electronFake.ipcRenderer.sendSync
afterEach(() => { electronFake.ipcRenderer.sendSync = realSendSync })
/** Main's answer to the next sendSync calls. */
function mainAnswers(answer: unknown): void {
  electronFake.ipcRenderer.sendSync = (channel: string, ...args: unknown[]) => {
    electronFake.renderer.calls.push({ method: 'sendSync', channel, args })
    return answer
  }
}

const session = { id: 's1' } as unknown as ChatSession

test('saving a conversation on close: main\'s error reaches the renderer as a thrown Error, never as a receipt', async () => {
  const api = await loadPreload()
  for (const [flush, channel] of [[api.flushChatSession, 'chatHistory:flushSession'], [api.flushTomariSession, 'tomari:flushSession']] as const) {
    mainAnswers({ error: 'ディスクがいっぱいです' })
    assert.throws(() => flush('c1', session), (error: unknown) => error instanceof Error && error.message === 'ディスクがいっぱいです', channel)
    const receipt = { saved: true } as unknown as ChatSaveReceipt
    mainAnswers({ result: receipt })
    assert.equal(flush('c1', session), receipt, `${channel}: the receipt itself, not main's envelope`)
  }
})

test('onFileChange hands each change of a batch on its own, in order; onFileChanges the batch once', async () => {
  const api = await loadPreload()
  const single: FileChangeEvent[] = []
  const batches: FileChangeEvent[][] = []
  const offSingle = api.onFileChange(change => { single.push(change) })
  const offBatches = api.onFileChanges(changes => { batches.push(changes) })
  const batch: FileChangeEvent[] = [
    { type: 'change', path: '/c/a.md' }, { type: 'add', path: '/c/b.md' }, { type: 'unlink', path: '/c/c.md' },
  ]
  try {
    electronFake.renderer.emit('fs:changes', batch)
    assert.deepEqual(single, batch)
    assert.deepEqual(batches, [batch])
  } finally {
    offSingle()
    offBatches()
  }
})
