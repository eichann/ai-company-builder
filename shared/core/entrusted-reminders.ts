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

/**
 * What was seen of the thing waited for, just now. `waiting.turn`: who is waited for, as the page writes them, everyone of them
 * or `unread` (never some of them as if all). Only `waiting` lets a reminder leave. `done`: the whole of it came to its end;
 * `cannot_go_on`: it will not, as it is. `said`: how the business calls that, for the member's notice.
 */
export type Standing =
  | { is: 'waiting'; turn: ReminderTurn }
  | { is: 'done'; said?: string }
  | { is: 'cannot_go_on'; said?: string }
  /** Every place it could be was read whole, and it is in none of them: put away, perhaps. */
  | { is: 'not_found' }
  | { is: 'unsure' }

/** A member as a name read off a page is looked for among them. `self`: the one the reminder is of. */
export interface ReminderRoster { self: string; members: ReadonlyArray<{ userId: string; name: string | null }> }

/**
 * The `reading` of the one kind in which nobody is fixed at the press: no way of reading was confirmed, the page is
 * searched each time, and whom it waits for is taken then, off the names seen (`namedIn`). Kept in stored contents and
 * sent by released apps: never changed.
 */
export const SEARCHED_READING = 'sha256:5ea7c4ed00000000000000000000000000000000000000000000000000000001'
export const isSearched = (c: Pick<ReminderContent, 'reading'>): boolean => c.reading === SEARCHED_READING
/** The one step its people are kept under: such a page's steps are not remembered. */
export const SEARCHED_STEP = 0

/**
 * `now`: each step it waits in. `number`: its place on the page (1…, those passed over counted too), `step`: what the page
 * calls it; null when the page does not say. `people`: as the page writes them; null when it names nobody of a step at all,
 * which is not the same as nobody being there (`[]`). `route`: every step the page shows, waiting or not, when it shows them all.
 */
export type ReminderTurn = { is: 'read'; now: Array<{ number: number | null; step: string | null; people: string[] | null }>; route: Array<{ number: number; step: string }> | null } | { is: 'unread' }

export interface ReminderTime {
  /** It may leave from here… (the company's local `YYYY-MM-DDTHH:MM`, as shown) */
  from: string
  /** …and never at or after this, the same day. */
  until: string
}

/**
 * One step as it was shown. `asks`: whether all of its people are needed, any one of them, or nobody is to be reminded (they
 * only take note). `chosen`: where any one of several settles it, the one the member chose to be reminded, and nobody else of
 * it. `member` null: shown, and not to be reminded (nobody of the company). No people: it is passed over, or nobody was set yet.
 */
export interface ReminderStep {
  number: number | null; name: string; asks: 'all' | 'one' | 'nobody'; chosen: string | null
  people: Array<{ member: string | null; seenAs: string }>
}

/** What the member's screen showed, whole: its hash is what the press names. */
export interface ReminderContent {
  /** What it is about, as the member calls it. */
  title: string
  recordId: string
  /** What is looked at outside (the thing's number there); null: not known yet, and the screen says so. */
  subject: string | null
  /** The record's field that keeps that number, when it has one: corrected there, the number shown here is no longer trusted. */
  subjectIn: string | null
  /**
   * The fingerprint (`sha256:…`) of the way of reading the person confirmed, where no business type says how (`SEARCHED_READING` for one found by searching);
   * left out: the record's type says it. A look read any other way says nothing (`sameReading`).
   */
  reading?: string
  /**
   * With `reading`, always: the host of the site it is read on. With `subject` it names one thing outside, of which one
   * member has one reminder in force (a second device, or a second card, gets `same_thing`); so does a number one of
   * theirs without a site holds, since nothing says they are two things.
   */
  site?: string
  /**
   * Whoever it goes through, in their order: each step by its place on the page (`number`: 1…, those passed over counted too;
   * null for all of them when the page does not show it) and as the site names it, its people as members and as the site
   * writes them (`seenAs`, which the member confirmed with the same press). One may stand in several steps, and steps may
   * share a name.
   */
  steps: ReminderStep[]
  /**
   * Everyone in them who may be reminded (`remindedIn`), once each. `destination`: where the sender would reach them, in its own terms (opaque, not on the
   * screen); it is asked again before one leaves. An address has no place here.
   */
  people: Array<{ member: string; name: string | null; destination: string }>
  /** The business says one person settles it and never changes on the way: it may go to them although the page names nobody. */
  onlyOne: boolean
  /** The record's fields the texts were written from (a due date…), as they were: changed, the texts are no longer true. */
  watched: Record<string, LedgerValue>
  /** The company's time zone at the press: the times are of it. */
  timeZone: string
  /** All there will ever be: none outside them, and none after the last one's end. */
  times: ReminderTime[]
  /** The first, second… text to one person in one turn of theirs, whoever's it is (`renderReminder` puts in their name and the step's). */
  texts: string[]
  /** From when their turn was first seen to their first text. The first step's is the member's own choice (`times`). */
  waitHours: number
}

/** Every number of it in one place. `people`: of all steps together; `texts`: to one person in one turn of theirs; `times`: of the whole. */
export const REMINDER_LIMITS = Object.freeze({
  title: 200, subject: 200, body: CHAT_REPLY_LIMITS.body, said: 40, name: 80, steps: 10, people: 10, times: 12, texts: 3, watched: 10,
  waitHours: Object.freeze({ min: 2, max: 72 }),
  windowMinMs: 10 * 60_000,
  /** Between one time's end and the next one's start, and between two to the same person about the same thing. */
  gapMs: 2 * 3_600_000,
  daysAhead: 60,
})

/** What was seen is acted on only this long after the look began, by the server's clock. */
export const LOOK_FRESH_MS = 10 * 60_000
/** A look that searches is cut after this long, so that its answer still counts: what is left is for the window, the answer and the send. */
export const LOOK_SEARCH_MS = LOOK_FRESH_MS - 2 * 60_000

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

export function reminderCanonical(c: ReminderContent): string {
  return canonicalJson({
    v: 1, kind: 'entrusted_reminder', title: c.title, recordId: c.recordId, subject: c.subject, subjectIn: c.subjectIn,
    // Only where there is one: a content without it keeps its hash.
    ...(c.reading === undefined ? {} : { reading: c.reading }),
    ...(c.site === undefined ? {} : { site: c.site }),
    steps: c.steps.map(s => ({ number: s.number, name: s.name, asks: s.asks, chosen: s.chosen, people: s.people.map(p => ({ member: p.member, seenAs: p.seenAs })) })),
    people: c.people.map(r => ({ member: r.member, name: r.name, destination: r.destination })), onlyOne: c.onlyOne, watched: c.watched, timeZone: c.timeZone,
    times: c.times.map(r => ({ from: r.from, until: r.until })), texts: c.texts.map(canonicalMailText), waitHours: c.waitHours,
  })
}

export function reminderContentOf(canonical: string | null): ReminderContent | null {
  if (canonical === null) return null
  try {
    const c = JSON.parse(canonical) as Partial<ReminderContent> & { v?: unknown; kind?: unknown }
    return c?.v === 1 && c.kind === 'entrusted_reminder' && Array.isArray(c.steps) && Array.isArray(c.people) && Array.isArray(c.times) && Array.isArray(c.texts) ? c as ReminderContent : null
  } catch { return null }
}

/** Whether a look was read the way that was entrusted; one that names none (an app that knows none) only where none was. */
export const sameReading = (c: Pick<ReminderContent, 'reading'>, looked: string | undefined): boolean => c.reading === looked

/** The instant of a round's shown time; NaN when it is no time of that zone. */
export function reminderTimeMs(local: unknown, timeZone: string): number {
  const ms = typeof local === 'string' ? companyTimeMs(local, timeZone) : NaN
  return Number.isFinite(ms) && companyNow(ms, timeZone) === local ? ms : NaN
}
const line = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s)

/** Whether this can be the name of what is looked at outside: one rule, at the press and when it is known only later. */
export const isReminderSubject = (s: unknown): s is string => line(s, REMINDER_LIMITS.subject)

/** The number a record keeps is this one, whatever kind of field keeps it. */
export const sameSubject = (kept: LedgerValue | undefined, subject: string): boolean =>
  (typeof kept === 'string' || typeof kept === 'number') && String(kept).trim() === subject.trim()

/** The record's fields of these names, as a content keeps them (null: empty). Null when one is no field of it: a wrong name would watch nothing. */
export const reminderWatched = (names: readonly string[], fields: Readonly<Record<string, LedgerValue>>): Record<string, LedgerValue> | null =>
  names.every(n => own(fields, n)) ? Object.fromEntries(names.map(n => [n, fields[n]])) : null
const sameWatched = (watched: Record<string, LedgerValue>, fields: Readonly<Record<string, LedgerValue>>): boolean =>
{
  const now = reminderWatched(Object.keys(watched), fields)
  return now !== null && canonicalJson(watched) === canonicalJson(now)
}

const MARKS = { '{相手}': 'person', '{段}': 'step' } as const
/** The text as it leaves: only the person's and the step's names put in, all else as shown. Null: no such text or person. */
export function renderReminder(c: Pick<ReminderContent, 'texts' | 'people' | 'steps'>, to: { step: number; member: string; nth: number }): string | null {
  const text = c.texts[to.nth - 1]
  const step = c.steps[to.step]
  const person = c.people.find(p => p.member === to.member)
  if (text === undefined || !step || !person || (person.name === null && text.includes('{相手}'))) return null
  return text.replace(/\{相手\}|\{段\}/g, mark => (MARKS[mark as keyof typeof MARKS] === 'step' ? step.name : person.name as string))
}
/** Whom of a step a reminder may go to at all. */
export const remindedIn = (s: Pick<ReminderStep, 'asks' | 'chosen' | 'people'>): string[] =>
  s.asks === 'nobody' ? [] : s.asks === 'one' && s.chosen !== null ? [s.chosen] : s.people.flatMap(p => p.member ?? [])
/** …and of all the steps, one of several counted in each. */
export const remindedOf = (steps: readonly ReminderStep[]): ReminderPerson[] => steps.flatMap((s, step) => remindedIn(s).map(member => ({ step, member })))
/** Every text to everyone, for the screen before the press. */
export const renderedReminders = (c: ReminderContent): Array<{ step: number; member: string; texts: string[] }> =>
  remindedOf(c.steps).map(p => ({ ...p, texts: c.texts.map((_, i) => renderReminder(c, { ...p, nth: i + 1 }) ?? '') }))

/** One name written two ways (width, spaces) is one; anything else is another person. */
const written = (s: string) => s.normalize('NFKC').replace(/\s+/g, '')
const sameOnce = (all: string[]) => new Set(all).size === all.length

/** The first step nobody of which could get even one, were each to be settled as soon as its reminder went out; null: none. */
function unreachedStep(c: ReminderContent): string | null {
  const wait = c.waitHours * 3_600_000
  let ready = -Infinity
  let next = 0
  for (const s of c.steps) {
    if (remindedIn(s).length === 0) continue
    while (next < c.times.length && reminderTimeMs(c.times[next].until, c.timeZone) <= ready) next++
    if (next >= c.times.length) return s.name
    ready = Math.max(reminderTimeMs(c.times[next++].from, c.timeZone), ready) + wait
  }
  return null
}

/** Why a plan cannot be entrusted (for the member), or null. Whether its people are members is the server's to ask. */
export function reminderContentProblem(c: ReminderContent, nowMs: number, holidays: Iterable<string> = []): string | null {
  const L = REMINDER_LIMITS
  if (!line(c.title, L.title)) return `何についての催促かを、${L.title} 文字までで書いてください。`
  if (c.subject !== null && !isReminderSubject(c.subject)) return 'どの申し込みや品物についてかを、確かめられませんでした。'
  if (c.reading !== undefined && !/^sha256:[0-9a-f]{64}$/.test(c.reading)) return '画面の読み方を確かめられませんでした。'
  // The three go together, or one thing outside could be entrusted twice.
  if (c.reading === undefined ? c.site !== undefined : c.subject === null || typeof c.site !== 'string' || !/^[a-z0-9.-]{1,253}$/.test(c.site)) return 'どのサイトのどの申し込みかを、確かめられませんでした。'
  const searched = isSearched(c)
  // Nobody to show and nothing to keep: a name given at the press would never pass the checks a look's name does.
  if (searched && (c.steps.length > 0 || c.people.length > 0 || c.onlyOne || c.subjectIn !== null || Object.keys(c.watched).length > 0)) return '催促の内容を確かめられませんでした。'
  if (!searched && (c.steps.length === 0 || c.steps.length > L.steps)) return `催促する順番は、1段から ${L.steps} 段までです。`
  if (!searched && (c.people.length === 0 || c.people.length > L.people || c.steps.some(s => s.people.length > L.people))) return `催促する相手は、合わせて1人から ${L.people} 人までです。`
  if (!c.steps.every(s => line(s.name, L.name) && s.people.every(p => line(p.seenAs, L.name)))) return `段の名前とサイトでの名前は、それぞれ ${L.name} 文字までで書いてください。`
  const numbered = c.steps.some(s => s.number !== null)
  if (numbered && !c.steps.every((s, i) => Number.isSafeInteger(s.number) && s.number! > (i === 0 ? 0 : c.steps[i - 1].number!))) return 'サイトでの段の順番を、確かめられませんでした。'
  if (c.steps.some(s => !sameOnce(s.people.flatMap(p => p.member ?? [])))) return '同じ段に、同じ相手が2回入っています。'
  if (c.steps.some(s => (s.chosen === null ? s.asks === 'one' && remindedIn(s).length > 1 : s.asks !== 'one' || !s.people.some(p => p.member === s.chosen)))) return 'だれか1人でよい段では、催促する相手を、その段の人から1人選んでください。'
  // Where the page numbers its steps, a name is looked for in its own step; where it does not, among all of them.
  for (const among of numbered ? c.steps.map(x => x.people) : [c.steps.flatMap(x => x.people)]) {
    const twice = among.find((p, k) => among.some((q, m) => m < k && (q.member === null || q.member !== p.member) && written(q.seenAs) === written(p.seenAs)))
    if (twice) return `サイトでの名前「${twice.seenAs}」が、2人の相手に付いています。`
  }
  if (c.onlyOne && (c.steps.length !== 1 || c.people.length !== 1)) return '1人だけで済む物には、相手を1人だけ書いてください。'
  if (Object.keys(c.watched).length > L.watched) return '文のもとにした欄が多すぎます。'
  if (!Number.isInteger(c.waitHours) || c.waitHours < L.waitHours.min || c.waitHours > L.waitHours.max) return `番が来てから催促するまでは、${L.waitHours.min} 時間から ${L.waitHours.max} 時間までで決めてください。`
  if (c.times.length === 0 || c.times.length > L.times) return `催促は、1回から ${L.times} 回までです。`
  const off = [...holidays]
  let before = -Infinity
  for (const r of c.times) {
    const from = reminderTimeMs(r.from, c.timeZone)
    const until = reminderTimeMs(r.until, c.timeZone)
    if (!(until - from >= L.windowMinMs)) return '催促を送る時間は、10分以上あけて決めてください。'
    // Never at night or on a day off: it reaches a colleague in the member's name with nobody looking.
    if (!inWorkingHours(r.from, off) || r.until.slice(0, 10) !== r.from.slice(0, 10) || r.until.slice(11) > WORKING_HOURS.until) return `催促を送る時間は、会社が休みでない日の ${WORKING_HOURS.from}〜${WORKING_HOURS.until} の中で決めてください。`
    if (!(until > nowMs)) return '過ぎた時間の催促は、任せられません。時間を直してください。'
    if (!(until <= nowMs + L.daysAhead * 86_400_000)) return `催促を任せられるのは、${L.daysAhead} 日先までです。`
    if (!(from - before >= L.gapMs)) return '催促と催促のあいだは、2時間以上あけてください。'
    before = until
  }
  const late = unreachedStep(c)
  if (late !== null) return `この時間では、「${late}」の番が来ても催促が届きません。催促の回を増やすか、番が来てから催促するまでの時間を短くしてください。`
  if (c.texts.length === 0 || c.texts.length > L.texts) return `文は、1人に1通から ${L.texts} 通までです。`
  if (c.texts.some(t => typeof t !== 'string')) return '本文を書いてください。'
  if (c.texts.some(t => /[{}]/.test(t.replace(/\{相手\}|\{段\}/g, '')))) return '本文の { } には、{相手} と {段} だけを書けます。'
  if (searched && c.texts.some(t => t.includes('{段}'))) return '本文に {段} は使えません。{相手} だけを書いてください。'
  // As each of them would read it: nobody reads it again before it leaves. Whom is not known yet: read with a stand-in.
  for (const texts of searched ? [c.texts.map(t => t.replace(/\{相手\}/g, '相手'))] : renderedReminders(c).map(r => r.texts)) {
    for (const body of texts) {
      if (body === '') return '本文に入れる相手の名前が分かりません。{相手} を使わずに書いてください。'
      const words = chatReplyProblems({ body })
      if (words.length > 0) return `${words[0]}。`
      if (marksLeft(body).length > 0) return '本文に「要確認」が残っています。埋めてから任せてください。'
    }
  }
  return null
}

/** Why the member's request was not done. */
export const REMINDER_REFUSALS = {
  not_found: '任せた催促が見つかりません。',
  no_record: '催促のもとになる記録が見つかりません。',
  not_allowed: 'あなたの名前で催促を送る許可が、まだありません。',
  no_such_field: '文のもとにした欄が、この記録に見つかりません。文を作り直してから任せてください。',
  not_only_one: 'この業務は、1人だけで済むと決まっていません。相手を順番に入れてから任せてください。',
  hearing_off: '会社で、連絡の受け取りを止めているため、催促は任せられません。',
  cannot_hear: '相手の返事を ACB が受け取れないため、催促は任せられません。催促は、ご自分で送ってください。',
  not_colleague: '催促できるのは、会社のほかのメンバーだけです。',
  cannot_check: 'いまは確かめられません。少し待ってから、もう一度押してください。',
  unreachable: '相手に送る先が見つからないため、催促は任せられません。',
  bad_press: 'もう一度押してください。',
  changed: '内容が変わりました。もう一度確かめてください。',
  // Of whom is not said: it may be a member this one knows nothing of.
  in_force: 'この件の催促は、もう任されています。',
  // Said to its owner alone: nobody is told what another member entrusted.
  same_thing: '同じ番号の催促を、もう任せています。任せ直すときは、相談で「任せた催促を見せて」と頼み、前の催促を［催促を止める］で止めてから、もう一度頼んでください。',
  other_subject: '記録にある番号と違います。どちらが正しいかを確かめてください。',
  bad_subject: '番号を確かめられませんでした。1行で、200 文字までの番号を入れてください。',
  subject_fixed: '催促する物は、任せたあとで別の物に変えられません。',
  sending: 'いま催促を送っているところです。少し待ってから、もう一度確かめてください。',
  look_over: 'この確かめは、もう新しいものに替わっています。',
  other_reading: '任せた時と画面の読み方が違うため、催促は送っていません。もう一度、任せ直してください。',
} as const

/** Why nothing more is sent. A word this build does not know is an end all the same. */
export const REMINDER_END_REASONS = [
  'person', 'done', 'cannot_go_on', 'not_found', 'replied', 'unsure_sent', 'owner_gone', 'record_gone', 'watched_changed', 'cannot_hear', 'not_allowed', 'restored', 'rounds_over',
] as const
export type ReminderEndReason = typeof REMINDER_END_REASONS[number]

/** Why nothing was sent this time; the next look may still send. */
export type ReminderHold =
  | 'not_looked' | 'not_now' | 'stale' | 'unsure' | 'no_subject' | 'other_subject' | 'not_found' | 'not_asked' | 'who_unknown' | 'not_shown' | 'recipient_gone' | 'unavailable'
  | 'day_off' | 'cannot_check' | 'destination_changed' | 'too_soon' | 'just_began' | 'enough' | 'quiet'
  | 'not_colleague' | 'own_turn' | 'not_asker' | 'unreachable' | 'too_many'
/** Nothing went wrong and nothing is asked of the member: said on the screen, not told. */
export const REMINDER_CALM_HOLDS: ReadonlySet<string> = new Set<ReminderHold>(['not_asked', 'just_began', 'enough', 'quiet'])

/**
 * The member who entrusted it, now: still a member; the record as they read it (`gone`: not theirs to read any more);
 * whether ACB would hear an answer to them. `fields`: every field the record's type declares, null when empty; `onlyOne`: its
 * type says one person settles it. `unsure`: it
 * cannot be told now, which ends nothing and sends nothing. The round may still go on a later look within its time; only when
 * this comes up right before it leaves, its one right is used already, and it is over unsent.
 */
export interface ReminderOwnerNow {
  member: boolean
  record: { is: 'read'; fields: Readonly<Record<string, LedgerValue>>; onlyOne: boolean } | { is: 'gone' } | { is: 'unsure' }
  /** `off`: the company takes in no messages; `no`: this member did not let it. */
  hears: 'yes' | 'no' | 'off' | 'unsure'
}

/** Whether the owner's side still stands; asked without a look too (the clock's sweep). */
export function ownerStop(o: ReminderOwnerNow, watched: ReminderContent['watched']): ReminderEndReason | null {
  return !o.member ? 'owner_gone' : o.record.is === 'gone' ? 'record_gone' : o.hears === 'no' || o.hears === 'off' ? 'cannot_hear'
    : o.record.is === 'read' && !sameWatched(watched, o.record.fields) ? 'watched_changed' : null
}

export interface ReminderPerson { step: number; member: string }
const sameWords = (a: string, b: string) => written(a) === written(b)
/** The steps are those that were shown: only one that had nobody may be missing (passed over). */
const sameRoute = (shown: readonly ReminderStep[], now: ReadonlyArray<{ number: number; step: string }>): boolean => {
  let at = 0
  for (const s of shown) {
    const n = now[at]
    if (n && (s.number === null || s.number === n.number) && sameWords(s.name, n.step)) at++
    else if (s.people.length > 0) return false
  }
  return at === now.length
}
/**
 * Everyone whose turn it is, or why that is not known. One step or name that was not shown, or that could be two, and it is
 * not: a page read half right names nobody, and no one is taken from an earlier look. A step is found by its place, where the
 * page tells it, and must still be called what was shown (with a step put in or taken out since, the places mean something
 * else); by its name alone when only one was shown under it; and with neither, by the people.
 */
export function turnsNow(c: Pick<ReminderContent, 'steps' | 'onlyOne'>, turn: ReminderTurn, onlyOne: boolean): ReminderPerson[] | 'who_unknown' | 'not_shown' {
  if (turn.is === 'unread') return c.onlyOne && onlyOne ? remindedOf(c.steps) : 'who_unknown'
  if (turn.route !== null && !sameRoute(c.steps, turn.route)) return 'not_shown'
  const steps = c.steps.map((s, step) => ({ ...s, step }))
  const seenAt: Array<{ step: number; member: string | null }> = []
  for (const seen of turn.now) {
    const told = seen.number !== null || seen.step !== null
    const at = steps.filter(s => (seen.number === null || s.number === seen.number) && (seen.step === null || sameWords(s.name, seen.step)))
    if (told && at.length !== 1) return at.length === 0 ? 'not_shown' : 'who_unknown'
    // Somewhere it waits for nobody that could be read: whoever was read elsewhere may not be all.
    if (seen.people?.length === 0 || (seen.people === null && !told)) return 'who_unknown'
    if (told && at[0].asks === 'nobody') continue
    if (seen.people === null) {
      const [{ step, name, asks, people }] = at
      // A place alone, or with a name other steps have too: were one put in or taken out since, it would be somebody else's.
      if (turn.route === null && (seen.step === null || steps.some(s => s.step !== step && sameWords(s.name, name)))) return 'who_unknown'
      // All of several are needed: who of them is done already cannot be told.
      if (asks === 'all' && people.length > 1) return 'who_unknown'
      seenAt.push({ step, member: remindedIn(at[0])[0] ?? null })
      continue
    }
    for (const name of seen.people) {
      const who = at.flatMap(s => s.people.filter(p => sameWords(p.seenAs, name)).map(p => ({ step: s.step, member: p.member })))
      if (who.length !== 1) return who.length === 0 ? 'not_shown' : 'who_unknown'
      seenAt.push(who[0])
    }
  }
  if (turn.now.length === 0) return 'who_unknown'
  const out: ReminderPerson[] = []
  for (const { step, asks, ...s } of steps) {
    const here = seenAt.filter(p => p.step === step)
    if (here.length === 0 || asks === 'nobody') continue
    const reminded = remindedIn({ asks, ...s }).filter(m => here.some(p => p.member === m))
    // Nobody was set for it at the press, or the one chosen is not waited for any more. One known not to be reminded is nothing new.
    if (reminded.length === 0 && (s.people.length === 0 || asks === 'one')) return 'not_shown'
    out.push(...reminded.map(member => ({ step, member })))
  }
  return out
}

/**
 * Whom a searched page waits for, off the names read there. A name is a person only when it is the whole name of exactly
 * one member, written the same but for width and spaces: nothing is guessed, and never the one who entrusted it.
 * `others`: why some name on the page is not among them.
 */
export function namedIn(turn: ReminderTurn, roster: ReminderRoster): { turns: ReminderPerson[] | 'who_unknown' | 'not_colleague' | 'own_turn'; others: ReminderHold | null } {
  // One step whose people could not be read, and whoever was read elsewhere may not be all.
  if (turn.is === 'unread' || turn.now.length === 0 || turn.now.some(t => !t.people || t.people.length === 0)) return { turns: 'who_unknown', others: null }
  const found = new Set<string>()
  let unmatched = false
  let self = false
  for (const name of turn.now.flatMap(t => t.people ?? [])) {
    const who = roster.members.filter(m => m.name !== null && sameWords(m.name, name))
    if (who.length !== 1) unmatched = true
    else if (who[0].userId === roster.self) self = true
    else found.add(who[0].userId)
  }
  const others = unmatched ? 'not_colleague' : self ? 'own_turn' : null
  if (found.size === 0) return { turns: others ?? 'who_unknown', others: null }
  return { turns: [...found].map(member => ({ step: SEARCHED_STEP, member })), others: unmatched ? 'not_colleague' : null }
}

/** The first instant a text may leave for one whose turn began at `since`, among the rounds still to come; null: none. */
export function firstSendAt(rounds: ReadonlyArray<{ from: string; until: string; state: string }>, since: string, waitHours: number): string | null {
  const ready = Date.parse(since) + waitHours * 3_600_000
  for (const r of rounds) {
    const at = Math.max(Date.parse(r.from), ready)
    if (r.state === 'waiting' && at < Date.parse(r.until)) return new Date(at).toISOString()
  }
  return null
}

export interface ReminderFacts {
  nowMs: number
  /** The company's own days off. */
  holidays: readonly string[]
  owner: ReminderOwnerNow
  content: ReminderContent
  subject: string | null
  /** The round before found it nowhere too, and nothing was seen of it since. */
  missedBefore: boolean
  /** The round it would be. */
  round: { from: string; until: string } | null
  /** When the look began (the server's clock) and what it saw. `askedBy`: who the page says asked for the thing; null: it does not say. */
  look: { startedAt: string; subject: string; standing: Standing; askedBy?: string | null }
  /** The company's members now, and whose reminder it is. */
  roster: ReminderRoster
}
/** `waiting`: the look may be believed; `hold`: why nobody at all is reminded by it, though; `others`: why some are not. */
export type ReminderVerdict = { is: 'stop'; why: ReminderEndReason } | { is: 'hold'; why: ReminderHold } | { is: 'waiting'; turns: ReminderPerson[] | null; hold: ReminderHold | null; others: ReminderHold | null }

const stop = (why: ReminderEndReason): ReminderVerdict => ({ is: 'stop', why })
const hold = (why: ReminderHold): ReminderVerdict => ({ is: 'hold', why })

/** May any reminder leave by this look? Only a fresh one at the very thing, still waiting, lets it. */
export function judgeLook(f: ReminderFacts): ReminderVerdict {
  const gone = ownerStop(f.owner, f.content.watched)
  if (gone) return stop(gone)
  const age = f.nowMs - Date.parse(f.look.startedAt)
  // A look from the future: the clock went back, its age cannot be told.
  if (!(age >= 0 && age <= LOOK_FRESH_MS)) return hold('stale')
  if (f.subject === null) return hold('no_subject')
  if (f.look.subject !== f.subject) return hold('other_subject')
  const { record } = f.owner
  if (record.is === 'read' && f.content.subjectIn !== null && !sameSubject(record.fields[f.content.subjectIn], f.subject)) return hold('other_subject')
  const searched = isSearched(f.content)
  // Whose thing it is, before anything of it is believed: an end read off somebody else's would stop this one.
  if (searched) {
    const by = f.look.askedBy
    if (by === undefined) return hold('unsure')
    // Two members of the same name: the page may mean the other one.
    const asker = by === null ? [] : f.roster.members.filter(m => m.name !== null && sameWords(m.name, by))
    if (by !== null && !(asker.length === 1 && asker[0].userId === f.roster.self)) return hold('not_asker')
  }
  const s = f.look.standing
  switch (s.is) {
    case 'done': case 'cannot_go_on': return stop(s.is)
    case 'waiting': break
    // Once may be a page not drawn yet, or one put in order just now.
    // A search that did not find it says nothing of it: never an end.
    case 'not_found': return f.missedBefore && !searched ? stop('not_found') : hold('not_found')
    default: return hold('unsure')
  }
  const named = searched ? namedIn(s.turn, f.roster) : null
  const turns = named ? named.turns : turnsNow(f.content, s.turn, record.is === 'read' && record.onlyOne)
  // Said also between two rounds: such a page's people are told to the member as soon as they are seen, or why not.
  const why: ReminderHold | null = named && typeof turns === 'string' ? turns : !f.round || !(f.nowMs >= Date.parse(f.round.from) && f.nowMs < Date.parse(f.round.until)) ? 'not_now'
    : !isBusinessDay(companyNow(f.nowMs, f.content.timeZone).slice(0, 10), f.holidays) ? 'day_off'
      : record.is !== 'read' || f.owner.hears !== 'yes' ? 'cannot_check'
        : typeof turns === 'string' ? turns : turns.length === 0 ? 'not_asked' : null
  return { is: 'waiting', turns: typeof turns === 'string' ? null : turns, hold: why, others: named?.others ?? null }
}

/** One of those whose turn it is, and what they had already. */
export interface ReminderPersonFacts {
  nowMs: number
  content: Pick<ReminderContent, 'texts' | 'waitHours'>
  entrustedAt: string | null
  isMember: boolean
  /** When their turn in this step was first seen (`entrustedAt` for the first step: its times were chosen for them). `entrustedAt` null: nobody was named at the press, and everyone waits. */
  since: string
  /** They answered, or one may have reached them unconfirmed. */
  quiet: boolean
  /** Texts that reached them in this turn of theirs, or may have: sent back, their turn begins anew, and so do the texts. */
  had: number
  /** One about the same thing left for them within `REMINDER_LIMITS.gapMs`. */
  lately: boolean
}
/** The one rule of whether this person gets one now, and which. */
export function judgePerson(p: ReminderPersonFacts): { nth: number } | { hold: ReminderHold } {
  if (!p.isMember) return { hold: 'recipient_gone' }
  if (p.quiet) return { hold: 'quiet' }
  if (p.had >= p.content.texts.length) return { hold: 'enough' }
  if (p.since !== p.entrustedAt && !(p.nowMs - Date.parse(p.since) >= p.content.waitHours * 3_600_000)) return { hold: 'just_began' }
  if (p.lately) return { hold: 'too_soon' }
  return { nth: p.had + 1 }
}

/** What the member is told: a round that did not go out, or the end. Never told of what they stopped themselves. */
export type ReminderNotice =
  | { of: 'round'; round: number; what: 'skipped' | 'not_sent' | 'partly'; why: string; last: boolean; unsent?: string[] }
  /** One gets no more; the others still do. `last_sent`: that was the last of the texts in this turn of theirs. */
  | { of: 'person'; member: string; name: string | null; why: ReminderPersonEnd; step: number; turnNo: number }
  /**
   * Of a searched page's people, whom nobody saw before the press: `next`, one is to be reminded, told before anything
   * leaves (`at`: from when; null: no time is left for it); `moved`, the same of one who is reached somewhere else than was
   * told; `sent`, one left. `n`: which turn of theirs, or which text.
   */
  | { of: 'to'; what: 'next' | 'moved' | 'sent'; member: string; name: string | null; n: number; at?: string | null; last?: boolean }
  /** `unsent`: those who never got one, where they may be named. */
  | { of: 'end'; why: ReminderEndReason; said?: string; unsent?: string[] }
export const REMINDER_PERSON_ENDS = ['replied', 'unsure_sent', 'last_sent'] as const
export type ReminderPersonEnd = typeof REMINDER_PERSON_ENDS[number]

const HOLD_WORDS: Record<ReminderHold, string> = {
  not_looked: 'その時間に、様子を見に行けなかったため',
  not_now: '送る時間に、様子を確かめられなかったため',
  stale: '様子を見てから時間がたっていたため',
  unsure: '画面から、いまの様子を読み取れなかったため',
  no_subject: 'どれについての催促かが、まだ決まっていないため',
  other_subject: '開いた画面が、任せた物と違っていたため',
  not_found: 'サイトの一覧に、見つからなかったため',
  not_asked: 'いまは、催促しないと決めた段のため',
  who_unknown: 'いまだれの番かを、確かめられなかったため',
  not_shown: 'いまの番の人や段が、任せたときに決めた催促の相手に入っていないため',
  recipient_gone: '相手が、会社のメンバーでなくなったため',
  unavailable: '送る先につながらなかったため',
  day_off: '会社の休みの日になったため',
  cannot_check: '送ってよいかを確かめられなかったため',
  destination_changed: '相手に届く先が、任せたときと変わっていたため',
  just_began: '番が来てから、まだ時間がたっていないため',
  enough: '同じ人への催促が、決めた数に届いたため',
  quiet: 'その人への催促を、もう止めているため',
  too_soon: '同じ件の催促が、少し前に同じ人へ届いているため',
  not_colleague: '画面の名前が、会社のメンバー1人に決まらなかったため',
  own_turn: 'いまはあなたの番のため',
  not_asker: '画面で出した人の名前が、あなたではなかったため',
  unreachable: '相手に送る先が見つからないため',
  too_many: `催促する相手が ${REMINDER_LIMITS.people} 人を超えるため`,
}
const END_WORDS: Record<Exclude<ReminderEndReason, 'person' | 'owner_gone'>, string> = {
  done: '済んだことを確かめたので、催促を止めました。',
  cannot_go_on: 'このままでは進まないことを確かめたので、催促を止めました。様子を確かめてください。',
  not_found: 'サイトの一覧に見つからないことが続いたので、催促を止めました。済んだあとに片付けたときも、こうなります。様子を確かめてください。',
  replied: '相手から連絡が来たので、催促を止めました。',
  unsure_sent: '催促が届いたか分からないので、続きを止めました。相手とのやりとりを確かめてください。もう一度は送っていません。',
  record_gone: '元の仕事を見られなくなったので、任せていた催促を1つ止めました。',
  watched_changed: '文のもとにした内容（期限など）が変わったので、催促を止めました。続けるときは、新しい文で任せてください。',
  cannot_hear: '相手の返事を受け取れなくなったので、催促を止めました。',
  not_allowed: 'あなたの名前で送る許可がなくなったので、催促を止めました。',
  restored: '会社のデータを前の状態に戻したので、催促を止めました。続けるときは、もう一度任せてください。',
  rounds_over: '任された回が終わったので、これより後の催促は送りません。まだ済んでいないかもしれません。',
}

/** Why nothing was sent, in the member's words (…ため). A word this build does not know says that it could not be told. */
export const reminderHoldWords = (why: string): string => (own(HOLD_WORDS, why) ? HOLD_WORDS[why as ReminderHold] : '様子を確かめられなかったため')

/** How the business calls an end, when it is one short line; anything else is left out. */
export const reminderSaid = (s: unknown): string | null => (line(s, REMINDER_LIMITS.said) ? s : null)

/** The notice in the member's words. `title`: null once it may not be named (its record is not theirs to read). */
/** `YYYY-MM-DDTHH:MM` of the company as a member reads it. */
const shortTime = (local: string) => `${Number(local.slice(5, 7))}月${Number(local.slice(8, 10))}日 ${Number(local.slice(11, 13))}時${local.slice(14, 16) === '00' ? '' : `${Number(local.slice(14, 16))}分`}`

export function reminderNoticeText(n: ReminderNotice, title: string | null): string {
  const about = title === null || (n.of === 'end' && n.why === 'record_gone') ? '' : `「${title}」：`
  const said = n.of === 'end' && (n.why === 'done' || n.why === 'cannot_go_on') ? reminderSaid(n.said) : null
  if (said !== null) return `${about}「${said}」になっていたので、催促を止めました。`
  if (n.of === 'to') {
    const who = n.name === null ? '相手の1人' : `${n.name}さん`
    if (n.what === 'sent') return `${about}${who}に催促を送りました。${n.last ? `${who}への催促は、これで終わりです。` : ''}`
    const stop = '送らないときは、相談で「任せた催促を見せて」と頼み、［催促を止める］を押してください。'
    // No time to say: it ended, or none may leave to them any more, so there is nothing to stop.
    const did = n.what === 'moved' ? `${about}${who}の連絡先が、前と変わりました。` : `${about}${who}を、催促の相手にしました。`
    if (n.at === undefined) return did
    if (n.what === 'moved') return n.at === null ? `${did}残りの回には間に合わないため、送りません。` : `${did}${shortTime(n.at)}以降に、新しい連絡先へ送ります。${stop}`
    return n.at === null ? `${about}${who}を催促の相手にしましたが、残りの回には間に合わないため、送りません。` : `${did}${shortTime(n.at)}以降に送ります。${stop}`
  }
  if (n.of === 'person') {
    const who = n.name === null ? '相手の1人' : `${n.name}さん`
    if (n.why === 'last_sent') return `${about}${who}への催促は、決めた数を送り終えました。まだ済んでいなくても、${who}には、この番ではこれ以上送りません。`
    return n.why === 'replied' ? `${about}${who}から連絡が来たので、${who}への催促だけを止めました。ほかの人への催促は続きます。`
      : `${about}${who}に催促が届いたか分からないので、${who}への続きだけを止めました。やりとりを確かめてください。ほかの人への催促は続きます。`
  }
  const without = n.unsent && n.unsent.length > 0 ? `${n.unsent.map(x => `${x}さん`).join('・')}には、1通も送っていません。` : ''
  if (n.of === 'end') return `${about}${own(END_WORDS, n.why) ? END_WORDS[n.why as keyof typeof END_WORDS] : '催促を止めました。'}${without}`
  const why = n.what === 'not_sent' ? '相手に送れなかったため' : reminderHoldWords(n.why)
  const missed = n.what === 'partly' ? `${n.round}回目の催促は、番の人のうち一部の人に送っていません。` : `${n.round}回目の催促は送っていません。`
  return `${about}${why}、${missed}${n.last ? `これが最後の回でした。${without}` : '次の回は、その時間にもう一度確かめます。'}`
}
