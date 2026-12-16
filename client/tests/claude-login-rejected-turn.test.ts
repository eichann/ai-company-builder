// Owner report 2026-12-16: a member's Claude Code was signed in with an account removed from the company's Claude
// organisation. `claude auth status` still said signed in, every turn failed with the provider's English, and nothing
// offered a way out. Through the real chat server and Claude's connection: such a turn reads the app's words (which the
// chat answers with its sign-in card) and tells main's sign-in (services/claude-sign-in.ts `loginRejected`); a turn that
// ends well tells it the login works; any other failure tells nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { trustingChatPlace } from './chat-place-trusting.ts'
import { CLAUDE_LOGIN_REJECTED_WORDS } from '../shared/claude-sign-in'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

async function turn(chunks: unknown[]): Promise<{ body: string; told: string[] }> {
  const told: string[] = []
  const { startChatServer } = await import('../electron/chat-server')
  const { createClaudeConnection } = await import('../electron/agents/claude')
  const host = {
    chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    claudeLogin: { rejected: () => told.push('rejected'), accepted: () => told.push('accepted') },
  }
  const claude = createClaudeConnection(host as never)
  const server = await startChatServer({
    ...host,
    createConnection: () => ({
      ...claude,
      readMetadata: () => ({}),
      createChatModel: () => new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never }) }) }),
    }),
  } as never)
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '見積書を作って' }] }], companyId: 'co', companyRootPath: os.tmpdir(), workingDirectory: os.tmpdir(), appSessionId: 'conv-login-01' }),
    })
    return { body: await response.text(), told }
  } finally { server.server.close() }
}

/** What ai-sdk-provider-claude-code 3.6.1 hands on for the CLI's refused login (a LoadAPIKeyError). */
const rejected = Object.assign(new Error('API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has been revoked."}} · Please run /login'), { name: 'AI_LoadAPIKeyError' })

test('a turn Anthropic refused for its login reads the app\'s words and tells main\'s sign-in, never the provider\'s English', async () => {
  const { body, told } = await turn([
    { type: 'stream-start', warnings: [] },
    { type: 'error', error: rejected },
    { type: 'finish', finishReason: { unified: 'error', raw: 'error' }, usage },
  ])
  assert.ok(body.includes(CLAUDE_LOGIN_REJECTED_WORDS), body)
  assert.ok(!body.includes('OAuth token'), body)
  assert.deepEqual(told, ['rejected'])
})

test('a turn that ends well tells main the login works; another failure tells nothing', async () => {
  const ok = await turn([
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: '作りました。' }, { type: 'text-end', id: 't' },
    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
  ])
  assert.deepEqual(ok.told, ['accepted'])
  const broken = await turn([
    { type: 'stream-start', warnings: [] },
    { type: 'error', error: new Error('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}') },
    { type: 'finish', finishReason: { unified: 'error', raw: 'error' }, usage },
  ])
  assert.ok(!broken.body.includes(CLAUDE_LOGIN_REJECTED_WORDS), broken.body)
  assert.deepEqual(broken.told, [])
})
