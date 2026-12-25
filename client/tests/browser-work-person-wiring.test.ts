/**
 * A write task's value that names a hidden folder (independent review of #1629): the person's own words of the turn and
 * the consultation's choice card reach the work wiring — from the chat server, through the turn's browser tools, into
 * `work` — so it can take a name from their words or ask them once. Neither is the AI's.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { trustingChatPlace } from './chat-place-trusting.ts'
import { browserInspectForTurn, type BrowserWorkPlans } from '../electron/browser-request/inspect-tool'
import type { ChoiceQuestion } from '../shared/choice-prompt'
import type { OwnWords } from '../shared/own-words'

const HOST = 'shop.example.test'
const QUESTION: ChoiceQuestion = { question: '入れてよいですか？', header: '値', options: [{ label: '入力する', description: '' }, { label: 'やめる', description: '' }], multiSelect: false }

test('the chat server hands the turn\'s own words and the choice card to the browser tools of that turn', async () => {
  const { startChatServer } = await import('../electron/chat-server')
  const text = '取引先A に請求書を送って'
  const got: Array<{ ownWords?: OwnWords | null; askPerson?: (q: ChoiceQuestion[], s: AbortSignal) => Promise<unknown> }> = []
  const interactions: unknown[] = []
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    redeemOwnWords: (ids, target) => Array.isArray(ids) && ids[0] === 'mark' && target.text === text ? { kind: 'own-words', texts: [text] } : null,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    requestInteraction: async (request: unknown) => { interactions.push(request); return { choices: [{ selected: ['入力する'] }] } },
    createBrowserInspect: input => { got.push(input); return undefined },
  } as Parameters<typeof startChatServer>[0])
  const abort = new AbortController()
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', signal: abort.signal,
      headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text }] }], companyId: 'co', companyRootPath: os.tmpdir(), appSessionId: 'conv-wire-0001', ownWordsMarks: ['mark'] }),
    })
    await res.text().catch(() => '')
  } catch { /* the turn itself is not what is tested */ } finally {
    abort.abort()
    server.server.close()
  }
  assert.equal(got.length, 1)
  assert.deepEqual(got[0].ownWords?.texts, [text])
  assert.equal(typeof got[0].askPerson, 'function')
  // The card goes through the app's own interaction (the person's press), and its answer comes back.
  const answer = await got[0].askPerson!([QUESTION], new AbortController().signal)
  assert.deepEqual(answer, { answers: [{ selected: ['入力する'] }] })
  assert.equal((interactions[0] as { kind: string }).kind, 'choices')
})

test('the turn\'s browser tools pass the own words and the choice card on to the write task', async () => {
  const seen: Array<Parameters<BrowserWorkPlans['work']>[0]> = []
  const works: BrowserWorkPlans = { available: () => true, work: async input => { seen.push(input); return { words: 'ok' } }, list: async () => ({ words: 'ok' }) }
  const ownWords: OwnWords = { kind: 'own-words', texts: ['取引先A'] }
  const askPerson = async () => ({ cancelled: 'cancelled' as const })
  const tools = browserInspectForTurn(
    { inspectAvailable: () => true, inspect: async () => ({ kind: 'refused', words: '' }) },
    { companyId: 'co', conversationId: null, signal: new AbortController().signal, onCard: () => {}, ownWords, askPerson },
    undefined,
    { available: () => true, domains: () => [HOST], browse: async () => ({ kind: 'refused', words: '' }) },
    works,
  )!
  await tools.work!.execute({ site: HOST, task: '送る' })
  assert.equal(seen[0].ownWords, ownWords)
  assert.equal(seen[0].askPerson, askPerson)
})

test('when a consultation began is known only for one of this app run: not for one saved before it, though its first message is sent anew', async () => {
  const { startChatServer } = await import('../electron/chat-server')
  const got: Array<number | null | undefined> = []
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    getWriteGuard: () => ({ root: os.tmpdir(), getAccess: () => undefined }),
    beganEarlier: (_company: string, id: string) => id === 'conv-old-0001',
    createBrowserInspect: (input: { began?: number | null }) => { got.push(input.began); return undefined },
  } as unknown as Parameters<typeof startChatServer>[0])
  try {
    for (const appSessionId of ['conv-old-0001', 'conv-new-0001']) {
      const abort = new AbortController()
      await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
        method: 'POST', signal: abort.signal, headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: '表を入れて' }] }], companyId: 'co', companyRootPath: os.tmpdir(), appSessionId }),
      }).then(r => r.text()).catch(() => '')
      abort.abort()
    }
  } finally { server.server.close() }
  assert.deepEqual([got[0], typeof got[1]], [null, 'number'])
})
