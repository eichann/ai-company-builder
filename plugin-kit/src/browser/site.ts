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
 * ```
 *
 * What may never be in it (refused here, with plain words): a password field, a host that is not a twin's, a path that is
 * not a plain one, a field kind the sample cannot draw. Values are never in it either: they come from the sample company.
 */
import { isSensitiveFieldName } from '../../../shared/core/browser-recording'
import { isBrowserSkillPath } from '../../../shared/core/browser-skill'
import { isYamlMap, parseYamlLite, type YamlValue } from '../../../shared/core/yaml-lite'

export const SITE_FILE = 'site.yaml'
export const TWIN_HOST_SUFFIX = '.acb-twin.test'
export const SITE_FIELD_KINDS = ['text', 'number', 'date', 'select', 'textarea', 'file'] as const
export type SiteFieldKind = typeof SITE_FIELD_KINDS[number]

export interface SiteField { name: string; label: string; kind: SiteFieldKind; options?: string[] }
export interface SitePage {
  path: string
  title: string
  fields: SiteField[]
  submit: { label: string; method: 'POST' | 'PUT' | 'PATCH'; path: string }
  done: { title: string; number: string | null }
}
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
        path: p.path as string, title: p.title as string, fields,
        submit: { label: (s as Record<string, string>).label, method: method as SitePage['submit']['method'], path: (s as Record<string, string>).path },
        done: { title: (d as Record<string, string>).title, number },
      })
    }
  }
  if (problems.length > 0) return { ok: false, problems }
  return { ok: true, site: { label: v.label as string, host, from: from as SiteShape['from'], expires, login: login as SiteShape['login'], pages } }
}

/** Every word the sample's pages will show (for the FDE to look through before anything is written: a name may hide in a heading). */
export function siteWords(site: SiteShape): string[] {
  const words = new Set<string>([site.label])
  for (const p of site.pages) {
    words.add(p.title)
    for (const f of p.fields) { words.add(f.label); for (const o of f.options ?? []) words.add(o) }
    words.add(p.submit.label)
    words.add(p.done.title)
  }
  return [...words]
}

/** Past its recording's end (the day itself counts as past only after it): such a sample is not built or tried. */
export const siteExpired = (site: SiteShape, today: string): boolean => site.expires !== null && today > site.expires
