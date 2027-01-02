/**
 * 見守り: a member says once what they wait for on an outside site ("tell me when the July payment of A is in"), and is told
 * when it happened, when its day passed, or when it can no longer be seen. **Nothing is ever sent to anybody else**: this
 * module has no recipient and no text to send, only notices to the one who asked. Server: services/site-watches.ts.
 *
 * Which of `done` / `not_yet` / `unsure` a page says is the looking side's (client/shared/browser-watch-search.ts). Whether
 * a day has come, and what ends a watch, is decided here. No site, no service and no line of business is named. Pure.
 */
import { addDays, isCalendarDate } from './business-days'

export const WATCH_LIMITS = Object.freeze({
  title: 200, until: 200, key: 40, keys: 3,
  /** The state's short word off the screen: nothing longer is kept. */
  said: 20,
  /** In force at once, per member: each one is a window and an AI's task. */
  live: 10,
  daysAhead: 366,
  /** One with no day of its own ends after this long. */
  openDays: 90,
  everyMs: 24 * 3_600_000,
  /** After a look that could not tell. */
  unsureAgainMs: 4 * 3_600_000,
  /** Looks in a row that could not tell before the member is told. */
  unsureTold: 3,
  /** Days with no answer at all before the member is told (over a weekend is not). */
  silentDays: 4,
  /** Its words are cleared this long after the end. */
  textDays: 30,
})

/** What the member's app hands over: their words, the site, the words the thing is written with there, and their day. */
export interface SiteWatchPlan {
  /** Said outright: a server or app that does not know the shape refuses it and does not guess. */
  kind: 'watch'
  v: 1
  recordId: string
  /** What is waited for, as the member says it. */
  title: string
  /** What counts as it having happened, as the member says it. */
  until: string
  /** The site's host. */
  site: string
  /** Short words the site writes on the thing's line (a name, a month, a number): the app holds the reading to them. */
  keys: string[]
  /** The last day it may happen (`YYYY-MM-DD` of the company), or none. */
  due: string | null
}

const line = (s: unknown, max: number): s is string => typeof s === 'string' && s.trim() !== '' && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s)

/** Why this cannot be watched (for the member), or null. `today`: the company's day. */
export function watchProblem(p: SiteWatchPlan, today: string): string | null {
  const L = WATCH_LIMITS
  if (p.kind !== 'watch' || p.v !== 1) return 'この見守りの形には、対応していません。ACB が最新の版かを確かめてください。'
  if (!line(p.title, L.title)) return `何を見守るかを、${L.title} 文字までで書いてください。`
  if (!line(p.until, L.until)) return `何が起きたら知らせるかを、${L.until} 文字までで書いてください。`
  if (typeof p.site !== 'string' || !/^[a-z0-9.-]{1,253}$/.test(p.site)) return 'どのサイトを見るかを、確かめられませんでした。'
  if (!Array.isArray(p.keys) || p.keys.length < 1 || p.keys.length > L.keys || !p.keys.every(k => line(k, L.key))) return `どの件かを見分ける言葉を、1つから ${L.keys} つまで入れてください。`
  if (p.due !== null && !(isCalendarDate(p.due) && p.due >= today && p.due <= addDays(today, L.daysAhead))) return '期限は、今日から1年以内の日にしてください。'
  return null
}

/** The same thing on the same site, however its words were ordered or spaced. */
export const watchThingKey = (keys: readonly string[]): string => keys.map(k => k.normalize('NFKC').replace(/\s+/g, '').toLowerCase()).sort().join('\n')

/**
 * The state's short word as it may be kept, or null. Never a figure, an amount or a day, and never a line: what is kept of
 * the screen is only how the thing stands.
 */
export const watchSaid = (s: unknown): string | null => (line(s, WATCH_LIMITS.said) && !/[\p{N}\p{Sc}|円]/u.test(s) ? s.trim() : null)

export type SiteWatchState = 'done' | 'not_yet' | 'unsure'
export type WatchSeen = { is: 'done' | 'not_yet'; said: string | null } | { is: 'unsure' }

/** `record_gone`, `person`, `owner_gone`: not about the thing. */
export type WatchEndReason = 'person' | 'met' | 'overdue' | 'expired' | 'record_gone' | 'owner_gone'
/** What came about and is told, once each: `unreadable` and `not_looked` end nothing. */
export type WatchEventKind = 'met' | 'overdue' | 'expired' | 'record_gone' | 'unreadable' | 'not_looked'

/**
 * What one look ends. Only `done` read for certain is met. Past its day, `not_yet` read for certain ends it as overdue; a
 * look that could not tell ends nothing (the clock does, a day later).
 */
export function watchAfterLook(due: string | null, today: string, seen: SiteWatchState): 'met' | 'overdue' | null {
  if (seen === 'done') return 'met'
  return seen === 'not_yet' && due !== null && today > due ? 'overdue' : null
}

/** What the clock alone ends, when no look did: a day after the due's day, or a watch with no day after `openDays`. */
export function watchByClock(due: string | null, today: string, createdDay: string): 'overdue' | 'expired' | null {
  if (due !== null) return today > addDays(due, 1) ? 'overdue' : null
  return today > addDays(createdDay, WATCH_LIMITS.openDays) ? 'expired' : null
}

const dayWords = (day: string) => `${Number(day.slice(5, 7))}月${Number(day.slice(8, 10))}日`

export interface WatchNotice {
  kind: WatchEventKind
  /** Null once it may not be named. */
  title: string | null
  said: string | null
  due: string | null
  /** The company's day it was told of. */
  day: string
  /** The last look that answered: how it stood, and on which day. */
  last: { state: SiteWatchState; day: string } | null
}

/** In the app. Says only what was seen, and when. */
export function watchNoticeText(n: WatchNotice): string {
  const about = n.title === null ? '' : `「${n.title}」：`
  switch (n.kind) {
    case 'met': return `${about}動きがありました${n.said === null ? '' : `（画面では「${n.said}」）`}。${n.due !== null && n.day > n.due ? `期限（${dayWords(n.due)}）の後に確かめたので、いつ起きたかはサイトで確かめてください。` : ''}`
    case 'overdue': {
      const seen = n.last?.state === 'not_yet' ? `最後に確かめた時（${dayWords(n.last.day)}）は、まだでした。` : '様子は確かめられませんでした。サイトで確かめてください。'
      return `${about}期限（${n.due === null ? '決めた日' : dayWords(n.due)}）を過ぎました。${seen}見守りはここで終わります。`
    }
    case 'expired': return `${about}${WATCH_LIMITS.openDays}日たったので、見守りを終わりました。続けるときは、もう一度頼んでください。`
    case 'record_gone': return '元の仕事が見られなくなったので、見守りを1つ終わりました。'
    case 'unreadable': return `${about}様子を確かめられない状態が続いています。サイトの画面で確かめてください。見守りは続けます。`
    case 'not_looked': return `${about}しばらく見に行けていません。このパソコンで ACB を開き、サイトにログインできるかを確かめてください。見守りは続けます。`
  }
}

/** Outside ACB: nothing off the screen, no state's word, no day of the page. */
export function watchOutsideText(kind: WatchEventKind, title: string | null): string {
  const about = title === null || kind === 'record_gone' ? '見守っていた件' : `「${title}」`
  const what = kind === 'met' ? 'に動きがありました' : kind === 'overdue' ? 'の期限が過ぎました' : kind === 'unreadable' || kind === 'not_looked' ? 'の様子を確かめられていません' : 'の見守りが終わりました'
  return `${about}${what}。ACB で確かめてください。`
}

/** Why a request was not done, in the member's words. */
export const WATCH_REFUSALS = {
  not_found: '見守りが見つかりません。',
  no_record: '見守りを残す仕事が見つかりません。',
  same_thing: '同じ件の見守りが、もう動いています。「任せた催促と見守りを見せて」と頼むと確かめられます。',
  in_force: 'この仕事には、もう見守りがあります。',
  too_many: `見守りは、1人 ${WATCH_LIMITS.live} 件までです。要らないものを［見守りをやめる］でやめてから、もう一度頼んでください。`,
  bad_press: 'もう一度頼んでください。',
  look_over: 'この確かめは、もう新しいものに替わっています。',
} as const
