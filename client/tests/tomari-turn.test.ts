/**
 * とまり's turn through the real chat server (とまり design §4-4, pieces T5 + T10): T5's narrowing carries とまり's session
 * (`prepare`, `inputMessages`). Guards:
 * - a とまり turn without a session to resume gets the brief and the member's latest words — never the visible conversation
 *   before them — and its compaction step; an ordinary consultation through the same server is exactly as before;
 * - the conversation's own settings never widen the narrowing: what とまり may not have stays out even if `prepare` adds it;
 * - a turn the AI provider's safety system refused shows plain Japanese, not the provider's English, and とまり's next turn
 *   starts a new session even though the screen still sends the refused one (no endless refusal); an ordinary
 *   consultation gets the general words and keeps its session.
 */
import { test, after } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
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
import { createClaudeConnection, isClaudeSafetyRefusal, withoutRefusalText } from '../electron/agents/claude'

const roots: string[] = []
after(() => { for (const r of roots) removeTempDir(r) })
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
type Request = Parameters<AgentConnection['createChatModel']>[0]

/** A fake Claude Code: records each model request and the prompt it was given. */
function fakeAgent(refuse: () => boolean = () => false) {
  const seen: Array<{ request: Request; prompt: string }> = []
  const connection = {
    id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
    isSafetyRefusal: isClaudeSafetyRefusal,
    createTitleModel: () => { throw new Error('no title') },
    createChatModel: (request: Request) => {
      const entry = { request, prompt: '' }
      seen.push(entry)
      return new MockLanguageModelV3({
        doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
          entry.prompt = JSON.stringify(options.prompt.filter(m => m.role !== 'system'))
          // An earlier error of another kind (a tool's bad input) first: it must not stop the refusal from being handled.
          if (refuse()) return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error('Invalid input for tool records_list') }, { type: 'error', error: Object.assign(new Error(REFUSAL), { exitCode: 1 }) }] as never }) }
          return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }
        },
      })
    },
  } as unknown as AgentConnection
  return { connection, seen }
}

/** What Claude Code threw for the owner's refused turn (0.7.10, 2026-12-05). */
const REFUSAL = 'API Error: Opus 5.5\'s safeguards flagged this message (https://www.anthropic.com/legal/aup). This sometimes happens with safe, normal conversations. Claude Code can\'t respond to this message with Opus 5.5. Try rephrasing the request in a new session or change your model. Details: `[reasoning_extraction]`'

async function chatTurn(narrowing: TurnNarrowing, agent: ReturnType<typeof fakeAgent>, appSessionId: string, texts: string[], extra: Record<string, unknown> = {}) {
  const { startChatServer } = await import('../electron/chat-server')
  let body = ''
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    createConnection: () => narrowedConnection(agent.connection, 'claude-code', narrowing),
  } as never)
  try {
    const messages = texts.map((text, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', parts: [{ type: 'text', text }] }))
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, companyId: 'co1', workingDirectory: os.tmpdir(), appSessionId, ...extra }),
    })
    body = await res.text()
  } finally { server.server.close() }
  return { ...agent.seen.at(-1)!, body }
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

test('a turn the AI provider refused: plain Japanese, and とまり\'s next turn starts a new session instead of the refused one', async () => {
  const root = makeTempDir('acb-tomari-turn-')
  roots.push(root)
  const store = createTomariStore({ dir: () => path.join(root, 'tomari'), userId: () => 'user_a', session: () => 'c', log: { warn: () => {} } })
  const session = createTomariSession({ store, userId: () => 'user_a', shown: async () => true })
  const opened = await session.open('co1')
  assert.ok(opened.offered)
  const narrowing = tomariTurnNarrowing({ isTomari: session.isTomari, isHanded: () => false, reads: () => [], prepare: session.prepare, inputMessages: session.inputMessages, safetyRefused: session.safetyRefused })
  let refuse = true
  const agent = fakeAgent(() => refuse)
  // The screen holds the session S1 (the one that ran into the refusal) and sends it with every turn.
  const held = { agentSession: { providerId: 'claude-code', id: 'S1' } }

  const refused = await chatTurn(narrowing, agent, opened.conversationId, ['調べものを渡して'], held)
  assert.equal(refused.request.resumeId, 'S1')
  assert.match(refused.body, /AI の安全の仕組みに止められました/)
  assert.match(refused.body, /話し直します/)
  assert.doesNotMatch(refused.body, /API Error|safeguards/, 'not the provider\'s English')

  refuse = false
  const next = await chatTurn(narrowing, agent, opened.conversationId, ['調べものを渡して', '', 'おーい'], held)
  assert.equal(next.request.resumeId, undefined, 'a new session, not the refused one')
  assert.match(next.prompt, /とまりの会話の続き/, 'with とまり\'s memory handed over')
  assert.doesNotMatch(next.prompt, /調べものを渡して/, 'without the words said until the refusal')

  // An ordinary consultation: the general words, its session kept (nothing of とまり's happens).
  refuse = true
  const ordinary = await chatTurn(narrowing, agent, 'consultation-1', ['こんにちは'], held)
  assert.match(ordinary.body, /AI の安全の仕組みに止められました/)
  assert.match(ordinary.body, /新しい相談/)
  assert.doesNotMatch(ordinary.body, /API Error/)
  refuse = false
  assert.equal((await chatTurn(narrowing, agent, 'consultation-1', ['こんにちは', '', 'もう一度'], held)).request.resumeId, 'S1')
})

test('only the provider\'s policy refusal counts: its stable parts, not other API errors', () => {
  assert.equal(isClaudeSafetyRefusal(new Error(REFUSAL)), true)
  assert.equal(isClaudeSafetyRefusal(new Error('API Error: Claude Code is unable to respond to this request, which appears to violate our Usage Policy (https://www.anthropic.com/legal/aup). Please double press esc to edit your last message or start a new session for Claude Code to assist with a different task.')), true)
  assert.equal(isClaudeSafetyRefusal({ data: { stderr: REFUSAL } }), true)
  assert.equal(isClaudeSafetyRefusal(new Error('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}')), false)
  assert.equal(isClaudeSafetyRefusal(new Error('読んでください: https://www.anthropic.com/legal/aup')), false, 'the address alone is not a refusal')
  assert.equal(isClaudeSafetyRefusal(undefined), false)
  // The Claude Code connection answers it (the chat asks the connection, never the agent's id).
  const claude = createClaudeConnection({ getShellEnv: () => ({}), getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => 'unused' })
  assert.equal(claude.isSafetyRefusal?.(new Error(REFUSAL)), true)
})

test('the CLI\'s English refusal line never reaches the reply; every other text passes whole', async () => {
  type P = { type: string; id?: string; delta?: string }
  const run = async (parts: P[]) => {
    const out: P[] = []
    const reader = new ReadableStream<P>({ start(c) { for (const p of parts) c.enqueue(p); c.close() } }).pipeThrough(withoutRefusalText<P>()).getReader()
    for (;;) { const n = await reader.read(); if (n.done) break; out.push(n.value) }
    return out
  }
  const block = (id: string, ...deltas: string[]): P[] => [{ type: 'text-start', id }, ...deltas.map(delta => ({ type: 'text-delta', id, delta })), { type: 'text-end', id }]
  const textOf = (parts: P[]) => parts.filter(p => p.type === 'text-delta').map(p => p.delta).join('')

  const refused = await run([...block('a', '調べます。'), ...block('b', 'API Err', REFUSAL.slice(7)), { type: 'error' }])
  assert.equal(textOf(refused), '調べます。')
  assert.equal(refused.filter(p => p.id === 'b').length, 0, 'the refusal block is gone whole')
  assert.equal(refused.at(-1)!.type, 'error', 'the error still ends the turn')
  // An error before the line's text-end: the held line is dropped at the stream's end all the same.
  const unclosed = await run([...block('a', '調べます。'), { type: 'text-start', id: 'b' }, { type: 'text-delta', id: 'b', delta: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}' }, { type: 'error' }])
  assert.equal(textOf(unclosed), '調べます。')
  assert.equal(unclosed.filter(p => p.id === 'b').length, 0, 'the refused login\'s line is gone whole')

  for (const text of ['APIの使い方を説明します', 'API Error: 529 overloaded', 'A', 'こんにちは']) {
    const passed = await run(block('t', ...[...text].map(c => c)))
    assert.equal(textOf(passed), text)
    assert.deepEqual(passed.map(p => p.type), ['text-start', ...[...text].map(() => 'text-delta'), 'text-end'], 'in order, nothing lost')
  }
})
