// The local chat history (per-device, under userData) and the hand-off memos
// between agents, with their IPC.
import path from 'path'
import fs from 'fs'
import { ChatHistoryStore } from '../../chat-history-store'
import type { ChatSession } from '../../../shared/chat-history'
import { HandoffStore } from '../../handoff/store'
import { HandoffService } from '../../handoff/service'
import { writeAgentHandoff } from '../../agents/registry'
import type { ClaudeCli } from '../../services/claude-cli'
import type { ShellEnvironment } from '../../services/shell-env'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { AppLifecycle, WindowPort } from '../ports'
import { registerChatHistoryIpc } from './ipc'
import { createAutoArchive, type ConsultationUse } from './auto-archive'

export interface ChatHistoryWiring {
  userDataDir: string
  shellEnv: ShellEnvironment
  claudeCli: Pick<ClaudeCli, 'path'>
  /** False while the emergency stop turns AI outside conversations off (no memo is written). */
  aiAllowed: () => boolean
  /** Every window that may show a conversation. */
  windows: WindowPort
  onHandoffChanged: (companyId: string, sessionId: string) => void
  lifecycle: AppLifecycle
  /** A company's history read from disk (ms, conversations): the startup timeline. */
  onHistoryLoaded?: (ms: number, sessions: number) => void
  /**
   * What main knows of consultations in use (turns, runs, とまり, 「伝える」, consultation windows), for putting away
   * (auto-archive.ts). Null until main has wired them: nothing is put away before.
   */
  consultationUse?: () => ConsultationUse | null
  /** Nothing of the AI runs now (the sweep waits otherwise). */
  quiet?: () => boolean
}

/** Until main wired what runs: every consultation counts as in use. */
const ALL_IN_USE: ConsultationUse = {
  shownInWindow: () => true, aiTurnRuns: () => true, turnBusy: () => true,
  tomariWorking: () => true, tomariStarted: () => false, relayWaiting: () => true,
}

/** When the check after startup runs (memo: idle, a minute after the app started). */
const AFTER_STARTUP_MS = 60_000

async function tidyAfterStartup(history: ChatHistoryStore, handoffStore: HandoffStore): Promise<void> {
  for (const companyId of history.archivedCompanies()) {
    try { await history.reconcileArchive(companyId) } catch (error) { console.warn('[chat-history] Archive check deferred:', error instanceof Error ? error.message : error) }
  }
  try { await handoffStore.cleanupDeleted() } catch { console.warn('[handoff] Cleanup deferred: history unavailable') }
}

export function wireChatHistory(ipc: IpcRegistrar, { userDataDir, shellEnv, claudeCli, aiAllowed, windows, onHandoffChanged, lifecycle, onHistoryLoaded, consultationUse, quiet }: ChatHistoryWiring) {
  // The store asks the one decision (auto-archive.ts) right before each move, whoever asked for it (［しまう］ too).
  let archivable: (companyId: string, session: ChatSession) => boolean = () => false
  const history = new ChatHistoryStore(path.join(userDataDir, 'chat-history'), {
    onLoaded: onHistoryLoaded,
    mayArchive: (companyId, session) => archivable(companyId, session),
  })
  const facts = (): ConsultationUse => consultationUse?.() ?? ALL_IN_USE
  const autoArchive = createAutoArchive({
    history,
    use: {
      shownInWindow: id => facts().shownInWindow(id),
      aiTurnRuns: id => facts().aiTurnRuns(id),
      turnBusy: id => facts().turnBusy(id),
      tomariWorking: (c, id) => facts().tomariWorking(c, id),
      tomariStarted: (c, id) => facts().tomariStarted(c, id),
      relayWaiting: (c, id) => facts().relayWaiting(c, id),
    },
    // One notice per move: the list re-reads once (chatSummariesStore), tabs ignore it.
    archived: companyId => windows.send('chatHistory:changed', { companyId, kind: 'archive' }),
    quiet: () => quiet?.() ?? true,
  })
  archivable = autoArchive.archivable
  autoArchive.start()
  lifecycle.beforeQuit(() => autoArchive.dispose())
  const handoffStore = new HandoffStore(path.join(userDataDir, 'chat-handoffs'), history)
  const handoffs = new HandoffService(history, handoffStore, async (provider, request) => {
    const cwd = path.join(userDataDir, 'handoff-worker')
    fs.mkdirSync(cwd, { recursive: true })
    const input = { ...request, cwd, env: shellEnv.env() }
    return writeAgentHandoff(provider, input, { getCli: claudeCli.path })
  }, onHandoffChanged, { aiAllowed })
  // After startup, off its path (the archive is never read while the app starts): the archive's check, then the
  // hand-off files of deleted conversations.
  const afterStartup = setTimeout(() => { void tidyAfterStartup(history, handoffStore) }, AFTER_STARTUP_MS)
  afterStartup.unref?.()
  lifecycle.beforeQuit(() => clearTimeout(afterStartup))
  lifecycle.beforeQuit(() => handoffs.dispose())
  // History writes are coalesced and asynchronous; whatever is still pending is written now.
  lifecycle.willQuit(() => history.flushSync())
  const events = registerChatHistoryIpc(ipc, { history, handoffs, window: windows, autoArchive })
  return { history, handoffStore, handoffs, events, autoArchive }
}
