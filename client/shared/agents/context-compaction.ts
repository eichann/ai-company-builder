/**
 * 「とまりが覚え直すまでの長さ」 (とまり design §4-4, piece T3): one per-person setting for how much the AI's own
 * conversation may hold before it re-summarises itself (auto compaction), translated per agent (pure: main, renderer
 * and tests read it). Only とまり's session passes it; ordinary consultations keep each agent's own default.
 *
 * What each agent does with it was measured on the CLIs themselves (chat-and-agents.md "How long とまり remembers"):
 * Claude Code takes `autoCompactWindow` (tokens; below 100,000 it is silently ignored, above the model's window held
 * there, and it compacts about 33,000 below the window), Codex `model_auto_compact_token_limit` (compacts at the start
 * of the next turn once the context passed it).
 */

import { agentDescriptor, type AgentId } from './registry'

/** The steps the member chooses from (T14 names them: 短め・ふつう・長め・とても長め). */
export const CONTEXT_COMPACTION_LENGTHS = ['short', 'normal', 'long', 'longest'] as const
export type ContextCompactionLength = typeof CONTEXT_COMPACTION_LENGTHS[number]

export function isContextCompactionLength(value: unknown): value is ContextCompactionLength {
  return typeof value === 'string' && (CONTEXT_COMPACTION_LENGTHS as readonly string[]).includes(value)
}

/**
 * Tokens per step before the agent's bounds (`compactionTokens`). Provisional: the design leaves the steps' numbers
 * to the trial (§8-3); changing them here changes nothing stored (the member's choice is the step's name).
 */
export const CONTEXT_COMPACTION_TOKENS: Readonly<Record<ContextCompactionLength, number>> = {
  short: 150_000,
  normal: 250_000,
  long: 400_000,
  longest: 700_000,
}

/**
 * The value handed to `agentId` for `length`, within that agent's bounds (registry `contextCompaction`): never above
 * the model's window share (`windowTokens`, else the agent's assumed one), never below the agent's floor. Undefined
 * for an agent without `capabilities.contextCompaction`.
 */
export function compactionTokens(agentId: AgentId, length: ContextCompactionLength, windowTokens?: number): number | undefined {
  const agent = agentDescriptor(agentId)
  const bounds = agent?.capabilities.contextCompaction ? agent.contextCompaction : undefined
  if (!bounds) return undefined
  let tokens = CONTEXT_COMPACTION_TOKENS[length]
  const window = windowTokens && windowTokens > 0 ? windowTokens : bounds.assumedWindowTokens
  if (window) tokens = Math.min(tokens, Math.floor(window * bounds.maxShareOfWindow))
  if (bounds.minTokens) tokens = Math.max(tokens, bounds.minTokens)
  return tokens
}

/**
 * Whether the setting is in force for this turn, as the agent itself answers it — shown beside the setting (T14):
 * - `in-effect`: the agent says it compacts at what was asked (or held it at the model's window).
 * - `not-in-effect`: the agent answered, and something else decides — auto compaction is off (`DISABLE_AUTO_COMPACT`,
 *   a managed setting), or another value wins (`CLAUDE_CODE_AUTO_COMPACT_WINDOW`, measured: the env beats the flag).
 * - `unknown`: the agent cannot say (`agent-cannot-answer`: Codex has no read-back, a Claude Code too old for the
 *   question — 2.1.54 refuses it and knows no `autoCompactWindow` either) or did not answer in time (`no-answer`).
 */
export type CompactionSettingReport =
  | { state: 'in-effect'; requestedTokens: number; windowTokens: number }
  | { state: 'not-in-effect'; requestedTokens: number; cause: 'turned-off' | 'other-value'; windowTokens?: number }
  | { state: 'unknown'; requestedTokens: number; cause: 'agent-cannot-answer' | 'no-answer' }

/**
 * Claude Code's answer to `get_context_usage` (SDK `getContextUsage`) → the report. `rawMaxTokens` is the window it
 * compacts against; `autocompactSource` (undocumented; 'settings' when a settings value decided) tells a window held at
 * the model's limit from one another source chose.
 */
export function claudeCompactionReport(requestedTokens: number, answer: unknown): CompactionSettingReport {
  const value = (answer ?? {}) as { isAutoCompactEnabled?: unknown; rawMaxTokens?: unknown; maxTokens?: unknown; autocompactSource?: unknown }
  if (value.isAutoCompactEnabled === false) return { state: 'not-in-effect', requestedTokens, cause: 'turned-off' }
  const window = typeof value.rawMaxTokens === 'number' ? value.rawMaxTokens : typeof value.maxTokens === 'number' ? value.maxTokens : undefined
  if (value.isAutoCompactEnabled !== true || window === undefined) return { state: 'unknown', requestedTokens, cause: 'no-answer' }
  if (window === requestedTokens || (window < requestedTokens && value.autocompactSource === 'settings')) {
    return { state: 'in-effect', requestedTokens, windowTokens: window }
  }
  return { state: 'not-in-effect', requestedTokens, cause: 'other-value', windowTokens: window }
}

/** What a caller (とまり's session) hands an agent connection for one turn. */
export interface TurnContextCompaction {
  length: ContextCompactionLength
  /** How the setting stands this turn (may come more than once when the turn is re-run: the last one holds). */
  onSetting?: (report: CompactionSettingReport) => void
  /** The agent re-summarised its conversation during this turn (Claude `compact_boundary`, Codex `contextCompaction`). */
  onCompacted?: (info: { trigger?: 'auto' | 'manual' }) => void
}
