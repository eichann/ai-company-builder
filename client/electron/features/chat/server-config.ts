// What the embedded chat server (electron/chat-server.ts) gets from the rest
// of the app: settings, the CLI and its environment, the guards (write
// access, private folders, not-downloaded folders), the read-only company
// file tools, hand-off / recovery, and the member's answers (choice prompts,
// tool approvals).

import { instructionDepartments } from '../../../../shared/core/affiliation'
import type { MyAffiliationAnswer } from '../../../../shared/types/task-settings'
import { recoveryContext } from '../../handoff/recovery-context'
import { normalizePermissionMode } from '../../../shared/permission-mode'
import type { ChatServerConfig } from '../../chat-server'
import type { ChatHistoryStore } from '../../chat-history-store'
import type { ChatSessionSummary } from '../../../shared/chat-history'
import type { AppCardPart, AppCardSink } from '../../../shared/app-card'
import type { CompanyFilesApi } from '../../company-files/api'
import { missingReasonOf, type RecordsApi } from '../../records/api'
import { createRecordTools, type ExtraRecordTools, type MyTurnBeside } from '../../records/tools'
import type { CarriedValue, KeepAnswers } from '../../../shared/browser-carried'
import { mailAttachmentReader, type MadeFrom, type PdfOfDocument, type PdfOfPage } from '../../records/mail-attachments'
import { originOfFile } from '../../private-origin'
import { privateReadStateFor } from '../../private-read-guard'
import type { RunPluginProgram } from '../plugins/programs'
import { recordToolProviders, type RecordToolProviderDeps } from '../../records/tool-providers'
import type { JobWriteArea } from '../../../shared/ai-turn-steps/job'
import type { DrivePicking } from '../google/drive'
import type { PathGuard } from '../ports'
import { CHAT_PLACE_REFUSED, createChatPlaces } from './place'
import { companyFilesInstructions, createCompanyFileTools } from '../../company-files/tools'
import { createWebResearchBudget, createWebResearchTools } from '../../web-research/tools'
import { WEB_RESEARCH_INSTRUCTIONS } from '../../../shared/web-research'
import { createAgentConnection, runSecondOpinion, runWebReader } from '../../agents/registry'
import { ConsultationReferences } from '../../consultations/service'
import type { HandoffService } from '../../handoff/service'
import type { HandoffStore } from '../../handoff/store'
import type { ClaudeCli } from '../../services/claude-cli'
import type { ConfigStore } from '../../services/config-store'
import type { AgentEventRecorder } from '../../services/agent-events'
import { secondOpinionAllowed, type AgentPolicyStore } from '../../services/agent-policy-store'
import type { AgentStop } from '../../services/agent-stop'
import type { SkillUseReporter } from '../../services/skill-use-reporter'
import type { JobRepeatAsks } from '../jobs/repeat-asks'
import type { BrokerTokenStore } from '../../services/broker-token-store'
import { agentBrokerReservedServices } from '../../../shared/agents/registry'
import type { ShellEnvironment } from '../../services/shell-env'
import { notDownloadedFolders } from '../../sync/not-downloaded'
import { readLocalPrivateSkills } from '../../sync/local-ignores'
import { departmentSkillFolders } from './department-skill-folders'
import { chosenSkill } from './chosen-skill'
import type { WriteAccessStore } from '../../write-access-store'
import type { ToolApprovals } from '../agent-interactions/ipc'
import type { ChatHistoryEvents } from '../chat-history/ipc'
import type { PrivateFolderGuards } from '../private-folders/guards'
import { buildSystemPrompt } from './system-prompt'
import type { WorkingFolders } from '../../services/working-folders'
import type { SkillShelfStore } from '../skill-shelf/store'
import { taskTopicOf, topicAfterTaskMade } from '../../../shared/consultation-task'
import type { BrowserRequestPlans } from '../../browser-request/tools'
import type { BrowserBrowsePlans, BrowserInspectPlans, BrowserWorkPlans, BrowserWritePlans } from '../../browser-request/inspect-tool'
import type { BrowserSkillDraftPlans } from '../../browser-request/skill-draft-tool'
import type { BrowserPcFirst } from '../../browser-request/pc-first'
import { createBrowserSiteAskTool, type BrowserSiteAskOffer } from '../../browser-request/site-ask-tool'
import type { HeldOutsideWork } from '../../../shared/ai-turn-steps/outside-work'
import { narrowedConnection, narrowedReadOnly, turnToolsOf, type TurnNarrowing } from './narrowed-turn'
import { thisPcNames } from '../../pc-place'
import { isWrittenFromTop } from '../../../shared/pc-path'
import { logId, logWarn } from '../../app-log'

export interface ChatServerConfigDeps {
  /** A business plugin's program, run on this PC for a consultation's AI (features/plugins/programs.ts). */
  runPluginProgram?: RunPluginProgram
  config: ConfigStore
  /** The API key in clear text (services/api-key-store.ts), read per use. */
  apiKey: () => string | undefined
  claudeCli: ClaudeCli
  /** The sign-in the app keeps for Claude Code (services/claude-sign-in.ts): told of a turn's rejected or accepted login. */
  claudeLogin?: { loginRejected(cwd: string | undefined): void; loginAccepted(startedAt: number): void }
  shellEnv: ShellEnvironment
  history: ChatHistoryStore
  handoffStore: HandoffStore
  handoffs: HandoffService
  chatHistory: ChatHistoryEvents
  writeAccess: WriteAccessStore
  privateFolders: PrivateFolderGuards
  companyFiles: CompanyFilesApi
  /** The company map for the AI: a record token per turn (records/api.ts). */
  records: RecordsApi
  /** The member's own AI changed a record in this company: the task list and 「あなたの番」 read again now (tasks-ui.md). */
  recordsChanged?: (companyId: string) => void
  toolApprovals: ToolApprovals
  /** A choice prompt in the window that owns the chat (closed with it). */
  requestInteraction: ChatServerConfig['requestInteraction']
  /** One of the app's AI commands, run in the main window (features/app-commands/ipc.ts). */
  runAppCommand?: ChatServerConfig['runAppCommand']
  /** 「ブラウザ操作」 before it can run on this PC (browser-request/pc-first.ts): every browser tool of a turn is made through it. */
  browserPc: BrowserPcFirst
  /** 「ブラウザ操作」's plans (features/browser/wire.ts): its request tool. */
  browserPlans?: BrowserRequestPlans
  /** Its read-only inspection (features/browser/inspect.ts): its tool. */
  browserInspections?: BrowserInspectPlans
  /** Its writes on the new path (features/browser/write-lines.ts): `browser_write`. */
  browserWrites?: BrowserWritePlans
  /** Its read task on a registered domain (features/browser/browse.ts): `browser_browse`. */
  browserBrowses?: BrowserBrowsePlans
  /** Its write task on a registered domain (features/browser/work.ts, step ⑤b): `browser_work`. */
  browserWorks?: BrowserWorkPlans & {
    /** A value a consultation's browser task read, by its number: its record tools take it as the task's own values do. */
    carriedValue: (companyId: string, conversationId: string, n: number) => CarriedValue | null
    /** Keeps what a 業務の関数 answered in it, for the task's own values and its records. */
    keepAnswers: (companyId: string, conversationId: string, ...answers: Parameters<KeepAnswers>) => ReturnType<KeepAnswers>
  }
  /** The member's own Skill drafts (features/browser/skill-drafts.ts): `browser_skill_draft` exists only beside `browser_work`. */
  browserSkillDrafts?: BrowserSkillDraftPlans
  /** 「サイトを使えるようにする」 (features/browser/access.ts): offered while the company uses 「ブラウザ操作」, with no site yet too. */
  browserSiteAsk?: { available(companyId: string): boolean; offer: BrowserSiteAskOffer }
  /** Cancel a conversation's pending choice cards (agent-interactions.ts). */
  cancelChoicePrompts: (appSessionId: string) => void
  /** The AI action log (services/agent-events.ts). */
  agentEvents: AgentEventRecorder
  /** The member's AI policy per company (services/agent-policy-store.ts). */
  agentPolicy: AgentPolicyStore
  /** The emergency stop (services/agent-stop.ts); absent = nothing is stopped. */
  agentStop?: Pick<AgentStop, 'prepareTurn' | 'oneShotAiAllowed'>
  /**
   * Before a turn decides its tools: this PC's registration asked again when it may have become usable
   * (features/browser/ai-switch.ts `createFreshBeforeTurn`), so the browser tools reach the next turn without a restart.
   */
  browserFreshBeforeTurn?: (companyId: string) => Promise<void>
  /** The server's URL (its host is always reachable from the sandbox). */
  serverUrl: () => string
  /** The key broker's tokens (services/broker-token-store.ts). */
  brokerTokens?: BrokerTokenStore
  /** Google Drive (features/google/drive.ts): the person's Picker; absent = no Drive tools. */
  drivePicking?: Pick<DrivePicking, 'pick'>
  /** The member's own writing-style summary beside a thread read for a reply (features/writing-style); absent = none. */
  writingStyle?: RecordToolProviderDeps['writingStyle']
  /** A scheduled job's run held for a consultation: its `job_report` (features/ai-turns/job-runs.ts); null otherwise. */
  jobReport?: (conversationId: string) => ((result: unknown) => Promise<string | null>) | null
  /** An `auto` job's run held for this consultation (クラウド実行 Level 2–3): its `job_step`; null otherwise. */
  jobStep?: (conversationId: string) => ((input: { meetingId: string; note: string }) => Promise<string | null>) | null
  /** The tools of a run held for a consultation: a correction's `correction_report`, a plugin step's `ask_person` and `arrival_read` (features/ai-turns/); none otherwise. */
  runTools?: RecordToolProviderDeps['runTools']
  /** An outside work's run held for a consultation (outside-work-runs.ts): the work its two tools reach; null otherwise. */
  outsideWork?: (conversationId: string) => HeldOutsideWork | null
  /** A scheduled job's run held for a consultation: where it may write (its deliverable area); null otherwise. */
  jobWriteArea?: (conversationId: string) => JobWriteArea | null
  /** A set watch's run held for a consultation (4b-4 PR5): its `proposal_folder` and `job_report`; null otherwise. */
  jobSetTools?: (conversationId: string) => ExtraRecordTools | null
  /** A scheduled job's run held for a consultation: the connector of its deliverable place outside (null: none); null otherwise. */
  jobDelivery?: (conversationId: string) => { connector: string | null } | null
  /** The minutes a consultation's `minutes_read` answered (a set watch's run checks its quotes against its meeting's). */
  jobMinutesRead?: (conversationId: string, recordId: string, text: string, docVersion: string | null) => void
  /** Whether a consultation's record token is bound to an execution run (records/runs.ts). */
  runBound?: (companyId: string, conversationId: string) => boolean
  /** The allowed-roots check (a Drive put reads a local file; where a turn works, with `companyFolderRefusal`). */
  paths?: PathGuard
  /**
   * null: the folder is this account's folder of the company (features/fs/company-roots.ts `companyRootRefusal`).
   * With `paths` and `generation` it decides where every turn works (place.ts); absent, every turn is refused.
   */
  companyFolderRefusal?: (companyId: string, folder: string) => Promise<string | null>
  /** The sign-in's generation (a company folder confirmed for a turn is asked again after another sign-in). */
  generation?: () => number
  /** Which Skill a consultation used (services/skill-use-reporter.ts, records.md "Which Skill"); absent = not recorded. */
  skillUses?: Pick<SkillUseReporter, 'observe'>
  /** 「毎週同じ時間にやりましょうか？」 (features/jobs/repeat-asks.ts, jobs.md "Asking after repeats (PR D)"); absent = never asked. */
  jobRepeatAsks?: Pick<JobRepeatAsks, 'turn'>
  /**
   * Working folders of companies without the shared folder (services/working-folders.ts): the
   * write guard keeps only its own rules there, and the company file tools are not offered.
   */
  workingFolders?: Pick<WorkingFolders, 'has'>
  /** What the company delivered into a working folder (features/skill-shelf/store.ts). */
  skillShelf?: Pick<SkillShelfStore, 'managedPaths' | 'turn'>
  /**
   * The member's 所属 (`services/my-affiliation.ts`): decides whose department instruction texts a working folder's turn
   * gets (owner decision 2026-12-12). Absent or not readable: the company's text only, no department's.
   */
  myAffiliation?: (companyId: string, options?: { kept?: boolean }) => Promise<MyAffiliationAnswer>
  /** Before every AI turn: a browser login kept on this PC goes first unless the turn is enclosed (agent-browser.md "Keeping a login on disk"). */
  beforeAiTurn?: ChatServerConfig['beforeAiTurn']
  /**
   * Conversations whose turn has fewer tools (features/chat/narrowed-turn.ts; とまり's: features/tomari/turn.ts, handed
   * in by main.ts). Absent = every turn is an ordinary consultation's, exactly as before.
   */
  narrowing?: TurnNarrowing
  /** The signed-in member's id (null: nobody): 「まとめて片づける案」 carries only their own records. */
  memberId?: () => string | null
  /** Which consultation made a company file (features/chat/made-files.ts): told each file a turn created. */
  madeFiles?: { note(companyId: string, conversationId: string, companyPath: string): void }
  /** An HTML document of a company folder as a PDF (features/doc-frames/pdf.ts), for a mail draft … */
  docPdf: PdfOfDocument
  /** … and what it was made from, kept for when the draft is opened again (features/outbound-mail/made-pdfs.ts). */
  madePdfs?: { note(companyId: string, sha256: string, from: MadeFrom): void }
  /** Prints a record's document for a mail draft (features/doc-frames/pdf.ts `createPagePdf`). */
  pagePdf?: PdfOfPage
  /** A Drive put of a consultation made a new file (records/tool-providers.ts): とまり's 「作ったもの」. */
  driveMade?: RecordToolProviderDeps['driveMade']
  paragraphRewrites?: RecordToolProviderDeps['paragraphRewrites']
  reminders?: RecordToolProviderDeps['reminders']
  /** 決めること in front of `records_my_turn` (features/inbox/decide-for-ai.ts), for the member signed in as the turn begins. Asked of whoever wires the app (the types); a test of something else leaves it out. */
  myTurnBeside: (companyId: string) => MyTurnBeside
  /** The records tool created a record in a consultation (its success, by id): とまり's 「作ったもの」 (owner 2026-12-17 B). */
  recordMade?: (companyId: string, conversationId: string, recordId: unknown) => void
  /** A card the record tools put into a consultation's reply (a business plugin's run opens a confirm for a mail draft: plugin-steps/runs.ts). */
  cardShown?: (conversationId: string, part: AppCardPart) => void
  /** Keep a `.personal` file's current version before the AI changes it (features/backups/ai-write-keeper.ts); false: not kept. */
  aiWriteKeeper?: { keep(root: string, file: string): Promise<boolean>; written(file: string): void }
}

function hostOf(url: string): string | undefined {
  try { return new URL(url).hostname || undefined } catch { return undefined }
}

export function createChatServerConfig(deps: ChatServerConfigDeps) {
  const startedAt = Date.now()
  // 「Web で調べる」: calls per conversation, for the app's lifetime.
  const webResearchBudget = createWebResearchBudget()
  // The tools of a conversation's turn: a narrowed one's (client/shared/turn-tools.ts), else today's.
  const toolsOf = (conversationId: string | null | undefined) => turnToolsOf(deps.narrowing, conversationId)
  const { paths, companyFolderRefusal, generation } = deps
  const keeper = deps.aiWriteKeeper
  const keepBeforeWrite = (root: string) => keeper ? { keepBeforeWrite: (file: string) => keeper.keep(root, file), wroteFile: (file: string) => keeper.written(file) } : {}
  return {
    // Where each turn works: main's places only (place.ts); without what it needs, no turn runs.
    ...(paths && companyFolderRefusal && generation ? { chatPlace: createChatPlaces({ paths, companyFolderRefusal, generation }) } : {}),
    chatPlaceRefused: CHAT_PLACE_REFUSED,
    // Every model request of a narrowed conversation goes without the tools it must not have (features/chat/narrowed-turn.ts).
    createConnection: (id, host) => narrowedConnection(createAgentConnection(id, host), id, deps.narrowing),
    getAuthMode: () => deps.config.authMode(),
    getApiKey: deps.apiKey,
    // Unset → 'auto'. A mode the user saved explicitly is kept as-is.
    getPermissionMode: () => normalizePermissionMode(deps.config.load().permissionMode),
    isClaudeCodeAuthenticated: deps.claudeCli.isInstalled,
    ...(deps.claudeLogin ? { claudeLogin: { rejected: (cwd: string | undefined) => deps.claudeLogin!.loginRejected(cwd), accepted: (startedAt: number) => deps.claudeLogin!.loginAccepted(startedAt) } } : {}),
    getClaudeCodeCliPath: deps.claudeCli.path,
    getShellEnv: deps.shellEnv.env,
    buildSystemPrompt,
    onChatActivity: (token, active) => {
      deps.handoffs.setBusy(token, active)
      // A response is over: the AI action log goes out shortly after.
      if (!active) deps.agentEvents.turnEnded()
    },
    getWriteGuard: async (companyId, root) => {
      if (deps.workingFolders?.has(root)) {
        // Nothing here reaches the push checker: only the rules that are the app's own
        // (write-guard.ts `folderKind: 'none'`). Who may change agent config: /me/capabilities.
        await deps.privateFolders.refreshAuthority(companyId, 3000)
        return {
          root,
          folderKind: 'none' as const,
          getAccess: () => undefined,
          // No shared folder, so no private folder: known empty, not unknown (a carried mark never fails closed here).
          getPrivateFolders: () => [],
          getShelfPaths: () => deps.skillShelf?.managedPaths(companyId, root) ?? [],
          getInstructionAuthority: () => deps.privateFolders.authority(companyId),
          ...keepBeforeWrite(root),
        }
      }
      const [access] = await Promise.all([
        deps.writeAccess.refresh(companyId, { timeoutMs: 3000 }),
        deps.privateFolders.refreshReadable(companyId, 3000),
        deps.privateFolders.refreshAuthority(companyId, 3000),
      ])
      if (!access) logWarn('write-access', 'unknown at chat start; edits to read-only folders are not blocked in the chat', { company: logId(companyId) })
      // getAccess reads the live cache, so a refresh during a long chat applies at once.
      return {
        root,
        getAccess: () => deps.writeAccess.get(companyId),
        getNotDownloaded: () => notDownloadedFolders(root),
        getPrivateFolders: () => deps.privateFolders.readable(companyId),
        getInstructionAuthority: () => deps.privateFolders.authority(companyId),
        getPrivateFolderView: () => deps.privateFolders.guardView(root),
        getPrivateSkills: () => readLocalPrivateSkills(root),
        ...keepBeforeWrite(root),
      }
    },
    departmentSkillFolders: input => departmentSkillFolders({ ...input, notDownloaded: notDownloadedFolders(input.companyRoot) }),
    chosenSkill: input => chosenSkill({ ...input, notDownloaded: notDownloadedFolders(input.companyRoot) }),
    // The department texts follow 所属 (owner decision 2026-12-12): the clue's department when the member belongs to it,
    // else every one of theirs; 所属 not read → none (never the whole company's in its place). Only a 所属 the server
    // confirmed now (`kept: false`): one kept from an earlier read may name a department no longer theirs.
    shelfTurn: async (companyId, root, departmentFolder) => {
      if (!deps.workingFolders?.has(root) || !deps.skillShelf) return undefined
      const answer: MyAffiliationAnswer = await (deps.myAffiliation?.(companyId, { kept: false }) ?? Promise.resolve({ state: 'unreadable' as const })).catch(() => ({ state: 'unreadable' as const }))
      const decided = instructionDepartments(answer.state === 'known' ? { state: 'known', departmentIds: answer.departmentIds } : { state: 'unreadable' },
        answer.state === 'known' ? answer.departments : [], departmentFolder ?? null)
      return deps.skillShelf.turn(companyId, root, decided.kind === 'departments' ? decided.departments.map(d => d.folder) : [])
    },
    getBrokerEnv: async ({ agent, companyId, conversationId, department }) =>
      deps.brokerTokens ? deps.brokerTokens.envFor({ companyId, conversationId, department, reservedServices: agentBrokerReservedServices(agent) }) : {},
    // 「もう一方の AI に聞く」: the company's setting from the policy (unknown = not allowed).
    secondOpinionAllowed: async companyId => secondOpinionAllowed(await deps.agentPolicy.refresh(companyId, { timeoutMs: 3000 })),
    // A narrowed turn (とまり's): no 「もう一方の AI に聞く」, not even told of it (its connection drops the tool too).
    secondOpinionOffered: conversationId => toolsOf(conversationId).secondOpinion,
    // What the AI is told about sub-agents follows the conversation's own tools (chat-and-agents.md "Sub-agents").
    ownToolsOf: conversationId => toolsOf(conversationId).ownTools,
    beforeAiTurn: deps.beforeAiTurn,
    getAgentSandbox: async (companyId, root) => {
      const policy = await deps.agentPolicy.refresh(companyId, { timeoutMs: 3000 })
      if (!policy) return undefined
      const { home, appDataDirs } = deps.agentEvents.paths()
      if (!home) return undefined
      const shellVars = deps.shellEnv.env()
      const pathVar = shellVars.PATH ?? ''
      return {
        settings: policy.sandbox,
        host: {
          home,
          companyRoot: root,
          appDataDirs,
          toolDirs: pathVar.split(process.platform === 'win32' ? ';' : ':').filter(isWrittenFromTop),
          serverHost: hostOf(deps.serverUrl()),
          // The agents' settings folders as the CLIs will see them (the env allowlist passes both names).
          agentConfigDirs: { codex: shellVars.CODEX_HOME || undefined, claude: shellVars.CLAUDE_CONFIG_DIR || undefined },
          windows: { dataDirs: { roaming: shellVars.APPDATA || undefined, local: shellVars.LOCALAPPDATA || undefined }, pcNames: thisPcNames() },
        },
      }
    },
    createCompanyFiles: (companyId, root, signal) => {
      // A company without the shared folder has no company files on the server (NO_COMPANY_FOLDER):
      // tools that always fail are not offered.
      if (root && deps.workingFolders?.has(root)) return undefined
      let notDownloaded: string[] = []
      try { notDownloaded = root ? notDownloadedFolders(root) : [] } catch { /* unknown: the instructions just do not list them */ }
      return {
        tools: createCompanyFileTools({ api: deps.companyFiles, companyId, companyRoot: root, signal }),
        instructions: companyFilesInstructions(notDownloaded),
      }
    },
    createRecordTools: async ({ companyId, conversationId, agent, actions, requireRun, memberTurn, renewExpired, companyRoot, department, largeContext, jobProposals, ownWords, memberMessageId, onAppCard: toReply, onConsultationRead }, signal) => {
      // Every card goes to the reply as before; main hears of it too (after: a failure there never loses the card).
      const onAppCard: AppCardSink | undefined = toReply && deps.cardShown
        ? part => { toReply(part); try { deps.cardShown?.(conversationId, part) } catch { /* a run's confirm never stops the reply */ } }
        : toReply
      // A turn that may only read (とまり's summing up): a read token, so nothing is written through it whatever is asked.
      const readOnly = narrowedReadOnly(deps.narrowing, conversationId, memberMessageId)
      const opened = await deps.records.openTurnFor(companyId, { conversationId, agent, scope: actions && !readOnly ? 'act' : 'read', ...(requireRun ? { requireRun } : {}), ...(memberTurn && actions && !readOnly ? { memberTurn } : {}), ...(renewExpired ? { renewExpired } : {}) })
      // No token: why, for the AI and the screen (records.md "When the record tools are missing").
      if ('missing' in opened) return { unavailable: opened.missing }
      const access = opened.access
      // Connectors' tools ride on the same token (records/tool-providers.ts: Google Drive, …).
      // A Drive put in a consultation about a やること is linked to it by the server (google-drive.md).
      const topicTask = () => taskTopicOf(deps.history.get(companyId, conversationId))
      // A company without the shared folder: its folder is the member's own working folder (Drive's words say so).
      const workingFolder = !!companyRoot && deps.workingFolders?.has(companyRoot) === true
      const tools = toolsOf(conversationId)
      const narrowed = deps.narrowing?.turnOf(conversationId) ?? null
      // Never an unattended step or run, nor a turn that only reads.
      const memberPresent = jobProposals === true && !readOnly
      const reads = narrowed?.reads?.(companyId, { conversationId, ownWords: ownWords ?? null, memberMessageId: memberMessageId ?? null, readOnly, ...(onAppCard ? { onAppCard } : {}), ...(onConsultationRead ? { onConsultationRead } : {}) })
      const toolProviders = recordToolProviders(deps, { companyId, companyRoot: companyRoot ?? null, topicTask, conversationId, ...(onAppCard ? { onAppCard } : {}), workingFolder, tools, ...(reads ? { reads } : {}), memberPresent, mayOfferWork: memberPresent && (narrowed === null || narrowed.mayOfferWork === true) })
      const onRecordChanged = deps.recordsChanged ? () => deps.recordsChanged?.(companyId) : undefined
      // A task the AI makes in a consultation without a topic becomes its topic (consultation-task.ts).
      const onRecordCreated = (made: { id: unknown; type: unknown }) => {
        try { deps.recordMade?.(companyId, conversationId, made.id) } catch { /* the made list is a nicety */ }
        const topic = topicAfterTaskMade(deps.history.get(companyId, conversationId), made)
        if (topic && deps.history.patch(companyId, conversationId, { topicRecordId: topic })) deps.chatHistory.changed({ companyId, sessionId: conversationId, kind: 'patch' })
      }
      // A mail draft's PDFs are read — an HTML document's made — here, in main, inside this consultation's company folder only.
      const readAttached = companyRoot ? mailAttachmentReader(companyRoot, deps.docPdf, signal) : undefined
      const readAttachment = companyRoot ? async (file: string) => {
        // Asked now, not from the turn's start: a folder made private meanwhile counts. A working folder has none.
        const privates = workingFolder ? [] : await deps.privateFolders.readableFresh(companyId, 3000) ?? null
        // Read and judged with no wait in between: a link moved while the server was asked cannot part the two. (A document
        // is printed meanwhile, but only from the very place its path names: no link on the way, features/doc-frames/protocol.ts.)
        const read = await readAttached!(file)
        if ('error' in read) return read
        const origin = originOfFile(companyRoot, file.trim(), privates)
        const { madeFrom, ...attached } = read
        if (madeFrom) deps.madePdfs?.note(companyId, attached.sha256, madeFrom)
        return { ...attached, ...(origin ? { origin } : {}), ...(madeFrom?.unfilled ? { unfilled: madeFrom.unfilled } : {}) }
      } : undefined
      const runPluginProgram = deps.runPluginProgram
      return createRecordTools(access, signal, { ...(runPluginProgram ? { runProgram: (pluginId, pluginLabel, program, input, runSignal) => runPluginProgram({
        companyId, conversationId, companyRoot: companyRoot ?? null, pluginId, pluginLabel, program, input, signal: runSignal,
        onPrivateRead: folder => { privateReadStateFor(conversationId).folders.add(folder) },
        ...(deps.madeFiles ? { onFileMade: companyPath => deps.madeFiles?.note(companyId, conversationId, companyPath) } : {}),
      }) } : {}), tools, companyId, conversationId, department, largeContext, onRecordChanged, onRecordCreated, onAppCard, jobProposals: jobProposals && !readOnly, memberId: deps.memberId?.() ?? null, toolProviders, readMailAttachment: readAttachment, pagePdf: deps.pagePdf,
        ...(deps.myTurnBeside ? { myTurnBeside: deps.myTurnBeside(companyId) } : {}),
        carriedValue: n => deps.browserWorks?.carriedValue(companyId, conversationId, n) ?? null,
        ...(deps.browserWorks ? { keepAnswers: answers => deps.browserWorks!.keepAnswers(companyId, conversationId, answers), answersToSites: deps.browserWorks.available() } : {}),
        ...(deps.jobMinutesRead ? { onMinutesText: (recordId: string, text: string, docVersion: string | null) => deps.jobMinutesRead?.(conversationId, recordId, text, docVersion) } : {}) })
        .catch(error => ({ unavailable: missingReasonOf(error) }))
    },
    beganEarlier: (companyId, conversationId) => { const saved = deps.history.get(companyId, conversationId); return saved !== null && !(Date.parse(saved.createdAt) >= startedAt) },
    ...(deps.madeFiles ? { fileCreated: (companyId: string, conversationId: string, companyPath: string) => deps.madeFiles?.note(companyId, conversationId, companyPath) } : {}),
    consultationTopic: (companyId, conversationId) => {
      const session = deps.history.get(companyId, conversationId)
      return session ? { topicRecordId: session.topicRecordId, topicDetached: session.topicDetached } : null
    },
    // Consultations put away count too, once the archive's index is read (until then, the live ones as before).
    consultationsAbout: (companyId, recordId, exceptConversationId) => summariesForLookup(deps.history, companyId)
      .filter(s => s.topicRecordId === recordId && s.id !== exceptConversationId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(s => s.title),
    // A narrowed turn: no 「Web で調べる」 (its words are not told either); 調べもの goes to an ordinary consultation.
    createWebResearch: ({ agent, conversationId, signal }) => (!toolsOf(conversationId).webResearch ? undefined : {
      tools: createWebResearchTools({
        budget: webResearchBudget, conversationId, signal,
        // The member's own agent, read when the call runs (CLI path, environment).
        run: (input, readerSignal) => runWebReader(agent, { input, signal: readerSignal, host: { getCli: deps.claudeCli.path, env: deps.shellEnv.env() } }, deps.config.load().helperModel),
      }),
      instructions: WEB_RESEARCH_INSTRUCTIONS,
    }),
    // 「もう一方の AI に聞く」: the other agent's own CLI and login on this computer, read when asked.
    runSecondOpinion: (target, request) => runSecondOpinion(target, {
      ...request, host: { getCli: deps.claudeCli.path, env: deps.shellEnv.env(), claudeInstalled: deps.claudeCli.isInstalled },
    }, deps.config.load().helperModel),
    createReferences: (company, id, signal, onRead) => new ConsultationReferences(deps.history, deps.handoffStore).forTurn(company, id, signal, onRead),
    prepareRecovery: (company, id, messages) => recoveryContext(deps.history.get(company, id), deps.handoffStore.read(company, id), messages),
    onRecovery: (company, id, recovery) => deps.handoffs.recordRecovery(company, id, recovery),
    persistAgentSession: (company, id, session) => {
      if (!deps.history.patch(company, id, { agentSession: session, claudeSessionId: session.providerId === 'claude-code' ? session.id : '' })) throw new Error('相談が削除されたため引き継ぎを中止しました。')
      deps.chatHistory.changed({ companyId: company, sessionId: id, kind: 'patch' })
    },
    requestInteraction: deps.requestInteraction,
    runAppCommand: deps.runAppCommand,
    // A narrowed turn: no 「ブラウザ操作」 (it goes to an ordinary consultation).
    createBrowserRequest: turn => (toolsOf(turn.conversationId).browser ? deps.browserPc.request(deps.browserPlans, turn) : undefined),
    createBrowserInspect: turn => (!toolsOf(turn.conversationId).browser ? undefined : deps.browserPc.inspect({
      inspections: deps.browserInspections, writes: deps.browserWrites, browses: deps.browserBrowses, works: deps.browserWorks, drafts: deps.browserSkillDrafts,
    }, turn)),
    createBrowserSiteAsk: turn => (toolsOf(turn.conversationId).browser && deps.browserSiteAsk?.available(turn.companyId) ? createBrowserSiteAskTool(deps.browserSiteAsk.offer, turn) : undefined),
    createBrowserStandIn: turn => (toolsOf(turn.conversationId).browser ? deps.browserPc.standIn(turn) : undefined),
    requestToolApproval: (toolName, toolInput, toolUseId, appSessionId, reason) => deps.toolApprovals.request(toolName, toolInput, toolUseId, appSessionId, reason),
    // The API key's file tools open only what the app lets this member open (chat-tools.ts `ToolPlaces`).
    localPaths: deps.paths,
    cancelInteractions: appSessionId => {
      deps.toolApprovals.cancel(appSessionId)
      deps.cancelChoicePrompts(appSessionId)
    },
    // The stop's refresh and this PC's registration are asked side by side, both before the turn decides its tools.
    prepareAgentStop: deps.agentStop || deps.browserFreshBeforeTurn ? async companyId => {
      const [stop] = await Promise.all([deps.agentStop?.prepareTurn(companyId), deps.browserFreshBeforeTurn?.(companyId).catch(() => undefined)])
      return stop ?? { toolStopped: () => null }
    } : undefined,
    isCompanySite: (companyId, host) => deps.browserPc.opensHere(companyId, host),
    oneShotAiAllowed: deps.agentStop ? () => deps.agentStop!.oneShotAiAllowed() : undefined,
    onToolEvent: event => deps.agentEvents.record(event),
    toolEventPaths: () => deps.agentEvents.paths(),
    onSkillUsed: deps.skillUses ? sighting => deps.skillUses?.observe(sighting) : undefined,
    jobRepeatAsk: deps.jobRepeatAsks ? turn => deps.jobRepeatAsks?.turn(turn) : undefined,
} satisfies Omit<ChatServerConfig, 'keepAwake'>
}

/** What of the chat server the app leaves out, and why. Everything else it hands over (`AppChatHooks`). */
type LeftToTests = keyof Pick<ChatServerConfig,
  // Where to listen: the app takes the first free port of its range; tests run in parallel and ask for any.
  | 'listenPort'
  // Whether Claude Code has a managed sandbox: read from this computer's own settings; tests say it instead.
  | 'managedSandboxPresent'
>

/** What the chat server asks of the app itself: all that `createChatServerConfig` does not already answer. */
export type AppChatHooks = Required<Omit<ChatServerConfig, keyof ReturnType<typeof createChatServerConfig> | LeftToTests>>

/**
 * The app's chat server (main.ts). Its parts are optional for a test that needs only some; the app hands over every one, so
 * one that is forgotten — the mark of a private read, a guard — does not compile instead of silently not being there.
 */
export function appChatServerConfig(deps: Required<ChatServerConfigDeps>, hooks: AppChatHooks): ChatServerConfig {
  return { ...createChatServerConfig(deps), ...hooks }
}

/** Live and archived summaries when the archive's index is read; the live ones alone until then (reading it starts). */
function summariesForLookup(history: Pick<ChatHistoryStore, 'summaries' | 'summariesWithArchived'>, companyId: string): ChatSessionSummary[] {
  try { return history.summariesWithArchived(companyId) } catch { return history.summaries(companyId) }
}
