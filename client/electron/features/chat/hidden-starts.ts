// A consultation main asks the main window to start behind the shown one (first とまり's hand-offs, piece T7). General:
// it names no special conversation. It borrows 「AI の番」's opener (ai-turns.md): the main pane opens a background tab
// and hands it a request whose `claim(conversationId)` asks main for the first message; only an answered claim sends.
//   event  chat:hiddenStart  { startId, companyId, title }        → the main window (its main chat pane takes it)
//   invoke chat:hiddenClaim(startId, conversationId)              → { message, topicRecordId? } | null   (once per start)
//   invoke chat:hiddenStatus(startId, status | 'closed')          → whether it was taken
// Both invokes come only from the main window's main frame (chat-windows `showsConsultation` with no consultation).
// After the claim, the consultation's status reaches its owner from wherever it is shown: the tab (`chat:hiddenStatus`)
// or, once moved to a window of its own, that window (`windowStatus` / `windowClosed`, from chat-windows). It ends once
// (`closed`): its tab closed while no window shows it, its window closed, or the main window closed.
import { randomUUID } from 'crypto'
import { parseWindowStatus, validSessionId, type ChatWindowStatus } from '../../../shared/chat-windows'
import { TOPIC_RECORD_RE } from '../../../shared/task-consult'
import type { IpcInvokeEvent, IpcMessageEvent, IpcRegistrar } from '../../ipc/registrar'
import type { ConsultationSenderEvent } from '../chat-windows/ipc'

/** Whoever asked for the start: the claim, the statuses after it, and its end. */
export interface HiddenStartOwner {
  companyId: string
  title: string
  /** The record the consultation is about (its main topic from the start), when the owner names one. */
  topicRecordId?: string
  /**
   * The tab's conversation id: the first message to send, or null (refused: the tab is discarded). May wait (a business
   * plugin's run binds the consultation to its step first): the start is held for this claim meanwhile, and a start
   * cancelled or forgotten while it waits sends nothing.
   */
  claim(conversationId: string): string | null | Promise<string | null>
  /** Its status as today's rule derives it (sent on each change of state or kind). */
  status(status: Pick<ChatWindowStatus, 'state' | 'kind'>): void
  /** Its tab or window is gone, or it was never claimed and the main window went away. Called once; nothing after. */
  closed(): void
}

export interface HiddenStarts {
  /** Asks the main window to start one; its id, or null when there is no main window to ask. */
  start(owner: HiddenStartOwner): string | null
  /** Gives up on a start not claimed yet (a later claim is refused). */
  cancel(startId: string): void
  /** Stops following a start, claimed or not: nothing of it reaches its owner any more (`closed` neither). */
  forget(startId: string): void
  /** A consultation's own window reported its status / closed (chat-windows). */
  windowStatus(companyId: string, sessionId: string, status: ChatWindowStatus): void
  windowClosed(companyId: string, sessionId: string): void
  /** The main window closed: every start not in a window of its own ends. */
  mainWindowClosed(): void
}

export interface HiddenStartsDeps<E> {
  /** Sends `chat:hiddenStart` to the main window; false when there is none. */
  send(payload: { startId: string; companyId: string; title: string }): boolean
  /** The event came from the main window's main frame (chat-windows `showsConsultation(event, companyId, null)`). */
  fromMainWindow(event: E, companyId: string): boolean
  /** A window of its own shows this consultation now. */
  inOwnWindow(sessionId: string): boolean
  newId?: () => string
  /** Runs `fn` after `ms` (a timer). Absent: a tab's `closed` ends at once. */
  later?: (ms: number, fn: () => void) => void
}

/**
 * 「別ウィンドウで開く」 takes the tab away first and asks for the window afterwards, so a tab's `closed` may come just
 * before its window does: the end waits this long, then holds only when no window of its own shows it.
 */
export const HIDDEN_CLOSE_GRACE_MS = 5_000

interface Entry {
  owner: HiddenStartOwner
  sessionId: string | null
  /** A claim is being answered (it may wait): no other claim is taken. */
  claiming: boolean
  /** The tab went away while its claim was answered: it ends once the claim is over, and sends nothing. */
  closedWhileClaiming: boolean
}

type SenderEvent = IpcInvokeEvent & ConsultationSenderEvent

export function registerHiddenStarts<E extends SenderEvent>(ipc: IpcRegistrar<E, IpcMessageEvent>, deps: HiddenStartsDeps<E>): HiddenStarts {
  const newId = deps.newId ?? randomUUID
  const entries = new Map<string, Entry>()

  function end(startId: string): void {
    const entry = entries.get(startId)
    if (!entry) return
    entries.delete(startId)
    entry.owner.closed()
  }

  const bySession = (companyId: string, sessionId: string) =>
    [...entries].find(([, e]) => e.sessionId === sessionId && e.owner.companyId === companyId)?.[0]

  ipc.handle('chat:hiddenClaim', async (event, startId: unknown, conversationId: unknown) => {
    const entry = typeof startId === 'string' ? entries.get(startId) : undefined
    if (!entry || entry.sessionId !== null || entry.claiming || !validSessionId(conversationId) || !deps.fromMainWindow(event, entry.owner.companyId)) return null
    entry.claiming = true
    let message: string | null
    try { message = await entry.owner.claim(conversationId) } catch { message = null }
    entry.claiming = false
    // Cancelled or forgotten while the claim waited: nothing is sent (and nothing of it reaches the owner).
    if (entries.get(startId as string) !== entry) return null
    if (entry.closedWhileClaiming) { end(startId as string); return null }
    if (message === null) { entries.delete(startId as string); return null }
    entry.sessionId = conversationId
    const topic = entry.owner.topicRecordId
    return { message, ...(topic && TOPIC_RECORD_RE.test(topic) ? { topicRecordId: topic } : {}) }
  })

  ipc.handle('chat:hiddenStatus', (event, startId: unknown, status: unknown) => {
    const entry = typeof startId === 'string' ? entries.get(startId) : undefined
    // The tab closed while its claim waited (a run binding its step): it ends when the claim is over.
    if (entry && entry.sessionId === null && entry.claiming && status === 'closed' && deps.fromMainWindow(event, entry.owner.companyId)) {
      entry.closedWhileClaiming = true
      return true
    }
    if (!entry || entry.sessionId === null || !deps.fromMainWindow(event, entry.owner.companyId)) return false
    if (status === 'closed') {
      // Moved to a window of its own: that window reports from now on (it may be asked for just after this).
      const id = startId as string
      const sessionId = entry.sessionId
      const endUnlessInWindow = () => { if (entries.get(id) === entry && !deps.inOwnWindow(sessionId)) end(id) }
      if (deps.inOwnWindow(sessionId)) return true
      if (deps.later) deps.later(HIDDEN_CLOSE_GRACE_MS, endUnlessInWindow)
      else end(id)
      return true
    }
    // Moved to a window of its own: the window is the one that shows it, not a tab left behind.
    if (deps.inOwnWindow(entry.sessionId)) return false
    const parsed = parseWindowStatus(status)
    if (!parsed) return false
    entry.owner.status({ state: parsed.state, ...(parsed.kind ? { kind: parsed.kind } : {}) })
    return true
  })

  return {
    start(owner) {
      const startId = newId()
      entries.set(startId, { owner, sessionId: null, claiming: false, closedWhileClaiming: false })
      if (deps.send({ startId, companyId: owner.companyId, title: owner.title })) return startId
      entries.delete(startId)
      return null
    },
    cancel(startId) {
      const entry = entries.get(startId)
      if (entry && entry.sessionId === null) entries.delete(startId)
    },
    forget(startId) {
      entries.delete(startId)
    },
    windowStatus(companyId, sessionId, status) {
      const startId = bySession(companyId, sessionId)
      if (startId) entries.get(startId)!.owner.status({ state: status.state, ...(status.kind ? { kind: status.kind } : {}) })
    },
    windowClosed(companyId, sessionId) {
      const startId = bySession(companyId, sessionId)
      if (startId) end(startId)
    },
    mainWindowClosed() {
      for (const [startId, entry] of [...entries]) {
        if (entry.sessionId === null || !deps.inOwnWindow(entry.sessionId)) end(startId)
      }
    },
  }
}
