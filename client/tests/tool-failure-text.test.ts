// A command the AI ran that failed shows its own text in the chat, bounded, end included (ui-stream-limits.ts
// `toolFailuresAsText`; chat-ui-and-history.md "Per-turn tool payload cap"). Staging 2026-12-03: a Python script refused by
// the Google relay ended its traceback with `[ACB_GOOGLE_GRANT:sheets]`, but a failed call reached the renderer as the
// chat server's connection words 「AIとの接続でエラーが発生しました。」, so 「Google の許可が要ります」 never showed. A broken
// connection still shows only those words.
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import os from 'node:os'
import { MockLanguageModelV3 } from 'ai/test'
import { DefaultChatTransport, readUIMessageStream, simulateReadableStream, type UIMessage } from 'ai'
import { googleGrantMessage } from '../../shared/core/google-relay'
import { googleGrantNeedsOf } from '../src/features/chat/relayNeeds'
import { AGENT_OUTPUT_LIMITS } from '../electron/ui-stream-limits'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const CONNECTION_WORDS = 'AIとの接続でエラーが発生しました。'

/** One turn of the real chat server whose agent streams `chunks`; the reply as the renderer reads it. */
async function replyOf(chunks: unknown[]): Promise<{ message: UIMessage | undefined; body: string }> {
  const { startChatServer } = await import('../electron/chat-server')
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    createConnection: () => ({
      id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: () => new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never }) }) }),
    }),
  } as never)
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'run it' }] }], companyId: 'co', companyRootPath: os.tmpdir(), workingDirectory: os.tmpdir(), appSessionId: 'conv-failure-01' }),
    })
    const body = await response.clone().text()
    const transport = new DefaultChatTransport<UIMessage>({ api: 'http://127.0.0.1/api/chat', fetch: async () => response })
    const stream = await transport.sendMessages({ chatId: 'c', messages: [], abortSignal: undefined, trigger: 'submit-message', messageId: undefined })
    let message: UIMessage | undefined
    for await (const m of readUIMessageStream({ stream, onError: () => {} })) message = m
    return { message, body }
  } finally { server.server.close() }
}

/** What ai-sdk-provider-claude-code 3.6.1 streams for a Bash call whose command exited with an error. */
function failedBash(result: string) {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'tool-input-start', id: 'b1', toolName: 'Bash', providerExecuted: true, dynamic: true },
    { type: 'tool-input-end', id: 'b1' },
    { type: 'tool-call', toolCallId: 'b1', toolName: 'Bash', input: JSON.stringify({ command: 'python3 sheet.py', description: '表を更新する' }), providerExecuted: true, dynamic: true },
    { type: 'tool-result', toolCallId: 'b1', toolName: 'Bash', result, isError: true, providerExecuted: true, dynamic: true },
    { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: '許可が必要です。' }, { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
  ]
}

test('a failed command shows its own text, bounded with its end kept, so the relay\'s marker reaches the chat\'s card', async () => {
  const traceback = 'Exit code 1\nTraceback (most recent call last):\n' + '  File "/work/sheet.py", line 8, in <module>\n'.repeat(500)
  const result = traceback.padEnd(20_000, '.') + '\nRuntimeError: ' + googleGrantMessage('Google の許可が要ります。', 'sheets')
  const { message } = await replyOf(failedBash(result))
  const bash = message?.parts.find(p => p.type === 'dynamic-tool') as Extract<UIMessage['parts'][number], { type: 'dynamic-tool' }> | undefined
  assert.equal(bash?.state, 'output-error')
  const errorText = (bash as { errorText: string }).errorText
  assert.ok(errorText.startsWith('Exit code 1\nTraceback'), errorText.slice(0, 80))
  assert.ok(JSON.stringify(errorText).length <= AGENT_OUTPUT_LIMITS.maxTotal, `errorText ${errorText.length}`)
  assert.deepEqual(googleGrantNeedsOf(message!.parts as never), ['sheets'])
})

test('a broken connection still shows only the chat server\'s words, never the text it carried', async () => {
  const { body } = await replyOf([
    { type: 'stream-start', warnings: [] },
    { type: 'error', error: 'upstream said: token=sk-secret-value' },
    { type: 'finish', finishReason: { unified: 'error', raw: 'error' }, usage },
  ])
  assert.ok(body.includes(CONNECTION_WORDS), body)
  assert.ok(!body.includes('sk-secret-value'), body)
})
