/**
 * 任せた催促: a member shows once the texts, the colleagues and the times, and until the thing is settled the server
 * sends each text at its time, in the member's name, to the one whose turn it is. What decides whether one may leave is
 * here, in one function (`judgeReminder`), asked at every point of a send; services/mail/entrusted-reminders.ts carries it out.
 *
 * What is waited for stands on an outside site (a request to be approved, a thing lent out): somebody looks and answers
 * with a `Standing`. No site, no service and no line of business is named here. Pure.
 */
import { inWorkingHours, isBusinessDay, WORKING_HOURS } from './business-days'
import { companyNow, companyTimeMs } from './calendar'
import { CHAT_REPLY_LIMITS, canonicalMailText, chatReplyProblems } from './mail'
import { canonicalJson } from './fixed-content'
import type { LedgerValue } from './record-ledger'
import { marksLeft } from './unfilled-marks'

/** What was seen of the thing waited for. `waiting.on`: the member whose turn it is (null: not known). Only `waiting` lets a reminder leave.
 * `done`: it came to its end; `cannot_go_on`: it will not, as it is. `said`: how the business calls that, for the member's notice. */
export type Standing =
  | { is: 'waiting'; on: string | null }
  | { is: 'done'; said?: string }
  | { is: 'cannot_go_on'; said?: string }
  | { is: 'unsure' }

export interface ReminderRound {
  /** It may leave from here… (the company's local `YYYY-MM-DDTHH:MM`, as shown) */
  from: string
  /** …and never at or after this, the same day. */
  until: string
  body: string
}

/** What the member's screen showed, whole: its hash is what the press names. */
export interface ReminderContent {
  /** What it is about, as the member calls it. */
  title: string
  recordId: string
  /** What is looked at outside (the thing's number there); null: not known yet, and the screen says so. */
  subject: string | null
  /**
   * Members of the company, by id: an address has no place here. `destination`: where the sender would reach them, in its
   * own terms (opaque, not on the screen); it is asked again before a round leaves.
   */
  recipients: Array<{ member: string; name: string | null; destination: string }>
  /** The record's fields the texts were written from (a due date…), as they were: changed, the texts are no longer true. */
  basis: Record<string, LedgerValue>
  /** The company's time zone at the press: the rounds' times are of it. */
  timeZone: string
  /** All there will ever be: no more of them, and none after the last one's end. */
  rounds: ReminderRound[]
}

export const REMINDER_LIMITS = Object.freeze({
  title: 200, subject: 200, body: CHAT_REPLY_LIMITS.body, said: 40, recipients: 5, basis: 10, rounds: 6,
  windowMinMs: 10 * 60_000,
  /** Between one round's end and the next one's start: two never leave back to back. */
  gapMs: 2 * 3_600_000,
  daysAhead: 60,
})

/** What was seen is acted on only this long after the look began, by the server's clock. */
export const LOOK_FRESH_MS = 10 * 60_000

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

export function reminderCanonical(c: ReminderContent): string {
  return canonicalJson({
    v: 1, kind: 'entrusted_reminder', title: c.title, recordId: c.recordId, subject: c.subject,
    recipients: c.recipients.map(r => ({ member: r.member, name: r.name, destination: r.destination })), basis: c.basis, timeZone: c.timeZone,
    rounds: c.rounds.map(r => ({ from: r.from, until: r.until, body: canonicalMailText(r.body) })),
  })
}

export function reminderContentOf(canonical: string | null): ReminderContent | null {
  if (canonical === null) return null
  try {
    const c = JSON.parse(canonical) as Partial<ReminderContent> & { v?: unknown; kind?: unknown }
    return c?.v === 1 && c.kind === 'entrusted_reminder' && Array.isArray(c.recipients) && Array.isArray(c.rounds) ? c as ReminderContent : null
  } catch { return null }
}

/** The instant of a round's shown time; NaN when it is no time of that zone. */
export function reminderTimeMs(local: unknown, timeZone: string): number {
  const ms = typeof local === 'string' ? companyTimeMs(local, timeZone) : NaN
  return Number.isFinite(ms) && companyNow(ms, timeZone) === local ? ms : NaN
}
const line = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s)

/** Whether this can be the name of what is looked at outside: one rule, at the press and when it is known only later. */
export const isReminderSubject = (s: unknown): s is string => line(s, REMINDER_LIMITS.subject)

/** The record's fields of these names, as a content keeps them (null: empty). Null when one is no field of it: a wrong name would watch nothing. */
export const reminderBasis = (names: readonly string[], fields: Readonly<Record<string, LedgerValue>>): Record<string, LedgerValue> | null =>
  names.every(n => own(fields, n)) ? Object.fromEntries(names.map(n => [n, fields[n]])) : null
const sameBasis = (basis: Record<string, LedgerValue>, fields: Readonly<Record<string, LedgerValue>>): boolean =>
{
  const now = reminderBasis(Object.keys(basis), fields)
  return now !== null && canonicalJson(basis) === canonicalJson(now)
}

/** Why a plan cannot be entrusted (for the member), or null. Whether its people are members is the server's to ask. */
export function reminderContentProblem(c: ReminderContent, nowMs: number, holidays: Iterable<string> = []): string | null {
  const L = REMINDER_LIMITS
  if (!line(c.title, L.title)) return `何についての催促かを、${L.title} 文字までで書いてください。`
  if (c.subject !== null && !isReminderSubject(c.subject)) return 'どの申し込みや品物についてかを、確かめられませんでした。'
  if (c.recipients.length === 0 || c.recipients.length > L.recipients) return `催促する相手は、1人から ${L.recipients} 人までです。`
  if (new Set(c.recipients.map(r => r.member)).size !== c.recipients.length) return '同じ相手が2回入っています。'
  if (Object.keys(c.basis).length > L.basis) return '文のもとにした欄が多すぎます。'
  if (c.rounds.length === 0 || c.rounds.length > L.rounds) return `催促は、1回から ${L.rounds} 回までです。`
  const off = [...holidays]
  let before = -Infinity
  for (const r of c.rounds) {
    const from = reminderTimeMs(r.from, c.timeZone)
    const until = reminderTimeMs(r.until, c.timeZone)
    if (!(until - from >= L.windowMinMs)) return '催促を送る時間は、10分以上あけて決めてください。'
    // Never at night or on a day off: it reaches a colleague in the member's name with nobody looking.
    if (!inWorkingHours(r.from, off) || r.until.slice(0, 10) !== r.from.slice(0, 10) || r.until.slice(11) > WORKING_HOURS.until) return `催促を送る時間は、会社が休みでない日の ${WORKING_HOURS.from}〜${WORKING_HOURS.until} の中で決めてください。`
    if (!(until > nowMs)) return '過ぎた時間の催促は、任せられません。時間を直してください。'
    if (!(until <= nowMs + L.daysAhead * 86_400_000)) return `催促を任せられるのは、${L.daysAhead} 日先までです。`
    if (!(from - before >= L.gapMs)) return '催促と催促のあいだは、2時間以上あけてください。'
    before = until
    if (typeof r.body !== 'string') return '本文を書いてください。'
    const words = chatReplyProblems({ body: r.body })
    if (words.length > 0) return `${words[0]}。`
    // Nobody reads it again before it leaves.
    if (marksLeft(r.body).length > 0) return '本文に「要確認」が残っています。埋めてから任せてください。'
  }
  return null
}

/** Why the member's request was not done. */
export const REMINDER_REFUSALS = {
  not_found: '任せた催促が見つかりません。',
  no_record: 'もとにする記録が見つからないか、今は見られません。',
  no_such_field: '文のもとにした欄が、この記録に見つかりません。文を作り直してから任せてください。',
  cannot_hear: '相手の返事を ACB が受け取れないため、催促は任せられません。催促は、ご自分で送ってください。',
  not_allowed: 'あなたの名前で送る許可が、まだありません。許可してから、もう一度任せてください。',
  not_colleague: '催促できるのは、会社のほかのメンバーだけです。',
  cannot_check: 'いまは確かめられません。少し待ってから、もう一度押してください。',
  unreachable: '相手に送る先が見つからないため、催促は任せられません。',
  bad_press: 'もう一度押してください。',
  changed: '内容が変わりました。もう一度確かめてください。',
  // Of whom is not said: it may be a member this one knows nothing of.
  in_force: 'この件の催促は、もう任されています。',
  bad_subject: '番号を確かめられませんでした。1行で、200 文字までの番号を入れてください。',
  subject_fixed: '催促する物は、任せたあとで別の物に変えられません。',
  sending: 'いま催促を送っているところです。少し待ってから、もう一度確かめてください。',
  look_over: 'この確かめは、もう新しいものに替わっています。',
} as const

/** Why nothing more is sent. A word this build does not know is an end all the same. */
export const REMINDER_END_REASONS = [
  'person', 'done', 'cannot_go_on', 'replied', 'unsure_sent', 'owner_gone', 'record_gone', 'basis_changed', 'cannot_hear', 'not_allowed', 'restored', 'rounds_over',
] as const
export type ReminderEndReason = typeof REMINDER_END_REASONS[number]

/** Why nothing was sent this time; the next look may still send. */
export type ReminderHold =
  | 'not_looked' | 'not_now' | 'stale' | 'unsure' | 'no_subject' | 'other_subject' | 'who_unknown' | 'not_shown' | 'recipient_gone' | 'unavailable'
  | 'day_off' | 'cannot_check' | 'destination_changed' | 'too_soon'

/**
 * The member who entrusted it, now: still a member; the record as they read it (`gone`: not theirs to read any more);
 * whether ACB would hear an answer to them. `fields`: every field the record's type declares, null when empty. `unsure`: it
 * cannot be told now, which ends nothing and sends nothing. The round may still go on a later look within its time; only when
 * this comes up right before it leaves, its one right is used already, and it is over unsent.
 */
export interface ReminderOwnerNow {
  member: boolean
  record: { is: 'read'; fields: Readonly<Record<string, LedgerValue>> } | { is: 'gone' } | { is: 'unsure' }
  hears: 'yes' | 'no' | 'unsure'
  basis: Record<string, LedgerValue>
}

export interface ReminderFacts {
  nowMs: number
  /** The company's own days off. */
  holidays: readonly string[]
  timeZone: string
  owner: ReminderOwnerNow
  subject: string | null
  /** The people the member was shown. */
  recipients: readonly string[]
  isMember: (userId: string) => boolean
  /** The round it would be. */
  round: { from: string; until: string } | null
  /** When the look began (the server's clock) and what it saw. */
  look: { startedAt: string; subject: string; standing: Standing }
}

export type ReminderVerdict = { is: 'send'; to: string } | { is: 'stop'; why: ReminderEndReason } | { is: 'hold'; why: ReminderHold }

const stop = (why: ReminderEndReason): ReminderVerdict => ({ is: 'stop', why })
const hold = (why: ReminderHold): ReminderVerdict => ({ is: 'hold', why })

/** Whether the owner's side still stands; asked without a look too (the clock's sweep). */
export function ownerStop(o: ReminderOwnerNow): ReminderEndReason | null {
  return !o.member ? 'owner_gone' : o.record.is === 'gone' ? 'record_gone' : o.hears === 'no' ? 'cannot_hear'
    : o.record.is === 'read' && !sameBasis(o.basis, o.record.fields) ? 'basis_changed' : null
}

/** May a reminder leave now, and to whom? Only a fresh look at the very thing, still waiting on one who was shown, lets it. */
export function judgeReminder(f: ReminderFacts): ReminderVerdict {
  const gone = ownerStop(f.owner)
  if (gone) return stop(gone)
  const age = f.nowMs - Date.parse(f.look.startedAt)
  // A look from the future: the clock went back, its age cannot be told.
  if (!(age >= 0 && age <= LOOK_FRESH_MS)) return hold('stale')
  if (f.subject === null) return hold('no_subject')
  if (f.look.subject !== f.subject) return hold('other_subject')
  const s = f.look.standing
  switch (s.is) {
    case 'done': case 'cannot_go_on': return stop(s.is)
    case 'waiting': break
    default: return hold('unsure')
  }
  if (!f.round || !(f.nowMs >= Date.parse(f.round.from) && f.nowMs < Date.parse(f.round.until))) return hold('not_now')
  if (!isBusinessDay(companyNow(f.nowMs, f.timeZone).slice(0, 10), f.holidays)) return hold('day_off')
  if (f.owner.record.is !== 'read' || f.owner.hears !== 'yes') return hold('cannot_check')
  if (s.on === null) return hold('who_unknown')
  if (!f.recipients.includes(s.on)) return hold('not_shown')
  if (!f.isMember(s.on)) return hold('recipient_gone')
  return { is: 'send', to: s.on }
}

/** What the member is told: a round that did not go out, or the end. Never told of what they stopped themselves. */
export type ReminderNotice =
  | { of: 'round'; round: number; what: 'skipped' | 'not_sent'; why: string; last: boolean }
  | { of: 'end'; why: ReminderEndReason; said?: string }

const HOLD_WORDS: Record<ReminderHold, string> = {
  not_looked: 'その時間に、様子を見に行けなかったため',
  not_now: '送る時間に、様子を確かめられなかったため',
  stale: '様子を見てから時間がたっていたため',
  unsure: '画面から、いまの様子を読み取れなかったため',
  no_subject: 'どれについての催促かが、まだ決まっていないため',
  other_subject: '開いた画面が、任せた物と違っていたため',
  who_unknown: 'いまだれの番かを、確かめられなかったため',
  not_shown: 'いまの番の人が、任せたときの相手に入っていないため',
  recipient_gone: '相手が、会社のメンバーでなくなったため',
  unavailable: '送る先につながらなかったため',
  day_off: '会社の休みの日になったため',
  cannot_check: '送ってよいかを確かめられなかったため',
  destination_changed: '相手に届く先が、任せたときと変わっていたため',
  too_soon: '同じ件の催促が、少し前に同じ人へ届いているため',
}
const END_WORDS: Record<Exclude<ReminderEndReason, 'person' | 'owner_gone'>, string> = {
  done: '済んだことを確かめたので、催促を止めました。',
  cannot_go_on: 'このままでは進まないことを確かめたので、催促を止めました。様子を確かめてください。',
  replied: '相手から連絡が来たので、催促を止めました。',
  unsure_sent: '催促が届いたか分からないので、続きを止めました。相手とのやりとりを確かめてください。もう一度は送っていません。',
  record_gone: 'もとの記録を見られなくなったので、任せていた催促を1つ止めました。',
  basis_changed: '文のもとにした内容（期限など）が変わったので、催促を止めました。続けるときは、新しい文で任せてください。',
  cannot_hear: '相手の返事を受け取れなくなったので、催促を止めました。',
  not_allowed: 'あなたの名前で送る許可がなくなったので、催促を止めました。',
  restored: '会社のデータを前の状態に戻したので、催促を止めました。続けるときは、もう一度任せてください。',
  rounds_over: '任された回が終わったので、これより後の催促は送りません。まだ済んでいないかもしれません。',
}

/** How the business calls an end, when it is one short line; anything else is left out. */
export const reminderSaid = (s: unknown): string | null => (line(s, REMINDER_LIMITS.said) ? s : null)

/** The notice in the member's words. `title`: null once it may not be named (its record is not theirs to read). */
export function reminderNoticeText(n: ReminderNotice, title: string | null): string {
  const about = title === null || (n.of === 'end' && n.why === 'record_gone') ? '' : `「${title}」：`
  const said = n.of === 'end' && (n.why === 'done' || n.why === 'cannot_go_on') ? reminderSaid(n.said) : null
  if (said !== null) return `${about}「${said}」になっていたので、催促を止めました。`
  if (n.of === 'end') return `${about}${own(END_WORDS, n.why) ? END_WORDS[n.why as keyof typeof END_WORDS] : '催促を止めました。'}`
  const why = n.what === 'not_sent' ? '相手に送れなかったため' : own(HOLD_WORDS, n.why) ? HOLD_WORDS[n.why as ReminderHold] : '様子を確かめられなかったため'
  return `${about}${why}、${n.round}回目の催促は送っていません。${n.last ? 'これが最後の回でした。' : '次の回は、その時間にもう一度確かめます。'}`
}
