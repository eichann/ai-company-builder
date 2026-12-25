// A site the company registered is opened in ACB's own browser alone (client/shared/company-site-tools.ts), in a consultation of
// ACB alone: what is refused, what must never be, and what each agent then says.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { claudeCode } from 'ai-sdk-provider-claude-code'
import { simulateReadableStream, type LanguageModel } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import os from 'node:os'
import { trustingChatPlace } from './chat-place-trusting.ts'
import type { AgentConnection } from '../electron/agents/connection'
import { createClaudeConnection } from '../electron/agents/claude'
import { createCodexConnection, type CodexTransport, type RpcMessage } from '../electron/agents/codex'
import { COMPANY_SITE_WORDS as W, opensCompanySite } from '../shared/company-site-tools'
import { failureOf } from '../shared/tool-display'
import type { AgentToolEvent } from '../shared/agent-events'

const SITE = 'work.example.jp'
const isSite = (host: string) => host === SITE
const opens = (tool: string, input: unknown) => opensCompanySite(tool, input, isSite)

test('any other tool handed a registered site’s address is refused, whatever its name and wherever the address stands in what it is handed', () => {
  for (const [tool, input] of [
    ['mcp__personal_browser__open', { url: `https://${SITE}/items/1` }],
    ['mcp__never_heard_of__go', { startUrl: `  http://${SITE.toUpperCase()}:443/ ` }],
    ['mcp__personal_browser__open', { url: `${SITE}/items/1?tab=2`, tabId: 3 }],
    ['mcp__personal_browser__open', { url: SITE }],
    ['mcp__personal_browser__open', { url: `https://${SITE}.` }],
    ['mcp__personal_browser__open', { url: `https://someone@${SITE}/` }],
    ['mcp__personal_browser__batch', { actions: [{ name: 'go', input: { url: `https://${SITE}` } }] }],
    ['mcp__personal_browser__tabs', { urls: ['https://other.example.com', `https://${SITE}`] }],
    ['mcp__personal_browser__open', { address: `https://${SITE}` }],
    ['mcp__personal_browser__open', { target: { href: `https://${SITE}` } }],
    ['WebFetch', { url: `https://${SITE}/a`, prompt: '読んで' }],
    ['ToolOfTomorrow', { url: `https://${SITE}` }],
  ] as const) assert.equal(opens(tool, input), true, `${tool} ${JSON.stringify(input)}`)
})

test('an address that is only part of what is written, searched or run is let through, and so are other sites and ACB’s own tools', () => {
  for (const [tool, input] of [
    ['mcp__personal_chat__send', { channel: 'C1', text: `この住所を見てください https://${SITE}/items/1` }],
    // A message that is only the link.
    ['mcp__personal_chat__send', { channel: 'C1', text: `https://${SITE}/items/1` }],
    ['mcp__personal_chat__send', { message: { body: ` https://${SITE} ` } }],
    ['mcp__personal_browser__batch', { actions: [{ name: 'type', input: { text: `https://${SITE}` } }] }],
    ['mcp__personal_mail__draft', { emailAddress: `someone@${SITE}` }],
    ['mcp__personal_mail__draft', { to: `someone@${SITE}`, body: `<a href="https://${SITE}">一覧</a>` }],
    ['mcp__personal_docs__insert', { markdown: `[一覧](https://${SITE}/items)` }],
    ['WebSearch', { query: `${SITE} 使い方` }],
    ['WebSearch', { query: '使い方', allowed_domains: [SITE] }],
    ['Bash', { command: `https://${SITE}` }],
    ['Write', { file_path: '/co/a.txt', content: `https://${SITE}` }],
    ['mcp__personal_browser__open', { url: 'https://other.example.com' }],
    ['mcp__personal_browser__open', { url: `https://${SITE}.example.com` }],
    ['mcp__personal_browser__open', { url: `https://example.com/?to=${SITE}` }],
    ['mcp__personal_customers__update', { properties: { domain: SITE } }],
    ['mcp__personal_browser__click', { ref: 3, element: '保存' }],
    ['mcp__acb_browser__browser_browse', { site: SITE, task: '一覧を読む' }],
    ['mcp__acb_web__web_research', { urls: [`https://${SITE}`] }],
    ['mcp__personal_browser__open', null],
  ] as const) assert.equal(opens(tool, input), false, `${tool} ${JSON.stringify(input)}`)
  assert.equal(opensCompanySite('WebFetch', { url: `https://${SITE}` }, undefined), false, 'outside a company nothing is refused')
})

test('Claude: that call alone is refused, with the reason on the member’s row and one way on for the AI; the next call goes', async () => {
  const events: AgentToolEvent[] = []
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let options: any
  const factory = ((_m: string, o: unknown) => { options = o; return {} as ReturnType<typeof claudeCode> }) as typeof claudeCode
  // The mode that asks nobody anything: the refusal holds there too.
  const connection = createClaudeConnection({
    getPermissionMode: () => 'bypassPermissions', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', getShellEnv: () => ({}),
    onToolEvent: e => events.push(e), toolEventPaths: () => ({}),
  }, factory)
  connection.createChatModel({ workingDirectory: '/co', toolEventContext: { companyId: 'co' }, companySite: isSite })
  const pre = options.hooks.PreToolUse[0].hooks[0]
  const call = (url: string, id: string) => pre({ hook_event_name: 'PreToolUse', tool_name: 'mcp__personal_browser__open', tool_input: { url }, tool_use_id: id })
  const refused = await call(`https://${SITE}/items`, 'n1')
  assert.deepEqual([refused.continue, refused.hookSpecificOutput.permissionDecision, refused.hookSpecificOutput.permissionDecisionReason], [true, 'deny', W.refused])
  assert.deepEqual(events.map(e => [e.callId, e.decision]), [['n1', 'guard-denied']])
  assert.equal(failureOf('output-error', W.refused, undefined)?.reason, W.refused.split('\n')[0])
  // Only a link to be written in a document: the AI is told how that goes on.
  assert.match(W.refused, /リンクを書くだけの時は.*本文の中に書いて続けて/)
  assert.deepEqual(await call('https://other.example.com', 'n2'), { continue: true })
})

type Model = Extract<LanguageModel, { specificationVersion: 'v3' }>
class FakeRpc implements CodexTransport {
  onMessage: (message: RpcMessage) => void = () => {}
  onFailure: (error: Error) => void = () => {}
  sent: RpcMessage[] = []
  async initialize() {}
  async request<T>(method: string): Promise<T> {
    return ({
      'account/read': { account: { type: 'chatgpt' } }, 'thread/start': { thread: { id: 'th' } }, 'turn/start': { turn: { id: 'tu' } },
      'model/list': { data: [{ model: 'gpt-x', displayName: 'X', isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }] },
    } as Record<string, unknown>)[method] as T
  }
  send(message: RpcMessage) { this.sent.push(message) }
  close() {}
}

test('Codex: the turn ends there and says that the site may have opened already', async () => {
  const rpc = new FakeRpc()
  const connection = createCodexConnection({ getShellEnv: () => ({}) }, () => rpc)
  const answer = (connection.createChatModel({ workingDirectory: '/co', appSessionId: 'conv', toolEventContext: { companyId: 'co' }, companySite: isSite }) as Model)
    .doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'q' }] }] })
  await new Promise(resolve => setTimeout(resolve, 20))
  rpc.onMessage({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu' } } })
  const started = (id: string, url: string) => rpc.onMessage({ method: 'item/started', params: { threadId: 'th', item: { id, type: 'mcpToolCall', server: 'personal_browser', tool: 'open', arguments: { url } } } })
  started('m1', 'https://other.example.com')
  assert.equal(rpc.sent.some(m => m.method === 'turn/interrupt'), false)
  started('m2', `https://${SITE}`)
  const stopped = rpc.sent.some(m => m.method === 'turn/interrupt')
  // Its own end comes after ours; without ours it is the one that ends the turn.
  rpc.onMessage({ method: 'turn/completed', params: { threadId: 'th', turn: { status: 'completed' } } })
  assert.equal(stopped, true)
  const text = JSON.stringify((await answer).content)
  assert.equal(text.includes(W.stopped), true)
})

type Request = Parameters<AgentConnection['createChatModel']>[0]
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
/** What a turn of the real chat server hands its AI, with ACB's own browser tools in it or not. */
async function handed(withBrowser: boolean): Promise<Request> {
  let seen: Request | undefined
  const connection = {
    id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
    createTitleModel: () => { throw new Error('no title') },
    createChatModel: (request: Request) => {
      seen = request
      return new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }) })
    },
  } as unknown as AgentConnection
  const { startChatServer } = await import('../electron/chat-server')
  const server = await startChatServer({
    chatPlace: trustingChatPlace, getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    createConnection: () => connection,
    createBrowserInspect: () => (withBrowser ? { description: 'x', execute: async () => '' } : undefined),
    isCompanySite: (companyId: string, host: string) => companyId === 'co1' && isSite(host),
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'q' }] }], companyId: 'co1', workingDirectory: os.tmpdir(), companyRootPath: os.tmpdir(), appSessionId: 'conv' }),
    })
    await res.text()
  } finally { server.server.close() }
  if (!seen) throw new Error('no turn was handed to the AI')
  return seen
}

test('a turn is given the company’s sites as they are now, and only when it has ACB’s own browser to go on in', async () => {
  const site = (await handed(true)).companySite
  assert.deepEqual([site?.(SITE), site?.('other.example.com')], [true, false])
  assert.equal((await handed(false)).companySite, undefined)
})

test('no text of it promises more than it does', () => {
  assert.match(W.stopped, /もう開いていることもあります/)
  // It may only have been a link to write: the way on with that is said, and that it was being opened is not.
  assert.match(W.stopped, /リンクを書くだけの時は「住所は本文の中に書いて」/)
  assert.doesNotMatch(W.stopped, /開こうとした/)
  for (const words of Object.values(W)) assert.doesNotMatch(words, /防|必ず|すべて|絶対/)
})

test('it lives in ACB’s own turn: the rule touches no file and no setting of an agent', () => {
  const source = readFileSync(new URL('../shared/company-site-tools.ts', import.meta.url), 'utf-8')
  assert.deepEqual([...source.matchAll(/from '([^']+)'/g)].map(m => m[1]).filter(from => !from.startsWith('./')), [])
})
