/**
 * Claude Code's sub-agents in a chat turn (chat-and-agents.md "Sub-agents"). What a sub-agent inherits, measured on CLI
 * 2.1.347 (2026-12-17): the session's `tools` allowlist, `permissions.deny`, `strictMcpConfig` and the company sandbox
 * are the session's; the app's PreToolUse hook (the emergency stop, the write guard, the private-read guard, the
 * dangerous-command gate, the action log) and `canUseTool` run for each of its calls, which carry `agent_id` and
 * `agent_type`; a sub-agent's own `permissionMode` (an SDK or `.claude/agents/` definition) does not loosen the turn's.
 * But a built-in sub-agent (`general-purpose`) gets every MCP tool of the turn, the app's writing ones included.
 *
 * So an ordinary consultation's sub-agents have exactly the turn's tools and guards, and a turn with only its read tools
 * (`ownTools: 'read'`, とまり's) may start only the app's read-only helper `READER_SUBAGENT`, held twice: its definition
 * lists only read tools, and the hook refuses any other sub-agent type and any call inside a sub-agent that is not one
 * of those read tools — what the hook sees, whatever definition the CLI or the member's settings chose.
 */
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk'
import { READER_SUBAGENT } from '../../shared/agents/subagents'

/** The tool that starts a sub-agent: 'Task' on some CLI versions, 'Agent' on others. */
export const CLAUDE_SUBAGENT_TOOLS: readonly string[] = ['Agent', 'Task']

/**
 * What a sub-agent launch runs with, in every turn: in the foreground (a background one outlives the turn's hook channel,
 * whose later round-trips fail open), on this computer in the company folder — never `isolation` (`worktree` makes a git
 * worktree the app's sync does not know; `remote` runs in a cloud environment the app's hooks never see) — and with the
 * turn's permission mode (the deprecated `mode` dropped).
 */
export function subagentLaunchInput(input: unknown): Record<string, unknown> {
  const { isolation: _isolation, mode: _mode, ...rest } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  void _isolation; void _mode
  return { ...rest, run_in_background: false }
}

/** The built-in tools the read-only helper has (no AskUserQuestion: the parent asks the member). */
export const CLAUDE_READER_BUILTIN_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep']

export const READER_REFUSAL = `この会話で手分けに使えるのは、読むだけの手伝い「${READER_SUBAGENT}」だけです。`
export const READER_TOOL_REFUSAL = 'サブエージェントは読むことだけができます。書き込み・送信・カードの提案は、元の会話で行ってください。'

/** The read-only helper's definition: `tools` are the read tools of this turn (built-in reads + the app's pure reads). */
export function claudeReaderAgent(readerTools: ReadonlySet<string>): AgentDefinition {
  return {
    description: 'A read-only helper: reads files and the company\'s records in parallel and reports what it found. Never writes, sends or proposes anything.',
    prompt: 'You only read. Read what you were asked to read and report the findings plainly and completely, with where each came from. ' +
      'Never write, send, propose a card or ask the member anything; the conversation that started you does that.',
    tools: [...readerTools],
    model: 'inherit',
    background: false,
  }
}

/**
 * A `read` turn's PreToolUse decision about sub-agents: the refusal, or undefined when the call may go on to the other
 * checks. A sub-agent launch must name `READER_SUBAGENT`; a call made inside a sub-agent (`agent_id`) must be one of
 * `readerTools`.
 */
export function readOnlySubagentRefusal(input: { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown }, readerTools: ReadonlySet<string>): string | undefined {
  const tool = String(input.tool_name)
  const inside = typeof input.agent_id === 'string' && input.agent_id !== ''
  if (inside) return readerTools.has(tool) ? undefined : READER_TOOL_REFUSAL
  if (!CLAUDE_SUBAGENT_TOOLS.includes(tool)) return undefined
  const type = (input.tool_input as { subagent_type?: unknown } | null | undefined)?.subagent_type
  return type === READER_SUBAGENT ? undefined : READER_REFUSAL
}
