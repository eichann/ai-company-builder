import type { AgentSession, AuthMode } from '../../../shared/agent'
import type { ChatRequestOptions } from '../../../shared/chat-server-api'
import type { PluginPersonStep, PluginRunStep } from '../../../shared/ai-turn-steps/plugin'
import type { JobRunStep } from '../../../shared/ai-turn-steps/job'
import type { AiTurnStep } from '../../../shared/ai-turn-steps/registry'
import type { ReplyStyle } from '../../../shared/reply-style'
import { skillDepartmentsFor } from '../../../shared/department-skills'
import type { ScreenNow } from '../../shared/lib/screenContext'

type Ref<T> = { current: T }

/** Where each `/api/chat` body field comes from: refs, read when the request is made. */
export interface ChatRequestSources {
  authMode: Ref<AuthMode>
  agentSession: Ref<AgentSession | null | undefined>
  workingDirectory: Ref<string | undefined>
  companyId: Ref<string | undefined>
  companyRootPath: Ref<string | undefined>
  activeDepartment: Ref<{ name: string; folder: string } | undefined>
  /** The member's 今日のフォルダ, asked at request time (main uses it only in a consultation about a task only they see). */
  todayFolder?: Ref<(() => string | null) | undefined>
  /** The member's own (所属) department folders, asked at request time: with the shown one, the departments whose Skills are listed. */
  ownDepartments?: Ref<(() => readonly string[]) | undefined>
  modelId: Ref<string | undefined>
  effort: Ref<string>
  /** 「返事の形」 of this consultation (ModelMenu): only a rich one is sent. */
  replyStyle?: Ref<ReplyStyle>
  /** Settings → 入力候補; off → the CLI is not asked for a suggestion. */
  promptSuggestions: () => boolean
  appSessionId: Ref<string | null>
  claudeSessionId: Ref<string | null>
  /** Consumed by the request that carries them. */
  pendingImages: Ref<Array<{ mediaType: string; data: string }>>
  pendingFilePaths: Ref<string[]>
  /** 「本人の頼み」: main's marks for this request's message (shared/own-words.ts), consumed by the request that carries them. */
  pendingOwnWordsMarks?: Ref<string[]>
  /** Records dropped on the input (record-drop.ts): main reads each once for this request's message. */
  pendingRecordIds?: Ref<string[]>
  /** An unattended 「AI の番」 step: consumed by the one automatic request (ai-turns.md). */
  aiTurnStep?: Ref<AiTurnStep | PluginRunStep | JobRunStep | null>
  /** A business plugin's person step the consultation was started from: consumed by its first request (plugin-steps.md). */
  pluginStep?: Ref<PluginPersonStep | null>
  /** The Skill the member chose to run, by its place: consumed by the request that runs it (plugins.md "The chosen Skill"). */
  chosenSkill?: Ref<{ path: string } | null>
  /** What the plugin screen on view says it shows now (screenContext.ts): sent with every member's message, not consumed. */
  screenNow?: () => ScreenNow | null
  /** The frame this request's say came from (null: none): the turn's marks go back to it only. Set by every request. */
  screenTarget?: Ref<symbol | null>
  /** Which conversation the hand-off memo of this turn belongs to (read in onFinish). */
  handoffRequest: Ref<{ companyId: string; sessionId: string; provider: AuthMode } | null>
}

/**
 * The body DefaultChatTransport sends next to `messages`. Side effects, in
 * this order and exactly once per request: creates the app session id if
 * there is none yet, consumes the pending images, reference files and dropped records, and
 * records which conversation the turn's hand-off belongs to.
 */
export function buildChatRequestBody(s: ChatRequestSources): ChatRequestOptions {
  const body: ChatRequestOptions = {
    authMode: s.authMode.current,
    agentSession: s.agentSession.current,
    workingDirectory: s.workingDirectory.current,
    companyId: s.companyId.current,
    companyRootPath: s.companyRootPath.current,
    activeDepartment: s.activeDepartment.current || undefined,
    modelId: s.modelId.current,
    effort: s.effort.current,
    promptSuggestions: s.promptSuggestions(),
  }
  const todayFolder = s.todayFolder?.current?.()
  if (todayFolder) body.todayFolder = todayFolder
  const skillDepartments = skillDepartmentsFor(body.activeDepartment?.folder, s.ownDepartments?.current?.() ?? [])
  if (skillDepartments.length > 0) body.skillDepartments = skillDepartments
  if (s.replyStyle?.current === 'rich') body.replyStyle = 'rich'
  // Ensure app session ID exists (eagerly create on first request)
  if (!s.appSessionId.current) {
    s.appSessionId.current = crypto.randomUUID()
  }
  body.appSessionId = s.appSessionId.current
  // Include persisted Claude CLI session ID for resume after restart
  if (s.claudeSessionId.current) {
    body.claudeSessionId = s.claudeSessionId.current
  }
  if (s.pendingImages.current.length > 0) {
    body.images = s.pendingImages.current
    s.pendingImages.current = []
  }
  if (s.pendingFilePaths.current.length > 0) {
    body.referenceFiles = s.pendingFilePaths.current
    s.pendingFilePaths.current = []
  }
  if (s.pendingRecordIds && s.pendingRecordIds.current.length > 0) {
    body.droppedRecordIds = s.pendingRecordIds.current
    s.pendingRecordIds.current = []
  }
  if (s.pendingOwnWordsMarks && s.pendingOwnWordsMarks.current.length > 0) {
    body.ownWordsMarks = s.pendingOwnWordsMarks.current
    s.pendingOwnWordsMarks.current = []
  }
  if (s.screenTarget) s.screenTarget.current = null
  if (s.aiTurnStep?.current) {
    body.aiTurnStep = s.aiTurnStep.current
    s.aiTurnStep.current = null
  } else {
    // A member's message only (an unattended step's turn is not about the screen on view).
    const screen = s.screenNow?.()
    if (screen) {
      body.screenContext = screen.context
      body.screenVia = screen.via
      if (s.screenTarget) s.screenTarget.current = screen.frame
    }
  }
  if (s.pluginStep?.current) {
    body.pluginStep = s.pluginStep.current
    s.pluginStep.current = null
  }
  if (s.chosenSkill?.current) {
    body.skill = s.chosenSkill.current
    s.chosenSkill.current = null
  }
  s.handoffRequest.current = s.companyId.current && s.appSessionId.current ? { companyId: s.companyId.current, sessionId: s.appSessionId.current, provider: s.authMode.current } : null
  return body
}
