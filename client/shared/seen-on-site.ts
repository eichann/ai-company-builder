/**
 * What a site shows of a record's thing, as the member sees it on the record's card: the rows it may be asked for from, what
 * a look came to, and the words for each. Which page and number are the record's own; main looks (electron/features/browser/
 * seen.ts), and names of people read off the site stay on this screen. Any type that declares `seen_on_site`: no site word and
 * no business word here. Pure.
 */
import type { BrowserLookWhy } from './browser-look'
import type { SeenRead, SeenUnsure } from './browser-seen-state'
import { carriedTime } from './browser-carried'
import type { FieldDef, TypeDefinition } from '../../shared/core/record-types'
import type { SeenMeaning, SeenOnSite } from '../../shared/core/seen-on-site'
import type { RecordSummary } from '../../shared/types/records'

export type SeenWhyNot =
  | SeenUnsure
  /** The person has not confirmed a place like this one yet, or took back what was seen here, and nobody is here to look. */
  | 'not-confirmed'
  /** Nor can a person now: there is no picture of the place to look at. */
  | 'no-picture'
/** How the state was read: no number, no name and no text of the page. */
export interface HowSeen { where: SeenRead['where']; headings: SeenRead['headings']; address: string }
/** Whom it waits for, all of them, as the site writes them (`people: null`: the step is known, and the site shows nobody's name there; `route`: every step the site shows of it, null where it shows them not): for the person's screen and the server's match alone, never for a record, a log or an AI. */
export type TurnSeen = { is: 'read'; now: Array<{ number: number | null; step: string | null; people: string[] | null }>; route: Array<{ number: number; step: string }> | null } | { is: 'unread' }
export interface SeenShown {
  value: string
  valueLabel: string
  number: string
  site: string
  at: string
  how: HowSeen
  /** What the type says the state is to somebody waiting; null: nothing certain. */
  means: SeenMeaning | null
  /** Whose turn it is; null: it does not wait, or its type does not read it. */
  turn: TurnSeen | null
}
export type SeenOutcome<Why extends string = BrowserLookWhy> =
  | ({ kind: 'kept' } & SeenShown)
  /** The person looks at the place, then `keep(id)`. */
  | ({ kind: 'to-confirm'; id: string; line: string; pictures: string[] } & SeenShown)
  /** Looked, and it cannot be said: the record stays as it is. */
  | { kind: 'unsure'; why: SeenWhyNot; line: string | null }
  /**
   * Not looked. `no-page`: the record has no number, or no address of a page that can be opened by itself; `not-now`: the
   * record is where nothing is looked at. `site`: which site it would have been, once that is known.
   */
  | { kind: 'not-looked'; why: Why | 'no-page' | 'not-now' | 'no-record' | 'offline'; site?: string }
  /** The record changed while it was looked at. */
  | { kind: 'changed' }
  /** Sent, and no answer came (or the person signed out meanwhile): it may be kept or not. */
  | { kind: 'unknown' }
  /** The server did not keep it. `gone`: nothing waits under that id (too long ago, pressed already, signed out). */
  | { kind: 'not-kept'; why: 'refused' | 'gone' }

/** One state of the record a site can be asked for: what was last seen, and when. */
export interface SiteStateRow { field: string; label: string; value: string | null; seenAt: string | null }

const own = <T>(o: Record<string, T>, k: string): T | undefined => (Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined)
const filled = (v: unknown) => typeof v === 'string' && v.trim() !== ''

/** The states of a type that say its thing still waits for somebody on a site: what a 催促 can be entrusted for. */
export const waitingOnSite = (fields: Readonly<Record<string, { seenOnSite?: SeenOnSite }>> | undefined): SeenOnSite[] =>
  Object.values(fields ?? {}).flatMap(f => (f.seenOnSite && Object.values(f.seenOnSite.means ?? {}).includes('waiting') ? [f.seenOnSite] : []))

/** The rows of a record's card: only where a look could be made now (its number, a page or a list to find it on, its state). */
export function siteStateRows(record: Pick<RecordSummary, 'fields' | 'state'>, def: Pick<TypeDefinition, 'fields' | 'actions'> | undefined): SiteStateRow[] {
  return Object.entries(def?.fields ?? {}).flatMap(([field, f]: [string, FieldDef]) => {
    const s = f.seenOnSite
    const from = s && own(def!.actions, s.action)?.from
    if (!s || !filled(record.fields[s.key]) || !(s.lists || filled(record.fields[s.page])) || (from && (record.state === null || !from.includes(record.state)))) return []
    const value = record.fields[field], at = record.fields[s.at]
    return [{ field, label: f.label, value: typeof value === 'string' ? f.optionLabels?.[value] ?? value : null, seenAt: typeof at === 'string' ? at : null }]
  })
}

export const SEEN_WORDS = {
  look: '状況を見る', looking: 'サイトを見ています…', login: '開いてログインする',
  hint: 'AI が、このサイトの決まったページを見るだけです。何も送りません。',
  last: (row: Pick<SiteStateRow, 'value' | 'seenAt'>) => (row.value === null ? 'まだ見ていません' : row.seenAt ? `${carriedTime(row.seenAt)} に見た時は「${row.value}」` : `「${row.value}」`),
  confirmTitle: 'AI が見た場所は、合っていますか？',
  confirmAsk: (label: string, s: Pick<SeenShown, 'number' | 'valueLabel'>) => `赤い枠を、番号「${s.number}」の「${label}」として「${s.valueLabel}」と読みました。`,
  /** Only where the next one is really kept with no press: a number under its own heading. */
  onlyOnce: '同じ形の画面なら、次からは番号が合うかをアプリが確かめて、押さずに残します。',
  yes: '合っています', no: '違います',
  keptNothing: '記録には残していません。読む場所が違う時は、この業務を作った人に知らせてください。',
  /** The `alt` of each picture. */
  picture: (i: number, of: number) => `サイトの画面${of > 1 ? `（${i + 1}枚目）` : ''}。赤い枠が読んだ場所です`,
}

/** 「いまの番：2次承認 森下 葵」, or null where nothing certain is known of it. */
export function turnWords(turn: TurnSeen | null): string | null {
  if (turn?.is !== 'read') return null
  const said = turn.now.map(t => [t.step, t.people?.length === 0 ? '（人の名前がありません）' : t.people?.join('・')].filter(Boolean).join(' ')).filter(Boolean)
  return said.length > 0 ? `いまの番：${said.join('、')}` : null
}

const UNSURE: Record<SeenWhyNot, string> = {
  'not-there': '番号が見つかりませんでした。',
  'cut-short': 'ページが長くて、全部は読めませんでした。',
  'not-pointed': '状態が書いてある場所が分かりませんでした。',
  'not-its-own': 'この番号の状態だと確かめられませんでした。',
  'other-words': '決めていない言葉が書いてありました。',
  several: '違う状態が2つ以上書いてありました。',
  'not-confirmed': '読む場所を、まだだれも確かめていません。',
  'no-picture': '確かめてもらう画面の絵を作れませんでした。',
}
const NOT_LOOKED: Record<Extract<SeenOutcome, { kind: 'not-looked' }>['why'], string> = {
  'need-login': 'このサイトにログインしていないので、見られませんでした。',
  'not-found': 'いまは確かめられませんでした。見たページに、この番号がありませんでした。',
  moved: 'いまは確かめられませんでした。決めたページではなく、別のページが出ました。',
  'cannot-see': 'いまは確かめられませんでした。このページは、開くだけでは読めませんでした。',
  'window-open': 'このサイトの窓が開いているので、見に行きませんでした。窓を閉じてから、もう一度押してください。',
  busy: 'このサイトで AI が別の作業をしています。終わってから、もう一度押してください。',
  'not-allowed': 'このサイトは、いま AI に見てもらえません。管理者に相談してください。',
  interrupted: '途中で止まりました。もう一度押してください。',
  'cli-missing': 'このパソコンに Claude Code が見つからないので、見られませんでした。Claude Code を入れてから、もう一度押してください。',
  'cli-too-old': 'このパソコンの Claude Code が古いか、新しさを確かめられなかったので、見られませんでした。新しくしてから、もう一度押してください。',
  'cli-slow': 'このパソコンの Claude Code から時間内に返事がありませんでした。少し待ってから、もう一度押してください。',
  'cli-unusable': 'このパソコンの Claude Code は、いまの入れ方では使えないので、見られませんでした。入れ直してから、もう一度押してください。',
  failed: 'うまく読めませんでした。少し待ってから、もう一度押してください。',
  'no-page': '番号か、ページのアドレスが入っていません。',
  'not-now': 'この記録は、いまは見に行かない段階です。',
  'no-record': 'この記録は、いま読めません。',
  offline: '会社のサーバーにつながりません。少し待ってから、もう一度押してください。',
}

/** What a look came to, as one line; `kept` only for what is in the record. */
export function seenWords(r: Exclude<SeenOutcome, { kind: 'to-confirm' }>): { kept: boolean; text: string } {
  const note = (text: string) => ({ kept: false, text })
  switch (r.kind) {
    case 'kept': return { kept: true, text: `「${r.valueLabel}」でした。記録に残しました。${turnWords(r.turn) ?? (r.turn ? 'だれの番かは、確かめられませんでした。' : '')}` }
    case 'unsure': return note(`いまは確かめられませんでした。${UNSURE[r.why]}`)
    case 'not-looked': return note(NOT_LOOKED[r.why])
    case 'changed': return note('見ている間に、この記録が変わりました。もう一度押してください。')
    case 'unknown': return note('残せたかどうか分かりません。この画面を開き直して確かめてください。')
    case 'not-kept': return note(r.why === 'gone' ? '時間がたったので、残しませんでした。もう一度見てください。' : 'いまは記録に残せませんでした。')
  }
}
