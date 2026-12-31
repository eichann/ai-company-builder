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
 *     lists: [https://site.example/list/open, https://site.example/list/closed]  # where it is listed, looked at in this order before its page; may be left out
 *     means: { waiting: waiting, approved: done }  # who is reminded, and when it is over; may be left out
 *     turn:                    # whose turn it is while it waits; may be left out
 *       step: [いまの段階]        # the step it is at,
 *       who: [いまの承認者]       # the people it waits for now, or both
 *     route: { step: [段階], who: [承認者] }  # the table of all its steps, shown before it is sent; may be left out
 * ```
 *
 * `lists` is for a site that keeps things in lists by their state, or whose things have no address of their own. Being on none of
 * them says nothing (a list has a next page): only words read beside the number do.
 *
 * `means` says what a choice is to somebody waiting for it: one without a meaning tells them nothing (never 「まだ待っている」).
 * `turn: { only_one: true }` is for a thing one person settles, never handed on: nobody's name is read then.
 *
 * `turn` may also be the table of its steps with the state of each person (`state`), read on the thing's own page while it waits:
 * `turn: { step: [段階], who: [承認者], state: [結果], waiting: [承認待ち], done: [承認済み], later: [未到達], number: [順番] }`. It tells
 * of a step of two people who is not done yet, and whom the site shows there now. Not read whole is unread, never what a list says.
 *
 * `route` is read once, off the page the thing is sent from: every step and its people, for the person to check before they
 * send. `how` is the heading of how a step is settled, `all` / `any` / `look` the site's words for it (everyone, one of them,
 * only to look), which may as well stand beside the step's name.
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
  /** The lists it may stand in, all of one site, looked at in this order; its own page comes after them. */
  lists?: string[]
  /** Option → what it is to somebody waiting; one left out means nothing certain. */
  means?: Record<string, SeenMeaning>
  /** Whose turn it is while it waits: read by these headings and words, or not at all where one person settles it. */
  turn?: { onlyOne: true } | SeenTurn | SeenStepsTurn
  /** The table of its steps and their people on the page it is sent from. */
  route?: SeenRouteTable
}

export const SEEN_MEANINGS = ['waiting', 'done', 'cannot_go_on'] as const
/** It still waits for somebody; it came to its end; it will not come to it as it is (sent back, withdrawn). */
export type SeenMeaning = typeof SEEN_MEANINGS[number]
/** Read by client/shared/browser-seen-turn.ts, which says what each part does. */
export type SeenTurn = {
  none?: string[]
  /** Other headings that stand on one row with the people, where the site marks none of them as a heading. */
  after?: string[]
} & ({ who: string[]; step?: string[] } | { who?: undefined; step: string[] })

/** Read by client/shared/browser-seen-route.ts, which says what each part does. */
export interface SeenRouteTable {
  step: string[]
  who: string[]
  number?: string[]
  none?: string[]
  /** Rows of one name one after another are one step; not said: each row is a step, unless a cell over them or a number says so. */
  sameName?: 'one_step'
  how?: { heading?: string[]; words: Partial<Record<'all' | 'any' | 'look', string[]>> }
}

/** What a step's row says: it waits; it is done; its turn has not come; it was passed over; it sent the thing back. */
export const STEP_SAYS = ['waiting', 'done', 'later', 'skipped', 'returned'] as const
export type StepSays = typeof STEP_SAYS[number]
/** The table of the steps with the state of each person; read by client/shared/browser-seen-turn.ts. */
export interface SeenStepsTurn extends SeenRouteTable {
  state: string[]
  says: Partial<Record<StepSays, string[]>> & Record<'waiting' | 'done', string[]>
  /** An empty state is a step whose turn has not come; not said: it is not known. */
  empty?: 'later'
  /** Which of several such tables on the page is of now (one for each time it was sent back); not said: with several it is not known. */
  latest?: 'top' | 'bottom'
}

export const SEEN_ON_SITE_LIMITS = Object.freeze({ words: 10, chars: 40, lists: 5, address: 500 })
const L = SEEN_ON_SITE_LIMITS
const KEYS = ['key', 'page', 'at', 'action', 'words', 'state_heading'] as const
const ALLOWED: readonly string[] = [...KEYS, 'key_heading', 'lists', 'means', 'turn', 'route']

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)
/** Two spellings a page's reader takes for one (width, spaces). */
const same = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()

const listed = (v: YamlValue | undefined): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= L.words && v.every(w => typeof w === 'string' && same(w) !== '' && w.length <= L.chars)
/** The site of an address that opens a page by itself (nobody's name in it, no page kept behind a `#`), or null. */
export const siteOf = (v: YamlValue): string | null => {
  const m = typeof v === 'string' && v.length <= L.address ? /^https:\/\/([a-z0-9.-]+)\/[^\s#]*$/.exec(v) : null
  return m && m[1]
}
const once = (words: readonly string[]) => new Set(words.map(same)).size === words.length
const strange = (raw: Record<string, YamlValue>, allowed: readonly string[]) => Object.keys(raw).find(k => !allowed.includes(k))

/** `turn` as written, or the problem with it. `headings`: the ones the state and the number already stand under. */
function parseTurn(raw: YamlValue, headings: readonly string[]): SeenOnSite['turn'] | string {
  const lists = `見出しと言葉は、サイトに書いてある物の一覧です（それぞれ ${L.words} 個・${L.chars} 文字まで）`
  if (!isYamlMap(raw)) return 'は { only_one: true } か { who, step, none, after }、または段の表 { step, who, state, waiting, done } の形で書いてください'
  if (own(raw, 'state')) return parseStepsTurn(raw, headings)
  const unknown = strange(raw, ['who', 'step', 'none', 'after', 'only_one'])
  if (unknown !== undefined) return `に知らない項目「${unknown}」があります（書けるのは who・step・none・after・only_one）`
  if (own(raw, 'only_one')) return Object.keys(raw).length === 1 && raw.only_one === true ? { onlyOne: true } : 'の only_one は true だけで、ほかの項目と一緒には書けません（1人だけで終わる物では、だれの番かを読みません）'
  const { who, step, none, after } = raw
  if ([who, step, none, after].some(v => v !== undefined && !listed(v)) || (!who && !step)) return `には、who（いま待っている人の見出し）か step（いまの段の見出し）を書いてください。${lists}`
  const read = { ...(who ? { who } : {}), ...(step ? { step } : {}), ...(none ? { none } : {}), ...(after ? { after } : {}) } as SeenTurn
  // One heading for two things would read a name as a state, or a step as a person.
  return once([...headings, ...(read.who ?? []), ...(read.step ?? [])]) ? read : 'の who・step には、state_heading・key_heading と同じ見出しも、同じ言葉の繰り返しも書けません'
}

const ROUTE = ['step', 'who', 'number', 'none', 'how', 'all', 'any', 'look'] as const
const STEPS = ['state', ...STEP_SAYS, 'empty', 'latest'] as const
/** The table of the steps with their states, or the problem with it. */
function parseStepsTurn(raw: Record<string, YamlValue>, headings: readonly string[]): SeenStepsTurn | string {
  const table = parseRoute(Object.fromEntries(Object.entries(raw).filter(([k]) => !(STEPS as readonly string[]).includes(k))), STEPS)
  if (typeof table === 'string') return table
  const { state, empty, latest } = raw
  const said = Object.fromEntries(STEP_SAYS.flatMap(k => (raw[k] === undefined ? [] : [[k, raw[k]]])))
  if (!listed(state) || !raw.waiting || !raw.done || !Object.values(said).every(listed)) return `の段の表には、state（段ごとの状態の見出し）と、waiting（待っている）・done（済んだ）の時の言葉を書いてください。見出しと言葉は、サイトに書いてある物の一覧です（それぞれ ${L.words} 個・${L.chars} 文字まで）`
  if (empty !== undefined && empty !== 'later') return 'の empty に書けるのは later だけです（状態が空の段は、まだ番が来ていない）'
  if (latest !== undefined && latest !== 'top' && latest !== 'bottom') return 'の latest は top（いちばん上の表が今の回）か bottom（いちばん下の表が今の回）です'
  // The thing's own state may stand under the same word on another part of the page; its number and the people may not.
  if (!once([...headings, ...table.step, ...table.who]) || !once([...state, ...table.step, ...table.who, ...(table.number ?? []), ...(table.how?.heading ?? [])])) return 'には、同じ見出しを2度書けません'
  if (!once((Object.values(said) as string[][]).flat())) return 'の waiting・done・later・skipped・returned には、同じ言葉を2度書けません'
  return { ...table, state, says: said as SeenStepsTurn['says'], ...(empty ? { empty } : {}), ...(latest ? { latest } : {}) }
}
const HOW = ['all', 'any', 'look'] as const
/** `route` as written, or the problem with it. `more`: what else may be written beside it. */
function parseRoute(raw: YamlValue, more: readonly string[] = []): SeenRouteTable | string {
  if (!isYamlMap(raw)) return 'は { step, who } の形で書いてください'
  const unknown = strange(raw, [...ROUTE, 'same_name'])
  if (unknown !== undefined) return `に知らない項目「${unknown}」があります（書けるのは ${[...ROUTE, 'same_name', ...more].join('・')}）`
  if (raw.same_name !== undefined && raw.same_name !== 'one_step') return 'の same_name に書けるのは one_step だけです（続く行の段の名前が同じなら、1つの段）'
  const given = Object.fromEntries(ROUTE.flatMap(k => (raw[k] === undefined ? [] : [[k, raw[k]]]))) as Partial<Record<typeof ROUTE[number], YamlValue>>
  if (!given.step || !given.who || !Object.values(given).every(listed)) return `には、step（段の見出し）と who（人の見出し）を書いてください。見出しと言葉は、サイトに書いてある物の一覧です（それぞれ ${L.words} 個・${L.chars} 文字まで）`
  const { step, who, number, none, how, all, any, look } = given as Partial<Record<typeof ROUTE[number], string[]>> & { step: string[]; who: string[] }
  const words = { ...(all ? { all } : {}), ...(any ? { any } : {}), ...(look ? { look } : {}) }
  if (how && Object.keys(words).length === 0) return 'の how（決まり方の見出し）を書く時は、all（全員）・any（だれか1人）・look（確認だけ）のうち、サイトに出る言葉も要ります'
  if (!once([...step, ...who, ...(number ?? []), ...(how ?? [])]) || !once([...(none ?? []), ...Object.values(words).flat()])) return 'には、同じ見出しや言葉を2度書けません'
  return { step, who, ...(number ? { number } : {}), ...(none ? { none } : {}), ...(raw.same_name ? { sameName: 'one_step' as const } : {}), ...(Object.keys(words).length > 0 ? { how: { ...(how ? { heading: how } : {}), words } } : {}) }
}

/** `seen_on_site` as written on the choice field `name`, or undefined with its problem told; `seenOnSiteProblems` is the other half. */
export function parseSeenOnSite(name: string, raw: YamlValue | undefined, field: Pick<FieldDef, 'kind' | 'source' | 'options'>, err: (m: string) => void): SeenOnSite | undefined {
  if (raw === undefined || raw === null) return undefined
  const at = `欄「${name}」の seen_on_site`
  const no = (m: string) => { err(`${at} ${m}`); return undefined }
  if (field.kind !== 'choice' || field.source !== 'server') return no('は kind: choice, source: server の欄だけに書けます')
  if (!isYamlMap(raw)) return no(`は { ${KEYS.join(', ')} } の形で書いてください`)
  const missing = KEYS.find(k => !own(raw, k))
  if (missing) return no(`の ${missing} を書いてください（${KEYS.join('・')} は全部要ります）`)
  const unknown = strange(raw, ALLOWED)
  if (unknown !== undefined) return no(`に知らない項目「${unknown}」があります（書けるのは ${ALLOWED.join('・')}）`)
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
  const { lists, means, turn, route } = raw
  if (lists !== undefined) {
    if (!Array.isArray(lists) || lists.length === 0 || lists.length > L.lists || lists.some(l => siteOf(l) === null) || new Set(lists.map(siteOf)).size > 1 || new Set(lists).size !== lists.length) {
      return no(`の lists は、番号が並ぶ一覧のページのアドレス（https://…、1つのサイトの物だけ、${L.lists} 個まで）を、見る順に書いてください`)
    }
    if (!keyHeading) return no('の lists を書く時は、key_heading（番号の列の見出し）も要ります')
  }
  const meaning = (v: YamlValue) => (SEEN_MEANINGS as readonly YamlValue[]).includes(v)
  if (means !== undefined && !(isYamlMap(means) && Object.entries(means).length > 0 && Object.entries(means).every(([option, m]) => own(words, option) && meaning(m)))) {
    return no(`の means は「選択肢: ${SEEN_MEANINGS.join(' か ')}」の形で、words に書いた選択肢だけを書いてください`)
  }
  const whose = turn === undefined ? undefined : parseTurn(turn, headings)
  if (typeof whose === 'string') return no(`の turn ${whose}`)
  // Whose table it is only its number says, and nobody's turn is read of a thing that does not wait.
  if (whose && (!keyHeading || !Object.values(means ?? {}).includes('waiting'))) return no('の turn を書く時は、key_heading と、waiting になる選択肢のある means も要ります')
  const steps = route === undefined ? undefined : parseRoute(route)
  if (typeof steps === 'string') return no(`の route ${steps}`)
  // A step's name is compared between the two tables: read by two rules, one step would have two names or two numbers.
  if (whose && 'says' in whose && steps && (whose.sameName !== steps.sameName || HOW.some(k => String(whose.how?.words[k]) !== String(steps.how?.words[k])))) return no('の turn（段の表）と route には、same_name と、決まり方の言葉（all・any・look）を同じように書いてください')
  const text = (v: YamlValue | undefined) => (typeof v === 'string' ? v : '')
  return { key: text(raw.key), page: text(raw.page), at: text(raw.at), action: text(raw.action), words, stateHeading, ...(keyHeading ? { keyHeading } : {}), ...(lists ? { lists: lists as string[] } : {}), ...(means ? { means: means as Record<string, SeenMeaning> } : {}), ...(whose ? { turn: whose } : {}), ...(steps ? { route: steps } : {}) }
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
