/**
 * 慣れた仕事は、押さずに任せる, for a browser send: a person who pressed the same send, one by one, often enough may let the
 * next ones of the same shape leave without the press. The one rule of when: the server applies it at the permit, the app
 * asks it before it holds a card open. An AI never answers it. Pure; names no site, reads no value, keeps no clock.
 *
 * Anything not sure is a press, with its reason. What only the app can know (`told`) is the app's word: neither a value nor
 * what the person wrote reaches the server.
 */
import type { BrowserRequestPart } from './browser-request'
import { browserPromiseImplicitField } from './browser-run-promise'
import type { BrowserSkillWrite } from './browser-skill'
import { canonicalJson } from './fixed-content'
import { WAIVER_ASK, WAIVER_DECLINE_DAYS } from './ok-waivers'

const DAY_MS = 86_400_000

/** When to ask whether the next ones may leave without a press. */
export interface BrowserFamiliarAsk { sends: number; spanDays: number; watchDays: number }
/** The same numbers as 「OK を省く」: changed here only for the browser, there for both. */
export const BROWSER_FAMILIAR_ASK: Readonly<BrowserFamiliarAsk> = Object.freeze({ sends: WAIVER_ASK.minOks, spanDays: WAIVER_ASK.minSpanDays, watchDays: WAIVER_ASK.watchDays })
/** After 「今のままにする」, not asked again for this long. */
export const BROWSER_FAMILIAR_DECLINE_DAYS = WAIVER_DECLINE_DAYS
/** How long the person's request stands for its one send, and how long ago they may last have touched the PC. */
export const BROWSER_FAMILIAR_FRESH = Object.freeze({ askedMs: 10 * 60_000, touchedMs: 5 * 60_000 })

/** Sends of one person that leave without a press in any 24 hours, at most: past it they press, as on a day of many. */
export const BROWSER_FAMILIAR_PER_DAY = 10
/** A permission not used for this long is asked about again before the next one leaves. */
export const BROWSER_FAMILIAR_UNUSED_DAYS = 90

/**
 * A name or a heading that speaks of money. A Skill need not say which of its fields are amounts (`money`), so these words
 * refuse the mark too; what slips past them is the admin's own word (`noMoney`), asked every time.
 */
const MONEY_RE = /金額|料金|費用|価格|値段|代金|単価|総額|合計|税込|税抜|税額|円(?!滑|形|卓)|¥|支払|請求|精算|立替|振込|入金|報酬|給与|給料|賞与|手当|謝礼|経費|交通費|宿泊費|旅費|予算|amount|price|cost|payment|salary|invoice|budget|total|jpy|yen|(?:^|[^a-z])(?:fees?|fares?|pay)(?:[^a-z]|$)/
const speaksOfMoney = (text: string): boolean => MONEY_RE.test(text.normalize('NFKC').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase())

/** Why the company may not mark this send, and the field it is about where there is one: null when it may. In-house, no contract, no money is what the admin confirms, never read here. */
export interface BrowserFamiliarMarkRefusal { why: 'not-pressed' | 'shows-all' | 'money' | 'files' | 'deletes' | 'fields-unknown' | 'not-a-field'; field: string | null }
export function browserFamiliarMarkRefusal(w: BrowserSkillWrite, changing: readonly string[]): BrowserFamiliarMarkRefusal | null {
  const no = (why: BrowserFamiliarMarkRefusal['why'], field: string | null = null): BrowserFamiliarMarkRefusal => ({ why, field })
  if (w.confirm !== 'person') return no('not-pressed')
  if (w.showAll) return no('shows-all')
  if (w.money && w.money.length > 0) return no('money', w.money[0])
  const files = Object.keys(w.files ?? {})
  if (files.length > 0) return no('files', files[0])
  // What is deleted cannot be withdrawn.
  if (w.method === 'DELETE' || Object.entries(w.fields).some(([k, v]) => k.toLowerCase() === '_method' && v.toLowerCase() === 'delete')) return no('deletes')
  if (!w.body) return no('fields-unknown')
  const body = w.body
  const headings = [...Object.entries(w.bind ?? {}), ...Object.entries(w.show ?? {})]
  const money = [...[...body, ...Object.keys(w.fields)].map(f => [f, f]), ...headings].find(([f, said]) => speaksOfMoney(f) || speaksOfMoney(said))
  if (money) return no('money', money[0])
  // A field with one fixed value never changes; a field the Skill does not name is nobody's to let change.
  const wrong = changing.find((f, i) => changing.indexOf(f) !== i || !body.includes(f) || Object.prototype.hasOwnProperty.call(w.fields, f))
  return wrong === undefined ? null : no('not-a-field', wrong)
}

/** A held write, as the app reads it: everything it carries. */
export interface BrowserFamiliarWrite {
  method: string
  /** The path with its raw query, as the page sent it. */
  address: string
  fields: BrowserRequestPart
}

/**
 * The two texts the app makes keyed digests of, with a key that stays on the person's PC. `same`: where it goes, which fields
 * and how many of each, and every value but those of `changing`. `whole`: every value. The pages' anti-forgery fields are new
 * each time and hold nothing of the send: their names count, their values do not.
 */
export function browserFamiliarTexts(w: BrowserFamiliarWrite, changing: readonly string[]): { same: string; whole: string } {
  const text = (kind: string, open: (field: string) => boolean) => `acb-familiar-${kind}-v1\n${canonicalJson({
    method: w.method.toUpperCase(), address: w.address,
    fields: Object.fromEntries(Object.entries(w.fields).map(([k, v]) => [k, open(k) ? v.length : [...v]])),
  })}`
  const token = (k: string) => k !== '_method' && browserPromiseImplicitField(k)
  return { same: text('same', k => token(k) || changing.includes(k)), whole: text('whole', token) }
}

/** What the app alone knows of the person's request. */
export interface BrowserFamiliarTold {
  /** The fields whose value the person wrote, with the field's name, in this request: never an earlier value, never the AI's words. */
  given: readonly string[]
  askedAgoMs: number
  touchedAgoMs: number
  /** Started by a time or an event rather than by the person. */
  byItself: boolean
}

export interface BrowserFamiliarInput {
  /** The company's mark in force on this very send, or null. */
  mark: { changing: readonly string[] } | null
  /** This person's permission in force under that mark, on this PC, for this `same`; or null. */
  permitted: boolean
  /** The names of the fields the held write carries. */
  sent: readonly string[]
  /** An earlier send of theirs was wholly the same. */
  sentBefore: boolean
  /** That permission has not been used for `BROWSER_FAMILIAR_UNUSED_DAYS`. */
  unused: boolean
  /** A send already left without a press for this request, or in this run. */
  requestUsed: boolean
  /** How many of theirs left without a press in the last 24 hours. */
  today: number
  told: BrowserFamiliarTold
}

export type BrowserFamiliarPress = 'no-mark' | 'no-permission' | 'unused' | 'by-itself' | 'request-used' | 'day-full' | 'request-old' | 'away' | 'not-given' | 'sent-before'

const within = (ms: number, max: number) => ms >= 0 && ms <= max

/** Null: it may leave without the press. Else why the person presses. */
export function browserFamiliarPress(i: BrowserFamiliarInput): BrowserFamiliarPress | null {
  if (!i.mark) return 'no-mark'
  if (!i.permitted) return 'no-permission'
  if (i.unused) return 'unused'
  if (i.told.byItself) return 'by-itself'
  if (i.requestUsed) return 'request-used'
  if (i.today >= BROWSER_FAMILIAR_PER_DAY) return 'day-full'
  if (!within(i.told.askedAgoMs, BROWSER_FAMILIAR_FRESH.askedMs)) return 'request-old'
  if (!within(i.told.touchedAgoMs, BROWSER_FAMILIAR_FRESH.touchedMs)) return 'away'
  if (i.mark.changing.some(f => i.sent.includes(f) && !i.told.given.includes(f))) return 'not-given'
  if (i.sentBefore) return 'sent-before'
  return null
}

/** One earlier send of the same `same`, pressed on its own card. */
export interface BrowserFamiliarSample {
  at: string
  /** `taken`: the site took it, which is all that is known (not that it went in as meant). `bad`: refused, or not known whether it arrived. `none`: it never left. */
  went: 'taken' | 'bad' | 'none'
}

/**
 * Whether to ask now, from the sends pressed one by one: those the site took since the last one that went badly and since
 * `since` (the last permission's end, or the last send said to be wrong), each at least `watchDays` old; enough of them, over enough days.
 */
export function browserFamiliarCount(samples: readonly BrowserFamiliarSample[], since: string | null, now: string, ask: BrowserFamiliarAsk = BROWSER_FAMILIAR_ASK): { count: number; ready: boolean } {
  const nowMs = Date.parse(now)
  const from = Math.max(since === null ? -Infinity : Date.parse(since), ...samples.filter(s => s.went === 'bad').map(s => Date.parse(s.at)))
  const at = samples.filter(s => s.went === 'taken').map(s => Date.parse(s.at)).filter(t => t > from && nowMs - t >= ask.watchDays * DAY_MS)
  const ready = at.length >= ask.sends && Math.max(...at) - Math.min(...at) >= ask.spanDays * DAY_MS
  return { count: at.length, ready }
}
