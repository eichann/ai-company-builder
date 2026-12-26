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
 *
 * In every turn at most `SUBAGENTS_AT_ONCE` sub-agents run at once (`subagentSlots`): the hook refuses a launch while
 * that many run — refused, not held: a hook that waits would hold the CLI's control channel, and the AI can start the
 * rest once one ends. Launches run in the foreground (`subagentLaunchInput`), so each ends within its turn.
 */
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk'
import { READER_SUBAGENT, SUBAGENTS_AT_ONCE } from '../../shared/agents/subagents'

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

/** How a sub-agent hands its report to the conversation that started it (Claude Code's auto mode): refused, the report is lost. */
const SUBAGENT_REPORT_TOOL = 'SubagentHandback'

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
 * `readerTools`, or its report.
 */
export function readOnlySubagentRefusal(input: { tool_name?: unknown; tool_input?: unknown; agent_id?: unknown }, readerTools: ReadonlySet<string>): string | undefined {
  const tool = String(input.tool_name)
  const inside = typeof input.agent_id === 'string' && input.agent_id !== ''
  if (inside) return readerTools.has(tool) || tool === SUBAGENT_REPORT_TOOL ? undefined : READER_TOOL_REFUSAL
  if (!CLAUDE_SUBAGENT_TOOLS.includes(tool)) return undefined
  const type = (input.tool_input as { subagent_type?: unknown } | null | undefined)?.subagent_type
  return type === READER_SUBAGENT ? undefined : READER_REFUSAL
}

export const SUBAGENT_CAP_REFUSAL =
  `サブエージェントは1つの相談で同時に${SUBAGENTS_AT_ONCE}つまでです。失敗ではありません。いま動いているものが終わってから、残りを始めてください。`

/**
 * The running sub-agents of each consultation, by the launch's `tool_use_id`, shared by its turns (two requests of one
 * consultation that overlap still count together). A turn asks `forTurn(consultation)`: `take` when the hook lets a
 * launch go (false = the cap is reached, refuse it); `release` when its call ended — a post hook (PostToolUse,
 * PostToolUseFailure, PermissionDenied) or its `tool_result` in the turn's messages (a launch another hook or
 * `canUseTool` refused runs no post hook); `end` when the turn's query ended, freeing whatever that turn still held.
 * A launch is the turn's own (a turn never takes, frees or ends another turn's, whatever its id); one without an id
 * counts under one of its own until its turn ends. Without a consultation id the turn counts alone.
 */
export function subagentSlots(max: number = SUBAGENTS_AT_ONCE) {
  /** Consultation → its running launches, each `<turn>:<tool_use_id>`. */
  const running = new Map<string, Set<string>>()
  let turns = 0
  return {
    forTurn(consultation: string | undefined) {
      const turn = `${++turns}:`
      const key = consultation ? `c:${consultation}` : `t:${turn}`
      let unnamed = 0
      const drop = (launches: Set<string>) => { if (launches.size === 0) running.delete(key) }
      return {
        take(toolUseId: unknown): boolean {
          const launch = turn + (typeof toolUseId === 'string' && toolUseId !== '' ? toolUseId : `\0unnamed-${++unnamed}`)
          const launches = running.get(key) ?? new Set<string>()
          if (launches.has(launch)) return true
          if (launches.size >= max) return false
          launches.add(launch)
          running.set(key, launches)
          return true
        },
        release(toolUseId: unknown): void {
          const launches = running.get(key)
          if (!launches || typeof toolUseId !== 'string') return
          launches.delete(turn + toolUseId)
          drop(launches)
        },
        end(): void {
          const launches = running.get(key)
          if (!launches) return
          for (const launch of launches) if (launch.startsWith(turn)) launches.delete(launch)
          drop(launches)
        },
      }
    },
  }
}

/**
 * The app's one count: the chat makes a connection per request (`chat-server.ts` → `createAgentConnection`), so the
 * consultations' running sub-agents are held here, once per app run, for every Claude connection.
 */
export const CONSULTATION_SUBAGENTS = subagentSlots()

/** The `tool_use_id`s of the tool results in one SDK message (a user message carrying `tool_result` blocks). */
export function toolResultIds(message: unknown): string[] {
  const m = message as { type?: unknown; message?: { content?: unknown } } | null
  if (!m || m.type !== 'user' || !Array.isArray(m.message?.content)) return []
  return (m.message.content as unknown[]).flatMap(block => {
    const b = block as { type?: unknown; tool_use_id?: unknown } | null
    return b && b.type === 'tool_result' && typeof b.tool_use_id === 'string' ? [b.tool_use_id] : []
  })
}
