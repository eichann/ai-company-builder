/**
 * とまり's 「伝える」 (design §5-5, piece T6): the one place that decides "this is とまり" for the relay mouth
 * (`features/relay/mouth.ts`, which knows no とまり). It names the source (`from: 'tomari'`, とまり's own conversation),
 * writes each relay into とまり's file for the person signed in when the work started (`forSignedIn`, taken once per
 * turn or press: work that outlives a sign-in never writes into the next person's file), and keeps one AI turn's budget.
 *
 * Two ways in, nothing else:
 * - `forTurn`: とまり's AI, in a turn with the person's own words (T4's redeemed marks). Words go by themselves only
 *   when verbatim theirs and to the one consultation their words name; else a proposal (the card's ［伝える］).
 * - `pressed`: the person pressed ［伝える］ on a card, its mark redeemed by main for exactly those words.
 */
import type { OwnWords } from '../../../shared/own-words'
import { createRelayTurnBudget } from '../../../shared/relay'
import type { RelayMouth, RelayPassResult, RelayRecorder } from '../relay/mouth'
import type { TomariStore } from './store'

type Handle = NonNullable<ReturnType<TomariStore['forSignedIn']>>

/** とまり's file as the mouth's record (by id only: the target, the request, the state — never the words). */
function recorderOf(handle: Handle): RelayRecorder {
  return {
    recorded: relayId => {
      const relay = handle.read()?.state.relays.find(r => r.id === relayId)
      return relay ? { delivery: relay.delivery, targetSessionId: relay.targetSessionId } : null
    },
    put: entry => handle.putRelay(entry),
  }
}

/** Without a file to write to (nobody signed in, the sign-in changed): nothing is ever sent. */
const NOT_RECORDED: RelayPassResult = { status: 'refused', reason: 'not-recorded' }

export function createTomariRelay(deps: { mouth: Pick<RelayMouth, 'pass'>; store: Pick<TomariStore, 'forSignedIn'> }) {
  return {
    /** One turn of とまり's AI: its own-words (null: none this turn — then only proposals) and its budget. */
    forTurn(turn: { companyId: string; tomariSessionId: string; ownWords: OwnWords | null }) {
      const handle = deps.store.forSignedIn(turn.companyId)
      const budget = createRelayTurnBudget()
      return {
        /** `naming`: the part of the person's words that names the target (verbatim; one consultation's title has it). */
        tell(ask: { targetSessionId: string; words: string; naming: string; requestId?: string | null }): RelayPassResult {
          if (!handle) return NOT_RECORDED
          return deps.mouth.pass({
            companyId: turn.companyId, sourceSessionId: turn.tomariSessionId, targetSessionId: ask.targetSessionId,
            words: ask.words, from: 'tomari', recorder: recorderOf(handle), requestId: ask.requestId ?? null, budget,
            authority: turn.ownWords ? { kind: 'own-words', ownWords: turn.ownWords, naming: ask.naming } : null,
          })
        },
      }
    },

    /** The person's ［伝える］ on a card in とまり's conversation (a proposal, or 「伝えられなかった」「届いたか分からない」 again). */
    pressed(press: { companyId: string; tomariSessionId: string; targetSessionId: string; words: string; pressed: OwnWords | null; relayId?: string; requestId?: string | null }): RelayPassResult {
      const handle = deps.store.forSignedIn(press.companyId)
      if (!handle) return NOT_RECORDED
      return deps.mouth.pass({
        companyId: press.companyId, sourceSessionId: press.tomariSessionId, targetSessionId: press.targetSessionId,
        words: press.words, from: 'tomari', recorder: recorderOf(handle), requestId: press.requestId ?? null,
        authority: press.pressed ? { kind: 'pressed', ownWords: press.pressed } : null,
        ...(press.relayId !== undefined ? { relayId: press.relayId } : {}),
      })
    },
  }
}

export type TomariRelay = ReturnType<typeof createTomariRelay>
