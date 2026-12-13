// The local chat history (per-device, under userData) and the hand-off memos
// between agents, with their IPC — each account's own (security review 2026-12-13 item 4): the consultations, the
// ones put away, the hand-off memos and the AI's resume ids live under `chat-history/accounts/<owner>/` and
// `chat-handoffs/accounts/<owner>/` (`ownerFolderName`: server × account, electron/account-scope.ts). What is handed
// out (`history`, `handoffStore`, `handoffs`) always reaches the account signed in last; before anyone signed in a call
// fails. History an older app wrote by company alone is read by nobody where it lies; when the signed-in account opens
// that company's folder, it is handed to that account only when the app can tell it is the one that used it
// (`legacyFound`, account-scope.ts `legacyOwnerIsMe`), and set aside otherwise (`setAsideUnowned`). A write for a
// consultation last seen under another account is dropped (`mayWrite`): a turn that outlives a switch writes nowhere.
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
  /** The time history without an owner is set aside under (tests fix it). */
  now?: () => Date
  /** Whether the signed-in account may open a company's history (chat-history/ipc.ts `mayOpen`). */
  mayOpen?: (companyId: string) => Promise<boolean>
  /** The same without waiting, for the synchronous unload save (chat-history/ipc.ts `mayOpenNow`). */
  mayOpenNow?: (companyId: string) => boolean
  /** The sign-in's generation: each request is answered only under the sign-in it arrived in (chat-history/ipc.ts). */
  generation?: () => number
}

/** Where each account's history lives, under `chat-history/` and `chat-handoffs/`. */
const ACCOUNTS = 'accounts'
/** Where history from before it had an owner is set aside (`<userData>/chat-history-unowned/<time>/…`). */
export const UNOWNED_HISTORY_DIR = 'chat-history-unowned'
export const NOT_SIGNED_IN_HISTORY = 'ログインしてから相談を開いてください。'

const AREAS = ['chat-history', 'chat-handoffs'] as const
const COMPANY_ID = /^[a-zA-Z0-9_-]{1,200}$/

/** One company's files an older app wrote straight under `chat-history/` and `chat-handoffs/` (no owner). */
function unownedEntries(userDataDir: string, companyId: string): Array<{ area: typeof AREAS[number]; name: string }> {
  if (!COMPANY_ID.test(companyId) || companyId === ACCOUNTS) return []
  const found: Array<{ area: typeof AREAS[number]; name: string }> = []
  for (const area of AREAS) {
    let names: string[]
    try { names = fs.readdirSync(path.join(userDataDir, area)) } catch { continue }
    for (const name of names) {
      const ofCompany = name === companyId || (area === 'chat-history' && (name === `${companyId}.json` || name.startsWith(`${companyId}.json.`)))
      if (ofCompany) found.push({ area, name })
    }
  }
  return found
}

/**
 * One company's history from before it had an owner, moved as it is to `chat-history-unowned/<time>/`: nobody's, not
 * the next person's to sign in. Nothing is deleted; a move that fails leaves the file where it is (read by nobody).
 */
export function setAsideUnowned(userDataDir: string, companyId: string, now: Date): string | null {
  const entries = unownedEntries(userDataDir, companyId)
  if (entries.length === 0) return null
  const target = path.join(userDataDir, UNOWNED_HISTORY_DIR, now.toISOString().replace(/[:.]/g, '-'))
  for (const { area, name } of entries) {
    try {
      fs.mkdirSync(path.join(target, area), { recursive: true, mode: 0o700 })
      fs.renameSync(path.join(userDataDir, area, name), path.join(target, area, name))
    } catch (error) {
      console.warn('[chat-history] Could not set aside a history file without an owner:', error instanceof Error ? error.message : 'unknown')
    }
  }
  console.log('[chat-history] History without an owner set aside; no account reads it')
  return target
}

/**
 * One company's history from before it had an owner, moved into the account's own folders — only when that account
 * has nothing of the company yet (its own is never mixed with or replaced by older files). False: nothing moved.
 */
export function handOverUnowned(userDataDir: string, companyId: string, owner: string): boolean {
  const entries = unownedEntries(userDataDir, companyId)
  if (entries.length === 0) return false
  const into = (area: string) => path.join(userDataDir, area, ACCOUNTS, owner)
  const taken = entries.some(({ area, name }) => fs.existsSync(path.join(into(area), name)))
    || fs.existsSync(path.join(into('chat-history'), `${companyId}.json`))
  if (taken) return false
  for (const { area, name } of entries) {
    fs.mkdirSync(into(area), { recursive: true, mode: 0o700 })
    fs.renameSync(path.join(userDataDir, area, name), path.join(into(area), name))
  }
  console.log('[chat-history] History from before the update handed to the account that used it')
  return true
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

export function wireChatHistory(ipc: IpcRegistrar, { userDataDir, shellEnv, claudeCli, aiAllowed, windows, onHandoffChanged, lifecycle, onHistoryLoaded, consultationUse, quiet, now, mayOpen, mayOpenNow, generation }: ChatHistoryWiring) {
  const clock = now ?? (() => new Date())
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

  /**
   * Which account each consultation was last seen under (opened or written through the IPC). A write for one seen
   * under another account that the current account does not have is a turn that outlived a sign-out or a switch:
   * dropped, so it never lands in the next person's history. Back under that account, it is its own again.
   */
  const seenUnder = new Map<string, AccountHistory>()
  const seenKey = (companyId: string, sessionId: string) => `${companyId}\u0000${sessionId}`
  function mayWrite(companyId: string, sessionId: string): boolean {
    const own = mine()
    const seen = seenUnder.get(seenKey(companyId, sessionId))
    return !seen || seen === own || own.history.get(companyId, sessionId) != null
  }
  function saw(companyId: string, sessionId: string): void {
    if (current) seenUnder.set(seenKey(companyId, sessionId), current)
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
  const events = registerChatHistoryIpc(ipc, { history, handoffs, window: windows, autoArchive, mayOpen, mayOpenNow, writes: { mayWrite, saw }, generation })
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
    /**
     * The signed-in account opened a company's folder (`fs:openCompanyFolder`): history an older app wrote for that
     * company without an owner goes to this account when `sameAccount` (the folder's identity is this account's,
     * account-scope.ts `legacyOwnerIsMe`) and it has none of its own for the company; otherwise it is set aside.
     */
    legacyFound(companyId: string, sameAccount: boolean): void {
      if (!current) return
      const owner = [...accounts].find(([, own]) => own === current)?.[0]
      try {
        if (sameAccount && owner && handOverUnowned(userDataDir, companyId, owner)) return
      } catch (error) {
        console.warn('[chat-history] Could not hand over history from before the update:', error instanceof Error ? error.message : 'unknown')
      }
      setAsideUnowned(userDataDir, companyId, clock())
    },
  }
}
