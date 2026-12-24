/**
 * The Mac notification and the app's badge for the chat (chat UI memo 2026-12-16 item 3, owner decision 2026-12-16):
 * a consultation waits for the member (an approval, a question, a 「確認をお願いします」) or its AI's turn ended while
 * the member looked elsewhere. Pure: main applies it (`electron/features/chat-attention/`), the preview pages too.
 *
 * - **No content**: the words say how many and where to look — never a title, a name, the question or the reply.
 * - **One per consultation until it is opened**: a consultation told about — or seen on screen while it waited — is not
 *   told again while it keeps wanting the member (leaving it on screen unanswered tells nothing); once it no longer does
 *   (answered, read), the next time it wants the member is new (whatever it waits for
 *   next) until the member has had it on screen.
 * - **Two caps a day per company on this PC**, counted apart (coordinator's choice 2026-12-24, told to the owner): 「あなたの番」
 *   (`CHAT_ATTENTION_WAITS_PER_DAY`, 20: work stands still until the member acts) and finished work
 *   (`CHAT_ATTENTION_DONE_PER_DAY`, 5). Past a cap that kind is not shown, the badge still counts.
 * - **The badge** is the number of consultations waiting now (shown or not).
 */

export const CHAT_ATTENTION_WAITS_PER_DAY = 20
export const CHAT_ATTENTION_DONE_PER_DAY = 5
/** Consultations remembered as told (more are dropped oldest first: a stale one is told again at worst). */
const TOLD_KEEP = 500
const ID = /^[A-Za-z0-9_-]{1,200}$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Why a consultation wants the member: it waits for an answer, or its AI's work is done. */
export type ChatAttentionKind = 'waits' | 'done'

/** What the main window's chat reports (ids only). */
export interface ChatAttentionReport {
  items: Array<{ conversationId: string; kind: ChatAttentionKind }>
  /** The consultation on screen in the focused main window, if any: it is being looked at. */
  shown: string | null
}

/** What this PC remembers per company (ids and counts only). */
export interface ChatAttentionMemory {
  /** This PC's day (`YYYY-MM-DD`) the counts are for. */
  day: string
  /** Notices that told of finished work (a file written before `waits` existed: of either kind). */
  count: number
  /** Notices that told of a 「あなたの番」 (absent in a file written before 2026-12-24: none counted). */
  waits: number
  /** Consultations told about (or seen) that still want the member. */
  told: string[]
}

export const EMPTY_CHAT_ATTENTION: ChatAttentionMemory = { day: '', count: 0, waits: 0, told: [] }

export interface ChatAttentionNotice { title: string; body: string }

export interface ChatAttentionDecision {
  memory: ChatAttentionMemory
  /** Shown now, or nothing. */
  notice: ChatAttentionNotice | null
  badge: number
}

/** A report as it may arrive over IPC (anything malformed is left out). */
export function chatAttentionReportOf(raw: unknown): ChatAttentionReport {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { items?: unknown; shown?: unknown }
  const items = (Array.isArray(r.items) ? r.items : []).flatMap(item => {
    const it = (typeof item === 'object' && item !== null ? item : {}) as { conversationId?: unknown; kind?: unknown }
    return typeof it.conversationId === 'string' && ID.test(it.conversationId) && (it.kind === 'waits' || it.kind === 'done')
      ? [{ conversationId: it.conversationId, kind: it.kind as ChatAttentionKind }] : []
  }).slice(0, 200)
  return { items, shown: typeof r.shown === 'string' && ID.test(r.shown) ? r.shown : null }
}

/** A stored memory as it may be read back (anything else: none). */
export function chatAttentionMemoryOf(raw: unknown): ChatAttentionMemory {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as { day?: unknown; count?: unknown; waits?: unknown; told?: unknown }
  const day = typeof r.day === 'string' && DAY.test(r.day) ? r.day : ''
  const counted = (n: unknown) => (day && typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0)
  const told = Array.isArray(r.told) ? r.told.filter((id): id is string => typeof id === 'string' && ID.test(id)).slice(-TOLD_KEEP) : []
  return { day, count: counted(r.count), waits: counted(r.waits), told }
}

/** The words: how many and where, nothing of what is inside. */
export function chatAttentionNotice(waits: number, done: number): ChatAttentionNotice {
  const where = 'ACB の「AIへの相談」で確かめられます。'
  if (waits > 0 && done > 0) return { title: 'AI への相談', body: `${waits} 件の相談があなたを待っています。ほかに ${done} 件の作業が終わりました。${where}` }
  if (waits > 0) return { title: 'AI への相談', body: `${waits} 件の相談があなたを待っています。${where}` }
  return { title: 'AI への相談', body: `AI の作業が ${done} 件終わりました。${where}` }
}

/**
 * `today`: this PC's day (`YYYY-MM-DD`). A day before the one remembered counts as used up (the clock went back), and
 * the remembered day and its counts are kept, so going forward to it again does not start the day afresh.
 */
export function decideChatAttention(memory: ChatAttentionMemory, report: ChatAttentionReport, today: string): ChatAttentionDecision {
  const wentBack = memory.day > today
  const day = wentBack ? memory.day : today
  const kept = memory.day >= today
  const count = kept ? memory.count : 0
  const waitsCount = kept ? memory.waits : 0
  // One that no longer wants the member may be told again next time; the one on screen counts as seen.
  const wanting = new Set(report.items.map(item => item.conversationId))
  const told = memory.told.filter(id => wanting.has(id) && id !== report.shown)
  if (report.shown && wanting.has(report.shown)) told.push(report.shown)
  const toldSet = new Set(told)
  const fresh = report.items.filter(item => item.conversationId !== report.shown && !toldSet.has(item.conversationId))
  const badge = report.items.length
  if (fresh.length === 0) return { memory: { day, count, waits: waitsCount, told }, notice: null, badge }
  // Told or not (the day's caps), each fresh one counts as told: it is never shown later in a burst.
  const nextTold = [...told, ...fresh.map(item => item.conversationId)].slice(-TOLD_KEEP)
  // Each kind within its own cap; the words count only what may still be told.
  const tells = (kind: ChatAttentionKind, used: number, cap: number) => (wentBack || used >= cap ? 0 : fresh.filter(item => item.kind === kind).length)
  const waits = tells('waits', waitsCount, CHAT_ATTENTION_WAITS_PER_DAY)
  const done = tells('done', count, CHAT_ATTENTION_DONE_PER_DAY)
  return {
    memory: { day, count: count + (done > 0 ? 1 : 0), waits: waitsCount + (waits > 0 ? 1 : 0), told: nextTold },
    notice: waits + done > 0 ? chatAttentionNotice(waits, done) : null, badge,
  }
}
