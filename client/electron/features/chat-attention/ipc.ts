// The chat's Mac notification and the app's badge (chat UI memo 2026-12-16 item 3; the rule is
// client/shared/chat-attention.ts). Main window only:
//   chatAttention:report(companyId, report)   which consultations want the member now (ids only) and which is on screen
// Main decides with the pure rule, writes what it remembers (`<userData>/chat-attention.json`: ids and counts per company,
// no text) and only then shows the notice: not written → not shown (a notice lost is better than one shown twice).
import fs from 'node:fs'
import type { IpcRegistrar } from '../../ipc/registrar'
import { atomicWrite } from '../../chat-history-store'
import { chatAttentionMemoryOf, chatAttentionReportOf, decideChatAttention, EMPTY_CHAT_ATTENTION, type ChatAttentionMemory, type ChatAttentionNotice } from '../../../shared/chat-attention'

export interface ChatAttentionStore {
  load(): unknown
  save(record: Record<string, ChatAttentionMemory>): void
}

export function fileChatAttentionStore(file: string): ChatAttentionStore {
  return {
    load() { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown } catch { return null } },
    save(record) { atomicWrite(file, JSON.stringify(record)) },
  }
}

/** This PC's day, `YYYY-MM-DD` (the cap is per day on this PC, like とまり's). */
export function localDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const COMPANY = /^[A-Za-z0-9_-]{1,200}$/

export function registerChatAttentionIpc(ipc: IpcRegistrar, deps: {
  isMainWindow: (senderId: number) => boolean
  store: ChatAttentionStore
  notify: (notice: ChatAttentionNotice) => void
  setBadge: (count: number) => void
  now?: () => Date
}): void {
  const now = deps.now ?? (() => new Date())
  ipc.handle('chatAttention:report', (event, companyId, raw) => {
    if (!deps.isMainWindow(event.sender.id) || typeof companyId !== 'string' || !COMPANY.test(companyId)) return
    const stored = deps.store.load()
    const all = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<string, unknown>
    const memory = all[companyId] === undefined ? EMPTY_CHAT_ATTENTION : chatAttentionMemoryOf(all[companyId])
    const decision = decideChatAttention(memory, chatAttentionReportOf(raw), localDay(now()))
    deps.setBadge(decision.badge)
    try {
      deps.store.save({ ...Object.fromEntries(Object.entries(all).map(([id, m]) => [id, chatAttentionMemoryOf(m)])), [companyId]: decision.memory })
    } catch { return }
    if (decision.notice) deps.notify(decision.notice)
  })
}
