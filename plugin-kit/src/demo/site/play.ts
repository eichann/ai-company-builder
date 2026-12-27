/**
 * A demo step in which the AI works in a site (`browser:` in the script): the site sample's pages (見本の画面,
 * src/browser/), checked against the Skill's `browser.yaml` by the same rules as `acb-kit browser try`, filled with
 * the script's made-up values. This folder is the whole of it: here the steps are read and made ready (Node),
 * `window.ts` draws them beside ACB and `frame.ts` works inside the sample page (both in the exported demo).
 *
 *   sites:                                     # at the script's top: a folder beside the script, with site.yaml (+ browser.yaml)
 *     request: sites/request
 *   steps:
 *     - title: 申請のサイトに入れる
 *       browser:
 *         site: request
 *         pages: [/requests/new]               # in the order they are opened
 *         values: { 件名: 椅子 2脚, 金額: 58000 }   # by the heading on the page (or the browser.yaml's bind / show); a table's: [[…], […]]
 *
 * What is held here: only a sample's page that `browser.yaml` would let through is shown (`buildReplica`); every value
 * has its place and every place that must be explained its value; a sample past its recording's end, and a page with a
 * file field (the sample sends none), are refused. The site's address never goes into the demo, only its label.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseBrowserSkillDeclaration, type BrowserSkillWrite } from '../../../../shared/core/browser-skill'
import { buildReplica, frameOfPage, heldCard, NO_CARD, pageFills, replicaPageProblem, tableOf, valueFinder, type HeldCard, type PageFill } from '../../browser/replica'
import { readSiteShape, siteExpired, siteWords, SITE_FILE, type SiteSendPage, type SiteShape, type SiteShow, type SiteValues } from '../../browser/site'
import type { DemoPieces } from '../pieces'

export type SitePlayPage =
  | { kind: 'send'; title: string; html: string; fills: PageFill[]; submit: { label: string; method: string; path: string }
    /** Every field the page must send, with its value: anything else and the step fails. */
    sent: Record<string, string>; card: HeldCard | null; number: string }
  | { kind: 'read'; title: string; html: string; reads: Array<{ name: string; label: string; value: string }> }

/** One step's play, as the page gets it (JSON). */
export interface SitePlay {
  label: string
  /** What the page was made from: the hearing alone (imagined), or what someone showed, until the day it is kept. */
  from: SiteShape['from']
  expires: string | null
  /** The company's shared sign-in entrance, on the site's first step. */
  signIn: string | null
  pages: SitePlayPage[]
}

interface Folder { site: SiteShape; skillText: string | null; writes: readonly BrowserSkillWrite[]; entered: boolean; made: number }
export interface DemoSites { folders: Map<string, Folder> }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The script's `sites:`: each folder read, or its problems in words. */
export function readSites(raw: unknown, scriptPath: string, today: string, out: string[], sources: Array<{ where: string; text: string }>): DemoSites {
  const folders = new Map<string, Folder>()
  if (raw === undefined) return { folders }
  if (!isObj(raw)) { out.push('sites は「呼び名: 見本のサイトのフォルダ」の形で書いてください'); return { folders } }
  for (const [name, dir] of Object.entries(raw)) {
    const where = `sites の ${name}`
    const folder = typeof dir === 'string' ? resolve(dirname(scriptPath), dir) : null
    if (folder === null || !existsSync(join(folder, SITE_FILE))) { out.push(`${where}: フォルダに ${SITE_FILE} がありません（台本からの相対パスで書いてください）`); continue }
    const text = readFileSync(join(folder, SITE_FILE), 'utf8')
    sources.push({ where: `${name}/${SITE_FILE}`, text })
    const read = readSiteShape(text)
    if (!read.ok) { out.push(...read.problems.map(p => `${where}: ${p}`)); continue }
    if (siteExpired(read.site, today)) { out.push(`${where}: 元の記録の期限（${read.site.expires}）が過ぎた見本です。新しい記録から作り直すか、想像の画面（from: hearing）に戻してください`); continue }
    const skill = join(folder, 'browser.yaml')
    const skillText = existsSync(skill) ? readFileSync(skill, 'utf8') : null
    if (skillText !== null) sources.push({ where: `${name}/browser.yaml`, text: skillText })
    const built = buildReplica(read.site, skillText)
    if (!built.ok) { out.push(...built.problems.map(p => `${where}: ${p}`)); continue }
    const parsed = skillText === null ? null : parseBrowserSkillDeclaration(skillText)
    folders.set(name, { site: read.site, skillText, writes: parsed?.ok ? parsed.declaration.writes : [], entered: false, made: 0 })
  }
  return { folders }
}

/** Every word a sample made from a recording will show, for the FDE to look through before the demo is written (a name may hide). */
export const recordedWords = (sites: DemoSites): string[] =>
  [...new Set([...sites.folders.values()].filter(f => f.site.from === 'recording').flatMap(f => [
    ...siteWords(f.site),
    // The Skill's own words go in too: the card's headings and button, and the fixed values the page sends.
    ...f.writes.flatMap(w => [...Object.values(w.bind ?? {}), ...Object.values(w.show ?? {}), ...Object.values(w.fields), ...(w.button ? [w.button] : [])]),
  ]))]

const FITS: Partial<Record<PageFill['kind'], [RegExp, string]>> = { date: [/^\d{4}-\d{2}-\d{2}$/, '2026-12-25 の形'], number: [/^-?\d+(?:\.\d+)?$/, '数字だけ'] }

/** A step's `browser:`, made ready to play; undefined with its problems told. */
export function readSitePlay(raw: unknown, where: string, sites: DemoSites, out: string[]): SitePlay | undefined {
  const before = out.length
  const bad = (text: string) => { out.push(`${where}: ${text}`) }
  if (!isObj(raw) || Object.keys(raw).some(k => !['site', 'pages', 'values'].includes(k)) || typeof raw.site !== 'string' || !Array.isArray(raw.pages) || raw.pages.length === 0) {
    bad('browser は { site: 呼び名, pages: [開くページの path], values: { 見出し: 値 } } で書いてください')
    return undefined
  }
  const folder = sites.folders.get(raw.site)
  if (!folder) { bad(`browser の site「${raw.site}」は、台本の sites で読めていません`); return undefined }
  const { site, writes } = folder
  const values: Record<string, SiteValues[string]> = {}
  for (const [k, v] of Object.entries(isObj(raw.values) ? raw.values : {})) {
    // A table's rows: `buildReplica` says whether they fit its headings.
    if (Array.isArray(v)) values[k] = v as string[][]
    else if (typeof v !== 'string' && typeof v !== 'number') bad(`browser の values「${k}」は、文字か数字で書いてください`)
    else values[k] = String(v)
  }
  if (raw.values !== undefined && !isObj(raw.values)) bad('browser の values は { 見出し: 値 } で書いてください')
  const built = buildReplica(site, folder.skillText, values)
  if (!built.ok) { for (const p of built.problems) bad(p); return undefined }
  const htmlOf = new Map(built.pages.map(p => [p.path, p.html]))
  const used = new Map<BrowserSkillWrite, number>()
  const headings = new Set<string>()
  const pages: SitePlayPage[] = []
  for (const path of raw.pages) {
    const page = site.pages.find(p => p.path === path)
    if (!page) { bad(`見本のサイト「${site.label}」に、ページ「${String(path)}」がありません（${site.pages.map(p => p.path).join('・')}）`); continue }
    const html = htmlOf.get(page.path)!
    const problem = replicaPageProblem(html, site.host)
    if (problem) { bad(`「${page.title}」：${problem}`); continue }
    const find = valueFinder(values)
    if (page.kind === 'read') {
      for (const x of page.shows) headings.add(x.label)
      const reads = page.shows.map(x => ({ name: x.name, label: x.label, value: readOf(x, find(x.label)) }))
      for (const r of reads) if (r.value === '') bad(`「${page.title}」の「${r.label}」に出す値を、values に書いてください`)
      pages.push({ kind: 'read', title: page.title, html, reads })
      continue
    }
    if (page.fields.some(f => f.kind === 'file')) { bad(`「${page.title}」のファイルの欄は、デモではまだ見せられません（見本はファイルを送りません）。欄を外し、添付のことは say に書いてください`); continue }
    const frame = writes[(frameOfPage({ writes }, page) as number) - 1]
    used.set(frame, (used.get(frame) ?? 0) + 1)
    if (used.get(frame) === frame.max + 1) bad(`「${page.title}」：browser.yaml では、この書き込み先は 1 回の仕事で ${frame.max} 回までです`)
    for (const f of page.fields) for (const h of [f.label, frame.bind?.[f.name], frame.show?.[f.name]]) if (h) headings.add(h)
    const fills = pageFills(page, frame, values)
    for (const [name, heading] of Object.entries(frame.bind ?? {})) {
      if (!page.fields.some(f => f.name === name)) bad(`「${page.title}」に、browser.yaml の bind にある「${heading}」の欄（${name}）がありません`)
      else if (!fills.some(f => f.name === name)) bad(`「${page.title}」の「${heading}」に入れる値を、values に書いてください`)
    }
    for (const f of fills) {
      const options = page.fields.find(x => x.name === f.name)?.options
      if (options && !options.includes(f.value)) bad(`「${page.title}」の「${f.label}」に「${f.value}」は選べません（${options.join('・')}）`)
      const fits = FITS[f.kind]
      if (fits && !fits[0].test(f.value)) bad(`「${page.title}」の「${f.label}」は、${fits[1]}で書いてください`)
    }
    const sent = { ...sentBy(page, fills), ...frame.fields }
    const card = frame.confirm === 'person' ? heldCard(frame, new Map(Object.entries(sent)), page) : null
    if (frame.confirm === 'person' && card === null) bad(`「${page.title}」：${NO_CARD}`)
    pages.push({
      kind: 'send', title: page.title, html, fills, submit: page.submit, sent,
      card,
      number: page.done.number ? page.done.number.replace('{n}', String(++folder.made).padStart(4, '0')) : '',
    })
  }
  const known = valueFinder(Object.fromEntries([...headings].map(h => [h, h])))
  for (const k of Object.keys(values)) if (known(k) === undefined) bad(`browser の values「${k}」は、開くページのどの見出しにもありません（${[...headings].join('・')}）`)
  if (out.length > before) return undefined
  const signIn = site.login === 'shared' && !folder.entered ? htmlOf.get('/') ?? null : null
  folder.entered = true
  return { label: site.label, from: site.from, expires: site.expires, signIn, pages }
}

/** What is told of a heading once read: its word, or how many rows its table has. */
const readOf = (show: SiteShow, value: SiteValues[string] | undefined): string => {
  if (!show.columns) return typeof value === 'string' ? value : ''
  const table = tableOf(show, value)
  return typeof table === 'string' ? '' : `${table.rows.length} 行の表`
}

/** What the page's fields hold once filled: a field left alone is empty, a choice left alone its first one. */
const sentBy = (page: SiteSendPage, fills: PageFill[]): Record<string, string> =>
  Object.fromEntries(page.fields.map(f => [f.name, fills.find(x => x.name === f.name)?.value ?? f.options?.[0] ?? '']))

const SCRIPT_RE = /<script>([\s\S]*?)<\/script>/g
/** A page as the demo opens it: the demo's own policy (`slot`: put in once every hash is known) and the helper inside. */
function demoPage(html: string, slot: string, helper: string): string {
  return html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, () => `<meta http-equiv="Content-Security-Policy" content="${slot}"><script>${helper}</script>`)
}

export interface SitePlayFiles {
  /** Every script that runs (the window's, the helper's, the pages' own): allowed by their hashes, nothing else. */
  scripts: string[]
  /** The page's part: the plays by step (JSON), then the window's script. `policy` takes the slot's place. */
  html: (policy: string) => string
}
/** What the exported demo carries for its site steps; null when it has none (such a demo is as it was). */
export function sitePlayFiles(steps: ReadonlyArray<{ browser?: SitePlay }>, slot: string, { siteFrame: helper, siteWindow: windowScript }: Pick<DemoPieces, 'siteFrame' | 'siteWindow'>): SitePlayFiles | null {
  if (!steps.some(s => s.browser)) return null
  const plays: Record<string, SitePlay> = {}
  const scripts = new Set([helper, windowScript])
  const ready = (html: string) => {
    const page = demoPage(html, slot, helper)
    for (const [, body] of page.matchAll(SCRIPT_RE)) scripts.add(body)
    return page
  }
  steps.forEach((s, i) => {
    if (s.browser) plays[i] = { ...s.browser, signIn: s.browser.signIn === null ? null : ready(s.browser.signIn), pages: s.browser.pages.map(p => ({ ...p, html: ready(p.html) })) }
  })
  return {
    scripts: [...scripts],
    html: policy => `<script type="application/json" id="acb-demo-sites">${JSON.stringify(plays).split(slot).join(policy).replace(/</g, '\\u003c')}</script>\n<script>${windowScript}</script>`,
  }
}
