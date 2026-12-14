/**
 * 「もう一方の AI に聞く」 never in とまり's conversation (owner decision 2026-11-30: after ［忘れて］ its material — the visible
 * conversation — could carry words from before the forget to the other vendor's AI), through the real chat server. Guard:
 * a conversation whose turns may not have it (`secondOpinionOffered` false: とまり's narrowed turn) is neither given the
 * tool nor told of it, and the company's policy is not even asked — even when the member's own words name the other AI;
 * an ordinary consultation with the same words still gets it. (The connection's own drop: `tomari-tools.test.ts`.)
 */
import { test } from 'node:test'
import { trustingChatPlace } from './chat-place-trusting.ts'
import assert from 'node:assert/strict'
import os from 'node:os'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import type { AgentConnection } from '../electron/agents/connection'

type Request = Parameters<AgentConnection['createChatModel']>[0]
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const TOMARI = 'tomari-user_a-co1'
const WORDS = 'Codex はどう言ってる？'

async function turn(appSessionId: string) {
  const seen: Request[] = []
  let policyAsked = 0
  const connection = {
    id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
    createTitleModel: () => { throw new Error('no title') },
    createChatModel: (request: Request) => {
      seen.push(request)
      return new MockLanguageModelV3({
        doStream: async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }),
      })
    },
  } as unknown as AgentConnection
  const { startChatServer } = await import('../electron/chat-server')
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    createConnection: () => connection,
    // The member really pressed send on exactly these words.
    redeemOwnWords: (_marks: unknown, target: { text: string }) => (target.text === WORDS ? { kind: 'own-words', texts: [WORDS] } : null),
    runSecondOpinion: async () => { throw new Error('not asked here') },
    secondOpinionAllowed: async () => { policyAsked++; return true },
    secondOpinionOffered: (conversationId: string) => conversationId !== TOMARI,
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'm0', role: 'user', parts: [{ type: 'text', text: WORDS }] }],
        companyId: 'co1', workingDirectory: os.tmpdir(), companyRootPath: os.tmpdir(), appSessionId, ownWordsMarks: ['mark-1'],
      }),
    })
    await res.text()
  } finally { server.server.close() }
  return { request: seen.at(-1)!, policyAsked }
}

test('とまり\'s conversation is neither given 「もう一方の AI に聞く」 nor told of it; an ordinary consultation still is', async () => {
  const ordinary = await turn('consultation-1')
  assert.equal(ordinary.policyAsked, 1, 'the member named Codex: the company is asked')
  assert.ok(ordinary.request.secondOpinion?.tools.some(t => t.target === 'codex'), 'an ordinary consultation gets ask_codex')

  const tomari = await turn(TOMARI)
  assert.equal(tomari.policyAsked, 0, 'not asked: the turn is never told of the tool')
  assert.ok(!tomari.request.secondOpinion?.tools.length, 'no ask_codex in とまり\'s turn')
})
