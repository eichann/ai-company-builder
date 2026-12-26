// What this computer can do is one answer (electron/os-abilities.ts), and every door that needs it asks before it starts anything.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { osAbilities } from '../electron/os-abilities'
import { createCodexConnection, getCodexStatus } from '../electron/agents/codex'
import { generateCodexText } from '../electron/agents/codex-text'
import { writeCodexHandoff } from '../electron/handoff/codex'
import { CODEX_WINDOWS_UNSUPPORTED } from '../shared/agent'

async function on<T>(platform: string, work: () => Promise<T>): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')!
  Object.defineProperty(process, 'platform', { ...own, value: platform })
  try { return await work() } finally { Object.defineProperty(process, 'platform', own) }
}

test('what each system can do today', () => {
  assert.deepEqual(osAbilities('darwin'), { enclosesCommands: true, runsCodex: true, recognizesSpeech: true, keepsWindowBehind: true })
  assert.deepEqual(osAbilities('linux'), { enclosesCommands: true, runsCodex: true, recognizesSpeech: false, keepsWindowBehind: false })
  assert.deepEqual(osAbilities('win32'), { enclosesCommands: false, runsCodex: false, recognizesSpeech: false, keepsWindowBehind: false })
})

test('where Codex cannot run, every way to it says so and starts nothing', async () => {
  let started = 0
  const start = (): never => { started++; throw new Error('started') }
  const connection = createCodexConnection({ getShellEnv: () => ({}) } as unknown as Parameters<typeof createCodexConnection>[0], start, async () => { started++; return null as never })
  await on('win32', async () => {
    assert.equal(connection.authenticationError(), CODEX_WINDOWS_UNSUPPORTED)
    assert.equal((await getCodexStatus({}, undefined, async () => { started++; return null as never })).unsupported, true)
    const model = connection.createChatModel({ modelId: 'm' }) as unknown as { doStream(o: object): Promise<unknown> }
    const said = (why: Error) => why.message === CODEX_WINDOWS_UNSUPPORTED
    await assert.rejects(model.doStream({ prompt: [] }), said)
    await assert.rejects(generateCodexText({ signal: new AbortController().signal } as Parameters<typeof generateCodexText>[0], start), said)
    await assert.rejects(writeCodexHandoff({ input: {}, signal: new AbortController().signal } as unknown as Parameters<typeof writeCodexHandoff>[0], start), said)
  })
  assert.equal(started, 0)
  assert.equal(await on('darwin', async () => connection.authenticationError()), undefined)
})
