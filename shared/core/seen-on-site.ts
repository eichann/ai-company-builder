/**
 * A choice field that keeps what a site shows of the record's thing (an application's state on the site it was sent to):
 *
 * ```yaml
 * site_state:
 *   label: 申請の状態
 *   kind: choice
 *   source: server
 *   on_create: refuse
 *   options: [waiting, approved]
 *   seen_on_site:
 *     key: request_no      # the field with the thing's number: only what the site shows of that one is kept
 *     page: request_url    # the field with the address of its page (which site it is, too)
 *     at: seen_at          # when it was seen
 *     action: seen         # the one action that keeps the choice and the time, and does nothing else
 *     words: { waiting: [承認待ち, 審査中], approved: [承認済み] }  # as the site writes each choice
 *     state_heading: [状態]     # what the site writes beside (or over the column of) the thing's own state
 *     key_heading: [申請番号]    # the same for its number; may be left out
 * ```
 *
 * An AI points at the place on the page; the app reads it from its own copy: only what stands under one of the state's
 * headings, compared with these words. What matches none is not recorded, never guessed. The headings are required because
 * without them one step's 承認済み cannot be told from the whole's. What a declaration could not do (no such
 * field, an action that cannot keep the time, a word of two choices) is refused when the type is read.
 *
 * Seeing is not acting: the action changes no state, tells nobody and asks nobody, so looking again does nothing twice.
 * What follows from a state is another action, under its own `who`.
 *
 * What stands there is always what was seen of the number and the page the record has now: either one changed, or a look
 * taken back, and it is not known any more (`seenOfAnother`, `seenByAction`: the engine empties it in the same entry).
 *
 * No site word and no business word. Pure.
 */
import type { ActionDef, FieldDef } from './record-types'
import { isYamlMap, type YamlValue } from './yaml-lite'

export interface SeenOnSite {
  key: string
  page: string
  at: string
  action: string
  /** Option → the site's words for it; an option without any is never read off a site. */
  words: Record<string, string[]>
  /** The headings of the thing's own state, as the site writes them. */
  stateHeading: string[]
  /** The headings of its number; without them a page that shows another number like it gives nothing. */
  keyHeading?: string[]
}

export const SEEN_ON_SITE_LIMITS = Object.freeze({ words: 10, chars: 40 })
const L = SEEN_ON_SITE_LIMITS
const KEYS = ['key', 'page', 'at', 'action', 'words', 'state_heading'] as const
const ALLOWED: readonly string[] = [...KEYS, 'key_heading']

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)
/** Two spellings a page's reader takes for one (width, spaces). */
const same = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()

/** `seen_on_site` as written on the choice field `name`, or undefined with its problem told; `seenOnSiteProblems` is the other half. */
export function parseSeenOnSite(name: string, raw: YamlValue | undefined, field: Pick<FieldDef, 'kind' | 'source' | 'options'>, err: (m: string) => void): SeenOnSite | undefined {
  if (raw === undefined || raw === null) return undefined
  const at = `欄「${name}」の seen_on_site`
  const no = (m: string) => { err(`${at} ${m}`); return undefined }
  if (field.kind !== 'choice' || field.source !== 'server') return no('は kind: choice, source: server の欄だけに書けます')
  if (!isYamlMap(raw)) return no(`は { ${KEYS.join(', ')} } の形で書いてください`)
  const missing = KEYS.find(k => !own(raw, k))
  if (missing) return no(`の ${missing} を書いてください（${KEYS.join('・')} は全部要ります）`)
  const unknown = Object.keys(raw).find(k => !ALLOWED.includes(k))
  if (unknown !== undefined) return no(`に知らない項目「${unknown}」があります（書けるのは ${ALLOWED.join('・')}）`)
  const listed = (v: YamlValue | undefined): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= L.words && v.every(w => typeof w === 'string' && same(w) !== '' && w.length <= L.chars)
  const words: Record<string, string[]> = {}
  for (const [option, given] of isYamlMap(raw.words) ? Object.entries(raw.words) : []) {
    if (!listed(given) || !field.options?.includes(option)) return no(`の words は「選択肢: [サイトの言葉]」の形で、options にある値だけを書いてください（それぞれ ${L.words} 個・${L.chars} 文字まで）`)
    words[option] = given
  }
  const all = Object.values(words).flat().map(same)
  if (all.length === 0 || new Set(all).size !== all.length) return no('の words は、選択肢ごとのサイトの言葉を1つ以上、選択肢どうしで重ねずに書いてください')
  const { state_heading: stateHeading, key_heading: keyHeading } = raw
  if (!listed(stateHeading) || (keyHeading !== undefined && !listed(keyHeading))) return no(`の state_heading（状態の見出し）と key_heading（番号の見出し）は、サイトに書いてある見出しの一覧です（それぞれ ${L.words} 個・${L.chars} 文字まで）`)
  const headings = [...stateHeading, ...(keyHeading ?? [])].map(same)
  if (new Set([...headings, ...all]).size !== headings.length + all.length) return no('の state_heading・key_heading・words には、同じ言葉を2度書けません')
  const text = (v: YamlValue | undefined) => (typeof v === 'string' ? v : '')
  return { key: text(raw.key), page: text(raw.page), at: text(raw.at), action: text(raw.action), words, stateHeading, ...(keyHeading ? { keyHeading } : {}) }
}

type Fields = Readonly<Record<string, Pick<FieldDef, 'seenOnSite'>>>
type Values = Readonly<Record<string, unknown>>
const looks = (fields: Fields) => Object.entries(fields).flatMap(([name, f]) => (f.seenOnSite ? [{ kept: [name, f.seenOnSite.at], seen: f.seenOnSite }] : []))

/** The fields a look keeps, for the action that kept them (none: `action` is no look). */
export const seenByAction = (fields: Fields, action: string): string[] => looks(fields).flatMap(l => (l.seen.action === action ? l.kept : []))

/** The fields holding what was seen of another number or page than the record has after this change. */
export const seenOfAnother = (fields: Fields, before: Values, after: Values): string[] =>
  looks(fields).flatMap(l => ([l.seen.key, l.seen.page].some(f => (before[f] ?? null) !== (after[f] ?? null)) ? l.kept : []))

/** What stops a declaration from being carried out on its type's own fields and actions. */
export function seenOnSiteProblems(name: string, seen: SeenOnSite, fields: Readonly<Record<string, FieldDef>>, actions: Readonly<Record<string, ActionDef>>): string[] {
  const at = `欄「${name}」の seen_on_site`
  const out: string[] = []
  const is = (f: string, kind: FieldDef['kind']) => own(fields, f) && fields[f].kind === kind && fields[f].source === 'server'
  if (!is(seen.key, 'text') || !is(seen.page, 'text') || seen.key === seen.page) out.push(`${at} の key（番号）と page（ページのアドレス）は、この型の別々の欄（kind: text, source: server）の名前です`)
  if (!is(seen.at, 'datetime')) return [...out, `${at} の at（見た日時）は、この型の欄（kind: datetime, source: server）の名前です`]
  const kept = [name, seen.at]
  // What was seen comes from a look alone: a record is not made with it, and no other action lets the AI fill it in.
  for (const f of kept) if (fields[f].onCreate !== 'refuse') out.push(`${at} を書くときは、欄「${f}」に on_create: refuse が要ります（サイトで見た物だけを残すため）`)
  const a = own(actions, seen.action) ? actions[seen.action] : undefined
  if (!a) return [...out, `${at} の action は、この型の操作の名前です`]
  if (Object.keys(a.args).length !== 2 || !kept.every(f => own(a.args, f)) || a.optional) out.push(`${at} の操作「${seen.action}」の args は、${kept.join(' と ')} の2つだけにし、optional にしないでください`)
  if (!a.who.includes('ai')) out.push(`${at} の操作「${seen.action}」の who に ai が要ります（見た状態を残すのは AI です）`)
  if (a.to !== null || a.note === 'required' || a.approval !== 'none' || a.decision || a.handTo !== null || a.notify.length > 0 || a.attach.length > 0 || a.links || a.okFrom) {
    out.push(`${at} の操作「${seen.action}」は、見た状態を残すだけの操作にしてください（to・notify・hand_to・attach・links・ok_from・decision・approval と、必須の note は書けません。見るたびに動くためです）`)
  }
  for (const [n, other] of Object.entries(actions)) {
    if (n !== seen.action && kept.some(f => own(other.args, f)) && (other.who.includes('ai') || other.aiOnRequest)) out.push(`操作「${n}」は、サイトで見た欄（${kept.join('・')}）を決めます。AI ができる操作では、「${seen.action}」のほかには書けません`)
  }
  return out
}
