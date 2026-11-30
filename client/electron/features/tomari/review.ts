// ③ 「AI に直してもらう」 after ［レビュー完了］ (とまり design 2026-11-30 §2-4 場面2, §5-5, §6-1 #20, §6-3, N15, piece
// T13; client/shared/tomari-review.ts). Two ways in, both only where とまり is shown (T10's gate):
//
// - `target`: what the choice says before anything starts — とまり's conversation (where the press is marked) and the
//   consultation that made the document, if this run knows it (`makerOf`). Asking starts nothing.
// - `handOff`: the person pressed. Only words main redeemed a mark for — made at that real press, in とまり's
//   conversation, for exactly these words (T4) — go anywhere:
//   - to the maker, through the one relay mouth (T6): as its next turn, waiting while it works, the app's message (never
//     the member's request there), written down first; tracked in 「頼んだこと」 as that consultation's request;
//   - else (unknown, gone, an automatic run's) to a new consultation とまり starts (T7's queue), as its first message.
// Nothing here reads or writes a review file; the words are what the screen showed (the press's mark is for them).
import { randomUUID } from 'crypto'
import { normalizeRepoPath } from '../../../../shared/core/paths'
import type { OwnWords } from '../../../shared/own-words'
import { relayTargetRefusal } from '../../../shared/relay'
import { tomariHandedSession } from '../../../shared/tomari-asked'
import { tomariHandoffFolder } from '../../../shared/tomari-handoff'
import type { TomariMessage, TomariRequestEntry } from '../../../shared/tomari-file'
import {
  TOMARI_REVIEW_LINE, TOMARI_REVIEW_MAX_CHARS, tomariReviewTitle, type TomariReviewResult, type TomariReviewTarget,
} from '../../../shared/tomari-review'
import type { RelayMouth, RelayRecorder, RelayTargets } from '../relay/mouth'
import type { TomariHandoffs } from './handoff'
import type { TomariMemberStore, TomariStore } from './store'

export interface TomariReviewDeps {
  store: Pick<TomariStore, 'forSignedIn'>
  mouth: Pick<RelayMouth, 'pass'>
  /** The mouth's own view of the targets: the one rule (`relayTargetRefusal`) decides whether the maker can take it. */
  targets: Pick<RelayTargets, 'consultations' | 'automatic'>
  handoffs: Pick<TomariHandoffs, 'handOff'>
  /** T10's gate. */
  shown: (companyId: string) => Promise<boolean>
  /** とまり's conversation for the member signed in now (null: nobody). */
  tomariConversation: (companyId: string) => string | null
  /** The consultation that made this company file in this run (features/chat/made-files.ts), or null. */
  makerOf: (companyId: string, companyPath: string) => string | null
  consultationTitle: (companyId: string, sessionId: string) => string | null
  /** A relay's record changed / とまり's conversation got a line. */
  changed?: (companyId: string) => void
  now?: () => number
  newId?: () => string
}

/** Statuses a handed consultation keeps when more words go to it (it is under way: its own tab moves it). */
const UNDER_WAY = new Set(['working', 'needsYou', 'queued'])

export function createTomariReview(deps: TomariReviewDeps) {
  const now = deps.now ?? (() => Date.now())
  const newId = deps.newId ?? randomUUID
  const gate = (companyId: string) => deps.shown(companyId).catch(() => false)

  /** The maker, when the relay mouth would take it (in this company's history, not とまり, not an automatic run). */
  function usableMaker(companyId: string, document: string, source: string): string | null {
    const maker = deps.makerOf(companyId, document)
    if (!maker) return null
    let consultations: readonly { id: string }[] | null = null
    let automatic = true
    try {
      consultations = deps.targets.consultations(companyId)
      automatic = deps.targets.automatic(companyId, maker)
    } catch { return null }
    const refusal = relayTargetRefusal({ sessionId: maker, sourceSessionId: source, exists: !!consultations?.some(c => c.id === maker), automatic })
    return refusal ? null : maker
  }

  const recorderOf = (handle: TomariMemberStore, companyId: string): RelayRecorder => ({
    recorded: relayId => {
      const relay = handle.read()?.state.relays.find(r => r.id === relayId)
      return relay ? { delivery: relay.delivery, targetSessionId: relay.targetSessionId } : null
    },
    put: entry => {
      const ok = handle.putRelay(entry)
      if (ok) try { deps.changed?.(companyId) } catch { /* read again with the next change */ }
      return ok
    },
  })

  /**
   * The request the words are for: the one already handed to that consultation (so its own tab keeps moving it), else a
   * new one following it. A stopped or finished one is set to 「見た」 finished again, so what its tab reports next moves it.
   */
  function requestFor(handle: TomariMemberStore, maker: string): string | null {
    const t = now()
    const existing = handle.read()?.state.requests.find(r => tomariHandedSession(r.handoff) === maker) ?? null
    if (existing?.handoff && UNDER_WAY.has(existing.handoff.status)) return existing.id
    const base: Pick<TomariRequestEntry, 'id' | 'askedAt' | 'messageId' | 'recordIds' | 'recordStates' | 'unpressedCards'> = existing
      ?? { id: newId(), askedAt: t, messageId: null, recordIds: [], recordStates: [], unpressedCards: 0 }
    const written = handle.putRequest({
      id: base.id, askedAt: base.askedAt, messageId: base.messageId, unpressedCards: base.unpressedCards,
      records: base.recordIds.map((id, i) => ({ id, status: base.recordStates[i] })),
      handoff: { sessionId: maker, status: 'finished', resultSeen: true, startedAt: existing?.handoff?.startedAt ?? t, lastMoveAt: t },
    })
    return written ? base.id : null
  }

  function line(handle: TomariMemberStore, id: string): void {
    const at = now()
    const message: TomariMessage = { id: `tr-${id}`, role: 'assistant', content: TOMARI_REVIEW_LINE, timestamp: new Date(at).toISOString(), appLine: true }
    if (handle.appendMessage(message)) try { deps.changed?.(handle.companyId) } catch { /* shown with the next change */ }
  }

  return {
    async target(companyId: string, document: string): Promise<TomariReviewTarget | null> {
      const path = normalizeRepoPath(document)
      if (!path || !(await gate(companyId))) return null
      const source = deps.tomariConversation(companyId)
      if (!source || !deps.store.forSignedIn(companyId)) return null
      const maker = usableMaker(companyId, path, source)
      let title: string | null = null
      try { title = maker ? deps.consultationTitle(companyId, maker) : null } catch { title = null }
      return { conversationId: source, consultationTitle: maker ? title ?? '' : null }
    },

    async handOff(input: { companyId: string; document: string; words: string; redeem: (conversationId: string, words: string) => OwnWords | null }): Promise<TomariReviewResult> {
      const path = normalizeRepoPath(input.document)
      if (!path || !(await gate(input.companyId))) return { ok: false, reason: 'not-shown' }
      // Taken after the gate: work started for this person writes nowhere else.
      const source = deps.tomariConversation(input.companyId)
      const handle = deps.store.forSignedIn(input.companyId)
      if (!source || !handle) return { ok: false, reason: 'not-shown' }
      const pressed = input.redeem(source, input.words)
      if (!pressed) return { ok: false, reason: 'not-pressed' }
      if (input.words.length > TOMARI_REVIEW_MAX_CHARS) return { ok: false, reason: 'too-long' }

      const maker = usableMaker(input.companyId, path, source)
      if (maker) {
        const requestId = requestFor(handle, maker)
        if (!requestId) return { ok: false, reason: 'refused' }
        const result = deps.mouth.pass({
          companyId: input.companyId, sourceSessionId: source, targetSessionId: maker, words: input.words, from: 'tomari',
          recorder: recorderOf(handle, input.companyId), requestId, authority: { kind: 'pressed', ownWords: pressed },
        })
        if (result.status === 'refused' || result.status === 'proposal') return { ok: false, reason: 'refused' }
        if (result.status === 'failed') return { ok: false, reason: 'failed' }
        line(handle, result.relayId)
        return { ok: true, to: 'consultation', waiting: result.status === 'waiting' }
      }
      const requestId = newId()
      const folder = tomariHandoffFolder(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '') ?? null
      const handed = deps.handoffs.handOff(handle, { requestId, title: tomariReviewTitle(path), message: input.words, folder })
      if (!handed.ok) return { ok: false, reason: 'refused' }
      line(handle, requestId)
      return { ok: true, to: 'new', waiting: handed.waiting }
    },
  }
}

export type TomariReview = ReturnType<typeof createTomariReview>
