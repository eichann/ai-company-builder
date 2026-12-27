/**
 * とまり's tools (とまり design 2026-11-30 §3-1, §4-3, §4-5, §5-2, piece T5; client/shared/tomari-tools.ts).
 *
 * Guards (each test below fails when its guard is removed):
 * - とまり's turn has none of: the agent's own file-writing, shell and web tools (Claude Code: denied for the session);
 *   「Web で調べる」; 「ブラウザ操作」; Google Drive; the record actions the AI may run only at the member's request
 *   (完了・中止・引き受ける …) and their undo; anything naming another person (records_create's person fields, 担当を
 *   替える, 見てもらう) — records_create makes only the member's own owner-only record;
 * - an ordinary consultation keeps all of it (nothing changes for today's members);
 * - an agent that cannot go without its own tools (Codex, the API key) refuses とまり's turn rather than run wider;
 * - the read tools answer only what the member can see now: 気づき only from a confirmed answer, each record read again
 *   with the turn's token (unreadable → left out, counted, no id); 「頼んだこと」 the same, titles never from the file.
 */
import { createBrowserPcFirst } from '../electron/browser-request/pc-first'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JOB_PROPOSAL_CREATE_TOOL } from '../electron/records/job-proposal-tools'
import { claudeCode } from 'ai-sdk-provider-claude-code'
import { createClaudeConnection, CLAUDE_READ_ONLY_TOOLS, CLAUDE_TOOLS_OF_SH, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { osAbilities } from '../electron/os-abilities'
import { createApiConnection } from '../electron/agents/anthropic-api'
import { createCodexConnection } from '../electron/agents/codex'
import type { AgentConnection } from '../electron/agents/connection'
import { TOMARI_READ_ONLY_TURN } from '../electron/features/tomari/handoff-tool'
import { narrowedConnection, narrowedReadOnly, turnToolsOf, type TurnNarrowing } from '../electron/features/chat/narrowed-turn'
import { tomariTurnNarrowing } from '../electron/features/tomari/turn'
import { createChatServerConfig, type ChatServerConfigDeps } from '../electron/features/chat/server-config'
import { actionToolSpecs, createRecordTools } from '../electron/records/tools'
import { recordToolProviders } from '../electron/records/tool-providers'
import { RecordsApiError, type RecordTurnAccess } from '../electron/records/api'
import { createInsightsTool, insightsListProvider } from '../electron/features/insights/tool'
import { createTomariTools, tomariRequestsProvider } from '../electron/features/tomari/tools'
import { AGENTS, AGENT_IDS } from '../shared/agents/registry'
import { TOMARI_AGENT_REFUSAL, TOMARI_TOOLS, tomariAgentRefusal } from '../shared/tomari-tools'
import { CONSULTATION_TOOLS } from '../shared/turn-tools'
import { NO_INSIGHTS, type InsightsState } from '../shared/insights'
import { emptyTomariState, type TomariRequestEntry } from '../shared/tomari-file'
import { coreTypeDefinitions } from '../../shared/core/core-types'

const TYPES = coreTypeDefinitions()
const TOMARI = 'tomari-conv'
const isTomari = (id: string) => id === TOMARI
/** とまり's narrowing as the composition root builds it (T10): its conversation, and its two reads. */
const narrowing = tomariTurnNarrowing({
  isTomari, isHanded: () => false,
  reads: companyId => [
    insightsListProvider({ insights: async () => NO_INSIGHTS })(companyId),
    tomariRequestsProvider({ store: { read: () => null }, consultationTitle: () => null })(companyId),
  ],
})

// ─── The selection ──────────────────────────────────────────────────────────────────────────

test('とまり\'s turn lacks file writing, shell, web, browser, Drive, actions at request and others; a consultation keeps them', () => {
  assert.equal(turnToolsOf(narrowing, TOMARI), TOMARI_TOOLS)
  assert.equal(turnToolsOf(narrowing, 'other'), CONSULTATION_TOOLS)
  assert.equal(turnToolsOf(undefined, TOMARI), CONSULTATION_TOOLS)
  // An isTomari that throws narrows (never wider).
  assert.equal(turnToolsOf(tomariTurnNarrowing({ isTomari: () => { throw new Error('x') }, isHanded: () => false, reads: () => [] }), 'other'), TOMARI_TOOLS)
  assert.deepEqual({ ...TOMARI_TOOLS }, {
    ownTools: 'read', webResearch: false, browser: false, drive: false, actionsAtRequest: false, othersInRecords: false, secondOpinion: false,
  })
  assert.deepEqual({ ...CONSULTATION_TOOLS }, {
    ownTools: 'all', webResearch: true, browser: true, drive: true, actionsAtRequest: true, othersInRecords: true, secondOpinion: true,
  })
})

test('とまり runs only on an agent the registry says can go without its own tools (no agent id is compared)', () => {
  for (const id of AGENT_IDS) {
    const can = AGENTS[id].capabilities
    assert.equal(tomariAgentRefusal(can), can.dropsOwnTools && can.recordsMcp ? null : TOMARI_AGENT_REFUSAL, id)
  }
  assert.equal(AGENTS['claude-code'].capabilities.dropsOwnTools, true)
  // Its reads ride on the company map's tools: an agent without them cannot run it either.
  assert.equal(tomariAgentRefusal({ dropsOwnTools: true, recordsMcp: false }), TOMARI_AGENT_REFUSAL)
  assert.equal(tomariAgentRefusal({ dropsOwnTools: false, recordsMcp: true }), TOMARI_AGENT_REFUSAL)
  assert.equal(tomariAgentRefusal({ dropsOwnTools: true, recordsMcp: true }), null)
  assert.equal(AGENTS.codex.capabilities.dropsOwnTools, false)
  assert.equal(AGENTS['api-key'].capabilities.dropsOwnTools, false)
})

// ─── The agent's own tools ─────────────────────────────────────────────────────────────────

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

test('Claude Code: a read-only turn has only its read and question tools (an allowlist), no outside MCP server, the rest denied', () => {
  const { connection, options } = claudeCapture()
  connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x', ownTools: 'read' })
  const tomari = options()
  // An allowlist: a tool a newer CLI adds (Monitor, PowerShell …) is not given by default.
  // …and the sub-agent tool, held to its read-only helper (tests/subagents.test.ts).
  assert.deepEqual([...tomari.tools].sort(), ['Agent', 'AskUserQuestion', 'Glob', 'Grep', 'Read', 'Task', 'ToolSearch'])
  assert.deepEqual(tomari.tools, [...CLAUDE_READ_ONLY_TOOLS, 'Agent', 'Task'])
  assert.equal(tomari.strictMcpConfig, true, 'the member\'s connectors, .mcp.json and plugins\' MCP servers are not loaded')
  const deny: string[] = tomari.settings.permissions.deny
  for (const name of ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor', 'WebFetch', 'WebSearch', 'Skill']) assert.ok(deny.includes(name), name)
  // An ordinary turn keeps everything but the tools no turn is given.
  connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x' })
  const ordinary = options()
  assert.deepEqual(ordinary.tools, osAbilities().commandsRunInShAlone ? undefined : CLAUDE_TOOLS_OF_SH)
  assert.equal(ordinary.strictMcpConfig, undefined)
  const ordinaryDeny: string[] = ordinary.settings.permissions?.deny ?? []
  assert.deepEqual(ordinaryDeny, ['Monitor', 'Workflow', 'CronCreate', 'CronList', 'CronDelete', 'ScheduleWakeup', 'RemoteTrigger',
    'Artifact', 'ShareOnboardingGuide', 'SendUserFile', 'PushNotification', 'ListAgents', 'SendMessage'])
})

test('Claude Code: a command is given through Bash alone, in every turn and permission mode; another tool with one, a newer CLI\'s too, is not run', async () => {
  const { connection, options } = claudeCapture()
  for (const request of [{}, { ownTools: 'read' }, { ownTools: 'files' }] as const) {
    connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x', ...request })
    assert.ok(options().settings.permissions.deny.includes('Monitor'), JSON.stringify(request))
  }
  connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x' })
  const decided = async (tool_name: string, tool_input: object, more: object = {}) =>
    (await options().hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: tool_name, cwd: '/p', permission_mode: 'bypassPermissions', ...more })).hookSpecificOutput?.permissionDecision
  for (const [name, input] of [['Monitor', { command: 'ls' }], ['Monitor', { ws: { url: 'wss://example.com' } }], ['PowerShell', { command: 'ls' }], ['ToolOfTomorrow', { command: 'ls' }], ['ToolOfTomorrow', { command: ['ls'] }]] as const) {
    assert.equal(await decided(name, input), 'deny', name)
    assert.equal(await decided(name, input, { agent_type: 'general-purpose' }), 'deny', `${name} of a sub-agent`)
  }
  for (const [name, input] of [['Bash', { command: 'ls', run_in_background: true }], ['Skill', { command: 'a-skill' }], ['Read', { file_path: '/p/a.md' }], ['mcp__a-members-own__run', { command: 'ls' }]] as const) {
    assert.equal(await decided(name, input), undefined, name)
  }
})

test('Claude Code: what would go on or start after the reply is not run in any turn, and the AI is told what can be done instead', async () => {
  const { connection, options } = claudeCapture()
  for (const request of [{}, { ownTools: 'read' }, { ownTools: 'files' }] as const) {
    connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x', ...request })
    for (const tool_name of ['Workflow', 'CronCreate', 'CronList', 'CronDelete', 'ScheduleWakeup', 'RemoteTrigger']) {
      assert.ok(options().settings.permissions.deny.includes(tool_name), tool_name)
      const answer = (await options().hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input: {}, tool_use_id: tool_name, cwd: '/p' })).hookSpecificOutput
      assert.equal(answer?.permissionDecision, 'deny', tool_name)
      assert.match(answer.permissionDecisionReason, /後でやる約束はせず/)
      assert.ok(answer.permissionDecisionReason.includes(JOB_PROPOSAL_CREATE_TOOL), 'the app\'s own way, by the name the AI has it')
    }
  }
})

test('Claude Code: what would leave the consultation, or speak to a helper that ended, is not run in any turn; the AI is told what can be done instead', async () => {
  const { connection, options } = claudeCapture()
  const instead: Record<string, RegExp> = {
    Artifact: /返事に書いて/, ShareOnboardingGuide: /返事に書いて/, SendUserFile: /場所を返事に/, PushNotification: /返事に書いて/, ListAgents: /新しく頼む/, SendMessage: /新しく頼む/,
  }
  for (const request of [{}, { ownTools: 'read' }, { ownTools: 'files' }] as const) {
    connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x', ...request })
    for (const [tool_name, words] of Object.entries(instead)) {
      assert.ok(options().settings.permissions.deny.includes(tool_name), tool_name)
      const answer = (await options().hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input: {}, tool_use_id: tool_name, cwd: '/p' })).hookSpecificOutput
      assert.equal(answer?.permissionDecision, 'deny', tool_name)
      assert.match(answer.permissionDecisionReason, words)
    }
  }
})

test('Claude Code: a Skill\'s own commands are not run as it opens, in every turn; no settings file is above the app\'s', () => {
  const { connection, options } = claudeCapture()
  for (const request of [{}, { standingInstructions: 'x' }, { ownTools: 'read' }, { ownTools: 'files' }, { unattended: { builtinTools: ['Read', 'Bash'], mcpTools: [] } }] as const) {
    connection.createChatModel({ workingDirectory: '/p', ...request } as Parameters<typeof connection.createChatModel>[0])
    assert.equal(options().settings.disableSkillShellExecution, true, JSON.stringify(request))
  }
})

test('Claude Code: a files-only turn (a finishing held to its folder, D-N5) writes files but has no shell, web, subagent or Skill', () => {
  const { connection, options } = claudeCapture()
  connection.createChatModel({ workingDirectory: '/p', standingInstructions: 'x', ownTools: 'files' })
  const held = options()
  assert.deepEqual([...held.tools].sort(), ['AskUserQuestion', 'Edit', 'Glob', 'Grep', 'MultiEdit', 'Read', 'ToolSearch', 'Write'])
  assert.equal(held.strictMcpConfig, true)
  const deny: string[] = held.settings.permissions.deny
  for (const name of ['Bash', 'BashOutput', 'PowerShell', 'Monitor', 'WebFetch', 'WebSearch', 'Skill', 'Task', 'Agent', 'NotebookEdit']) assert.ok(deny.includes(name), name)
  for (const name of ['Write', 'Edit', 'MultiEdit']) assert.ok(!deny.includes(name), name)
})

test('Codex and the API key refuse a turn without their own tools instead of running with them', () => {
  const codex = createCodexConnection({ getCodexPath: () => '/none', getShellEnv: () => ({}) } as unknown as Parameters<typeof createCodexConnection>[0])
  assert.throws(() => codex.createChatModel({ ownTools: 'read' }), /not supported/)
  assert.throws(() => codex.createChatModel({ ownTools: 'files' }), /not supported/)
  const api = createApiConnection({ getApiKey: () => 'k' })
  assert.throws(() => api.createChatModel({ ownTools: 'read' }), /not supported/)
  assert.throws(() => api.createChatModel({ ownTools: 'files' }), /not supported/)
})

// ─── The connection every とまり request passes ──────────────────────────────────────────────

function fakeConnection() {
  const seen: Parameters<AgentConnection['createChatModel']>[0][] = []
  const connection: AgentConnection = {
    id: 'fake', ownsConversation: true, authenticationError: () => undefined,
    createChatModel: request => { seen.push(request); return {} as ReturnType<AgentConnection['createChatModel']> },
    createTitleModel: () => ({}) as ReturnType<AgentConnection['createTitleModel']>,
    readMetadata: () => ({}),
  }
  return { connection, seen }
}

const BROWSER_TOOLS = ['browserRequest', 'browserInspect', 'browserSiteAsk', 'browserStandIn'] as const
const builtTools = {
  webResearch: { execute: async () => '' },
  browserRequest: { description: 'x', execute: async () => '' },
  browserInspect: { description: 'x', execute: async () => '' },
  browserSiteAsk: { description: 'x', execute: async () => '' },
  browserStandIn: { description: 'x', execute: async () => '' },
  secondOpinion: { tools: [{ id: 'mcp__acb_second_opinion__ask_codex', target: 'codex' }] },
} as unknown as Pick<Parameters<AgentConnection['createChatModel']>[0], 'webResearch' | 'browserRequest' | 'browserInspect' | 'browserSiteAsk' | 'browserStandIn' | 'secondOpinion'>

test('とまり\'s requests go without its own tools, 「Web で調べる」, 「ブラウザ操作」 and 「もう一方の AI に聞く」 even when a caller built them', () => {
  const { connection, seen } = fakeConnection()
  const narrowed = narrowedConnection(connection, 'claude-code', narrowing)
  narrowed.createChatModel({ appSessionId: TOMARI, ...builtTools, skillFolders: ['/c/営業部'] })
  assert.equal(seen[0].ownTools, 'read')
  // Department Skills (plugins.md "Department Skills in a consultation"): とまり does not run Skills, so none are listed.
  assert.equal(seen[0].skillFolders, undefined)
  assert.equal(seen[0].webResearch, undefined)
  for (const tool of BROWSER_TOOLS) assert.equal(seen[0][tool], undefined, tool)
  // 「もう一方の AI に聞く」: after ［忘れて］ its material could carry forgotten words to the other vendor's AI (owner 2026-11-30).
  assert.equal(seen[0].secondOpinion, undefined)
  // Another consultation: exactly as given.
  narrowed.createChatModel({ appSessionId: 'other', ...builtTools, skillFolders: ['/c/営業部'] })
  assert.equal(seen[1].ownTools, undefined)
  assert.deepEqual(seen[1].skillFolders, ['/c/営業部'])
  assert.ok(seen[1].webResearch && seen[1].secondOpinion)
  for (const tool of BROWSER_TOOLS) assert.ok(seen[1][tool], tool)
})

test('とまり\'s turn on an agent without dropsOwnTools is refused before the agent is asked', () => {
  for (const id of ['codex', 'api-key'] as const) {
    const { connection, seen } = fakeConnection()
    assert.throws(() => narrowedConnection(connection, id, narrowing).createChatModel({ appSessionId: TOMARI }), { message: TOMARI_AGENT_REFUSAL })
    assert.equal(seen.length, 0)
  }
})

test('the chat server config: とまり\'s conversation gets no 「Web で調べる」, 「ブラウザ操作」 or 「もう一方の AI に聞く」, and its connection is narrowed', () => {
  const plans = { requestAvailable: () => true, request: async () => ({}) }
  const deps = {
    narrowing, browserPc: createBrowserPcFirst({ sites: () => ['shop.example.test'], enabledFor: () => true, state: async () => 'enabled', now: () => '' }),
    browserPlans: plans, browserInspections: { inspectAvailable: () => true, catalog: () => '' }, browserSiteAsk: { available: () => true, offer: async () => '' }, history: { get: () => undefined },
    claudeCli: { path: () => '/none' }, shellEnv: { env: () => ({}) },
  } as unknown as ChatServerConfigDeps
  const config = createChatServerConfig(deps)
  const signal = new AbortController().signal
  assert.equal(config.createWebResearch?.({ agent: 'claude-code', conversationId: TOMARI, signal }), undefined)
  assert.ok(config.createWebResearch?.({ agent: 'claude-code', conversationId: 'other', signal }))
  const turn = (conversationId: string) => ({ companyId: 'co', conversationId, signal, onPlan: () => {}, onCard: () => {}, pc: { cardId: 'c', onAppCard: () => {} } })
  assert.equal(config.createBrowserRequest?.(turn(TOMARI)), undefined)
  assert.ok(config.createBrowserRequest?.(turn('other')))
  assert.equal(config.createBrowserInspect?.(turn(TOMARI)), undefined)
  assert.ok(config.createBrowserInspect?.(turn('other')))
  assert.equal(config.createBrowserSiteAsk?.({ ...turn(TOMARI), onAppCard: () => {} }), undefined)
  assert.ok(config.createBrowserSiteAsk?.({ ...turn('other'), onAppCard: () => {} }))
  assert.equal(config.createBrowserStandIn?.({ ...turn(TOMARI), agent: 'codex' }), undefined)
  assert.ok(config.createBrowserStandIn?.({ ...turn('other'), agent: 'codex' }))
  // 「もう一方の AI に聞く」: とまり's turn is neither given the tool nor told of it; an ordinary consultation keeps it.
  assert.equal(config.secondOpinionOffered?.(TOMARI), false)
  assert.equal(config.secondOpinionOffered?.('other'), true)
  assert.throws(() => config.createConnection!('codex', {} as never).createChatModel({ appSessionId: TOMARI }), { message: TOMARI_AGENT_REFUSAL })
})

test('the chat server config hands とまり\'s conversation its narrowed record tools and its reads, another one today\'s', async () => {
  const names = async (conversationId: string) => {
    const { access } = fakeAccess()
    const deps = {
      narrowing,
      records: { openTurnFor: async () => ({ access }) }, history: { get: () => undefined }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {},
    } as unknown as ChatServerConfigDeps
    const made = await createChatServerConfig(deps).createRecordTools!({ companyId: 'co', conversationId, agent: 'claude-code', actions: true, memberTurn: true })
    assert.ok(made && !('unavailable' in made))
    return made.specs.map(s => s.name)
  }
  const tomari = await names(TOMARI)
  assert.ok(!tomari.includes('task__complete') && !tomari.includes('task__assign'))
  assert.ok(tomari.includes('insights_list') && tomari.includes('tomari_requests_list'))
  assert.ok(tomari.includes('inbox_read') && !tomari.includes('inbox_judge'), 'the providers get the narrowed tools too')
  const other = await names('other')
  assert.ok(other.includes('task__complete') && other.includes('task__assign') && !other.includes('insights_list'))
  assert.ok(other.includes('inbox_judge'))
})

// ─── The record tools ─────────────────────────────────────────────────────────────────────────

function fakeAccess(answer: (method: string, path: string, body?: unknown) => unknown = () => ({ ok: true })) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = []
  const access: RecordTurnAccess = {
    scope: 'act', memberTurn: true,
    async call(method, path, body) {
      calls.push({ method, path, body })
      if (path === '/types') return { types: TYPES.map(definition => ({ definition })) }
      if (path === '/plugins') return { plugins: [] }
      return answer(method, path, body)
    },
    async close() {},
  }
  return { access, calls }
}

// At the member's request, or ending the record (an AI's own ending too).
const AT_REQUEST = ['task__complete', 'task__cancel', 'task__accept', 'task__retitle', 'records_undo', 'reply_request__ai_close']
// Taking a person, or telling anyone (a prepared やること handed to its assignee).
const NAMES_PERSON = ['task__assign', 'task__request_review', 'task__finish_prep', 'task__hand_over']

test('とまり\'s record tools: no action at the member\'s request, no undo, no action that takes a person', async () => {
  const tomari = await createRecordTools(fakeAccess().access, undefined, { tools: TOMARI_TOOLS })
  const names = tomari.specs.map(s => s.name)
  for (const name of [...AT_REQUEST, ...NAMES_PERSON]) assert.ok(!names.includes(name), name)
  assert.ok(names.includes('task__start') && names.includes('records_create') && names.includes('records_get'))
  // An ordinary consultation the member started keeps them.
  const ordinary = (await createRecordTools(fakeAccess().access)).specs.map(s => s.name)
  for (const name of [...AT_REQUEST, ...NAMES_PERSON]) assert.ok(ordinary.includes(name), name)
})

test('期限を変える from とまり: only a やること the member asked for and holds, and it is no one else\'s turn; nothing else that tells someone is added', async () => {
  const ME = 'user-me'
  const run = async (record: Record<string, unknown> | null, options: { memberId?: string | null } = {}) => {
    const { access, calls } = fakeAccess((method, path) => (method === 'GET' && path === '/item/task-abcdef12' ? (record ? { record } : undefined) : { ok: true }))
    const tools = await createRecordTools(access, undefined, { tools: TOMARI_TOOLS, memberId: ME, ...options })
    const answer = JSON.parse(await tools.execute('task__set_due', { id: 'task-abcdef12', expectedVersion: 3, due: '2026-12-15' }))
    return { answer, wrote: calls.filter(c => c.method !== 'GET').map(c => [c.path, c.body]) }
  }
  const record = (fields: Record<string, unknown>, version = 3) => ({ id: 'task-abcdef12', type: 'task', version, fields })
  const own = { requested_by: ME, assignee: ME, next_actor: ME }
  assert.deepEqual((await run(record(own))).wrote, [['/item/task-abcdef12/actions/set_due', { expectedVersion: 3, args: { due: '2026-12-15' } }]])
  assert.equal((await run(record({ requested_by: ME, assignee: ME }))).wrote.length, 1)
  for (const [why, fields] of [
    ['asked by someone else', { ...own, requested_by: 'user-other' }], ['held by someone else', { ...own, assignee: 'user-other' }],
    ['someone else\'s turn', { ...own, next_actor: 'user-reviewer' }], ['no requester named', { ...own, requested_by: null }],
  ] as const) {
    const { answer, wrote } = await run(record(fields))
    assert.equal(answer.code, 'OTHERS_NOT_HERE', why)
    assert.deepEqual(wrote, [], why)
  }
  // Nobody known to be signed in, a record that moved on, one not readable: nothing is written.
  assert.deepEqual((await run(record({ ...own, requested_by: null, assignee: null, next_actor: null }), { memberId: null })).wrote, [])
  const moved = await run(record(own, 4))
  assert.deepEqual([moved.answer.code, moved.wrote], ['VERSION_CONFLICT', []])
  assert.deepEqual((await run(null)).wrote, [])
  // Only in a turn the member started.
  const { access } = fakeAccess()
  const unattended = await createRecordTools({ ...access, memberTurn: false }, undefined, { tools: TOMARI_TOOLS, memberId: ME })
  assert.ok(!unattended.specs.some(s => s.name === 'task__set_due'))
  // Nor when the token is renewed (no longer that turn) while the record is read.
  const renewed = fakeAccess(() => { renewed.access.memberTurn = false; return { record: record(own) } })
  await (await createRecordTools(renewed.access, undefined, { tools: TOMARI_TOOLS, memberId: ME })).execute('task__set_due', { id: 'task-abcdef12', expectedVersion: 3, due: '2026-12-15' })
  assert.deepEqual(renewed.calls.filter(c => c.path.startsWith('/item/')).map(c => c.method), ['GET'])
  // Of what tells someone, this one alone is added.
  const tomari = await createRecordTools(fakeAccess().access, undefined, { tools: TOMARI_TOOLS, memberId: ME })
  assert.deepEqual(tomari.specs.filter(s => 'ownRecordOnly' in s).map(s => s.name), ['task__set_due'])
  // A company's own action that also hands the record to the next person (whom the engine tells) is not given.
  const task = TYPES.find(t => t.name === 'task')!
  const given = (handTo: string | null) => actionToolSpecs([{ ...task, actions: { set_due: { ...task.actions.set_due, handTo } } }], { askedTurn: true, tools: TOMARI_TOOLS }).some(s => s.name === 'task__set_due')
  assert.deepEqual([given(null), given('reviewer')], [true, false])
  // An ordinary consultation is as before: no look first.
  const { access: plain, calls } = fakeAccess()
  await (await createRecordTools(plain, undefined, { memberId: ME })).execute('task__set_due', { id: 'task-abcdef12', expectedVersion: 3, due: '2026-12-15' })
  assert.ok(!calls.some(c => c.path === '/item/task-abcdef12') && calls.some(c => c.path.endsWith('/actions/set_due')))
})

test('とまり gets no action that takes a person even when it tells nobody (a company\'s own type)', () => {
  const task = TYPES.find(t => t.name === 'task')!
  const own = { ...task, actions: { ...task.actions, pass_to: { ...task.actions.assign, notify: [], approval: 'none' as const, who: ['assignee', 'ai'] } } }
  const names = (tools?: typeof TOMARI_TOOLS) => actionToolSpecs([own], { ...(tools ? { tools } : {}) }).map(s => s.name)
  assert.ok(!names(TOMARI_TOOLS).includes('task__pass_to'))
  assert.ok(names().includes('task__pass_to'))
})

test('とまり\'s records_create makes only the member\'s own owner-only record and refuses a person field before any call', async () => {
  const { access, calls } = fakeAccess(() => ({ record: { id: 'task-abcdef12', type: 'task' } }))
  const tools = await createRecordTools(access, undefined, { tools: TOMARI_TOOLS })
  const create = tools.specs.find(s => s.name === 'records_create')!
  for (const key of ['personal', 'folder', 'place']) assert.ok(!(key in create.schema.shape), key)
  const refused = JSON.parse(await tools.execute('records_create', { type: 'task', title: '見積を頼む', fields: { assignee: 'user-other' } }))
  assert.equal(refused.code, 'OTHERS_NOT_HERE')
  assert.ok(!calls.some(c => c.path === '/item'))
  assert.ok(JSON.parse(await tools.execute('records_create', { type: 'task', title: '金曜に見直す', fields: { reviewer: 'user-other' } })).code === 'OTHERS_NOT_HERE')
  // A placement the schema does not take is refused by the schema.
  assert.ok(JSON.parse(await tools.execute('records_create', { type: 'task', title: 'x', personal: false })).error)
  await tools.execute('records_create', { type: 'task', title: '金曜に見直す', fields: { due: '2026-12-04' } })
  const made = calls.find(c => c.path === '/item')!
  assert.equal((made.body as { personal?: unknown }).personal, true)
})

test('an ordinary consultation\'s records_create still places requests for others', async () => {
  const { access, calls } = fakeAccess(() => ({ record: { id: 'task-abcdef12', type: 'task' } }))
  const tools = await createRecordTools(access, undefined, { department: '営業部' })
  await tools.execute('records_create', { type: 'task', title: '見積を頼む', fields: { assignee: 'user-other' } })
  const made = calls.find(c => c.path === '/item')!
  assert.equal((made.body as { personal?: unknown }).personal, undefined)
  assert.equal((made.body as { defaultFolder?: unknown }).defaultFolder, '営業部')
})

// ─── The turn's providers ───────────────────────────────────────────────────────────────────

async function providerTools(tools: typeof TOMARI_TOOLS | undefined) {
  const { access, calls } = fakeAccess()
  const providers = recordToolProviders({
    drivePicking: { pick: async () => ({ ok: false, reason: 'cancelled', message: 'x' }) } as never,
    paths: {} as never, privateFolders: { readable: () => [] },
  }, { companyId: 'co', companyRoot: null, conversationId: 'c', ...(tools ? { tools, reads: narrowing.turnOf(TOMARI)!.reads!('co', { conversationId: TOMARI, ownWords: null }) } : {}) })
  const made = await Promise.all(providers.map(p => p(access, undefined, { features: { inbox: true } as never }).catch(() => null)))
  return { names: made.flatMap(m => m?.specs.map(s => s.name) ?? []), calls }
}

test('とまり\'s turn gets its read tools, the inbox\'s reads only and no Drive; an ordinary one the other way round', async () => {
  const tomari = await providerTools(TOMARI_TOOLS)
  assert.ok(tomari.names.includes('insights_list') && tomari.names.includes('tomari_requests_list'))
  assert.ok(tomari.names.includes('inbox_read'))
  assert.ok(!tomari.names.includes('inbox_judge') && !tomari.names.includes('inbox_reply_check'), 'no judgement that ends or completes records')
  assert.ok(!tomari.calls.some(c => c.path.startsWith('/google/drive')), 'Drive is not even asked')
  const ordinary = await providerTools(undefined)
  assert.ok(!ordinary.names.includes('insights_list') && !ordinary.names.includes('tomari_requests_list'))
  assert.ok(ordinary.names.includes('inbox_judge') && ordinary.names.includes('inbox_reply_check'))
  assert.ok(ordinary.calls.some(c => c.path.startsWith('/google/drive')))
})

// ─── The read tools: only what the member can see now ─────────────────────────────────────────

const readable = (ids: string[]) => (_method: string, path: string) => {
  const id = decodeURIComponent(path.replace('/item/', ''))
  if (!ids.includes(id)) throw new RecordsApiError('NOT_FOUND', '見つかりません。', 404)
  return { record: { id, type: 'task', state: 'todo', title: `いまの件名 ${id}` } }
}

function insightsState(items: string[], over: Partial<InsightsState> = {}): InsightsState {
  return {
    ...NO_INSIGHTS, available: true, checkedAt: '2026-11-30T10:00',
    items: items.map(recordId => ({
      key: `asked_overdue:${recordId}:v1`, kind: 'asked_overdue', recordId, recordType: 'task', since: '2026-11-28', head: true,
      evidence: {} as never, words: { line: `「${recordId}」が止まっています`, evidence: '11/28 から' },
    })),
    ...over,
  }
}

test('insights_list: only records the member reads now; an unconfirmed answer gives no items', async () => {
  const { access } = fakeAccess(readable(['task-aaaaaa11']))
  const run = async (state: InsightsState) => JSON.parse(await createInsightsTool({ insights: async () => state }, 'co', access).execute('insights_list', {}))
  const now = await run(insightsState(['task-aaaaaa11', 'task-bbbbbb22']))
  assert.equal(now.checked, true)
  assert.deepEqual(now.items.map((i: { recordId: string }) => i.recordId), ['task-aaaaaa11'])
  assert.equal(now.notShown, 1)
  assert.ok(!JSON.stringify(now).includes('task-bbbbbb22'), 'an unreadable record leaves no trace')
  assert.deepEqual(now.items[0].line, { outside: '「task-aaaaaa11」が止まっています' })
  const offline = await run(insightsState(['task-aaaaaa11'], { unreached: true }))
  assert.equal(offline.checked, false)
  assert.equal(offline.items, undefined)
  assert.equal((await run(NO_INSIGHTS)).checked, false)
})

function request(id: string, over: Partial<TomariRequestEntry> = {}): TomariRequestEntry {
  const recordIds = over.recordIds ?? []
  return {
    id, askedAt: 1_700_000_000_000, messageId: null, handoff: null, recordIds, recordStates: recordIds.map(() => 'othersTurn' as const),
    unpressedCards: 0, state: 'waiting', since: 1_700_000_000_000, ...over,
  }
}

test('tomari_requests_list: titles read again now, unreadable records only counted, finished ones only when asked', async () => {
  const state = {
    ...emptyTomariState(),
    requests: [
      request('r1', { recordIds: ['task-aaaaaa11', 'task-bbbbbb22'], handoff: { sessionId: 's1', status: 'working', resultSeen: false, startedAt: 1, lastMoveAt: null } }),
      request('r2', { state: 'done', handoff: { sessionId: 's-gone', status: 'finished', resultSeen: true, startedAt: 1, lastMoveAt: null } }),
    ],
  }
  const { access } = fakeAccess(readable(['task-aaaaaa11']))
  const tools = createTomariTools({
    store: { read: () => ({ state, messages: [], health: 'ok', readOnly: false, revision: 0 }) },
    consultationTitle: (_co, id) => (id === 's1' ? '会議の準備' : null),
  }, 'co', access)
  const open = JSON.parse(await tools.execute('tomari_requests_list', {}))
  assert.deepEqual(open.requests.map((r: { id: string }) => r.id), ['r1'])
  const r1 = open.requests[0]
  assert.equal(r1.stateWords, '待っています')
  assert.deepEqual(r1.records, [{ id: 'task-aaaaaa11', type: 'task', state: 'todo', title: { outside: 'いまの件名 task-aaaaaa11' } }])
  assert.equal(r1.notShownRecords, 1)
  assert.ok(!JSON.stringify(open).includes('task-bbbbbb22'), 'an unreadable record leaves no trace')
  assert.deepEqual(r1.handoff.title, { outside: '会議の準備' })
  const all = JSON.parse(await tools.execute('tomari_requests_list', { include: 'all' }))
  assert.equal(all.requests.find((r: { id: string }) => r.id === 'r2').handoff.gone, true)
  // Every record a request rests on out of sight: its state is not told; records past the reads are not called lost.
  const many = Array.from({ length: 41 }, (_, i) => `task-${String(i).padStart(8, '0')}`)
  const state2 = { ...emptyTomariState(), requests: [request('r3', { state: 'stopped', recordIds: ['task-bbbbbb22'] }), request('r4', { recordIds: many.slice(0, 20) }), request('r5', { recordIds: many.slice(20, 41) })] }
  const tools2 = createTomariTools({ store: { read: () => ({ state: state2, messages: [], health: 'ok', readOnly: false, revision: 0 }) }, consultationTitle: () => null }, 'co', fakeAccess(readable(many)).access)
  const two = JSON.parse(await tools2.execute('tomari_requests_list', { include: 'all' }))
  const r3 = two.requests.find((r: { id: string }) => r.id === 'r3')
  assert.equal(r3.state, 'unknown')
  assert.equal(r3.notShownRecords, 1)
  const r5 = two.requests.find((r: { id: string }) => r.id === 'r5')
  assert.equal(r5.notShownRecords, undefined)
  assert.ok(r5.recordsNotReadNow > 0)
  // Nobody signed in (or the file unreadable): nothing.
  const none = createTomariTools({ store: { read: () => null }, consultationTitle: () => null }, 'co', access)
  assert.ok(JSON.parse(await none.execute('tomari_requests_list', {})).error)
})

test('［まとめを聞く］\'s turn only reads: a read token, no member turn, and the narrowed tools are told so; any other turn as before', async () => {
  const seen: Array<{ scope: string; memberTurn?: boolean; readOnly?: boolean }> = []
  const open = async (memberMessageId: string | null) => {
    const { access } = fakeAccess()
    const contexts: Array<{ readOnly: boolean }> = []
    const own = tomariTurnNarrowing({ isTomari: id => id === TOMARI, isHanded: () => false, reads: () => [] })
    const spy: TurnNarrowing = { turnOf: id => { const t = own.turnOf(id); return t && { ...t, reads: (c, context) => { contexts.push(context); return t.reads?.(c, context) ?? [] } } } }
    const deps = {
      narrowing: spy,
      records: { openTurnFor: async (_c: string, opts: { scope: string; memberTurn?: boolean }) => { seen.push({ scope: opts.scope, ...(opts.memberTurn ? { memberTurn: true } : {}) }); return { access } } },
      history: { get: () => undefined }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {},
    } as unknown as ChatServerConfigDeps
    await createChatServerConfig(deps).createRecordTools!({ companyId: 'co', conversationId: TOMARI, agent: 'claude-code', actions: true, memberTurn: true, memberMessageId })
    seen[seen.length - 1].readOnly = contexts[0]?.readOnly
  }
  await open('ts-msg-turn-1')
  await open('msg-turn-1')
  await open(null)
  assert.deepEqual(seen, [
    { scope: 'read', readOnly: true },
    { scope: 'act', memberTurn: true, readOnly: false },
    { scope: 'act', memberTurn: true, readOnly: false },
  ])
  // A narrowing that throws while asked counts as read only (narrower, never wider).
  assert.equal(narrowedReadOnly({ turnOf: () => ({ tools: TOMARI_TOOLS, refusedFor: () => null, readOnlyFor: () => { throw new Error('x') } }) }, TOMARI, 'm1'), true)
})

test('［まとめを聞く］\'s turn as main wires it: とまり\'s own tools there refuse to hand on or pass on, and no card proposes asking or telling anyone', async () => {
  const handedOff: string[] = []
  const relayed: string[] = []
  const wired = tomariTurnNarrowing({
    isTomari: id => id === TOMARI, isHanded: () => false, reads: () => [],
    handoff: { store: { forSignedIn: () => ({ read: () => null }) as never }, handoffs: { handOff: (_h, input) => { handedOff.push(input.requestId); return { ok: true, outcome: 'accepted', waiting: false, wait: null } } }, shown: async () => true },
    relay: { relay: { forTurn: () => ({ tell: () => { relayed.push('x'); return { status: 'waiting', relayId: 'r1' } } }) } as never, store: { read: () => null }, consultationTitle: () => null },
  })
  const make = async (memberMessageId: string) => {
    const { access } = fakeAccess()
    const deps = {
      narrowing: wired, records: { openTurnFor: async () => ({ access }) }, history: { get: () => undefined }, privateFolders: { readable: () => [] }, claudeCli: {}, shellEnv: {},
    } as unknown as ChatServerConfigDeps
    const made = await createChatServerConfig(deps).createRecordTools!({
      companyId: 'co', conversationId: TOMARI, agent: 'claude-code', actions: true, memberTurn: true, memberMessageId,
      ownWords: { kind: 'own-words', texts: ['見積もりの相談に、税込でと伝えて'] }, onAppCard: () => {},
    })
    assert.ok(made && !('unavailable' in made))
    return made
  }
  const summing = await make('ts-msg-g')
  const names = summing.specs.map(s => s.name)
  assert.ok(!names.includes('records_propose_ask') && !names.includes('nudge_propose') && !names.includes('nudge_text_draft'), 'no card proposing to ask or tell anyone')
  const handOff = JSON.parse(await summing.execute('tomari_hand_off', { title: 'A社', message: 'A社を調べて', folder: null }))
  const tell = JSON.parse(await summing.execute('tomari_relay_tell', { consultationId: 'est', words: '税込で', naming: '見積もり' }))
  assert.equal(handOff.error, TOMARI_READ_ONLY_TURN)
  assert.equal(tell.error, TOMARI_READ_ONLY_TURN)
  assert.deepEqual([handedOff, relayed], [[], []])
  // An ordinary turn keeps them.
  const ordinary = (await make('msg-1')).specs.map(s => s.name)
  assert.ok(ordinary.includes('records_propose_ask') && ordinary.includes('tomari_hand_off'))
})
