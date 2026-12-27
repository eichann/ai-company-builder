/**
 * The company's browser-operation setting (「ブラウザ操作」) — one copy of its
 * shape and of the rules every layer must apply alike: the server (storage,
 * `GET /me/agent-policy`), the admin console (the page that edits it) and the
 * desktop app (its in-app browser window and the operation runner).
 *
 * Owner decisions 2026-11-20 (internal design memo §2, §13, §17, §18):
 * - the AI operates only sites an admin allowed, and only through per-site
 *   operation types (never free clicking);
 * - each site has one host it operates (writes go only there) and asset hosts
 *   the page needs to draw itself (GET of scripts, styles, fonts, images);
 *   every other request is refused;
 * - the level per site caps what an operation type may do there;
 * - the login is kept on disk only for a member whose AI sandbox is
 *   `enforce`: otherwise the chat AI's commands could read it.
 */
import type { AgentSandboxMode } from './agent-sandbox'
import { normalizeSandboxDomain } from './agent-sandbox'
import { aiStopCovers } from './agent-stop'

/** - `read`: 見るだけ, - `write`: 変えてよい, - `delete`: 消してよい. */
export type BrowserOperationLevel = 'read' | 'write' | 'delete'
export const BROWSER_OPERATION_LEVELS: readonly BrowserOperationLevel[] = ['read', 'write', 'delete']

/** A site's level as every screen and list names it (the admin page, the kit's go-live list): one copy. */
export const BROWSER_LEVEL_WORDS: Readonly<Record<BrowserOperationLevel, string>> = Object.freeze({
  read: '見るだけ',
  write: '変えてよい',
  delete: '消してよい',
})

/** What one step of an operation type does to the site. */
export type BrowserOperationEffect = 'read' | 'write' | 'delete'

export interface BrowserSiteSetting {
  /** The host the AI operates (exact, no `*.`): the only host requests may change things on. */
  host: string
  level: BrowserOperationLevel
  /**
   * Extra hosts the pages load parts from (exact): GET of scripts, styles, fonts and images only.
   * Since plan B (owner decision 2026-11-23) a site's asset hosts are its reviewed declaration's; this
   * free-text list is a **developer setting**, kept and stored as before but hidden in the admin console
   * and honoured only by a development build of the app that asks for it (agent-browser.md "Asset
   * hosts"). A released app before plan B still reads it.
   */
  assetHosts: string[]
  /**
   * The parts of the host the window stays in (`/whole/segments/`, at least one), for a host that serves many things to
   * one login: everything else there is refused, the person's own browsing included, and its login is never kept on
   * disk. The first is where the window starts. Absent: the whole host.
   */
  within?: string[]
}

/** - `off`: nobody gets the browser window, - `on`: members the company lets use it. */
export type BrowserOperationMode = 'off' | 'on'
export const BROWSER_OPERATION_MODES: readonly BrowserOperationMode[] = ['off', 'on']

export interface BrowserOperationSettings {
  mode: BrowserOperationMode
  sites: BrowserSiteSetting[]
}

export const DEFAULT_BROWSER_OPERATION_SETTINGS: BrowserOperationSettings = { mode: 'off', sites: [] }

export const BROWSER_OPERATION_LIMITS = {
  sites: 50,
  assetHosts: 20,
  within: 4,
  withinPath: 120,
} as const

/**
 * A host as the browser window compares it, or undefined: the sandbox's host
 * rules (lower case, ≥ 2 labels, no IP literal or `localhost`) without the
 * `*.` form — a wildcard would let one entry cover hosts nobody looked at.
 */
export function normalizeBrowserHost(input: unknown): string | undefined {
  const host = normalizeSandboxDomain(input)
  return host && !host.startsWith('*.') ? host : undefined
}

const WITHIN_RE = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+\/$/

/** Percent-encoded `/` `\` `.` (encoded again too), or a dot segment with a parameter (`/..;`): a path a server could read as leaving the prefix is never one under it. */
const LEAVING_PATH_RE = /%(?:25)*(?:2f|5c|2e)|\/\.{1,2}(?:;|%(?:25)*3b)/i

/** Is this path (a parsed URL's, `..` resolved) under one of the prefixes? */
export function underPaths(prefixes: readonly string[], path: string): boolean {
  return !LEAVING_PATH_RE.test(path) && prefixes.some(prefix => path.startsWith(prefix))
}

/** Is this path of the site's host one its window may reach (`within`)? */
export const withinSite = (site: Pick<BrowserSiteSetting, 'within'>, path: string): boolean => !site.within || underPaths(site.within, path)

/** Where the site's window starts. */
export const browserStartUrl = (site: Pick<BrowserSiteSetting, 'host' | 'within'>): string => `https://${site.host}${site.within?.[0] ?? '/'}`

function parseSite(input: unknown): { value: BrowserSiteSetting } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'site must be an object' }
  const body = input as Record<string, unknown>
  const host = normalizeBrowserHost(body.host)
  if (!host) return { error: 'site host is invalid' }
  if (!BROWSER_OPERATION_LEVELS.includes(body.level as BrowserOperationLevel)) return { error: 'site level must be read, write or delete' }
  if (!Array.isArray(body.assetHosts)) return { error: 'assetHosts must be an array' }
  if (body.assetHosts.length > BROWSER_OPERATION_LIMITS.assetHosts) return { error: `assetHosts: at most ${BROWSER_OPERATION_LIMITS.assetHosts} entries` }
  const assetHosts: string[] = []
  for (const item of body.assetHosts) {
    const asset = normalizeBrowserHost(item)
    if (!asset) return { error: 'assetHosts: invalid entry' }
    // The operated host is never an asset host: it would read as two rules for one host.
    if (asset === host) return { error: 'assetHosts: the operated host cannot be an asset host' }
    if (!assetHosts.includes(asset)) assetHosts.push(asset)
  }
  if (body.within === undefined) return { value: { host, level: body.level as BrowserOperationLevel, assetHosts } }
  // Never read as "the whole host": a limit that is not one refuses the setting.
  const within: unknown[] = Array.isArray(body.within) ? body.within : []
  if (within.length === 0 || within.length > BROWSER_OPERATION_LIMITS.within) return { error: `within: 1 to ${BROWSER_OPERATION_LIMITS.within} paths` }
  if (!within.every((p): p is string => typeof p === 'string' && p.length <= BROWSER_OPERATION_LIMITS.withinPath && WITHIN_RE.test(p))) return { error: 'within: each is /whole/segments/' }
  if (new Set(within).size !== within.length) return { error: 'within: listed twice' }
  return { value: { host, level: body.level as BrowserOperationLevel, assetHosts, within } }
}

/**
 * The setting as it is stored and sent to the apps: a site with a limit (`within`) stands in a list of its own, which an
 * app or a server from before it does not read. To them the site is not registered; among `sites` they would open its
 * whole host. `parseBrowserOperationSettings` puts the two together again.
 */
export function browserSettingsWire<T extends BrowserOperationSettings>(settings: T): T & { limitedSites?: BrowserSiteSetting[] } {
  const limitedSites = settings.sites.filter(s => s.within)
  return limitedSites.length === 0 ? settings : { ...settings, sites: settings.sites.filter(s => !s.within), limitedSites }
}

/** Validate a stored or submitted setting (every field required; one entry per operated host). */
export function parseBrowserOperationSettings(input: unknown): { value: BrowserOperationSettings } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'settings must be an object' }
  const body = input as Record<string, unknown>
  if (!BROWSER_OPERATION_MODES.includes(body.mode as BrowserOperationMode)) return { error: 'mode must be off or on' }
  if (!Array.isArray(body.sites)) return { error: 'sites must be an array' }
  const limited = body.limitedSites ?? []
  if (!Array.isArray(limited) || limited.some(s => (s as { within?: unknown } | null)?.within === undefined)) return { error: 'limitedSites: each site has its limit (within)' }
  const listed = [...body.sites, ...limited]
  if (listed.length > BROWSER_OPERATION_LIMITS.sites) return { error: `sites: at most ${BROWSER_OPERATION_LIMITS.sites} entries` }
  const sites: BrowserSiteSetting[] = []
  for (const item of listed) {
    const site = parseSite(item)
    if ('error' in site) return site
    if (sites.some(s => s.host === site.value.host)) return { error: 'sites: one entry per host' }
    sites.push(site.value)
  }
  return { value: { mode: body.mode as BrowserOperationMode, sites } }
}

/** May an operation type with this effect run on a site at this level? */
export function levelAllows(level: BrowserOperationLevel, effect: BrowserOperationEffect): boolean {
  const l = BROWSER_OPERATION_LEVELS.indexOf(level)
  const e = BROWSER_OPERATION_LEVELS.indexOf(effect)
  // An unknown effect (a newer declaration) is never allowed; an unknown level (-1) is below every effect.
  return e >= 0 && l >= e
}

/**
 * What one person may do on one registered site (「使える人」, design memo §10 / owner decision D4, agent-browser.md
 * "Who may use a site"): `none` 使わない, `read` 見るだけ, `write` 変えてよい. Generic: a domain and a level, never a
 * site's job. Once the company registers a site every member starts at `read` (an admin may set `none`); `write` is
 * set one person at a time. The company's level for the site is the ceiling.
 */
export type BrowserPersonLevel = 'none' | 'read' | 'write'
export const BROWSER_PERSON_LEVELS: readonly BrowserPersonLevel[] = ['none', 'read', 'write']
/** The level of a member nobody chose one for (owner decision D4: 全員「見るだけ」から). */
export const BROWSER_PERSON_DEFAULT_LEVEL: BrowserPersonLevel = 'read'

export function isBrowserPersonLevel(v: unknown): v is BrowserPersonLevel {
  return typeof v === 'string' && (BROWSER_PERSON_LEVELS as readonly string[]).includes(v)
}

/**
 * May a person at `person` do something with `effect` on a site the company registered at `site`? Both must allow it:
 * `write` (変えてよい) lets the person do whatever the company's level allows, `read` only reads, `none` (and anything
 * unknown) nothing.
 */
export function browserPersonAllows(person: BrowserPersonLevel, site: BrowserOperationLevel, effect: BrowserOperationEffect): boolean {
  if (!levelAllows(site, effect)) return false
  if (person === 'write') return true
  if (person === 'read') return effect === 'read'
  return false
}

/** The level a person has in effect on a site: their own, capped by the company's (shown on the admin's 「使える人」). */
export function effectiveBrowserPersonLevel(person: BrowserPersonLevel, site: BrowserOperationLevel): BrowserPersonLevel {
  if (!isBrowserPersonLevel(person) || person === 'none') return 'none'
  return person === 'write' && levelAllows(site, 'write') ? 'write' : 'read'
}

/** The request facts the browser window's one request hook knows (Electron's `resourceType` names). */
export interface BrowserRequest {
  url: string
  method: string
  resourceType: string
}

export type BrowserRequestRefusal = 'scheme' | 'port' | 'host' | 'outside-limit' | 'asset-use' | 'bad-url'
export type BrowserRequestDecision = { allow: true; use: 'operate' | 'asset' } | { allow: false; reason: BrowserRequestRefusal }

const ASSET_RESOURCE_TYPES = new Set(['script', 'stylesheet', 'font', 'image'])

/**
 * Which parts hosts may load scripts (redesign step ②): present for a site whose parts the company entered — only
 * the hosts the admin marked 「プログラムも読み込む」 —, absent for one whose parts come from a reviewed declaration
 * (every parts host, as before; until step ⑦).
 */
export interface BrowserScriptLimit {
  scriptHosts?: readonly string[]
}
const ASSET_METHODS = new Set(['GET', 'HEAD'])

/**
 * Every request of the browser window of one site passes here (design memo
 * §17-3). HTTPS only (WSS to the operated host), default ports only; the
 * operated host is allowed, under the site's limit (`within`), any method — which writes may go out is decided
 * per operation type by the runner, not by host; an asset host only for GET /
 * HEAD of scripts, styles, fonts and images; anything else is refused,
 * including navigations, frames and fetches to asset hosts.
 */
export function decideBrowserRequest(site: BrowserSiteSetting & BrowserScriptLimit, request: BrowserRequest): BrowserRequestDecision {
  let url: URL
  try { url = new URL(request.url) } catch { return { allow: false, reason: 'bad-url' } }
  if (url.username || url.password) return { allow: false, reason: 'bad-url' }
  const host = normalizeBrowserHost(url.hostname)
  if (url.protocol !== 'https:' && url.protocol !== 'wss:') return { allow: false, reason: 'scheme' }
  if (url.port !== '') return { allow: false, reason: 'port' }
  if (host && host === site.host) return withinSite(site, url.pathname) ? { allow: true, use: 'operate' } : { allow: false, reason: 'outside-limit' }
  if (url.protocol === 'wss:' || !host || !site.assetHosts.includes(host)) return { allow: false, reason: 'host' }
  if (!ASSET_METHODS.has(request.method.toUpperCase()) || !ASSET_RESOURCE_TYPES.has(request.resourceType)) return { allow: false, reason: 'asset-use' }
  // A company-entered parts host loads scripts only when the admin said so (`scriptHosts`, agent-browser.md "A domain's
  // parts and login helpers"); a site without the list (the bundled declaration's, a development build's) as before.
  if (request.resourceType === 'script' && site.scriptHosts && !site.scriptHosts.includes(host)) return { allow: false, reason: 'asset-use' }
  return { allow: true, use: 'asset' }
}

/**
 * Where the browser window keeps the site's login (design memo §18; agent-browser.md "Keeping a login on
 * disk"): on disk only when the member's sandbox is `enforce` (the app's data is then out of the AI's
 * reach) **and** the server says the person may use the site (their own level, `none` = 使わない; an
 * older server that does not say = not known = memory). Otherwise in memory, gone when the app quits.
 * This is the company's half of the rule; the PC's half (the platform runs the sandbox, no AI turn
 * without it has run here, the place is denied to every enclosed turn) is the app's.
 */
export function browserLoginStorage(sandboxMode: AgentSandboxMode, personLevel: BrowserPersonLevel | undefined): 'disk' | 'memory' {
  return sandboxMode === 'enforce' && (personLevel === 'read' || personLevel === 'write') ? 'disk' : 'memory'
}

/**
 * The AI's operation of a site stops with the emergency stop of the whole AI and with a stop of
 * the `web` or `mcp-external` kind (it reaches a service outside, as a connector's read does):
 * the path `browser` of the one judgement (agent-stop.ts). Undefined (never received) stops nothing.
 * One rule for the app's window and runner and the server's plans.
 */
export function browserAiStopped(stop: { all: boolean; tools: readonly string[] } | undefined): boolean {
  return aiStopCovers(stop, 'browser')
}
