/**
 * 「外部の読み込み先」 a registered domain's pages tried to load and the app's window refused (agent-browser.md "A
 * domain's parts and login helpers"): the app collects them, the server keeps them per company × domain, and an owner /
 * admin decides each one on 「ブラウザ操作」 (［追加する］ puts it into that domain's 「詳しい設定」, a program's host
 * also as 「プログラムも読み込む」; ［追加しない］ keeps it out). Nothing is ever added without that press: a page's
 * requests include ads, trackers and whatever a bad page asks for.
 *
 * One copy of the rule, for the app (what it sends) and the server (what it keeps): only a host in its very spelling
 * (`normalizeBrowserHost`, no `*.`), never a domain the company registered (one cannot be another's part), never twice in
 * one report (a host seen as a program and as a picture is a program), at most `perReport` per report. Never a path, a
 * query or anything the page showed. Knows no site.
 */
import { exactBrowserHost } from './browser-site-parts'

/** What the page tried to load from the host: a program (`script`), else a picture, a style or a font (`part`). */
export type BrowserBlockedKind = 'script' | 'part'

export interface BrowserBlockedLoad {
  host: string
  kind: BrowserBlockedKind
}

/** One report: the registered domain whose window refused, and what it refused. */
export interface BrowserBlockedReport {
  site: string
  found: BrowserBlockedLoad[]
}

export const BROWSER_BLOCKED_LIMITS = {
  /** Hosts in one report (the app sends at most this many per window per 10 s). */
  perReport: 20,
  /** Hosts kept undecided per company × domain: beyond it a new host is dropped (a page cannot fill the list). */
  undecidedPerSite: 50,
} as const

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k))

/**
 * Validate one report against the company's registered (operated) hosts. Strict: `{ site, found }` only, `site` one of
 * the registered hosts, each found `{ host, kind }` with an exact host that is not registered; duplicates are merged
 * (a program wins). Refused whole when anything is off.
 */
export function parseBrowserBlockedReport(input: unknown, operatedHosts: readonly string[]): { value: BrowserBlockedReport } | { error: string } {
  if (!isObject(input) || !exactKeys(input, ['site', 'found'])) return { error: 'a report is { site, found }' }
  const site = exactBrowserHost(input.site)
  if (!site || !operatedHosts.includes(site)) return { error: 'site must be a registered site' }
  if (!Array.isArray(input.found) || input.found.length === 0) return { error: 'found must be a non-empty array' }
  if (input.found.length > BROWSER_BLOCKED_LIMITS.perReport) return { error: `found: at most ${BROWSER_BLOCKED_LIMITS.perReport} entries` }
  const byHost = new Map<string, BrowserBlockedKind>()
  for (const item of input.found) {
    if (!isObject(item) || !exactKeys(item, ['host', 'kind']) || (item.kind !== 'script' && item.kind !== 'part')) return { error: 'found: each is { host, kind: script | part }' }
    const host = exactBrowserHost(item.host)
    if (!host) return { error: 'found: invalid host' }
    if (operatedHosts.includes(host)) return { error: 'found: a registered site cannot be another site\'s part' }
    byHost.set(host, byHost.get(host) === 'script' ? 'script' : item.kind)
  }
  return { value: { site, found: [...byHost].map(([host, kind]) => ({ host, kind })) } }
}
