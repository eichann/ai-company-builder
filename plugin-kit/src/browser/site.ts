/**
 * A site sample's shape (`site.yaml`, browser design 12-22 §4): what the FDE's AI writes from a recording (its kept headings
 * and names, never a value) or from the hearing alone (D5), so a business plugin's browser step can be shown and tried
 * without touching the real site. The kit's own file: the core never reads it.
 *
 * ```yaml
 * label: 稟議の申請
 * host: ringi.acb-twin.test        # always a twin host (.acb-twin.test): never a real domain
 * from: hearing                    # hearing | recording
 * expires: 2027-01-21              # with `from: recording`: the recording's own end (30 days); refused after it
 * login: shared                    # optional: the entry is a button 「会社の共通ログインで入る（見本）」, never a password
 * pages:
 *   - path: /requests/new
 *     title: 稟議を申請する
 *     fields:
 *       - { name: title, label: 件名, kind: text }
 *       - { name: route, label: 承認経路, kind: select, options: [部長, 役員] }
 *       - { name: contract, label: 契約書, kind: file }
 *     submit: { label: 申請する, method: POST, path: /requests/submit }
 *     done: { title: 申請しました, number: R-{n} }
 *   - path: /requests/detail         # a page that is only read (a number, a state): what is read there, never a send
 *     title: 申請の詳細
 *     shows:
 *       - { name: state, label: 状態 }
 *       - { name: orders, label: 発注の一覧, columns: [発注番号, 状況] }            # a table: its fixed headings, never a row
 *       - { name: free, label: 空きの表, columns: [部屋], across: true }           # its other headings change (days): they are values
 * ```
 *
 * What may never be in it (refused here, with plain words): a password field, a host that is not a twin's, a path that is
 * not a plain one, a field kind the sample cannot draw, a page that both sends and only shows. Values are never in it either: they come from the sample company.
 */
import { isSensitiveFieldName } from '../../../shared/core/browser-recording'
import { isBrowserSkillPath } from '../../../shared/core/browser-skill'
import { isYamlMap, parseYamlLite, type YamlValue } from '../../../shared/core/yaml-lite'

export const SITE_FILE = 'site.yaml'
export const TWIN_HOST_SUFFIX = '.acb-twin.test'
export const SITE_FIELD_KINDS = ['text', 'number', 'date', 'select', 'textarea', 'file'] as const
export type SiteFieldKind = typeof SITE_FIELD_KINDS[number]

export interface SiteField { name: string; label: string; kind: SiteFieldKind; options?: string[] }
/** A page that sends: its fields, its button and what it says after. */
export interface SiteSendPage {
  kind: 'send'
  path: string
  title: string
  fields: SiteField[]
  submit: { label: string; method: 'POST' | 'PUT' | 'PATCH'; path: string }
  done: { title: string; number: string | null }
}
/** A page that is only read: the headings whose values are read there. It has nothing to send with. */
export interface SiteReadPage {
  kind: 'read'
  path: string
  title: string
  shows: SiteShow[]
}
/** One heading and its value, or (with `columns`) a table of rows under it. */
export interface SiteShow {
  name: string
  label: string
  /** A table's headings, from the left; with `across`, only the ones that stay: the others (days, places) come with the values. */
  columns?: string[]
  across?: true
}
/** What a page shows or takes under a heading: a word, or a table's rows (`tableOf`). */
export type SiteValues = Readonly<Record<string, string | string[][]>>
export const TABLE_MAX = { columns: 10, rows: 20 } as const
export type SitePage = SiteSendPage | SiteReadPage
export interface SiteShape {
  label: string
  host: string
  from: 'hearing' | 'recording'
  /** The day the recording it was made from is gone (YYYY-MM-DD), or null (made from the hearing). */
  expires: string | null
  login: 'none' | 'shared'
  pages: SitePage[]
}

export type SiteRead = { ok: true; site: SiteShape } | { ok: false; problems: string[] }

const isMap = (v: unknown): v is Record<string, YamlValue> => isYamlMap(v as YamlValue | undefined)
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.[\]-]{0,63}$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
/** A sample's path: a plain one with no placeholder (a sample page has one address). */
const plainPath = (v: unknown): v is string => isBrowserSkillPath(v) && !(v as string).includes('{')
/** A label that asks for a secret (the name alone can hide it). */
const SECRET_LABEL_RE = /パスワード|暗証|合言葉|認証コード|ワンタイム/
const word = (v: unknown, max = 60): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\u0000-\u001f<>]/.test(v)

/** A table's headings are words, told once each; `across` belongs to a table that says the headings that stay. */
const tableHeads = ({ columns: c, across }: Record<string, YamlValue>): boolean => c === undefined ? across === undefined
  : Array.isArray(c) && c.length > 0 && c.length <= TABLE_MAX.columns && c.every(h => word(h, 40)) && new Set(c).size === c.length && (across === undefined || across === true)

/** The file's text → the shape, or every problem in plain words. */
export function readSiteShape(text: string): SiteRead {
  const parsed = parseYamlLite(text)
  if (!parsed.ok || !isMap(parsed.value)) return { ok: false, problems: ['site.yaml の書き方が決まりに合っていません。'] }
  const v = parsed.value
  const problems: string[] = []
  const unknown = Object.keys(v).filter(k => !['label', 'host', 'from', 'expires', 'login', 'pages'].includes(k))
  if (unknown.length > 0) problems.push(`site.yaml に決まりにない項目があります：${unknown.join('、')}`)
  if (!word(v.label)) problems.push('label（見本のサイトの名前）を書いてください。')
  const host = typeof v.host === 'string' ? v.host.toLowerCase() : ''
  if (!host.endsWith(TWIN_HOST_SUFFIX) || !/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) {
    problems.push(`host は「〜${TWIN_HOST_SUFFIX}」にしてください（見本の画面は本物のドメインを使いません）。`)
  }
  const from = v.from === 'recording' ? 'recording' : v.from === 'hearing' ? 'hearing' : null
  if (!from) problems.push('from は hearing（聞き取りから）か recording（記録から）にしてください。')
  const expires = typeof v.expires === 'string' && DAY_RE.test(v.expires) ? v.expires : null
  if (from === 'recording' && !expires) problems.push('記録から作った見本には expires（記録が消える日 YYYY-MM-DD）を書いてください。')
  const login = v.login === undefined || v.login === 'none' ? 'none' : v.login === 'shared' ? 'shared' : null
  if (!login) problems.push('login は none か shared（会社の共通ログインの入口の形）にしてください。')
  const pages: SitePage[] = []
  if (!Array.isArray(v.pages) || v.pages.length === 0 || v.pages.length > 8) problems.push('pages（ページ）を 1〜8 枚書いてください。')
  for (const [i, p] of (Array.isArray(v.pages) ? v.pages : []).entries()) {
    const at = `pages の ${i + 1} 枚目`
    if (!isMap(p)) { problems.push(`${at} の書き方が決まりに合っていません。`); continue }
    if (!plainPath(p.path)) problems.push(`${at} の path が決まりに合っていません（{ } の無い、ふつうの場所にしてください）。`)
    if (!word(p.title)) problems.push(`${at} の title を書いてください。`)
    if (p.shows !== undefined) {
      const mixed = ['fields', 'submit', 'done'].filter(k => p[k] !== undefined)
      if (mixed.length > 0) problems.push(`${at} は、読むだけのページ（shows）なので、${mixed.join('・')} は書けません（送るページは別の1枚にしてください）。`)
      const shows = Array.isArray(p.shows) ? p.shows.filter(isMap) : []
      const bad = !Array.isArray(p.shows) || shows.length !== p.shows.length || shows.length === 0 || shows.length > 12
        || shows.some(x => Object.keys(x).some(k => !['name', 'label', 'columns', 'across'].includes(k)) || typeof x.name !== 'string' || !NAME_RE.test(x.name) || !word(x.label, 40))
        || new Set(shows.map(x => x.name)).size !== shows.length || new Set(shows.map(x => x.label)).size !== shows.length
      if (bad) problems.push(`${at} の shows（そのページで読む物）は、{ name, label } を 1〜12 個、重ねずに書いてください（値は書きません）。`)
      else if (shows.some(x => !tableHeads(x))) problems.push(`${at} の shows の表は、columns（列の見出し）を 1〜${TABLE_MAX.columns} 個、重ねずに書いてください。日付のように変わる見出しが右に並ぶ表は、変わらない見出しだけを書いて across: true を足します（行の中身は書きません）。`)
      else if (shows.some(x => isSensitiveFieldName(x.name as string) || [x.label, ...(x.columns as string[] | undefined ?? [])].some(w => SECRET_LABEL_RE.test(w as string)))) problems.push(`${at}：見本の画面に、パスワードや合言葉は出しません。`)
      if (problems.length === 0) pages.push({ kind: 'read', path: p.path as string, title: p.title as string, shows: shows.map(x => ({ name: x.name as string, label: x.label as string, ...(x.columns ? { columns: x.columns as string[] } : {}), ...(x.across ? { across: true as const } : {}) })) })
      continue
    }
    const fields: SiteField[] = []
    for (const f of Array.isArray(p.fields) ? p.fields : []) {
      if (!isMap(f) || typeof f.name !== 'string' || !NAME_RE.test(f.name) || !word(f.label, 40)) { problems.push(`${at} の欄の書き方が決まりに合っていません。`); continue }
      if (f.name === '_method') { problems.push(`${at} の「${f.label}」：_method という名前の欄は作れません。`); continue }
      if (f.kind === 'password' || isSensitiveFieldName(f.name) || SECRET_LABEL_RE.test(f.label)) { problems.push(`${at} の「${f.label}」：見本の画面にパスワードの欄は作りません（入口はボタンだけです）。`); continue }
      if (!(SITE_FIELD_KINDS as readonly unknown[]).includes(f.kind)) { problems.push(`${at} の「${f.label}」の kind は ${SITE_FIELD_KINDS.join('・')} のどれかにしてください。`); continue }
      const options = f.kind === 'select' && Array.isArray(f.options) && f.options.every(o => word(o, 40)) ? f.options as string[] : undefined
      if (f.kind === 'select' && !options) problems.push(`${at} の「${f.label}」に options（選べるもの）を書いてください。`)
      fields.push({ name: f.name, label: f.label, kind: f.kind as SiteFieldKind, ...(options ? { options } : {}) })
    }
    if (new Set(fields.map(f => f.name)).size !== fields.length) problems.push(`${at} に同じ name の欄が2つあります。`)
    const s = p.submit
    const method = isMap(s) && (s.method === 'POST' || s.method === 'PUT' || s.method === 'PATCH') ? s.method : null
    if (!isMap(s) || !word(s.label, 20) || !method || !plainPath(s.path)) problems.push(`${at} の submit（送るボタンと送り先）が決まりに合っていません。`)
    const d = p.done
    const number = isMap(d) && typeof d.number === 'string' && /^[A-Z]{1,4}-\{n\}$/.test(d.number) ? d.number : null
    if (!isMap(d) || !word(d.title) || (d.number !== undefined && !number)) problems.push(`${at} の done（送った後の画面）が決まりに合っていません（number は「R-{n}」の形）。`)
    if (problems.length === 0) {
      pages.push({
        kind: 'send', path: p.path as string, title: p.title as string, fields,
        submit: { label: (s as Record<string, string>).label, method: method as SiteSendPage['submit']['method'], path: (s as Record<string, string>).path },
        done: { title: (d as Record<string, string>).title, number },
      })
    }
  }
  if (new Set(pages.map(p => p.path)).size !== pages.length) problems.push('pages に同じ path のページが2つあります。')
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, site: { label: v.label as string, host, from: from as SiteShape['from'], expires, login: login as SiteShape['login'], pages } }
}

/** Every word the sample's pages will show (for the FDE to look through before anything is written: a name may hide in a heading). */
export function siteWords(site: SiteShape): string[] {
  const words = new Set<string>([site.label])
  for (const p of site.pages) {
    words.add(p.title)
    if (p.kind === 'read') { for (const x of p.shows) for (const w of [x.label, ...(x.columns ?? [])]) words.add(w); continue }
    for (const f of p.fields) { words.add(f.label); for (const o of f.options ?? []) words.add(o) }
    words.add(p.submit.label)
    words.add(p.done.title)
  }
  return [...words]
}

/** Past its recording's end (the day itself counts as past only after it): such a sample is not built or tried. */
export const siteExpired = (site: SiteShape, today: string): boolean => site.expires !== null && today > site.expires
