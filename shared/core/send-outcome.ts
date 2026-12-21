// これを外すと起きる事故：届いたか分からない送信を「送れていない」と読み、Slack に同じ返事を二度送る（#1279）。送って答えのない書き込み（pending）を「済んだ」と読み、届いていないのに済んだと見せる（#1383）
/**
 * What happened to something sent outside — a mail, a Slack reply, a write to a connected service, a relayed write:
 * the one copy of the words and of the judgement. Before, seven places spelled the failure words themselves and
 * each caller decided again which of them "may have gone out"; one of those decisions read 「分からない」 as
 * 「送れていない」 and a second press posted the same Slack reply twice (#1279).
 *
 * Three states, and who said so:
 * - 送れた `sent`: the outside service answered that it took it (`outside`), or, after an unknown answer, the member
 *   looked and said it was there (`member`: outbound-mail's 送られていた).
 * - 送れていない `not-sent`: nothing left ACB (`acb`), the service refused or asked to slow down (`outside`), or the
 *   member looked and said it was not there (`member`: 送られていなかった). Only this state allows sending again.
 * - 分からない `unknown`: the answer was lost, or the service failed on its side (5xx) — it may have been applied.
 *   Never sent again by ACB; a person (or a lookup by the request's own id) settles it.
 *
 * `SendOutcome` is a checked type (shared/guardrails/gates.mjs): only this file makes one, so a caller cannot write
 * its own "this did not go out" — it asks `mayHaveLeft` / `provenNotSent`. A failure word this file does not know
 * is 分からない, never 送れていない.
 */

/** How a call to an outside service failed: the clients' one list (Google, Slack, connector plugins, the role ports). */
export type SendFailureKind = 'not-sent' | 'refused' | 'rate-limited' | 'server-error' | 'unknown'

/** 送れた / 送れていない / 分からない (also the stored words of a send attempt: outbound_sends.outcome). */
export type SendState = 'sent' | 'not-sent' | 'unknown'

/**
 * Who knows the state: `outside` — the service answered (it took it, refused it, or said "not now": a 429, or the pace
 * ACB keeps in front of a service, which also holds the request back); `acb` — nothing left ACB; `member` — the member
 * looked and said. `null` while it is 分からない.
 */
export type SendConfirmedBy = 'outside' | 'acb' | 'member'

/**
 * A checked outcome. A class with a private constructor and a private member: no other code can make one — not with a
 * cast (the lint rule), an object literal, or a spread of a real one with another state (the compiler refuses both).
 */
export class SendOutcome {
  /** Never set: its being private is what makes an object literal or a spread not a SendOutcome. */
  private declare readonly checked: true
  private constructor(readonly state: SendState, readonly confirmedBy: SendConfirmedBy | null) {
    // Not changed later either (`Object.assign(outcome, { state: 'not-sent' })` throws in strict code).
    Object.freeze(this)
  }

  /** `sendOutcomeOf`. */
  static fromAnswer(answer: { ok: true } | { ok: false; kind: SendFailureKind }): SendOutcome {
    if (answer.ok) return new SendOutcome('sent', 'outside')
    switch (answer.kind) {
      case 'not-sent': return new SendOutcome('not-sent', 'acb')
      case 'refused':
      case 'rate-limited': return new SendOutcome('not-sent', 'outside')
      case 'server-error':
      case 'unknown': return new SendOutcome('unknown', null)
      default: return new SendOutcome('unknown', null)
    }
  }

  /** `memberSaid`. */
  static fromMember(sent: boolean): SendOutcome {
    return sent ? new SendOutcome('sent', 'member') : new SendOutcome('not-sent', 'member')
  }
}

/** What an outside service's answer to a send says happened. A failure word not known here is 分からない. */
export function sendOutcomeOf(answer: { ok: true } | { ok: false; kind: SendFailureKind }): SendOutcome {
  return SendOutcome.fromAnswer(answer)
}

/** The member looked (in Gmail's sent mail, in the Slack thread) and said whether it went out. */
export function memberSaid(sent: boolean): SendOutcome {
  return SendOutcome.fromMember(sent)
}

/** It went out or may have: never send it again without a person deciding. */
export function mayHaveLeft(o: SendOutcome): boolean {
  return o.state !== 'not-sent'
}

/** Known not to have gone out: the only state in which sending again is safe. */
export function provenNotSent(o: SendOutcome): boolean {
  return o.state === 'not-sent'
}

/**
 * A write's stored words, per table that keeps them (the tables stay apart; only the reading is one):
 * - `plugin-write` (plugin_operations.state): recorded before it is sent, then pending → sent-unknown | external-ok |
 *   applied | observed | failed.
 * - `drive-put` (google_drive_puts.state): sending → done | unknown.
 */
export type PluginWriteState = 'pending' | 'sent-unknown' | 'external-ok' | 'applied' | 'observed' | 'failed'
export type DrivePutWriteState = 'sending' | 'done' | 'unknown'

const UNKNOWN = SendOutcome.fromAnswer({ ok: false, kind: 'unknown' })
const SENT = SendOutcome.fromAnswer({ ok: true })

/**
 * The one reading of each stored word. `pending` / `sending` = sent, no answer yet: 分からない — never 送れた, or a
 * run's key read it as done and showed 「済んだ」 for a write that may never have landed (concept audit 12-21 §2-2).
 * A `Record` over the whole union: a new stored word does not compile until it is read here.
 */
const STORED_WRITE: { 'plugin-write': Record<PluginWriteState, SendOutcome>; 'drive-put': Record<DrivePutWriteState, SendOutcome> } = {
  'plugin-write': {
    pending: UNKNOWN,
    'sent-unknown': UNKNOWN,
    'external-ok': SENT,
    applied: SENT,
    // The intended values were seen outside after an unknown answer, but someone else may have written them: not
    // ACB's confirmed success (plugin-operation-sending.ts `reconcileUpdate`), so never 送れた.
    observed: UNKNOWN,
    // Stored only when the service refused it or nothing left ACB.
    failed: SendOutcome.fromAnswer({ ok: false, kind: 'refused' }),
  },
  'drive-put': { sending: UNKNOWN, unknown: UNKNOWN, done: SENT },
}

/** What a stored write says happened. A word the table does not know (or none) is 分からない. */
export function storedWriteOutcome(table: keyof typeof STORED_WRITE, state: unknown): SendOutcome {
  const words: Record<string, SendOutcome> = STORED_WRITE[table]
  return typeof state === 'string' && Object.prototype.hasOwnProperty.call(words, state) ? words[state] : UNKNOWN
}

/**
 * Where a plugin write not settled yet stands: `unsure` = it may or may not have arrived (its answer lost, or its server
 * stopped); `accepted` = the outside system took it and ACB's own record is still behind. Null: settled. Read here, never
 * by comparing the words, so a new stored word does not compile until it is placed.
 */
const UNSETTLED_WRITE: Record<PluginWriteState, 'unsure' | 'accepted' | null> = {
  pending: 'unsure', 'sent-unknown': 'unsure', 'external-ok': 'accepted', applied: null, observed: null, failed: null,
}
export const unsettledWrite = (state: PluginWriteState): 'unsure' | 'accepted' | null => UNSETTLED_WRITE[state]
/** The words of those, for the store's own question which rows are still open. */
export const UNSETTLED_WRITE_STATES = (Object.keys(UNSETTLED_WRITE) as PluginWriteState[]).filter(s => UNSETTLED_WRITE[s] !== null)

/**
 * What a keyed write is known to have done, kept apart from a refused answer (outcome.ts `Refusal.effect`) and by an
 * execution run's key (ai_run_operations): `done` or `unknown`, and what it made. A checked type like `SendOutcome`:
 * only this file makes one, so a reader cannot spell its own 「済んだ」 from a stored word — it hands the word to
 * `storedWriteOutcome` and the outcome to `ofSend`.
 */
export class WriteEffect {
  /** Never set: its being private is what makes an object literal not a WriteEffect. */
  private declare readonly checked: true
  private constructor(readonly state: 'done' | 'unknown', readonly ref: { kind: string; id: string }) {
    Object.freeze(this)
  }

  /** Sent → done; 分からない → unknown (a person checks, never sent again: #1279); known not sent → no effect (null). */
  static ofSend(o: SendOutcome, ref: { kind: string; id: string }): WriteEffect | null {
    switch (o.state) {
      case 'sent': return new WriteEffect('done', ref)
      case 'not-sent': return null
      case 'unknown': return new WriteEffect('unknown', ref)
      default: return new WriteEffect('unknown', ref)
    }
  }

  /** Something ACB itself made and stored (a record, an approval request): done. Never an outside write's (`ofSend`). */
  static madeHere(ref: { kind: 'record' | 'approval'; id: string }): WriteEffect {
    return new WriteEffect('done', ref)
  }
}
