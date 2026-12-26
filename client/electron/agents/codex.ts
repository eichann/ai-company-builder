import { logCode, logErrorName, logInfo, logWarn } from '../app-log'
import { osAbilities } from '../os-abilities'
import { startReferenceMcp } from '../consultations/mcp'
import { COMPANY_FILES_SERVER, startCompanyFilesMcp } from '../company-files/tools'
import { REVIEW_SERVER, startReviewMcp } from '../review/tools'
import { APP_COMMANDS_SERVER, startAppCommandsMcp } from '../app-commands/tools'
import { RECORDS_SERVER, startRecordsMcp } from '../records/tools'
import { WEB_RESEARCH_SERVER, startWebResearchMcp } from '../web-research/tools'
import { SECOND_OPINION_SERVER, startSecondOpinionMcp } from './second-opinion'
import { BROWSER_REQUEST_SERVER } from '../../shared/browser-plans'
import { BROWSER_BROWSE_TOOL, browserBrowseSchema } from '../browser-request/inspect-tool'
import { MissingAgentSession } from './recovery'
import type { AgentInteraction } from '../../shared/agent-interaction'
import { readQuestions, describePermissions } from './codex-interactions'
import { CODEX_LOGIN_HELP, CODEX_WINDOWS_UNSUPPORTED } from '../../shared/agent'
import type { LanguageModel } from 'ai'
import crypto from 'node:crypto'
import os from 'node:os'
import type { CodexModel, CodexStatus } from '../../shared/agent'
import type { AgentConnection, AgentHostConfig } from './connection'
import { CodexRpc, CodexRpcUnanswered, type RpcMessage } from './codex-rpc'
import { CODEX_NO_SUBAGENTS, CODEX_TEXT_OVERRIDES } from './codex-overrides'
import { startLoopbackMcp } from './loopback-mcp'
import { CODEX_ASK_USER_INSTRUCTIONS, codexAskUserTool } from './choice-tools'
import { CHOICE_TIMEOUT_MS, CODEX_CHOICE_SERVER, CODEX_CHOICE_TOOL } from '../../shared/choice-prompt'
import { fromCodexRateLimits } from '../../shared/rate-limits'
import type { SteerTarget } from './steering'
import { turnToolEvents } from './tool-events'
import { codexToolCall, recordCodexApproval, recordCodexItem } from './codex-tool-events'
import { categorizeTool } from '../../shared/agent-events'
import { AGENT_STOP_MESSAGES } from '../../shared/agent-stop'
import { COMPANY_SITE_WORDS, opensCompanySite } from '../../shared/company-site-tools'
import { checkInstalledCodex, type CodexVersionCheck } from './codex-version'
import { withoutBrokerEnv } from '../../shared/broker-env'
import { carryPrivateReads, decidePrivateCommand, decidePrivateTurn, foldersNamedFrom, noteToolInput, noteToolResult, privateConfirmMessage, privateFoldersToHold, privateUnheldMessage, recordPrivateTurnConsent } from '../private-read-guard'
import { agentShortLabel } from '../../shared/agents/registry'
import { CODEX_SANDBOX_PROFILE, SANDBOX_MESSAGES, codexSandboxConfig } from '../../shared/agents/sandbox-policy'
import { compactionTokens } from '../../shared/agents/context-compaction'

type Model = Extract<LanguageModel, { specificationVersion: 'v3' }>
type StreamResult = Awaited<ReturnType<Model['doStream']>>
type Part = StreamResult['stream'] extends ReadableStream<infer T> ? T : never
type Usage = Extract<Part, { type: 'finish' }>['usage']
type Request = Parameters<AgentConnection['createChatModel']>[0]
/** A Codex turn stopped because it came to read a private folder (private-read-guard.ts `decidePrivateTurn`). */
export const CODEX_PRIVATE_READ_STOP = 'この相談で非公開フォルダの内容を読んだため、ここで止めました。続けるときは、もう一度送ってください（公開の場所への書き込みや外部への送信をしてよいか、先に確認します）。'
/** The member did not allow a marked Codex conversation to go on. */
export const CODEX_PRIVATE_READ_DECLINED = '許可されなかったため、Codex はこの依頼を進めていません。'

export type CodexTransport = Pick<CodexRpc, 'initialize' | 'request' | 'send' | 'close' | 'onMessage' | 'onFailure'>
type RpcFactory = (env: Record<string, string>, overrides?: string[]) => CodexTransport
const defaultRpc: RpcFactory = (env, overrides) => new CodexRpc(env, overrides)
// The version floor applies to the member's CLI; an injected transport (tests) has none to check.
const noVersionCheck: CodexVersionCheck = async () => ({ ok: true })
const versionCheckFor = (createRpc: RpcFactory) => createRpc === defaultRpc ? checkInstalledCodex : noVersionCheck
type Config = AgentHostConfig
interface NativeModel { model: string; displayName: string; hidden?: boolean; isDefault: boolean; supportedReasoningEfforts: { reasoningEffort: string }[]; defaultReasoningEffort: string }
interface NativeUsage { inputTokens: number; outputTokens: number; cachedInputTokens: number; reasoningOutputTokens: number }
interface TokenUsage { last: NativeUsage; total: NativeUsage; modelContextWindow?: number }
/**
 * Each model's context window as Codex reported it (`thread/tokenUsage/updated` `modelContextWindow`), for this app run:
 * 「とまりが覚え直すまでの長さ」 is held below it (context-compaction.ts; before the first report the registry's assumed one).
 */
const codexContextWindows = new Map<string, number>()
/** Test seam: forget the windows seen. */
export function resetCodexContextWindows() { codexContextWindows.clear() }
const emptyUsage = (): Usage => ({ inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: undefined, text: undefined, reasoning: undefined } })

export async function readCodexModels(rpc: CodexTransport): Promise<CodexModel[]> {
  const models: CodexModel[] = []
  let cursor: string | null = null
  do {
    const page: { data: NativeModel[]; nextCursor?: string | null } = await rpc.request('model/list', { cursor, limit: 100 })
    models.push(...page.data.filter(m => !m.hidden).map(m => ({ id: m.model, label: m.displayName, efforts: m.supportedReasoningEfforts.map(e => e.reasoningEffort), defaultEffort: m.defaultReasoningEffort, isDefault: m.isDefault })))
    cursor = page.nextCursor ?? null
  } while (cursor)
  return models
}
export async function requireChatGPT(rpc: CodexTransport) {
  const result = await rpc.request<{ account: { type: string } | null }>('account/read', { refreshToken: false })
  if (result.account?.type !== 'chatgpt') throw new Error('CodexにChatGPTアカウントでログインしてください。ターミナルで codex login を実行後、再確認してください。')
}
export async function getCodexStatus(env: Record<string, string>, platform?: NodeJS.Platform, checkVersion: CodexVersionCheck = checkInstalledCodex): Promise<CodexStatus> {
  if (!osAbilities(platform).runsCodex) return { unsupported: true, available: false, authenticated: false, models: [], error: CODEX_WINDOWS_UNSUPPORTED }
  let rpc: CodexRpc | undefined
  let authenticated = false
  try {
    const version = await checkVersion(env)
    if (!version.ok) return { available: false, authenticated: false, models: [], error: version.message }
    rpc = new CodexRpc(env)
    await rpc.initialize()
    await requireChatGPT(rpc)
    authenticated = true
    return { available: true, authenticated, models: await readCodexModels(rpc) }
  } catch (error) {
    return { available: !!rpc, authenticated, models: [], error: `${error instanceof Error ? error.message : String(error)}\n${CODEX_LOGIN_HELP}` }
  } finally { rpc?.close() }
}

function createModel(config: Config, request: Request, title = false, createRpc: RpcFactory = defaultRpc, checkVersion: CodexVersionCheck = versionCheckFor(createRpc)): Model {
  const model: Model = {
    specificationVersion: 'v3', provider: 'codex', modelId: request.modelId || 'default', supportedUrls: { 'image/*': [/^data:/] },
    async doGenerate(options) {
      const { stream } = await model.doStream(options)
      const reader = stream.getReader()
      let text = ''
      let finish: Extract<Part, { type: 'finish' }> | undefined
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.type === 'text-delta') text += value.delta
        if (value.type === 'error') throw value.error
        if (value.type === 'finish') finish = value
      }
      if (!finish) throw new Error('Codexから完了応答を受け取れませんでした。')
      return { content: [{ type: 'text', text }], warnings: [], usage: finish.usage, finishReason: finish.finishReason, providerMetadata: finish.providerMetadata }
    },
    async doStream(options) {
      if (!osAbilities().runsCodex) throw new Error(CODEX_WINDOWS_UNSUPPORTED)
      let referenceMcp: Awaited<ReturnType<typeof startReferenceMcp>> | undefined
      let companyFilesMcp: Awaited<ReturnType<typeof startCompanyFilesMcp>> | undefined
      let reviewMcp: Awaited<ReturnType<typeof startReviewMcp>> | undefined
      let appCommandsMcp: Awaited<ReturnType<typeof startAppCommandsMcp>> | undefined
      let recordsMcp: Awaited<ReturnType<typeof startRecordsMcp>> | undefined
      let webResearchMcp: Awaited<ReturnType<typeof startWebResearchMcp>> | undefined
      let secondOpinionMcp: Awaited<ReturnType<typeof startSecondOpinionMcp>> | undefined
      let browserStandInMcp: Awaited<ReturnType<typeof startLoopbackMcp>> | undefined
      let askMcp: Awaited<ReturnType<typeof startLoopbackMcp>> | undefined
      // ask_user calls Codex has started and not yet asked (oldest first): links the card to its tool row.
      const askItems: string[] = []
      // While the member answers, the turn's own time limit is paused.
      let waitingForMember = 0
      let rpc: CodexTransport | undefined
      const interactionAbort = new AbortController()
      const pendingInteractions = new Map<string, AbortController>()
      let ended = false
      let threadId: string | undefined
      let turnId: string | undefined
      let controller: ReadableStreamDefaultController<Part>
      const openText = new Set<string>()
      const tools = new Map<string, string>()
      let tokenUsage: TokenUsage | undefined
      // The model this turn runs on (once chosen), for its context window.
      let selectedModel: string | undefined
      // 「とまりが覚え直すまでの長さ」: とまり's session only, never a title.
      const compaction = title ? undefined : request.contextCompaction
      let timeout: ReturnType<typeof setTimeout> | undefined
      // The AI action log for this turn (shared/agent-events.ts); titles run no tools.
      const toolEvents = title ? undefined : turnToolEvents(config, 'codex', request)
      const emit = (part: Part) => { if (!ended) controller.enqueue(part) }
      // Plan usage for the header meter (shared/rate-limits.ts). Updates are sparse.
      const reportRateLimits = (snapshot: unknown) => {
        if (!title && request.onEvent) request.onEvent({ type: 'rate-limits', update: previous => fromCodexRateLimits(snapshot, previous) })
      }
      // What this conversation read from private folders (private-read-guard.ts); never for a title. See `stopForPrivateRead`.
      const privateReads = title ? undefined : request.privateReads
      const privateTurn = () => privateReads ? decidePrivateTurn(privateReads.state, agentShortLabel('codex')) : { ask: false as const }
      // Extra instructions while the turn runs: `turn/steer` adds input to the
      // active turn (it fails once that turn is over → sent as a new message).
      const steerTarget: SteerTarget | undefined = !title && request.steering ? {
        async send(text, accepted) {
          if (ended || !rpc || !threadId || !turnId) return 'not-delivered'
          // Words relayed in may have marked the conversation just now (chat-turns.ts `wordsArrived`): they are not pushed
          // into a turn that can no longer be asked; the turn stops and they go as the next turn, which asks first.
          if (privateTurn().ask) { stopForPrivateRead(); return 'not-delivered' }
          try {
            await rpc.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text, text_elements: [] }] })
          } catch (error) {
            logWarn('codex', 'turn/steer failed', { error: logErrorName(error) })
            // No answer came (a timeout, a closed connection): Codex may have taken it.
            return error instanceof CodexRpcUnanswered ? 'not-delivered-unconfirmed' : 'not-delivered'
          }
          accepted()
          return 'delivered'
        },
      } : undefined
      const steerable = () => { if (steerTarget && turnId && !ended) request.steering!.attach(steerTarget) }
      const finish = (error?: Error) => {
        if (ended) return
        if (steerTarget) request.steering!.detach(steerTarget)
        if (error) emit({ type: 'error', error })
        ended = true
        toolEvents?.close()
        interactionAbort.abort()
        clearTimeout(timeout)
        options.abortSignal?.removeEventListener('abort', abort)
        referenceMcp?.close()
        companyFilesMcp?.close()
        reviewMcp?.close()
        appCommandsMcp?.close()
        recordsMcp?.close()
        webResearchMcp?.close()
        browserStandInMcp?.close()
        secondOpinionMcp?.close()
        askMcp?.close()
        rpc?.close()
        controller.close()
      }
      const armTimeout = () => {
        clearTimeout(timeout)
        if (!ended && waitingForMember === 0) timeout = setTimeout(() => finish(new Error('Codexの応答がタイムアウトしました。')), title ? 90_000 : 15 * 60_000)
      }
      const whileMemberAnswers = async <T>(wait: () => Promise<T>): Promise<T> => {
        waitingForMember++; clearTimeout(timeout)
        try { return await wait() } finally { waitingForMember--; armTimeout() }
      }
      // The emergency stop (agent-stop.md): Codex cannot refuse one call of a kind, so a stopped
      // kind's approval is declined and a stopped kind that starts anyway ends the whole turn.
      const stoppedKindOf = (toolName: string) => title ? null : request.toolStop?.(categorizeTool(toolName)) ?? null
      /** The app ends the turn at once and says why under what was answered so far. */
      function stopTurn(why: 'stopped-by-admin' | 'private-read' | 'company-site', said: string) {
        if (threadId && turnId) rpc?.send({ id: `interrupt-${turnId}`, method: 'turn/interrupt', params: { threadId, turnId } })
        for (const id of openText) emit({ type: 'text-end', id })
        openText.clear()
        const id = `${why}-${crypto.randomUUID()}`
        emit({ type: 'text-start', id })
        emit({ type: 'text-delta', id, delta: `\n\n※ ${said}` })
        emit({ type: 'text-end', id })
        emit({ type: 'finish', finishReason: { unified: 'other', raw: why }, usage: emptyUsage(), providerMetadata: { codex: { sessionId: threadId || '' } } })
        finish()
      }
      const stopForAdmin = (kind: Exclude<ReturnType<typeof stoppedKindOf>, null>) => {
        if (ended) return
        logInfo('codex', 'turn stopped: stopped by an administrator', { kind: logCode(kind) })
        stopTurn('stopped-by-admin', AGENT_STOP_MESSAGES.toolRefused(kind === 'all' ? null : kind))
      }
      // Private content → public places (private-read-guard.ts `decidePrivateTurn`): Codex's own writes and commands pass
      // no hook of the app, so a conversation marked as having read a private folder asks before the turn goes on, and
      // a turn that comes to read one (a command, a company file, another consultation's words, words relayed in) is
      // stopped at once, visibly; the next turn asks. Never for a title.
      function stopForPrivateRead() {
        if (ended) return
        logInfo('codex', 'turn stopped: the conversation read a private folder')
        stopTurn('private-read', CODEX_PRIVATE_READ_STOP)
      }
      function abort() {
        if (threadId && turnId) rpc?.send({ id: `interrupt-${turnId}`, method: 'turn/interrupt', params: { threadId, turnId } })
        finish(new Error('応答を停止しました。'))
      }
      const askInteraction = async (message: RpcMessage, body: AgentInteraction) => {
        const controller = new AbortController()
        const cancel = () => controller.abort()
        const id = String(message.id)
        pendingInteractions.set(id, controller)
        interactionAbort.signal.addEventListener('abort', cancel, { once: true })
        try {
          const answer = await whileMemberAnswers(() => config.requestInteraction!(body, request.appSessionId!, controller.signal))
          return { answer, closed: controller.signal.aborted }
        } finally {
          pendingInteractions.delete(id)
          interactionAbort.signal.removeEventListener('abort', cancel)
        }
      }
      const answerRequest = async (message: RpcMessage) => {
        const params = message.params || {}
        // Marked meanwhile (an app tool, words relayed in): nothing more is allowed in this turn.
        if (privateTurn().ask) {
          const decisions = params.availableDecisions as unknown[] | undefined
          rpc?.send({ id: message.id, result: message.method === 'item/permissions/requestApproval' ? { permissions: {}, scope: 'turn' } : { decision: !decisions || decisions.includes('decline') ? 'decline' : 'cancel' } })
          stopForPrivateRead()
          return
        }
        if (message.method === 'item/commandExecution/requestApproval' || message.method === 'item/fileChange/requestApproval') {
          const approvalTool = message.method === 'item/commandExecution/requestApproval' ? 'Bash' : 'Write'
          if (stoppedKindOf(approvalTool)) {
            // Refused without asking the member; recorded as stopped.
            toolEvents?.decide(typeof params.itemId === 'string' ? params.itemId : undefined, approvalTool === 'Bash' ? { tool: 'Bash', input: { command: params.command } } : { tool: 'Write' }, 'stopped')
            const decisions = params.availableDecisions as unknown[] | undefined
            rpc?.send({ id: message.id, result: { decision: !decisions || decisions.includes('decline') ? 'decline' : 'cancel' } })
            return
          }
          // A command to run outside the enclosure that may read a private folder, in a conversation not marked yet: the
          // member is asked before it runs (one question, for the command and what may follow it; owner decision 2026-12-17).
          const command = typeof params.command === 'string' ? params.command : Array.isArray(params.command) ? params.command.join(' ') : ''
          const commandCwd = typeof params.cwd === 'string' ? params.cwd : request.workingDirectory
          const privateAsk = approvalTool === 'Bash' && privateReads
            ? decidePrivateCommand(privateReads.context, privateReads.state, command, commandCwd, agentShortLabel('codex')) : { ask: false as const }
          const asked = !title && !!config.requestToolApproval
          const approved = !title && config.requestToolApproval
            ? await config.requestToolApproval(approvalTool, params, crypto.randomUUID(), request.appSessionId, privateAsk.ask ? privateConfirmMessage(privateAsk) : undefined)
            : { approved: false }
          // Stopped while the member was deciding: declined after all.
          if (approved.approved && stoppedKindOf(approvalTool)) {
            toolEvents?.decide(typeof params.itemId === 'string' ? params.itemId : undefined, approvalTool === 'Bash' ? { tool: 'Bash', input: { command: params.command } } : { tool: 'Write' }, 'stopped')
            approved.approved = false
          } else recordCodexApproval(toolEvents, message.method, params, { asked, approved: approved.approved })
          // Marked while the member was deciding (another tool, words relayed in): declined, and the turn stops.
          if (privateTurn().ask) {
            const declinable = params.availableDecisions as unknown[] | undefined
            rpc?.send({ id: message.id, result: { decision: !declinable || declinable.includes('decline') ? 'decline' : 'cancel' } })
            stopForPrivateRead()
            return
          }
          const decisions = params.availableDecisions as unknown[] | undefined
          const decision = approved.approved && (!decisions || decisions.includes('accept')) ? 'accept'
            : !decisions || decisions.includes('decline') ? 'decline' : 'cancel'
          // It runs now and may read a private folder: marked (kept), and allowed for the rest of the conversation.
          if (privateAsk.ask && decision === 'accept' && privateReads) {
            const named = foldersNamedFrom(privateReads.context, command, commandCwd)
            if (named.length > 0) for (const folder of named) privateReads.state.folders.add(folder)
            else carryPrivateReads(privateReads.state)
            recordPrivateTurnConsent(privateReads.state)
          }
          rpc?.send({ id: message.id, result: { decision } })
        } else if (message.method === 'item/permissions/requestApproval') {
          // More permissions (to read or write past the enclosure) may reach a private folder: anything counts.
          const privateAsk = privateReads ? decidePrivateCommand(privateReads.context, privateReads.state, '*', request.workingDirectory, agentShortLabel('codex')) : { ask: false as const }
          if (privateAsk.ask) {
            const allowed = !title && config.requestToolApproval && request.appSessionId
              ? await whileMemberAnswers(() => config.requestToolApproval!('Codex', {}, crypto.randomUUID(), request.appSessionId, privateConfirmMessage(privateAsk)))
              : { approved: false }
            if (ended) return
            if (!allowed.approved || !privateReads) { rpc?.send({ id: message.id, result: { permissions: {}, scope: 'turn' } }); return }
          }
          const description = describePermissions(params.permissions, params.reason, params.cwd)
          const { answer, closed } = !title && request.appSessionId && config.requestInteraction
            ? await askInteraction(message, description) : { answer: { approved: false }, closed: false }
          if (ended || closed) return
          if (privateTurn().ask) { rpc?.send({ id: message.id, result: { permissions: {}, scope: 'turn' } }); stopForPrivateRead(); return }
          const requested = params.permissions as Record<string, unknown>
          const permissions = description.supported && 'approved' in answer && answer.approved
            ? Object.fromEntries(Object.entries(requested).filter(([, value]) => value != null)) : {}
          // Given: it may read a private folder now — marked (kept), and allowed for the rest of the conversation.
          if (privateAsk.ask && privateReads && Object.keys(permissions).length > 0) {
            carryPrivateReads(privateReads.state)
            recordPrivateTurnConsent(privateReads.state)
          }
          rpc?.send({ id: message.id, result: { permissions, scope: 'turn' } })
        } else if (message.method === 'item/tool/requestUserInput') {
          if (title || !request.appSessionId || !config.requestInteraction) { abort(); return }
          const questions = readQuestions(params.questions)
          const { answer, closed } = await askInteraction(message, { kind: 'questions', questions })
          if (ended || closed) return
          if (!('answers' in answer)) { abort(); return }
          const answers = Object.fromEntries(questions.map(q => [q.id, { answers: [answer.answers[q.id]] }]))
          rpc?.send({ id: message.id, result: { answers } })
        } else if (message.method === 'mcpServer/elicitation/request') {
          rpc?.send({ id: message.id, result: { action: 'decline' } })
        } else {
          rpc?.send({ id: message.id, error: { code: -32601, message: `Unsupported request: ${message.method}` } })
        }
      }
      const stream = new ReadableStream<Part>({
        start(c) {
          controller = c
          emit({ type: 'stream-start', warnings: [] })
          options.abortSignal?.addEventListener('abort', abort, { once: true })
          if (options.abortSignal?.aborted) { abort(); return }
          armTimeout()
          void (async () => {
            // Too old a CLI: a plain notice instead of a protocol error later.
            const version = await checkVersion(config.getShellEnv())
            if (!version.ok) throw new Error(version.message)
            if (ended) return
            // Already marked: the member decides before Codex starts (it cannot be asked per write later).
            const asked = privateTurn()
            if (asked.ask) {
              const answer = config.requestToolApproval && request.appSessionId
                ? await whileMemberAnswers(() => config.requestToolApproval!('Codex', {}, crypto.randomUUID(), request.appSessionId, privateConfirmMessage(asked)))
                : { approved: false }
              if (ended) return
              if (!answer.approved) throw new Error(`${asked.message}${CODEX_PRIVATE_READ_DECLINED}`)
              recordPrivateTurnConsent(privateReads!.state)
            }
            // Not marked: the private folders are kept unreadable for this turn (the thread's permission profile below), so
            // a command that reads one asks first (`answerRequest`). Not known which they are: asked now instead.
            const held = privateReads && request.workingDirectory ? privateFoldersToHold(privateReads.context, privateReads.state) : []
            const askUnheld = async () => {
              const message = privateUnheldMessage(agentShortLabel('codex'))
              const answer = config.requestToolApproval && request.appSessionId
                ? await whileMemberAnswers(() => config.requestToolApproval!('Codex', {}, crypto.randomUUID(), request.appSessionId, privateConfirmMessage({ message })))
                : { approved: false }
              if (ended) return false
              if (!answer.approved) throw new Error(`${message}${CODEX_PRIVATE_READ_DECLINED}`)
              // It may read one now, unseen: marked (kept with the consultation), and allowed for the rest of it.
              carryPrivateReads(privateReads!.state)
              recordPrivateTurnConsent(privateReads!.state)
              return true
            }
            if (held === null && !(await askUnheld())) return
            // The key broker's variables for this consultation (turnEnv) replace any of the same names.
            // A working folder has no `.git`: without this Codex reads only the folder it starts in.
            const rootOverride = request.projectRootMarker ? [`project_root_markers=${JSON.stringify([request.projectRootMarker])}`] : []
            // A title is text only: the shell and the other tools are off for its process, so this AI turn (which
            // runs without the company sandbox) cannot read a file of this PC (agent-browser.md "Keeping a login on disk").
            rpc = createRpc({ ...withoutBrokerEnv(config.getShellEnv()), ...request.turnEnv }, title ? [...rootOverride, ...CODEX_TEXT_OVERRIDES] : rootOverride)
            rpc.onFailure = error => finish(error)
            rpc.onMessage = message => {
              if (ended) return
              if (message.id !== undefined && message.method) { void answerRequest(message).catch(e => finish(e)); return }
              const p = message.params || {}
              if (p.threadId && threadId && p.threadId !== threadId) return
              if (message.method === 'serverRequest/resolved') pendingInteractions.get(String(p.requestId))?.abort()
              if (message.method === 'turn/started') { turnId = (p.turn as { id: string }).id; steerable() }
              if (message.method === 'thread/tokenUsage/updated') {
                tokenUsage = p.tokenUsage as TokenUsage
                const window = tokenUsage?.modelContextWindow
                if (selectedModel && typeof window === 'number' && window > 0) codexContextWindows.set(selectedModel, window)
              }
              if (message.method === 'account/rateLimits/updated') reportRateLimits(p.rateLimits)
              if (message.method === 'item/agentMessage/delta') {
                const id = String(p.itemId)
                if (!openText.has(id)) { openText.add(id); emit({ type: 'text-start', id }) }
                emit({ type: 'text-delta', id, delta: String(p.delta || '') })
              }
              if (message.method === 'item/started' || message.method === 'item/completed') {
                const item = p.item as { id: string; type: string; text?: string; command?: string; aggregatedOutput?: string; status?: string; server?: string; tool?: string; result?: unknown; arguments?: unknown }
                const stopCall = message.method === 'item/started' ? codexToolCall(item) : undefined
                const stoppedKind = stopCall ? stoppedKindOf(stopCall.tool) : null
                if (stopCall && stoppedKind) {
                  toolEvents?.decide(item.id, stopCall, 'stopped')
                  stopForAdmin(stoppedKind)
                  return
                }
                // Told only once it has begun: the turn ends, and the member is told that it may have opened.
                if (stopCall && !title && !ended && opensCompanySite(stopCall.tool, stopCall.input, request.companySite)) {
                  toolEvents?.decide(item.id, stopCall, 'guard-denied')
                  logInfo('codex', 'turn stopped: another tool on a site the company registered')
                  stopTurn('company-site', COMPANY_SITE_WORDS.stopped)
                  return
                }
                recordCodexItem(toolEvents, message.method, item)
                // What a command read (private-read-guard.ts): its words before it runs, the paths its output names after.
                if (privateReads && item.type === 'commandExecution') {
                  const itemCwd = (item as { cwd?: unknown }).cwd
                  const cwd = typeof itemCwd === 'string' ? itemCwd : request.workingDirectory
                  if (message.method === 'item/started') noteToolInput(privateReads.context, privateReads.state, 'Bash', { command: item.command ?? '' }, cwd)
                  else noteToolResult(privateReads.context, privateReads.state, 'Bash', item.aggregatedOutput ?? '')
                }
                // Codex's re-summary is an item (`thread/compacted` is deprecated, and 0.167.0 no longer sent it: measured 2026-11-30).
                if (item.type === 'contextCompaction' && message.method === 'item/completed') {
                  try { compaction?.onCompacted?.({}) } catch { /* side information only */ }
                }
                if (item.type === 'agentMessage' && message.method === 'item/completed') {
                  if (!openText.has(item.id)) {
                    emit({ type: 'text-start', id: item.id }); emit({ type: 'text-delta', id: item.id, delta: item.text || '' })
                  }
                  emit({ type: 'text-end', id: item.id }); openText.delete(item.id)
                }
                const appTool = item.type === 'mcpToolCall' && (item.server === 'acb_consultations' || item.server === COMPANY_FILES_SERVER || item.server === REVIEW_SERVER || item.server === APP_COMMANDS_SERVER || item.server === RECORDS_SERVER || item.server === WEB_RESEARCH_SERVER || item.server === SECOND_OPINION_SERVER || item.server === BROWSER_REQUEST_SERVER || item.server === CODEX_CHOICE_SERVER)
                if (appTool && item.server === CODEX_CHOICE_SERVER && item.tool === CODEX_CHOICE_TOOL) {
                  if (message.method === 'item/started' && !tools.has(item.id)) askItems.push(item.id)
                  else if (message.method === 'item/completed') { const at = askItems.indexOf(item.id); if (at >= 0) askItems.splice(at, 1) }
                }
                const name = appTool ? `mcp__${item.server}__${item.tool}` : ({ commandExecution: 'Bash', fileChange: 'Write', mcpToolCall: 'MCP', webSearch: 'WebSearch' } as Record<string, string>)[item.type]
                if (name) {
                  if (!tools.has(item.id)) {
                    tools.set(item.id, name)
                    emit({ type: 'tool-call', toolCallId: item.id, toolName: name, input: JSON.stringify(appTool ? item.arguments : item), providerExecuted: true, dynamic: true })
                  }
                  if (message.method === 'item/completed') emit({ type: 'tool-result', toolCallId: item.id, toolName: name, result: JSON.parse(JSON.stringify(appTool ? item.result : item)), isError: item.status === 'failed' || item.status === 'declined', dynamic: true })
                }
              }
              if (message.method === 'turn/completed') {
                const turn = p.turn as { status: string; error?: { message: string } }
                if (turn.status !== 'completed') { finish(new Error(turn.error?.message || `Codex: ${turn.status}`)); return }
                for (const id of openText) emit({ type: 'text-end', id })
                const last = tokenUsage?.last
                const usage: Usage = last ? { inputTokens: { total: last.inputTokens, noCache: last.inputTokens - last.cachedInputTokens, cacheRead: last.cachedInputTokens, cacheWrite: undefined }, outputTokens: { total: last.outputTokens, text: undefined, reasoning: last.reasoningOutputTokens } } : emptyUsage()
                emit({ type: 'finish', finishReason: { unified: 'stop', raw: 'completed' }, usage,
                  providerMetadata: { codex: { sessionId: threadId || '', ...(tokenUsage ? { tokenUsage: JSON.parse(JSON.stringify(tokenUsage)) } : {}) } } })
                finish()
              }
              if (message.method === 'error' && p.willRetry !== true) finish(new Error((p.error as { message?: string })?.message || 'Codexでエラーが発生しました。'))
              // Marked during this turn (by the item above, an app tool, or words relayed in): stop before anything more.
              if (!ended && privateTurn().ask) stopForPrivateRead()
            }
            if (!title && request.references) referenceMcp = await startReferenceMcp(request.references)
            if (!title && request.companyFiles && !ended) companyFilesMcp = await startCompanyFilesMcp(request.companyFiles)
            if (!title && request.review && !ended) reviewMcp = await startReviewMcp(request.review)
            if (!title && request.appCommands && !ended) appCommandsMcp = await startAppCommandsMcp(request.appCommands)
            if (!title && request.records && !ended) recordsMcp = await startRecordsMcp(request.records)
            if (!title && request.webResearch && !ended) webResearchMcp = await startWebResearchMcp(request.webResearch)
            if (!title && request.secondOpinion && !ended) secondOpinionMcp = await startSecondOpinionMcp(request.secondOpinion)
            // The one browser tool of an agent that cannot operate a site (browser-request/pc-first.ts), under the name it has for the other.
            const standIn = request.browserStandIn
            if (!title && standIn && !ended) {
              browserStandInMcp = await startLoopbackMcp(BROWSER_REQUEST_SERVER, [{ name: BROWSER_BROWSE_TOOL, description: standIn.description, inputSchema: browserBrowseSchema.shape, execute: args => standIn.execute(args) }])
            }
            const askUser = request.askUser
            if (!title && askUser && !ended) {
              askMcp = await startLoopbackMcp(CODEX_CHOICE_SERVER, [codexAskUserTool(
                (questions, toolCallId, signal) => whileMemberAnswers(() => askUser(questions, toolCallId, signal)),
                () => askItems.shift(),
                interactionAbort.signal,
              )], { toolTimeoutSec: Math.ceil(CHOICE_TIMEOUT_MS / 1000) + 60 })
            }
            if (ended) { referenceMcp?.close(); companyFilesMcp?.close(); reviewMcp?.close(); appCommandsMcp?.close(); recordsMcp?.close(); webResearchMcp?.close(); secondOpinionMcp?.close(); browserStandInMcp?.close(); askMcp?.close(); return }
            await rpc.initialize()
            await requireChatGPT(rpc)
            // The full snapshot once per turn; `account/rateLimits/updated` follows as usage changes.
            if (!title && request.onEvent) void rpc.request<{ rateLimits?: unknown }>('account/rateLimits/read').then(r => reportRateLimits(r?.rateLimits), () => {})
            const models = await readCodexModels(rpc)
            const selected = request.modelId ? models.find(m => m.id === request.modelId) : models.find(m => m.isDefault) || models[0]
            if (!selected) throw new Error('選択したCodexモデルが利用できません。モデルを選び直してください。')
            const effort = title ? (selected.efforts.includes('low') ? 'low' : selected.defaultEffort) : request.effort || selected.defaultEffort
            if (!selected.efforts.includes(effort)) throw new Error('このCodexモデルは選択したeffortに対応していません。')
            selectedModel = selected.id
            const compactionLimit = compaction ? compactionTokens('codex', compaction.length, codexContextWindows.get(selected.id)) : undefined
            // The conversation's standing instructions first, then this turn's (chat-server.ts): developer instructions take both, every turn.
            const system = [request.standingInstructions, ...options.prompt.filter(m => m.role === 'system').map(m => m.content)].filter(Boolean).join('\n') + (askMcp ? CODEX_ASK_USER_INSTRUCTIONS : '')
            // A title is text only: every MCP server the member configured is disabled one by one, as the one-shots do
            // (an empty table would merge with the user's configuration; agent-browser.md "Keeping a login on disk").
            // A business plugin step's consultation (`appMcpOnly`) the same: only the app's servers below, so a site is
            // reached through ACB's browser operation or not at all.
            const memberServersOff = title || request.appMcpOnly
              ? Object.fromEntries(Object.keys((await rpc.request<{ config?: { mcp_servers?: Record<string, unknown> } }>('config/read', { includeLayers: false }))?.config?.mcp_servers ?? {}).map(name => [name, { enabled: false }]))
              : {}
            if (ended) return
            // Normal chats work within their company workspace; no directory means no write grant.
            const mcpServers = {
              ...memberServersOff,
              ...(referenceMcp ? { acb_consultations: referenceMcp.config } : {}),
              ...(companyFilesMcp ? { [COMPANY_FILES_SERVER]: companyFilesMcp.config } : {}),
              ...(reviewMcp ? { [REVIEW_SERVER]: reviewMcp.config } : {}),
              ...(appCommandsMcp ? { [APP_COMMANDS_SERVER]: appCommandsMcp.config } : {}),
              ...(recordsMcp ? { [RECORDS_SERVER]: recordsMcp.config } : {}),
              ...(webResearchMcp ? { [WEB_RESEARCH_SERVER]: webResearchMcp.config } : {}),
              ...(secondOpinionMcp ? { [SECOND_OPINION_SERVER]: secondOpinionMcp.config } : {}),
              ...(browserStandInMcp ? { [BROWSER_REQUEST_SERVER]: browserStandInMcp.config } : {}),
              ...(askMcp ? { [CODEX_CHOICE_SERVER]: askMcp.config } : {}),
            }
            // 「AI の囲い」 enforce (agent-sandbox.md): the app's permission profile
            // instead of the legacy `sandbox` mode (any legacy mode switches profiles off).
            const sandboxed = !title && !!request.workingDirectory && request.sandbox?.mode === 'enforce'
            const holding = !title && Array.isArray(held) ? held : []
            // With the app's web research, Codex's own web search is off for this thread.
            const threadConfig = {
              ...(Object.keys(mcpServers).length > 0 ? { mcp_servers: mcpServers } : {}),
              // No sub-agents: their calls would go past the emergency stop's check and the action log (codex-overrides.ts).
              ...(title ? {} : CODEX_NO_SUBAGENTS),
              ...(webResearchMcp ? { web_search: 'disabled' } : {}),
              ...(sandboxed ? holdingPrivate(codexSandboxConfig(request.sandbox!.resolved), holding) : holding.length > 0 ? holdingPrivate({}, holding) : {}),
              // 「とまりが覚え直すまでの長さ」, counted over the whole context (design §4-4); thread/start and thread/resume both take it.
              ...(compactionLimit ? { model_auto_compact_token_limit: compactionLimit, model_auto_compact_token_limit_scope: 'total' } : {}),
            }
            const legacySandbox = sandboxed || holding.length > 0 ? {} : { sandbox: !title && request.workingDirectory ? 'workspace-write' : 'read-only' }
            const params = { ...(Object.keys(threadConfig).length > 0 ? { config: threadConfig } : {}), model: selected.id, modelProvider: 'openai', cwd: request.workingDirectory || os.tmpdir(), ...legacySandbox, approvalPolicy: title ? 'never' : 'on-request', approvalsReviewer: 'user', developerInstructions: system || undefined }
            const result = await rpc.request<{ thread: { id: string }; activePermissionProfile?: { id?: unknown } | null }>(request.resumeId ? 'thread/resume' : 'thread/start', request.resumeId ? { ...params, threadId: request.resumeId, excludeTurns: true } : { ...params, ephemeral: title }).catch(error => {
              if (request.resumeId && error instanceof Error && error.message.trim() === `no rollout found for thread id ${request.resumeId}`) throw new MissingAgentSession(request.resumeId)
              throw error
            })
            threadId = result.thread.id
            emit({ type: 'response-metadata', id: threadId })
            // Codex answers nothing about the limit in force (no read-back), so it stays unknown.
            if (compactionLimit) { try { compaction?.onSetting?.({ state: 'unknown', requestedTokens: compactionLimit, cause: 'agent-cannot-answer' }) } catch { /* side information only */ } }
            // Self-check: Codex says which profile is in force. Anything else (an older
            // Codex, a config that overrides it) means the sandbox is not running.
            if (sandboxed && (result.activePermissionProfile?.id ?? null) !== CODEX_SANDBOX_PROFILE) {
              logWarn('agent-sandbox', 'Codex did not apply the permission profile; following the company setting', { onUnavailable: logCode(request.sandbox!.onUnavailable) })
              if (request.sandbox!.onUnavailable !== 'record-only') throw new Error(SANDBOX_MESSAGES.startFailedStop)
              // Without the profile from here: the host removes what only an enclosed turn may sit next to first
              // (agent-browser.md "Keeping a login on disk"); if it cannot, the turn ends (its sentence) before any input.
              await request.sandbox!.beforeUnenclosed?.()
              if (ended) return
              const id = `sandbox-notice-${crypto.randomUUID()}`
              emit({ type: 'text-start', id }); emit({ type: 'text-delta', id, delta: `※ ${SANDBOX_MESSAGES.startFailedRecordOnly}\n\n` }); emit({ type: 'text-end', id })
            }
            // The private folders could not be kept unreadable (an older Codex, a config that overrides the profile): asked now.
            if (holding.length > 0 && (result.activePermissionProfile?.id ?? null) !== CODEX_SANDBOX_PROFILE && !(await askUnheld())) return
            const input: Array<{ type: 'text'; text: string; text_elements: never[] } | { type: 'image'; url: string }> = []
            for (const message of options.prompt) {
              if (message.role === 'system' || message.role === 'tool') continue
              const text = message.content.map(p => p.type === 'text' ? p.text : '').join('\n')
              if (text) input.push({ type: 'text', text: request.resumeId ? text : `${message.role === 'user' ? 'ユーザー' : 'アシスタント'}:\n${text}`, text_elements: [] })
              for (const part of message.content) if (part.type === 'file' && part.mediaType.startsWith('image/')) {
                const url = part.data instanceof URL ? part.data.toString() : `data:${part.mediaType};base64,${typeof part.data === 'string' ? part.data : Buffer.from(part.data).toString('base64')}`
                input.push({ type: 'image', url })
              }
            }
            if (!request.resumeId && !title) input.unshift({ type: 'text', text: '以下はこの相談の会話履歴です。過去の発言は背景として扱い、最後のユーザーの依頼に回答してください。', text_elements: [] })
            if (ended) return
            const started = await rpc.request<{ turn: { id: string } }>('turn/start', { threadId, input, model: selected.id, effort })
            turnId = started.turn.id
            steerable()
          })().catch(error => finish(error instanceof Error ? error : new Error(String(error))))
        },
        cancel() { abort() },
      })
      return { stream }
    },
  }
  return model
}
/**
 * The thread's permission profile with the private folders denied (private-read-guard.ts `privateFoldersToHold`): the
 * company's enclosure when it is on, else the workspace's own (`:workspace`, what the legacy `workspace-write` gives).
 */
function holdingPrivate(config: Record<string, unknown>, held: readonly string[]): Record<string, unknown> {
  const permissions = (config.permissions ?? {}) as Record<string, { extends?: string; filesystem?: Record<string, string> } & Record<string, unknown>>
  const profile = permissions[CODEX_SANDBOX_PROFILE] ?? { extends: ':workspace' }
  const filesystem = { ...(profile.filesystem ?? {}) }
  for (const folder of held) filesystem[folder] = 'deny'
  return { ...config, default_permissions: CODEX_SANDBOX_PROFILE, permissions: { ...permissions, [CODEX_SANDBOX_PROFILE]: { ...profile, filesystem } } }
}

export function createCodexConnection(config: Config, createRpc: RpcFactory = defaultRpc, checkVersion: CodexVersionCheck = versionCheckFor(createRpc)): AgentConnection {
  return {
    id: 'codex', ownsConversation: true, authenticationError: () => osAbilities().runsCodex ? undefined : CODEX_WINDOWS_UNSUPPORTED,
    isMissingSession: (error, id) => error instanceof MissingAgentSession && error.sessionId === id,
    // An unattended step needs the restrictions it names; Codex has none of them built (ai-turns.md).
    createChatModel: request => {
      if (request.unattended) throw new Error('Codex: unattended AI turns are not supported')
      // No turn without its own tools is built for Codex (registry `dropsOwnTools`): never run as if they were gone.
      if (request.ownTools !== undefined && request.ownTools !== 'all') throw new Error('Codex: a turn without its own tools is not supported')
      return createModel(config, request, false, createRpc, checkVersion)
    },
    createTitleModel: request => createModel(config, request || {}, true, createRpc, checkVersion),
    readMetadata(metadata) {
      const value = metadata?.codex as { sessionId?: string } | undefined
      return { sessionId: value?.sessionId }
    },
  }
}
