/**
 * Sub-agents in a chat turn (chat-and-agents.md "Sub-agents", owner 2026-12-17).
 *
 * Guards (each test below fails when its guard is removed):
 * - a read-only turn (とまり's) may start sub-agents, but only the app's read-only helper: its definition lists only the
 *   turn's built-in and pure app reads (never a record write, a card or the member's question), and the hook refuses
 *   any other sub-agent type and any non-read call made inside a sub-agent — whatever definition the CLI used;
 * - a files-only turn (a held finishing) still has no sub-agent at all;
 * - an ordinary consultation's sub-agents keep the turn's tools, and the turn's guards reach their calls (the write
 *   guard refuses a sub-agent's write to a read-only folder as it does the parent's).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { claudeCode } from 'ai-sdk-provider-claude-code'
import { z } from 'zod'
import { createClaudeConnection, type ClaudeConnectionConfig } from '../electron/agents/claude'
import { READER_REFUSAL, READER_TOOL_REFUSAL } from '../electron/agents/claude-subagents'
import { recordToolId, type RecordTools } from '../electron/records/tools'
import { READER_SUBAGENT, subagentInstruction } from '../shared/agents/subagents'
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

function turn(request: Record<string, unknown>) {
  let options: Options
  const factory = ((_model: string, o: Options) => { options = o; return {} }) as unknown as typeof claudeCode
  createClaudeConnection(config, factory).createChatModel({ workingDirectory: `${ROOT}/総務`, records, writeGuard: guard, ...request })
  const hook = options.hooks.PreToolUse[0].hooks[0]
  const decide = async (input: Record<string, unknown>) => (await hook({ hook_event_name: 'PreToolUse', cwd: `${ROOT}/総務`, tool_input: {}, ...input }))
  return { options, decide }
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
  // The parent's own calls are not the sub-agent rule's business (its tools are the turn's).
  assert.equal(denied(await decide({ tool_name: recordToolId('records_create') })), undefined)
})

test('a files-only turn has no sub-agent; an ordinary one keeps the turn\'s tools and guards for its sub-agents', async () => {
  const held = turn({ ownTools: 'files' })
  assert.ok(!held.options.tools.includes('Agent'))
  assert.ok(held.options.settings.permissions.deny.includes('Agent'))
  assert.equal(held.options.agents, undefined)

  const ordinary = turn({})
  assert.equal(ordinary.options.tools, undefined)
  assert.equal(ordinary.options.agents, undefined)
  assert.equal(denied(await ordinary.decide({ tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose', prompt: 'x' } })), undefined)
  assert.equal(denied(await ordinary.decide({ tool_name: recordToolId('records_create'), agent_id: 'a1' })), undefined)
  // The write guard reaches a sub-agent's write as it does the parent's.
  assert.match(denied(await ordinary.decide({ tool_name: 'Write', agent_id: 'a1', tool_input: { file_path: `${ROOT}/営業部/a.md` } })) ?? '', /閲覧のみ/)
})

test('what the AI is told follows the turn\'s tools: everyone\'s helpers, only the read-only one, or nothing', () => {
  const all = subagentInstruction('all')!
  assert.match(all, /サブエージェント/)
  assert.match(all, /書き込み・送信/)
  assert.doesNotMatch(all, new RegExp(READER_SUBAGENT))
  assert.match(subagentInstruction('read')!, new RegExp(`subagent_type: "${READER_SUBAGENT}"`))
  assert.equal(subagentInstruction('files'), undefined)
})
