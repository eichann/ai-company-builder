/**
 * What one browser Skill answers or changes (`operation.yaml`, beside its `SKILL.md`): what to hand it and what comes back,
 * so that several business plugins pick the same Skill instead of each writing its own.
 *
 * ```yaml
 * contract: 0
 * label: 出荷の状況を調べる
 * about: 注文番号の1件について、出荷の状態と出荷日を答える
 * effect: read
 * site: sales.example.com
 * takes: { order_no: { label: 注文番号, kind: code, key: true, heading: [注文番号] } }
 * gives:
 *   state: { label: 出荷の状態, kind: choice, required: true, heading: [出荷状況], options: { waiting: [未出荷], shipped: [出荷済み] } }
 *   shipped_on: { label: 出荷日, kind: date }
 * ```
 *
 * It grants nothing: no address, no write and no permission can be said here, only in the approved `browser.yaml`. Nor does
 * it say how the site is gone through: that is the Skill's text and the AI's judgement. The words of a site stand in the
 * company's file alone; this module knows none.
 *
 * `contract: 0` is a trial form: it may change until a whole run on it was seen. Pure.
 */
import { normalizeBrowserHost } from './browser-operation'
import { ONTOLOGY_NAME_RE } from './record-types'
import { isYamlMap, parseYamlLite, type YamlValue } from './yaml-lite'

export const BROWSER_SKILL_OPERATION_FILE = 'operation.yaml'
export const BROWSER_SKILL_OPERATION_LIMITS = Object.freeze({ chars: 8000, label: 40, about: 200, takes: 8, gives: 10, words: 10, options: 20 })
const L = BROWSER_SKILL_OPERATION_LIMITS

export const OPERATION_TAKES_KINDS = ['code', 'text', 'number', 'date'] as const
export const OPERATION_GIVES_KINDS = ['code', 'number', 'date', 'choice'] as const
export type OperationTakesKind = typeof OPERATION_TAKES_KINDS[number]
/** `text`: no kind was declared (a read only): the words as they stand, for a text field and the person alone. */
export type OperationGivesKind = typeof OPERATION_GIVES_KINDS[number] | 'text'

export interface OperationTakes {
  label: string
  kind: OperationTakesKind
  required: boolean
  /** It names the one thing asked about (a read has exactly one). */
  key: boolean
  /** The site's own heading(s) of it: where to look, never a condition. Empty: not said. */
  heading: readonly string[]
}
export interface OperationGives {
  label: string
  kind: OperationGivesKind
  /** Without it the question is not answered. */
  required: boolean
  heading: readonly string[]
  /** `choice` only: each answer's id and, where the company said, how the site writes it (empty: the reader judges). */
  options: Readonly<Record<string, readonly string[]>> | null
}
export interface BrowserSkillOperation {
  contract: 0
  label: string
  about: string
  effect: 'read' | 'write'
  /** The site a read is of; null for a write, whose site is said once, in `browser.yaml`. */
  site: string | null
  takes: Readonly<Record<string, OperationTakes>>
  gives: Readonly<Record<string, OperationGives>>
}
export type BrowserSkillOperationParse = { ok: true; value: BrowserSkillOperation } | { ok: false; errors: string[] }

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)
/** Two spellings a page's reader takes for one (width, spaces). */
const same = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
/** One visible line. */
const line = (v: YamlValue | undefined, max: number): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v)
const lines = (v: YamlValue | undefined): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= L.words && v.every(w => line(w, L.label))

export function parseBrowserSkillOperation(text: string): BrowserSkillOperationParse {
  if (text.length > L.chars) return { ok: false, errors: [`長すぎます（${L.chars} 字まで）`] }
  const y = parseYamlLite(text)
  if (!y.ok) return { ok: false, errors: [`${y.line} 行目の書き方が読めません`] }
  if (!isYamlMap(y.value)) return { ok: false, errors: ['「名前: 値」の形で書いてください'] }
  const errors: string[] = []
  const err = (m: string) => { errors.push(m) }
  const only = (at: string, o: Record<string, YamlValue>, keys: readonly string[]) => {
    for (const k of Object.keys(o)) if (!keys.includes(k)) err(`${at}知らない項目「${k}」があります（書けるのは ${keys.join('・')}）`)
  }
  const top = y.value
  only('', top, ['contract', 'label', 'about', 'effect', 'site', 'takes', 'gives'])
  if (top.contract !== 0) err('contract は 0 です（試しの形）')
  if (!line(top.label, L.label)) err(`label（この操作の名前）を ${L.label} 字までの1行で書いてください`)
  if (!line(top.about, L.about)) err(`about（何を渡すと何が分かるか・変わるか）を ${L.about} 字までの1行で書いてください`)
  const effect = top.effect === 'read' || top.effect === 'write' ? top.effect : null
  if (!effect) err('effect は read（読むだけ）か write（サイトを変える）です')
  const read = effect === 'read'
  let site: string | null = null
  if (read) {
    if (typeof top.site === 'string' && normalizeBrowserHost(top.site) === top.site) site = top.site
    else err('effect: read には site（サイトのドメインだけ。例 sales.example.com）が要ります')
  } else if (effect && top.site !== undefined) err('effect: write には site を書きません（サイトは browser.yaml に1回だけ書きます）')

  /** The items of `takes` / `gives` whose name and form can be read. */
  const items = (key: 'takes' | 'gives', most: number, keys: readonly string[]): Array<[string, string, Record<string, YamlValue>]> => {
    const v = top[key]
    if (v === undefined) return []
    if (!isYamlMap(v)) { err(`${key} は「名前: { label, kind }」の形で書いてください`); return [] }
    if (Object.keys(v).length > most) err(`${key} は ${most} 個までです`)
    return Object.entries(v).flatMap(([name, i]): Array<[string, string, Record<string, YamlValue>]> => {
      const at = `${key} の「${name}」: `
      if (!ONTOLOGY_NAME_RE.test(name)) { err(`${at}名前は英小文字・数字・_ です`); return [] }
      if (!isYamlMap(i)) { err(`${at}{ label, kind } の形で書いてください`); return [] }
      only(at, i, keys)
      if (!line(i.label, L.label)) err(`${at}label を ${L.label} 字までの1行で書いてください`)
      for (const k of ['required', 'key']) if (i[k] !== undefined && typeof i[k] !== 'boolean') err(`${at}${k} は true か false です`)
      if (i.heading !== undefined && !read) err(`${at}heading は effect: read だけに書けます`)
      if (i.heading !== undefined && !lines(i.heading)) err(`${at}heading は、サイトに書いてある見出しの並びです（${L.words} 個・${L.label} 字まで）`)
      return [[name, at, i]]
    })
  }
  const headingOf = (i: Record<string, YamlValue>) => (lines(i.heading) ? i.heading : [])
  const labelOf = (i: Record<string, YamlValue>) => (typeof i.label === 'string' ? i.label : '')

  const takes: Record<string, OperationTakes> = {}
  for (const [name, at, i] of items('takes', L.takes, ['label', 'kind', 'required', 'key', 'heading'])) {
    if (!(OPERATION_TAKES_KINDS as readonly unknown[]).includes(i.kind)) err(`${at}kind は ${OPERATION_TAKES_KINDS.join('・')} のどれかです`)
    const key = i.key === true
    if (key && !read) err(`${at}key は effect: read だけに書けます`)
    if (key && i.kind !== 'code' && i.kind !== 'text') err(`${at}key（どの1件か）の kind は code か text です。数や日付では、別の物と区別できません`)
    if (key && i.required === false) err(`${at}key は省けません`)
    if (!key && i.heading !== undefined) err(`${at}heading は key の項目だけに書けます`)
    takes[name] = { label: labelOf(i), kind: i.kind as OperationTakesKind, required: i.required !== false, key, heading: headingOf(i) }
  }
  const gives: Record<string, OperationGives> = {}
  for (const [name, at, i] of items('gives', L.gives, ['label', 'kind', 'required', 'heading', 'options'])) {
    const free = i.kind === undefined && read
    if (!free && !(OPERATION_GIVES_KINDS as readonly unknown[]).includes(i.kind)) err(`${at}kind は ${OPERATION_GIVES_KINDS.join('・')} のどれかです${read ? '（ふつうの文なら kind を書きません。文字の欄にだけ入ります）' : ''}`)
    let options: Record<string, readonly string[]> | null = null
    if (i.kind === 'choice') {
      const o = i.options
      if (!read) err(`${at}kind: choice は effect: read だけに書けます`)
      if (Array.isArray(o) && o.length > 0 && o.length <= L.options && o.every(id => typeof id === 'string' && ONTOLOGY_NAME_RE.test(id)) && new Set(o).size === o.length) options = Object.fromEntries((o as string[]).map(id => [id, []]))
      else if (!isYamlMap(o) || Object.keys(o).length === 0 || Object.keys(o).length > L.options || !Object.entries(o).every(([id, words]) => ONTOLOGY_NAME_RE.test(id) && lines(words))) {
        err(`${at}options は「選択肢（英小文字）: [サイトに書いてある言葉]」の形です（言葉を決めないなら [選択肢, 選択肢]。${L.options} 個まで、言葉はそれぞれ ${L.words} 個・${L.label} 字まで）`)
      } else {
        options = o as Record<string, string[]>
        const words = Object.values(options).flat().map(same)
        if (new Set(words).size !== words.length) err(`${at}options に同じ言葉が2度あります。どの選択肢か決められません`)
      }
    } else if (i.options !== undefined) err(`${at}options は kind: choice だけに書けます`)
    gives[name] = { label: labelOf(i), kind: free ? 'text' : i.kind as OperationGivesKind, required: i.required === true, heading: headingOf(i), options }
  }
  for (const [key, group] of [['takes', takes], ['gives', gives]] as const) {
    const labels = Object.values(group).map(i => same(i.label))
    if (new Set(labels).size !== labels.length) err(`${key} に同じ label が2度あります`)
  }
  if (read) {
    // A value is one thing's only when the page says whose it is.
    if (Object.values(takes).filter(t => t.key).length !== 1) err('effect: read の takes には、どの1件かを決める項目（key: true）が1つだけ要ります')
    if (!Object.values(gives).some(g => g.required)) err('effect: read の gives には、無ければ答えにならない項目（required: true）が1つは要ります')
    const headings = [...Object.values(takes), ...Object.values(gives)].flatMap(i => i.heading).map(same)
    if (new Set(headings).size !== headings.length) err('同じ heading が2度あります。どちらの値か決められません')
  }
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: { contract: 0, label: top.label as string, about: top.about as string, effect: effect!, site, takes, gives } }
}

/**
 * What of a changed operation breaks a business that uses it as it was (`breaks`), and what may mean something else now
 * (`asks`: a person looks). How the site is read — its headings, one more word for an answer, its address — is what a fix
 * changes, and breaks nobody.
 */
export function browserSkillOperationChanges(before: BrowserSkillOperation, after: BrowserSkillOperation): { breaks: string[]; asks: string[] } {
  const breaks: string[] = []
  const asks: string[] = []
  if (before.effect !== after.effect) breaks.push(`effect が ${before.effect} から ${after.effect} に変わりました`)
  if (before.site !== after.site && before.effect === after.effect) asks.push(`サイトが ${before.site} から ${after.site} に変わりました`)
  const compare = (key: 'takes' | 'gives') => {
    for (const [name, was] of Object.entries(before[key])) {
      const at = `${key} の「${name}」`
      if (!own(after[key], name)) { breaks.push(`${at}が無くなりました`); continue }
      const now = after[key][name]
      if (was.kind !== now.kind) breaks.push(`${at}の kind が ${was.kind} から ${now.kind} に変わりました`)
      if (same(was.label) !== same(now.label)) asks.push(`${at}の label が「${was.label}」から「${now.label}」に変わりました`)
      if (key === 'takes' && !was.required && now.required) breaks.push(`${at}が、省けなくなりました`)
      if (key === 'gives' && was.required && !now.required) breaks.push(`${at}が、返らないことのある項目になりました`)
    }
  }
  compare('takes')
  compare('gives')
  for (const [name, now] of Object.entries(after.takes)) {
    if (!own(before.takes, name)) { if (now.required) breaks.push(`takes に、省けない「${name}」が増えました`) } else if (before.takes[name].key !== now.key) breaks.push(`takes の「${name}」の key（どの1件か）が変わりました`)
  }
  for (const [name, was] of Object.entries(before.gives)) {
    const now = own(after.gives, name) ? after.gives[name] : null
    if (!was.options || !now?.options) continue
    const idOf = new Map(Object.entries(now.options).flatMap(([id, words]) => words.map(w => [same(w), id] as const)))
    for (const [id, words] of Object.entries(was.options)) {
      if (!own(now.options, id)) breaks.push(`gives の「${name}」の選択肢「${id}」が無くなりました`)
      for (const w of words) {
        const to = idOf.get(same(w))
        if (to !== undefined && to !== id) asks.push(`gives の「${name}」の言葉「${w}」が、選択肢「${id}」から「${to}」に移りました`)
      }
    }
    for (const id of Object.keys(now.options)) if (!own(was.options, id)) asks.push(`gives の「${name}」に選択肢「${id}」が増えました（使う業務の欄にも要ります）`)
  }
  if (before.about !== after.about) asks.push('about（何が分かるか・変わるか）が変わりました')
  return { breaks, asks }
}
