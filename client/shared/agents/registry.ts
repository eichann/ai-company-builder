/**
 * The AI backends the app can run (pure: no Electron, React or SDK imports,
 * so the main process, the renderer and tests all read the same table).
 *
 * One entry per agent: what it is called, which models it offers, which
 * per-feature models the app picks for it (titles, commit messages, voice,
 * hand-off memos), and what it can do (`capabilities`). Every model id the
 * app sends anywhere lives in this file — `tests/agent-registry.test.ts`
 * fails on a model id literal anywhere else under client/electron, src or
 * shared.
 *
 * How each agent is started (connections, one-shot text, hand-off writers)
 * lives next to the connections, in `electron/agents/registry.ts`; that
 * module must provide every factory a capability here claims (also tested).
 */

import type { AuthMode } from '../agent'

/** The member's sign-in choice (`config.authMode`, shared/agent.ts `AuthMode`), and the registry key. */
export type AgentId = AuthMode

/** Display and preference order (settings cards, commit-message fallbacks). `AGENTS` below must have each. */
export const AGENT_IDS: readonly AgentId[] = ['claude-code', 'codex', 'api-key']

export function isAgentId(value: unknown): value is AgentId {
  return typeof value === 'string' && (AGENT_IDS as readonly string[]).includes(value)
}

/** Claude Code effort levels; which ones a model accepts is per model. */
export type AgentEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
export const AGENT_EFFORTS: readonly AgentEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']

export interface AgentModel<Id extends string = string> {
  /** The key the app stores and sends (localStorage `aiModel`, request `modelId`). */
  readonly id: Id
  readonly label: string
  /** Effort levels the selector offers for this model. */
  readonly efforts: readonly AgentEffort[]
  /** `1m`: one-million-token context (requested, or native). */
  readonly context: '1m' | 'standard'
  /** The exact string handed to the CLI's `--model`. */
  readonly cliModel: string
}

/**
 * Which of the agent's own tools a chat turn has (`ownTools` on the request): `all`, or `read` — only its own read and
 * question tools, and no MCP server but the app's — or `files`: `read` and its file-writing tools (no shell, web,
 * subagents or Skills: a turn whose writes are held to a folder, which the shell would slip past; とまり's finishing,
 * orchestrator design 2026-12-04 D-N5). An allowlist, not a list of what is taken away: a tool a newer CLI adds is not
 * given by default. Only an agent with `capabilities.dropsOwnTools` runs a `read` or `files` turn.
 */
export type OwnTools = 'all' | 'read' | 'files'

export interface AgentCapabilities {
  /**
   * A native agent (CLI) that owns its system prompt, tools and session: the
   * app supplies workspace context only and resumes the agent's own session.
   * Without it the app runs the loop (system prompt, file tools, pruning).
   */
  readonly ownsConversation: boolean
  /** Extra instructions reach the running turn (steering.ts). */
  readonly steering: boolean
  /** Next-prompt suggestions after a turn (prompt-suggestion.ts). */
  readonly promptSuggestions: boolean
  /** The AI can ask a choice prompt (choice-prompt.ts). */
  readonly choicePrompts: boolean
  /** Running subagent rows get progress lines (agent-progress.ts). */
  readonly subagentProgress: boolean
  /**
   * The chat turn may split its reading into sub-agents with every guard of the turn inherited (shared/agents/subagents.ts,
   * chat-and-agents.md "Sub-agents"): the AI is told when to use them. Codex has its own (`spawn_agent`), but the app does
   * not see a sub-agent's calls (the emergency stop, the AI action log), so it is turned off there.
   */
  readonly subagents: boolean
  /** Plan usage for the header meter (rate-limits.ts). */
  readonly rateLimits: boolean
  /** Images attached to a message reach the model. */
  readonly imageInput: boolean
  /** It loads `.claude/rules/*.md` by itself; another agent is told where the company's are (client/shared/skill-shelf.ts). */
  readonly ruleFiles: boolean
  /** Read-only company files over MCP (company-files/tools.ts). */
  readonly companyFilesMcp: boolean
  /** The company map's tools over MCP (records/tools.ts): look up records, 「あなたの番」. */
  readonly recordsMcp: boolean
  /**
   * The company map's state-changing tools (run a type's actions, create a
   * task). Claude Code only for now (owner decision 0.3-3: Codex reads and
   * writes text only). The server records them as the AI's (records.md).
   */
  readonly recordActions: boolean
  /** Consultation reference tools (consultations/tools.ts). */
  readonly references: boolean
  /** Writes into read-only / not-downloaded folders are refused up front (write-guard.ts). */
  readonly writeGuard: boolean
  /** Private content → public places asks the member first (private-read-guard.ts). */
  readonly privateReadGuard: boolean
  /** Hand-off memos for session recovery (handoff/). */
  readonly handoff: boolean
  /** Short isolated text jobs: commit messages, voice formatting. */
  readonly oneShotText: boolean
  /**
   * A separate Web reader (web-research.ts): the agent's own CLI with only its
   * web tools, no settings, in an empty folder. The chat then gets the app's
   * `web_research` tool and loses its built-in web tools.
   */
  readonly webReader: boolean
  /**
   * Can be asked for a second opinion by the other agent of a consultation
   * (「もう一方の AI に聞く」, second-opinion.ts): a one-shot of this agent's own
   * CLI with no tools at all — it reads only what the app hands it as data,
   * and cannot write, run commands or reach anything. The asking agent gets
   * the app tool only in a turn whose member message names this agent.
   */
  readonly secondOpinion: boolean
  /**
   * Can be 「ブラウザ操作」's operator (agent-browser.md "The operator and the preview", design memo
   * §33.1): its own CLI started fresh per step with no tools, no MCP, no settings, no session, the
   * material as JSON data, one JSON answer. Only Claude Code (Team login, owner decision 2026-11-21).
   */
  readonly browserOperator: boolean
  /**
   * A chat turn can keep only the agent's own read and question tools and the app's MCP servers (`ownTools: 'read'` on
   * the request, `client/shared/tomari-tools.ts`): file writing, the shell, the web and outside MCP servers are not
   * there at all, not merely refused. とまり runs only on an agent that has it. Claude Code: a `tools` allowlist,
   * `strictMcpConfig` and a deny. Codex and the API key: not built (they refuse such a request).
   */
  readonly dropsOwnTools: boolean
  /**
   * The app can hand the company's AI sandbox (「AI の囲い」, sandbox-policy.ts)
   * to this agent's own sandbox (mode `enforce`). Without it, `enforce` runs as
   * the company's `onUnavailable` says (record only, or no AI).
   */
  readonly sandbox: boolean
  /**
   * Used when the member's own agent cannot write the commit message (or is
   * not signed in). A CLI that may belong to another vendor is never picked
   * on the member's behalf.
   */
  readonly commitMessageFallback: boolean
  /**
   * May write a private folder's commit message (its file names go to this
   * agent). Only the API key, exactly as before private folders had AI messages.
   */
  readonly privateFolderCommitMessages: boolean
  /** The model list comes from the agent at run time (e.g. `model/list`), not from `models`. */
  readonly liveModelCatalog: boolean
  /**
   * 「返事の形：リッチ」 is offered beside the model (reply-style.ts): the turn then says diagrams are welcome, and that a
   * page may be written to the member's 今日のフォルダ (an agent that writes files). The chat draws a reply's diagrams
   * and page cards whatever the agent (chat-ui-and-history.md "Diagrams in a reply", "Page cards in a reply").
   */
  readonly richReplies: boolean
  /**
   * Takes 「とまりが覚え直すまでの長さ」 (context-compaction.ts, とまり design §4-4): the agent's own auto compaction
   * at a given size, within its `contextCompaction` bounds. Only とまり's session asks for it.
   */
  readonly contextCompaction: boolean
}

/** How an agent takes 「とまりが覚え直すまでの長さ」 (`capabilities.contextCompaction`; measured per CLI, context-compaction.ts). */
export interface AgentCompactionBounds {
  /** The smallest value the agent accepts (a smaller one it ignores). */
  readonly minTokens?: number
  /** The share of the model's window the value may reach; the rest is room for the reply. */
  readonly maxShareOfWindow: number
  /** The window assumed while the model's own is not known (Codex before its first token report). */
  readonly assumedWindowTokens?: number
  /**
   * The agent can say whether the value is in force (`CompactionSettingReport` other than `unknown` /
   * `agent-cannot-answer`): the settings' line says 「確かめられません」 up front when it cannot (T14).
   */
  readonly answersInEffect: boolean
}

/** Which model the app uses for each job. `undefined` = the agent's own choice (documented per entry). */
export interface AgentTaskModels {
  /** Chat when the member chose nothing (or the agent has no model choice). */
  readonly chat?: string
  /** Conversation titles. */
  readonly title?: string
  /** Sync's commit message. */
  readonly commitMessage?: string
  /** Voice formatting. */
  readonly voice?: string
  /** 「わたしの書き方に合わせる」's summary of the member's own sent messages (client/shared/writing-style.ts). */
  readonly writingStyle?: string
  /** 「とまりのメモ」 made at fixed times (client/shared/tomari-memo.ts). */
  readonly tomariMemo?: string
  /** Hand-off memos. */
  readonly handoff?: string
  /** The Web reader (`capabilities.webReader`); absent → the agent's catalog default (Codex). */
  readonly webReader?: string
  /** A second opinion asked by the other agent (`capabilities.secondOpinion`); absent → the catalog default (Codex). */
  readonly secondOpinion?: string
  /** 「ブラウザ操作」's operator (`capabilities.browserOperator`). */
  readonly browserOperator?: string
}

export interface AgentDescriptor<ModelId extends string = string> {
  readonly id: AgentId
  /** Short name (chat header, cards, meters): 'Claude', 'Codex', 'API'. */
  readonly shortLabel: string
  /** Full name in settings. */
  readonly label: string
  /**
   * How a member names this agent in a message (「Codex はどう言ってる？」, 「クロードならどう？」),
   * compared case-insensitively: a turn whose member message names it may ask it for a second
   * opinion (second-opinion.ts). Empty = never asked.
   */
  readonly askNames: readonly string[]
  /** Static model list in selector order (empty when `liveModelCatalog`). */
  readonly models: readonly AgentModel<ModelId>[]
  /** For a member with no saved choice (owner's decision, 2026-10-23). */
  readonly defaultModel?: ModelId
  readonly defaultEffort?: AgentEffort
  /** What a member whose account cannot use their model is told to choose (electron/agents/model-unavailable.ts). */
  readonly fallbackModel?: ModelId
  /** The helper jobs' model until the member chooses one (「裏で働くAIのモデル」). */
  readonly defaultHelperModel?: ModelId
  readonly tasks: AgentTaskModels
  readonly capabilities: AgentCapabilities
  /**
   * Key broker services whose standard variables (`ANTHROPIC_API_KEY` /
   * `ANTHROPIC_BASE_URL`, `OPENAI_*`) this agent's own CLI reads for itself:
   * the app never sets those for it — the CLI would leave the member's login
   * for the company's key — only the `ACB_<SERVICE>_*` names
   * (client/shared/broker-env.ts).
   */
  readonly brokerReservedServices: readonly string[]
  /**
   * The oldest CLI the app starts (`<cli> --version`, cli-version.ts): older
   * ones lack what the app relies on (for Codex: permission profiles and the
   * network proxy the sandbox uses). Undefined = no check.
   */
  readonly minCliVersion?: string
  /**
   * The oldest CLI 「ブラウザ操作」's operator starts (`capabilities.browserOperator`; the floor only,
   * design memo §33 1-5): its closed start's flags (`--safe-mode`, …) were checked on that version.
   */
  readonly browserOperatorCli?: {
    readonly min: string
    /**
     * Whether one operator stays for a whole piece of site work and remembers it. **The one switch back** to a new operator
     * per step: false is exactly that. Both go once 20 pieces of work on real sites ended well with it on, 2027-01-31 at the latest.
     */
    readonly stays: boolean
  }
  /** Present exactly when `capabilities.contextCompaction` (agent-registry.test.ts). */
  readonly contextCompaction?: AgentCompactionBounds
}

// ---------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------

// Opus is split into explicit 4.6 / 4.8 / 5 / 5.5 / 5.6 choices that request the
// 1M-context variant ([1m]); Fable 5 and Sonnet 5.6 need no suffix for their 1M
// context; the sonnet/haiku aliases remain. `xhigh` is only accepted on Opus
// 4.7+ (incl. 4.8), Opus 5, Opus 5.5, Opus 5.6, Fable 5 and Sonnet 5.6.
const CLAUDE_MODELS = [
  { id: 'fable-5', label: 'Fable 5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: '1m', cliModel: 'claude-fable-5' },
  { id: 'opus-5-6', label: 'Opus 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: '1m', cliModel: 'claude-opus-5-6[1m]' },
  { id: 'sonnet-5-6', label: 'Sonnet 5.6', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: '1m', cliModel: 'claude-sonnet-5-6' },
  { id: 'opus-5-5', label: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: '1m', cliModel: 'claude-opus-5-5[1m]' },
  { id: 'opus-5', label: 'Opus 5', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: '1m', cliModel: 'claude-opus-5[1m]' },
  { id: 'opus-4-8', label: 'Opus 4.8', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], context: '1m', cliModel: 'claude-opus-4-8[1m]' },
  { id: 'opus-4-6', label: 'Opus 4.6', efforts: ['low', 'medium', 'high', 'max'], context: '1m', cliModel: 'claude-opus-4-6[1m]' },
  { id: 'sonnet', label: 'Sonnet', efforts: ['low', 'medium', 'high', 'max'], context: 'standard', cliModel: 'sonnet' },
  { id: 'haiku', label: 'Haiku', efforts: ['low', 'medium', 'high'], context: 'standard', cliModel: 'haiku' },
] as const satisfies readonly AgentModel[]

export type ClaudeModelId = typeof CLAUDE_MODELS[number]['id']

/**
 * What 「裏で働くAIのモデル」 offers for an agent ([] = no such choice): its models that name an exact version. A bare
 * alias (`sonnet`, `haiku`) is left out — the browser operator's closed start refuses a model named otherwise than it
 * was asked for (shared/browser-operator.ts `operatorInitProblem`).
 */
export function helperModelChoices(agent: AgentDescriptor): readonly AgentModel[] {
  return agent.defaultHelperModel ? agent.models.filter(model => model.cliModel.startsWith('claude-')) : []
}

/** Whether the value is one of Claude Code's helper choices. */
export function isClaudeHelperModel(value: unknown): value is ClaudeModelId {
  return helperModelChoices(CLAUDE_CODE).some(model => model.id === value)
}

/** The helper setting's model key: the stored choice, or the registry default when unset or no longer offered. */
export function normalizeClaudeHelperModel(value: unknown): ClaudeModelId {
  return isClaudeHelperModel(value) ? value : CLAUDE_HELPER_MODEL_KEY
}

/** UI model key → exact CLI `--model` string; anything unknown passes through (an id the CLI knows). */
export function claudeCliModel(modelId?: string): string {
  if (!modelId) return CLAUDE_CODE.tasks.chat!
  return CLAUDE_MODELS.find(m => m.id === modelId)?.cliModel ?? modelId
}

/** The helper jobs' model key until the member chooses one (「裏で働くAIのモデル」, owner request 2026-12-28). */
const CLAUDE_HELPER_MODEL_KEY: ClaudeModelId = 'sonnet-5-6'
/** The CLI alias for the small fast model (titles, `claude -p` one-shots, hand-off memos). */
const CLAUDE_LIGHT_MODEL = 'haiku'
/** The chat default (owner request 2026-12-28): Sonnet needs no 30-day data retention. A member whose account cannot use it reads `fallbackModel`. */
const CLAUDE_CHAT_MODEL = 'claude-sonnet-5-6'
/**
 * The helper jobs' model before the member chooses one (「裏で働くAIのモデル」): the Web reader (owner decision
 * 2026-10-29: a light reader did not dig), a second opinion, the browser operator. An account that cannot use the
 * chosen model retries that job on `fallbackModel` (electron/agents/model-unavailable.ts).
 */
const CLAUDE_HELPER_MODEL = claudeCliModel(CLAUDE_HELPER_MODEL_KEY)

const CLAUDE_CODE: AgentDescriptor<ClaudeModelId> = {
  id: 'claude-code',
  shortLabel: 'Claude',
  label: 'Claude Code',
  askNames: ['Claude', 'クロード'],
  models: CLAUDE_MODELS,
  defaultModel: 'sonnet-5-6',
  fallbackModel: 'opus-5-5',
  defaultHelperModel: CLAUDE_HELPER_MODEL_KEY,
  defaultEffort: 'medium',
  tasks: {
    chat: CLAUDE_CHAT_MODEL,
    title: CLAUDE_LIGHT_MODEL,
    commitMessage: CLAUDE_LIGHT_MODEL,
    voice: CLAUDE_LIGHT_MODEL,
    writingStyle: CLAUDE_LIGHT_MODEL,
    tomariMemo: CLAUDE_LIGHT_MODEL,
    handoff: CLAUDE_LIGHT_MODEL,
    webReader: CLAUDE_HELPER_MODEL,
    // A second opinion is worth the strong model (no tools, one answer).
    secondOpinion: CLAUDE_HELPER_MODEL,
    // The operator chooses among a page's items: the strong model (no tools, one JSON answer per step).
    browserOperator: CLAUDE_HELPER_MODEL,
  },
  // The oldest CLI the operator's closed start with its screen image (`--input-format stream-json`, an image block) was
  // checked on (2.1.329–2.1.332 on the owner's Mac, 2026-11-27; agent-browser.md "The operator sees the screen").
  browserOperatorCli: { min: '2.1.329', stays: true },
  // `autoCompactWindow` (measured 2026-11-30 on CLI 2.1.116–2.1.332): below 100,000 the CLI ignores it; it compacts
  // about 33,000 below the window itself, so the whole window may be asked.
  contextCompaction: { minTokens: 100_000, maxShareOfWindow: 1, answersInEffect: true },
  brokerReservedServices: ['anthropic'],
  capabilities: {
    ownsConversation: true,
    steering: true,
    promptSuggestions: true,
    choicePrompts: true,
    subagentProgress: true,
    subagents: true,
    rateLimits: true,
    imageInput: true,
    ruleFiles: true,
    companyFilesMcp: true,
    recordsMcp: true,
    recordActions: true,
    references: true,
    writeGuard: true,
    privateReadGuard: true,
    handoff: true,
    oneShotText: true,
    webReader: true,
    secondOpinion: true,
    browserOperator: true,
    dropsOwnTools: true,
    // macOS / Linux (sandboxPlatform): Claude Code's own sandbox via the SDK `sandbox` option.
    sandbox: true,
    commitMessageFallback: true,
    privateFolderCommitMessages: false,
    liveModelCatalog: false,
    richReplies: true,
    contextCompaction: true,
  },
}

/**
 * `xhigh` on a CLI model that does not accept it is demoted to `high`, so a
 * stale selection — e.g. one carried over by session resume — doesn't error on
 * the CLI. A substring test on purpose: 'claude-opus-4-5' does not contain
 * 'opus-5', while 'claude-opus-5-5[1m]' and 'claude-opus-5-6[1m]' do — keep it a
 * substring test, not an exact match, or they silently lose xhigh. It also covers ids the
 * member's CLI knows but this table does not.
 */
export function claudeCliEffort(cliModel: string, effort?: AgentEffort): AgentEffort | undefined {
  if (effort === 'xhigh' && !['opus-4-8', 'opus-4-7', 'opus-5', 'fable-5', 'sonnet-5'].some(family => cliModel.includes(family))) return 'high'
  return effort
}

// ---------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------

/** The lightweight model verified for Japanese dictation (voice, commit messages, hand-off memos). */
const CODEX_LIGHT_MODEL = 'gpt-5.6-luna'

const CODEX: AgentDescriptor = {
  id: 'codex',
  shortLabel: 'Codex',
  label: 'Codex',
  askNames: ['Codex', 'コーデックス'],
  // Verified with the app: app-server protocol, permission profiles +
  // features.network_proxy (`codex sandbox`, findings §B.2).
  minCliVersion: '0.153.4',
  // From `model/list` at run time; the model's own default effort applies.
  models: [],
  tasks: {
    // Titles use the conversation's own model (the request's modelId).
    // Voice and commit messages prefer the light model, else the catalog's default.
    commitMessage: CODEX_LIGHT_MODEL,
    voice: CODEX_LIGHT_MODEL,
    writingStyle: CODEX_LIGHT_MODEL,
    tomariMemo: CODEX_LIGHT_MODEL,
    // Required: hand-off memos fail when the account does not have it.
    handoff: CODEX_LIGHT_MODEL,
    // No webReader entry: the Web reader runs on the catalog's default chat
    // model at its default effort (owner decision 2026-10-29: not the light one).
  },
  // `model_auto_compact_token_limit` (measured 2026-11-30 on Codex 0.167.0; 0.153.4 knows it too): compacts at the start of
  // the next turn once the context passed it, so 10% of the window stays for the reply. The window comes with the
  // first token report; before it, the smallest seen (gpt-5.6-luna, 258,400).
  contextCompaction: { maxShareOfWindow: 0.9, assumedWindowTokens: 258_400, answersInEffect: false },
  brokerReservedServices: ['openai'],
  capabilities: {
    ownsConversation: true,
    steering: true,
    promptSuggestions: false,
    choicePrompts: true,
    subagentProgress: false,
    subagents: false,
    rateLimits: true,
    imageInput: true,
    ruleFiles: false,
    companyFilesMcp: true,
    recordsMcp: true,
    recordActions: false,
    references: true,
    writeGuard: false,
    // Per turn, not per call: its own writes pass no hook, so a marked conversation asks before the turn goes on
    // (private-read-guard.ts `decidePrivateTurn`, agents/codex.ts).
    privateReadGuard: true,
    handoff: true,
    oneShotText: true,
    webReader: true,
    // No `tasks.secondOpinion`: the catalog's default chat model at its default effort.
    secondOpinion: true,
    browserOperator: false,
    // Not built yet: a Codex turn cannot go without its own file changes, commands and web search.
    dropsOwnTools: false,
    // macOS: Codex's permission profile + network proxy (codexSandboxConfig), checked per thread.
    sandbox: true,
    commitMessageFallback: false,
    privateFolderCommitMessages: false,
    liveModelCatalog: true,
    richReplies: true,
    contextCompaction: true,
  },
}

// ---------------------------------------------------------------------------
// API key (Anthropic API, the app's own loop)
// ---------------------------------------------------------------------------

const API_KEY: AgentDescriptor = {
  id: 'api-key',
  shortLabel: 'API',
  label: 'APIキー',
  // Never asked by name: the other agent asks Claude Code (its CLI), not the member's API key.
  askNames: [],
  models: [],
  tasks: {
    // Claude Sonnet 4 was retired on 2026-06-15; Sonnet 5.6 needs no 30-day data retention (Opus 5.6 does).
    chat: 'claude-sonnet-5-6',
    title: 'claude-haiku-4-5-20251001',
    // Commit messages moved to the newer Haiku with sync's AI messages; voice keeps 4.5.
    commitMessage: 'claude-haiku-5-5',
    voice: 'claude-haiku-4-5-20251001',
    writingStyle: 'claude-haiku-5-5',
    tomariMemo: 'claude-haiku-5-5',
  },
  brokerReservedServices: [],
  capabilities: {
    ownsConversation: false,
    steering: false,
    promptSuggestions: false,
    choicePrompts: false,
    subagentProgress: false,
    subagents: false,
    rateLimits: false,
    imageInput: true,
    ruleFiles: false,
    companyFilesMcp: false,
    recordsMcp: false,
    recordActions: false,
    references: false,
    writeGuard: true,
    privateReadGuard: false,
    handoff: false,
    oneShotText: true,
    // The app's own loop has no web tools to replace.
    webReader: false,
    secondOpinion: false,
    browserOperator: false,
    // Its loop's file tools (chat-tools.ts) are the app's; a turn without them is not built.
    dropsOwnTools: false,
    sandbox: false,
    commitMessageFallback: true,
    privateFolderCommitMessages: true,
    liveModelCatalog: false,
    richReplies: false,
    contextCompaction: false,
  },
}

/**
 * The app's own small text jobs sent through the company's key (the key broker's relay, the key
 * the admin chose for the service), whatever agent the member uses: text only, never tools.
 */
export const COMPANY_KEY_MODELS = {
  /** Tag suggestions for a task (client/shared/tag-suggest.ts). */
  tagSuggest: 'claude-haiku-5-5',
} as const

export const AGENTS: { readonly [K in AgentId]: K extends 'claude-code' ? AgentDescriptor<ClaudeModelId> : AgentDescriptor } = {
  'claude-code': CLAUDE_CODE,
  codex: CODEX,
  'api-key': API_KEY,
}

/** The descriptor for an id, or undefined for anything else (stored / requested values are untrusted). */
export function agentDescriptor(id: unknown): AgentDescriptor | undefined {
  return isAgentId(id) ? AGENTS[id] : undefined
}

/** The short name shown for an agent ('Claude', 'Codex', 'API'); 'Claude' for anything unknown, as the UI always showed. */
export function agentShortLabel(id: unknown): string {
  return agentDescriptor(id)?.shortLabel ?? AGENTS['claude-code'].shortLabel
}

/** Key broker services this agent's CLI reads the standard variables of (never set for it). */
export function agentBrokerReservedServices(id: unknown): readonly string[] {
  return agentDescriptor(id)?.brokerReservedServices ?? []
}

/**
 * Whether a turn of `agentId` on `modelId` has a one-million-token context (the model's `context`;
 * no model = the agent's chat default). A model the registry does not list (Codex's live catalog,
 * an id passed through) counts as standard: what is sized by it (minutes.md "Long minutes") stays safe.
 */
export function modelHasLargeContext(agentId: unknown, modelId?: string): boolean {
  const agent = agentDescriptor(agentId)
  if (!agent) return false
  const models: readonly AgentModel[] = agent.models
  const model = modelId ? models.find(m => m.id === modelId) : models.find(m => m.cliModel === agent.tasks.chat)
  return model?.context === '1m'
}

/**
 * The context window of a Claude Code CLI model string, in tokens: a listed `1m` model one million, anything else
 * (a standard model, an id passed through) 200,000 — the smaller, so a value sized by it is never past the window.
 */
export function claudeContextTokens(cliModel: string): number {
  return CLAUDE_MODELS.find(m => m.cliModel === cliModel)?.context === '1m' ? 1_000_000 : 200_000
}

/** One capability of an id; false for an unknown id. */
export function agentCan(id: unknown, capability: keyof AgentCapabilities): boolean {
  return agentDescriptor(id)?.capabilities[capability] ?? false
}
