import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { osAbilities } from '../electron/os-abilities'
import { createApiConnection } from '../electron/agents/anthropic-api'
import { claudeCode } from 'ai-sdk-provider-claude-code'

const config: ClaudeConnectionConfig = {
  getPermissionMode: () => 'default',
  isClaudeCodeAuthenticated: () => true,
  getClaudeCodeCliPath: () => '/test/claude',
  getShellEnv: () => ({ PATH: '/test' }),
}

function capture(overrides: Partial<ClaudeConnectionConfig> = {}) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the factory's options are inspected loosely
  let captured: { model: string; options: any }
  const factory = ((model: string, options: unknown) => {
    captured = { model, options }
    return {} as ReturnType<typeof claudeCode>
  }) as typeof claudeCode
  const connection = createClaudeConnection({ ...config, ...overrides }, factory)
  return { connection, read: () => captured! }
}

test('resume, effort and spawn are confined to Claude connection; title has no resume', () => {
  const { connection, read } = capture()
  connection.createChatModel({ resumeId: 'session-a', modelId: 'sonnet', effort: 'xhigh', workingDirectory: '/project' })
  const chat = read()
  assert.equal(chat.model, 'sonnet')
  assert.equal(chat.options.resume, 'session-a')
  assert.equal(chat.options.sdkOptions.effort, 'high')
  assert.equal(chat.options.cwd, '/project')
  assert.equal(chat.options.streamingInput, 'always')
  connection.createTitleModel()
  assert.equal(read().model, 'haiku')
  assert.equal(read().options.resume, undefined)
  assert.equal(typeof read().options.spawnClaudeCodeProcess, 'function')
  assert.equal(typeof chat.options.spawnClaudeCodeProcess, 'function')
})

// The provider keeps only the head of a longer tool result (its default is 10,000): a failed command's last line — a
// traceback's, a relay's `[ACB_GOOGLE_GRANT:…]` — was gone before the app's own limits, which keep the end (ui-stream-limits.ts).
test('a chat turn lets the provider hand on tool results up to what the CLI shows the AI', () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project' })
  assert.equal(read().options.maxToolResultSize, 32_000)
})

test('progress summaries and the SDK message tap are on only when the chat server listens', async () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project' })
  assert.equal(read().options.agentProgressSummaries, undefined)
  // (onQueryCreated itself is always there: the sub-agent slots read every query, subagents.test.ts.)
  const events: unknown[] = []
  connection.createChatModel({ workingDirectory: '/project', onEvent: event => events.push(event) })
  assert.equal(read().options.agentProgressSummaries, true)
  async function* messages() {
    yield { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1 } } } }
    yield { type: 'system', subtype: 'task_progress', tool_use_id: 'toolu_a', summary: '資料を読んでいます' }
    yield { type: 'assistant' }
  }
  const query = { [Symbol.asyncIterator]: messages }
  read().options.onQueryCreated(query)
  const seen: unknown[] = []
  for await (const message of query as AsyncIterable<unknown>) seen.push(message) // the provider's loop
  assert.equal(seen.length, 3)
  assert.deepEqual(events.map(e => (e as { type: string }).type), ['rate-limits', 'agent-progress'])
})

test('dangerous commands require scoped approval even with bypassPermissions', async () => {
  const requests: unknown[][] = []
  const { connection, read } = capture({
    getPermissionMode: () => 'bypassPermissions',
    requestToolApproval: async (...args) => { requests.push(args); return { approved: false } },
  })
  connection.createChatModel({ appSessionId: 'conversation-a' })
  const hook = read().options.hooks.PreToolUse[0].hooks[0]
  const denied = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm file' }, tool_use_id: 'tool-a' })
  assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(requests[0][3], 'conversation-a')
  const agent = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: 'work', run_in_background: true } })
  assert.deepEqual(agent.hookSpecificOutput.updatedInput, { prompt: 'work', run_in_background: false })
})

test('read-only tools bypass approval; writes preserve denial', async () => {
  let calls = 0
  const { connection, read } = capture({ requestToolApproval: async () => { calls++; return { approved: false } } })
  connection.createChatModel({})
  const check = read().options.canUseTool
  assert.equal((await check('Read', {}, {})).behavior, 'allow')
  assert.equal(calls, 0)
  assert.equal((await check('Write', {}, { toolUseID: 'write-a' })).behavior, 'deny')
  assert.equal(calls, 1)
})

test('normalizes native metadata without retaining provider payload', () => {
  const connection = createClaudeConnection(config)
  assert.deepEqual(connection.readMetadata(undefined), { sessionId: undefined })
  assert.deepEqual(connection.readMetadata({ 'claude-code': { sessionId: 's', modelUsage: {
    a: { inputTokens: 10, outputTokens: 3, contextWindow: 200000 },
  } } }), { sessionId: 's' })
  const api = createApiConnection({ getApiKey: () => undefined })
  assert.equal(api.ownsConversation, false)
  assert.ok(api.authenticationError())
  assert.deepEqual(api.readMetadata({ 'claude-code': { sessionId: 'wrong-provider' } }), {})
})

test('dangerous gate denies without a handler and honors explicit approval', async () => {
  for (const approved of [undefined, true]) {
    const { connection, read } = capture({
      requestToolApproval: approved === undefined ? undefined : async () => ({ approved }),
    })
    connection.createChatModel({})
    const hook = read().options.hooks.PreToolUse[0].hooks[0]
    const result = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git reset --hard' } })
    assert.equal(result.hookSpecificOutput.permissionDecision, approved ? 'allow' : 'deny')
  }
})

// Measured 2026-11-26: without `systemPrompt` the SDK sends an empty system prompt (136 characters), so the chat ran
// without Claude Code's own instructions and ACB's rules rode in the member's message (chat-and-agents.md
// "What ACB tells the AI").
test('a consultation runs on Claude Code\'s own system prompt with ACB\'s standing instructions after it, and no auto memory', () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project', standingInstructions: '【返事の読み手】ACB の決まり' })
  const chat = read().options
  const { append, ...preset } = chat.systemPrompt
  assert.deepEqual(preset, { type: 'preset', preset: 'claude_code', snapshot: false })
  // Where commands need Git for Windows, what to say when it is missing follows; nowhere else does anything.
  const [instructions, ...after] = append.split('\n\n')
  assert.equal(instructions, '【返事の読み手】ACB の決まり')
  assert.deepEqual(after.map((line: string) => line.includes('Git for Windows')), osAbilities().commandsRunInShAlone ? [] : [true])
  assert.equal(chat.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1')
  // Measured 2026-11-27: otherwise the branch, recent commits and the commit / PR rules open the first message; sync owns Git.
  assert.equal(chat.settings?.includeGitInstructions, false)
})

test('an unattended step keeps its bare prompt: no preset, even when standing instructions are passed', () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project', standingInstructions: 'x', unattended: { builtinTools: [] } })
  assert.equal(read().options.systemPrompt, undefined)
  assert.equal(read().options.settings?.includeGitInstructions, undefined)
})

// Measured 2026-12-17 (CLI 2.1.347): left to the default, Opus 5.5 sends its thinking `omitted` — an empty block — and
// every reply showed 「考えたこと」 folds with nothing inside. As a setting: the SDK's `thinking.display` becomes a flag a
// CLI before 2.1.94 refuses at start (measured on 2.1.76).
test('a consultation asks for its thinking summarized, never through a flag an older CLI refuses; an unattended step keeps the CLI default', () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project' })
  assert.equal(read().options.settings?.showThinkingSummaries, true)
  assert.equal(read().options.thinking, undefined)
  assert.equal(read().options.sdkOptions?.thinking, undefined)
  connection.createChatModel({ workingDirectory: '/project', unattended: { builtinTools: [] } })
  assert.equal(read().options.settings?.showThinkingSummaries, undefined)
})

// 「とまりが覚え直すまでの長さ」 (とまり design §4-4, T3; chat-and-agents.md "How long とまり remembers").
test('an ordinary consultation passes no compaction setting: the CLI keeps its own default', () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project' })
  assert.equal(read().options.settings?.autoCompactWindow, undefined)
  assert.equal(read().options.settings?.autoCompactEnabled, undefined)
  connection.createChatModel({ workingDirectory: '/project', standingInstructions: 'x' })
  assert.equal(read().options.settings.autoCompactWindow, undefined)
  assert.equal(read().options.settings.autoCompactEnabled, undefined)
})

test('とまり\'s turn: the step becomes autoCompactWindow within the model\'s window, auto compaction on; never in an unattended step', () => {
  const { connection, read } = capture()
  connection.createChatModel({ workingDirectory: '/project', modelId: 'opus-5-5', contextCompaction: { length: 'normal' } })
  assert.equal(read().options.settings.autoCompactWindow, 250_000)
  assert.equal(read().options.settings.autoCompactEnabled, true)
  // A standard-context model: held at its 200,000 window.
  connection.createChatModel({ workingDirectory: '/project', modelId: 'sonnet', contextCompaction: { length: 'longest' } })
  assert.equal(read().options.settings.autoCompactWindow, 200_000)
  connection.createChatModel({ workingDirectory: '/project', contextCompaction: { length: 'normal' }, unattended: { builtinTools: [] } })
  assert.equal(read().options.settings.autoCompactWindow, undefined)
})

function fakeQuery(answer: () => Promise<unknown>, messages: unknown[] = []) {
  return { getContextUsage: answer, async *[Symbol.asyncIterator]() { for (const m of messages) yield m } }
}

test('the app can tell whether the setting is in force: the CLI\'s own answer, an env override, an old CLI', async () => {
  const cases: Array<[() => Promise<unknown>, string]> = [
    [async () => ({ rawMaxTokens: 250_000, autocompactSource: 'settings', isAutoCompactEnabled: true }), 'in-effect'],
    // Measured: CLAUDE_CODE_AUTO_COMPACT_WINDOW (which the env allowlist passes) beats the flag settings.
    [async () => ({ rawMaxTokens: 300_000, autocompactSource: 'env', isAutoCompactEnabled: true }), 'not-in-effect'],
    // CLI 2.1.54: no such question, and no autoCompactWindow either.
    [async () => { throw new Error('Unsupported control request subtype: get_context_usage') }, 'unknown'],
  ]
  for (const [answer, state] of cases) {
    const { connection, read } = capture()
    const reports: Array<{ state: string; cause?: string }> = []
    connection.createChatModel({ workingDirectory: '/project', modelId: 'opus-5-5', contextCompaction: { length: 'normal', onSetting: r => reports.push(r) } })
    read().options.onQueryCreated(fakeQuery(answer))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reports.length, 1, state)
    assert.equal(reports[0].state, state)
    if (state === 'unknown') assert.equal(reports[0].cause, 'agent-cannot-answer')
  }
})

test('a re-summary during とまり\'s turn reaches the caller (compact_boundary), so the list can be handed again', async () => {
  const { connection, read } = capture()
  const compacted: unknown[] = []
  connection.createChatModel({ workingDirectory: '/project', contextCompaction: { length: 'short', onCompacted: info => compacted.push(info) } })
  const query = fakeQuery(async () => ({}), [{ type: 'assistant' }, { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 160_000 } }])
  read().options.onQueryCreated(query)
  for await (const message of query as AsyncIterable<unknown>) void message // the provider's loop
  assert.deepEqual(compacted, [{ trigger: 'auto' }])
})
