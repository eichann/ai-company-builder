/**
 * 「頼んだこと」 — what the member asked とまり for — and the state each one is in (とまり design 2026-11-30 §3-3,
 * piece T1). Pure: the app (とまり's file, T2; the row above the inbox, T12) derives a state from facts the app and
 * the server keep, never from what an AI wrote.
 *
 * Invariants (design §6-1):
 * - 「済みました」 comes from records and cards only (#5): `tomariRequestState` takes `TomariRequestFacts`, which
 *   holds literal states, booleans and a count — no text field, so an AI's 「伝えました」 cannot reach it (checked at
 *   compile time below, `NoText`). An unpressed card keeps it 「あなたの番です」 whatever the AI said.
 * - A saved state is only ever `tomariRefreshed`'s answer: とまり's store takes facts, never a state.
 * - Seven states only; the top one wins (`TOMARI_REQUEST_STATES` is that order, also the list's order).
 * - 「分かりません」 when a fact cannot be confirmed: never turned into 「済みました」 or 「止まりました」 by guessing.
 * - After the app was closed, nothing restarts by itself: a handoff that was working is 「止まりました」, a word
 *   being passed on is 「伝えられませんでした」 or 「届いたか分からない」, and neither is sent again without the
 *   member's press (`tomariAfterRestart`, `tomariRelayMaySendItself`).
 * - ② Within 「あなたの番です」 the longest waiting comes first; the states' order never changes.
 * - ⑤ 「進めています」 that has not moved for a while gets a note; it stays the same state and raises nothing.
 *
 * Times are this PC's clock in ms (the facts live on this PC only); a time in the future (the clock was turned
 * back) never makes something look older than it is.
 */

import type { RelayDelivery } from './relay'

/** The seven states, the winning one first (design §3-3). Also the order of the list above the inbox. */
export const TOMARI_REQUEST_STATES = ['stopped', 'yourTurn', 'working', 'waiting', 'result', 'done', 'unknown'] as const
export type TomariRequestState = typeof TOMARI_REQUEST_STATES[number]

/** What the member reads for each state (design §2-5, §3-3). */
export const TOMARI_REQUEST_STATE_WORDS: Readonly<Record<TomariRequestState, string>> = Object.freeze({
  stopped: '止まりました',
  yourTurn: 'あなたの番です',
  working: '進めています',
  waiting: '待っています',
  result: '結果が届いています',
  done: '済みました',
  unknown: '分かりません',
})

/**
 * The last known status of the consultation とまり handed the work to, as the app saw it (kept in とまり's file;
 * an open tab's status alone is not a record, design §3-3).
 * - `queued`: waiting in the app's queue for a slot (design §5-4 「ほかの相談が終わってから始めます」).
 * - `working`: its AI is at work.
 * - `needsYou`: a card not pressed, a question from the AI, or 「確認をお願いします」.
 * - `finished`: its AI finished the turn.
 * - `failed`: the turn failed, or the AI is stopped there.
 * - `interrupted`: the app was closed (or the PC slept it away) while it worked.
 * - `notStarted`: the queue's day ran out before it began (「始めませんでした」).
 * - `gone`: the consultation is no longer there; what happened cannot be told.
 */
export type TomariHandoffStatus = 'queued' | 'working' | 'needsYou' | 'finished' | 'failed' | 'interrupted' | 'notStarted' | 'gone'

export interface TomariHandoffFacts {
  status: TomariHandoffStatus
  /**
   * The member has opened its latest result. Whoever records a new finish clears it, so a consultation that
   * finished again shows 「結果が届いています」 again.
   */
  resultSeen: boolean
}

/**
 * A linked record as the server answered for the member (by id; the app never keeps its title here).
 * - `othersTurn`: open, waiting for someone else (the other side's turn, a reply, an approval).
 * - `yourTurn`: open, and the turn is the member's.
 * - `closed`: final.
 * - `unreadable`: the member can no longer read it (or it is gone): its state cannot be told.
 * A record that waits too long stays `othersTurn` here: the watch (気づき) raises it, not 「頼んだこと」
 * (design §3-3, one place only).
 */
export type TomariLinkedRecordStatus = 'othersTurn' | 'yourTurn' | 'closed' | 'unreadable'

/**
 * Words とまり passes on to another consultation (design §5-5): written down before they are sent. The one list is
 * the relay's (`shared/relay.ts` `RelayDelivery`, the mouth's); とまり keeps it per relay.
 * - `pending`: waiting for that consultation's AI to finish its turn (「作業が終わったら伝えます」).
 * - `sending`: written down as being sent now.
 * - `delivered`: it arrived (「伝えました」).
 * - `failed`: not delivered (「伝えられませんでした」), e.g. the app was closed before it could be.
 * - `unsure`: it may or may not have arrived (「届いたか分からない」): the app stopped while sending.
 * - `cancelled`: the member took it back before it arrived.
 */
export type TomariRelayDelivery = RelayDelivery

/** Everything a request's state is derived from. Deliberately no text: see `NoText` below. */
export interface TomariRequestFacts {
  /** The consultation it was handed to, if any. */
  handoff: TomariHandoffFacts | null
  /** The records it is linked to, if any. */
  records: readonly TomariLinkedRecordStatus[]
  /** Words passed on for it, if any. */
  relays: readonly TomariRelayDelivery[]
  /** Cards for it in とまり's own conversation the member has not pressed yet (頼む案, まとめて片づける…). */
  unpressedCards: number
  /** An admin has the AI stopped for this member (the app's current answer). */
  aiStopped: boolean
}

/**
 * The request's state; the top one of `TOMARI_REQUEST_STATES` that holds wins. 「済みました」 needs every fact
 * settled; anything that cannot be confirmed leaves it 「分かりません」.
 */
export function tomariRequestState(facts: TomariRequestFacts): TomariRequestState {
  const h = facts.handoff
  const holds: Record<Exclude<TomariRequestState, 'done' | 'unknown'>, boolean> = {
    stopped: (h !== null && (h.status === 'failed' || h.status === 'interrupted' || h.status === 'notStarted'
      || (facts.aiStopped && (h.status === 'working' || h.status === 'queued'))))
      || facts.relays.includes('failed'),
    yourTurn: facts.unpressedCards > 0 || h?.status === 'needsYou' || facts.records.includes('yourTurn'),
    working: h?.status === 'working',
    waiting: h?.status === 'queued' || facts.records.includes('othersTurn')
      || facts.relays.includes('pending') || facts.relays.includes('sending'),
    result: h?.status === 'finished' && !h.resultSeen,
  }
  for (const state of TOMARI_REQUEST_STATES) {
    if (state === 'done' || state === 'unknown') break
    if (holds[state]) return state
  }
  const unconfirmed = (h?.status === 'gone' && !h.resultSeen)
    || facts.records.includes('unreadable')
    || facts.relays.includes('unsure')
  return unconfirmed ? 'unknown' : 'done'
}

/**
 * What the app sets when it starts again (after a close, a crash or a sleep that ended it): nothing that was under
 * way goes on by itself (design §6-3, invariant 10). A handoff that worked is 「止まりました」 (the member presses
 * ［続ける］); one still queued did not start; words waiting to be passed on were not passed on; words being sent
 * may have arrived or not, and are checked before the member sends them again.
 */
export function tomariAfterRestart(status: TomariHandoffStatus): TomariHandoffStatus
export function tomariAfterRestart(delivery: TomariRelayDelivery): TomariRelayDelivery
export function tomariAfterRestart(value: TomariHandoffStatus | TomariRelayDelivery): TomariHandoffStatus | TomariRelayDelivery {
  switch (value) {
    case 'working': return 'interrupted'
    case 'queued': return 'notStarted'
    case 'pending': return 'failed'
    case 'sending': return 'unsure'
    default: return value
  }
}

/**
 * The app may pass words on without a new press from the member only while they wait for the other AI's turn to
 * end in this run of the app. 「伝えられなかった」 and 「届いたか分からない」 go again only by the member's
 * ［伝える］ (design §5-5: never sent twice by itself).
 */
export function tomariRelayMaySendItself(delivery: TomariRelayDelivery): boolean {
  return delivery === 'pending'
}

/**
 * When the request entered its current state: kept while the state stays, `now` when it changes. とまり's file
 * keeps it (for 「あなたの番です」 it is when the member's turn began, ②; for 「済みました」 when it was done).
 */
export function tomariStateSince(prev: { state: TomariRequestState; since: number } | null, next: TomariRequestState, now: number): number {
  return prev !== null && prev.state === next ? prev.since : now
}

export interface TomariListedRequest {
  state: TomariRequestState
  /** `tomariStateSince` of the current state. */
  since: number
}

/**
 * The one place a request's state is decided (and when it began): from its facts, never from a caller's word.
 * とまり's file keeps the answer next to the facts; the store derives it again on every change of either
 * (`tomariStateDerived` in `tomari-file.ts`) — a put, a relay, the app's start after a close.
 */
export function tomariRefreshed(prev: TomariListedRequest | null, facts: TomariRequestFacts, now: number): TomariListedRequest {
  const state = tomariRequestState(facts)
  return { state, since: tomariStateSince(prev, state, now) }
}

/**
 * The list's order (②): by state, the winning one first; within 「あなたの番です」 the one waiting longest first;
 * otherwise as given (stable).
 */
export function tomariRequestOrder<T extends TomariListedRequest>(items: readonly T[]): T[] {
  const rank = (s: TomariRequestState) => TOMARI_REQUEST_STATES.indexOf(s)
  return items
    .map((item, at) => ({ item, at }))
    .sort((a, b) => rank(a.item.state) - rank(b.item.state)
      || (a.item.state === 'yourTurn' ? a.item.since - b.item.since : 0)
      || a.at - b.at)
    .map(({ item }) => item)
}

/** ⌘K 「次のあなたの番へ」: the 「あなたの番です」 that has waited longest, or null. */
export function tomariNextYourTurn<T extends TomariListedRequest>(items: readonly T[]): T | null {
  return tomariRequestOrder(items).find(item => item.state === 'yourTurn') ?? null
}

/** 「済みました」 leaves the list after a day (とまり still remembers it). */
export const TOMARI_DONE_SHOWN_MS = 24 * 60 * 60_000

/** Whether the request is still listed above the inbox. */
export function tomariRequestListed(item: TomariListedRequest, now: number): boolean {
  return item.state !== 'done' || now - item.since < TOMARI_DONE_SHOWN_MS
}

/**
 * Whether the member may put the request's row away: over, stopped, or not to be told. Never one under way, with a
 * result to see or waiting for the member — putting that away would hide it.
 */
export function tomariPutAwayAllowed(state: TomariRequestState): boolean {
  return state === 'done' || state === 'stopped' || state === 'unknown'
}

/** ⑤ 「進めています」 with no move for this long gets its note (30 minutes to start with; design D25). */
export const TOMARI_STILL_AFTER_MS = 30 * 60_000

/**
 * ⑤ How long a 「進めています」 request's consultation has not moved, when that is at least
 * `TOMARI_STILL_AFTER_MS`; null otherwise (another state, no move known, or a move in the future).
 */
export function tomariStillFor(state: TomariRequestState, lastMoveAt: number | null, now: number): number | null {
  if (state !== 'working' || lastMoveAt === null) return null
  const still = now - lastMoveAt
  return still >= TOMARI_STILL_AFTER_MS ? still : null
}

/** A span in the member's words, rounded down: 「45分」「2時間」「3日」. */
export function tomariSpanWords(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 60) return `${minutes}分`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${hours}時間` : `${Math.floor(hours / 24)}日`
}

/** ② 「2時間待ち」 beside a 「あなたの番です」 row. */
export function tomariWaitedWords(ms: number): string {
  return `${tomariSpanWords(ms)}待ち`
}

/** ⑤ The note added to 「進めています」: 「30分 動きがありません」. Not 「止まりました」: long work shows it too. */
export function tomariStillWords(ms: number): string {
  return `${tomariSpanWords(ms)} 動きがありません`
}

// Invariant #5, at compile time: the facts hold no free text (only literal states, booleans and numbers), so a
// state can never be derived from what an AI wrote. Adding a `string` field anywhere in them fails the typecheck.
type NoText<T> = T extends string ? (string extends T ? false : true)
  : T extends readonly (infer U)[] ? NoText<U>
  : T extends object ? { [K in keyof T]-?: NoText<T[K]> }[keyof T] extends true ? true : false
  : true
const factsHoldNoText: NoText<TomariRequestFacts> = true
void factsHoldNoText
