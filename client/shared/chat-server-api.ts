/**
 * The chat server's HTTP contract (electron/chat-server.ts, 127.0.0.1 only,
 * `Authorization: Bearer <token>` on every /api route). Pure types and paths:
 * the server parses requests with these shapes, and the renderer's one client
 * (src/features/chat/chatServerClient.ts) builds every URL and request from
 * them. Not IPC: the address and token come over IPC (`chat-server:getInfo` /
 * `chat-server:info`, `ChatServerInfo` in ipc-contract.ts).
 */
import type { PluginPersonStep, PluginRunStep } from './ai-turn-steps/plugin'
import type { JobRunStep } from './ai-turn-steps/job'
import type { AiTurnStep } from './ai-turn-steps/registry'
import type { AgentSession, AuthMode } from './agent'
import type { BridgeScreenContext } from './plugin-bridge-ops'
import type { RateLimitSnapshot } from './rate-limits'

export const CHAT_SERVER_PATHS = {
  /** POST: one turn, answered as an AI SDK UI message stream. */
  chat: '/api/chat',
  /** POST {@link SteerRequest} → {@link SteerResponse} (shared/steer.ts). */
  steer: '/api/steer',
  /** GET → {@link PromptSuggestionResponse}; waits (bounded) for the CLI's suggestion. */
  promptSuggestion: (appSessionId: string) => `/api/prompt-suggestion/${encodeURIComponent(appSessionId)}`,
  /** GET → {@link SessionInfoResponse}; DELETE forgets the conversation's native session. */
  session: (appSessionId: string) => `/api/session/${encodeURIComponent(appSessionId)}`,
  /** GET → {@link RateLimitsResponse}. */
  rateLimits: (provider: string) => `/api/rate-limits?provider=${encodeURIComponent(provider)}`,
  /** POST {@link GenerateTitleRequest} → {@link GenerateTitleResponse}. */
  generateTitle: '/api/generate-title',
} as const

/**
 * What the renderer sends with every `/api/chat` request next to `messages`
 * (DefaultChatTransport's `body`). Optional fields are left out when unset.
 */
export interface ChatRequestOptions {
  authMode?: AuthMode
  /** The conversation's current native session (provider-tagged); null = start fresh. */
  agentSession?: AgentSession | null
  workingDirectory?: string
  companyId?: string
  /** The company checkout root: the chat's write guard judges paths relative to it. */
  companyRootPath?: string
  activeDepartment?: { name: string; folder: string }
  /** The member's 今日のフォルダ now (today-folder.ts; only an app-built path is used): where a task only they see keeps new files. */
  todayFolder?: string
  /** The departments whose Skills the consultation lists (the shown one first, then 所属; department-skills.ts). Main checks each. */
  skillDepartments?: string[]
  /**
   * The Skill the member chose to run, by its place (company-relative `<place>/.claude/skills/<name>`; chosen-skill.ts):
   * `/<name>` then means exactly that one, and a deeper Skill's folder is handed too. Main checks it on disk. Absent (an
   * older renderer) = `/<name>` alone, as before.
   */
  skill?: { path: string }
  /**
   * Records the member dropped on the input since the last message (record-drop.ts): main reads each
   * once, with the member's record token, and gives the AI their summary with this message only.
   */
  droppedRecordIds?: string[]
  /**
   * What the plugin screen on view says it shows (`screen.context`, plugin-bridge-ops.ts): ids and field names only.
   * Main checks it again and tells the AI only what the member reads now.
   */
  screenContext?: BridgeScreenContext
  /** The plugin whose screen said it: main asks the server what that plugin reads before a mark goes back (screen-events.ts). */
  screenVia?: { pluginId: string; version: string }
  /** 「返事の形」 of the consultation (reply-style.ts): only 'rich' is sent; absent = the plain reply. */
  replyStyle?: 'rich'
  modelId?: string
  effort?: string
  /** The member's setting (Settings → 入力候補); absent = on. */
  promptSuggestions?: boolean
  appSessionId?: string
  /** Persisted Claude CLI session id (resume after a restart; older histories). */
  claudeSessionId?: string
  /** Images attached to this message (base64, no data: prefix). */
  images?: Array<{ mediaType: string; data: string }>
  /** Files dropped from the file tree, read by the agent before answering. */
  referenceFiles?: string[]
  /**
   * An unattended 「AI の番」 step (ai-turns.md): only that step's tools; absent for every member's own turn.
   * A business plugin's step is `<pluginId>__<step>` (plugin-steps.md): its tools are what main's claim holds.
   */
  aiTurnStep?: AiTurnStep | PluginRunStep | JobRunStep
  /**
   * The business plugin's person step this consultation was started from (plugin-steps.md): main
   * binds the consultation to it on the server before the turn (its AI's plugin power is that step's).
   */
  pluginStep?: PluginPersonStep
  /**
   * 「本人の頼み」 (own-words.ts): the marks main issued at the person's presses for the words of this request's last
   * message (one, or one per message that waited for the turn). Redeemed once by the chat server; absent = not theirs.
   */
  ownWordsMarks?: string[]
}

export interface SteerRequest { appSessionId: string; text: string }

export interface PromptSuggestionResponse { suggestion: string | null }

export interface SessionInfoResponse {
  /** The Claude CLI session id when the native session is Claude Code's. */
  claudeSessionId: string | null
  agentSession: AgentSession | null
}

export interface RateLimitsResponse { rateLimits: RateLimitSnapshot | null }

export interface GenerateTitleRequest {
  /** The start of the conversation, greeting left out (the server reads up to 6). */
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
  authMode?: AuthMode
  modelId?: string
}

export interface GenerateTitleResponse { title?: string; error?: string }
