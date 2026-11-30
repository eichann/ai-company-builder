/**
 * とまり's turn through the real chat server (とまり design §4-4, pieces T5 + T10): T5's narrowing carries とまり's session
 * (`prepare`, `inputMessages`). Guards:
 * - a とまり turn without a session to resume gets the brief and the member's latest words — never the visible conversation
 *   before them — and its compaction step; an ordinary consultation through the same server is exactly as before;
 * - the conversation's own settings never widen the narrowing: what とまり may not have stays out even if `prepare` adds it.
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { makeTempDir, removeTempDir } from '../../shared/testing/temp-dirs'
import { createTomariStore } from '../electron/features/tomari/store'
import { createTomariSession } from '../electron/features/tomari/session'
import { TOMARI_NAME_LINE, tomariTurnNarrowing } from '../electron/features/tomari/turn'
import { narrowedConnection, type TurnNarrowing } from '../electron/features/chat/narrowed-turn'
import type { AgentConnection } from '../electron/agents/connection'
import { CONSULTATION_TOOLS } from '../shared/turn-tools'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
type Request = Parameters<AgentConnection['createChatModel']>[0]

/** A fake Claude Code: records each model request and the prompt it was given. */
function fakeAgent() {
  const seen: Array<{ request: Request; prompt: string }> = []
  const connection = {
    id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
    createTitleModel: () => { throw new Error('no title') },
    createChatModel: (request: Request) => {
      const entry = { request, prompt: '' }
      seen.push(entry)
      return new MockLanguageModelV3({
        doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
          entry.prompt = JSON.stringify(options.prompt.filter(m => m.role !== 'system'))
          return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }
        },
      })
    },
  } as unknown as AgentConnection
  return { connection, seen }
}

async function chatTurn(narrowing: TurnNarrowing, agent: ReturnType<typeof fakeAgent>, appSessionId: string, texts: string[]) {
  const { startChatServer } = await import('../electron/chat-server')
  const server = await startChatServer({
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    createConnection: () => narrowedConnection(agent.connection, 'claude-code', narrowing),
  } as never)
  try {
    const messages = texts.map((text, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text }] }))
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, companyId: 'co1', workingDirectory: os.tmpdir(), appSessionId }),
    })
    await res.text()
  } finally { server.server.close() }
  return agent.seen.at(-1)!
}

test('a とまり turn without a session reads the brief and the latest words only; an ordinary consultation is as before', async () => {
  const root = makeTempDir('acb-tomari-turn-')
  roots.push(root)
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => 'user_a', session: () => 'c', log: { warn: () => {} } })
  const session = createTomariSession({ store, userId: () => 'user_a', compaction: () => ({ length: 'long' }), shown: async () => true })
  const opened = await session.open('co1')
  assert.ok(opened.offered)
  const narrowing = tomariTurnNarrowing({ isTomari: session.isTomari, isHanded: () => false, reads: () => [], prepare: session.prepare, inputMessages: session.inputMessages })

  const agent = fakeAgent()
  const tomari = await chatTurn(narrowing, agent, opened.conversationId, ['ずっと前の秘密の話', 'その答え', '今日なにをすればいい？'])
  assert.match(tomari.prompt, /とまりの会話の続き/)
  assert.match(tomari.prompt, /今日なにをすればいい？/)
  // とまり knows its own name in every turn (a name line only, before the member's words).
  assert.ok(tomari.prompt.includes(TOMARI_NAME_LINE))
  assert.ok(tomari.prompt.indexOf(TOMARI_NAME_LINE) < tomari.prompt.indexOf('今日なにをすればいい？'))
  assert.doesNotMatch(tomari.prompt, /ずっと前の秘密の話/, 'not the visible conversation before them')
  assert.equal(tomari.request.contextCompaction?.length, 'long')
  assert.equal(tomari.request.ownTools, 'read')

  const ordinary = await chatTurn(narrowing, agent, 'consultation-1', ['ずっと前の秘密の話', 'その答え', '今日なにをすればいい？'])
  assert.match(ordinary.prompt, /ずっと前の秘密の話/, 'an ordinary consultation without a session still reads its history')
  assert.doesNotMatch(ordinary.prompt, /とまりの会話の続き/)
  assert.ok(!ordinary.prompt.includes(TOMARI_NAME_LINE), 'an ordinary consultation is not とまり')
  assert.equal(ordinary.request.contextCompaction, undefined)
  assert.equal(ordinary.request.ownTools, undefined)
})

test('the conversation\'s own settings never widen its narrowing', () => {
  const agent = fakeAgent()
  const narrowing: TurnNarrowing = {
    turnOf: () => ({
      tools: { ...CONSULTATION_TOOLS, ownTools: 'read', webResearch: false, browser: false },
      refusedFor: () => null,
      // A careless prepare puts back what the narrowing took out: only its own two settings are taken.
      prepare: request => ({ ...request, ownTools: undefined, webResearch: {} as never, browserRequest: {} as never, browserInspect: {} as never, resumeId: 'r1' }) as never,
    }),
  }
  narrowedConnection(agent.connection, 'claude-code', narrowing).createChatModel({ appSessionId: 'x', webResearch: {} as never } as Request)
  const { request } = agent.seen[0]
  assert.equal(request.ownTools, 'read')
  assert.equal(request.webResearch, undefined)
  assert.equal(request.browserRequest, undefined)
  assert.equal(request.browserInspect, undefined)
  assert.equal(request.resumeId, 'r1', 'its own setting is taken')
})
