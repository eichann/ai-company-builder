/**
 * The one mouth that passes words to another consultation of this person on this PC (「伝える」, とまり design §5-5,
 * N11, piece T6; chat-and-agents.md "Passing words to another consultation"). とまり's 「伝える」 uses it today; ①
 * ［答える］ and ③ the review hand-off (features/tomari/review.ts) use it too — no other way of delivering words into a consultation is made.
 * It knows no とまり: who passes (`from`), the record (`RelayRecorder`, the caller's for the person the work started for)
 * and the window side (`RelayDeliveryPort`) are handed in. No Electron: tests run it under plain Node.
 *
 * What it guarantees (the rules are `shared/relay.ts`):
 * - the target is refused unless it is a consultation in this company's history, not the source, not an automatic one;
 * - words go without a press only when `relayAuthorized`; else the answer is a proposal and nothing is recorded or sent;
 *   the source's wording (`basis` authority) reaches the target in its own frame with the person's words it rests on, and
 *   a quote only as an outside block (`relayMessageText`);
 * - written down before it acts: `pending` before the offer to the target's tab, `sending` before that tab sends
 *   (`begin`; back to `pending` by `requeue` when the send was refused as busy), `delivered` / `failed` when it says
 *   how it went (`settle`); a record that cannot be written stops it;
 * - one id, one delivery: `begin` lets each relay send once; a relay already in the target's history is settled
 *   delivered, never sent again; 「伝えられなかった」 / 「届いたか分からない」 go again only with the person's press
 *   (`pressed` authority), after looking for the message in the target first;
 * - the words live in memory only while on their way (never in a record, never logged);
 * - into a running turn only by `relayMaySteer` (the person's own words, explicitly asked to tell the consultation they
 *   named; owner decision 2026-12-17 A) and only through the injected `RelaySteerPort`: `sending` is written before the
 *   push; read → `delivered`; the turn could not take it (none runs, an agent without steering) or ended before reading
 *   it → back to `pending` and offered to the tab as the next turn, as before; a push that broke → `unsure`.
 */
import { randomUUID } from 'node:crypto'
import {
  RELAY_ID_RE, RELAY_MAX_CHARS, RELAY_QUOTE_MAX_CHARS, relayAuthorized, relayMaySteer, relayMessageId, relayMessageText, relaySteerPartId, relayTargetRefusal,
  type RelayAuthority, type RelayDelivery, type RelayMark, type RelayOffer, type RelayRefusal, type RelaySource, type RelaySteerStatus,
} from '../../../shared/relay'

export type { RelayOffer }

/** Where the relay is written down: the caller's, bound to the person the work started for. */
export interface RelayRecorder {
  /** The relay's last recorded state and target, or null (never recorded). */
  recorded(relayId: string): { delivery: RelayDelivery; targetSessionId: string } | null
  /** Writes it (durably, before returning true); false = not written (then nothing is sent). */
  put(entry: { id: string; requestId: string | null; targetSessionId: string; delivery: RelayDelivery }): boolean
}

/** What the mouth reads of the target (this company's history and the app's runs). */
export interface RelayTargets {
  /** This company's consultations on this PC (id and title as listed), or null when they cannot be read. */
  consultations(companyId: string): readonly { id: string; title: string }[] | null
  /** 「AI の番」, a scheduled job's or a business plugin step's run: no person in it. */
  automatic(companyId: string, sessionId: string): boolean
  /** The consultation's stored history has this message. */
  hasMessage(companyId: string, sessionId: string, messageId: string): boolean
}

/** The window side: hands an offer to the tab of the target (opening one when none shows it). */
export interface RelayDeliveryPort {
  /** False when no window could take it (then it is 「伝えられませんでした」). */
  offer(offer: RelayOffer): boolean
  /** The person took it back before it was sent. */
  withdraw(relayId: string): void
}

/**
 * Pushing words into the target's running turn (main's chat turns, `steerRelay`): only a turn of that company's
 * consultation that runs now; `unavailable` when none can take them (none runs, the agent cannot steer — the api-key
 * mode), `not-delivered` when the turn ended before its AI read them, `unsure` when the agent could not tell. Absent:
 * never into a running turn.
 */
export interface RelaySteerPort {
  steer(companyId: string, sessionId: string, text: string, mark: RelayMark): Promise<RelaySteerStatus>
  /**
   * Takes words the turn did not read out of the consultation's stored history, so "never twice" does not count them
   * when they go again (the tab that holds the conversation takes them out of what it shows when it gets the offer).
   */
  forgetUnread(companyId: string, sessionId: string, mark: RelayMark): void
}

export interface RelayPass {
  companyId: string
  /** The consultation the words come from (never the target). */
  sourceSessionId: string
  targetSessionId: string
  words: string
  from: RelaySource
  authority: RelayAuthority | null
  recorder: RelayRecorder
  /** The 「頼んだこと」 it is for, if any (kept in the record by id). */
  requestId?: string | null
  /** One AI turn's budget (`createRelayTurnBudget`); absent for a press. */
  budget?: { take(targetId: string): RelayRefusal | null }
  /** Sending an earlier relay again (a proposal pressed, 「伝えられなかった」, 「届いたか分からない」). */
  relayId?: string
  /** Text quoted from other consultations' results or questions, sent along as data (an outside block), never as words. */
  quote?: string
  /**
   * The words are the source's own wording, resting on these words of the person's (a press sending it again keeps how
   * it reads: 「とまりの言葉」 with its basis). Implied by a `basis` authority.
   */
  wording?: { basis: string }
}

export type RelayPassResult =
  | { status: 'refused'; reason: RelayRefusal }
  /** Not the person's own words (or not to the one consultation they named): a card the person presses. */
  | { status: 'proposal'; relayId: string }
  /**
   * Offered to the target's tab: it goes as that consultation's next turn. `steering`: first pushed into its running
   * turn (the person asked to tell it; `relayMaySteer`) — as the next turn only if that turn cannot take it.
   */
  | { status: 'waiting'; relayId: string; steering?: true }
  /** It was in the target already (sent before): settled, not sent again. */
  | { status: 'delivered'; relayId: string }
  /** No window could take it: 「伝えられませんでした」. */
  | { status: 'failed'; relayId: string }

interface Live {
  companyId: string
  sessionId: string
  requestId: string | null
  recorder: RelayRecorder
  messageId: string
  state: 'pending' | 'sending'
}

export interface RelayMouthDeps {
  targets: RelayTargets
  port: RelayDeliveryPort
  /** Into a running turn (owner decision 2026-12-17 A); absent = always the next turn. */
  steer?: RelaySteerPort
  newId?: () => string
  log?: Pick<Console, 'warn'>
}

export function createRelayMouth(deps: RelayMouthDeps) {
  const newId = deps.newId ?? (() => randomUUID())
  const log = deps.log ?? console
  const live = new Map<string, Live>()

  const record = (relayId: string, at: Pick<Live, 'recorder' | 'requestId' | 'sessionId'>, delivery: RelayDelivery): boolean => {
    try {
      return at.recorder.put({ id: relayId, requestId: at.requestId, targetSessionId: at.sessionId, delivery })
    } catch {
      return false
    }
  }

  /** Only the tab of this relay's target, while it is in the state asked. */
  const liveFor = (relayId: unknown, companyId: unknown, sessionId: unknown, state: Live['state'] | null): Live | null => {
    if (typeof relayId !== 'string') return null
    const entry = live.get(relayId)
    if (!entry || entry.companyId !== companyId || entry.sessionId !== sessionId) return null
    return state === null || entry.state === state ? entry : null
  }

  /** Hands the offer to the target's tab (its next turn); none took it → 「伝えられませんでした」. */
  const offerToTab = (relayId: string, entry: Live, offer: RelayOffer): boolean => {
    let offered = false
    try { offered = deps.port.offer(offer) } catch { offered = false }
    if (offered) return true
    live.delete(relayId)
    record(relayId, entry, 'failed')
    log.warn('[relay] no window took the words to pass on')
    return false
  }

  /**
   * Into the running turn, then — when it could not take them — back to waiting for the next turn (written first) and
   * offered to the tab as before. Only while this relay is still the one being sent (nothing else moves a `sending` one
   * but its own tab, which has no offer yet).
   */
  const steerFirst = async (port: RelaySteerPort, relayId: string, entry: Live, offer: RelayOffer): Promise<void> => {
    let status: RelaySteerStatus
    try { status = await port.steer(entry.companyId, entry.sessionId, offer.text, offer.mark) } catch { status = 'unsure' }
    if (live.get(relayId) !== entry || entry.state !== 'sending') return
    if (status === 'delivered' || status === 'unsure') {
      // Read in the running turn; or it may have arrived (the push broke, the agent could not tell): 「届いたか分からない」,
      // never sent twice by itself.
      live.delete(relayId)
      if (status === 'unsure') log.warn('[relay] whether the running turn read the words is not known')
      record(relayId, entry, status)
      return
    }
    // Not read: out of the stored history first, so a later press is not taken for 「届いていた」.
    if (status === 'not-delivered') try { port.forgetUnread(entry.companyId, entry.sessionId, offer.mark) } catch { log.warn('[relay] unread words could not be taken out of the history') }
    // Not written back to waiting: it stays 「送るところ」 (after a restart 「届いたか分からない」), never sent twice.
    if (!record(relayId, entry, 'pending')) { live.delete(relayId); return }
    entry.state = 'pending'
    offerToTab(relayId, entry, status === 'not-delivered' ? { ...offer, unreadSteerPartId: relaySteerPartId(offer.mark) } : offer)
  }

  return {
    /** Passes words on, or answers why not (see the head of this file). */
    pass(input: RelayPass): RelayPassResult {
      const { companyId, targetSessionId, words, from } = input
      const consultations = deps.targets.consultations(companyId)
      const refusal = relayTargetRefusal({
        sessionId: targetSessionId,
        sourceSessionId: input.sourceSessionId,
        exists: !!consultations && consultations.some(c => c.id === targetSessionId),
        automatic: deps.targets.automatic(companyId, targetSessionId),
      })
      if (refusal) return { status: 'refused', reason: refusal }
      if (typeof words !== 'string' || words.trim() === '' || words.length > RELAY_MAX_CHARS) return { status: 'refused', reason: 'too-long' }
      if (input.quote !== undefined && (typeof input.quote !== 'string' || input.quote.length > RELAY_QUOTE_MAX_CHARS)) return { status: 'refused', reason: 'too-long' }
      const again = input.relayId !== undefined
      if (again && (typeof input.relayId !== 'string' || !RELAY_ID_RE.test(input.relayId))) return { status: 'refused', reason: 'not-recorded' }
      const relayId = again ? input.relayId as string : newId()
      if (live.has(relayId)) return { status: 'refused', reason: 'in-flight' }
      const recorded = again ? input.recorder.recorded(relayId) : null
      // Sent again only to the consultation it was for (one that did arrive there is looked for there, below).
      if (recorded && recorded.targetSessionId !== targetSessionId) return { status: 'refused', reason: 'other-target' }
      const before = recorded?.delivery ?? null
      if (before === 'delivered' || before === 'cancelled') return { status: 'refused', reason: 'settled' }
      if (before === 'pending' || before === 'sending') return { status: 'refused', reason: 'in-flight' }
      // 「伝えられなかった」 / 「届いたか分からない」 never go again by themselves: only the person's press sends them.
      if ((before === 'failed' || before === 'unsure') && input.authority?.kind !== 'pressed') return { status: 'refused', reason: 'not-pressed' }
      const spent = input.budget?.take(targetSessionId)
      if (spent) return { status: 'refused', reason: spent }
      if (!relayAuthorized(words, targetSessionId, input.authority, consultations ?? [])) return { status: 'proposal', relayId }

      const mark: RelayMark = { id: relayId, from }
      const messageId = relayMessageId(mark)
      const at = { recorder: input.recorder, requestId: input.requestId ?? null, sessionId: targetSessionId }
      // Sent before (「届いたか分からない」 that did arrive): settled, not sent twice.
      if (deps.targets.hasMessage(companyId, targetSessionId, messageId)) {
        return record(relayId, at, 'delivered') ? { status: 'delivered', relayId } : { status: 'refused', reason: 'not-recorded' }
      }
      // Written down before anything is offered: no record, no relay.
      if (!record(relayId, at, 'pending')) return { status: 'refused', reason: 'not-recorded' }
      const entry: Live = { companyId, sessionId: targetSessionId, requestId: at.requestId, recorder: input.recorder, messageId, state: 'pending' }
      live.set(relayId, entry)
      // Whose words they are, said in what the target reads: the source's wording carries the person's words it rests on.
      const authority = input.authority
      const basis = authority?.kind === 'basis' ? authority.basis : input.wording?.basis
      const text = basis !== undefined
        ? relayMessageText(from, words, { kind: 'wording', basis, quote: input.quote })
        : relayMessageText(from, words, { quote: input.quote })
      const offer: RelayOffer = { relayId, companyId, sessionId: targetSessionId, mark, messageId, text, reopen: authority?.kind === 'pressed' }
      // The person asked to tell it now: into the running turn first, written down as being sent before the push.
      if (deps.steer && relayMaySteer(words, authority, { quote: input.quote, wording: input.wording }) && record(relayId, at, 'sending')) {
        entry.state = 'sending'
        void steerFirst(deps.steer, relayId, entry, offer)
        return { status: 'waiting', relayId, steering: true }
      }
      if (offerToTab(relayId, entry, offer)) return { status: 'waiting', relayId }
      return { status: 'failed', relayId }
    },

    /**
     * The target's tab is about to send it as its next turn: `sending` is written down first (true = send now). Once
     * per relay; only for that tab's company and consultation.
     */
    begin(relayId: unknown, companyId: unknown, sessionId: unknown): boolean {
      const entry = liveFor(relayId, companyId, sessionId, 'pending')
      if (!entry) return false
      // Not written down: not sent; it stays waiting (the tab may ask again, the person may take it back).
      if (!record(relayId as string, entry, 'sending')) return false
      entry.state = 'sending'
      return true
    },

    /**
     * The send did not go out (the chat server answered 409 RELAY_TARGET_BUSY: a turn of the target began meanwhile):
     * back to waiting for its next turn, written down first. The tab drops the message it did not send.
     */
    requeue(relayId: unknown, companyId: unknown, sessionId: unknown): boolean {
      const entry = liveFor(relayId, companyId, sessionId, 'sending')
      if (!entry || !record(relayId as string, entry, 'pending')) return false
      entry.state = 'pending'
      return true
    },

    /**
     * How it went, from the target's tab: `delivered` after the message was sent (or was found there already — then
     * only if its history has it), `failed` when it could not be, `unsure` when the send broke after it may have
     * reached the AI. Anything else, or another tab: ignored.
     */
    settle(relayId: unknown, companyId: unknown, sessionId: unknown, outcome: unknown): boolean {
      const entry = liveFor(relayId, companyId, sessionId, null)
      if (!entry || (outcome !== 'delivered' && outcome !== 'failed' && outcome !== 'unsure')) return false
      // 「届いたか分からない」 only once the tab was sending it.
      if (outcome === 'unsure' && entry.state !== 'sending') return false
      if (outcome === 'delivered' && entry.state === 'pending' && !deps.targets.hasMessage(entry.companyId, entry.sessionId, entry.messageId)) return false
      live.delete(relayId as string)
      return record(relayId as string, entry, outcome)
    },

    /** Still waiting for this consultation's turn (a `begin` refused only because 「送るところ」 could not be written). */
    waiting(relayId: unknown, companyId: unknown, sessionId: unknown): boolean {
      return liveFor(relayId, companyId, sessionId, 'pending') !== null
    },

    /** Words wait for this consultation (`pending` or `sending`): it is in use, never put away meanwhile (archive memo I3). */
    waitsFor(companyId: string, sessionId: string): boolean {
      for (const entry of live.values()) if (entry.companyId === companyId && entry.sessionId === sessionId) return true
      return false
    },

    /** The person took it back while it waited for the target's turn (「取り消す」); too late once it is being sent. */
    cancel(relayId: unknown): boolean {
      const entry = typeof relayId === 'string' ? live.get(relayId) : undefined
      if (!entry || entry.state !== 'pending') return false
      live.delete(relayId as string)
      try { deps.port.withdraw(relayId as string) } catch { /* the tab is gone: nothing will be sent */ }
      return record(relayId as string, entry, 'cancelled')
    },
  }
}

export type RelayMouth = ReturnType<typeof createRelayMouth>
