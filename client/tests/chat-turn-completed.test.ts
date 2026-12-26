// Whether an AI ended its reply by itself and what it said last, as main learns it (chat-turns.ts `responseEnded`): what a run that goes on from an
// answer is judged by (features/ai-turns/claims.ts `turnEnded`). Through the real chat server: a limit, an error, a reply cut
// off or a stop is never a reply that ended.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { trustingChatPlace } from './chat-place-trusting.ts'
import { createChatTurns } from '../electron/chat-turns'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const said = [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: '作りました。' }, { type: 'text-end', id: 't' }]
const finish = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: unified }, usage })

async function reply(chunks: unknown[], limit?: string, before?: string): Promise<Array<[string, string | null]>> {
  const ended: Array<[string, string | null]> = []
  let awake = 0, awakeSeen = false
  const { startChatServer } = await import('../electron/chat-server')
  const { createClaudeConnection } = await import('../electron/agents/claude')
  const host = {
    chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    turnEnded: (id: string, words: string | null) => ended.push([id, words]),
    keepAwake: () => { awake++; return () => { awake-- } },
  }
  let limitNow = limit
  const server = await startChatServer({
    ...host,
    createConnection: () => ({
      ...createClaudeConnection(host as never),
      readMetadata: () => ({}),
      createChatModel: (request: { onEvent?: (e: unknown) => void }) => {
        const status = limitNow
        if (status) request.onEvent?.({ type: 'rate-limits', update: () => ({ status, updatedAt: 1 }) })
        return new MockLanguageModelV3({ doStream: async () => { assert.equal(awake, 1, 'the PC is kept awake while the AI works'); awakeSeen = true; return { stream: simulateReadableStream({ chunks: chunks as never }) } } })
      },
    }),
  } as never)
  const send = async (id: string) => (await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
    method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '続けて' }] }], companyId: 'co', companyRootPath: os.tmpdir(), workingDirectory: os.tmpdir(), appSessionId: id }),
  })).text()
  try {
    // Another conversation's turn first, with what it was told of the limit.
    if (before) {
      limitNow = before
      await send('conv-other-01')
      ended.length = 0
      limitNow = limit
    }
    await send('conv-ended-01')
    assert.deepEqual([awakeSeen, awake], [true, 0], 'and may sleep once the reply is over, however it ended')
    return ended
  } finally { server.server.close() }
}

test('only a reply the AI ended by itself is told, with its last words: not one cut off, refused at the usage limit or failed', async () => {
  assert.deepEqual(await reply([...said, finish('stop')], 'allowed'), [['conv-ended-01', '作りました。']])
  for (const [chunks, limit] of [
    [[...said, finish('stop')], 'rejected'], [[...said, finish('length')], undefined], [[...said, finish('other')], undefined],
    [[said[0], { type: 'error', error: new Error('529') }, finish('error')], undefined],
  ] as const) assert.deepEqual(await reply([...chunks], limit), [['conv-ended-01', null]])
})

test('the limit is this turn\'s own: another conversation\'s refusal does not undo a reply that ended', async () => {
  assert.deepEqual(await reply([...said, finish('stop')], undefined, 'rejected'), [['conv-ended-01', '作りました。']])
})

test('…nor one that was stopped, whatever is said when it is over', () => {
  const ended: Array<string | null> = []
  const turns = createChatTurns(undefined, { responseEnded: (_id, said) => ended.push(said) })
  const turn = turns.track({ appSessionId: 'c' }, new AbortController().signal)
  turns.abortAll()
  turn.end('終わりました')
  turns.track({ appSessionId: 'c' }, new AbortController().signal).end()
  assert.deepEqual(ended, [null, null])
})

test('the PC is kept awake until the last running reply is over: stopped, ended twice or side by side', () => {
  let awake = 0
  const turns = createChatTurns(undefined, { keepAwake: () => { awake++; return () => { awake-- } } })
  const track = (id: string) => turns.track({ appSessionId: id }, new AbortController().signal)
  assert.equal(awake, 0)
  const a = track('a'), b = track('b')
  turns.abort(info => info.appSessionId === 'a')
  a.end()
  a.end()
  assert.equal(awake, 1, 'the other one still works')
  b.end('できました')
  assert.equal(awake, 0)
})

test('a PC that cannot be kept awake does not stop the AI', () => {
  const turns = createChatTurns(undefined, { keepAwake: () => { throw new Error('refused') } })
  const turn = turns.track({ appSessionId: 'a' }, new AbortController().signal)
  assert.equal(turns.isRunning('a'), true)
  turn.end()
  assert.equal(turns.runningCount(), 0)
})
