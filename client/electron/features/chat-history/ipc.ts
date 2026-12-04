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
}

export interface ChatHistoryEvents {
  /** Tell the window a session changed (a tab re-reads only that session's metadata). */
  changed(change: ChatHistoryChange): void
}

const SAFE_KEY = /^[a-zA-Z0-9_:-]{1,200}$/

export function registerChatHistoryIpc(ipc: IpcRegistrar, { history, handoffs, window, autoArchive }: ChatHistoryDeps): ChatHistoryEvents {
  ipc.handle('handoff:get', (_, company: string, id: string) => { handoffs.touch(company, id); return handoffs.view(company, id) })
  ipc.handle('handoff:update', (_, company: string, id: string) => handoffs.requestUpdate(company, id))
  ipc.handle('handoff:complete', (_, company: string, id: string, receipt: HandoffCompletion) => handoffs.complete(company, id, receipt))
  // Targeted change events: a tab re-reads only its own session's metadata and the
  // sidebar re-reads the summaries (no message bodies), never the whole history.
  function broadcastChatHistoryChanged(change: ChatHistoryChange): void {
    window.send('chatHistory:changed', change)
  }
  ipc.handle('chatHistory:getSummaries', (_, companyId: string) => history.summaries(companyId))
  ipc.handle('chatHistory:search', (_, companyId: string, query: string) => history.search(companyId, query))
  // A page reads a conversation to open it: one put away comes back to the live list (archive memo, decision 1).
  ipc.handle('chatHistory:getSession', (_, companyId: string, sessionId: string) => {
    const opened = history.open(companyId, sessionId)
    if (opened?.restored) { autoArchive?.broughtBack(companyId, sessionId); broadcastChatHistoryChanged({ companyId, kind: 'restore' }) }
    return opened?.session ?? null
  })
  // The receipt, not the stored session: sending the whole conversation back on
  // every autosave cost as much IPC as the save itself.
  function persistChatSession(companyId: string, session: ChatSession): ChatSaveReceipt {
    const result = history.save(companyId, session)
    if (result.status === 'deleted') return result
    if (result.status === 'saved') broadcastChatHistoryChanged({ companyId, sessionId: session.id, kind: 'save' })
    return { status: result.status, revision: result.session.revision ?? 0 }
  }
  ipc.handle('chatHistory:saveSession', (_, companyId: string, session: ChatSession) =>
    persistChatSession(companyId, session))
  // Used only during unload, when an asynchronous renderer request cannot be awaited.
  ipc.on('chatHistory:flushSession', (event, companyId: string, session: ChatSession) => {
    try { event.returnValue = { result: persistChatSession(companyId, session) } }
    catch (error) { event.returnValue = { error: error instanceof Error ? error.message : '保存に失敗しました。' } }
  })
  ipc.handle('chatHistory:patchSession', (_, companyId: string, sessionId: string, patch: ChatMetadataPatch) => {
    const result = history.patch(companyId, sessionId, patch)
    broadcastChatHistoryChanged({ companyId, sessionId, kind: 'patch' })
    return result
  })
  ipc.handle('chatHistory:deleteSession', (_, companyId: string, sessionId: string) => {
    history.delete(companyId, sessionId)
    handoffs.invalidate(companyId, sessionId)
    broadcastChatHistoryChanged({ companyId, sessionId, kind: 'delete', deletedSessionId: sessionId })
    return true
  })

  ipc.handle('chatHistory:archive', async (_, companyId: string, sessionIds: string[]) => {
    if (!Array.isArray(sessionIds)) throw new Error('相談の指定が不正です。')
    const archived = await history.archive(companyId, sessionIds)
    if (archived.length) broadcastChatHistoryChanged({ companyId, kind: 'archive' })
    return archived
  })
  // One search per page at a time: a newer one (the member typed on) calls off the one before it.
  const searches = new Map<number, AbortController>()
  ipc.handle('chatHistory:searchArchived', async (event, companyId: string, query: string) => {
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
    const limit = typeof options?.limit === 'number' && Number.isFinite(options.limit) ? options.limit : 50
    const { items, total, previous } = await history.archivedList(companyId, { limit, linked: options?.linked === true })
    return { items, total, previous, lastSweep: autoArchive?.lastSweep(companyId) ?? null }
  })
  // ［戻す］: back to the live list without opening it.
  ipc.handle('chatHistory:restore', async (_, companyId: string, sessionId: string) => {
    const result = await history.restore(companyId, sessionId)
    if (result === 'restored') { autoArchive?.broughtBack(companyId, sessionId); broadcastChatHistoryChanged({ companyId, kind: 'restore' }) }
    return result
  })
  ipc.handle('chatHistory:previousVersions', (_, companyId: string) => history.previousVersions(companyId))
  ipc.handle('chatHistory:restorePrevious', async (_, companyId: string, key: string) => {
    if (typeof key !== 'string') throw new Error('前の版の指定が不正です。')
    const id = await history.restorePrevious(companyId, key)
    if (id) broadcastChatHistoryChanged({ companyId, kind: 'restore' })
    return id
  })
  // A blank tab left for another (useDiscardBlankOnLeave): main decides on the live copy; one put away is never deleted.
  ipc.handle('chatHistory:deleteIfBlank', (_, companyId: string, sessionId: string) => {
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
  ipc.handle('chatHistory:archivedAbout', (_, companyId: string, recordIds: string[]) => {
    if (!Array.isArray(recordIds) || recordIds.length > 50 || recordIds.some(id => typeof id !== 'string')) throw new Error('記録の指定が不正です。')
    return history.archivedAbout(companyId, recordIds)
  })

  return { changed: broadcastChatHistoryChanged }
}
