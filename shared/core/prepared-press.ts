/**
 * 「確かめて1回押す」 (design memo C, 12/23): what an AI run prepared while nobody was there — requests to change the
 * connected service (承認のお願い) and mail drafts — is sent by one press of the run's person. This file is the one
 * copy of the two judgements of that press, so the server's answer and the app's card cannot read them otherwise:
 *
 * - **May the mail go?** (`mailMayGo`) Only when every request the presser approves themselves was taken by the
 *   service (送れた). One that may have landed (分からない) or that did not (送れていない, changed meanwhile) stops the
 *   mail: a thank-you mail never goes out ahead of the record it speaks of. A request that waits for someone else (a
 *   money field or won/lost goes to a stronger approver) does not hold the mail (owner decision D2, 12/23).
 * - **What happened, in one word** (`pressOutcome`): the seven results of the memo's §5, judged from what each item
 *   recorded, never from the press's own hopes. `changed` is answered only when the press started nothing.
 *
 * Pure: no I/O. What each item recorded is read by the caller through the one reading of a send (send-outcome.ts).
 */
import type { SendState } from './send-outcome'

/** What an approval request of the set became in this press. */
export type PressedRequest =
  /** The presser approves it: what the service's write recorded (送れた / 送れていない / 分からない). */
  | { mine: true; send: SendState }
  /** Someone else approves it (a stronger approver): left waiting for them; it does not hold the mail. */
  | { mine: false }

/** What a mail draft of the set became in this press: what its send recorded, or `held` when it was not tried. */
export type PressedMail = { send: SendState } | { held: true } | { discarded: true }

export type MailGate = 'go' | 'stop-unknown' | 'stop-not-written'

/** Whether the set's mail may be sent after the requests: every request of the presser's own was taken. */
export function mailMayGo(requests: readonly PressedRequest[]): MailGate {
  const mine = requests.filter((r): r is { mine: true; send: SendState } => r.mine)
  if (mine.some(r => r.send === 'unknown')) return 'stop-unknown'
  if (mine.some(r => r.send === 'not-sent')) return 'stop-not-written'
  return 'go'
}

/**
 * The seven results (memo §5). `changed` (#7) is decided before anything starts and is not judged here.
 * - `done` (#1): every request of the presser's own written, every mail sent (requests waiting for someone else may remain).
 * - `outside-not-written` (#2): nothing of the presser's own was written; no mail.
 * - `outside-unknown` (#3): a write may have landed; no mail, and nothing is redone until it is known.
 * - `mail-not-sent` (#4): the requests were written; a mail was not sent (refused, changed meanwhile, or held).
 * - `mail-unknown` (#5): the requests were written; a mail's send has no answer.
 * - `partly-written` (#6): some requests were written, some not; no mail.
 */
export type PressOutcome = 'done' | 'outside-not-written' | 'outside-unknown' | 'mail-not-sent' | 'mail-unknown' | 'partly-written' | 'changed'

export function pressOutcome(requests: readonly PressedRequest[], mails: readonly PressedMail[]): Exclude<PressOutcome, 'changed'> {
  const mine = requests.filter((r): r is { mine: true; send: SendState } => r.mine)
  if (mine.some(r => r.send === 'unknown')) return 'outside-unknown'
  if (mine.some(r => r.send === 'not-sent')) return mine.some(r => r.send === 'sent') ? 'partly-written' : 'outside-not-written'
  const live = mails.filter((m): m is Exclude<PressedMail, { discarded: true }> => !('discarded' in m))
  if (live.some(m => 'send' in m && m.send === 'unknown')) return 'mail-unknown'
  if (live.some(m => 'held' in m || m.send === 'not-sent')) return 'mail-not-sent'
  return 'done'
}

/** The approval's reason when the run's own person presses what their run prepared (owner decision D1). */
export const PRESSED_REASON = '内容を確かめて押しました'
