// これを外すと起きる事故：届いたか分からない送信を「送れていない」と読み、Slack に同じ返事を二度送る（#1279）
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

/** Who knows the state: the outside service's answer, ACB itself (nothing left), or the member who looked. */
export type SendConfirmedBy = 'outside' | 'acb' | 'member'

declare const checkedSend: unique symbol

export type SendOutcome =
  | { readonly state: 'sent'; readonly confirmedBy: 'outside' | 'member'; readonly [checkedSend]: true }
  | { readonly state: 'not-sent'; readonly confirmedBy: SendConfirmedBy; readonly [checkedSend]: true }
  | { readonly state: 'unknown'; readonly [checkedSend]: true }

const make = (o: { state: 'sent'; confirmedBy: 'outside' | 'member' } | { state: 'not-sent'; confirmedBy: SendConfirmedBy } | { state: 'unknown' }): SendOutcome =>
  Object.freeze(o) as SendOutcome

/** What an outside service's answer to a send says happened. */
export function sendOutcomeOf(answer: { ok: true } | { ok: false; kind: SendFailureKind }): SendOutcome {
  if (answer.ok) return make({ state: 'sent', confirmedBy: 'outside' })
  switch (answer.kind) {
    case 'not-sent': return make({ state: 'not-sent', confirmedBy: 'acb' })
    case 'refused':
    case 'rate-limited': return make({ state: 'not-sent', confirmedBy: 'outside' })
    case 'server-error':
    case 'unknown': return make({ state: 'unknown' })
    default: return make({ state: 'unknown' })
  }
}

/** The member looked (in Gmail's sent mail, in the Slack thread) and said whether it went out. */
export function memberSaid(sent: boolean): SendOutcome {
  return make(sent ? { state: 'sent', confirmedBy: 'member' } : { state: 'not-sent', confirmedBy: 'member' })
}

/** It went out or may have: never send it again without a person deciding. */
export function mayHaveLeft(o: SendOutcome): o is Exclude<SendOutcome, { state: 'not-sent' }> {
  return o.state !== 'not-sent'
}

/** Known not to have gone out: the only state in which sending again is safe. */
export function provenNotSent(o: SendOutcome): o is Extract<SendOutcome, { state: 'not-sent' }> {
  return o.state === 'not-sent'
}
