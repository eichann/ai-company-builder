import { OUTSIDE_WORK_RUN_STEP } from '../../shared/core/ai-runs'
import { boundedShelfPrompt } from '../shared/skill-shelf'
import { chosenSkillInstruction, type ChosenSkill } from '../shared/chosen-skill'
import { JOB_PC_STEP } from '../../shared/core/jobs'
import { aiTurnStepAllowsRecordCall, aiTurnStepAllowsRecordTool, aiTurnStepCreateTypes, aiTurnStepDefinition, isAiTurnStep } from '../shared/ai-turn-steps/registry'
import { pluginStepSiteInstruction } from '../shared/ai-turn-steps/plugin'
import { REFERENCE_INSTRUCTIONS, type ReferenceTools } from './consultations/tools'
import { narrowCreateTypes, type RecordTools } from './records/tools'
import { JOB_PROPOSAL_CREATE_TOOL } from './records/job-proposal-tools'
import type { CompanyFileTools } from './company-files/tools'
import { createReviewTools, REVIEW_INSTRUCTIONS } from './review/tools'
import { createAppCommandTools } from './app-commands/tools'
import type { AppCommandAnswer } from '../shared/app-commands'
import { REVIEW_PART_TYPE } from '../shared/review-request'
import { BROWSER_PLAN_CARD, type BrowserPlanCardRef } from '../shared/browser-plans'
import { appCardPart, type AppCardSink } from '../shared/app-card'
import type { BrowserRequestTools } from './browser-request/tools'
import type { BrowserInspectTools } from './browser-request/inspect-tool'
import type { BrowserPcTurn, BrowserStandInTool } from './browser-request/pc-first'
import type { BrowserSiteAskTool } from './browser-request/site-ask-tool'
import { BROWSER_INSPECTION_CARD, type BrowserInspectionRef } from '../shared/browser-inspection'
import type { WebResearchTools } from './web-research/tools'
import { createSecondOpinionBudget, createSecondOpinionTools, secondOpinionTurn } from './agents/second-opinion'
import type { SecondOpinionRequest, SecondOpinionResult } from './agents/second-opinion-runner'
import { SECOND_OPINION_PART_TYPE, askedTargets, latestMemberText, secondOpinionForbiddenInstructions, secondOpinionInstructions } from '../shared/agents/second-opinion'
import { appLineOf, type OwnWords } from '../shared/own-words'
import { isRelayedMessage, RELAY_TARGET_BUSY } from '../shared/relay'
import { recoverSessionModel } from './agents/recovery'
import type { HandoffRecovery } from '../shared/handoff'
import { resumeSession, agentInputMessages } from './agents/session'
import type { AgentSession, AuthMode } from '../shared/agent'
import { Hono, type Context } from 'hono'
import { serve } from '@hono/node-server'
import { cors } from 'hono/cors'
import {
  streamText,
  generateText,
  convertToModelMessages,
  pruneMessages,
  stepCountIs,
  type UIMessage,
} from 'ai'
import { createChunkInjector, limitedUIMessageStreamResponse, toolFailuresAsText, type ChunkInjector } from './ui-stream-limits'
import { acbToolDisplays, toolDisplayTransform } from './tool-display-stream'
import type { AgentConnection, AgentEvent, AgentHostConfig, AskUser, TurnSandbox } from './agents/connection'
import { SANDBOX_INSTRUCTIONS, SANDBOX_MESSAGES, decideTurnSandbox, type ResolvedSandbox, type SandboxHost } from '../shared/agents/sandbox-policy'
import { osAbilities } from './os-abilities'
import { BROWSER_WORDS } from '../shared/browser-operation'
import type { AgentSandboxSettings } from '../../shared/core/agent-sandbox'
import { CHOICE_PART_TYPE, type ChoicePromptRecord, type ChoiceQuestion, type ChoiceResult } from '../shared/choice-prompt'
import { createAgentConnection, type AgentHost } from './agents/registry'
import { AGENTS, isAgentId, modelHasLargeContext, type AgentId, type OwnTools } from '../shared/agents/registry'
import { createFileSystemTools } from './chat-tools'
import type { WriteArea, WriteGuard } from './write-guard'
import { carryPrivateReads, forgetPrivateReads, hasReadPrivate, privateReadStateIfAny, noteCompanyFileResult, privateFolderOfPath, privateReadStateFor, createPrivateReadState, seedFromMessages, type PrivateReadContext } from './private-read-guard'
import type { PrivateMarks } from './private-marks-store'
import { createPrivateMarkBook } from './private-mark'
import { RATE_LIMITS_PART_TYPE, type RateLimitSnapshot } from '../shared/rate-limits'
import { AGENT_PROGRESS_PART_TYPE } from '../shared/agent-progress'
import { subagentInstruction } from '../shared/agents/subagents'
import { createChatTurns } from './chat-turns'
import { turnToolEvents } from './agents/tool-events'
import { FILE_LINKED_PART_TYPE, taskTopicInstructions, taskTopicOf } from '../shared/consultation-task'
import { RECORD_TOOLS_MISSING_PART_TYPE, recordToolsMissingInstructions, type RecordToolsMissingReason } from '../shared/record-tools-missing'
import { FILE_LINK_INSTRUCTION, REPLY_PAGE_FOLDER, replyPageFolderOf, replyStyleInstruction } from '../shared/reply-style'
import { screenContextText } from '../shared/screen-context'
import { SCREEN_EVENT_PART_TYPE } from '../shared/screen-events'
import { parseScreenContext } from '../shared/plugin-bridge-ops'
import { SCREEN_MARK_INSTRUCTIONS, isPluginRef, withScreenMarkTool } from './records/screen-mark'
import { droppedRecordIdsOf, droppedRecordsContext, readableTopicInstructions, withTextBeforeLatestUserMessage } from '../shared/record-drop'
import { isTodayFolderPath } from '../shared/today-folder'
import { linkOnTheWay } from './file-guards'
import { skillLoadedBy, type AgentToolEvent, type SkillUseSighting } from '../shared/agent-events'
import type { ToolStopCheck } from '../shared/agent-stop'
import type { ChatRequestOptions, GenerateTitleRequest, GenerateTitleResponse, PromptSuggestionResponse, RateLimitsResponse, SessionInfoResponse } from '../shared/chat-server-api'
import crypto from 'crypto'
import net from 'net'
import { documentImageInstruction } from '../shared/document-images'
import { logCode, logError, logId, logInfo, logWarn } from './app-log'

/**
 * What an unattended step may use (ai-turns.md "Only the step's tools"): its record tools, its
 * built-in tools and, for a built-in step, the record types its records_create may make.
 */
export interface AiTurnToolCeiling {
  allowsRecordTool(name: string): boolean
  /** A call's input checked too (records_create's type); absent = the tool alone decides. */
  allowsRecordCall?(name: string, input: unknown): boolean
  /** The types records_create may make in this step (absent = the server's gate decides). */
  createTypes?: readonly string[]
  builtinTools: string[]
  /** The run is over, and why, asked before each tool; null: it goes on. */
  over?: () => string | null
}

/** What a request names of where its AI works: only a choice among the places main knows (features/chat/place.ts). */
export interface ChatPlaceRequest { companyId?: unknown; companyRootPath?: unknown; workingDirectory?: unknown }
/** Where a turn's AI works, as main decided it. */
export interface ChatPlace { companyId: string; companyRoot: string; workingDirectory: string }
/** The refusal of a turn whose place main does not know (the screen shows `error` as it is). */
export const CHAT_PLACE_REFUSED_CODE = 'CHAT_PLACE_REFUSED'

export interface ChatServerConfig extends AgentHost {
  /**
   * Where a turn's AI works, decided by main (features/chat/place.ts): the request's company, company folder and
   * working folder only pick among the places main knows. null — or no decider at all — refuses the turn before
   * anything of it starts; the turn then uses only what this answered (sandbox, write guard, tools, prompt).
   */
  chatPlace?: (request: ChatPlaceRequest) => Promise<ChatPlace | null>
  /** The sentence a refused place shows. */
  chatPlaceRefused?: string
  /** How a turn's agent is started; tests hand in a fake agent to see what the chat server gives it. Default: the registry's. */
  createConnection?: (id: AgentId, host: AgentHost) => AgentConnection
  /** Runs one of the app's AI commands in the window showing the consultation (features/app-commands/ipc.ts). */
  runAppCommand?: (sessionId: string, companyId: string, commandId: string, args: unknown, signal?: AbortSignal) => Promise<AppCommandAnswer>
  /** Where to listen; 0 = any free port (tests running in parallel). Default: the first free port of 3300–3399. */
  listenPort?: number
  createReferences?: (company: string, id: string, signal: AbortSignal, onRead?: (consultationId: string) => void) => ReferenceTools
  /**
   * Read-only company files for this turn (company-files/tools.ts): the tools
   * and the system-prompt paragraph that tells the AI when to use them.
   */
  createCompanyFiles?: (companyId: string, companyRoot: string | undefined, signal: AbortSignal) => { tools: CompanyFileTools; instructions: string } | undefined
  /** The company map's typed tools for one turn (records/tools.ts), or null when the company map is off / unreachable. */
  /**
   * A business plugin's step run (plugin-steps.md): the tool ceiling main's claim holds for this
   * consultation and step; null when main holds none (the run is then refused, never widened).
   */
  /**
   * A consultation started from a business plugin's person step (plugin-steps.md): bind it on the
   * server (its AI's plugin power is that step's, for good). false = not bound: the turn is refused.
   */
  bindPluginStep?: (companyId: string, conversationId: string, step: { recordId: string; pluginId: string; step: string }) => Promise<boolean>
  pluginStepTools?: (conversationId: string, step: string) => AiTurnToolCeiling | null
  /**
   * 「本人の頼み」 (shared/own-words.ts): the turn's own words, from the marks main issued at the person's presses —
   * each used up here, whatever the answer. Absent = no turn is ever the person's own request.
   */
  redeemOwnWords?: (markIds: unknown, target: { companyId: string; conversationId: string; text: string }) => OwnWords | null
  /**
   * A turn with the person's own words (marks redeemed above, never a step's, a relayed or an app-sent message) is
   * starting in this conversation — asked before its tools and its write area are decided, so whoever holds a
   * conversation narrower only until the person speaks there lets go from this very turn (とまり's finishing started
   * without a press: chat-and-agents.md "A group's finishing"). A throw changes nothing. Absent: nothing.
   */
  ownWordsTurn?: (companyId: string, conversationId: string) => void
  /**
   * A business plugin step's run or consultation (plugin-steps.md "The deliverable folder"): the
   * folder under `<department>/.personal/` its writes are held to this turn; null = an ordinary one.
   */
  stepWriteArea?: (companyId: string, conversationId: string) => Promise<string | WriteArea | null>
  /**
   * The conversation was made from others that read a private folder (とまり's finishing: orchestrator design 2026-12-04
   * I16c): it is marked as having read one, every turn. A throw counts as yes. Absent: never.
   */
  carriesPrivateReads?: (companyId: string, conversationId: string) => boolean
  /**
   * The consultations whose words the app itself put into this conversation, outside any tool of its turn (とまり's
   * hand-off and 「伝える」 into a consultation; the handed consultations' titles and questions in とまり's 「渡した仕事の今」).
   * Asked at every turn and again when words are pushed into a running one; each reports to the one rule
   * (private-mark.ts `moveWords`), as a tool that read another consultation does. A throw: as words from a consultation not
   * known. Absent: none.
   */
  wordsFrom?: (companyId: string, conversationId: string, messages: unknown) => readonly string[]
  /**
   * The private-read mark kept with each consultation (private-marks-store.ts): restored at every turn, kept as soon as
   * the conversation is marked, and its kept sources carried like `wordsFrom`'s. A throw on read counts as a source not
   * known; one on write is logged (the mark holds in memory). Absent: in memory only (tests).
   */
  privateMarks?: Pick<PrivateMarks, 'read' | 'mark'>
  /**
   * What the screen's plugin reads of a record now, asked of the server as that plugin (its bridge's `records.get`):
   * only its field names; null: the plugin may not read it. Without it the AI gets no mark tool (screen-events.ts).
   */
  pluginRecordRead?: (companyId: string, plugin: { pluginId: string; version: string }, recordId: string) => Promise<{ fields: string[] } | null>
  createRecordTools?: (request: { companyId: string; conversationId: string; agent: string; actions: boolean; requireRun?: boolean; memberTurn?: boolean; renewExpired?: boolean; companyRoot?: string; department?: string | null; largeContext?: boolean; jobProposals?: boolean; ownWords?: OwnWords | null; memberMessageId?: string | null; onAppCard?: AppCardSink; onConsultationRead?: (consultationId: string) => void }, signal: AbortSignal) => Promise<RecordTools | { unavailable: RecordToolsMissingReason | 'no-run' } | null>
  /**
   * The consultation's topic as stored (chat history): the task its new files are linked to
   * (consultation-task.ts). Read at each new file, so a task the AI made earlier in the turn counts.
   */
  consultationTopic?: (companyId: string, conversationId: string) => { topicRecordId?: string; topicDetached?: boolean } | null
  /**
   * A company file this consultation's AI created in a turn (a write where nothing was, finished ok:
   * consultation-task.ts `newFilesOfCall`); never for an unattended step. Must not throw or block.
   */
  fileCreated?: (companyId: string, conversationId: string, companyPath: string) => void
  /** Was this consultation saved before this app run began? Its AI may have worked then, unseen here. */
  beganEarlier?: (companyId: string, conversationId: string) => boolean
  /** This PC's consultations about a record (their titles, newest first), but `exceptConversationId`: in a dropped record's summary. */
  consultationsAbout?: (companyId: string, recordId: string, exceptConversationId?: string) => string[]
  /**
   * 「Web で調べる」 for this turn (web-research/tools.ts): the member's own
   * agent as a separate Web reader, limited per conversation. Given only to
   * agents that own the conversation and claim `webReader`; the agent then
   * turns its own web tools off.
   */
  createWebResearch?: (request: { agent: AgentId; conversationId: string; signal: AbortSignal }) => { tools: WebResearchTools; instructions: string } | undefined
  /**
   * 「もう一方の AI に聞く」 (agents/second-opinion.ts): ask another agent of the registry (its own
   * CLI, no tools). Offered only in a turn whose member message names that agent.
   */
  runSecondOpinion?: (target: AgentId, request: Omit<SecondOpinionRequest, 'host'>) => Promise<SecondOpinionResult>
  /**
   * Whether the company allows 「もう一方の AI に聞く」 (its policy's `secondOpinion`, the admin's
   * 「詳しい設定 › AI の安全」). Asked only for a turn whose member message names the other agent;
   * false, absent, unknown (offline, an older server) or a failure = not allowed: no tool at all.
   */
  secondOpinionAllowed?: (companyId: string) => Promise<boolean>
  /**
   * Whether this conversation's turns may have 「もう一方の AI に聞く」 at all (a narrowed turn may not, turn-tools.ts);
   * absent = yes. False: the turn neither gets the tool nor is told of it.
   */
  secondOpinionOffered?: (conversationId: string) => boolean
  /**
   * The agent's own tools this conversation's turns have (turn-tools.ts: とまり's `read`, a held finishing's `files`);
   * absent = `all`. Only what the AI is told about sub-agents follows it (chat-and-agents.md "Sub-agents"); the tools
   * themselves are the connection's.
   */
  ownToolsOf?: (conversationId: string) => OwnTools
  /**
   * 「ブラウザ操作」's request (browser-request/tools.ts; agent-browser.md "The card, the IPC and the request
   * tool"): undefined where the company set no site and this PC is not usable — then the tool does not exist; with sites it is offered and a call that
   * cannot run yet stops with `pc`'s card (browser-request/pc-first.ts). `onPlan` puts the
   * plan's card into the reply (a reference; the card reads the server).
   */
  createBrowserRequest?: (input: { companyId: string; conversationId: string | null; signal: AbortSignal; onPlan: (planId: string) => void; pc: BrowserPcTurn }) => BrowserRequestTools | undefined
  /**
   * 「ブラウザ操作」's read-only inspection (browser-request/inspect-tool.ts; agent-browser.md "The inspection in the chat"):
   * offered as the request tool above. `onCard` puts the inspection's card into the reply (a reference; main holds the card).
   */
  /** `files`: what the member put into this message; `began`: when this app run first saw the consultation, at its first message (null: it began before). */
  createBrowserInspect?: (input: { companyId: string; conversationId: string | null; signal: AbortSignal; onCard: (planId: string) => void; companyRoot?: string | null; onAppCard?: AppCardSink; files?: readonly string[]; began?: number | null; ownWords?: OwnWords | null; askPerson?: (questions: ChoiceQuestion[], signal: AbortSignal) => Promise<ChoiceResult>; pc: BrowserPcTurn }) => BrowserInspectTools | undefined
  /** The one browser tool of an agent without the operator, where the company set sites (browser-request/pc-first.ts). */
  /** The card to ask the admins for a site with (browser-request/site-ask-tool.ts): undefined while the company does not use 「ブラウザ操作」. */
  createBrowserSiteAsk?: (input: { companyId: string; conversationId: string | null; onAppCard: AppCardSink }) => BrowserSiteAskTool | undefined
  createBrowserStandIn?: (input: { companyId: string; conversationId: string | null; agent: AuthMode; pc: BrowserPcTurn }) => BrowserStandInTool | undefined
  prepareRecovery?: (company: string, id: string, messages: UIMessage[]) => { context: string; usedMemo: boolean }
  onRecovery?: (company: string, id: string, recovery: HandoffRecovery) => void
  persistAgentSession?: (company: string, id: string, session: AgentSession) => void
  onChatActivity?: (token: string, active: boolean) => void
  getAuthMode: () => AuthMode
  buildSystemPrompt: (workingDirectory?: string) => string
  /**
   * The department folders whose Skills an ordinary consultation's agent may list (plugins.md "Department Skills in a
   * consultation"; `features/chat/department-skill-folders.ts`): main checks the requested names against the disk.
   */
  departmentSkillFolders?: (input: { companyRoot: string; workingDirectory: string; departments: unknown }) => Promise<string[]>
  /**
   * The Skill the member chose to run, checked on disk (plugins.md "The chosen Skill"; `features/chat/chosen-skill.ts`):
   * null = no choice (the turn goes on with `/<name>` alone).
   */
  chosenSkill?: (input: { companyRoot: string; workingDirectory: string; requested: unknown }) => Promise<ChosenSkill | null>
  /**
   * A working folder's turn: the delivered instruction texts and where Codex's project root is (features/skill-shelf/store.ts
   * `turn`). `departmentFolder` is the work's clue the app sent; whose department texts go is decided from 所属
   * (`instructionDepartments`, shared/core/affiliation.ts).
   */
  shelfTurn?: (companyId: string, root: string, departmentFolder: string | undefined) =>
    { instructions: string; ruleInstructions: string; rootMarker?: string } | undefined | Promise<{ instructions: string; ruleInstructions: string; rootMarker?: string } | undefined>
  /**
   * The write guard for a chat in this company (write-guard.ts): refreshes the
   * member's write access (short timeout, cached answer on failure) and
   * returns undefined when nothing is known — then nothing is blocked.
   */
  getWriteGuard?: (companyId: string, companyRoot: string) => Promise<WriteGuard | undefined>
  /**
   * The places the app lets the member open now (allowed-roots.ts AllowedRoots): the API key's file tools open nothing
   * else, every link resolved (chat-tools.ts `ToolPlaces`). Absent = the turn's company folder alone bounds them.
   */
  localPaths?: { validate(inputPath: string): string }
  /**
   * The member's AI sandbox setting for this company and this computer's facts
   * (「AI の囲い」, sandbox-policy.ts); undefined = unknown (off this turn).
   */
  getAgentSandbox?: (companyId: string, companyRoot: string) => Promise<{ settings: AgentSandboxSettings; host: SandboxHost } | undefined>
  /**
   * Asked right before every turn's agent starts, with the turn's sandbox as decided (undefined = none) and its
   * company folder (agent-browser.md "Keeping a login on disk"): false = something only an enclosed turn may sit
   * next to (a browser login kept on this PC) could not be removed first, and the turn does not start. A turn that
   * falls back to running without the sandbox (`record-only`) asks again with no sandbox (`TurnSandbox.beforeUnenclosed`).
   */
  beforeAiTurn?: (turn: { sandbox?: { mode: 'observe' | 'enforce'; resolved: ResolvedSandbox }; companyRoot?: string; workingDirectory?: string; sandboxMayBeOff?: boolean }) => Promise<boolean>
  /**
   * The key broker's variables for this turn's AI process (K6, broker-env.ts):
   * the consultation's short-lived token where SDKs look for an API key and
   * the relay where they look for a base URL; {} when the broker is off.
   */
  getBrokerEnv?: (request: { agent: AgentId; companyId: string; conversationId: string; department: string | null }) => Promise<Record<string, string>>
  /** Cancel a conversation's pending tool approvals and choice cards (a stopped turn). */
  cancelInteractions?: (appSessionId: string) => void
  /** A response of the conversation ended (finished, failed or stopped): no turn of it runs now unless another began. `said`: a reply the AI ended by itself, else null. */
  turnEnded?: (appSessionId: string, said: string | null) => void
  /** Keeps this PC from sleeping while a turn runs (chat-turns.ts `keepAwake`). Required: a host that forgot it would not be noticed. */
  keepAwake: () => () => void
  /**
   * The emergency stop before a turn in this company (services/agent-stop.ts):
   * `refused` = the AI is stopped (the turn is not started); `toolStopped`
   * is asked live before each tool call. Unknown → nothing is stopped.
   */
  prepareAgentStop?: (companyId: string) => Promise<{ refused?: string; toolStopped: ToolStopCheck }>
  /** Whether the site is one the company set and ACB's browser opens here for this member, as this app knows it now (shared/company-site-tools.ts). */
  isCompanySite?: (companyId: string, host: string) => boolean
  /** False while an administrator has stopped the AI: titles are not generated (the renderer keeps its own). */
  oneShotAiAllowed?: () => boolean
  /**
   * A Skill the AI loaded in a consultation (records.md "Which Skill"): the host finds its
   * folder and reports its version (services/skill-use-reporter.ts). Must not throw or block.
   */
  onSkillUsed?: (sighting: SkillUseSighting) => void
  /**
   * 「毎週同じ時間にやりましょうか？」 (jobs.md "Member proposals" "Asking after repeats (PR D)", features/jobs/repeat-asks.ts):
   * asked only for a turn where the job proposal tools are offered (a consultation the member is in — never a job run,
   * 「AI の番」 or a step). Answers the turn's one-time question (often empty) and the sink for each Skill the AI loads in
   * that turn, or undefined (nobody signed in, switched off). Must not throw or block.
   */
  jobRepeatAsk?: (turn: { companyId: string; companyRoot: string; workingDirectory?: string }) => { instructions: string; skillUsed: (skill: string) => void } | undefined
}

// ============================================================================
// Security policy appended to all system prompts
// ============================================================================

const SECURITY_POLICY = `

## セキュリティポリシー（必ず遵守）

あなたはセキュリティフックにより、危険な操作（ファイル削除、git force push等）が監視されています。

**重要なルール：**
- ツールの実行がセキュリティシステムによって拒否された場合、**別の手段で同じ操作を試みてはいけません**。
- 例: \`rm\` コマンドが拒否された場合、Python（os.remove, shutil.rmtree）、Node.js（fs.unlink）、find -delete、その他いかなる方法でもファイル削除を試みないでください。
- 拒否された操作については、ユーザーに「この操作はセキュリティ設定によりブロックされました。必要であれば手動で行ってください。」と伝えてください。
- このルールはファイル削除に限らず、セキュリティシステムによって拒否されたすべての操作に適用されます。
`

/**
 * External git repositories belong in the company folder's `.workspace/`
 * (never shared). The write guard refuses a clone anywhere else in the
 * company folder (write-guard.ts checkGitClone); this tells the AI first.
 */
export function externalRepositoryInstruction(companyRootPath?: string): string {
  const where = companyRootPath ? `「${companyRootPath.replace(/[\\/]+$/, '')}/.workspace/」` : '会社フォルダ直下の「.workspace/」'
  return `【外部のGitリポジトリ】GitHub などの外部のリポジトリを clone するとき、また新しく git init するときは、必ず${where}の中に置いてください（例: git clone <URL> .workspace/<名前>）。.workspace/ は会社の全員には共有されません。会社フォルダの他の場所（部署のフォルダなど）に clone・git init しようとするとアプリが止めます。それ以外の場所にできたリポジトリは同期で共有されず、同期のたびにメンバーへの確認が表示されます。中身を会社として管理したい場合は、管理者に『外部リポジトリ』として登録してもらうようユーザーに伝えてください。`
}

/**
 * Skill files are written with the agent's file tools: its command sandbox keeps
 * shell commands out of `.claude/` (Claude Code's own rule, observed 2026-11-16: a
 * python write → EPERM), and the AI then told an owner it had no right to change
 * their own private Skill. The file tools are judged by the write guard
 * (chat-write-guard.md "Skill files"), whose refusal says why.
 */
export function skillFileInstruction(): string {
  return '【Skill のファイル】Skill のファイル（.claude/skills/ や .agents/skills/ の中）はファイルを書く道具（Edit / Write）で書いてください。コマンドからは守りの囲いで .claude/ の中に書けないことがありますが、それは権限の話ではありません。書けるかどうかはアプリが判断し、断るときは理由を表示します。コマンドで書けなかっただけで「権限がない」とユーザーに伝えないでください。'
}

/**
 * Who reads the reply and where (chat-and-agents.md "What ACB tells the AI"): Claude Code's preset says its text is
 * shown in a terminal to a developer; ACB's members read it in the app and are not engineers.
 */
/**
 * Every consultation's standing line (owner decision 2026-12-16, calendar.md "Free slots for the AI"): the member's own
 * outside tools (MCP servers) load in a chat too, and a request about the calendar went to one of them and failed. ACB's
 * own tools read with the member's own permission through the server's gate, so they come first.
 */
export const ACB_TOOLS_FIRST_INSTRUCTION = '【道具の順番】カレンダー（予定・空き時間）、メール・来た連絡、会社の記録（やること・案件など）は、まず ACB の道具（acb_ で始まるもの。カレンダーの空きは calendar_free_slots）を使ってください。ほかのつなぎ先の道具は、ACB にその道具がないときだけ使ってください。'

export const MEMBER_SCREEN_INSTRUCTION = '【返事の読み手】あなたの返事はターミナルではなく、AI Company Builder（ACB）のチャット画面に表示されます。読むのはエンジニアではない会社の社員です。Git・コマンド・プログラムの言葉を使わず、やさしい日本語で書いてください。'

/**
 * What the member reads when the AI provider's safety system refused a turn (`AgentConnection.isSafetyRefusal`), instead of
 * the provider's English. An ordinary consultation keeps its session: the refused words are in it, so going on here may be
 * refused again — a new consultation (or other words) is the way on.
 */
export const SAFETY_REFUSAL_WORDS = 'AI の安全の仕組みに止められました（ふつうの話でも起きることがあります）。この相談で続けると、また止まることがあります。言い方を変えて送るか、新しい相談で話してください。'

/**
 * The host for one consultation's turn (records.md "Which Skill"): every tool
 * event still goes to the host's own `onToolEvent`, and a Skill the AI loaded
 * (`skillLoadedBy`) is also handed to `onSkillUsed` with the consultation's
 * company folder and working folder. Without a consultation (or a host that
 * takes no sightings) the host is returned unchanged.
 */
/** The system prompt with what the company delivered: its texts for every agent, the rule files for one that does not load them. */
export function withShelfInstructions(prompt: string | undefined, shelf: { instructions: string; ruleInstructions: string } | undefined, agentLoadsRuleFiles: boolean): string | undefined {
  const delivered = [shelf?.instructions, agentLoadsRuleFiles ? '' : shelf?.ruleInstructions].filter(Boolean).join('\n\n')
  const parts = [prompt, delivered && boundedShelfPrompt(delivered)].filter(Boolean)
  return parts.length > 0 ? parts.join('\n\n') : undefined
}

export function withSkillSightings<H extends Pick<ChatServerConfig, 'onToolEvent' | 'onSkillUsed'>>(
  config: H,
  turn: Omit<SkillUseSighting, 'skill'> | undefined,
  /** This turn's repeat count (`jobRepeatAsk`), set once the turn knows it offers the job proposal tools. */
  turnSkill?: { current?: (skill: string) => void },
): H {
  const { onSkillUsed, onToolEvent } = config
  if (!turn || (!onSkillUsed && !turnSkill)) return config
  return {
    ...config,
    onToolEvent: (event: AgentToolEvent) => {
      onToolEvent?.(event)
      const skill = skillLoadedBy(event)
      if (!skill) return
      try { onSkillUsed?.({ ...turn, skill }) } catch { /* the record is informational: never in the AI's path */ }
      try { turnSkill?.current?.(skill) } catch { /* the count is informational: never in the AI's path */ }
    },
  }
}

/**
 * 「毎週同じ時間にやりましょうか？」 for one turn (jobs.md "Asking after repeats (PR D)"): only where the job proposal tools
 * are really offered (the chat server's flag, an act token not bound to a run — the AI could make the candidate nowhere
 * else), never for an unattended step. Connects the turn's Skill sink and answers the text to add to the prompt ('' for none).
 */
export function repeatAskForTurn(
  ask: ChatServerConfig['jobRepeatAsk'],
  turn: { unattended: boolean; sightings: boolean; records: Pick<RecordTools, 'specs'> | undefined; companyId?: string; companyRoot?: string; workingDirectory?: string },
  sink: { current?: (skill: string) => void },
): string {
  // `sightings`: the turn's tool events reach the sink (`withSkillSightings` wrapped it). Without that the Skill could
  // never be marked asked, so the question would come back every turn: none.
  if (!ask || turn.unattended || !turn.sightings || !turn.companyId || !turn.companyRoot) return ''
  if (!turn.records?.specs.some(spec => spec.name === JOB_PROPOSAL_CREATE_TOOL)) return ''
  let answer: ReturnType<NonNullable<ChatServerConfig['jobRepeatAsk']>>
  try { answer = ask({ companyId: turn.companyId, companyRoot: turn.companyRoot, workingDirectory: turn.workingDirectory }) } catch { return '' }
  if (!answer) return ''
  sink.current = answer.skillUsed
  return answer.instructions
}

/**
 * Choice prompts for one turn (choice-prompt.ts): shows the card in this
 * conversation through `requestInteraction`, waits for the member, and adds
 * the outcome to the response as a `data-choice-prompt` part — the transcript
 * shows it, and chat history keeps it (`choicePrompts`).
 */
export function createAskUser(
  requestInteraction: AgentHostConfig['requestInteraction'],
  appSessionId: string | undefined,
  agent: AgentId,
  inject: Pick<ChunkInjector, 'push'>,
): AskUser | undefined {
  if (!requestInteraction || !appSessionId) return undefined
  return async (questions, toolCallId, signal) => {
    const id = toolCallId || crypto.randomUUID()
    let result: ChoiceResult
    try {
      const response = await requestInteraction({ kind: 'choices', agent, ...(toolCallId ? { toolCallId } : {}), questions }, appSessionId, signal)
      result = 'choices' in response ? { answers: response.choices }
        : { cancelled: 'cancelled' in response && response.reason ? response.reason : signal.aborted ? 'aborted' : 'cancelled' }
    } catch (error) {
      logError('chat-server', 'choice prompt failed', error)
      result = { cancelled: 'unavailable' }
    }
    const record: ChoicePromptRecord = { id, questions, ...('answers' in result ? { answers: result.answers } : { cancelled: result.cancelled }) }
    inject.push({ type: CHOICE_PART_TYPE, id: `choice-${id}`, data: record })
    return result
  }
}

/**
 * Listens on the first port of the range that binds. Binding is the check:
 * probing a port and listening on it afterwards let another process (a
 * second test run) take it in between, and requests then reached that one.
 */
async function listenOnFreePort(fetch: (request: Request) => Response | Promise<Response>, start: number, end: number) {
  for (let port = start; port < end; port++) {
    const server = serve({ fetch, port, hostname: '127.0.0.1' })
    const bound = await new Promise<boolean>(resolve => {
      server.once('listening', () => resolve(true))
      server.once('error', () => resolve(false))
    })
    if (bound) return { server, port: (server.address() as net.AddressInfo).port }
  }
  throw new Error('No available port found in range ' + start + '-' + end)
}

export async function startChatServer(config: ChatServerConfig) {
  const authToken = crypto.randomUUID()
  // Whether another consultation read a private folder, and the one way its words come into a conversation
  // (private-mark.ts): this run's memory, the mark kept on this PC and とまり's finishing, asked in one place.
  const privateMarkBook = createPrivateMarkBook({
    ...(config.privateMarks ? { kept: config.privateMarks } : {}),
    ...(config.carriesPrivateReads ? { finishing: config.carriesPrivateReads } : {}),
  })
  const app = new Hono()

  // Plan usage limits per agent (shared/rate-limits.ts): the account's, not a
  // conversation's, so every tab's header meter shows the latest one.
  const rateLimitSnapshots = new Map<AgentId, RateLimitSnapshot>()

  // Current native session for each ACB conversation (provider-tagged).
  const agentSessionMap = new Map<string, AgentSession>()
  /** When each consultation began, for those whose first message this app run saw. */
  const beganAt = new Map<string, number>()
  // Running turns: steering (extra instructions), next-prompt suggestions, abort handles.
  const chatTurns = createChatTurns(undefined, { cancelInteractions: config.cancelInteractions, responseEnded: config.turnEnded, keepAwake: config.keepAwake })
  // 「もう一方の AI に聞く」: calls per conversation, for the app's lifetime.
  const secondOpinionBudget = createSecondOpinionBudget()


  // CORS for Electron renderer (Vite dev server or file:// protocol)
  app.use('/*', cors({
    origin: (origin) => origin || '*',
    allowHeaders: ['Content-Type', 'Authorization'],
    allowMethods: ['POST', 'GET', 'DELETE', 'OPTIONS'],
  }))

  // Auth middleware
  app.use('/api/*', async (c, next) => {
    const header = c.req.header('Authorization')
    if (header !== `Bearer ${authToken}`) {
      return c.json({ error: 'Unauthorized' }, 401)
    }
    await next()
  })

  // POST /api/chat
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the request body as parsed, read field by field below
  const chatTurn = async (c: Context, requested: any) => {
    // Its person may leave while it is prepared: it does not run then (chat-turns.ts `abortAll`).
    const arrived = chatTurns.arrived()
    // Where this turn's AI works is main's decision, before anything of the turn starts (marks, the agent, the sandbox).
    const place = config.chatPlace && requested && typeof requested === 'object' ? await config.chatPlace(requested).catch(() => null) : null
    if (!place) return c.json({ error: config.chatPlaceRefused ?? 'この相談の会社フォルダを確かめられませんでした。', code: CHAT_PLACE_REFUSED_CODE }, 403)
    const body = { ...requested, companyId: place.companyId, companyRootPath: place.companyRoot, workingDirectory: place.workingDirectory }
    const {
      messages,
      systemPrompt,
      workingDirectory,
      activeDepartment,
      images,
      modelId,
      effort,
      referenceFiles,
      appSessionId,
      companyId,
      companyRootPath,
      claudeSessionId: bodyClaudeSessionId,
      agentSession: bodyAgentSession,
      authMode: requestedAuthMode,
      promptSuggestions,
      aiTurnStep: requestedStep,
      pluginStep: requestedPluginStep,
      todayFolder: requestedTodayFolder,
      skillDepartments: requestedSkillDepartments,
      skill: requestedSkill,
      droppedRecordIds: requestedDroppedRecords,
      screenContext: requestedScreen,
      screenVia: requestedScreenVia,
      replyStyle,
      ownWordsMarks,
    }: ChatRequestOptions & {
      messages: UIMessage[]
      systemPrompt?: string
    } = body

    const authMode = requestedAuthMode || config.getAuthMode()
    if (!isAgentId(authMode)) return c.json({ error: '不明なAI接続方式です。' }, 400)
    // 「本人の頼み」 for exactly this turn (chat-and-agents.md "The person's own words"): the person's latest words count
    // only through the marks main issued at their press, redeemed here — used up first, whatever this request is — for
    // this conversation and this very text. A step's run or consultation, a message the app composed or sent, a retry,
    // a resume: none.
    const ownText = Array.isArray(messages) ? latestMemberText(messages) : ''
    const redeemed = ownWordsMarks !== undefined && config.redeemOwnWords
      ? config.redeemOwnWords(ownWordsMarks, { companyId: companyId ?? '', conversationId: appSessionId ?? '', text: ownText }) : null
    const ownWords = requestedStep === undefined && !requestedPluginStep && ownText.trim() !== '' ? redeemed : null
    if (appSessionId && Array.isArray(messages) && !messages.some(m => m.role === 'assistant') && !beganAt.has(appSessionId)
      // One of an earlier app run, opened again with its first message sent anew: when it began is not known here.
      && !(companyId && config.beganEarlier?.(companyId, appSessionId))) beganAt.set(appSessionId, Date.now())
    const began = (appSessionId && beganAt.get(appSessionId)) || null
    // A line the app inserted (shared/own-words.ts `appLineOf`) never starts the AI's turn.
    const lastMessage = Array.isArray(messages) ? messages.at(-1) : undefined
    if (lastMessage && appLineOf(lastMessage)) return c.json({ error: 'アプリが入れた行では AI は動きません。', code: 'APP_LINE_NO_TURN' }, 400)
    if (ownWords && companyId && appSessionId && config.ownWordsTurn) {
      try { config.ownWordsTurn(companyId, appSessionId) } catch { /* held as before */ }
    }
    // Which Skill this consultation used (records.md "Which Skill"): seen in the AI action log's events.
    // 「毎週同じ時間にやりましょうか？」's count (jobs.md "Asking after repeats (PR D)"): connected below, only when this turn
    // offers the job proposal tools — an unattended run's or a step's Skill never counts.
    const repeatSkill: { current?: (skill: string) => void } = {}
    const sightingTurn = companyId && appSessionId && companyRootPath && !requestedStep
      ? { companyId, conversationId: appSessionId, companyRoot: companyRootPath, workingDirectory } : undefined
    const host = withSkillSightings(config, sightingTurn, repeatSkill)
    const connection = (config.createConnection ?? createAgentConnection)(authMode, host)
    const can = AGENTS[authMode].capabilities
    // An unattended 「AI の番」 step (ai-turns.md): only its tools, only an agent that takes record actions.
    // A step's tool ceiling: a declared kind's (ai-turn-steps/), or a business plugin step's that main's claim holds.
    const aiTurnStep: AiTurnToolCeiling | null | undefined = requestedStep === undefined ? undefined
      : isAiTurnStep(requestedStep)
        ? {
          allowsRecordTool: (name: string) => aiTurnStepAllowsRecordTool(requestedStep, name),
          allowsRecordCall: (name: string, input: unknown) => aiTurnStepAllowsRecordCall(requestedStep, name, input),
          createTypes: aiTurnStepCreateTypes(requestedStep),
          builtinTools: [...aiTurnStepDefinition(requestedStep).tools.builtinTools],
        }
        : (appSessionId && config.pluginStepTools?.(appSessionId, requestedStep)) || null
    if (aiTurnStep === null || (aiTurnStep && (!connection.ownsConversation || !can.recordActions))) {
      return c.json({ error: 'この AI では AI の番を自動で進められません。', code: 'AI_TURN_NOT_SUPPORTED' }, 400)
    }
    // The emergency stop (agent-stop.md): a stopped AI never starts a turn.
    const turnStop = companyId ? await Promise.resolve(config.prepareAgentStop?.(companyId)).catch(() => undefined) : undefined
    if (turnStop?.refused) return c.json({ error: turnStop.refused, code: 'AI_STOPPED' }, 403)

    // Native agents own their system prompts; ACB adds what it must say. Two parts (chat-and-agents.md "What ACB tells the AI"):
    // `finalSystemPrompt` — what holds for the whole conversation (the agent's own instructions slot: Claude Code's
    // preset append, Codex's developer instructions) — and `turnPrompt` — what this turn says (the department on screen,
    // the topic, attachments, a one-turn tool), which rides with the turn so a change never waits for a new conversation.
    // API key mode: build full system prompt as before.
    let finalSystemPrompt: string | undefined
    let turnPrompt = ''
    if (connection.ownsConversation) {
      if (workingDirectory) {
        finalSystemPrompt = `${aiTurnStep ? '' : `${MEMBER_SCREEN_INSTRUCTION}\n\n`}あなたの作業ディレクトリは「${workingDirectory}」です。\nファイル操作はこのディレクトリ内で行ってください。\n日本語で回答してください。`
        finalSystemPrompt += `\n\n【重要】スクリーンショット、テスト結果、一時ファイル、設定ファイル（.playwright/, test-results/ 等）など、ユーザーのコンテンツではない生成物は必ず「.workspace/」ディレクトリ内に出力してください。.workspace/ が存在しない場合は作成してください。作業ディレクトリのルートを汚さないでください。`
        finalSystemPrompt += `\n\n${externalRepositoryInstruction(companyRootPath)}`
        finalSystemPrompt += `\n\n${skillFileInstruction()}`
        finalSystemPrompt += `\n\n${documentImageInstruction()}`
        // The screen has no department tab (design memo 2026-12-11 §3): the department is only the work's clue, and none
        // is never 全社.
        if (activeDepartment) {
          turnPrompt += `\n\nいまの作業の手がかり: ユーザーが開いているファイルは部署「${activeDepartment.name}」のフォルダ（${activeDepartment.folder}/）にあります。特に指定がなければ、この部署の話として扱ってください。`
        } else {
          turnPrompt += `\n\nどの部署の話かは、話題・添付・開いているものから判断してください。分からなければユーザーの所属の部署の話とし、それでも分からなければ本人に聞いてください。全社の話と決めつけないでください。`
        }
      }
      if (!aiTurnStep) finalSystemPrompt = `${finalSystemPrompt ? `${finalSystemPrompt}\n\n` : ''}${ACB_TOOLS_FIRST_INSTRUCTION}\n\n${FILE_LINK_INSTRUCTION}`
      if (referenceFiles && referenceFiles.length > 0) {
        const fileList = referenceFiles.map(p => `- ${p}`).join('\n')
        const refInstruction = `\n\n重要: ユーザーが以下のファイルを参照として添付しました。回答する前に、必ずこれらのファイルを読み込み、内容を踏まえて回答してください:\n${fileList}`
        turnPrompt += refInstruction
      }
    } else {
      finalSystemPrompt = (systemPrompt || config.buildSystemPrompt(workingDirectory)) + SECURITY_POLICY
      if (!aiTurnStep) finalSystemPrompt += `\n\n${ACB_TOOLS_FIRST_INSTRUCTION}\n\n${FILE_LINK_INSTRUCTION}`
      // Its executeCommand runs the same clone / init guard (chat-tools.ts).
      if (workingDirectory) finalSystemPrompt += `\n\n${externalRepositoryInstruction(companyRootPath)}`
    }

    // A company without the shared folder (plugins.md "The Skill shelf in the app"): its AI instruction
    // texts go with the system prompt, for every agent. An unattended step loads no project instructions.
    const shelf = !aiTurnStep && companyRootPath && companyId
      ? await Promise.resolve(config.shelfTurn?.(companyId, companyRootPath, activeDepartment?.folder)).catch(() => undefined)
      : undefined
    finalSystemPrompt = withShelfInstructions(finalSystemPrompt, shelf, can.ruleFiles)

    // A different provider/model starts from visible history, never an older native session.
    const storedSession = appSessionId ? agentSessionMap.get(appSessionId) : undefined
    const candidate: AgentSession | null | undefined = storedSession || bodyAgentSession || (bodyAgentSession === undefined && bodyClaudeSessionId ? { providerId: 'claude-code', id: bodyClaudeSessionId } : undefined)
    const existingCliSessionId = connection.ownsConversation ? resumeSession(candidate, authMode, modelId) : undefined

    const authenticationError = connection.authenticationError()
    if (authenticationError) return c.json({ error: authenticationError }, 401)
    const companyGuard = companyId && companyRootPath ? await Promise.resolve(config.getWriteGuard?.(companyId, companyRootPath)).catch(() => undefined) : undefined
    let writeGuard = companyGuard
    // What this conversation has read from private folders (private-read-guard.ts).
    // Kept per conversation across turns; a conversation the app no longer
    // remembers (restart, reopened from history) is re-marked from its visible tool calls.
    const privateContext: PrivateReadContext | undefined = companyGuard ? { root: companyGuard.root, getPrivateFolders: () => companyGuard.getPrivateFolders?.() } : undefined
    const privateState = appSessionId ? privateReadStateFor(appSessionId) : createPrivateReadState()
    // Kept with the consultation as soon as it is marked, by whatever marks it (private-marks-store.ts): it holds after a
    // restart or a closed tab, for every agent.
    const privateMarks = companyId && appSessionId ? config.privateMarks : undefined
    if (privateMarks) {
      privateState.onMarked = () => {
        try {
          privateMarks.mark(companyId!, appSessionId!)
          privateState.unkept = false
        } catch (e) {
          // Held in memory until it is kept: the next turn tries again, and closing the tab does not forget it.
          privateState.unkept = true
          logError('chat-server', 'could not keep the private-read mark', e)
        }
      }
    }
    if (!privateState.seeded) {
      privateState.seeded = true
      try { seedFromMessages(privateContext, privateState, messages, workingDirectory) } catch { /* best effort */ }
    }
    // Made from conversations that read a private folder (とまり's finishing, I16c): asked every turn, so it holds after a
    // restart too. A throw counts as carried (asking costs a confirmation; not asking could copy private words out).
    if (companyId && appSessionId && config.carriesPrivateReads) {
      let carried = true
      try { carried = config.carriesPrivateReads(companyId, appSessionId) } catch { carried = true }
      if (carried) carryPrivateReads(privateState)
    }
    // Every tool that reads another consultation's words reports it here (audit F17): its private-read mark comes along.
    // Unknown private folders (offline, no context) count as some: fails closed.
    const mayReadPrivate = () => { const folders = privateContext?.getPrivateFolders(); return folders === undefined || folders.length > 0 }
    const onConsultationRead = (consultationId: string | null) => privateMarkBook.moveWords(companyId || null, consultationId, privateState, mayReadPrivate)
    // Words the app put here from other consultations (とまり's hand-off, relays, 「渡した仕事の今」): the same rule, every
    // turn, whatever agent runs it — and again when words are pushed into this turn while it runs (`wordsArrived`).
    const carryWordsFrom = () => {
      if (!companyId || !appSessionId || !config.wordsFrom) return
      let sources: readonly (string | null)[]
      try { sources = config.wordsFrom(companyId, appSessionId, messages) } catch { sources = [null] }
      for (const source of sources) onConsultationRead(source)
    }
    carryWordsFrom()
    // The mark and the sources kept with the consultation (restart, closed tab, とまり's record cleared): the same rule.
    if (privateMarks) {
      let kept: { marked: boolean; from: string[] } | null = null
      try { kept = privateMarks.read(companyId!, appSessionId!) } catch { kept = null }
      if (!kept) onConsultationRead(null)
      else {
        if (kept.marked) carryPrivateReads(privateState)
        for (const source of kept.from) onConsultationRead(source)
      }
      // Marked before the mark could be kept (earlier in this run, or the seeding above).
      if (hasReadPrivate(privateState)) privateState.onMarked?.()
    }
    const references = !aiTurnStep && connection.ownsConversation && companyId && appSessionId ? config.createReferences?.(companyId, appSessionId, c.req.raw.signal, onConsultationRead) : undefined
    if (references) finalSystemPrompt = (finalSystemPrompt || "") + REFERENCE_INSTRUCTIONS
    const createdCompanyFiles = !aiTurnStep && connection.ownsConversation && companyId ? config.createCompanyFiles?.(companyId, companyRootPath, c.req.raw.signal) : undefined
    const companyFiles = createdCompanyFiles && {
      ...createdCompanyFiles,
      tools: {
        async execute(name: string, input: unknown) {
          const output = await createdCompanyFiles.tools.execute(name, input)
          noteCompanyFileResult(privateState, name, output)
          return output
        },
      },
    }
    if (companyFiles) finalSystemPrompt = (finalSystemPrompt || '') + companyFiles.instructions
    // The per-conversation limit needs a conversation id; a request without one counts on its own.
    const webResearch = !aiTurnStep && connection.ownsConversation && can.webReader
      ? config.createWebResearch?.({ agent: authMode, conversationId: appSessionId || crypto.randomUUID(), signal: c.req.raw.signal }) : undefined
    if (webResearch) finalSystemPrompt = (finalSystemPrompt || '') + webResearch.instructions
    const privateReads = privateContext ? { context: privateContext, state: privateState } : undefined
    // Choice prompts (Claude Code's AskUserQuestion, Codex's ask_user), per the agent registry.
    const injector = createChunkInjector()
    // 「ブラウザ操作」 (browser-request/tools.ts): only an agent with the operator, never in an unattended step,
    // and only while the switch is on (the factory answers undefined otherwise). It stops with the
    // turn: the member's stop here, the main process's (an administrator, a job ended, a window closed) once
    // the turn is tracked below — the preview, the facts' reads and the registration all end.
    const browserRequestAbort = new AbortController()
    const stopBrowserRequest = () => browserRequestAbort.abort()
    if (c.req.raw.signal.aborted) stopBrowserRequest(); else c.req.raw.signal.addEventListener('abort', stopBrowserRequest, { once: true })
    // Where a call that cannot run yet puts its one card (browser-request/pc-first.ts): the same id for the whole turn.
    const browserPc: BrowserPcTurn = { cardId: crypto.randomUUID(), onAppCard: part => injector.push(part) }
    const browserRequest = !aiTurnStep && connection.ownsConversation && can.browserOperator && companyId
      ? config.createBrowserRequest?.({
        companyId, conversationId: appSessionId || null, signal: browserRequestAbort.signal, pc: browserPc,
        onPlan: planId => {
          const ref: BrowserPlanCardRef = { id: planId, companyId, conversationId: appSessionId || null, planId, at: new Date().toISOString() }
          injector.push(appCardPart(BROWSER_PLAN_CARD, ref))
        },
      })
      : undefined
    // The person's press on the consultation's choice card, for a write's value naming a private folder (work.ts).
    const browserValueAsk = !aiTurnStep && connection.ownsConversation && can.choicePrompts
      ? createAskUser(config.requestInteraction, appSessionId, authMode, injector) : undefined
    // Its inspection (inspect-tool.ts): the same gates and the same signal — it reads only while this turn runs.
    const browserInspect = !aiTurnStep && connection.ownsConversation && can.browserOperator && companyId
      ? config.createBrowserInspect?.({
        companyId, conversationId: appSessionId || null, signal: browserRequestAbort.signal, companyRoot: companyRootPath || null, pc: browserPc,
        onCard: planId => {
          const ref: BrowserInspectionRef = { id: planId, companyId, conversationId: appSessionId || null, planId, at: new Date().toISOString() }
          injector.push(appCardPart(BROWSER_INSPECTION_CARD, ref))
        },
        // The app's other cards a browser tool draws (「手順ができました」: features/browser/show/company-skill.ts).
        onAppCard: part => injector.push(part),
        // A write's value naming a private folder: this turn's own words, or the person's press on the choice card.
        ownWords, files: ownWords ? referenceFiles ?? [] : [], began,
        ...(browserValueAsk ? { askPerson: (questions: ChoiceQuestion[], signal: AbortSignal) => browserValueAsk(questions, undefined, signal) } : {}),
      })
      : undefined
    // Asking for a site the company has not registered: the same gates; it opens nothing.
    const browserSiteAsk = !aiTurnStep && connection.ownsConversation && can.browserOperator && companyId
      ? config.createBrowserSiteAsk?.({ companyId, conversationId: appSessionId || null, onAppCard: part => injector.push(part) })
      : undefined
    const browserStandIn = !aiTurnStep && connection.ownsConversation && !can.browserOperator && companyId
      ? config.createBrowserStandIn?.({ companyId, conversationId: appSessionId || null, agent: authMode, pc: browserPc })
      : undefined
    // The company's sites are kept to ACB's browser only in a turn that has it: a refusal always leaves a way on.
    const companySite = companyId && config.isCompanySite && (browserInspect || browserStandIn) ? (host: string) => config.isCompanySite!(companyId, host) : undefined
    // 「確認をお願いする」 (review/tools.ts): the AI hands its work to the member and
    // stops; the accepted request becomes a part of the reply (the card, stored with it).
    const review = !aiTurnStep && connection.ownsConversation && workingDirectory
      ? createReviewTools(companyRootPath || workingDirectory, record => injector.push({ type: REVIEW_PART_TYPE, id: `review-${record.id}`, data: record }))
      : undefined
    if (review) finalSystemPrompt = (finalSystemPrompt || '') + REVIEW_INSTRUCTIONS
    // The app's commands handed to the AI (commands.md): the main window's tabs, only while this
    // consultation's company is on screen; a private folder's file names only once the consultation read it.
    const runAppCommand = config.runAppCommand
    const appCommands = !aiTurnStep && connection.ownsConversation && appSessionId && companyId && runAppCommand
      ? createAppCommandTools((commandId, args) => runAppCommand(appSessionId, companyId, commandId, args, c.req.raw.signal), companyPath => {
        if (!privateContext) return false
        const folder = privateFolderOfPath(privateContext, `${privateContext.root}/${companyPath}`)
        return !!folder && !privateState.folders.has(folder)
      })
      : undefined
    // 「もう一方の AI に聞く」 (agents/second-opinion.ts): only the agents the member's own latest
    // message names; the tool does not exist in any other turn. It stops with the turn
    // (the member's stop here, an administrator's once the turn is tracked below).
    const secondOpinionAbort = new AbortController()
    const stopSecondOpinion = () => secondOpinionAbort.abort()
    if (c.req.raw.signal.aborted) stopSecondOpinion(); else c.req.raw.signal.addEventListener('abort', stopSecondOpinion, { once: true })
    const runSecondOpinion = config.runSecondOpinion
    const namedTargets = ownWords && !aiTurnStep && connection.ownsConversation && runSecondOpinion && appSessionId && companyRootPath
      && (config.secondOpinionOffered?.(appSessionId) ?? true) ? askedTargets(authMode, messages) : []
    // The company decides first (owner decision 2026-11-02): forbidden or unknown = no tool, so
    // nothing of the company reaches the other vendor from this turn.
    const secondOpinionAllowed = config.secondOpinionAllowed
    const secondOpinionChoice = await secondOpinionTurn(namedTargets, companyId && secondOpinionAllowed ? () => secondOpinionAllowed(companyId) : undefined)
    if (secondOpinionChoice.forbidden) turnPrompt += secondOpinionForbiddenInstructions(namedTargets)
    const secondOpinion = runSecondOpinion && appSessionId && companyRootPath
      ? createSecondOpinionTools({
        asker: authMode, targets: secondOpinionChoice.targets, conversationId: appSessionId, messages, root: companyRootPath,
        notDownloaded: writeGuard?.getNotDownloaded, privateReads: privateContext ? { context: privateContext, state: privateState } : undefined,
        requestApproval: config.requestToolApproval
          ? (toolId, reason) => config.requestToolApproval!(toolId, {}, crypto.randomUUID(), appSessionId, reason).then(answer => answer.approved)
          : undefined,
        run: (target, request) => runSecondOpinion(target, request),
        budget: secondOpinionBudget, signal: secondOpinionAbort.signal,
        onAnswer: record => injector.push({ type: SECOND_OPINION_PART_TYPE, id: `second-opinion-${record.id}`, data: record }),
      })
      : undefined
    if (secondOpinion) turnPrompt += secondOpinionInstructions(secondOpinion.tools.map(t => t.target))
    // The company map (records/tools.ts): look-ups for every agent that has them, actions only where the registry says.
    // A connector's update (corporate-sales__update_deal) becomes a card of the reply, stored with it (plugin-operations.ts).
    // A person step's consultation is bound before its first tools exist; never run it unbound.
    if (requestedPluginStep && (!companyId || !appSessionId || !config.bindPluginStep
      || !await config.bindPluginStep(companyId, appSessionId, requestedPluginStep).catch(() => false))) {
      return c.json({ error: 'この手順の相談を始められませんでした。少し待ってからもう一度ためしてください。', code: 'PLUGIN_STEP_NOT_BOUND' }, 409)
    }
    // A step's run or consultation writes only inside its deliverable folder (write-guard.ts `writeArea`).
    // Asked whenever it can be (also without a write guard): whether the consultation is a step's decides the job proposal
    // tools below, and a lookup that failed must not read as "not a step" there (fails closed).
    const stepLookup: { area: string | WriteArea | null } | { failed: true } = companyId && appSessionId && config.stepWriteArea
      ? await Promise.resolve().then(() => config.stepWriteArea!(companyId, appSessionId)).then(area => ({ area }), () => ({ failed: true as const }))
      : { area: null }
    const stepArea = writeGuard && 'area' in stepLookup ? stepLookup.area : null
    // A person's consultation of a business plugin step (its first turn binds it; later ones the server lists): only the
    // app's MCP servers (agents/connection.ts `appMcpOnly`), so a site is reached through ACB's browser operation or not at
    // all, and the AI is told which (trial 12/23, hole 18). An unattended step is held tighter already. A lookup that
    // failed counts as a step's (fails closed, as for the job proposal tools below).
    const stepConsultation = !aiTurnStep && (!!requestedPluginStep || !('area' in stepLookup) || stepLookup.area !== null)
    if (stepConsultation) turnPrompt += pluginStepSiteInstruction(!!browserInspect?.work || !!browserStandIn)
    if (writeGuard && stepArea) {
      writeGuard = typeof stepArea === 'string' ? { ...writeGuard, writeArea: { folder: stepArea } }
        // A scheduled job's run: its grant's write area and, for its file reads, its read places (jobs.md).
        : { ...writeGuard, writeArea: stepArea, ...('reads' in stepArea ? { readArea: stepArea.reads } : {}) }
    }
    else if (aiTurnStep && requestedStep !== undefined && !isAiTurnStep(requestedStep)) {
      // A business plugin step's run without its deliverable folder would write unchecked: never.
      return c.json({ error: 'この AI では AI の番を自動で進められません。', code: 'AI_TURN_NOT_SUPPORTED' }, 400)
    }
    const prepared = connection.ownsConversation && can.recordsMcp && companyId && config.createRecordTools
      ? await Promise.resolve(config.createRecordTools({
        companyId, conversationId: appSessionId || crypto.randomUUID(), agent: authMode, actions: can.recordActions, companyRoot: companyRootPath || undefined,
        // A scheduled job's run, and a business plugin step's run (main's claim): its token only with the run main holds
        // (never an ordinary one, which the server would take as someone there).
        ...(requestedStep === JOB_PC_STEP || requestedStep === OUTSIDE_WORK_RUN_STEP || (!!aiTurnStep && requestedStep !== undefined && !isAiTurnStep(requestedStep)) ? { requireRun: true } : {}),
        // An expired token is issued again only where the member is present: never an unattended step or run.
        ...(!aiTurnStep && requestedStep === undefined ? { renewExpired: true } : {}),
        // The department on screen: where a request for someone else goes (records.md "Where the AI puts a request").
        department: activeDepartment?.folder ?? null,
        // How much of long minutes this turn's model is handed (minutes.md "Long minutes").
        largeContext: modelHasLargeContext(authMode, typeof modelId === 'string' ? modelId : undefined),
        // A member's proposal of a time job (jobs.md "Member proposals"): only where the member is present — never an
        // unattended run or a step's consultation (the server refuses a run-bound token too). The card is the app's own.
        jobProposals: !aiTurnStep && !requestedPluginStep && !requestedStep && 'area' in stepLookup && !stepLookup.area,
        // A turn the member started with their own words (records.md "The AI at the member's request"): only with this
        // turn's redeemed mark (`ownWords`), never an unattended run or step, a step's consultation, or a message the app
        // composed. The server drops the mark for a run's token too.
        memberTurn: ownWords !== null && !aiTurnStep && !requestedPluginStep && requestedStep === undefined && 'area' in stepLookup && !stepLookup.area,
        // This turn's own words (the redeemed marks; none for a step's run or consultation, above), for a narrowed turn's
        // own tools only: とまり's 「伝える」 decides with them (relay.ts).
        ownWords,
        // The person-side message this turn answers (an id only: とまり groups one turn's hand-offs by it).
        memberMessageId: lastMessage?.role === 'user' && typeof lastMessage.id === 'string' && lastMessage.id.length <= 200 ? lastMessage.id : null,
        // The app's own cards (app-card.ts: approval, mail draft, 「まとめて片づける案」, 「伝える」, …), never the AI's text;
        // what a card's press does is its own (its IPC and the server), never decided here.
        onAppCard: part => injector.push(part),
        onConsultationRead,
      }, c.req.raw.signal)).catch(() => ({ unavailable: 'unknown' as const })) ?? { unavailable: 'unknown' as const }
      : undefined
    const allRecords = prepared && !('unavailable' in prepared) ? prepared : undefined
    // Tools that should be there and are not (records.md "When the record tools are missing"): the AI is told why in one
    // sentence with this turn, and the reply starts with one line saying so (not when the company does not use records,
    // nor for a job's run without its run — refused below).
    const missingReason = prepared === undefined || allRecords ? null : prepared && 'unavailable' in prepared ? prepared.unavailable : 'unknown'
    if (missingReason && missingReason !== 'no-run') {
      turnPrompt += recordToolsMissingInstructions(missingReason)
      if (missingReason !== 'disabled' && !aiTurnStep) {
        injector.push({ type: RECORD_TOOLS_MISSING_PART_TYPE, id: `record-tools-missing-${crypto.randomUUID()}`, data: { reason: missingReason } })
      }
    }
    // A scheduled job's run whose run is gone (taken away just now): no turn at all.
    if ((requestedStep === JOB_PC_STEP || requestedStep === OUTSIDE_WORK_RUN_STEP) && !allRecords) {
      return c.json({ error: 'この AI では AI の番を自動で進められません。', code: 'AI_TURN_NOT_SUPPORTED' }, 400)
    }
    // An unattended step sees only the record tools it declares, and cannot call any other.
    const records = allRecords && aiTurnStep ? {
      ...allRecords,
      // A built-in step's records_create shows only the types it may make (the server refuses others too).
      specs: allRecords.specs.filter(spec => aiTurnStep.allowsRecordTool(spec.name))
        .map(spec => spec.name === 'records_create' && aiTurnStep.createTypes ? narrowCreateTypes(spec, aiTurnStep.createTypes) : spec),
      execute: (name: string, input: unknown) => (aiTurnStep.allowsRecordCall ?? aiTurnStep.allowsRecordTool)(name, input)
        ? allRecords.execute(name, input) : Promise.resolve('この自動の作業では、この道具（またはこの種類の記録）は使えません。'),
    } : allRecords
    if (records) finalSystemPrompt = (finalSystemPrompt || '') + records.instructions
    const repeatAsk = repeatAskForTurn(config.jobRepeatAsk, { unattended: !!aiTurnStep, sightings: !!sightingTurn, records, companyId, companyRoot: companyRootPath, workingDirectory }, repeatSkill)
    if (repeatAsk) turnPrompt += repeatAsk
    // 「返事の形：リッチ」 (reply-style.ts): its lines with the turn, never in an unattended step (nobody reads it). Pages go
    // to the member's 今日のフォルダ only (never synced); without one (a consultation's own window) no page line.
    // The today folder only when it is one the app could build and no folder of it, nor its ページ/, is a link (one to a
    // shared folder would have the AI write where everyone sees it: file-guards.ts linkOnTheWay).
    const todayFolder = isTodayFolderPath(requestedTodayFolder) && companyRootPath
      && !(await linkOnTheWay(companyRootPath, `${requestedTodayFolder}/${REPLY_PAGE_FOLDER}`))
      ? requestedTodayFolder : null
    if (!aiTurnStep) turnPrompt += replyStyleInstruction(replyStyle, can.richReplies, replyPageFolderOf(companyRootPath, todayFolder))
    // A consultation about a task (consultation-task.ts): new files are linked to it; a task only the
    // member sees keeps them in the member's 今日のフォルダ. Unattended steps are left as they are.
    const topicOf = () => {
      try { return companyId && appSessionId && config.consultationTopic ? taskTopicOf(config.consultationTopic(companyId, appSessionId)) : null } catch { return null }
    }
    const topicAtStart = records && !aiTurnStep ? topicOf() : null
    const topicTask = topicAtStart ? await records!.readTask(topicAtStart) : null
    if (topicTask) turnPrompt += taskTopicInstructions(topicTask, todayFolder)
    else if (records && !aiTurnStep && !topicAtStart) {
      // A topic that is not a やること (案件, 会議…; a やること not read now is named nothing): one line naming it, never its
      // contents, and only when the member reads it now (record-drop.ts).
      const topicId = (() => { try { return companyId && appSessionId ? config.consultationTopic?.(companyId, appSessionId)?.topicRecordId : undefined } catch { return undefined } })()
      turnPrompt += await readableTopicInstructions(topicId, async id => (await records.readDroppedRecord(id)) !== null)
    }
    // Records dropped on the input (record-drop.ts): read now, once, with the member's token; the summary goes
    // with this message only (it stays in the agent's own session; later turns are told to use records_get).
    const droppedIds = records && !aiTurnStep ? droppedRecordIdsOf(requestedDroppedRecords) : []
    const droppedContext = droppedIds.length > 0
      ? droppedRecordsContext(await Promise.all(droppedIds.map(id => {
        let about: string[] = []
        try { about = companyId ? config.consultationsAbout?.(companyId, id, appSessionId) ?? [] : [] } catch { /* the titles are a nicety */ }
        return records!.readDroppedRecord(id, about)
      })))
      : null
    // What the plugin screen on view says it shows (screen-context.ts): ids and field names the member reads now, a
    // member's message only (never an unattended step's turn, whatever the request says).
    const screenText = records && !aiTurnStep ? await screenContextText(requestedScreen, id => records.readScreenRecord(id)) : null
    // The screen's marks (screen-events.ts): a tool for the member's own message about the screen on view only (never a
    // step's run or its consultation, first message or later — `stepLookup` knows the consultation's step), with the plugin's own read asked of the server before a mark goes back.
    const markSaid = screenText && records && companyId && config.pluginRecordRead && !requestedPluginStep && requestedStep === undefined
      && 'area' in stepLookup && !stepLookup.area
      ? parseScreenContext(requestedScreen) : null
    const markVia = isPluginRef(requestedScreenVia) ? requestedScreenVia : null
    const turnRecords = records && markSaid?.ok && markVia && companyId && config.pluginRecordRead
      ? withScreenMarkTool(records, {
        said: markSaid.value,
        member: id => records.readScreenRecord(id),
        plugin: id => config.pluginRecordRead!(companyId, markVia, id),
        consultId: `consult-${crypto.randomUUID()}`,
        emit: data => injector.push({ type: SCREEN_EVENT_PART_TYPE, data, transient: true }),
      })
      : records
    if (turnRecords !== records) turnPrompt += SCREEN_MARK_INSTRUCTIONS
    const onFileCreated = (records || config.fileCreated) && !aiTurnStep && companyId && appSessionId
      ? (companyPath: string) => {
        try { config.fileCreated?.(companyId, appSessionId, companyPath) } catch { /* who made a file is a nicety */ }
        if (!records) return
        const task = topicOf()
        if (!task) return
        void records.linkNewFile(task, companyPath).then(async linked => {
          if (!linked) return
          const title = (task === topicTask?.id ? topicTask.title : (await records.readTask(task))?.title) ?? 'やること'
          injector.push({ type: FILE_LINKED_PART_TYPE, id: `file-linked-${crypto.randomUUID()}`, data: { path: companyPath, title } })
        }, () => {})
      }
      : undefined
    const askUser = !aiTurnStep && connection.ownsConversation && can.choicePrompts
      ? createAskUser(config.requestInteraction, appSessionId, authMode, injector) : undefined
    // Steering and next-prompt suggestions ride on the running turn.
    const turn = !aiTurnStep && appSessionId && connection.ownsConversation && (can.steering || can.promptSuggestions)
      ? chatTurns.open(appSessionId, injector, { suggestions: can.promptSuggestions && promptSuggestions !== false, wordsArrived: carryWordsFrom }) : undefined
    // Usage limits and subagent progress reach the renderer as transient data
    // parts (useChat onData), never stored in the transcript.
    // What this turn's own events say of the limit: another conversation's, or an earlier turn's, is not its end.
    let ownLimits: RateLimitSnapshot | undefined
    const onEvent = connection.ownsConversation && (can.rateLimits || can.subagentProgress)
      ? (event: AgentEvent) => {
        if (event.type === 'rate-limits') {
          if (!can.rateLimits) return
          ownLimits = event.update(ownLimits) ?? ownLimits
          const snapshot = event.update(rateLimitSnapshots.get(authMode))
          if (!snapshot) return
          rateLimitSnapshots.set(authMode, snapshot)
          injector.push({ type: RATE_LIMITS_PART_TYPE, data: snapshot, transient: true })
        } else if (can.subagentProgress) {
          injector.push({ type: AGENT_PROGRESS_PART_TYPE, data: event.progress, transient: true })
        }
      } : undefined
    // The AI action log: the agents report to config.onToolEvent; this is what only the server knows.
    // A set watch's run (its area names a run folder): the run folders below its proposals folder are named after customers, so
    // the AI action log names that folder only (jobs.md "The set watch" "The app runs it").
    const unnamedBelow = stepArea && typeof stepArea === 'object' && 'run' in stepArea && 'place' in stepArea && stepArea.place
      ? [`${stepArea.place}/.personal/${stepArea.folder}`] : undefined
    const toolEventContext = { companyId, companyRoot: companyRootPath, turnId: crypto.randomUUID(), department: activeDepartment?.folder, onFileCreated, ...(unnamedBelow ? { unnamedBelow } : {}) }
    // 「AI の囲い」: the member's sandbox for this turn (agent-sandbox.md). The API key too: its commands run as the
    // member's OS user with no sandbox of their own, so enforce degrades — stopped by 「AI を使えなくする」, else marked.
    const sandboxInput = companyId && companyRootPath
      ? await Promise.resolve(config.getAgentSandbox?.(companyId, companyRootPath)).catch(() => undefined) : undefined
    const sandboxDecision = sandboxInput ? decideTurnSandbox(sandboxInput.settings, sandboxInput.host, can.sandbox && osAbilities().enclosesCommands) : undefined
    if (sandboxDecision && sandboxDecision.mode !== 'off' && sandboxDecision.degraded) {
      // This agent / computer cannot take the sandbox (Windows, an agent without it):
      // the company decides — no AI, or record only (owner decision: record only first).
      if (sandboxDecision.onUnavailable === 'stop') {
        logWarn('agent-sandbox', 'cannot run the sandbox here; the company setting stops the AI', { agent: logCode(authMode) })
        return c.json({ error: SANDBOX_MESSAGES.unavailableStop }, 403)
      }
      logWarn('agent-sandbox', 'cannot run the sandbox here; recording only this turn', { agent: logCode(authMode) })
    }
    if (sandboxDecision?.mode === 'enforce') finalSystemPrompt = (finalSystemPrompt || '') + SANDBOX_INSTRUCTIONS
    // Sub-agents (chat-and-agents.md "Sub-agents"): when to split reading into helpers, by the turn's own tools. A turn
    // whose tools cannot be told is not told (a narrowed turn's own check may throw: it narrows).
    if (connection.ownsConversation && !aiTurnStep && can.subagents) {
      let ownTools: OwnTools | undefined
      try { ownTools = appSessionId ? config.ownToolsOf?.(appSessionId) ?? 'all' : 'all' } catch { ownTools = undefined }
      const words = ownTools ? subagentInstruction(ownTools) : undefined
      if (words) finalSystemPrompt = (finalSystemPrompt || '') + words
    }
    // A browser login kept on this PC sits next to enclosed turns only (agent-browser.md "Keeping a login on disk"):
    // asked before this turn's agent starts, and again by an agent about to fall back to running without the sandbox.
    const beforeUnenclosed = async () => {
      if (config.beforeAiTurn && !(await config.beforeAiTurn({ companyRoot: companyRootPath }))) throw new Error(BROWSER_WORDS.keptNotRemoved)
    }
    const sandbox: TurnSandbox | undefined = sandboxInput && sandboxDecision && sandboxDecision.mode !== 'off'
      ? { mode: sandboxDecision.mode, resolved: sandboxDecision.resolved, home: sandboxInput.host.home, onUnavailable: sandboxDecision.onUnavailable, beforeUnenclosed } : undefined
    const sandboxMayBeOff = sandbox?.mode === 'enforce' && (() => { try { return connection.sandboxMayBeOff?.() === true } catch { return true } })()
    if (config.beforeAiTurn && !(await config.beforeAiTurn({ sandbox, companyRoot: companyRootPath, workingDirectory, sandboxMayBeOff }).catch(() => false))) {
      turn?.end('failed')
      return c.json({ error: BROWSER_WORDS.keptNotRemoved }, 503)
    }
    // The key broker (key-broker.md K6): a token per consultation, refreshed before it runs out.
    // Never for an unattended turn (a scheduled job's, an 「AI の番」 step's: owner decision D3): no one is there, so it
    // gets no pass to the relay at all (key-broker.md "Unattended turns get no pass").
    const turnEnv = !aiTurnStep && companyId && appSessionId
      ? await Promise.resolve(config.getBrokerEnv?.({ agent: authMode, companyId, conversationId: appSessionId, department: activeDepartment?.folder ?? null })).catch(() => undefined)
      : undefined
    // Department Skills (plugins.md "Department Skills in a consultation"): an ordinary consultation only — an unattended
    // step keeps its own read places alone. A failed look hands none (the consultation goes on with the company's Skills).
    const departmentFolders = !aiTurnStep && companyRootPath && workingDirectory && requestedSkillDepartments !== undefined
      ? await Promise.resolve(config.departmentSkillFolders?.({ companyRoot: companyRootPath, workingDirectory, departments: requestedSkillDepartments })).catch(() => undefined)
      : undefined
    // The chosen Skill (plugins.md "The chosen Skill"): told by its place, and its folder handed first, so `/<name>` is that
    // one whatever else has the name, and a deeper Skill is found. A failed look is no choice.
    const chosen = !aiTurnStep && companyRootPath && workingDirectory && requestedSkill !== undefined
      ? await Promise.resolve(config.chosenSkill?.({ companyRoot: companyRootPath, workingDirectory, requested: requestedSkill })).catch(() => null) ?? null
      : null
    if (chosen) turnPrompt += chosenSkillInstruction(chosen)
    const skillFolders = chosen?.placeFolder
      ? [chosen.placeFolder, ...(departmentFolders ?? []).filter(f => f !== chosen.placeFolder)]
      : departmentFolders
    // The conversation's standing instructions go to the agent's own instructions slot; an unattended step (no member,
    // settings off) and the API key keep everything in the system message as before.
    const standingSlot = connection.ownsConversation && !aiTurnStep
    const turnSystem = standingSlot ? turnPrompt.trim() : `${finalSystemPrompt || ''}${turnPrompt}`
    const modelRequest = { ...(standingSlot && finalSystemPrompt ? { standingInstructions: finalSystemPrompt } : {}), workingDirectory, appSessionId, modelId, effort, resumeId: existingCliSessionId, references, companyFiles: companyFiles?.tools, review, appCommands, records: turnRecords, webResearch: webResearch?.tools, browserRequest, browserInspect, browserSiteAsk, browserStandIn, secondOpinion, writeGuard, privateReads, askUser, onEvent, steering: turn?.steering, onPromptSuggestion: turn?.onPromptSuggestion, toolEventContext, sandbox, turnEnv, toolStop: turnStop?.toolStopped, companySite, ...(skillFolders?.length ? { skillFolders } : {}), ...(stepConsultation ? { appMcpOnly: true } : {}), ...(shelf?.rootMarker ? { projectRootMarker: shelf.rootMarker } : {}), ...(aiTurnStep ? { unattended: { builtinTools: aiTurnStep.builtinTools, ...(aiTurnStep.over ? { over: aiTurnStep.over } : {}), ...(stepArea && typeof stepArea === 'object' && stepArea.readOutside ? { readDirs: [stepArea.readOutside] } : {}) } } : {}) }
    let usedMemo = false
    const recoveryEvent = (status: HandoffRecovery['status']) => {
      if (companyId && appSessionId) config.onRecovery?.(companyId, appSessionId, { status, usedMemo, at: new Date().toISOString() })
    }
    // A connection may refuse the turn here (a narrowed conversation the agent cannot run, or its own refusal): the
    // member reads why, and the turn and its record token end.
    let model: ReturnType<typeof connection.createChatModel>
    try { model = companyId && appSessionId && config.prepareRecovery && existingCliSessionId
      ? recoverSessionModel(connection, modelRequest, {
        prepare: () => config.prepareRecovery!(companyId, appSessionId, messages),
        started: value => { usedMemo = value; recoveryEvent('recovering') },
        session: id => {
          const session = { providerId: authMode, id, modelId }
          config.persistAgentSession?.(companyId, appSessionId, session)
          agentSessionMap.set(appSessionId, session)
        },
        finished: () => recoveryEvent('recovered'),
        failed: () => recoveryEvent('error'),
      }) : connection.createChatModel(modelRequest)
    } catch (error) { turn?.end('failed'); void records?.close(); return c.json({ error: error instanceof Error ? error.message : String(error) }, 400) }

    // API key mode: add filesystem tools
    const tools = (() => {
      if (connection.ownsConversation) return undefined
      const toolEvents = turnToolEvents(host, authMode, modelRequest)
      const places = { companyRoot: companyRootPath, allowed: config.localPaths }
      const fsTools = workingDirectory ? createFileSystemTools(workingDirectory, config.requestToolApproval, writeGuard, toolEvents, turnEnv, turnStop?.toolStopped, places) : undefined
      return fsTools
    })()

    let inputMessages = messages
    try {
      if (connection.ownsConversation) inputMessages = connection.inputMessages?.(messages, appSessionId) ?? agentInputMessages(messages, existingCliSessionId)
      else if (candidate && candidate.providerId !== authMode) inputMessages = agentInputMessages(messages)
    } catch (error) { turn?.end('failed'); void records?.close(); return c.json({ error: error instanceof Error ? error.message : String(error) }, 400) }
    const modelMessages = await convertToModelMessages(inputMessages)

    // Claude Code CLI mode with resume: send only the latest user message
    // (CLI already has the full conversation context from its session)
    // Without resume: send all messages (first request in session)
    // API key mode: prune old messages to manage context window
    let finalMessages = modelMessages
    if (connection.ownsConversation && existingCliSessionId) {
      // Resume mode: only send the latest user message
      let lastUserIdx = -1
      for (let i = finalMessages.length - 1; i >= 0; i--) {
        if (finalMessages[i].role === 'user') { lastUserIdx = i; break }
      }
      if (lastUserIdx >= 0) {
        finalMessages = [finalMessages[lastUserIdx]]
        logInfo('chat-server', 'resume mode: sending only the latest user message', { trimmedFrom: modelMessages.length })
      }
    } else if (!connection.ownsConversation) {
      const prunedMessages = pruneMessages({
        messages: modelMessages,
        // Earlier turns' thinking is not sent again: it is signed for the exact conversation before it, which the pruning
        // and the window below change, and current models refuse it then (400). This turn's own steps keep theirs (streamText).
        reasoning: 'all',
        toolCalls: 'before-last-5-messages',
        emptyMessages: 'remove',
      })

      const MAX_CONTEXT_MESSAGES = 80
      finalMessages = prunedMessages.length > MAX_CONTEXT_MESSAGES
        ? prunedMessages.slice(-MAX_CONTEXT_MESSAGES)
        : prunedMessages

      logInfo('chat-server', 'messages', { all: modelMessages.length, pruned: prunedMessages.length, windowed: finalMessages.length })
    } else {
      logInfo('chat-server', 'messages (no pruning in CLI mode)', { all: modelMessages.length })
    }

    // The dropped records' summary goes in the latest user message, before the member's words.
    if (droppedContext) finalMessages = withTextBeforeLatestUserMessage(finalMessages, droppedContext)
    if (screenText) finalMessages = withTextBeforeLatestUserMessage(finalMessages, screenText)

    // Inject images into the last user message (sent via transport body)
    if (images && images.length > 0) {
      logInfo('chat-server', 'injecting images into model messages', { images: images.length })
      for (let i = finalMessages.length - 1; i >= 0; i--) {
        if (finalMessages[i].role === 'user') {
          const userContent = finalMessages[i].content
          // Convert string content to multipart array format
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const parts: any[] = Array.isArray(userContent)
            ? [...userContent]
            : [{ type: 'text', text: userContent }]
          for (const img of images) {
            parts.push({
              type: 'image',
              image: img.data,
              mimeType: img.mediaType,
            })
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          finalMessages[i] = { ...finalMessages[i], content: parts as any }
          break
        }
      }
    }

    const activityToken = crypto.randomUUID()
    // The renderer's stop (the request's signal) or the main process's (chat-turns abort).
    const running = chatTurns.track({ appSessionId, companyId }, c.req.raw.signal, injector, arrived)
    if (running.signal.aborted) stopSecondOpinion(); else running.signal.addEventListener('abort', stopSecondOpinion, { once: true })
    if (running.signal.aborted) stopBrowserRequest(); else running.signal.addEventListener('abort', stopBrowserRequest, { once: true })
    let released = false
    const release = (outcome: 'finished' | 'failed' = 'failed', said: string | null = null) => {
      if (released) return
      released = true
      running.signal.removeEventListener('abort', abortRelease)
      running.end(said)
      turn?.end(outcome)
      // The turn's record token ends with it.
      void records?.close()
      config.onChatActivity?.(activityToken, false)
    }
    function abortRelease() { release('failed') }
    config.onChatActivity?.(activityToken, true)
    running.signal.addEventListener('abort', abortRelease, { once: true })
    // A stop that arrived while this turn was being prepared stops it now (every turn of the company is stopped).
    if (turnStop?.toolStopped('other') === 'all') chatTurns.abort(info => info.companyId === companyId, 'stopped-by-admin')
    // A job's run lost while this turn was being prepared (stage 4b-2, jobs.md "Fail closed": a renew refused, the watch's
    // window, a refused call; a correction the member stopped): main's stop found no turn to stop then, so the ceiling of
    // a run main holds is asked again now it is tracked.
    if (requestedStep !== undefined && !isAiTurnStep(requestedStep) && (!appSessionId || !config.pluginStepTools?.(appSessionId, requestedStep))) {
      chatTurns.abort(info => info.appSessionId === appSessionId, 'job-ended')
    }
    // The provider's safety system refused the turn: plain words instead of its English, and a conversation that can start
    // afresh does so once (a narrowed one's own step, `afterSafetyRefusal`). Asked by both error hooks (and for every other
    // error, e.g. a tool's bad input, which never stops a refusal after it from being handled), acted on once.
    let refused: { words: string } | undefined
    const refusalWords = (error: unknown): string | undefined => {
      if (refused) return refused.words
      let isRefusal = false
      try { isRefusal = connection.isSafetyRefusal?.(error) ?? false } catch { isRefusal = false }
      if (!isRefusal) return undefined
      let own: string | undefined
      if (appSessionId) { try { own = connection.afterSafetyRefusal?.(appSessionId) } catch { own = undefined } }
      refused = { words: own ?? SAFETY_REFUSAL_WORDS }
      logWarn('chat-server', 'turn refused by the provider\'s safety system', { conversationStartsAfresh: Boolean(own) })
      return refused.words
    }
    // The provider no longer accepts the agent's sign-in (a revoked or expired login, an account removed from the
    // company's organisation): the agent's words, which the chat answers with its sign-in card; told once.
    let signInRejected: { words: string } | undefined
    const signInTurn = { workingDirectory: workingDirectory || undefined, startedAt: Date.now() }
    const signInWords = (error: unknown): string | undefined => {
      if (signInRejected) return signInRejected.words
      let words: string | undefined
      try { words = connection.signInRejected?.(error, signInTurn) } catch { words = undefined }
      if (!words) return undefined
      signInRejected = { words }
      logWarn('chat-server', 'turn failed: the provider does not accept the sign-in')
      return words
    }
    const errorWords = (error: unknown): string | undefined => refusalWords(error) ?? signInWords(error)
    let result
    try { result = streamText({
      abortSignal: running.signal,
      maxRetries: 0,
      model,
      ...(turnSystem ? { system: turnSystem } : {}),
      messages: finalMessages,
      ...(tools ? { tools, stopWhen: stepCountIs(10) } : {}),
      // A command that failed shows its own text (bounded), not the connection's error words (ui-stream-limits.ts).
      experimental_transform: toolFailuresAsText,
      onStepFinish: ({ finishReason, usage, toolCalls, providerMetadata }) => {
        logInfo('chat-server', 'step finished', { reason: logCode(finishReason), tokens: usage.totalTokens, tools: toolCalls.length })
        if (!connection.ownsConversation && appSessionId) agentSessionMap.set(appSessionId, { providerId: authMode, id: appSessionId, modelId })
        const metadata = connection.readMetadata(providerMetadata)
        if (metadata.sessionId && appSessionId) {
          agentSessionMap.set(appSessionId, { providerId: authMode, id: metadata.sessionId, modelId })
        }
      },
      onFinish: ({ finishReason, text }) => {
        // Ended by itself, and not at the AI's usage limit (which some agents answer as an ordinary reply).
        release('finished', finishReason === 'stop' && ownLimits?.status !== 'rejected' ? text : null)
        // A turn the provider answered: its sign-in works (a rejection remembered earlier is forgotten).
        if (!signInRejected && finishReason !== 'error') { try { connection.signInAccepted?.(signInTurn) } catch { /* side information only */ } }
      },
      onAbort: () => release('failed'),
      onError: ({ error }) => {
        release()
        // A refused sign-in's words may carry the CLI's account details: logged by kind only.
        const words = errorWords(error)
        if (signInRejected && words === signInRejected.words) logWarn('chat-server', 'stream error: the provider refused the sign-in')
        else logError('chat-server', 'stream error', error)
      },
    }) } catch (error) { release(); throw error }

    // Every tool payload is bounded before it reaches the renderer (see
    // ui-stream-limits.ts): @ai-sdk/react structuredClones the whole message
    // per chunk, so unbounded image results froze the UI. CLI agents never get
    // tool parts replayed (agentInputMessages keeps only text/file), so they
    // use tight limits; api-key mode replays recent tool parts to the model and
    // keeps its already-bounded outputs verbatim.
    return limitedUIMessageStreamResponse(result, {
      ownsConversation: connection.ownsConversation,
      inject: injector,
      label: toolDisplayTransform(acbToolDisplays(turnRecords), companyRootPath || workingDirectory || undefined),
      onError: error => errorWords(error) ?? (error instanceof Error ? error.message : 'AIとの接続でエラーが発生しました。'),
    })
  }

  app.post('/api/chat', async (c) => {
    const body = await c.req.json()
    const sessionKey = body && typeof body.appSessionId === 'string' ? body.appSessionId as string : undefined
    // Words another consultation passed here (relay.ts) are this consultation's next turn, never part of one being
    // prepared or running: they wait (the tab sends them again when it ends). Every request holds its consultation from
    // here until its response runs, so the two cannot interleave.
    const last: unknown = body && Array.isArray(body.messages) ? body.messages.at(-1) : undefined
    if (last && typeof last === 'object' && isRelayedMessage(last as { id?: unknown; role?: unknown }) && sessionKey && chatTurns.isBusy(sessionKey)) {
      return c.json({ error: 'この相談の AI が作業中のため、伝える文は作業が終わってから届けます。', code: RELAY_TARGET_BUSY }, 409)
    }
    const release = sessionKey ? chatTurns.preparing(sessionKey) : () => {}
    try { return await chatTurn(c, body) } finally { release() }
  })

  // GET /api/session/:appSessionId — return CLI session ID for persistence
  // POST /api/generate-title — generate a concise title for a chat session using Haiku
  app.post('/api/generate-title', async (c) => {
    const body = await c.req.json() as GenerateTitleRequest
    const inputMessages = Array.isArray(body?.messages) ? body.messages : []
    if (inputMessages.length === 0) {
      return c.json({ error: 'No messages provided' }, 400)
    }

    // The emergency stop: no AI call; the renderer treats an error as "no title".
    if (config.oneShotAiAllowed && !config.oneShotAiAllowed()) return c.json({ error: 'stopped' } satisfies GenerateTitleResponse, 503)
    const requested = body.authMode || config.getAuthMode()
    // Anything the registry does not know gets the API connection, as it always did.
    const connection = createAgentConnection(isAgentId(requested) ? requested : 'api-key', config)
    const authenticationError = connection.authenticationError()
    if (authenticationError) return c.json({ error: authenticationError }, 401)
    const model = connection.createTitleModel({ modelId: body.modelId })

    // Build a compact transcript (cap input to keep cost minimal)
    const MAX_TRANSCRIPT_CHARS = 1500
    let transcript = ''
    for (const msg of inputMessages.slice(0, 6)) {
      const label = msg.role === 'user' ? 'ユーザー' : 'アシスタント'
      const text = (msg.content ?? '').slice(0, 600)
      const line = `${label}: ${text}\n`
      if (transcript.length + line.length > MAX_TRANSCRIPT_CHARS) break
      transcript += line
    }

    const prompt = `以下はユーザーとAIアシスタントのチャット冒頭です。この会話の話題を端的に表す日本語のタイトルを1つだけ生成してください。

要件:
- 15文字以内
- 話題の核心を捉える
- 「〜について」のような曖昧な末尾は避ける
- 引用符・前置き・説明は不要、タイトル本文のみを出力

会話:
${transcript}
タイトル:`

    try {
      const result = await generateText({ model, prompt, maxRetries: 0 })
      let title = (result.text || '').trim()
      // Strip surrounding quotes if any
      title = title.replace(/^["「『'`]+/, '').replace(/["」』'`]+$/, '').trim()
      // Take only the first line, in case the model added explanation
      title = title.split('\n')[0].trim()
      // Hard cap (allow some slack over 15 chars in case model overshoots slightly)
      if (title.length > 30) title = title.slice(0, 30)
      if (!title) {
        return c.json({ error: 'Empty title' }, 500)
      }
      return c.json({ title } satisfies GenerateTitleResponse)
    } catch (e) {
      logError('chat-server', 'generate-title failed', e)
      return c.json({ error: 'Generation failed' }, 500)
    }
  })

  // POST /api/steer — an extra instruction for the conversation's running turn.
  // Answers once it is known whether the agent read it (shared/steer.ts).
  app.post('/api/steer', async (c) => {
    const body = await c.req.json().catch(() => null) as { appSessionId?: unknown; text?: unknown } | null
    if (typeof body?.appSessionId !== 'string' || typeof body.text !== 'string') return c.json({ error: 'invalid request' }, 400)
    return c.json(await chatTurns.steer(body.appSessionId, body.text))
  })

  // GET /api/prompt-suggestion/:appSessionId — the next-prompt suggestion of
  // the latest turn; waits for it (bounded), since it follows the response.
  app.get('/api/prompt-suggestion/:appSessionId', async (c) => {
    return c.json({ suggestion: await chatTurns.suggestion(c.req.param('appSessionId')) } satisfies PromptSuggestionResponse)
  })

  app.get('/api/session/:appSessionId', (c) => {
    const id = c.req.param('appSessionId')
    const session = agentSessionMap.get(id)
    const claudeSessionId = session?.providerId === 'claude-code' ? session.id : null
    return c.json({ claudeSessionId, agentSession: session || null } satisfies SessionInfoResponse)
  })

  // DELETE /api/session/:appSessionId — clear Claude CLI session mapping (on new chat / tab close)
  app.delete('/api/session/:appSessionId', (c) => {
    const id = c.req.param('appSessionId')
    const deleted = agentSessionMap.delete(id)
    // A mark not kept on disk yet (its write failed) is tried once more, and held in memory if it still is not.
    const reads = privateReadStateIfAny(id)
    if (reads?.unkept) reads.onMarked?.()
    if (!reads?.unkept) forgetPrivateReads(id)
    chatTurns.forget(id)
    logInfo('chat-server', 'session cleared', { session: logId(id), found: deleted })
    return c.json({ success: true })
  })

  // GET /api/rate-limits?provider=claude-code|codex — the last known plan usage
  // (null until an agent reported one since the app started).
  app.get('/api/rate-limits', (c) => {
    const provider = c.req.query('provider')
    const snapshot = isAgentId(provider) && AGENTS[provider].capabilities.rateLimits ? rateLimitSnapshots.get(provider) : undefined
    return c.json({ rateLimits: snapshot ?? null } satisfies RateLimitsResponse)
  })

  // A port in 3300-3400 (distinct from tool ports 3100-3200), or the one asked for.
  const { server, port } = config.listenPort === undefined
    ? await listenOnFreePort(app.fetch, 3300, 3400)
    : await listenOnFreePort(app.fetch, config.listenPort, config.listenPort + 1)

  logInfo('chat-server', 'started on 127.0.0.1', { port })

  // `turns.abort` / `abortAll` stop running turns from the main process (monitoring M2);
  // `runningCount` lets automatic sync wait while the AI works.
  return { port, authToken, server, turns: { abort: chatTurns.abort, abortAll: chatTurns.abortAll, runningCount: chatTurns.runningCount, isRunning: chatTurns.isRunning, isBusy: chatTurns.isBusy, steerRelay: chatTurns.steerRelay } }
}

