import { reportHeldChatSessions } from './api'

// Main puts a consultation away only when no tab holds it (features/chat-history/auto-archive.ts). Each pane tells main
// which consultations its tabs hold, each time that changes; this page's id (new on each load) tells main that the
// panes of a page before a reload hold nothing any more.
const PAGE = (globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`).replace(/[^a-zA-Z0-9_-]/g, '')

/** Tells main what this pane's tabs hold now; the returned function says it holds nothing (the pane went). */
export function reportHeldConsultations(companyId: string, paneId: string, sessionIds: readonly string[]): () => void {
  const report = (ids: string[]) => {
    if (!companyId) return
    try { reportHeldChatSessions(companyId, PAGE, paneId, ids) } catch { /* a preview without main */ }
  }
  report([...new Set(sessionIds)])
  return () => report([])
}
