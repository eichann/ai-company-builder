/**
 * The question of an operator that is still at work and the person's reply to it (design 「操作するAIと直接話す」, stage 2): the
 * page stays open, the operator waits, and the reply goes straight to it. This module owns the question for as long as it is
 * up: one per consultation, in main's memory only, never logged. It ends once — by the reply, its time, the run's cut, or
 * the run no longer being the one it was asked in — and whoever asks a second one meanwhile is told no, so an ending never
 * takes another question's place.
 *
 * A reply is not an approval of anything: what follows it is shown again before it is sent (work.ts, frame-writes.ts).
 */
import { randomUUID } from 'node:crypto'
import { BROWSER_STOP_ANSWER_WORDS as AW, stopAnswerText, type OperatorQuestion } from '../../../shared/browser-stop-answer'

const CHECK_MS = 1000

export interface OperatorQuestionAsk {
  companyId: string
  conversationId: string
  /** What the person reads of it; its id and time are this module's. */
  shown: Omit<OperatorQuestion, 'id' | 'until'>
  until: number
  signal: AbortSignal
  /** Whether the run is still the one that asked (the window, the company, the AI's stop). */
  current: () => boolean
}

export function createOperatorQuestions(deps: { userId: () => string | null; now?: () => number; checkMs?: number }) {
  const now = deps.now ?? Date.now
  const up = new Map<string, { view: OperatorQuestion; end: (reply: string | null) => void }>()
  const key = (companyId: string, conversationId: string) => `${deps.userId() ?? ''}|${companyId}|${conversationId}`
  return {
    /** The person's reply, or null: none came (its time, a stop), or another question of this consultation is up. */
    ask(q: OperatorQuestionAsk): Promise<string | null> {
      const k = key(q.companyId, q.conversationId)
      if (!deps.userId() || up.has(k) || q.signal.aborted || !q.current() || q.until <= now()) return Promise.resolve(null)
      return new Promise((resolve) => {
        const over = new AbortController()
        const end = (reply: string | null) => {
          if (over.signal.aborted) return
          over.abort()
          up.delete(k)
          resolve(reply)
        }
        const watch = setInterval(() => { if (now() >= q.until || !q.current()) end(null) }, deps.checkMs ?? CHECK_MS)
        over.signal.addEventListener('abort', () => clearInterval(watch), { once: true })
        up.set(k, { view: { ...q.shown, id: randomUUID(), until: new Date(q.until).toISOString() }, end })
        q.signal.addEventListener('abort', () => end(null), { once: true, signal: over.signal })
      })
    },
    /** The question this consultation of the signed-in member waits with, or null. */
    shown: (companyId: string, conversationId: string): OperatorQuestion | null => up.get(key(companyId, conversationId))?.view ?? null,
    /** The person's reply to the question they were shown (`id`): once, in time, one line within its cap. */
    reply(companyId: string, conversationId: string, id: unknown, text: unknown): { ok: true } | { ok: false; message: string } {
      const q = up.get(key(companyId, conversationId))
      if (!q || q.view.id !== id || now() >= Date.parse(q.view.until)) return { ok: false, message: AW.replyGone }
      const said = stopAnswerText(text)
      if (said === null) return { ok: false, message: AW.replyLong }
      q.end(said)
      return { ok: true }
    },
    clear: () => { for (const q of [...up.values()]) q.end(null) },
  }
}
export type OperatorQuestions = ReturnType<typeof createOperatorQuestions>
