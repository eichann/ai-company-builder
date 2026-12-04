// The cards a handed consultation shows, for とまり's 「頼んだこと」 (orchestrator design 2026-12-04 stage 2c, D-N4, I19–I21;
// rules client/shared/tomari-handed-cards.ts).
//
// - Only for a consultation とまり handed on, of the member signed in now, where とまり is shown; read from that
//   consultation's stored history each time (never a copy), its latest replies only.
// - Mirrorable kinds (`storedMirroredCards`, of this company only) go to the screen as reply parts, drawn and pressed
//   exactly as in the consultation; the others waiting for an answer are counted, for ［開く］.
import { storedMirroredCards, type StoredAppCards } from '../../../shared/app-card-kinds'
import type { ChatSession } from '../../../shared/chat-history'
import { tomariHandedSession } from '../../../shared/tomari-asked'
import { TOMARI_HANDED_CARDS_MESSAGES, TOMARI_HANDED_CARDS_REQUESTS, type TomariHandedCards } from '../../../shared/tomari-handed-cards'
import type { TomariStore } from './store'

export interface TomariHandedCardsDeps {
  store: Pick<TomariStore, 'read'>
  shown: (companyId: string) => Promise<boolean>
  /** A consultation of this company on this PC (null: deleted, not here). */
  consultation: (companyId: string, sessionId: string) => ChatSession | null
}

export function createTomariHandedCards(deps: TomariHandedCardsDeps) {
  return {
    /** Each handed request's cards, read now (empty: とまり not shown, nothing handed, no card). */
    async view(companyId: string): Promise<Record<string, TomariHandedCards>> {
      if (!(await deps.shown(companyId).catch(() => false))) return {}
      const view = deps.store.read(companyId)
      if (!view) return {}
      const out: Record<string, TomariHandedCards> = {}
      // Only requests not over yet (済みました is the member's done): a list of hundreds never means hundreds of reads.
      const open = view.state.requests.filter(r => r.state !== 'done').slice(-TOMARI_HANDED_CARDS_REQUESTS)
      for (const request of open) {
        const sessionId = tomariHandedSession(request.handoff)
        if (!sessionId || request.handoff?.status === 'gone') continue
        let session: ChatSession | null = null
        try { session = deps.consultation(companyId, sessionId) } catch { session = null }
        if (!session) continue
        const parts: TomariHandedCards['parts'] = []
        const seen = new Set<string>()
        let others = 0
        let messageId: string | null = null
        const recent = session.messages.slice(-TOMARI_HANDED_CARDS_MESSAGES)
        for (let i = recent.length - 1; i >= 0; i--) {
          const m = recent[i]
          if (m.role !== 'assistant') continue
          const cards = storedMirroredCards(m as unknown as StoredAppCards, companyId)
          if (cards.parts.length === 0 && cards.others === 0) continue
          // ［開く］ goes to its latest reply with a card; only that reply's other cards may still wait.
          if (messageId === null) { messageId = m.id; others = cards.others }
          for (const p of cards.parts) if (!seen.has(p.id)) { seen.add(p.id); parts.push({ type: p.type, id: p.id, data: p.data }) }
        }
        if (messageId && (parts.length > 0 || others > 0)) out[request.id] = { sessionId, messageId, parts: parts.reverse(), others }
      }
      return out
    },
  }
}

export type TomariHandedCardsView = ReturnType<typeof createTomariHandedCards>
