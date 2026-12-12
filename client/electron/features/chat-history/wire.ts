// The local chat history (per-device, under userData) and the hand-off memos
// between agents, with their IPC — each account's own (security review 2026-12-13 item 4): the consultations, the
// ones put away, the hand-off memos and the AI's resume ids live under `chat-history/accounts/<owner>/` and
// `chat-handoffs/accounts/<owner>/` (`ownerFolderName`: server × account, electron/account-scope.ts). What is handed
// out (`history`, `handoffStore`, `handoffs`) always reaches the account signed in last; before anyone signed in a call
// fails. History written before it had an owner is set aside once (`setAsideUnowned`), never given to whoever signs
// in next: the files stay on this computer, read by nobody.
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
import { createAutoArchive, type AutoArchive, type ConsultationUse } from './auto-archive'
import { forwardToCurrent } from '../../account-scope'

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
  /** The time the unowned history is set aside under (tests fix it). */
  now?: () => Date
  /** Whether the signed-in account may open a company's history (chat-history/ipc.ts `mayOpen`). */
  mayOpen?: (companyId: string) => Promise<boolean>
}

/** Where each account's history lives, under `chat-history/` and `chat-handoffs/`. */
const ACCOUNTS = 'accounts'
/** Where history from before it had an owner is set aside (`<userData>/chat-history-unowned/<time>/…`). */
export const UNOWNED_HISTORY_DIR = 'chat-history-unowned'
export const NOT_SIGNED_IN_HISTORY = 'ログインしてから相談を開いてください。'

/**
 * History an older app wrote straight under `chat-history/` and `chat-handoffs/` (by company only, whoever was signed
 * in): moved once, as it is, to `chat-history-unowned/<time>/`, so it is nobody's — not the next person's to sign in.
 * Nothing is deleted; a move that fails leaves the files where they are (no account reads there either).
 */
export function setAsideUnowned(userDataDir: string, now: Date): string | null {
  let target: string | null = null
  for (const name of ['chat-history', 'chat-handoffs']) {
    const dir = path.join(userDataDir, name)
    let entries: string[]
    try { entries = fs.readdirSync(dir).filter(e => e !== ACCOUNTS) } catch { continue }
    if (entries.length === 0) continue
    target ??= path.join(userDataDir, UNOWNED_HISTORY_DIR, now.toISOString().replace(/[:.]/g, '-'))
    const into = path.join(target, name)
    fs.mkdirSync(into, { recursive: true, mode: 0o700 })
    for (const entry of entries) {
      try { fs.renameSync(path.join(dir, entry), path.join(into, entry)) } catch (error) {
        console.warn('[chat-history] Could not set aside a history file without an owner:', error instanceof Error ? error.message : 'unknown')
      }
    }
  }
  if (target) console.log('[chat-history] History without an owner set aside; no account reads it')
  return target
}

/** One account's history, its hand-offs and (while it is the current account) its putting away. */
interface AccountHistory {
  history: ChatHistoryStore
  handoffStore: HandoffStore
  handoffs: HandoffService
  autoArchive: AutoArchive | null
  archivable: (companyId: string, session: ChatSession) => boolean
  afterStartup: ReturnType<typeof setTimeout>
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

export function wireChatHistory(ipc: IpcRegistrar, { userDataDir, shellEnv, claudeCli, aiAllowed, windows, onHandoffChanged, lifecycle, onHistoryLoaded, consultationUse, quiet, now, mayOpen }: ChatHistoryWiring) {
  setAsideUnowned(userDataDir, (now ?? (() => new Date()))())
  const facts = (): ConsultationUse => consultationUse?.() ?? ALL_IN_USE
  const accounts = new Map<string, AccountHistory>()
  let current: AccountHistory | null = null

  function open(owner: string): AccountHistory {
    const known = accounts.get(owner)
    if (known) return known
    const own = {} as AccountHistory
    own.archivable = () => false
    // The store asks the one decision (auto-archive.ts) right before each move, whoever asked for it (［しまう］ too).
    own.history = new ChatHistoryStore(path.join(userDataDir, 'chat-history', ACCOUNTS, owner), {
      onLoaded: onHistoryLoaded,
      mayArchive: (companyId, session) => own.archivable(companyId, session),
    })
    own.handoffStore = new HandoffStore(path.join(userDataDir, 'chat-handoffs', ACCOUNTS, owner), own.history)
    own.handoffs = new HandoffService(own.history, own.handoffStore, async (provider, request) => {
      const cwd = path.join(userDataDir, 'handoff-worker')
      fs.mkdirSync(cwd, { recursive: true })
      const input = { ...request, cwd, env: shellEnv.env() }
      return writeAgentHandoff(provider, input, { getCli: claudeCli.path })
    }, onHandoffChanged, { aiAllowed })
    own.autoArchive = null
    // After it is first opened, off its path (the archive is never read while the app starts): the archive's check,
    // then the hand-off files of deleted conversations.
    own.afterStartup = setTimeout(() => { void tidyAfterStartup(own.history, own.handoffStore) }, AFTER_STARTUP_MS)
    own.afterStartup.unref?.()
    accounts.set(owner, own)
    return own
  }

  /** Putting away runs for the current account alone: its sweeps know only what this account's windows hold. */
  function startPuttingAway(own: AccountHistory): AutoArchive {
    const autoArchive = createAutoArchive({
      history: own.history,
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
    own.archivable = autoArchive.archivable
    autoArchive.start()
    return autoArchive
  }

  const mine = (): AccountHistory => {
    if (!current) throw new Error(NOT_SIGNED_IN_HISTORY)
    return current
  }

  lifecycle.beforeQuit(() => {
    for (const own of accounts.values()) {
      own.autoArchive?.dispose()
      clearTimeout(own.afterStartup)
      own.handoffs.dispose()
    }
  })
  // History writes are coalesced and asynchronous; whatever is still pending is written now (every account's).
  lifecycle.willQuit(() => { for (const own of accounts.values()) own.history.flushSync() })

  const history = forwardToCurrent(() => mine().history)
  const handoffStore = forwardToCurrent(() => mine().handoffStore)
  const handoffs = forwardToCurrent(() => mine().handoffs)
  const autoArchive = forwardToCurrent(() => {
    const own = mine()
    return own.autoArchive ?? (own.autoArchive = startPuttingAway(own))
  })
  const events = registerChatHistoryIpc(ipc, { history, handoffs, window: windows, autoArchive, mayOpen })
  return {
    history, handoffStore, handoffs, events, autoArchive,
    /**
     * The server confirmed who is signed in (`ownerFolderName` of server × account): from now on everything here is
     * that account's. The account before keeps its files; what it had pending is written into its own folder.
     */
    signedIn(owner: string): void {
      const next = open(owner)
      if (next === current) return
      if (current) {
        current.autoArchive?.dispose()
        current.autoArchive = null
        current.archivable = () => false
        current.history.flushSync()
      }
      current = next
      current.autoArchive = startPuttingAway(current)
    },
  }
}
