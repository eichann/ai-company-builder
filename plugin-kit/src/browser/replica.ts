/**
 * The site sample (見本の画面, browser design 12-22 §4): plain pages built from `site.yaml` and checked against the Skill's
 * approved `browser.yaml` with the core's own rules, so what the demo and `acb-kit browser try` show is what the real app
 * would let through.
 *
 * - Every page's send must fit one write target of `browser.yaml` (`browserFrameMismatch`, the permit's rule), the target's
 *   fixed fields put in by the page itself.
 * - A target the person sends from ACB (`confirm: person`) must have every field explained (`browserConfirmUnexplained`).
 * - A page that is only read (`shows`) holds nothing to send with; a sample of such pages alone needs no `browser.yaml`
 *   (the core refuses one with no write target). No page may be one the Skill never opens (`never_read`).
 * - The pages look like ACB's plain sample, never like the real site (D4): no logo, no colour of theirs. No password field,
 *   no form action, no address outside the page (`default-src 'none'`, `form-action 'none'`; the one script by its hash). A
 *   send goes by `fetch` to the page's own host: in `try` the kit answers it, in a demo the player does.
 * - The band 「見本の画面（本物のサイトではありません）」 is never inside these pages (a page could hide it): the player
 *   or the demo's frame shows it outside.
 */
import { createHash } from 'node:crypto'
import { browserFrameMismatch, browserNeverReadFits } from '../../../shared/core/browser-frame-match'
import { browserPromiseImplicitField, browserPromiseLabelKey } from '../../../shared/core/browser-run-promise'
import { BROWSER_CONFIRM_BUTTON_DEFAULT, browserConfirmUnexplained, parseBrowserSkillDeclaration, BROWSER_SKILL_PROBLEM_WORDS, type BrowserSkillDeclaration, type BrowserSkillWrite } from '../../../shared/core/browser-skill'
import { pressCardItems } from '../../../client/shared/browser-frame-writes'
import { TABLE_MAX, type SiteFieldKind, type SiteReadPage, type SiteSendPage, type SiteShape, type SiteShow, type SiteValues } from './site'

export interface ReplicaPage {
  /** The page's path on the twin host. */
  path: string
  html: string
}
export interface ReplicaSend {
  page: string
  /** The write target it fits (1-based, the Skill's order). */
  frame: number
  confirm: boolean
}
export type ReplicaBuild = {
  ok: true
  pages: ReplicaPage[]
  sends: ReplicaSend[]
  /**
   * What the sample cannot show (plain words): a file field is drawn, but nothing is attached here (the real app sends one
   * from the person's own copy: `files` of browser.yaml). `try` fails while any is here, so the sample never says such a step works.
   */
  notYet: string[]
} | { ok: false; problems: string[] }

/** The fields a page sends: its own (never a file field's: the sample sends no file) and the target's fixed ones. */
export const pageSendFields = (page: SiteSendPage, frame: BrowserSkillWrite): string[] =>
  [...page.fields.filter(f => f.kind !== 'file').map(f => f.name), ...Object.keys(frame.fields)]

/** Which write target a page's send fits (the permit's rule, with only the fixed fields' values, as the app asks it). */
export function frameOfPage(declaration: Pick<BrowserSkillDeclaration, 'writes'>, page: SiteSendPage): number | null {
  for (const [i, w] of declaration.writes.entries()) {
    const fields: Record<string, string> = { ...w.fields }
    if (browserFrameMismatch(w, { method: page.submit.method, path: page.submit.path, fields }) === null) return i + 1
  }
  return null
}

/** A heading → its made-up value, as the run's promise looks one up (widths, spaces and letter case folded). */
export function valueFinder<V>(values: Readonly<Record<string, V>>): (label: string) => V | undefined {
  const byKey = new Map(Object.entries(values).map(([k, v]) => [browserPromiseLabelKey(k), v]))
  return label => byKey.get(browserPromiseLabelKey(label))
}

/** A table's headings and rows from its value, or what is wrong with it (plain words). With `across`, the value's first row is every heading. */
export function tableOf(show: SiteShow, value: string | string[][] | undefined): { heads: string[]; rows: string[][] } | string {
  const fixed = show.columns ?? []
  if (!Array.isArray(value) || !value.every(r => Array.isArray(r) && r.every(c => typeof c === 'string' || typeof c === 'number'))) return `「${show.label}」は表なので、値は行の並び [[…], […]] で書いてください`
  const lines = value.map(r => r.map(String))
  const [heads, rows] = show.across ? [lines[0] ?? [], lines.slice(1)] : [fixed, lines]
  if (fixed.some((h, i) => heads[i] !== h) || heads.length > TABLE_MAX.columns || (show.across && heads.length === fixed.length)) return `「${show.label}」の値の最初の行は、見出しを ${TABLE_MAX.columns} 個まで並べてください（左から ${fixed.join('・')}、続けて変わる見出し）`
  if (rows.length > TABLE_MAX.rows) return `「${show.label}」の行は ${TABLE_MAX.rows} 行までです`
  const off = rows.findIndex(r => r.length !== heads.length)
  return off < 0 ? { heads, rows } : `「${show.label}」の ${off + 1} 行目は、値の数（${rows[off].length}）が見出しの数（${heads.length}）と違います`
}

export interface PageFill { name: string; label: string; kind: SiteFieldKind; value: string }
/** What is entered on a page, in its order: each field with a value under the target's heading, else the field's own label. */
export function pageFills(page: SiteSendPage, frame: BrowserSkillWrite | undefined, values: SiteValues): PageFill[] {
  const find = valueFinder(values)
  return page.fields.filter(f => f.kind !== 'file').flatMap(f => {
    const value = find(frame?.bind?.[f.name] ?? frame?.show?.[f.name] ?? f.label) ?? find(f.label)
    return typeof value !== 'string' ? [] : [{ name: f.name, label: f.label, kind: f.kind, value }]
  })
}

/**
 * What the person sees before their press: each field under its heading (an amount first, in yen), the fixed fields counted.
 * A target with `show: all` names no field: the app's own rows of such a card, by the headings the page has. Null when
 * there is nothing it can show as it is sent: the app refuses such a write, never pressed blind.
 */
/** Said where `heldCard` has none. */
export const NO_CARD = '送る中身を、カードでそのまま見せられません（本物のアプリでは送りません）。'
export interface HeldCard { lines: Array<{ heading: string; value: string }>; fixed: number; button: string }
export function heldCard(frame: BrowserSkillWrite, sent: ReadonlyMap<string, string>, page: Pick<SiteSendPage, 'fields' | 'submit'>): HeldCard | null {
  const button = frame.button ?? BROWSER_CONFIRM_BUTTON_DEFAULT
  if (frame.showAll) {
    const headings = new Map(page.fields.map(f => [f.name, { heading: f.label, secret: false }]))
    const rows = pressCardItems({ path: frame.path, showAll: true }, { method: frame.method, path: page.submit.path, query: null, fields: new Map([...sent].map(([k, v]) => [k, [v]])) }, [], headings)
    return rows === null || rows.length === 0 ? null : { lines: rows.map(r => ({ heading: r.label, value: r.value })), fixed: 0, button }
  }
  const money = (f: string) => frame.money?.includes(f) === true
  const fields = [...Object.entries(frame.bind ?? {}), ...Object.entries(frame.show ?? {})]
  const lineOf = ([f, heading]: [string, string]) => {
    const v = sent.get(f) ?? ''
    return { heading, value: money(f) && /^\d{1,15}$/.test(v) ? `${Number(v).toLocaleString('ja-JP')} 円` : v }
  }
  return {
    lines: [...fields.filter(([f]) => money(f)), ...fields.filter(([f]) => !money(f))].map(lineOf),
    fixed: Object.keys(frame.fields).length,
    button,
  }
}

/**
 * The pages, checked against the Skill's declaration (`browser.yaml`'s text; null: the folder has none, which only a
 * sample whose every page is read may say). `values`: what the read pages show, by heading.
 */
export function buildReplica(site: SiteShape, skillText: string | null, values: SiteValues = {}): ReplicaBuild {
  if (skillText === null && site.pages.some(p => p.kind === 'send')) return { ok: false, problems: ['送るページがあるので、browser.yaml が要ります（読むだけのページだけの見本なら要りません）。'] }
  const parsed = skillText === null ? null : parseBrowserSkillDeclaration(skillText)
  if (parsed && !parsed.ok) return { ok: false, problems: [`browser.yaml：${BROWSER_SKILL_PROBLEM_WORDS[parsed.problem]}`] }
  const declaration: Pick<BrowserSkillDeclaration, 'writes' | 'neverRead'> = parsed?.ok ? parsed.declaration : { writes: [], neverRead: [] }
  const problems: string[] = []
  const sends: ReplicaSend[] = []
  for (const page of site.pages) {
    if (declaration.neverRead.some(n => browserNeverReadFits(n, page.path))) { problems.push(`「${page.title}」（${page.path}）は、browser.yaml で開かない決まりのページです。`); continue }
    if (page.kind === 'read') continue
    const frame = frameOfPage(declaration, page)
    if (frame === null) { problems.push(`「${page.title}」の送り先（${page.submit.method} ${page.submit.path}）は、browser.yaml のどの書き込み先にも合いません。`); continue }
    const w = declaration.writes[frame - 1]
    const sent = pageSendFields(page, w)
    if (w.confirm === 'person') {
      const left = browserConfirmUnexplained(w, sent, browserPromiseImplicitField)
      if (left.length > 0) problems.push(`「${page.title}」の ${left.join('・')} は、送る前のカードで説明できません（browser.yaml の bind か show に入れてください）。`)
    } else if (w.body) {
      // Stricter than the app, which asks the person once about a field outside `body`: a sample is changed instead.
      const outside = page.fields.filter(f => f.kind !== 'file').map(f => f.name).filter(n => !w.body!.includes(n) && !Object.keys(w.bind ?? {}).includes(n))
      if (outside.length > 0) problems.push(`「${page.title}」の ${outside.join('・')} は、browser.yaml の body にありません。`)
    }
    const clash = page.fields.map(f => f.name).filter(n => Object.prototype.hasOwnProperty.call(w.fields, n))
    if (clash.length > 0) problems.push(`「${page.title}」の ${clash.join('・')} は、browser.yaml の決まった項目と同じ名前です（見本では決まった値で送られてしまうので、名前を変えてください）。`)
    sends.push({ page: page.path, frame, confirm: w.confirm === 'person' })
  }
  // A table's value fits its headings, and only a table has rows: a value in the wrong shape is never drawn as if it were nothing.
  const find = valueFinder(values)
  const tables = site.pages.flatMap(p => p.kind === 'read' ? p.shows.filter(x => x.columns) : [])
  for (const t of tables) { const value = find(t.label), table = value === undefined ? null : tableOf(t, value); if (typeof table === 'string') problems.push(`${table}。`) }
  const isTable = valueFinder(Object.fromEntries(tables.map(t => [t.label, true])))
  for (const [k, v] of Object.entries(values)) if (typeof v === 'object' && !isTable(k)) problems.push(`「${k}」は表ではないので、行の並びは書けません（site.yaml の shows に columns を書くと表になります）。`)
  if (problems.length > 0) return { ok: false, problems }
  const pages: ReplicaPage[] = site.pages.map(p => ({ path: p.path, html: p.kind === 'read' ? readHtml(site, p, find) : pageHtml(site, p, declaration.writes[(frameOfPage(declaration, p) as number) - 1]) }))
  if (site.login === 'shared') pages.unshift({ path: '/', html: loginHtml(site) })
  const notYet = site.pages.flatMap(p => p.kind === 'read' ? [] : p.fields.filter(f => f.kind === 'file').map(f => `「${p.title}」の「${f.label}」：ファイルを添付して送る所は、見本の画面では確かめられません（欄の形だけ見せます）。本物のアプリの事前テストで確かめます。`))
  return { ok: true, pages, sends, notYet }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const STYLE = `body{font:15px/1.6 system-ui,sans-serif;margin:0;background:#f6f6f4;color:#222}
main{max-width:560px;margin:32px auto;background:#fff;border:1px solid #ddd;border-radius:8px;padding:24px}
h1{font-size:18px;margin:0 0 16px}label{display:block;margin:12px 0 4px;font-size:13px;color:#555}
input,select,textarea{width:100%;box-sizing:border-box;padding:8px;border:1px solid #bbb;border-radius:6px;font:inherit}
button{margin-top:20px;padding:10px 20px;border:0;border-radius:6px;background:#444;color:#fff;font:inherit;cursor:pointer}
.note{font-size:12px;color:#777}dl{margin:0}dl div{display:flex;gap:16px;padding:10px 0;border-top:1px solid #eee}dt{width:9em;flex:none;color:#555;font-size:13px}dd{margin:0}`

/** Only on a page with a table: the others stay as they were. */
const TABLE_STYLE = `main{max-width:860px}dl div:has(table){display:block}dl dd:has(table){margin-top:8px;overflow-x:auto}
table{border-collapse:collapse;font-size:13px}th,td{border:1px solid #ddd;padding:6px 10px;text-align:left;white-space:nowrap}th{background:#f6f6f4;font-weight:600}`

/** One page's document: its own CSP, the one script allowed by its hash. */
function documentOf(title: string, body: string, script: string, more = ''): string {
  const hash = createHash('sha256').update(script, 'utf8').digest('base64')
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors *`
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<title>${esc(title)}</title><style>${STYLE}${more}</style></head><body><main>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`
}

function fieldHtml(f: SiteSendPage['fields'][number]): string {
  const id = `f_${f.name.replace(/[^A-Za-z0-9_]/g, '_')}`
  const label = `<label for="${id}">${esc(f.label)}</label>`
  if (f.kind === 'select') return `${label}<select id="${id}" name="${esc(f.name)}">${(f.options ?? []).map(o => `<option>${esc(o)}</option>`).join('')}</select>`
  if (f.kind === 'textarea') return `${label}<textarea id="${id}" name="${esc(f.name)}" rows="3"></textarea>`
  if (f.kind === 'file') return `${label}<input id="${id}" name="${esc(f.name)}" type="text" readonly placeholder="（ファイルを選ぶ欄の形だけ）"><div class="note">見本では、ファイルは送りません。</div>`
  return `${label}<input id="${id}" name="${esc(f.name)}" type="${f.kind === 'number' ? 'number' : f.kind === 'date' ? 'date' : 'text'}">`
}

/** A page that is only read: each heading with its made-up value (「—」 when none was given). No form, no button. */
function readHtml(site: SiteShape, page: SiteReadPage, find: (label: string) => string | string[][] | undefined): string {
  const lines = page.shows.map(x => `<div><dt>${esc(x.label)}</dt><dd data-shows="${esc(x.name)}">${x.columns ? tableHtml(x, find(x.label)) : esc(String(find(x.label) ?? '—'))}</dd></div>`)
  return documentOf(`${page.title} - ${site.label}`, `<h1>${esc(page.title)}</h1><dl>${lines.join('')}</dl>`, '', page.shows.some(x => x.columns) ? TABLE_STYLE : '')
}

/** A table: its headings alone when no value was given. */
function tableHtml(show: SiteShow, value: string | string[][] | undefined): string {
  const table = tableOf(show, value)
  const { heads, rows } = typeof table === 'string' ? { heads: show.columns ?? [], rows: [] } : table
  const row = (cells: string[], tag: 'th' | 'td') => `<tr>${cells.map(c => `<${tag}>${esc(c)}</${tag}>`).join('')}</tr>`
  return `<table>${row(heads, 'th')}${rows.map(r => row(r, 'td')).join('')}</table>`
}

function pageHtml(site: SiteShape, page: SiteSendPage, frame: BrowserSkillWrite): string {
  const fixed = Object.entries(frame.fields).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('')
  const body = `<h1>${esc(page.title)}</h1><form id="f" novalidate>${page.fields.map(fieldHtml).join('')}${fixed}`
    + `<button type="submit">${esc(page.submit.label)}</button></form>`
  // The send: every field as a form body (a file field sends nothing), the method and path of the page, then the done words.
  const script = `(()=>{const f=document.getElementById('f');const files=${JSON.stringify(page.fields.filter(x => x.kind === 'file').map(x => x.name))};`
    + `f.addEventListener('submit',async e=>{e.preventDefault();const b=new URLSearchParams();for(const el of f.elements){if(!el.name||files.includes(el.name))continue;b.append(el.name,el.value)}`
    + `let r;try{r=await fetch(${JSON.stringify(page.submit.path)},{method:${JSON.stringify(page.submit.method)},headers:{'content-type':'application/x-www-form-urlencoded'},body:b.toString()})}catch(x){r=null}`
    + `const m=document.querySelector('main');if(!r||!r.ok){m.insertAdjacentHTML('beforeend','<p class="note">送れませんでした。</p>');return}`
    + `let id='';try{const j=await r.json();id=typeof j.id==='string'?j.id:''}catch(x){}`
    + `m.textContent='';const h=document.createElement('h1');h.textContent=${JSON.stringify(page.done.title)};m.appendChild(h);`
    + `if(id){const p=document.createElement('p');p.textContent='番号：'+id;p.id='done-number';m.appendChild(p)}})})()`
  return documentOf(`${page.title} - ${site.label}`, body, script)
}

function loginHtml(site: SiteShape): string {
  const first = site.pages[0].path
  const body = `<h1>${esc(site.label)}</h1><p class="note">ここは会社の共通ログインの入口の形です。見本なので、パスワードは入れません。</p>`
    + `<button id="enter" type="button">会社の共通ログインで入る（見本）</button>`
  const script = `document.getElementById('enter').addEventListener('click',()=>{location.href=${JSON.stringify(first)}})`
  return documentOf(site.label, body, script)
}

/** Lines that must never be in a built page (checked again on what was written): a password field, a form action, an outside address. */
export function replicaPageProblem(html: string, host: string): string | null {
  if (/type\s*=\s*["']?password/i.test(html)) return 'パスワードの欄があります。'
  if (/<form[^>]*\saction\s*=/i.test(html)) return '送り先（form action）を持つ form があります。'
  // The page's own script is named by its hash, whose letters may hold `//` (about one page in 140): no address stands in one.
  const outside = [...html.replace(/'sha256-[A-Za-z0-9+/]{43}='/g, '').matchAll(/(?:https?:)?\/\/([a-z0-9.-]+)/gi)].map(m => m[1].toLowerCase()).filter(h => h !== host)
  if (outside.length > 0) return 'ほかのサイトのアドレスがあります。'
  return null
}
