import { logCode, logId, logInfo, logWarn } from '../app-log'
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { referenceSchemas, referenceDescriptions, type ReferenceToolName } from '../consultations/tools'
import { COMPANY_FILES_SERVER, COMPANY_FILE_TOOL_NAMES, companyFileDescriptions, companyFileSchemas, companyFileToolId } from '../company-files/tools'
import { REVIEW_SERVER, REVIEW_TOOL, REVIEW_TOOL_ID, reviewDescription, reviewSchema } from '../review/tools'
import { APP_COMMANDS_SERVER } from '../app-commands/tools'
import { RECORDS_SERVER, recordToolId } from '../records/tools'
import { WEB_RESEARCH_SERVER, WEB_RESEARCH_TOOL, webResearchDescription, webResearchSchema } from '../web-research/tools'
import { SECOND_OPINION_SERVER, secondOpinionSchema } from './second-opinion'
import { WEB_RESEARCH_TOOL_ID } from '../../shared/web-research'
import { BROWSER_REQUEST_SERVER, BROWSER_REQUEST_TOOL, browserRequestSchema } from '../browser-request/tools'
import { BROWSER_REQUEST_TOOL_ID } from '../../shared/browser-plans'
import { BROWSER_BROWSE_TOOL, BROWSER_INSPECT_TOOL, BROWSER_WORK_TOOL, BROWSER_WRITE_TOOL, browserBrowseSchema, browserInspectSchema, browserWorkSchema, browserWriteSchema } from '../browser-request/inspect-tool'
import { BROWSER_INSPECT_TOOL_ID, BROWSER_WRITE_TOOL_ID } from '../../shared/browser-inspection'
import { BROWSER_BROWSE_TOOL_ID } from '../../shared/browser-browse'
import { BROWSER_WORK_TOOL_ID } from '../../shared/browser-frame-writes'
import { BROWSER_SKILL_DRAFT_TOOL_ID } from '../../shared/browser-skill-drafts'
import { BROWSER_SITE_ASK_TOOL, BROWSER_SITE_ASK_TOOL_ID } from '../../shared/browser-access'
import { BROWSER_SKILL_DRAFT_TOOL, browserSkillDraftSchema } from '../browser-request/skill-draft-tool'
import { browserSiteAskSchema } from '../browser-request/site-ask-tool'
import { wrapLanguageModel } from 'ai'
import { MissingAgentSession } from './recovery'
import { claudeCode } from 'ai-sdk-provider-claude-code'
import crypto from 'crypto'
import { spawnAgentProcess as spawnClaudeCodeProcess } from './process'
import { endOnceStopped } from '../host-process'
import type { AgentConnection, AgentEvent, AgentHostConfig } from './connection'
import { fromClaudeRateLimitInfo } from '../../shared/rate-limits'
import { agentProgressFromSdkMessage } from '../../shared/agent-progress'
import type { PermissionMode } from '../../shared/permission-mode'
import { decideReservedWrite, decideToolWrite, keepBeforePersonalWrite, notePersonalWrite, realPathOf } from '../write-guard'
import { lstatSync, readlinkSync, realpathSync } from 'node:fs'
import nodePath from 'node:path'

/**
 * Where a path lands as the OS walks it: a link before a `..` after it (`realpath(3)`; Node's own
 * realpathSync resolves `..` first). A part that does not exist yet stays as written under the real
 * path of what does; a dangling link counts as its target (a write through it creates the target).
 */
export function osRealPath(absolute: string, hops = 0): string | undefined {
  let existing = absolute
  const rest: string[] = []
  for (;;) {
    try {
      return nodePath.join(realpathSync.native(existing), ...rest)
    } catch {
      try {
        if (lstatSync(existing).isSymbolicLink()) {
          if (hops >= 40) return undefined
          return osRealPath(nodePath.join(nodePath.resolve(nodePath.dirname(existing), readlinkSync(existing)), ...rest), hops + 1)
        }
      } catch { /* not there: go up */ }
      const parent = nodePath.dirname(existing)
      if (parent === existing) return undefined
      rest.unshift(nodePath.basename(existing))
      existing = parent
    }
  }
}
import { decidePrivateWrite, noteToolInput, noteToolResult, privateConfirmMessage, recordPrivateConsent } from '../private-read-guard'
import { answerAskUserQuestion } from './choice-tools'
import { CLAUDE_CHOICE_TOOL } from '../../shared/choice-prompt'
import { createClaudeSteer, tapQuery } from './steering'
import { osAbilities } from '../os-abilities'
import { AGENTS, claudeCliEffort, claudeCliModel, claudeContextTokens, type AgentEffort } from '../../shared/agents/registry'
import { claudeCompactionReport, compactionTokens, type CompactionSettingReport, type TurnContextCompaction } from '../../shared/agents/context-compaction'
import { turnToolEvents } from './tool-events'
import { hookAsToolReads, createDeniedCallWatcher, recordCanUseTool, recordPreToolUse, recordToolEnd, verdict, type ToolVerdict } from './claude-tool-events'
import { inputAsToolReads } from '../../shared/agents/claude-tool-input'
import { withoutBrokerEnv } from '../../shared/broker-env'
import { CLAUDE_LOGIN_REJECTED_WORDS, CLAUDE_NOT_FOUND_WORDS, isClaudeLoginRejected } from '../../shared/claude-sign-in'
import { categorizeTool } from '../../shared/agent-events'
import { AGENT_STOP_MESSAGES } from '../../shared/agent-stop'
import { DANGEROUS_COMMANDS } from '../../shared/dangerous-commands'
import { claudeManagedSandboxPresent } from './claude-managed-settings'
import { CLAUDE_READER_BUILTIN_TOOLS, CLAUDE_SUBAGENT_TOOLS, claudeReaderAgent, CONSULTATION_SUBAGENTS, readOnlySubagentRefusal, SUBAGENT_CAP_REFUSAL, subagentLaunchInput, toolResultIds } from './claude-subagents'
import { READER_SUBAGENT } from '../../shared/agents/subagents'
import { COMPANY_SITE_WORDS, opensCompanySite } from '../../shared/company-site-tools'
import { BLOCKED_READ_MESSAGE, CLAUDE_SANDBOX_UNAVAILABLE_RE, SANDBOX_MESSAGES, claudeSandboxOptions, deniedFileToolPlace, parseSandboxViolation, skillWriteRefusalContext, sandboxConcern, sandboxRefusalContext } from '../../shared/agents/sandbox-policy'

type StreamPart = Awaited<ReturnType<ReturnType<typeof claudeCode>['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never

export interface ClaudeConnectionConfig extends AgentHostConfig {
  getPermissionMode: () => PermissionMode
  /** Claude Code is installed. Its login is judged before the turn by the screen (`withSignIn`) and in it by the CLI. */
  isClaudeCodeAuthenticated: () => boolean
  /** Told when a turn shows Anthropic refusing the login, and when one ends well (services/claude-sign-in.ts). */
  claudeLogin?: { rejected(cwd: string | undefined): void; accepted(startedAt: number): void }
  getClaudeCodeCliPath: () => string
  /** A managed settings source names `sandbox` (claude-managed-settings.ts); tests inject it. */
  managedSandboxPresent?: () => boolean

}


/** Claude Code's own web tools, denied when the app's web research is given. */
export const CLAUDE_BUILTIN_WEB_TOOLS = ['WebFetch', 'WebSearch'] as const

/** Built-in shell, web, file-write and delegation tools an unattended step never gets unless it declares them. */
export const CLAUDE_UNATTENDED_DENIED_TOOLS: readonly string[] = [
  'Bash', 'BashOutput', 'KillShell', 'WebFetch', 'WebSearch', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent',
]
const ONLY_BASH_REFUSAL = 'この道具は ACB では使えません。コマンドは Bash の道具で実行してください（時間のかかるものは run_in_background で）。後でやる約束はせず、決まった時間に動く仕事は、ACB の「自動の仕事」の案（job_proposal_create）にしてください。job_proposal_create が無ければ、できないと伝えてください。'
const IN_THE_REPLY_REFUSAL = 'この道具は ACB では使えません。ユーザーに見せる物や知らせることは、この相談の返事に書いてください。ファイルを渡す時は、その場所を返事に書いてください。'
const HELPER_ENDED_REFUSAL = 'この道具は ACB では使えません。前に頼んだ手伝いの AI には、続きを頼めません。続きが要る時は、要ることを全部書いて新しく頼むか、自分で進めてください。'
/**
 * Taken off every turn: a command is given to the AI through Bash alone, whose calls the app reads (a long one goes on in
 * the background there too: `run_in_background`). And nothing that goes on or starts after the reply, when the app's
 * Claude Code has ended: the AI would promise the member what does not happen. Nor a schedule in the cloud
 * (`RemoteTrigger`), which the app can neither show nor stop: a job at a set time is ACB's own 「自動の仕事」. Nor what
 * shows or sends something elsewhere than in the consultation, nor a word to a helper that ended (the app keeps none).
 * Each with what the AI is told when it calls one.
 */
const NOT_GIVEN: Readonly<Record<string, string>> = {
  Monitor: ONLY_BASH_REFUSAL, Workflow: ONLY_BASH_REFUSAL, CronCreate: ONLY_BASH_REFUSAL, CronList: ONLY_BASH_REFUSAL, CronDelete: ONLY_BASH_REFUSAL,
  ScheduleWakeup: ONLY_BASH_REFUSAL, RemoteTrigger: ONLY_BASH_REFUSAL,
  Artifact: IN_THE_REPLY_REFUSAL, ShareOnboardingGuide: IN_THE_REPLY_REFUSAL, SendUserFile: IN_THE_REPLY_REFUSAL, PushNotification: IN_THE_REPLY_REFUSAL,
  ListAgents: HELPER_ENDED_REFUSAL, SendMessage: HELPER_ENDED_REFUSAL,
}
export const CLAUDE_NEVER_GIVEN_TOOLS: readonly string[] = Object.keys(NOT_GIVEN)
/** Built-in tools whose `command` is Bash's own, or a Skill's name (an older CLI). Another one's is not run: a newer CLI's too. */
const COMMAND_READ_HERE: readonly string[] = ['Bash', 'Skill']
/** What the AI is told of a built-in tool no turn is given, or of another one with a command; undefined: not refused here. */
const refusedTool = (tool: string, input: unknown): string | undefined => {
  if (CLAUDE_NEVER_GIVEN_TOOLS.includes(tool)) return NOT_GIVEN[tool]
  const command = !tool.startsWith('mcp__') && !COMMAND_READ_HERE.includes(tool) && (input as { command?: unknown } | null | undefined)?.command !== undefined
  return command ? ONLY_BASH_REFUSAL : undefined
}
/**
 * The built-in tools of a turn where a command may run in another shell than sh (`commandsRunInShAlone`: Windows, whose
 * PowerShell tool is on by default). Only what the app's guards read, and what neither runs a command, writes a file nor
 * sends one out: a tool that is not here — a newer CLI's too — is not given (`tools`) and is refused if called (the hook).
 */
export const CLAUDE_TOOLS_OF_SH: readonly string[] = [
  // Read by the guards.
  'Bash', 'BashOutput', 'KillShell', 'Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'WebFetch', 'WebSearch',
  // Their own calls come to the hook one by one; a sub-agent hands its report back with the last (auto mode).
  'Task', 'Agent', 'Skill', 'SubagentHandback',
  // The conversation's own.
  'AskUserQuestion', 'ToolSearch', 'EnterPlanMode', 'ExitPlanMode', 'TodoWrite', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'TaskStop', 'TaskOutput',
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool', 'WaitForMcpServers',
]
/** Claude Code has Bash on Windows only where Git for Windows is: what to tell the member when it is missing. Only for a turn that is given Bash. */
const WITHOUT_BASH = 'この PC（Windows）では、コマンドは Bash の道具だけで実行します。Bash の道具が無い時は、「この PC に Git for Windows が入っていないため、コマンドを使う作業ができません。管理者に相談して入れてもらい、アプリを開き直してください」とユーザーに伝えてください。'
const NOT_READ_REFUSAL = 'この PC では、この道具は使えません（アプリが中身を確かめられないため）。コマンドは Bash の道具で実行してください。それでもできない時は、別の方法を試さず、できないことをユーザーに伝えてください。'
/**
 * A turn with only its own read tools (`ownTools: 'read'`, client/shared/turn-tools.ts; とまり's): the built-in tools it
 * has, as an allowlist (`tools`), so a tool a newer CLI adds is not given by default. ToolSearch loads the app's
 * on-demand record tools.
 */
export const CLAUDE_READ_ONLY_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep', 'AskUserQuestion', 'ToolSearch']
/**
 * …and, as a second layer, denied for the whole session (subagents included): writing, the shell, the web, scheduling.
 * The sub-agent tool is taken off this list for a read-only turn itself (its read-only helper, claude-subagents.ts),
 * never for a files-only one.
 */
export const CLAUDE_READ_ONLY_DENIED: readonly string[] = [
  ...CLAUDE_UNATTENDED_DENIED_TOOLS, ...CLAUDE_NEVER_GIVEN_TOOLS, 'PowerShell', 'Skill', 'EnterWorktree', 'ExitWorktree',
]
/**
 * A turn with its own read and file-writing tools only (`ownTools: 'files'`): the writes the app's write guard judges
 * (Write, Edit, MultiEdit — each path, links followed), never the shell, the web, a subagent or a Skill, which could write
 * past it. An allowlist like `CLAUDE_READ_ONLY_TOOLS`, with the rest denied for the whole session.
 */
export const CLAUDE_FILE_WRITE_TOOLS: readonly string[] = ['Write', 'Edit', 'MultiEdit']
export const CLAUDE_FILES_ONLY_TOOLS: readonly string[] = [...CLAUDE_READ_ONLY_TOOLS, ...CLAUDE_FILE_WRITE_TOOLS]
export const CLAUDE_FILES_ONLY_DENIED: readonly string[] = CLAUDE_READ_ONLY_DENIED.filter(name => !CLAUDE_FILE_WRITE_TOOLS.includes(name))
/**
 * Claude Code's own browser integrations, which sit outside ACB's guards (its Chrome extension drives the member's real
 * Chrome with their own sign-ins). Denied for the whole session of a turn held to the app's MCP servers (`appMcpOnly`),
 * a second layer under `strictMcpConfig`: a server the CLI adds by itself may not count as "configured".
 */
export const CLAUDE_OWN_BROWSER_SERVERS: readonly string[] = ['mcp__claude-in-chrome', 'mcp__Claude_Browser', 'mcp__computer-use']
const UNATTENDED_REFUSAL = 'この自動の作業では、この道具は使えません。決められた道具だけで進め、できないことは最後にまとめて伝えてください。'

/**
 * The record server's MCP instructions (records.md "Tool search"): the on-demand tools by their
 * exact names, loaded with `select:`. A keyword search returns only the first few matches — the
 * read look-ups once filled them and the AI told the member that records_create did not exist.
 */
export function recordsToolSearchInstructions(specs: readonly { name: string; onDemand?: boolean }[]): string {
  const onDemand = specs.filter(s => s.onDemand).map(s => recordToolId(s.name))
  return `会社の記録の道具（${recordToolId('*')}）。` +
    (onDemand.length > 0
      ? `次の道具は、使うときに読み込みます。使う前に ToolSearch を query "select:<名前>"（カンマ区切りで複数可）で呼んで読み込んでください：${onDemand.join(', ')}。`
      : '') +
    '言葉での検索は最初の数件しか返さないので、名前の分かっている道具は select: で読み込みます。' +
    `記録の道具が見当たらないときも「用意されていない」と答える前に、必ず ToolSearch の select:${recordToolId('<名前>')} で読み込んでみてください。\n` +
    `Some record tools load on demand: call ToolSearch with "select:<names>" before using them${onDemand.length > 0 ? ` (${onDemand.join(', ')})` : ''}. ` +
    'A keyword search returns only the first few matches. Never tell the member a record tool is missing before trying select: with its exact name.'
}

// What the hook asks the member about, with the banner's words (client/shared/dangerous-commands.ts).
const DANGEROUS_PATTERNS: readonly RegExp[] = DANGEROUS_COMMANDS.map(entry => entry.pattern)

// UI model keys → exact CLI model strings, and the xhigh clamp: the agent
// registry (shared/agents/registry.ts) holds every model id.

// `auto` (Claude Code's classifier mode) can be unavailable in two ways, and
// both must degrade to 'default' — which asks through canUseTool — rather than
// break the chat:
// 1. The CLI predates `auto`: it rejects the flag and exits 1 before any output
//    ("error: option '--permission-mode <mode>' argument 'auto' is invalid").
//    The turn is re-run in 'default' and that CLI path is remembered for the run.
// 2. The CLI knows `auto` but this account / plan / model / settings cannot use
//    it: the CLI itself runs in 'default'. The init message is not reliable for
//    this (it can still say 'auto'); the PreToolUse hook's permission_mode is.
// ai-sdk-provider-claude-code accepts `auto` natively since 3.5 (no patch).
const AUTO_REJECTED = /--permission-mode[^\n]*'auto' is invalid/
const autoUnsupportedClis = new Set<string>()
const notifiedConversations = new Set<string>()
export const PERMISSION_FALLBACK_NOTICE = {
  cli: 'お使いのClaude Codeは自動モードに対応していないため、「確認あり」で実行します（Claude Codeを更新すると自動モードになります）。',
  account: 'この環境では自動モードを使えないため、「確認あり」で実行します。',
} as const

function noticeParts(text: string): StreamPart[] {
  const id = `permission-mode-notice-${crypto.randomUUID()}`
  return [{ type: 'text-start', id }, { type: 'text-delta', id, delta: `※ ${text}\n\n` }, { type: 'text-end', id }]
}

/**
 * The provider (ai-sdk-provider-claude-code 3.6.1) drops `rate_limit_event`
 * and `system/task_progress` messages, and has no per-message callback. Its
 * `onQueryCreated` hands over the SDK Query before the provider iterates it,
 * so wrap the Query's iterator to see every message on the way through. The
 * Query's own iterator is its internal message generator, which the wrapper
 * delegates to unchanged (next / return / throw).
 */
export function tapSdkMessages(query: unknown, onMessage: (message: unknown) => void): void {
  const target = query as { [Symbol.asyncIterator]?: () => AsyncIterator<unknown> } | null
  if (!target || typeof target[Symbol.asyncIterator] !== 'function') return
  const inner = target[Symbol.asyncIterator]!.bind(target)
  Object.defineProperty(target, Symbol.asyncIterator, {
    configurable: true,
    value: () => {
      const iterator = inner()
      const wrapped: AsyncIterableIterator<unknown> = {
        async next(...args: [] | [unknown]) {
          const result = await iterator.next(...args)
          if (!result.done) {
            try { onMessage(result.value) } catch { /* side information only */ }
          }
          return result
        },
        return: (value?: unknown) => iterator.return ? iterator.return(value) : Promise.resolve({ done: true as const, value }),
        throw: (error?: unknown) => iterator.throw ? iterator.throw(error) : Promise.reject(error),
        [Symbol.asyncIterator]() { return wrapped },
      }
      return wrapped
    },
  })
}

/** SDK message → app event (usage limits, subagent progress), or undefined. */
export function claudeAgentEvent(message: unknown): AgentEvent | undefined {
  const value = message as { type?: unknown; rate_limit_info?: unknown } | null
  if (value?.type === 'rate_limit_event') {
    const info = value.rate_limit_info
    return { type: 'rate-limits', update: previous => fromClaudeRateLimitInfo(info, previous) }
  }
  const progress = agentProgressFromSdkMessage(message)
  return progress ? { type: 'agent-progress', progress } : undefined
}

/** How long the CLI may take to answer `get_context_usage` before the setting counts as unknown. */
const CONTEXT_USAGE_TIMEOUT_MS = 30_000

/**
 * 「とまりが覚え直すまでの長さ」 on one SDK Query (chat-and-agents.md "How long とまり remembers"): its `compact_boundary`
 * messages reach `onCompacted`, and the CLI's own answer about the window (`getContextUsage`, 'summary': no model call)
 * reaches `onSetting` once. A CLI without the question (2.1.54 answers 「Unsupported control request subtype」) is
 * `agent-cannot-answer`; no answer in time, `no-answer`.
 */
export function watchClaudeCompaction(query: unknown, requestedTokens: number, compaction: TurnContextCompaction, timeoutMs = CONTEXT_USAGE_TIMEOUT_MS): void {
  if (compaction.onCompacted) tapSdkMessages(query, message => {
    const value = message as { type?: unknown; subtype?: unknown; compact_metadata?: { trigger?: unknown } } | null
    if (value?.type !== 'system' || value.subtype !== 'compact_boundary') return
    const trigger = value.compact_metadata?.trigger
    compaction.onCompacted!({ ...(trigger === 'auto' || trigger === 'manual' ? { trigger } : {}) })
  })
  const onSetting = compaction.onSetting
  if (!onSetting) return
  const report = (value: CompactionSettingReport) => { try { onSetting(value) } catch { /* side information only */ } }
  const ask = (query as { getContextUsage?: (opts: { detail: 'summary' }) => Promise<unknown> } | null)?.getContextUsage
  if (typeof ask !== 'function') { report({ state: 'unknown', requestedTokens, cause: 'agent-cannot-answer' }); return }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), timeoutMs); timer.unref?.() })
  void Promise.race([ask.call(query, { detail: 'summary' }), late]).then(answer => {
    report(answer === 'late' ? { state: 'unknown', requestedTokens, cause: 'no-answer' } : claudeCompactionReport(requestedTokens, answer))
  }, (error: unknown) => {
    const text = error instanceof Error ? error.message : String(error)
    report({ state: 'unknown', requestedTokens, cause: /Unsupported control request/i.test(text) ? 'agent-cannot-answer' : 'no-answer' })
  }).finally(() => clearTimeout(timer))
}

/** Longest tool result string the provider hands on whole (chat turns). */
export const CLAUDE_TOOL_RESULT_CHARS = 32_000

/**
 * A turn the API refused on its usage policy. Claude Code turns the refusal into a synthetic assistant line and an error
 * result — "API Error: Opus 5.5's safeguards flagged this message (https://www.anthropic.com/legal/aup) …", earlier
 * "API Error: Claude Code is unable to respond to this request, which appears to violate our Usage Policy
 * (https://www.anthropic.com/legal/aup)" — which the provider throws with that text. Only the stable parts are matched:
 * the CLI's "API Error" prefix and the policy's address (the model name, the wording and the details vary).
 */
export function isClaudeSafetyRefusal(error: unknown): boolean {
  const value = error as { data?: { stderr?: unknown }; message?: unknown } | undefined
  const texts = [value?.message, value?.data?.stderr].filter((t): t is string => typeof t === 'string')
  return texts.some(t => /API Error/.test(t) && /anthropic\.com\/legal\/aup/i.test(t))
}

const API_ERROR_HEAD = 'API Error'

/**
 * The CLI also writes the refusal as the reply's text (a synthetic assistant line) before the error: that English line is
 * left out, so only the chat's plain words show (`AgentConnection.isSafetyRefusal`); so is its 「API Error: 401 … Please
 * run /login」 line for a login Anthropic refuses (`AgentConnection.signInRejected`). A text block is held only while it
 * may still be one — its start matches "API Error" — and passes as it was otherwise; any other "API Error" line passes.
 */
export function withoutRefusalText<P extends { type: string }>(): TransformStream<P, P> {
  type Held = { parts: P[]; text: string; decided: boolean }
  const held = new Map<string, Held>()
  const idOf = (part: P) => (part as unknown as { id: string }).id
  const flush = (h: Held, controller: TransformStreamDefaultController<P>) => { for (const x of h.parts) controller.enqueue(x); h.parts = [] }
  return new TransformStream<P, P>({
    transform(part, controller) {
      if (part.type === 'text-start') { held.set(idOf(part), { parts: [part], text: '', decided: false }); return }
      const h = part.type === 'text-delta' || part.type === 'text-end' ? held.get(idOf(part)) : undefined
      if (!h) { controller.enqueue(part); return }
      if (part.type === 'text-delta') {
        h.parts.push(part)
        h.text += (part as unknown as { delta: string }).delta
        const mayBe = h.text.startsWith(API_ERROR_HEAD) || API_ERROR_HEAD.startsWith(h.text)
        if (!mayBe) { flush(h, controller); held.delete(idOf(part)) }
        return
      }
      held.delete(idOf(part))
      if (isClaudeSafetyRefusal({ message: h.text }) || isClaudeLoginRejected({ message: h.text })) return
      flush(h, controller)
      controller.enqueue(part)
    },
    // A held text the stream never closed (an error came instead) is dropped the same way when it is the refusal's line.
    flush(controller) {
      for (const h of held.values()) if (!isClaudeSafetyRefusal({ message: h.text }) && !isClaudeLoginRejected({ message: h.text })) flush(h, controller)
      held.clear()
    },
  })
}

export function createClaudeConnection(config: ClaudeConnectionConfig, createModel = claudeCode): AgentConnection {
  return {
    id: 'claude-code',
    ownsConversation: true,
    authenticationError: () => config.isClaudeCodeAuthenticated() ? undefined : CLAUDE_NOT_FOUND_WORDS,
    // The CLI reports nothing a turn could check (unlike Codex's profile), so a managed `sandbox` counts as "may be off".
    sandboxMayBeOff: () => (config.managedSandboxPresent ?? claudeManagedSandboxPresent)(),
    isMissingSession(error, sessionId) {
      if (error instanceof MissingAgentSession) return error.sessionId === sessionId
      const value = error as { data?: { stderr?: string }; message?: string } | undefined
      const text = value?.data?.stderr || value?.message || ''
      return text.split('\n').some(line => line.trim() === `No conversation found with session ID: ${sessionId}`)
    },
    isSafetyRefusal: isClaudeSafetyRefusal,
    signInRejected(error, turn) {
      if (isClaudeSafetyRefusal(error) || !isClaudeLoginRejected(error)) return undefined
      config.claudeLogin?.rejected(turn.workingDirectory)
      return CLAUDE_LOGIN_REJECTED_WORDS
    },
    signInAccepted: turn => config.claudeLogin?.accepted(turn.startedAt),
    createChatModel({ workingDirectory, appSessionId, modelId, effort, resumeId: existingCliSessionId, references: givenReferences, companyFiles: givenCompanyFiles, review: givenReview, appCommands: givenAppCommands, records, webResearch: givenWebResearch, browserRequest: givenBrowserRequest, browserInspect: givenBrowserInspect, browserSiteAsk: givenBrowserSiteAsk, secondOpinion: givenSecondOpinion, writeGuard, privateReads, askUser: givenAskUser, onEvent, steering: givenSteering, onPromptSuggestion: givenSuggestion, toolEventContext, sandbox, turnEnv, toolStop, companySite, unattended, standingInstructions, contextCompaction: givenCompaction, ownTools, skillFolders, appMcpOnly }) {
      // An unattended step (ai-turns.md) gets only its record tools: nothing else the app adds, nobody to ask.
      const references = unattended ? undefined : givenReferences
      const companyFiles = unattended ? undefined : givenCompanyFiles
      const review = unattended ? undefined : givenReview
      const appCommands = unattended ? undefined : givenAppCommands
      const webResearch = unattended ? undefined : givenWebResearch
      const browserRequest = unattended ? undefined : givenBrowserRequest
      const browserInspect = unattended ? undefined : givenBrowserInspect
      const browserSiteAsk = unattended ? undefined : givenBrowserSiteAsk
      const secondOpinion = unattended ? undefined : givenSecondOpinion
      const askUser = unattended ? undefined : givenAskUser
      const steering = unattended ? undefined : givenSteering
      const onPromptSuggestion = unattended ? undefined : givenSuggestion
      const compaction = unattended ? undefined : givenCompaction
      // A turn with only its read tools (とまり's) may split its reading into the read-only helper (claude-subagents.ts):
      // the built-in reads and the app's pure reads of this turn, nothing that writes, sends or shows a card.
      const readerTools: ReadonlySet<string> | undefined = ownTools === 'read' && !unattended ? new Set([
        ...CLAUDE_READER_BUILTIN_TOOLS,
        ...(companyFiles ? COMPANY_FILE_TOOL_NAMES.map(companyFileToolId) : []),
        ...(references ? Object.keys(referenceSchemas).map(name => `mcp__acb_consultations__${name}`) : []),
        ...(records ? records.specs.filter(s => s.pureRead).map(s => recordToolId(s.name)) : []),
      ]) : undefined
      const claudePath = config.getClaudeCodeCliPath()
      const requestedMode = config.getPermissionMode()
      const cliLacksAuto = requestedMode === 'auto' && autoUnsupportedClis.has(claudePath)
      const permissionMode: PermissionMode = cliLacksAuto ? 'default' : requestedMode

      // The mode the CLI actually runs tools in (it reports it on every hook call).
      let observedMode: string | undefined
      // The AI action log for this turn (shared/agent-events.ts); undefined when nobody records.
      const toolEvents = turnToolEvents(config, 'claude-code', { appSessionId, modelId, workingDirectory, toolEventContext, sandbox })
      // 「AI の囲い」 enforce: Claude Code's own sandbox, from the company policy (sandbox-policy.ts).
      const enforced = sandbox?.mode === 'enforce' ? claudeSandboxOptions(sandbox.resolved) : undefined
      // The emergency stop (agent-stop.md), asked live: a stopped kind (or the whole AI) is refused
      // before the tool runs, in every permission mode and for subagents (hooks run there too).
      const stopReason = (toolName: string): string | undefined => {
        const over = unattended?.over?.()
        if (over) return over
        const kind = toolStop?.(categorizeTool(toolName))
        if (!kind) return undefined
        logInfo('hooks', 'refused, stopped by an administrator', { tool: logCode(toolName) })
        return AGENT_STOP_MESSAGES.toolRefused(kind === 'all' ? null : kind)
      }
      // What a record write only names by a number (a value the app read, a computation's answer), said where the member is asked before it.
      const namedValues = (toolName: string, toolInput: unknown): string =>
        (records && toolName.startsWith(recordToolId('')) ? records.beforeWrite(toolName.slice(recordToolId('').length), toolInput) : '')
      const stoppedVerdict = (toolName: string): ToolVerdict<object> | undefined => {
        const reason = stopReason(toolName)
        return reason ? verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }, 'stopped') : undefined
      }
      // Another shell than sh is here: only the tools the guards read (CLAUDE_TOOLS_OF_SH).
      const readToolsOnly = !osAbilities().commandsRunInShAlone
      // This consultation's running sub-agents (claude-subagents.ts `CONSULTATION_SUBAGENTS`, one for the app: a
      // connection is made per request); a launch's slot is freed when its call ends (the hooks below, or its result
      // in the messages), and whatever this turn held when its query ends.
      const subagents = CONSULTATION_SUBAGENTS.forTurn(appSessionId)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const subagentEndHook = async (input: any) => {
        subagents.release(input.tool_use_id)
        return { continue: true }
      }
      const subagentEnds = [{ matcher: CLAUDE_SUBAGENT_TOOLS.join('|'), hooks: [subagentEndHook] }]
      // PreToolUse decision: request UI approval for dangerous patterns (works even in
      // bypassPermissions). Each answer carries the decision it stands for (the action log).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const decidePreToolUse = async (input: any): Promise<ToolVerdict<object>> => {
        if (typeof input.permission_mode === 'string') observedMode = input.permission_mode
        if (input.hook_event_name !== 'PreToolUse') {
          return verdict({ continue: true })
        }
        const stopped = stoppedVerdict(String(input.tool_name))
        if (stopped) return stopped
        const toolName = String(input.tool_name)
        // The words that say what to do instead come first: the same on every computer.
        const refusal = refusedTool(toolName, input.tool_input)
          ?? (readToolsOnly && !toolName.startsWith('mcp__') && !CLAUDE_TOOLS_OF_SH.includes(toolName) ? NOT_READ_REFUSAL : undefined)
        if (refusal) {
          logInfo('hooks', 'refused a tool this PC\'s AI is not given', { tool: logCode(toolName) })
          return verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: refusal } }, 'guard-denied')
        }
        if (opensCompanySite(String(input.tool_name), input.tool_input, companySite)) {
          logInfo('hooks', 'refused another tool on a site the company registered', { tool: logCode(String(input.tool_name)) })
          return verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: COMPANY_SITE_WORDS.refused } }, 'guard-denied')
        }
        // A read-only turn's sub-agents: only its read-only helper, and only read tools inside it (claude-subagents.ts).
        const subagentRefused = readerTools ? readOnlySubagentRefusal(input, readerTools) : undefined
        if (subagentRefused) {
          logInfo('hooks', 'refused a sub-agent call in a read-only turn', { tool: logCode(String(input.tool_name)) })
          return verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: subagentRefused } }, 'guard-denied')
        }
        // Background subagents outlive the turn, but the SDK closes the hook
        // control channel (CLI stdin) at the first result — their later hook
        // round-trips then fail open, bypassing the dangerous-command gate, and
        // their results never reach the UI. Force every subagent launch to run
        // synchronously instead, here and never isolated (claude-subagents.ts
        // `subagentLaunchInput`). (Bash's own run_in_background is unaffected.)
        if (CLAUDE_SUBAGENT_TOOLS.includes(String(input.tool_name))) {
          // At most SUBAGENTS_AT_ONCE at once in this consultation (claude-subagents.ts `subagentSlots`); taken here,
          // with no await before it, so launches asked together are counted one by one.
          if (!subagents.take(input.tool_use_id)) {
            logInfo('hooks', 'refused a sub-agent launch: the most at once are running')
            return verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: SUBAGENT_CAP_REFUSAL } }, 'guard-denied')
          }
          return verdict({
            continue: true,
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'allow',
              updatedInput: subagentLaunchInput(input.tool_input),
            },
          }, 'auto-allowed')
        }
        const toolCwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : workingDirectory
        // 「AI の囲い」 enforce: the file tools run outside the OS sandbox and the CLI's Read(...) rules
        // match the spelling only — a secret place reached through another case, a link, `..` or a
        // search root is refused here, where the path really lands (audit #6, agent-sandbox.md).
        if (enforced && sandbox && deniedFileToolPlace(sandbox.resolved, String(input.tool_name), input.tool_input, { home: sandbox.home, cwd: toolCwd, realPath: osRealPath })) {
          logInfo('hooks', 'blocked a file tool in a place the company sandbox keeps unread', { tool: logCode(String(input.tool_name)) })
          return verdict({
            continue: true,
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: BLOCKED_READ_MESSAGE },
          }, 'guard-denied', 'denied-read')
        }
        // Read-only folders (per-folder write rules): refuse before the tool
        // runs, with a reason the model relays to the member instead of
        // retrying. Unknown access never blocks (the server still checks).
        let guarded = decideToolWrite(writeGuard, String(input.tool_name), input.tool_input, toolCwd)
        if (!guarded.deny) guarded = await decideReservedWrite(writeGuard, String(input.tool_name), input.tool_input, toolCwd)
        if (guarded.deny) {
          logInfo('hooks', 'blocked a write to a read-only folder', { tool: logCode(String(input.tool_name)) })
          return verdict({
            continue: true,
            hookSpecificOutput: {
              hookEventName: 'PreToolUse',
              permissionDecision: 'deny',
              permissionDecisionReason: guarded.message,
            },
          }, 'guard-denied', guarded.code)
        }
        // Private content → public places (private-read-guard.ts): once this
        // conversation has read a private folder, the member confirms every
        // write to a public place and every send-out — in every permission
        // mode, so the question is asked here and not left to canUseTool.
        // 許可 covers that kind (write / send) for the rest of the conversation.
        let confirmedPrivate = false
        if (privateReads) {
          noteToolInput(privateReads.context, privateReads.state, String(input.tool_name), input.tool_input, toolCwd)
          const decision = decidePrivateWrite(privateReads.context, privateReads.state, String(input.tool_name), input.tool_input, toolCwd)
          if (decision.ask) {
            const answer = config.requestToolApproval
              ? await config.requestToolApproval(String(input.tool_name), input.tool_input ?? {}, input.tool_use_id || crypto.randomUUID(), appSessionId, [privateConfirmMessage(decision), namedValues(String(input.tool_name), input.tool_input)].filter(Boolean).join('\n'))
              : { approved: false }
            if (!answer.approved) {
              logInfo('hooks', 'member declined a write after private reads', { tool: logCode(String(input.tool_name)) })
              return verdict({
                continue: true,
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: `${decision.message}ユーザーが許可しなかったため実行していません。別の方法で同じ操作をせず、ユーザーに確認してください。`,
                },
              }, config.requestToolApproval ? 'member-denied' : 'guard-denied', 'private-read')
            }
            recordPrivateConsent(privateReads.state, decision.kind)
            confirmedPrivate = true
          }
        }
        // A `.personal` file (never synced): its current version is kept before the AI changes it, or the call is refused.
        // Asked right before the call is let through (after the member's answer to any question: they may have saved meanwhile).
        const keepFirst = async (): Promise<ToolVerdict<object> | null> => {
          const kept = await keepBeforePersonalWrite(writeGuard, String(input.tool_name), input.tool_input, toolCwd)
          if (!kept.deny) return null
          logInfo('hooks', 'refused a write whose current version could not be kept', { tool: logCode(String(input.tool_name)) })
          return verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: kept.message } }, 'guard-denied', kept.code)
        }
        if (input.tool_name === 'Bash') {
          const cmd = String(input.tool_input?.command || '')
          for (const pattern of DANGEROUS_PATTERNS) {
            if (pattern.test(cmd)) {
              logInfo('hooks', 'dangerous command pattern detected')

              // If UI approval is available, ask the user
              if (config.requestToolApproval) {
                const toolUseId = input.tool_use_id || crypto.randomUUID()
                // Claude's own one-line description rides along for the banner only (display, not what is approved).
                const description = typeof input.tool_input?.description === 'string' ? input.tool_input.description : undefined
                const result = await config.requestToolApproval(
                  input.tool_name,
                  { command: cmd, ...(description ? { description } : {}) },
                  toolUseId,
                  appSessionId,
                )
                if (result.approved) {
                  logInfo('hooks', 'member approved a dangerous command')
                  // Stopped while the member was deciding.
                  const stoppedMeanwhile = stoppedVerdict(input.tool_name)
                  if (stoppedMeanwhile) return stoppedMeanwhile
                  const notKept = await keepFirst()
                  if (notKept) return notKept
                  return verdict({
                    continue: true,
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse',
                      permissionDecision: 'allow',
                    },
                  }, 'member-allowed', 'dangerous-command')
                }
              }

              // Auto-deny if no UI approval available or user denied
              logInfo('hooks', 'blocked a dangerous command')
              return verdict({
                continue: true,
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: 'Blocked: dangerous pattern detected',
                },
              }, config.requestToolApproval ? 'member-denied' : 'guard-denied', 'dangerous-command')
            }
          }
        }
        const notKept = await keepFirst()
        if (notKept) return notKept
        // The member just confirmed this very call: do not ask twice.
        if (confirmedPrivate) {
          const stoppedMeanwhile = stoppedVerdict(String(input.tool_name))
          if (stoppedMeanwhile) return stoppedMeanwhile
          return verdict({ continue: true, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: input.tool_input ?? {} } }, 'member-allowed', 'private-read')
        }
        // No decision: leave it to the permission mode. Returning 'allow' here
        // skipped both the auto-mode classifier and the 'default' approval
        // prompt for every tool.
        return verdict({ continue: true }, 'policy-default')
      }
      // The one place the PreToolUse decision is recorded.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const preToolUseHook = async (given: any) => {
        const input = hookAsToolReads(given)
        const decided = await decidePreToolUse(input)
        recordPreToolUse(toolEvents, input, decided)
        return decided.result
      }
      // PostToolUse: what a Grep / shell command printed can be private content.
      // With the action log, also how each call ended (PostToolUseFailure;
      // PermissionDenied = the permission mode refused, when the CLI says so).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const postToolUseHook = async (given: any) => {
        const input = hookAsToolReads(given)
        if (privateReads && input.hook_event_name === 'PostToolUse') {
          noteToolResult(privateReads.context, privateReads.state, String(input.tool_name), input.tool_response)
        }
        recordToolEnd(toolEvents, input)
        // A `.personal` file the AI just wrote: that version is its own (not kept again before its next write).
        if (input.hook_event_name === 'PostToolUse') notePersonalWrite(writeGuard, String(input.tool_name), input.tool_input, typeof input.cwd === 'string' && input.cwd ? input.cwd : workingDirectory)
        // A command the sandbox refused: the AI relays the company's sentence instead of retrying.
        if (enforced && sandbox && input.hook_event_name === 'PostToolUseFailure') {
          const read = sandboxConcern(sandbox.resolved, String(input.tool_name), input.tool_input, sandbox.home) === 'read'
          const violation = parseSandboxViolation(input.error)
          const context = sandboxRefusalContext(violation, read) ?? skillWriteRefusalContext(String(input.tool_name), input.error, violation, writeGuard && { root: writeGuard.root, cwd: typeof input.cwd === 'string' && input.cwd ? input.cwd : workingDirectory, realPath: realPathOf })
          if (context) return { continue: true, hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: context } }
        }
        return { continue: true }
      }

      // canUseTool: UI approval dialog. In 'auto' the classifier denies risky
      // calls outright (no prompt); calls reach canUseTool when the CLI falls
      // back to asking — auto unavailable (it starts in 'default') or the
      // classifier's denial limit — so 'auto' needs it as much as 'default'.
      // AskUserQuestion (choice prompts) always comes here, in every mode —
      // bypassPermissions too — so canUseTool is installed whenever the turn
      // can show a choice card; in bypassPermissions nothing else reaches it
      // except an explicit `ask` rule, which stays refused as before.
      const approvals = permissionMode !== 'bypassPermissions' && !!config.requestToolApproval
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const decideCanUseTool = async (toolName: string, toolInput: Record<string, unknown>, options: any): Promise<ToolVerdict<object>> => {
        const stopped = stopReason(toolName)
        if (stopped) return verdict({ behavior: 'deny' as const, message: stopped }, 'stopped')
        if (toolName === CLAUDE_CHOICE_TOOL) {
          const answer = await answerAskUserQuestion(askUser, toolInput, options?.toolUseID, options?.signal)
          return verdict(answer, answer.behavior === 'allow' ? 'member-allowed' : 'member-denied')
        }
        if (!approvals) return verdict({ behavior: 'deny' as const, message: 'この操作は確認が必要なため実行していません。' }, 'guard-denied', 'needs-approval')
        // Read-only tools: auto-allow. Every allow echoes updatedInput: older CLIs
        // (e.g. 2.0.x, the ones that also lack auto) reject an allow without it.
        // Web research changes nothing in the company; after private reads the
        // PreToolUse hook has already asked the member (private-read-guard.ts).
        const readOnlyTools = ['Read', 'ListDirectory', 'Glob', 'Grep', 'View']
        if (readOnlyTools.includes(toolName) || (references && Object.keys(referenceSchemas).some(name => toolName === `mcp__acb_consultations__${name}`)) || (companyFiles && COMPANY_FILE_TOOL_NAMES.some(name => toolName === companyFileToolId(name))) || (review && toolName === REVIEW_TOOL_ID) || (appCommands && appCommands.tools.some(t => t.id === toolName)) || (webResearch && toolName === WEB_RESEARCH_TOOL_ID) || (browserRequest && toolName === BROWSER_REQUEST_TOOL_ID) || (browserInspect && toolName === BROWSER_INSPECT_TOOL_ID) || (browserInspect?.write && toolName === BROWSER_WRITE_TOOL_ID) || (browserInspect?.browse && toolName === BROWSER_BROWSE_TOOL_ID) || (browserInspect?.work && toolName === BROWSER_WORK_TOOL_ID) || (browserInspect?.draft && toolName === BROWSER_SKILL_DRAFT_TOOL_ID) || (browserSiteAsk && toolName === BROWSER_SITE_ASK_TOOL_ID) || (secondOpinion && secondOpinion.tools.some(t => t.id === toolName))) {
          return verdict({ behavior: 'allow' as const, updatedInput: toolInput }, 'auto-allowed')
        }
        // Request approval from UI
        const result = await config.requestToolApproval!(
          toolName,
          toolInput,
          options.toolUseID || crypto.randomUUID(),
          appSessionId,
          namedValues(toolName, toolInput) || undefined,
        )
        if (result.approved) {
          const stoppedMeanwhile = stopReason(toolName)
          if (stoppedMeanwhile) return verdict({ behavior: 'deny' as const, message: stoppedMeanwhile }, 'stopped')
          // The member may have saved a `.personal` file while deciding: kept again right before it runs.
          const kept = await keepBeforePersonalWrite(writeGuard, toolName, toolInput, workingDirectory)
          if (kept.deny) return verdict({ behavior: 'deny' as const, message: kept.message }, 'guard-denied', kept.code)
          return verdict({ behavior: 'allow' as const, updatedInput: toolInput }, 'member-allowed')
        }
        return verdict({
          behavior: 'deny' as const,
          message: 'ユーザーにより拒否されました',
        }, 'member-denied')
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const canUseToolFn: any = unattended
        // Unattended: what allowedTools does not list is refused, never asked (nobody is there).
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ? async (toolName: string, toolInput: Record<string, unknown>, options: any) => {
            const decided = verdict({ behavior: 'deny' as const, message: UNATTENDED_REFUSAL }, 'guard-denied')
            recordCanUseTool(toolEvents, toolName, toolInput, options?.toolUseID, decided)
            return decided.result
          }
        : approvals || askUser
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ? async (toolName: string, given: Record<string, unknown>, options: any) => {
            const toolInput = inputAsToolReads(toolName, given)
            const decided = await decideCanUseTool(toolName, toolInput, options)
            recordCanUseTool(toolEvents, toolName, toolInput, options?.toolUseID, decided)
            return decided.result
          }
        : undefined

      if (existingCliSessionId) {
        logInfo('chat-server', 'resuming Claude CLI session', { cliSession: logId(existingCliSessionId), appSession: logId(appSessionId) })
      }

      const resolvedModel = claudeCliModel(modelId)
      const resolvedEffort = claudeCliEffort(resolvedModel, effort as AgentEffort | undefined)
      // 「とまりが覚え直すまでの長さ」 (とまり's session only): Claude Code's `autoCompactWindow`, within the model's window.
      const compactionWindow = compaction ? compactionTokens('claude-code', compaction.length, claudeContextTokens(resolvedModel)) : undefined

      const createNative = (mode: PermissionMode, sandboxed = !!enforced) => {
        // The turn's own stop, whoever asked for it (chat-turns.ts): what the SDK hands to the spawn below comes late on Windows.
        let turnStopped: AbortSignal | undefined
        // One MCP server instance per query: a fallback re-run must not reuse the first one.
        const referenceServer = references ? createSdkMcpServer({ name: 'acb_consultations', alwaysLoad: true, tools: (Object.keys(referenceSchemas) as ReferenceToolName[]).map(name => tool(name, referenceDescriptions[name], referenceSchemas[name].shape, async args => ({ content: [{ type: 'text' as const, text: await references.execute(name, args) }] }))) }) : undefined
        // App-provided (not the company repository's .mcp.json, which is protected config).
        const companyFilesServer = companyFiles ? createSdkMcpServer({ name: COMPANY_FILES_SERVER, alwaysLoad: true, tools: COMPANY_FILE_TOOL_NAMES.map(name => tool(name, companyFileDescriptions[name], companyFileSchemas[name].shape, async args => ({ content: [{ type: 'text' as const, text: await companyFiles.execute(name, args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } })) }) : undefined
        const reviewServer = review ? createSdkMcpServer({ name: REVIEW_SERVER, alwaysLoad: true, tools: [tool(REVIEW_TOOL, reviewDescription, reviewSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await review.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } })] }) : undefined
        // The app's commands handed to the AI (app-commands/tools.ts): view / local only, never asked.
        const appCommandsServer = appCommands ? createSdkMcpServer({ name: APP_COMMANDS_SERVER, alwaysLoad: true, tools: appCommands.tools.map(t => tool(t.name, t.description, t.schema.shape, async args => ({ content: [{ type: 'text' as const, text: await appCommands.execute(t.name, args) }] }), { annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false } })) }) : undefined
        // The company map's typed tools (records/tools.ts): the server records them as the AI's.
        // Always loaded except the on-demand ones, which the server's instructions name for ToolSearch.
        const recordsServer = records ? createSdkMcpServer({ name: RECORDS_SERVER, instructions: recordsToolSearchInstructions(records.specs), tools: records.specs.map(s => tool(s.name, s.description, s.schema.shape, async args => ({ content: [{ type: 'text' as const, text: await records.execute(s.name, args) }] }), { annotations: { readOnlyHint: s.readOnly, destructiveHint: false, openWorldHint: false }, alwaysLoad: !s.onDemand })) }) : undefined
        // 「Web で調べる」: a separate reader reads the web (web-research/tools.ts).
        const webResearchServer = webResearch ? createSdkMcpServer({ name: WEB_RESEARCH_SERVER, alwaysLoad: true, tools: [tool(WEB_RESEARCH_TOOL, webResearchDescription, webResearchSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await webResearch.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } })] }) : undefined
        // 「ブラウザ操作」's request (browser-request/tools.ts): makes a plan and its card; it never sends.
        // Its inspection (browser-request/inspect-tool.ts, generalization PR 5b): reads only; the AI gets marks, never values.
        const browserTools = [
          ...(browserRequest ? [tool(BROWSER_REQUEST_TOOL, browserRequest.description, browserRequestSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserRequest.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } })] : []),
          ...(browserInspect ? [tool(BROWSER_INSPECT_TOOL, browserInspect.description, browserInspectSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserInspect.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } })] : []),
          // Its write proposal (generalization PR 5c): a card only; the member confirms the values and presses ［任せる］.
          ...(browserInspect?.write ? [tool(BROWSER_WRITE_TOOL, browserInspect.write.description, browserWriteSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserInspect.write!.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } })] : []),
          // Its read task on a registered domain (redesign step ④): the operator reads in the member's window; fixed words back.
          ...(browserInspect?.browse ? [tool(BROWSER_BROWSE_TOOL, browserInspect.browse.description, browserBrowseSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserInspect.browse!.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } })] : []),
          // A write task (step ⑤b): writes only within a Skill's approved frames or a plan the member approves on the card.
          ...(browserInspect?.work ? [tool(BROWSER_WORK_TOOL, browserInspect.work.description, browserWorkSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserInspect.work!.execute(args) }] }), { annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } })] : []),
          // The member's own Skill draft from their own recordings: read it, write its SKILL.md, narrow its browser.yaml.
          ...(browserInspect?.draft ? [tool(BROWSER_SKILL_DRAFT_TOOL, browserInspect.draft.description, browserSkillDraftSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserInspect.draft!.execute(args) }] }), { annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } })] : []),
          // Asking for a site not registered yet: a card only, the person presses it.
          ...(browserSiteAsk ? [tool(BROWSER_SITE_ASK_TOOL, browserSiteAsk.description, browserSiteAskSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await browserSiteAsk.execute(args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } })] : []),
        ]
        const browserRequestServer = browserTools.length > 0 ? createSdkMcpServer({ name: BROWSER_REQUEST_SERVER, alwaysLoad: true, tools: browserTools }) : undefined
        // 「もう一方の AI に聞く」 (second-opinion.ts): only the agents the member named this turn.
        const secondOpinionServer = secondOpinion ? createSdkMcpServer({ name: SECOND_OPINION_SERVER, alwaysLoad: true, tools: secondOpinion.tools.map(t => tool(t.name, t.description, secondOpinionSchema.shape, async args => ({ content: [{ type: 'text' as const, text: await secondOpinion.execute(t.name, args) }] }), { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true } })) }) : undefined
        const mcpServers = {
          ...(referenceServer ? { acb_consultations: referenceServer } : {}),
          ...(companyFilesServer ? { [COMPANY_FILES_SERVER]: companyFilesServer } : {}),
          ...(reviewServer ? { [REVIEW_SERVER]: reviewServer } : {}),
          ...(appCommandsServer ? { [APP_COMMANDS_SERVER]: appCommandsServer } : {}),
          ...(recordsServer ? { [RECORDS_SERVER]: recordsServer } : {}),
          ...(webResearchServer ? { [WEB_RESEARCH_SERVER]: webResearchServer } : {}),
          ...(browserRequestServer ? { [BROWSER_REQUEST_SERVER]: browserRequestServer } : {}),
          ...(secondOpinionServer ? { [SECOND_OPINION_SERVER]: secondOpinionServer } : {}),
        }
        const allowedTools = [
          ...(referenceServer ? Object.keys(referenceSchemas).map(name => `mcp__acb_consultations__${name}`) : []),
          ...(companyFilesServer ? COMPANY_FILE_TOOL_NAMES.map(companyFileToolId) : []),
          ...(reviewServer ? [REVIEW_TOOL_ID] : []),
          ...(appCommandsServer && appCommands ? appCommands.tools.map(t => t.id) : []),
          // Never asked: the type's `who` and the server decide (records.md); an action needing prior approval is none of today's.
          ...(records ? records.specs.map(s => recordToolId(s.name)) : []),
          ...(webResearchServer ? [WEB_RESEARCH_TOOL_ID] : []),
          ...(browserRequest ? [BROWSER_REQUEST_TOOL_ID] : []),
          ...(browserInspect ? [BROWSER_INSPECT_TOOL_ID] : []),
          ...(browserInspect?.write ? [BROWSER_WRITE_TOOL_ID] : []),
          ...(browserInspect?.browse ? [BROWSER_BROWSE_TOOL_ID] : []),
          ...(browserInspect?.work ? [BROWSER_WORK_TOOL_ID] : []),
          ...(browserInspect?.draft ? [BROWSER_SKILL_DRAFT_TOOL_ID] : []),
          ...(browserSiteAsk ? [BROWSER_SITE_ASK_TOOL_ID] : []),
          ...(secondOpinionServer && secondOpinion ? secondOpinion.tools.map(t => t.id) : []),
        ]
        const state = { missingSession: false, autoRejected: false, sandboxUnavailable: false }
        // Steering + prompt suggestions (steering.ts): watch the query the
        // provider runs. A suggestion arrives after the turn's result, once
        // the UI stream has already closed, so it goes out through
        // onPromptSuggestion (the chat server hands it to the renderer).
        const onQueryCreated = steering || onPromptSuggestion ? (query: object) => {
          const steer = steering ? createClaudeSteer(query as Parameters<typeof createClaudeSteer>[0]) : undefined
          if (steer) steering!.attach(steer.target)
          let answered = false
          tapQuery(query, message => {
            steer?.observe(message)
            if ((message as { type?: string }).type === 'result') answered = true
          }, () => {
            if (steer) { steer.close(); steering!.detach(steer.target) }
            // No suggestion came (suppressed, or the drain timed out). A query
            // that never answered (e.g. the auto-mode re-run) says nothing.
            if (answered) onPromptSuggestion?.(null)
          })
        } : undefined
        // Claude Code's own system prompt for a consultation (never an unattended step): chat-and-agents.md "What ACB tells the AI".
        const withPreset = !!standingInstructions && !unattended
        const readOnly = ownTools === 'read'
        const filesOnly = ownTools === 'files'
        // A business plugin step's consultation (chat-server.ts): the app's MCP servers only, so a site is reached through
        // ACB's browser operation or not at all — never a browser tool the member installed (trial 12/23, hole 18).
        const appServersOnly = !!appMcpOnly && !unattended
        const ownDenied = readOnly ? CLAUDE_READ_ONLY_DENIED.filter(name => !readerTools || !CLAUDE_SUBAGENT_TOOLS.includes(name)) : filesOnly ? CLAUDE_FILES_ONLY_DENIED : []
        // `--add-dir` folders: an unattended step's read places only; an ordinary consultation's department folders, whose
        // Skills (and commands, subagents) Claude Code then lists (plugins.md "Department Skills in a consultation"); a
        // read-only conversation (とまり) none.
        const addedFolders = unattended ? [...(unattended.readDirs ?? [])] : readOnly || filesOnly ? [] : [...(skillFolders ?? [])]
        // An added folder's CLAUDE.md / rules load only with this variable: never from the member's shell (the company's
        // instructions reach the AI through the app, chat-and-agents.md "What ACB tells the AI").
        const { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: _addedInstructions, ...shellEnv } = withoutBrokerEnv(config.getShellEnv())
        void _addedInstructions
        const native = createModel(resolvedModel, {
          pathToClaudeCodeExecutable: claudePath,
          permissionMode: mode,
          cwd: workingDirectory,
          // CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: without it the CLI stops
          // suggesting once the plan is near its usage limit
          // (status `allowed_warning`), which heavy members hit most days.
          // The key broker's variables for this consultation (turnEnv) replace any of the same names.
          env: {
            ...shellEnv,
            ...turnEnv,
            ...(onPromptSuggestion ? { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'true' } : {}),
            // No auto memory: the CLI's own notes would sit outside the company folder, where a private folder's
            // talk could stay behind (chat-and-agents.md "What ACB tells the AI").
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
          },
          // Claude Code's own system prompt, with the conversation's standing instructions after it
          // (chat-and-agents.md "What ACB tells the AI"). Without `systemPrompt` the SDK sends an empty one
          // (measured 2026-11-26: 136 characters). `snapshot: false`: rendered fresh every request, so a company's
          // change (a feature, the sandbox, a delivered instruction) reaches a conversation already going.
          // An unattended step stays without it (no member settings, its own fixed first message: ai-turns.md).
          ...(withPreset ? { systemPrompt: { type: 'preset' as const, preset: 'claude_code' as const, append: readToolsOnly && !readOnly && !filesOnly ? `${standingInstructions}\n\n${WITHOUT_BASH}` : standingInstructions, snapshot: false } } : {}),
          // Unattended: none of the member's own settings, MCP servers, hooks or plugins (like the hand-off agent).
          settingSources: unattended ? [] : ['user', 'project'],
          ...(readToolsOnly ? { tools: [...CLAUDE_TOOLS_OF_SH] } : {}),
          ...(unattended ? { strictMcpConfig: true, tools: [...unattended.builtinTools] } : {}),
          // Only its own read tools (とまり): an allowlist, and no MCP server but the app's (the member's connectors,
          // `.mcp.json`, a plugin's — strictMcpConfig), the member's settings and CLAUDE.md still loaded.
          ...(readOnly && !unattended ? { strictMcpConfig: true, tools: [...CLAUDE_READ_ONLY_TOOLS, ...(readerTools ? CLAUDE_SUBAGENT_TOOLS : [])] } : {}),
          // …and its read-only helper, the one sub-agent type the hook lets it start.
          ...(readerTools ? { agents: { [READER_SUBAGENT]: claudeReaderAgent(readerTools) } } : {}),
          // Its own read and file-writing tools only (a finishing held to its folder): the same, with Write / Edit.
          ...(filesOnly && !unattended ? { strictMcpConfig: true, tools: [...CLAUDE_FILES_ONLY_TOOLS] } : {}),
          // A step's consultation keeps its own tools but no MCP server except the app's (the member's connectors,
          // `.mcp.json`, a plugin's): a browser tool of theirs would open a site outside ACB's guards.
          ...(appServersOnly ? { strictMcpConfig: true } : {}),
          // A set watch's pinned Skill copy lives outside the company folder: its reads are allowed there (the write guard's
          // `readOutside` still checks each one, links followed).
          ...(addedFolders.length > 0 ? { additionalDirectories: addedFolders } : {}),
          // With the app's web research, the CLI's own web tools are off for the
          // whole session, subagents included (a deny beats any allow, in every
          // permission mode; WebFetch / WebSearch also bypass the sandbox's
          // network allowlist, so this is the only reliable switch). Not
          // `disallowedTools`: the provider ignores it whenever allowedTools is set.
          // Under the company sandbox the same flag settings also deny reading its secret places
          // (the sandbox covers only Bash; the Read tool needs these rules).
          // With Claude Code's own system prompt (below), its Git workflow and the repository's status are left out
          // (`includeGitInstructions: false`, measured 2026-11-27: the branch, recent commits and the commit / PR
          // attribution rules otherwise open the first message): the app's sync owns Git, never the AI.
          // 「とまりが覚え直すまでの長さ」: the flag settings beat the member's and the project's `autoCompactWindow` and
          // `autoCompactEnabled` (measured 2026-11-30); an env `CLAUDE_CODE_AUTO_COMPACT_WINDOW` / `DISABLE_AUTO_COMPACT` or a
          // managed setting still wins, which the read-back reports (watchClaudeCompaction). Top level, not `modelSettings`:
          // CLI 2.1.250 ignores the per-model key.
          // 「考えたこと」 with words in it (`showThinkingSummaries`): left to the default, newer models send their thinking
          // `omitted` — an empty block — and every reply showed empty folds (measured 2026-12-17, CLI 2.1.347, Opus 5.5). A
          // setting, not the SDK's `thinking: { display: 'summarized' }`: that becomes `--thinking-display`, which a CLI
          // before 2.1.94 refuses at start (「unknown option」, measured on 2.1.76), where an unknown setting is ignored.
          // Not in an unattended step: nobody reads it there, and the screen drops an empty one.
          settings: {
            permissions: { deny: [...new Set([
              ...CLAUDE_NEVER_GIVEN_TOOLS,
              ...(webResearch ? CLAUDE_BUILTIN_WEB_TOOLS : []),
              // Held to the app's MCP servers: the CLI's own browser integrations too.
              ...(appServersOnly ? CLAUDE_OWN_BROWSER_SERVERS : []),
              // Only its own read tools (とまり): the rest denied too, a second layer under the allowlist.
              ...ownDenied,
              ...(sandboxed && enforced ? enforced.permissionsDeny : []),
              // Unattended: shell, web and file writes denied too, unless the step declares them.
              ...(unattended ? CLAUDE_UNATTENDED_DENIED_TOOLS.filter(name => !unattended.builtinTools.includes(name)) : []),
            ])] },
            ...(withPreset ? { includeGitInstructions: false } : {}),
            ...(compactionWindow ? { autoCompactWindow: compactionWindow, autoCompactEnabled: true } : {}),
            ...(unattended ? {} : { showThinkingSummaries: true }),
            // A Skill's or a slash command's own `!` lines are not run as it opens (the AI reads that they were not): what they
            // do goes through the AI's tools. In this layer, so no settings file of the company or the member turns it back on.
            disableSkillShellExecution: true,
          },
          // The company sandbox (agent-sandbox.md): --settings layer, so the company
          // repository's .claude/settings.json cannot loosen it (strictAllowlist,
          // allowUnsandboxedCommands: false). failIfUnavailable: a CLI that cannot
          // start it stops, and the app follows the company's onUnavailable.
          ...(sandboxed && enforced ? { sandbox: enforced.sandbox } : {}),
          streamingInput: 'always',
          // The provider keeps only the head of a tool result past this (default 10,000), so a failed command's last
          // line — where a traceback or a relay's marker sits — was gone before the app's own limits, which keep the end
          // too (ui-stream-limits.ts). The CLI shows the AI up to 30,000 characters of a command's output by default.
          // Not higher: the AI SDK holds every result of a turn until it ends.
          maxToolResultSize: CLAUDE_TOOL_RESULT_CHARS,
          // One-line progress for running subagents (task_progress.summary),
          // shown in the subagent row; see shared/agent-progress.ts.
          ...(onEvent ? { agentProgressSummaries: true } : {}),
          // Both observers watch the same Query: usage/progress events, and
          // steering + prompt suggestions (each wraps the iterator the provider reads);
          // the action log closes this query's open calls when it ends; the sub-agent slots free a launch at its
          // result and this turn's launches when the query ends.
          onQueryCreated: (query: unknown) => {
            tapQuery(query as object, message => { for (const id of toolResultIds(message)) subagents.release(id) }, () => subagents.end())
            if (compaction && compactionWindow) watchClaudeCompaction(query, compactionWindow, compaction)
            if (onEvent) tapSdkMessages(query, message => {
              const event = claudeAgentEvent(message)
              if (event) onEvent(event)
            })
            onQueryCreated?.(query as object)
            // Refusals by permission rules run no hook: read them from the messages.
            if (toolEvents) tapQuery(query as object, createDeniedCallWatcher(toolEvents), () => toolEvents.close())
          },
          // Off unless the renderer can show it; the member's own
          // `promptSuggestionEnabled: false` (user settings) still wins in the CLI.
          ...(onPromptSuggestion ? { promptSuggestions: true, onPromptSuggestion: (suggestion: string) => onPromptSuggestion(suggestion) } : {}),
          ...(allowedTools.length > 0 ? { mcpServers, allowedTools } : {}),
          ...(existingCliSessionId ? { resume: existingCliSessionId } : {}),
          // Passed straight to the CLI as `--effort` (xhigh needs CLI v2.1.111+).
          ...(resolvedEffort ? { sdkOptions: { effort: resolvedEffort } } : {}),
          // Custom spawn to avoid EBADF in Electron's main process.
          //
          // Problem: Electron's main process has many open FDs from Chromium
          // (GPU, IPC, renderer, crash reporter, etc.) that lack FD_CLOEXEC.
          // These inherited FDs cause posix_spawn to fail with EBADF — both
          // when WE spawn the Claude CLI, and when the Claude CLI itself
          // tries to spawn subprocesses (Bash tool, Glob tool, etc.).
          //
          // Fix (3 layers):
          // 1. Repair FDs 0-2 if invalid (reopen to /dev/null)
          // 2. Set uid to force fork+exec instead of posix_spawn for THIS spawn
          // 3. Spawn via shell wrapper that closes all inherited FDs > 2
          //    before exec'ing claude, so claude starts with a clean FD table
          spawnClaudeCodeProcess: opts => {
            const child = spawnClaudeCodeProcess(opts)
            endOnceStopped(child, turnStopped)
            // The SDK can discard stderr on result errors; inspect only these exact startup failures.
            let pending = ''
            if (existingCliSessionId || mode === 'auto' || sandboxed) child.stderr?.on('data', (chunk: Buffer) => {
              pending += chunk.toString()
              const lines = pending.split('\n'); pending = lines.pop()!.slice(-512)
              if (existingCliSessionId && lines.some(line => line.trim() === `No conversation found with session ID: ${existingCliSessionId}`)) state.missingSession = true
              if (mode === 'auto' && lines.some(line => AUTO_REJECTED.test(line))) state.autoRejected = true
              if (sandboxed && lines.some(line => CLAUDE_SANDBOX_UNAVAILABLE_RE.test(line))) state.sandboxUnavailable = true
            })
            return child
          },
          hooks: {
            PreToolUse: [{ hooks: [preToolUseHook] }],
            PostToolUse: [...(privateReads || toolEvents ? [{ hooks: [postToolUseHook] }] : []), ...subagentEnds],
            PostToolUseFailure: [...(toolEvents || sandboxed ? [{ hooks: [postToolUseHook] }] : []), ...subagentEnds],
            PermissionDenied: [...(toolEvents ? [{ hooks: [postToolUseHook] }] : []), ...subagentEnds],
          },
          ...(canUseToolFn ? { canUseTool: canUseToolFn } : {}),
        })
        const model = wrapLanguageModel({ model: native, middleware: {
          specificationVersion: 'v3',
          wrapStream: ({ doStream, params }) => { turnStopped = params.abortSignal; return doStream() },
        } })
        return { model, state }
      }

      const primary = createNative(permissionMode)
      if (!existingCliSessionId && requestedMode !== 'auto' && !enforced) return wrapLanguageModel({ model: primary.model, middleware: {
        specificationVersion: 'v3',
        // The plain turn too: the provider's synthetic line for a refusal or a refused login never shows as the reply.
        wrapStream: async ({ doStream }) => {
          const result = await doStream()
          return { ...result, stream: result.stream.pipeThrough(withoutRefusalText<StreamPart>()) }
        },
      } })
      // The fallback notice is shown once per conversation, as soon as it applies,
      // outside any open text block.
      const takeNotice = (text: string | undefined) => {
        if (!text || (appSessionId && notifiedConversations.has(appSessionId))) return undefined
        if (appSessionId) notifiedConversations.add(appSessionId)
        return text
      }
      const relay = (stream: ReadableStream<StreamPart>, state: typeof primary.state, pendingNotice: () => string | undefined, oncePerConversation = true) => {
        let shown = false
        const openText = new Set<string>()
        return stream.pipeThrough(new TransformStream<StreamPart, StreamPart>({
          transform(part, controller) {
            if (!shown && openText.size === 0 && part.type !== 'stream-start' && part.type !== 'response-metadata' && part.type !== 'error') {
              const pending = pendingNotice()
              if (pending) {
                shown = true
                const text = oncePerConversation ? takeNotice(pending) : pending
                if (text) for (const extra of noticeParts(text)) controller.enqueue(extra)
              }
            }
            if (part.type === 'text-start') openText.add(part.id)
            else if (part.type === 'text-end') openText.delete(part.id)
            controller.enqueue(part.type === 'error' && state.missingSession && existingCliSessionId ? { type: 'error', error: new MissingAgentSession(existingCliSessionId) } : part)
          },
        })).pipeThrough(withoutRefusalText<StreamPart>())
      }
      const cliNotice = () => PERMISSION_FALLBACK_NOTICE.cli
      const accountNotice = () => (observedMode === 'default' ? PERMISSION_FALLBACK_NOTICE.account : undefined)
      // The company sandbox did not start (failIfUnavailable): the company's
      // onUnavailable decides — stop with a plain sentence, or run this turn without it.
      const sandboxStartFailed = (error: unknown) => primary.state.sandboxUnavailable || CLAUDE_SANDBOX_UNAVAILABLE_RE.test(error instanceof Error ? error.message : String(error ?? ''))
      const sandboxFallback = async (params: Parameters<ReturnType<typeof claudeCode>['doStream']>[0]) => {
        logWarn('agent-sandbox', 'Claude Code could not start the sandbox; following the company setting', { onUnavailable: logCode(sandbox?.onUnavailable) })
        if (sandbox?.onUnavailable !== 'record-only') {
          return { stream: new ReadableStream<StreamPart>({ start(c) { c.enqueue({ type: 'stream-start', warnings: [] }); c.enqueue({ type: 'error', error: new Error(SANDBOX_MESSAGES.startFailedStop) }); c.close() } }) }
        }
        // Without the sandbox from here: the host removes what only an enclosed turn may sit next to first
        // (agent-browser.md "Keeping a login on disk"); if it cannot, the turn ends with its sentence.
        try { await sandbox.beforeUnenclosed?.() } catch (error) {
          return { stream: new ReadableStream<StreamPart>({ start(c) { c.enqueue({ type: 'stream-start', warnings: [] }); c.enqueue({ type: 'error', error: error instanceof Error ? error : new Error(String(error)) }); c.close() } }) }
        }
        const retry = createNative(cliLacksAuto ? 'default' : permissionMode, false)
        const result = await retry.model.doStream(params)
        return { ...result, stream: relay(result.stream, retry.state, () => SANDBOX_MESSAGES.startFailedRecordOnly, false) }
      }
      return wrapLanguageModel({ model: primary.model, middleware: {
        specificationVersion: 'v3',
        wrapStream: async ({ doStream, params }) => {
          if ((requestedMode !== 'auto' || cliLacksAuto) && !enforced) {
            const result = await doStream()
            return { ...result, stream: relay(result.stream, primary.state, cliLacksAuto ? cliNotice : () => undefined) }
          }
          const peeksAuto = requestedMode === 'auto' && !cliLacksAuto
          // A CLI without `auto` rejects the flag before producing anything:
          // peek at the first real part and, on that exact failure, re-run the
          // turn in 'default' (nothing has reached the user yet).
          const fallback = async () => {
            autoUnsupportedClis.add(claudePath)
            logWarn('chat-server', 'the Claude CLI does not support --permission-mode auto; falling back to default')
            const retry = createNative('default')
            const result = await retry.model.doStream(params)
            return { ...result, stream: relay(result.stream, retry.state, cliNotice) }
          }
          let result
          try { result = await doStream() } catch (error) {
            if (peeksAuto && primary.state.autoRejected) return fallback()
            if (enforced && sandboxStartFailed(error)) return sandboxFallback(params)
            throw error
          }
          const reader = result.stream.getReader()
          const head: StreamPart[] = []
          for (;;) {
            const next = await reader.read()
            if (next.done) break
            head.push(next.value)
            if (next.value.type !== 'stream-start') break
          }
          const last = head.at(-1)
          if (last?.type === 'error' && peeksAuto && primary.state.autoRejected) {
            await reader.cancel().catch(() => {})
            return fallback()
          }
          if (last?.type === 'error' && enforced && sandboxStartFailed(last.error)) {
            await reader.cancel().catch(() => {})
            return sandboxFallback(params)
          }
          const replay = new ReadableStream<StreamPart>({
            start(controller) { for (const part of head) controller.enqueue(part) },
            async pull(controller) {
              const next = await reader.read()
              if (next.done) controller.close(); else controller.enqueue(next.value)
            },
            cancel(reason) { return reader.cancel(reason) },
          })
          return { ...result, stream: relay(replay, primary.state, peeksAuto ? accountNotice : cliLacksAuto ? cliNotice : () => undefined) }
        },
      } })
    },
    createTitleModel() {
      return createModel(AGENTS['claude-code'].tasks.title!, {
        pathToClaudeCodeExecutable: config.getClaudeCodeCliPath(),
        env: config.getShellEnv(),
        settingSources: ['user', 'project'],
        // A title is text only: no built-in tool and no MCP server, so this AI turn (which runs without the company
        // sandbox) cannot read a file of this PC (agent-browser.md "Keeping a login on disk").
        tools: [],
        mcpServers: {},
        strictMcpConfig: true,
        spawnClaudeCodeProcess,
      })
    },
    readMetadata(metadata) {
      const value = metadata?.['claude-code'] as { sessionId?: string } | undefined
      return { sessionId: value?.sessionId }
    },
  }
}
