/**
 * Sub-agents in a chat turn (chat-and-agents.md "Sub-agents", owner 2026-12-17).
 *
 * Guards (each test below fails when its guard is removed):
 * - a read-only turn (とまり's) may start sub-agents, but only the app's read-only helper: its definition lists only the
 *   turn's built-in and pure app reads (never a record write, a card or the member's question), and the hook refuses
 *   any other sub-agent type and any non-read call made inside a sub-agent — whatever definition the CLI used;
 * - a files-only turn (a held finishing) still has no sub-agent at all;
 * - an ordinary consultation's sub-agents keep the turn's tools, and the turn's guards reach their calls (the write
 *   guard refuses a sub-agent's write to a read-only folder as it does the parent's);
 * - in every turn at most SUBAGENTS_AT_ONCE (4) sub-agents run at once: the next launch is refused in plain words until
 *   one of them ended (ran, failed or was refused by the permission mode).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { claudeCode } from 'ai-sdk-provider-claude-code'
import { z } from 'zod'
import { CLAUDE_TOOLS_OF_SH, createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { osAbilities } from '../electron/os-abilities'
import { READER_REFUSAL, READER_TOOL_REFUSAL, SUBAGENT_CAP_REFUSAL } from '../electron/agents/claude-subagents'
import { recordToolId, type RecordTools } from '../electron/records/tools'
import { READER_SUBAGENT, SUBAGENTS_AT_ONCE, subagentInstruction } from '../shared/agents/subagents'
import type { WriteGuard } from '../electron/write-guard'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Options = any

const config: ClaudeConnectionConfig = {
  getPermissionMode: () => 'default',
  isClaudeCodeAuthenticated: () => true,
  getClaudeCodeCliPath: () => '/test/claude',
  getShellEnv: () => ({}),
}

const ROOT = '/Users/me/会社'
const guard: WriteGuard = { root: ROOT, getAccess: () => ({ version: 'v1', role: 'member', all: false, scopes: [{ path: '', write: true }, { path: '営業部', write: false }] }) }

/** A turn's record tools: one pure read, one read-only-hinted card tool, one write. */
const records = {
  specs: [
    { name: 'records_get', readOnly: true, pureRead: true },
    { name: 'records_propose_settle', readOnly: true },
    { name: 'records_create', readOnly: false },
  ].map(s => ({ ...s, description: s.name, schema: z.object({}) })),
  instructions: '', execute: async () => '', close: async () => {}, readTask: async () => null,
} as unknown as RecordTools

/** One chat request: as in the app (chat-server.ts), a connection of its own. */
function turn(request: Record<string, unknown>) {
  let options: Options
  const factory = ((_model: string, o: Options) => { options = o; return {} }) as unknown as typeof claudeCode
  createClaudeConnection(config, factory).createChatModel({ workingDirectory: `${ROOT}/総務`, records, writeGuard: guard, ...request })
  return turnOf(options)
}

/** The turn's query as the provider reads it: the messages go by, then it ends. */
async function runQuery(options: Options, messages: unknown[]) {
  const query = { async *[Symbol.asyncIterator]() { yield* messages } }
  options.onQueryCreated(query)
  for await (const message of query) void message
}

function turnOf(options: Options) {
  const hook = options.hooks.PreToolUse[0].hooks[0]
  const decide = async (input: Record<string, unknown>) => (await hook({ hook_event_name: 'PreToolUse', cwd: `${ROOT}/総務`, tool_input: {}, ...input }))
  /** A tool call's end, as the CLI reports it to the hooks registered for that event and tool. */
  const end = async (event: 'PostToolUse' | 'PostToolUseFailure' | 'PermissionDenied', input: Record<string, unknown>) => {
    for (const entry of options.hooks[event] ?? []) {
      if (entry.matcher && !new RegExp(`^(${entry.matcher})$`).test(String(input.tool_name))) continue
      for (const hook of entry.hooks) await hook({ hook_event_name: event, cwd: `${ROOT}/総務`, tool_input: {}, ...input })
    }
  }
  return { options, decide, end }
}
const denied = (answer: Options) => answer.hookSpecificOutput?.permissionDecision === 'deny' ? answer.hookSpecificOutput.permissionDecisionReason as string : undefined

test('a read-only turn may start only its read-only helper, whose tools are the turn\'s pure reads', async () => {
  const { options, decide } = turn({ ownTools: 'read' })
  assert.ok(options.tools.includes('Agent') && options.tools.includes('Task'))
  const deny: string[] = options.settings.permissions.deny
  assert.ok(!deny.includes('Agent') && !deny.includes('Task'))
  const reader = options.agents[READER_SUBAGENT]
  assert.deepEqual([...reader.tools].sort(), ['Glob', 'Grep', 'Read', recordToolId('records_get')].sort())
  assert.equal(reader.background, false)
  // Another type (general-purpose would inherit every app tool, writing ones included) is refused; the helper goes on.
  assert.equal(denied(await decide({ tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', prompt: 'x' } })), READER_REFUSAL)
  assert.equal(denied(await decide({ tool_name: 'Task', tool_input: { prompt: 'x' } })), READER_REFUSAL)
  assert.equal(denied(await decide({ tool_name: 'Agent', tool_input: { subagent_type: READER_SUBAGENT, prompt: 'x' } })), undefined)
})

test('every sub-agent launch runs here, in the foreground, at the turn\'s permission mode: never isolated or remote', async () => {
  for (const request of [{}, { ownTools: 'read' }]) {
    const { decide } = turn(request)
    const answer = await decide({ tool_name: 'Agent', tool_input: { subagent_type: READER_SUBAGENT, prompt: 'x', isolation: 'remote', run_in_background: true, mode: 'bypassPermissions' } })
    assert.deepEqual(answer.hookSpecificOutput.updatedInput, { subagent_type: READER_SUBAGENT, prompt: 'x', run_in_background: false })
  }
})

test('a read-only turn: inside a sub-agent only read tools run, whatever its definition said', async () => {
  const { decide } = turn({ ownTools: 'read' })
  const inside = { agent_id: 'a1', agent_type: 'general-purpose' }
  for (const tool of [recordToolId('records_create'), recordToolId('records_propose_settle'), 'Write', 'Bash', 'AskUserQuestion', 'Agent', 'ToolSearch']) {
    assert.equal(denied(await decide({ tool_name: tool, ...inside })), READER_TOOL_REFUSAL, tool)
  }
  for (const tool of ['Read', 'Grep', recordToolId('records_get')]) assert.equal(denied(await decide({ tool_name: tool, ...inside })), undefined, tool)
  // Its report to the conversation that started it (auto mode; without it nothing comes back, seen on 2.1.358).
  assert.equal(denied(await decide({ tool_name: 'SubagentHandback', tool_input: { message: 'x' }, ...inside })), undefined)
  // The parent's own calls are not the sub-agent rule's business (its tools are the turn's).
  assert.equal(denied(await decide({ tool_name: recordToolId('records_create') })), undefined)
})

test('a files-only turn has no sub-agent; an ordinary one keeps the turn\'s tools and guards for its sub-agents', async () => {
  const held = turn({ ownTools: 'files' })
  assert.ok(!held.options.tools.includes('Agent'))
  assert.ok(held.options.settings.permissions.deny.includes('Agent'))
  assert.equal(held.options.agents, undefined)

  const ordinary = turn({})
  assert.deepEqual(ordinary.options.tools, osAbilities().commandsRunInShAlone ? undefined : CLAUDE_TOOLS_OF_SH)
  assert.equal(ordinary.options.agents, undefined)
  assert.equal(denied(await ordinary.decide({ tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', prompt: 'x' } })), undefined)
  assert.equal(denied(await ordinary.decide({ tool_name: recordToolId('records_create'), agent_id: 'a1' })), undefined)
  // The write guard reaches a sub-agent's write as it does the parent's.
  assert.match(denied(await ordinary.decide({ tool_name: 'Write', agent_id: 'a1', tool_input: { file_path: `${ROOT}/営業部/a.md` } })) ?? '', /閲覧のみ/)
})

test('a consultation runs at most four sub-agents at once: the fifth is refused in plain words until one ends', async () => {
  assert.equal(SUBAGENTS_AT_ONCE, 4)
  for (const request of [{}, { ownTools: 'read' }]) {
    const { decide, end } = turn(request)
    const launch = (id: string) => decide({ tool_name: id.startsWith('t') ? 'Task' : 'Agent', tool_use_id: id, tool_input: { subagent_type: READER_SUBAGENT, prompt: id } })
    for (const id of ['a1', 'a2', 't3', 'a4']) assert.equal(denied(await launch(id)), undefined, id)
    assert.equal(denied(await launch('a5')), SUBAGENT_CAP_REFUSAL)
    assert.match(SUBAGENT_CAP_REFUSAL, /同時に4つまで/)
    // Another tool is not held by the cap.
    assert.equal(denied(await decide({ tool_name: 'Read', tool_use_id: 'r1', tool_input: { file_path: `${ROOT}/総務/a.md` } })), undefined)
    // A launch the hook already let go is not refused when asked again.
    assert.equal(denied(await launch('a2')), undefined)
    // Each way a launch ends frees its slot: it ran, it failed, the permission mode refused it.
    await end('PostToolUse', { tool_name: 'Agent', tool_use_id: 'a1', tool_response: 'done' })
    assert.equal(denied(await launch('a5')), undefined)
    assert.equal(denied(await launch('a6')), SUBAGENT_CAP_REFUSAL)
    await end('PostToolUseFailure', { tool_name: 'Agent', tool_use_id: 'a2', error: 'x' })
    assert.equal(denied(await launch('a6')), undefined)
    await end('PermissionDenied', { tool_name: 'Task', tool_use_id: 't3' })
    assert.equal(denied(await launch('a7')), undefined)
    assert.equal(denied(await launch('a8')), SUBAGENT_CAP_REFUSAL)
    // Another tool's end frees nothing.
    await end('PostToolUse', { tool_name: 'Read', tool_use_id: 'a4' })
    assert.equal(denied(await launch('a8')), SUBAGENT_CAP_REFUSAL)
  }
})

const launchIn = (t: ReturnType<typeof turn>, id: string) => t.decide({ tool_name: 'Agent', tool_use_id: id, tool_input: { prompt: id } })

test('launches asked together are counted one by one: four go, the rest are refused', async () => {
  const t = turn({ appSessionId: 'together' })
  const answers = await Promise.all(['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map(id => launchIn(t, id)))
  assert.deepEqual(answers.map(denied), [undefined, undefined, undefined, undefined, SUBAGENT_CAP_REFUSAL, SUBAGENT_CAP_REFUSAL])
})

test('the cap is the consultation\'s: two overlapping requests of one consultation share it, another consultation has its own', async () => {
  // Each request is a connection of its own, as the chat server makes them.
  const first = turn({ appSessionId: 'shared' })
  for (const id of ['a1', 'a2', 'a3']) assert.equal(denied(await launchIn(first, id)), undefined)
  const second = turn({ appSessionId: 'shared' })
  assert.equal(denied(await launchIn(second, 'b1')), undefined)
  assert.equal(denied(await launchIn(second, 'b2')), SUBAGENT_CAP_REFUSAL)
  // Another turn's launch with the same id is not this turn's: neither let go again nor freed by it.
  assert.equal(denied(await launchIn(second, 'a1')), SUBAGENT_CAP_REFUSAL)
  await second.end('PostToolUse', { tool_name: 'Agent', tool_use_id: 'a1' })
  assert.equal(denied(await launchIn(second, 'b2')), SUBAGENT_CAP_REFUSAL)
  const other = turn({ appSessionId: 'other' })
  assert.equal(denied(await launchIn(other, 'o1')), undefined)
})

test('a launch refused after the hook let it go (no post hook) frees its slot at its result; a turn\'s end frees what it held', async () => {
  const first = turn({ appSessionId: 'ended' })
  for (const id of ['a1', 'a2', 'a3', 'a4']) assert.equal(denied(await launchIn(first, id)), undefined)
  // Another hook or canUseTool refused a2: the CLI answers it with a tool result, and no post hook runs.
  const refused = { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a2', is_error: true, content: 'denied' }] } }
  let release: () => void = () => {}
  const query = { async *[Symbol.asyncIterator]() { yield refused; await new Promise<void>(resolve => { release = resolve }) } }
  first.options.onQueryCreated(query)
  const iterator = query[Symbol.asyncIterator]()
  await iterator.next()
  assert.equal(denied(await launchIn(first, 'a5')), undefined)
  assert.equal(denied(await launchIn(first, 'a6')), SUBAGENT_CAP_REFUSAL)
  // The turn ends (stopped, or its query finished) with a1, a3, a4, a5 never reported: the consultation's next turn starts free.
  const ended = iterator.next()
  await new Promise(resolve => setImmediate(resolve))
  release()
  assert.equal((await ended).done, true)
  const second = turn({ appSessionId: 'ended' })
  for (const id of ['b1', 'b2', 'b3', 'b4']) assert.equal(denied(await launchIn(second, id)), undefined, id)
  assert.equal(denied(await launchIn(second, 'b5')), SUBAGENT_CAP_REFUSAL)
  // A turn's end frees only its own launches, never those of another turn of the consultation still running.
  const third = turn({ appSessionId: 'ended' })
  await runQuery(third.options, [])
  assert.equal(denied(await launchIn(second, 'b5')), SUBAGENT_CAP_REFUSAL)
})

test('what the AI is told follows the turn\'s tools: everyone\'s helpers, only the read-only one, or nothing', () => {
  const all = subagentInstruction('all')!
  assert.match(all, /サブエージェント/)
  assert.match(all, /書き込み・送信/)
  assert.match(all, /同時に動かせるサブエージェントは4つまで/)
  assert.doesNotMatch(all, new RegExp(READER_SUBAGENT))
  assert.match(subagentInstruction('read')!, new RegExp(`subagent_type: "${READER_SUBAGENT}"`))
  assert.equal(subagentInstruction('files'), undefined)
})
