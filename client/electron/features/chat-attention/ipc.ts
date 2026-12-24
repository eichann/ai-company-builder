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
  /** What is remembered; null when nothing is yet. Throws when it cannot be read or understood. */
  load(): unknown
  save(record: Record<string, ChatAttentionMemory>): void
}

export function fileChatAttentionStore(file: string): ChatAttentionStore {
  return {
    load() {
      let text: string
      try { text = fs.readFileSync(file, 'utf8') } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
      return JSON.parse(text) as unknown
    },
    save(record) { atomicWrite(file, JSON.stringify(record)) },
  }
}

/** This PC's day, `YYYY-MM-DD` (the cap is per day on this PC, like とまり's). */
export function localDay(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

const COMPANY = /^[A-Za-z0-9_-]{1,200}$/
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** Read back as written (a day and its counts; `waits` is absent in a file from before it existed): anything else is not known, like a file that cannot be read. */
function isMemory(value: unknown): boolean {
  if (!isRecord(value)) return false
  const memory = chatAttentionMemoryOf(value)
  return memory.day === value.day && memory.count === value.count && (value.waits === undefined || memory.waits === value.waits)
}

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
    const report = chatAttentionReportOf(raw)
    let stored: unknown
    // Not known what was told today: the badge still counts, but no notice (it could repeat or pass the day's cap) and
    // the file stays as it is.
    try { stored = deps.store.load() } catch { deps.setBadge(report.items.length); return }
    if (stored !== null && !isRecord(stored)) { deps.setBadge(report.items.length); return }
    const all = (stored ?? {}) as Record<string, unknown>
    if (all[companyId] !== undefined && !isMemory(all[companyId])) { deps.setBadge(report.items.length); return }
    const memory = all[companyId] === undefined ? EMPTY_CHAT_ATTENTION : chatAttentionMemoryOf(all[companyId])
    const decision = decideChatAttention(memory, report, localDay(now()))
    deps.setBadge(decision.badge)
    try {
      deps.store.save({ ...Object.fromEntries(Object.entries(all).map(([id, m]) => [id, chatAttentionMemoryOf(m)])), [companyId]: decision.memory })
    } catch { return }
    if (decision.notice) deps.notify(decision.notice)
  })
}
