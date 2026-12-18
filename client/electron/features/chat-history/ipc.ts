// Chat history on this computer (chat-history-store.ts) and the session
// hand-offs between agents (handoff/). Session lists use summaries (no
// message bodies); body search runs in the main process.
//   chatHistory:* (flushSession is the synchronous unload save),
//   handoff:get, handoff:update, handoff:complete; sends chatHistory:changed

import type { ChatHistoryChange, ChatMetadataPatch, ChatSaveReceipt, ChatSession } from '../../../shared/chat-history'
import type { HandoffCompletion } from '../../../shared/handoff'
import type { ChatHistoryStore } from '../../chat-history-store'
import type { HandoffService } from '../../handoff/service'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { WindowPort } from '../ports'
import type { AutoArchive } from './auto-archive'

export interface ChatHistoryDeps {
  history: ChatHistoryStore
  handoffs: HandoffService
  window: WindowPort
  /** Putting consultations away by themselves: what the panes hold, and the last sweep's notice. */
  autoArchive?: Pick<AutoArchive, 'holding' | 'lastSweep' | 'broughtBack'>
  /**
   * Whether the signed-in account may open this company's history now (one of its companies; security review
   * 2026-12-13 item 4): main decides by the account, never by the company id a screen sent. Absent: any (tests).
   */
  mayOpen?: (companyId: string) => Promise<boolean>
  /**
   * The same without waiting (the synchronous unload save): false only when this sign-in's answer already says the
   * company is not the account's, or nobody is signed in. Absent: any (tests).
   */
  mayOpenNow?: (companyId: string) => boolean
  /**
   * Whose a consultation is (features/chat-history/wire.ts): `mayWrite` false for one last seen under another account
   * that the current one does not have — a turn that outlived a sign-out or a switch; `saw` notes the account a
   * consultation was opened or written under. Absent: every write (tests).
   */
  writes?: { mayWrite(companyId: string, sessionId: string): boolean; saw(companyId: string, sessionId: string): void }
  /**
   * The sign-in's generation (services/session.ts): a request is answered only under the sign-in it arrived in — a
   * sign-out or another sign-in meanwhile refuses it, whatever it read or wrote. Absent: no such check (tests).
   */
  generation?: () => number
}

/** A company the signed-in account does not belong to (or nobody signed in). */
export const NOT_YOUR_COMPANY_HISTORY = 'この会社の相談は開けません。'
/** A write for a consultation another account was using (wire.ts `mayWrite`). */
export const NOT_THIS_ACCOUNTS_CONSULTATION = 'この相談は前にログインしていた人のものなので、保存しませんでした。'

export interface ChatHistoryEvents {
  /** Tell the window a session changed (a tab re-reads only that session's metadata). */
  changed(change: ChatHistoryChange): void
}

const SAFE_KEY = /^[a-zA-Z0-9_:-]{1,200}$/

/**
 * Every invoke answered only under the sign-in it arrived in (Codex review 2026-12-13 #4: a request of A's still on its
 * way when B signed in answered A's consultations — or B's — to whoever asked).
 */
function withinOneSignIn(registrar: IpcRegistrar, generation: (() => number) | undefined): IpcRegistrar {
  if (!generation) return registrar
  return {
    handle(channel, handler) {
      const pinned = (async (event: Parameters<typeof handler>[0], ...args: unknown[]) => {
        const at = generation()
        const result = await (handler as (event: unknown, ...rest: unknown[]) => unknown)(event, ...args)
        if (generation() !== at) throw new Error(NOT_YOUR_COMPANY_HISTORY)
        return result
      }) as unknown as typeof handler
      registrar.handle(channel, pinned)
    },
    on: registrar.on.bind(registrar) as IpcRegistrar['on'],
  }
}

export function registerChatHistoryIpc(registrar: IpcRegistrar, { history, handoffs, window, autoArchive, mayOpen, mayOpenNow, writes, generation }: ChatHistoryDeps): ChatHistoryEvents {
  const ipc = withinOneSignIn(registrar, generation)
  /** Every handler naming a company asks first (the synchronous unload save asks `mayOpenNow`). */
  async function own(companyId: unknown): Promise<string> {
    const at = generation?.()
    if (typeof companyId !== 'string' || (mayOpen && !(await mayOpen(companyId)))) throw new Error(NOT_YOUR_COMPANY_HISTORY)
    // Another sign-in while the account was asked: nothing of this request is read or written.
    if (generation && generation() !== at) throw new Error(NOT_YOUR_COMPANY_HISTORY)
    return companyId
  }
  ipc.handle('handoff:get', async (_, company: string, id: string) => { await own(company); handoffs.touch(company, id); return handoffs.view(company, id) })
  ipc.handle('handoff:update', async (_, company: string, id: string) => { const owned = await own(company); return handoffs.requestUpdate(owned, id) })
  ipc.handle('handoff:complete', async (_, company: string, id: string, receipt: HandoffCompletion) => { const owned = await own(company); return handoffs.complete(owned, id, receipt) })
  // Targeted change events: a tab re-reads only its own session's metadata and the
  // sidebar re-reads the summaries (no message bodies), never the whole history.
  function broadcastChatHistoryChanged(change: ChatHistoryChange): void {
    window.send('chatHistory:changed', change)
  }
  ipc.handle('chatHistory:getSummaries', async (_, companyId: string) => { const company = await own(companyId); return history.summaries(company) })
  ipc.handle('chatHistory:search', async (_, companyId: string, query: string) => { const company = await own(companyId); return history.search(company, query) })
  // A page reads a conversation to open it: one put away comes back to the live list (archive memo, decision 1).
  ipc.handle('chatHistory:getSession', async (_, companyId: string, sessionId: string) => {
    await own(companyId)
    const opened = history.open(companyId, sessionId)
    if (opened) writes?.saw(companyId, sessionId)
    if (opened?.restored) { autoArchive?.broughtBack(companyId, sessionId); broadcastChatHistoryChanged({ companyId, kind: 'restore' }) }
    return opened?.session ?? null
  })
  // The receipt, not the stored session: sending the whole conversation back on
  // every autosave cost as much IPC as the save itself.
  function persistChatSession(companyId: string, session: ChatSession): ChatSaveReceipt {
    if (writes && typeof session?.id === 'string' && !writes.mayWrite(companyId, session.id)) throw new Error(NOT_THIS_ACCOUNTS_CONSULTATION)
    const result = history.save(companyId, session)
    if (typeof session?.id === 'string') writes?.saw(companyId, session.id)
    if (result.status === 'deleted') return result
    if (result.status === 'saved') broadcastChatHistoryChanged({ companyId, sessionId: session.id, kind: 'save' })
    return { status: result.status, revision: result.session.revision ?? 0 }
  }
  ipc.handle('chatHistory:saveSession', async (_, companyId: string, session: ChatSession) =>
    persistChatSession(await own(companyId), session))
  // Used only during unload, when an asynchronous renderer request cannot be awaited.
  ipc.on('chatHistory:flushSession', (event, companyId: string, session: ChatSession) => {
    try {
      if (typeof companyId !== 'string' || (mayOpenNow && !mayOpenNow(companyId))) throw new Error(NOT_YOUR_COMPANY_HISTORY)
      event.returnValue = { result: persistChatSession(companyId, session) }
    }
    catch (error) { event.returnValue = { error: error instanceof Error ? error.message : '保存に失敗しました。' } }
  })
  ipc.handle('chatHistory:patchSession', async (_, companyId: string, sessionId: string, patch: ChatMetadataPatch) => {
    await own(companyId)
    if (writes && !writes.mayWrite(companyId, sessionId)) throw new Error(NOT_THIS_ACCOUNTS_CONSULTATION)
    const result = history.patch(companyId, sessionId, patch)
    broadcastChatHistoryChanged({ companyId, sessionId, kind: 'patch' })
    return result
  })
  ipc.handle('chatHistory:deleteSession', async (_, companyId: string, sessionId: string) => {
    await own(companyId)
    history.delete(companyId, sessionId)
    handoffs.invalidate(companyId, sessionId)
    broadcastChatHistoryChanged({ companyId, sessionId, kind: 'delete', deletedSessionId: sessionId })
    return true
  })

  ipc.handle('chatHistory:archive', async (_, companyId: string, sessionIds: string[]) => {
    await own(companyId)
    if (!Array.isArray(sessionIds)) throw new Error('相談の指定が不正です。')
    const archived = await history.archive(companyId, sessionIds)
    if (archived.length) broadcastChatHistoryChanged({ companyId, kind: 'archive' })
    return archived
  })
  // One search per page at a time: a newer one (the member typed on) calls off the one before it.
  const searches = new Map<number, AbortController>()
  ipc.handle('chatHistory:searchArchived', async (event, companyId: string, query: string) => {
    await own(companyId)
    const key = event.sender.id
    searches.get(key)?.abort()
    const controller = new AbortController()
    searches.set(key, controller)
    try {
      const result = await history.searchArchived(companyId, query, controller.signal)
      return controller.signal.aborted ? null : result
    } finally {
      if (searches.get(key) === controller) searches.delete(key)
    }
  })
  // 「しまったもの（N件）」: the newest put away (and those linked to a record, for its 「つながっているもの」), how many, and
  // the last sweep's one-line notice.
  ipc.handle('chatHistory:archivedList', async (_, companyId: string, options: { limit?: unknown; linked?: unknown }) => {
    await own(companyId)
    const limit = typeof options?.limit === 'number' && Number.isFinite(options.limit) ? options.limit : 50
    const { items, total, previous } = await history.archivedList(companyId, { limit, linked: options?.linked === true })
    return { items, total, previous, lastSweep: autoArchive?.lastSweep(companyId) ?? null }
  })
  // ［戻す］: back to the live list without opening it.
  ipc.handle('chatHistory:restore', async (_, companyId: string, sessionId: string) => {
    await own(companyId)
    const result = await history.restore(companyId, sessionId)
    if (result === 'restored') { autoArchive?.broughtBack(companyId, sessionId); broadcastChatHistoryChanged({ companyId, kind: 'restore' }) }
    return result
  })
  ipc.handle('chatHistory:previousVersions', async (_, companyId: string) => { const company = await own(companyId); return history.previousVersions(company) })
  ipc.handle('chatHistory:restorePrevious', async (_, companyId: string, key: string) => {
    await own(companyId)
    if (typeof key !== 'string') throw new Error('前の版の指定が不正です。')
    const id = await history.restorePrevious(companyId, key)
    if (id) broadcastChatHistoryChanged({ companyId, kind: 'restore' })
    return id
  })
  // A blank tab left for another (useDiscardBlankOnLeave): main decides on the live copy; one put away is never deleted.
  ipc.handle('chatHistory:deleteIfBlank', async (_, companyId: string, sessionId: string) => {
    await own(companyId)
    const result = history.deleteIfBlank(companyId, sessionId)
    if (result === 'deleted') {
      handoffs.invalidate(companyId, sessionId)
      broadcastChatHistoryChanged({ companyId, sessionId, kind: 'delete', deletedSessionId: sessionId })
    }
    return result
  })
  // What the main window's panes hold (their tabs' consultations), each time it changes: never put away meanwhile.
  ipc.on('chatHistory:holding', (event, companyId: string, page: string, pane: string, sessionIds: string[]) => {
    if (!autoArchive || typeof companyId !== 'string' || !SAFE_KEY.test(companyId) || typeof page !== 'string' || !SAFE_KEY.test(page)
      || typeof pane !== 'string' || !SAFE_KEY.test(pane) || !Array.isArray(sessionIds) || sessionIds.length > 500
      || sessionIds.some(id => typeof id !== 'string' || !SAFE_KEY.test(id))) return
    const sender = event.sender
    autoArchive.holding(String(sender.id), page, pane, companyId, sessionIds, () => !sender.isDestroyed())
  })
  ipc.handle('chatHistory:archivedAbout', async (_, companyId: string, recordIds: string[]) => {
    await own(companyId)
    if (!Array.isArray(recordIds) || recordIds.length > 50 || recordIds.some(id => typeof id !== 'string')) throw new Error('記録の指定が不正です。')
    return history.archivedAbout(companyId, recordIds)
  })

  return { changed: broadcastChatHistoryChanged }
}
