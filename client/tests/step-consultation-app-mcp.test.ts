// A business plugin step's consultation reaches a site through ACB's browser operation or not at all (trial 12/23,
// hole 18: with this PC not yet usable for browser operation, the AI opened the site with a browser tool the member had
// installed themselves, outside ACB's guards). The guard is the agent's launch: only the app's MCP servers and none of
// the agent's own browser integrations; the AI is told to stop there with the person's next action.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { MockLanguageModelV3 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { claudeCode } from 'ai-sdk-provider-claude-code'
import { trustingChatPlace } from './chat-place-trusting.ts'
import { CLAUDE_TOOLS_OF_SH, createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { osAbilities } from '../electron/os-abilities'

const claudeConfig: ClaudeConnectionConfig = {
  getPermissionMode: () => 'default',
  isClaudeCodeAuthenticated: () => true,
  getClaudeCodeCliPath: () => '/test/claude',
  getShellEnv: () => ({ PATH: '/test' }),
}

function claudeCapture() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the factory's options are inspected loosely
  let options: any
  const factory = ((_model: string, o: unknown) => { options = o; return {} as ReturnType<typeof claudeCode> }) as typeof claudeCode
  return { connection: createClaudeConnection(claudeConfig, factory), options: () => options }
}

test("Claude Code: a step's consultation loads no MCP server but the app's, and its own browser integrations are denied; its own tools stay", () => {
  const { connection, options } = claudeCapture()
  connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x', appMcpOnly: true })
  const step = options()
  assert.equal(step.strictMcpConfig, true, 'the member\'s settings, .mcp.json, plugins\' and connectors\' MCP servers are not loaded')
  const deny: string[] = step.settings.permissions.deny
  for (const name of ['mcp__claude-in-chrome', 'mcp__computer-use']) assert.ok(deny.includes(name), name)
  assert.deepEqual(step.tools, osAbilities().commandsRunInShAlone ? undefined : CLAUDE_TOOLS_OF_SH, 'its own built-in tools are not narrowed further than an ordinary consultation\'s')
  assert.ok(!deny.includes('Bash') && !deny.includes('Write'))
  // An ordinary consultation keeps the member's servers.
  connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x' })
  const ordinary = options()
  assert.equal(ordinary.strictMcpConfig, undefined)
  assert.ok(!(ordinary.settings.permissions?.deny ?? []).includes('mcp__claude-in-chrome'))
})

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }

async function turn(opts: { area: string | null | Error; pluginStep?: boolean }) {
  const { startChatServer } = await import('../electron/chat-server')
  let request: { appMcpOnly?: boolean } | undefined
  let system = ''
  const server = await startChatServer({ chatPlace: trustingChatPlace,
    getAuthMode: () => 'claude-code', getApiKey: () => undefined, buildSystemPrompt: () => '', getShellEnv: () => ({}),
    getPermissionMode: () => 'default', isClaudeCodeAuthenticated: () => true, getClaudeCodeCliPath: () => '/test/claude', listenPort: 0,
    stepWriteArea: async () => { if (opts.area instanceof Error) throw opts.area; return opts.area },
    bindPluginStep: async () => true,
    createConnection: () => ({
      id: 'claude-code', ownsConversation: true, authenticationError: () => undefined, readMetadata: () => ({}),
      createTitleModel: () => { throw new Error('no title') },
      createChatModel: (req: { appMcpOnly?: boolean }) => {
        request = req
        return new MockLanguageModelV3({
          doStream: async (options: { prompt: Array<{ role: string; content: unknown }> }) => {
            system = options.prompt.filter(m => m.role === 'system').map(m => String(m.content)).join('\n')
            return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'ok' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage }] as never }) }
          },
        })
      },
    }),
  } as never)
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/chat`, {
      method: 'POST', headers: { Authorization: `Bearer ${server.authToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'つづけて' }] }], companyId: 'co', workingDirectory: '/w', companyRootPath: '/w', appSessionId: 'conv-step-0001',
        ...(opts.pluginStep ? { pluginStep: { recordId: 'deal-0a1b2c3d4e5f', pluginId: 'sample-sales', step: 'apply' } } : {}),
      }),
    })
    await res.text()
  } finally { server.server.close() }
  return { appMcpOnly: request?.appMcpOnly, system }
}

test("the chat server: a step's consultation (its first turn, and later ones) runs with the app's MCP servers only and is told to stop at a site", async () => {
  // Later turns: the server lists the consultation as a step's (its deliverable folder).
  const later = await turn({ area: 'contract-close/apply' })
  assert.equal(later.appMcpOnly, true)
  // No ACB browser tools this turn (this PC not usable for it): stop at the site and say what the person does next.
  assert.match(later.system, /ACB のブラウザ操作の道具が使えません/)
  assert.match(later.system, /「この PC」を確かめてください/)
  // Its first turn, bound from the request.
  const first = await turn({ area: null, pluginStep: true })
  assert.equal(first.appMcpOnly, true)
  // Not known whether it is a step's (the lookup failed): held as one.
  assert.equal((await turn({ area: new Error('offline') })).appMcpOnly, true)
  // An ordinary consultation: as before.
  const ordinary = await turn({ area: null })
  assert.equal(ordinary.appMcpOnly, undefined)
  assert.doesNotMatch(ordinary.system, /ACB のブラウザ操作/)
})
