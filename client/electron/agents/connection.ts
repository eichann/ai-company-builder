import type { ReferenceTools } from '../consultations/tools'
import type { CompanyFileTools } from '../company-files/tools'
import type { ReviewTools } from '../review/tools'
import type { AppCommandTools } from '../app-commands/tools'
import type { RecordTools } from '../records/tools'
import type { WebResearchTools } from '../web-research/tools'
import type { BrowserRequestTools } from '../browser-request/tools'
import type { BrowserInspectTools } from '../browser-request/inspect-tool'
import type { BrowserStandInTool } from '../browser-request/pc-first'
import type { BrowserSiteAskTool } from '../browser-request/site-ask-tool'
import type { SecondOpinionTools } from './second-opinion'
import type { AgentInteraction, AgentInteractionResponse } from '../../shared/agent-interaction'
import type { LanguageModel, UIMessage } from 'ai'
import type { WriteGuard } from '../write-guard'
import type { PrivateReadContext, PrivateReadState } from '../private-read-guard'
import type { ChoiceQuestion, ChoiceResult } from '../../shared/choice-prompt'
import type { RateLimitSnapshot } from '../../shared/rate-limits'
import type { AgentProgressEvent } from '../../shared/agent-progress'
import type { AgentToolEvent } from '../../shared/agent-events'
import type { ResolvedSandbox } from '../../shared/agents/sandbox-policy'
import type { AgentSandboxUnavailable } from '../../../shared/core/agent-sandbox'
import type { ToolStopCheck } from '../../shared/agent-stop'
import type { CompanySiteCheck } from '../../shared/company-site-tools'
import type { TurnContextCompaction } from '../../shared/agents/context-compaction'
import type { OwnTools } from '../../shared/agents/registry'

/**
 * The member's AI sandbox for one turn (「AI の囲い」, agent-sandbox.md): the
 * company policy with their override, merged with this computer's facts.
 * `observe` records what `enforce` would refuse; `enforce` asks the agent's
 * own sandbox to refuse it.
 */
export interface TurnSandbox {
  mode: 'observe' | 'enforce'
  resolved: ResolvedSandbox
  /** The member's home folder (for `~/` in commands). */
  home: string
  onUnavailable: AgentSandboxUnavailable
  /**
   * The host's check before this turn goes on without the sandbox after all (`record-only` when the sandbox could
   * not start): it removes what only an enclosed turn may sit next to (a browser login kept on this PC,
   * agent-browser.md "Keeping a login on disk") and rejects, with a plain sentence, when it could not — the turn
   * then never runs. Every agent's unenclosed re-run awaits it first.
   */
  beforeUnenclosed?: () => Promise<void>
}

/**
 * Side information an agent reports while a turn runs (not part of the
 * transcript): plan usage limits for the header meter, and subagent progress
 * lines. `update` merges the agent's payload into the last known snapshot.
 */
export type AgentEvent =
  | { type: 'rate-limits'; update: (previous: RateLimitSnapshot | undefined) => RateLimitSnapshot | undefined }
  | { type: 'agent-progress'; progress: AgentProgressEvent }
import type { TurnSteering } from './steering'

/**
 * Ask the member a choice prompt in this conversation (choice-prompt.ts) and
 * wait for the answer. Resolves `{ cancelled }` on cancel, timeout, a stopped
 * turn, or when the conversation cannot show it. The chat server also records
 * the outcome in the transcript.
 */
export type AskUser = (questions: ChoiceQuestion[], toolCallId: string | undefined, signal: AbortSignal) => Promise<ChoiceResult>

/** The turn a sign-in verdict comes from: where it ran (whose login is read there) and when it began (epoch ms). */
export interface TurnOfSignIn { workingDirectory: string | undefined; startedAt: number }

/** The Vercel model interface remains the streaming boundary; no second agent loop. */
export interface AgentConnection {
  readonly id: string
  readonly ownsConversation: boolean
  isMissingSession?(error: unknown, sessionId: string): boolean
  /**
   * The turn failed because the model provider's safety system refused it (Claude: "API Error: … safeguards flagged this
   * message … anthropic.com/legal/aup"). A refused message stays in the agent's own session, so resuming it is refused
   * again: the chat shows plain words, and a conversation that can start afresh does (`afterSafetyRefusal`).
   */
  isSafetyRefusal?(error: unknown): boolean
  /**
   * After a refused turn: the conversation's own step (a narrowed one's, features/chat/narrowed-turn.ts) and the words the
   * member reads instead of the provider's. Undefined: the chat's general words, nothing else changes.
   */
  afterSafetyRefusal?(appSessionId: string): string | undefined
  /**
   * The turn failed because the provider no longer accepts the agent's sign-in (Claude: a revoked or expired login, an
   * account removed from the company's organisation): the words the member reads where the error shows, and the host is
   * told (the app's status then asks to sign in again). Undefined: not such a failure.
   */
  signInRejected?(error: unknown, turn: TurnOfSignIn): string | undefined
  /** A turn ended well: the sign-in is accepted (a rejection the host remembered from before it began is forgotten). */
  signInAccepted?(turn: TurnOfSignIn): void
  authenticationError(): string | undefined
  /**
   * What the agent reads of the visible conversation this turn, when the conversation decides it (a narrowed one's:
   * features/chat/narrowed-turn.ts); undefined = the chat's usual choice (`agentInputMessages`).
   */
  inputMessages?(messages: UIMessage[], appSessionId: string | undefined): UIMessage[] | undefined
  createChatModel(request: {
    /**
     * What ACB tells the AI for the whole conversation (chat-server.ts): the agent puts it in its own instructions
     * slot — Claude Code after its preset system prompt, Codex in its developer instructions — while this turn's
     * words come as the system message. Absent for an unattended step and agents that do not own the conversation.
     */
    standingInstructions?: string
    workingDirectory?: string
    /**
     * Department folders inside the working folder whose Skills the agent may list (plugins.md "Department Skills in a
     * consultation"; main checked each: a real folder in the company, reached through no link). Only an ordinary
     * consultation's turn carries it; an agent that has no such notion ignores it (today Codex), and an unattended step or
     * a read-only conversation (とまり) never uses it.
     */
    skillFolders?: readonly string[]
    appSessionId?: string
    modelId?: string
    effort?: string
    references?: ReferenceTools
    /** Read-only company files from the server, incl. folders not downloaded (company-files/tools.ts). */
    companyFiles?: CompanyFileTools
    /** 「確認をお願いする」: ask the member to review and stop (review/tools.ts). */
    review?: ReviewTools
    /** The app's commands handed to the AI (app-commands/tools.ts: the middle's tabs of the main window). */
    appCommands?: AppCommandTools
    /** The company map's typed tools for this turn (records/tools.ts), with the turn's record token. */
    records?: RecordTools
    /**
     * 「Web で調べる」 (web-research/tools.ts). Given → the agent offers it as
     * `acb_web` / `web_research` and its own built-in web tools are off.
     */
    webResearch?: WebResearchTools
    /**
     * 「ブラウザ操作」's request (browser-request/tools.ts): given where the company set sites (a call that cannot run yet
     * says why: browser-request/pc-first.ts) or the switch is on, and the agent has `capabilities.browserOperator`. Given → offered as `acb_browser` / `browser_request`.
     */
    browserRequest?: BrowserRequestTools
    /**
     * 「ブラウザ操作」's read-only inspection (browser-request/inspect-tool.ts, generalization PR 5b): the same gates as
     * `browserRequest`. Given → offered as `acb_browser` / `browser_inspect`; it answers marks, never a site's value.
     */
    browserInspect?: BrowserInspectTools
    /** Asking for a site not registered yet (browser-request/site-ask-tool.ts): a card only. Given → `acb_browser` / `browser_site_ask`. */
    browserSiteAsk?: BrowserSiteAskTool
    /**
     * The one browser tool of an agent without `capabilities.browserOperator` (browser-request/pc-first.ts): it opens nothing
     * and tells the AI and the person which AI can. Given → offered as `acb_browser` / `browser_browse`.
     */
    browserStandIn?: BrowserStandInTool
    /**
     * 「もう一方の AI に聞く」 (second-opinion.ts): only in a turn whose member message names the
     * other agent. Given → the agent offers its tools on `acb_second_opinion`.
     */
    secondOpinion?: SecondOpinionTools
    /**
     * `read` (a narrowed turn, client/shared/turn-tools.ts; とまり's): the turn has only the agent's own read and question tools and the
     * app's MCP servers — no file writing, shell, web or outside MCP server. Absent / `all` = everything as today.
     * Only an agent with `capabilities.dropsOwnTools` honours it; any other refuses it rather than run with tools the
     * caller believes are gone.
     */
    ownTools?: OwnTools
    /**
     * A business plugin step's consultation (chat-server.ts): only the app's MCP servers are loaded — none the member
     * configured (their settings, `.mcp.json`, plugins, the provider's connectors) — and none of the agent's own browser
     * integrations, so a site is reached through ACB's browser operation (its guards) or not at all. The agent's own
     * built-in tools stay. An agent that loads no outside MCP server has nothing to drop.
     */
    appMcpOnly?: boolean
    resumeId?: string
    /**
     * A file that marks the project root in a folder without `.git` (Codex: `project_root_markers`,
     * so it reads what lies above a department folder; Claude Code walks up by itself).
     */
    projectRootMarker?: string
    /** Refuse edits to read-only folders before they happen (write-guard.ts). */
    writeGuard?: WriteGuard
    /** What this conversation read from private folders, and where they are (private-read-guard.ts). */
    privateReads?: { context: PrivateReadContext; state: PrivateReadState }
    /** Choice prompts for this turn; absent → the agent is told to ask in plain text. */
    askUser?: AskUser
    /** Usage limits and subagent progress while the turn runs. */
    onEvent?: (event: AgentEvent) => void
    /** Extra instructions while this turn runs (steering.ts); the connection attaches its target. */
    steering?: TurnSteering
    /**
     * The agent's predicted next prompt after this turn (Claude Code's
     * `promptSuggestions`), or null once the turn ended without one.
     */
    onPromptSuggestion?: (suggestion: string | null) => void
    /**
     * What this turn's tool events carry besides what the agent knows
     * (shared/agent-events.ts). The events go to the host's `onToolEvent`.
     */
    toolEventContext?: ToolEventContextInput
    /** The AI sandbox for this turn; absent = off. */
    sandbox?: TurnSandbox
    /**
     * The emergency stop (agent-stop.md), asked live before each tool call:
     * a stopped kind (or the whole AI) → the call is refused and logged
     * `stopped`. Absent = nothing is stopped.
     */
    toolStop?: ToolStopCheck
    /** The sites the company registered, asked live: another tool's call that opens one is refused (shared/company-site-tools.ts). */
    companySite?: CompanySiteCheck
    /**
     * Variables added to this turn's AI process (the key broker's token and
     * relay URLs, client/shared/broker-env.ts); agent-env.ts still filters them.
     */
    turnEnv?: Record<string, string>
    /**
     * 「とまりが覚え直すまでの長さ」 (shared/agents/context-compaction.ts): the agent's own auto compaction at this step's
     * size, re-sent every turn (a resume or a model change starts from it again). Only とまり's session passes it; absent =
     * the agent's own default, as every ordinary consultation. An agent without `capabilities.contextCompaction` ignores it.
     * Never for an unattended step.
     */
    contextCompaction?: TurnContextCompaction
    /**
     * An unattended step of 「AI の番」 (ai-turns.md): only the given record tools and the
     * declared built-in tools; the member's own settings, MCP servers, hooks and plugins are not
     * loaded; nothing asks the member. The chat server sends it only to Claude Code (registry
     * `recordActions`); an agent that cannot honour it must refuse rather than run unrestricted.
     */
    unattended?: {
      builtinTools: readonly string[]
      /** Asked live before each tool: the run is over, and why (every tool is refused); null: it goes on. */
      over?: () => string | null
      /**
       * Folders outside the working folder its file tools may read (a set watch's pinned Skill copy, `jobs.md` "The set watch"
       * "The app runs it"); the write guard's `readOutside` still decides each read.
       */
      readDirs?: readonly string[]
    }
  }): LanguageModel
  createTitleModel(request?: { modelId?: string }): LanguageModel
  /**
   * Could something outside the app switch this agent's company sandbox off without the turn seeing it (Claude
   * Code: a managed `sandbox`)? True = an `enforce` turn does not count as enclosed (agent-browser.md "Keeping a
   * login on disk"). Absent = the agent checks it itself (Codex's `activePermissionProfile`) or has no sandbox.
   */
  sandboxMayBeOff?(): boolean
  readMetadata(metadata: Record<string, unknown> | undefined): {
    sessionId?: string
  }
}

/** The per-turn part of an AI action log event the chat server knows (company, turn). */
export interface ToolEventContextInput {
  companyId?: string
  companyRoot?: string
  turnId?: string
  /** The conversation's working department folder (the chat's activeDepartment). */
  department?: string
  /**
   * A company file the AI created in this turn (a write to a path where nothing was, finished
   * ok; consultation-task.ts `newFilesOfCall`): company path. Must not throw or block.
   */
  onFileCreated?: (companyPath: string) => void
  /** Company folders whose insides the action log never names (a set watch's proposals folder). */
  unnamedBelow?: readonly string[]
}

export interface AgentHostConfig {
  /**
   * The AI action log (monitoring M1): every agent reports each tool call
   * here, through a per-turn `createToolEventTracker` (shared/agent-events.ts).
   * Must not throw or block; the agents also guard every call.
   */
  onToolEvent?: (event: AgentToolEvent) => void
  /** Folders whose paths an event marks as secret places (home, the app's userData). */
  toolEventPaths?: () => { home?: string; appDataDirs?: string[] }
  requestInteraction?: (request: AgentInteraction, appSessionId: string, signal: AbortSignal) => Promise<AgentInteractionResponse>
  getShellEnv: () => Record<string, string>
  requestToolApproval?: (
    toolName: string,
    toolInput: Record<string, unknown>,
    toolUseId: string,
    appSessionId?: string,
    /** Why the app asks (shown to the member), when it is not the tool's own risk. */
    reason?: string,
  ) => Promise<{ approved: boolean }>
}
