/**
 * とまり's 「伝える」 (design §5-5, piece T6): the one place that decides "this is とまり" for the relay mouth
 * (`features/relay/mouth.ts`, which knows no とまり). It names the source (`from: 'tomari'`, とまり's own conversation),
 * writes each relay into とまり's file for the person signed in when the work started (`forSignedIn`, taken once per
 * turn or press: work that outlives a sign-in never writes into the next person's file), and keeps one AI turn's budget.
 *
 * Three ways in, nothing else:
 * - `forTurn`: とまり's AI, in a turn with the person's own words (T4's redeemed marks). Words go by themselves only
 *   when verbatim theirs and to the one consultation their words name, or — とまり's own wording (orchestrator design
 *   D-O8) — when they rest on a verbatim part of the person's words of this turn (`basis`) and go to a consultation とまり
 *   handed work to: which ones is read here from とまり's file for this person (`startedBy`), never taken from the AI's
 *   `requestId`. Else a proposal (the card's ［伝える］).
 * - `press`: the person pressed ［伝える］ on a card in とまり's conversation. Only the words and the target this app holds
 *   for that relay go (`held`, filled by `forTurn`), and only with a mark main issued at the person's real press in
 *   that conversation for exactly those words (`redeem`, T4): a card's copy that differs, another relay's target, a
 *   press from another conversation or one without a press sends nothing.
 * - `answer` (①, T12): the person wrote an answer on a 「あなたの番です」 row of 「頼んだこと」 and pressed ［伝える］. Exactly
 *   those words, with a mark main issued at that press for them in とまり's conversation, go to the consultation that
 *   request was handed to — only while it is the member's turn there — as its next turn, like every relay: they answer
 *   no approval and grant nothing.
 *
 * The words of a card live in this app's memory only (`held`), as the mouth's do while on their way: とまり's file keeps
 * the relay by id, target and state; after the app opens again a proposal is gone (the card says to ask again).
 */
import type { OwnWords } from '../../../shared/own-words'
import { createRelayTurnBudget, type RelayAuthority } from '../../../shared/relay'
import type { RelayCardAnswer, RelayCardState, RelayCardStatus } from '../../../shared/relay-card'
import type { RelayMouth, RelayPassResult, RelayRecorder } from '../relay/mouth'
import { tomariHandedSession, type TomariAnswerResult } from '../../../shared/tomari-asked'
import type { TomariMessage } from '../../../shared/tomari-file'
import type { TomariStore } from './store'

type Handle = NonNullable<ReturnType<TomariStore['forSignedIn']>>

/** Most cards whose words this app holds at once (the oldest is forgotten first). */
export const TOMARI_RELAY_HELD_MAX = 200

/** A card's relay as this app holds it. `words: null` once the person pressed ［やめる］ on a proposal. */
interface Held {
  companyId: string
  sourceSessionId: string
  targetSessionId: string
  words: string | null
  requestId: string | null
  /** Quoted from other consultations, sent along as data (a press sends it again as it was shown). */
  quote?: string
  /** Sent as とまり's wording on these words of the member's: a press sends it again reading the same way. */
  basis?: string
}

export interface TomariRelayDeps {
  mouth: Pick<RelayMouth, 'pass' | 'cancel'>
  store: Pick<TomariStore, 'forSignedIn'>
  /** Whether a conversation is the signed-in member's とまり of this company (T10): where a card may be pressed. Absent = none. */
  isTomari?: (conversationId: string, companyId: string) => boolean
  /** T10's gate (a member of the company with 「とまりを使う」 on), asked at each press. Absent = not shown. */
  shown?: (companyId: string) => Promise<boolean>
  /** A consultation's title on this PC now (null: not there any more). */
  consultationTitle?: (companyId: string, sessionId: string) => string | null
  /** A relay's record changed (its card reads again). */
  changed?: (companyId: string, relayId: string) => void
  /** とまり's conversation id for the member signed in now (T10), or null: where ①'s answer is marked and noted. */
  tomariConversation?: (companyId: string) => string | null
  now?: () => number
}

/** The line とまり's conversation gets when ① answered (the app's, never the member's words; no title). */
export const TOMARI_ANSWERED_LINE = '受け箱の「頼んだこと」から答えました（あなたの言葉のまま）。'

/** Without a file to write to (nobody signed in, the sign-in changed): nothing is ever sent. */
const NOT_RECORDED: RelayPassResult = { status: 'refused', reason: 'not-recorded' }

/**
 * The consultations とまり started for this person, from its file (a request whose hand-off really started and is not
 * gone), with the request each one is for: the only targets of とまり's own wording.
 */
function startedBy(handle: Handle): Map<string, string> {
  const out = new Map<string, string>()
  for (const r of handle.read()?.state.requests ?? []) {
    const sessionId = tomariHandedSession(r.handoff)
    if (sessionId && r.handoff?.status !== 'gone') out.set(sessionId, r.id)
  }
  return out
}

export function createTomariRelay(deps: TomariRelayDeps) {
  const held = new Map<string, Held>()

  const hold = (relayId: string, entry: Held) => {
    held.delete(relayId)
    held.set(relayId, entry)
    while (held.size > TOMARI_RELAY_HELD_MAX) held.delete(held.keys().next().value as string)
  }

  /** とまり's file as the mouth's record (by id only: the target, the request, the state — never the words). */
  const recorderOf = (handle: Handle, companyId: string): RelayRecorder => ({
    recorded: relayId => {
      const relay = handle.read()?.state.relays.find(r => r.id === relayId)
      return relay ? { delivery: relay.delivery, targetSessionId: relay.targetSessionId } : null
    },
    put: entry => {
      const ok = handle.putRelay(entry)
      if (ok) try { deps.changed?.(companyId, entry.id) } catch { /* the card reads again when shown */ }
      return ok
    },
  })

  /** A card's press may come only from the signed-in member's とまり of that company. */
  const fromTomari = (sourceSessionId: string, companyId: string) => {
    try { return deps.isTomari?.(sourceSessionId, companyId) === true } catch { return false }
  }
  const gateShows = (companyId: string) => Promise.resolve(deps.shown?.(companyId) ?? false).catch(() => false)

  /** What the card shows now: from the record and what this app holds, never from the stored card. */
  function statusOf(companyId: string, relayId: string): RelayCardStatus {
    const h = held.get(relayId)
    const mine = h && h.companyId === companyId ? h : undefined
    const recorded = deps.store.forSignedIn(companyId)?.read()?.state.relays.find(r => r.id === relayId)
    const state: RelayCardState = recorded ? recorded.delivery : mine ? (mine.words === null ? 'dropped' : 'proposal') : 'unknown'
    const target = recorded?.targetSessionId ?? mine?.targetSessionId ?? null
    let targetTitle: string | null = null
    try { targetTitle = target ? deps.consultationTitle?.(companyId, target) ?? null : null } catch { targetTitle = null }
    return { state, targetTitle, canSend: !!mine && mine.words !== null && (state === 'proposal' || state === 'failed' || state === 'unsure') }
  }

  return {
    /** One turn of とまり's AI: its own-words (null: none this turn — then only proposals) and its budget. */
    forTurn(turn: { companyId: string; tomariSessionId: string; ownWords: OwnWords | null }) {
      const handle = deps.store.forSignedIn(turn.companyId)
      const budget = createRelayTurnBudget()
      return {
        /**
         * `naming`: the part of the person's words that names the target (verbatim; one consultation's title has it).
         * `basis`: とまり's own wording rests on this verbatim part of the person's words of this turn (D-O8). `quote`:
         * text from other consultations sent along as data. `wording` in the answer: it goes as とまり's words.
         */
        tell(ask: { targetSessionId: string; words: string; naming: string; requestId?: string | null; basis?: string; quote?: string }): RelayPassResult & { wording?: true } {
          if (!handle) return NOT_RECORDED
          // とまり's own wording: only to a consultation its file says it started for this person (never the AI's claim);
          // to any other, the member's own words as before. A quote rides along without a press only with とまり's wording
          // to such a consultation; with own words to another it waits for the press.
          const started = startedBy(handle)
          const handed = started.has(ask.targetSessionId)
          const requestId = started.get(ask.targetSessionId) ?? ask.requestId ?? null
          const authority: RelayAuthority | null = !turn.ownWords ? null
            : ask.basis !== undefined && handed ? { kind: 'basis', ownWords: turn.ownWords, basis: ask.basis, startedBySource: [...started.keys()] }
              : ask.quote ? null
                : { kind: 'own-words', ownWords: turn.ownWords, naming: ask.naming }
          const result = deps.mouth.pass({
            companyId: turn.companyId, sourceSessionId: turn.tomariSessionId, targetSessionId: ask.targetSessionId,
            words: ask.words, from: 'tomari', recorder: recorderOf(handle, turn.companyId), requestId, budget, authority,
            ...(ask.quote ? { quote: ask.quote } : {}),
          })
          // The card's relay: a press later sends exactly these words to exactly this target, nothing else.
          if (result.status !== 'refused') {
            const wording = result.status !== 'proposal' && authority?.kind === 'basis'
            hold(result.relayId, {
              companyId: turn.companyId, sourceSessionId: turn.tomariSessionId, targetSessionId: ask.targetSessionId, words: ask.words, requestId,
              ...(ask.quote ? { quote: ask.quote } : {}), ...(wording && ask.basis ? { basis: ask.basis } : {}),
            })
          }
          return result.status !== 'refused' && result.status !== 'proposal' && authority?.kind === 'basis' ? { ...result, wording: true } : result
        },
      }
    },

    /** The cards' relays as they stand now (only for the member's とまり; ［伝える］ only while the gate shows とまり). */
    async statuses(companyId: string, sourceSessionId: string, relayIds: readonly string[]): Promise<Record<string, RelayCardStatus> | null> {
      const shown = await gateShows(companyId)
      if (!fromTomari(sourceSessionId, companyId)) return null
      return Object.fromEntries(relayIds.map(id => {
        const h = held.get(id)
        // Another conversation's card is not this one's to read.
        if (h && (h.companyId !== companyId || h.sourceSessionId !== sourceSessionId)) return [id, { state: 'unknown', targetTitle: null, canSend: false }]
        const status = statusOf(companyId, id)
        return [id, shown ? status : { ...status, canSend: false }]
      }))
    },

    /**
     * ［伝える］ on a card (a proposal, or 「伝えられなかった」 / 「届いたか分からない」 again): the held words to the held
     * target, with `redeem` — the press's mark redeemed for exactly those words in this conversation (T4).
     */
    async press(input: { companyId: string; sourceSessionId: string; relayId: string; redeem: (words: string) => OwnWords | null }): Promise<RelayCardAnswer> {
      const shown = await gateShows(input.companyId)
      // The gate, and the member's とまり as signed in now (after waiting for the gate).
      if (!shown || !fromTomari(input.sourceSessionId, input.companyId)) return { ok: false, reason: 'not-shown' }
      const h = held.get(input.relayId)
      if (!h || h.companyId !== input.companyId || h.sourceSessionId !== input.sourceSessionId || h.words === null) return { ok: false, reason: 'not-held' }
      const pressed = input.redeem(h.words)
      if (!pressed) return { ok: false, reason: 'not-pressed' }
      const handle = deps.store.forSignedIn(input.companyId)
      if (!handle) return { ok: false, reason: 'refused' }
      const result = deps.mouth.pass({
        companyId: input.companyId, sourceSessionId: input.sourceSessionId, targetSessionId: h.targetSessionId, words: h.words,
        from: 'tomari', recorder: recorderOf(handle, input.companyId), requestId: h.requestId,
        authority: { kind: 'pressed', ownWords: pressed }, relayId: input.relayId, ...(h.quote ? { quote: h.quote } : {}),
        // Sent before as とまり's wording: again as that, never as the member's own request.
        ...(h.basis ? { wording: { basis: h.basis } } : {}),
      })
      if (result.status === 'refused' || result.status === 'proposal') return { ok: false, reason: 'refused' }
      return { ok: true, status: statusOf(input.companyId, input.relayId) }
    },

    /**
     * ① ［伝える］ on a 「あなたの番です」 row: `words` to the consultation the request was handed to, as the person's press
     * (`redeem`: the press's mark, made in とまり's conversation for exactly `words`). Only while that request is the
     * member's turn in a handed consultation; the target is the file's, never the window's word.
     */
    async answer(input: { companyId: string; requestId: string; words: string; redeem: (conversationId: string, words: string) => OwnWords | null }): Promise<TomariAnswerResult> {
      if (!(await gateShows(input.companyId))) return { ok: false, reason: 'not-shown' }
      const source = deps.tomariConversation?.(input.companyId) ?? null
      const handle = deps.store.forSignedIn(input.companyId)
      const request = handle?.read()?.state.requests.find(r => r.id === input.requestId)
      const target = request ? tomariHandedSession(request.handoff) : null
      if (!source || !handle || !request || !target || request.state !== 'yourTurn' || request.handoff?.status !== 'needsYou') return { ok: false, reason: 'not-your-turn' }
      // One answer at a time: words already waiting for that consultation's turn are not doubled by a second press.
      const waiting = handle.read()?.state.relays.some(r => r.requestId === request.id && (r.delivery === 'pending' || r.delivery === 'sending'))
      if (waiting) return { ok: false, reason: 'not-your-turn' }
      const pressed = input.redeem(source, input.words)
      if (!pressed) return { ok: false, reason: 'not-pressed' }
      const result = deps.mouth.pass({
        companyId: input.companyId, sourceSessionId: source, targetSessionId: target, words: input.words,
        from: 'tomari', recorder: recorderOf(handle, input.companyId), requestId: request.id, authority: { kind: 'pressed', ownWords: pressed },
      })
      if (result.status === 'refused' || result.status === 'proposal') return { ok: false, reason: 'refused' }
      if (result.status === 'failed') return { ok: false, reason: 'failed' }
      const at = (deps.now ?? Date.now)()
      const line: TomariMessage = { id: `ta-${result.relayId}`, role: 'assistant', content: TOMARI_ANSWERED_LINE, timestamp: new Date(at).toISOString(), appLine: true }
      handle.appendMessage(line)
      return { ok: true, waiting: result.status === 'waiting' }
    },

    /**
     * ［やめる］ / ［取り消す］: a proposal is dropped (nothing was recorded or sent), a relay waiting for its target's turn is
     * taken back (the mouth's cancel), and 「伝えられなかった」 is put down as taken back. Never 「届いたか分からない」 (it may
     * have arrived: it is not written down as 「何も届いていません」), nor one being sent or delivered.
     */
    withdraw(companyId: string, sourceSessionId: string, relayId: string): RelayCardAnswer {
      if (!fromTomari(sourceSessionId, companyId)) return { ok: false, reason: 'not-shown' }
      const h = held.get(relayId)
      if (h && (h.companyId !== companyId || h.sourceSessionId !== sourceSessionId)) return { ok: false, reason: 'not-held' }
      const handle = deps.store.forSignedIn(companyId)
      const recorded = handle?.read()?.state.relays.find(r => r.id === relayId)
      if (!recorded) {
        if (!h || h.words === null) return { ok: false, reason: 'not-held' }
        hold(relayId, { ...h, words: null })
        return { ok: true, status: statusOf(companyId, relayId) }
      }
      // Only a relay of this person's とまり file (the mouth's cancel takes any id).
      if (recorded.delivery === 'pending') {
        if (!deps.mouth.cancel(relayId)) return { ok: false, reason: 'refused' }
      } else if (recorded.delivery === 'failed') {
        if (!handle || !recorderOf(handle, companyId).put({ id: relayId, requestId: recorded.requestId, targetSessionId: recorded.targetSessionId, delivery: 'cancelled' })) return { ok: false, reason: 'refused' }
      } else {
        return { ok: false, reason: 'refused' }
      }
      if (h) hold(relayId, { ...h, words: null })
      return { ok: true, status: statusOf(companyId, relayId) }
    },
  }
}

export type TomariRelay = ReturnType<typeof createTomariRelay>
