/**
 * A registered domain's sign-in providers (「ログインの時に移る先（会社のアカウントの画面）」, in a domain's
 * 「詳しい設定」): the company account screens (an identity provider's login) the site's
 * login moves the window to. While a person operates the window, its main page may move there, under the paths
 * written here, and come back; while the AI operates it, never (the window's rule, client/shared/browser-operation.ts).
 *
 * Kept apart from the parts settings (`BrowserSiteParts`, browser-site-parts.ts) on purpose: released apps validate
 * that shape strictly and drop a whole setting with a key they do not know, so this is a list of its own
 * (`browserSignIns` in the policy) that they ignore.
 *
 * One copy of the rule, for the server (saving, the policy), the admin console (the form) and the app (what it takes
 * from the policy): every host in its very spelling (`normalizeBrowserHost`, no `*.`), never a host the company
 * registered as a domain it operates, never a parts host or login helper of the same domain (one host, one rule),
 * never twice; each path `/` (the whole host: a provider's host serves its login only) or `/whole/segments/`.
 * Knows no provider.
 */
import { normalizeBrowserHost } from './browser-operation'
import { BROWSER_LOGIN_HELPER_PATH_RE } from './plugin-browser-declaration'

export interface BrowserSignInProvider {
  /** Exact host (`normalizeBrowserHost`, its very spelling); https on the default port only. */
  host: string
  /** Path prefixes the login uses there: `/` (the whole host) or `/whole/segments/`, at least one. */
  pathPrefixes: string[]
}

export interface BrowserSignIns {
  /** The registered domain these belong to (one of the company's operated hosts). */
  host: string
  providers: BrowserSignInProvider[]
}

export const BROWSER_SIGN_IN_LIMITS = {
  providers: 4,
  pathPrefixes: 4,
  pathPrefix: 120,
} as const

/**
 * Why a setting is refused (the admin's words are keyed by it; `at` names the host or path concerned):
 * - `shape`: not the shape (unknown or missing keys, wrong types, a provider without a path)
 * - `not-registered`: `host` is not a domain the company registered
 * - `bad-host`: a host not in its exact spelling (`*.`, an IP, localhost, a scheme, upper case…)
 * - `operated`: a domain the company registered, written as a provider
 * - `twice`: the same host twice, the same path twice, or a host that is also a parts host / login helper
 * - `too-many`: more than the limits
 * - `bad-path`: a path that is neither `/` nor `/whole/segments/`
 */
export type BrowserSignInsProblem = 'shape' | 'not-registered' | 'bad-host' | 'operated' | 'twice' | 'too-many' | 'bad-path'

export type BrowserSignInsResult =
  | { value: BrowserSignIns }
  | { error: string; problem: BrowserSignInsProblem; at?: string }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every(k => k in v)
const exactHost = (v: unknown): string | undefined => {
  const host = normalizeBrowserHost(v)
  return host !== undefined && host === v ? host : undefined
}

/** A provider's path prefix: `/` or `/seg/…/` of plain segments (no `.` / `..`, `//`, `%`, `?`, `#`). */
export function browserSignInPathOk(prefix: unknown): prefix is string {
  return typeof prefix === 'string' && prefix.length <= BROWSER_SIGN_IN_LIMITS.pathPrefix && (prefix === '/' || BROWSER_LOGIN_HELPER_PATH_RE.test(prefix))
}

/**
 * Validate one domain's sign-in providers against the company's registered (operated) hosts and the hosts the same
 * domain already uses for something else (`taken`: its parts hosts and login helpers, as they apply). Strict: every
 * key required, nothing else; every host exact; nothing twice.
 */
export function parseBrowserSignIns(input: unknown, operatedHosts: readonly string[], taken: readonly string[] = []): BrowserSignInsResult {
  const refuse = (problem: BrowserSignInsProblem, error: string, at?: string): BrowserSignInsResult => ({ error, problem, ...(at !== undefined ? { at } : {}) })
  if (!isObject(input) || !onlyKeys(input, ['host', 'providers'])) return refuse('shape', 'sign-ins must be { host, providers }')
  const host = exactHost(input.host)
  if (!host || !operatedHosts.includes(host)) return refuse('not-registered', 'host must be a registered site')
  if (!Array.isArray(input.providers)) return refuse('shape', 'providers must be an array')
  if (input.providers.length > BROWSER_SIGN_IN_LIMITS.providers) return refuse('too-many', `providers: at most ${BROWSER_SIGN_IN_LIMITS.providers} entries`)
  const providers: BrowserSignInProvider[] = []
  for (const item of input.providers) {
    if (!isObject(item) || !onlyKeys(item, ['host', 'pathPrefixes']) || !Array.isArray(item.pathPrefixes)) {
      return refuse('shape', 'providers: each is { host, pathPrefixes }')
    }
    const provider = exactHost(item.host)
    if (!provider) return refuse('bad-host', 'providers: invalid host', typeof item.host === 'string' ? item.host : undefined)
    // A domain the company operates is never a sign-in page: it has its own rule (the site's).
    if (operatedHosts.includes(provider)) return refuse('operated', 'providers: a registered site cannot be a sign-in provider', provider)
    if (taken.includes(provider) || providers.some(p => p.host === provider)) return refuse('twice', 'providers: one rule per host', provider)
    if (item.pathPrefixes.length === 0) return refuse('shape', 'providers: at least one path', provider)
    if (item.pathPrefixes.length > BROWSER_SIGN_IN_LIMITS.pathPrefixes) return refuse('too-many', `pathPrefixes: at most ${BROWSER_SIGN_IN_LIMITS.pathPrefixes} entries`, provider)
    const pathPrefixes: string[] = []
    for (const prefix of item.pathPrefixes) {
      if (!browserSignInPathOk(prefix)) return refuse('bad-path', 'pathPrefixes: each is / or /whole/segments/', provider)
      if (pathPrefixes.includes(prefix)) return refuse('twice', 'pathPrefixes: listed twice', provider)
      pathPrefixes.push(prefix)
    }
    providers.push({ host: provider, pathPrefixes })
  }
  return { value: { host, providers } }
}

/**
 * The sign-in providers of a list, each re-checked now: the valid ones, one per registered host, in the given order.
 * A provider whose host is now registered as a domain or used by the domain for something else (`takenOf`) is taken
 * out (counted in `narrowed`), the rest of its entry kept; an entry that does not read is dropped (`dropped`).
 */
export function validBrowserSignIns(
  list: unknown,
  operatedHosts: readonly string[],
  takenOf: (host: string) => readonly string[] = () => [],
): { valid: BrowserSignIns[]; dropped: number; narrowed: number } {
  if (!Array.isArray(list)) return { valid: [], dropped: 0, narrowed: 0 }
  const valid: BrowserSignIns[] = []
  let dropped = 0
  let narrowed = 0
  for (const item of list) {
    let entry: unknown = item
    if (isObject(item) && Array.isArray(item.providers) && typeof item.host === 'string') {
      const taken = takenOf(item.host)
      const kept = item.providers.filter(p => {
        const h = isObject(p) ? p.host : undefined
        return !(typeof h === 'string' && (operatedHosts.includes(h) || taken.includes(h)))
      })
      if (kept.length !== item.providers.length) { narrowed += 1; entry = { ...item, providers: kept } }
      const parsed = parseBrowserSignIns(entry, operatedHosts, taken)
      if ('error' in parsed || valid.some(v => v.host === parsed.value.host)) dropped += 1
      else if (parsed.value.providers.length > 0) valid.push(parsed.value)
      continue
    }
    dropped += 1
  }
  return { valid, dropped, narrowed }
}
