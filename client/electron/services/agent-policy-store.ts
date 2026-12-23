/**
 * Per-company cache of the member's AI policy (GET /api/companies/:id/me/agent-policy):
 * the AI sandbox (「AI の囲い」, agent-sandbox.md) and the emergency stop (M2,
 * agent-stop.md). Refreshed at each chat turn with a short budget, every 60 s
 * and when the push channel announces a new version; the server's ETag makes an
 * unchanged answer a 304. A failed refresh keeps the last answer.
 *
 * - Sandbox: memory only (this app run); with no answer at all the sandbox
 *   stays off for that turn (logged).
 * - 「もう一方の AI に聞く」 (`secondOpinion`): memory only; allowed only when the last answer
 *   says `allowed: true` (no answer / an older server = not allowed, `secondOpinionAllowed`).
 * - 「ブラウザ操作」 (`browser`, agent-browser.md): memory only; validated with the shared rules
 *   (absent or invalid = off). Its users also hear `onRefreshFailed`: a refresh that did not
 *   bring a valid answer must not leave a browser window open on an older "on".
 * - Stop: the last stop part received is also kept on disk per account and
 *   company (`<dir>/<user>/<company>.json`, 0600), so a restart while offline
 *   still knows it. Never received (no answer, an older server without `stop`)
 *   = unknown → the app stops nothing in a conversation (owner decision §6 #5).
 * - Confirmed (`confirmedWithin`): in this app run, the server last answered a policy that
 *   carries the stop part (a 200, a 304 for such a policy, or a push event naming its version).
 *   Memory only: a stop read back from disk is never a confirmation. Runs with no person
 *   present (「AI の番」) start only while this is recent (agent-stop.ts, owner decision 2026-11-09).
 *
 * Every request says the app follows the stop (X-ACB-Agent-Stop), which is how
 * the admin counts the apps that do not.
 *
 * Whose (electron/account-scope.ts, security review 2026-12-13 item 14): a request is pinned to the sign-in it
 * started under (its cookies); an answer that arrives after a sign-out or another sign-in changes nothing kept and
 * tells no listener, and a refresh joins only a request of the same sign-in.
 */
import { appLog } from '../app-log'
import fs from 'node:fs'
import path from 'node:path'
import { parseAgentSandboxSettings } from '../../../shared/core/agent-sandbox'
import { isBrowserPersonLevel, parseBrowserOperationSettings } from '../../../shared/core/browser-operation'
import { validBrowserSignIns } from '../../../shared/core/browser-sign-ins'
import { validBrowserSiteParts } from '../../../shared/core/browser-site-parts'
import type { AgentBrowserPolicy } from '../../../shared/types/agent-browser'
import type { AgentPolicy, AgentSandboxPolicy, BrowserSiteLevel } from '../../../shared/types/agent-sandbox'
import type { SecondOpinionPolicy } from '../../../shared/types/second-opinion'
import { AGENT_STOP_SUPPORT_HEADER, parseAgentStopPolicy, type AgentStopPolicy } from '../../shared/agent-stop'
import { parseDistributedPlugins } from '../../shared/plugin-packages'
import { accountKey, pinAccount, stillCurrent, type AccountSource } from '../account-scope'

export interface AgentPolicyStoreDeps {
  baseUrl: () => string
  cookies: () => string[]
  fetch?: typeof fetch
  log?: Pick<Console, 'warn'>
  /** The signed-in account (session.ts); the stop is kept on disk only under a known account. */
  userId?: () => string | null
  /** The sign-in's generation (session.ts): an answer to a request of an earlier sign-in is kept for nobody. */
  generation?: () => number
  /** Where the last stop received is kept (<userData>/agent-policy). */
  dir?: () => string
  /**
   * A monotonic clock in ms (tests); default performance.now. Not the wall clock: a clock set
   * back must not make an old confirmation look recent.
   */
  now?: () => number
  /** A policy request that has not answered by then is given up (default 15 s): a hung one never holds the confirmation. */
  fetchTimeoutMs?: number
}

export interface AgentPolicyStore {
  get(companyId: string): AgentPolicy | undefined
  /** Fetch now (deduplicated per company); resolves to the cached value, waiting at most `timeoutMs`. */
  refresh(companyId: string, options?: { timeoutMs?: number }): Promise<AgentPolicy | undefined>
  /** The last stop received for this company (memory, else disk); undefined = never received. */
  stop(companyId: string): AgentStopPolicy | undefined
  /** Companies whose last received stop stops the whole AI. */
  stoppedCompanies(): string[]
  /** Called when a company's received stop changes (not for one loaded from disk). */
  onStopChange(listener: (companyId: string, stop: AgentStopPolicy | undefined) => void): void
  /**
   * Called with the policy each time the server answered (a new one or 304
   * for the cached one), e.g. to keep the plugin packages it lists (plan C2).
   */
  onPolicy(listener: (companyId: string, policy: AgentPolicy) => void): void
  /**
   * Called when a refresh ended without a valid answer (no server, an error status, an answer
   * that does not validate, no answer at all). The cached policy is still served to the others.
   * `refused`: the server answered 401 / 403 / 404 — this account may not have this company's
   * policy (signed out there, removed from the company); a kept browser login goes then
   * (agent-browser.md "Keeping a login on disk"). Offline, a 5xx or an unreadable answer is not that.
   */
  onRefreshFailed(listener: (companyId: string, detail: { refused: boolean }) => void): void
  /**
   * The server answered this company's policy with its stop part in this app run, for this
   * account, at most `ms` ago (a stop restored from disk never counts; a clock that went back
   * counts as not confirmed).
   */
  confirmedWithin(companyId: string, ms: number): boolean
  /**
   * The push channel named this version: when it is the policy already held (received in this
   * run), the server has just said it is unchanged — confirmed now. True = nothing to fetch.
   */
  confirmVersion(companyId: string, version: string): boolean
  /** Sign-out: forget the memory copy (the files stay, per account). */
  clear(): void
}

/** The answer's `data`, validated (the sandbox part re-checked with the shared rules). */
export function parseAgentPolicy(data: unknown): AgentPolicy | undefined {
  if (!data || typeof data !== 'object') return undefined
  const value = data as { version?: unknown; sandbox?: unknown; stop?: unknown }
  if (typeof value.version !== 'string' || !value.version) return undefined
  const sandbox = parseAgentSandboxSettings(value.sandbox)
  if ('error' in sandbox) return undefined
  const source = (value.sandbox as { source?: unknown }).source === 'member' ? 'member' : 'company'
  const policy: AgentSandboxPolicy = { ...sandbox.value, source }
  const stop = parseAgentStopPolicy(value.stop)
  // Plugin packages (plan C2): absent or unreadable = the app keeps what it has.
  const plugins = parseDistributedPlugins((value as { plugins?: unknown }).plugins)
  // 「もう一方の AI に聞く」: only an explicit `allowed: true` is kept; anything else = not allowed.
  const secondOpinion = parseSecondOpinionPolicy((value as { secondOpinion?: unknown }).secondOpinion)
  // 「ブラウザ操作」: absent (an older server) or not valid = left out, which the app reads as off.
  const browser = parseBrowserPolicy((value as { browser?: unknown }).browser)
  // A registered domain's 「詳しい設定」 (agent-browser.md "A domain's parts and login helpers"): only with a valid
  // `browser` part, each re-checked against its registered domains (one not valid is left out, never the policy).
  const browserParts = browser ? validBrowserSiteParts((value as { browserParts?: unknown }).browserParts, browser.sites.map(s => s.host)).valid : []
  // A registered domain's sign-in providers (「ログインの時に移る先」): likewise only with a valid `browser` part, each
  // re-checked against its registered domains and that domain's parts (one not valid is left out, never the policy).
  const partsOf = (host: string) => { const p = browserParts.find(x => x.host === host); return p ? [...p.assetHosts, ...p.loginHelpers.map(h => h.host)] : [] }
  const browserSignIns = browser ? validBrowserSignIns((value as { browserSignIns?: unknown }).browserSignIns, browser.sites.map(s => s.host), partsOf).valid : []
  // The member's own level per registered domain (agent-browser.md "Keeping a login on disk"): only with a valid
  // `browser` part, only for its sites, once each, a known level; anything else is left out (= memory only).
  const browserLevels = browser ? parseBrowserLevels((value as { browserLevels?: unknown }).browserLevels, browser.sites.map(s => s.host)) : []
  // Plugin trust's marker (plugin-trust.md "P2"): a short hex digest only; anything else is left out.
  const rawTrust = (value as { pluginTrust?: unknown }).pluginTrust
  const pluginTrust = typeof rawTrust === 'string' && /^[0-9a-f]{1,64}$/.test(rawTrust) ? rawTrust : undefined
  return { version: value.version, sandbox: policy, ...(stop ? { stop } : {}), ...(plugins ? { plugins } : {}), ...(secondOpinion ? { secondOpinion } : {}), ...(browser ? { browser } : {}), ...(browserParts.length > 0 ? { browserParts } : {}), ...(browserSignIns.length > 0 ? { browserSignIns } : {}), ...(browserLevels.length > 0 ? { browserLevels } : {}), ...(pluginTrust ? { pluginTrust } : {}) }
}

/** The policy's `browserLevels`: entries for the listed sites only, with a known level; a site named twice = none. */
export function parseBrowserLevels(value: unknown, hosts: readonly string[]): BrowserSiteLevel[] {
  if (!Array.isArray(value)) return []
  const out: BrowserSiteLevel[] = []
  for (const entry of value) {
    const e = entry as { host?: unknown; level?: unknown } | null
    if (!e || typeof e !== 'object' || Object.keys(e).some(k => k !== 'host' && k !== 'level')) continue
    if (typeof e.host !== 'string' || !hosts.includes(e.host) || !isBrowserPersonLevel(e.level)) continue
    // A site named twice: the answer cannot be read as one level per site, so none counts (memory only).
    if (out.some(o => o.host === e.host)) return []
    out.push({ host: e.host, level: e.level })
  }
  return out
}

/** The policy's `browser` part checked with the shared rules, or undefined (= off). */
export function parseBrowserPolicy(value: unknown): AgentBrowserPolicy | undefined {
  const parsed = parseBrowserOperationSettings(value)
  if ('error' in parsed) return undefined
  return { ...parsed.value, source: (value as { source?: unknown }).source === 'member' ? 'member' : 'company' }
}

/** The policy's `secondOpinion` part, or undefined when absent or not a boolean (= not allowed). */
export function parseSecondOpinionPolicy(value: unknown): SecondOpinionPolicy | undefined {
  const allowed = (value as { allowed?: unknown } | null | undefined)?.allowed
  return typeof allowed === 'boolean' ? { allowed } : undefined
}

/**
 * 「もう一方の AI に聞く」 is allowed for this company only when the policy, as last received,
 * says so. No policy (offline, never answered), an older server without the field, or anything
 * unreadable = not allowed (owner decision 2026-11-02: a company may be contracted with one AI
 * vendor only, so in doubt nothing is sent to the other).
 */
export function secondOpinionAllowed(policy: AgentPolicy | undefined): boolean {
  return policy?.secondOpinion?.allowed === true
}

const sameStop = (a: AgentStopPolicy | undefined, b: AgentStopPolicy | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export function createAgentPolicyStore(deps: AgentPolicyStoreDeps): AgentPolicyStore {
  const cache = new Map<string, AgentPolicy>()
  const inflight = new Map<string, Promise<AgentPolicy | undefined>>()
  /** `${user}\0${company}` → the last stop received (undefined: an answer without one). */
  const stops = new Map<string, AgentStopPolicy | undefined>()
  const log = deps.log ?? appLog
  const doFetch = deps.fetch ?? fetch
  const listeners: Array<(companyId: string, stop: AgentStopPolicy | undefined) => void> = []
  const policyListeners: Array<(companyId: string, policy: AgentPolicy) => void> = []
  const failedListeners: Array<(companyId: string, detail: { refused: boolean }) => void> = []
  const failed = (companyId: string, refused = false) => {
    for (const listener of failedListeners) {
      try { listener(companyId, { refused }) } catch (error) {
        log.warn(`[agent-policy] ${companyId}: a failure listener failed (${error instanceof Error ? error.message : 'unknown'})`)
      }
    }
  }
  const answered = (companyId: string, policy: AgentPolicy) => {
    for (const listener of policyListeners) {
      try { listener(companyId, policy) } catch (error) {
        log.warn(`[agent-policy] ${companyId}: a policy listener failed (${error instanceof Error ? error.message : 'unknown'})`)
      }
    }
  }
  /** Accounts whose kept stops were read from disk this run. */
  const scanned = new Set<string>()

  const user = () => deps.userId?.() ?? null
  const keyOf = (companyId: string) => `${user() ?? ''}\0${companyId}`
  const now = deps.now ?? (() => performance.now())
  /** `${user}\0${company}` → when the server last answered with the stop part (this run only). */
  const confirmed = new Map<string, number>()
  const confirm = (companyId: string, policy: AgentPolicy | undefined) => {
    if (policy?.stop) confirmed.set(keyOf(companyId), now())
  }
  const fileOf = (companyId: string): string | undefined => {
    const id = user()
    const dir = deps.dir?.()
    if (!id || !dir) return undefined
    return path.join(dir, encodeURIComponent(id), `${encodeURIComponent(companyId)}.json`)
  }
  const readDisk = (companyId: string): AgentStopPolicy | undefined => {
    const file = fileOf(companyId)
    if (!file) return undefined
    try { return parseAgentStopPolicy((JSON.parse(fs.readFileSync(file, 'utf8')) as { stop?: unknown }).stop) } catch { return undefined }
  }
  const writeDisk = (companyId: string, stop: AgentStopPolicy | undefined) => {
    const file = fileOf(companyId)
    if (!file) return
    try {
      if (!stop) { fs.rmSync(file, { force: true }); return }
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify({ stop, at: new Date().toISOString() }), { mode: 0o600 })
      fs.renameSync(tmp, file)
    } catch (error) {
      log.warn(`[agent-policy] ${companyId}: the stop could not be kept on disk (${error instanceof Error ? error.message : 'unknown'})`)
    }
  }
  const stopOf = (companyId: string): AgentStopPolicy | undefined => {
    const key = keyOf(companyId)
    if (stops.has(key)) return stops.get(key)
    const loaded = readDisk(companyId)
    stops.set(key, loaded)
    return loaded
  }
  const receivedStop = (companyId: string, stop: AgentStopPolicy | undefined) => {
    const before = stopOf(companyId)
    stops.set(keyOf(companyId), stop)
    if (sameStop(before, stop)) return
    writeDisk(companyId, stop)
    for (const listener of listeners) {
      try { listener(companyId, stop) } catch (error) {
        log.warn(`[agent-policy] ${companyId}: applying the stop failed (${error instanceof Error ? error.message : 'unknown'})`)
      }
    }
  }

  const source: AccountSource = { serverUrl: deps.baseUrl, cookies: deps.cookies, userId: deps.userId, generation: deps.generation }

  async function load(companyId: string): Promise<AgentPolicy | undefined> {
    const pin = pinAccount(source)
    const base = deps.baseUrl()
    const cached = cache.get(companyId)
    if (!base) { failed(companyId); return cached }
    // Another sign-in meanwhile: the answer is nobody's now (nothing kept, nobody told).
    const over = () => !stillCurrent(source, pin)
    const keep = cached ? 'keeping the last policy' : 'unknown, the AI sandbox stays off this turn'
    try {
      const headers: Record<string, string> = { Cookie: pin.cookies.join('; '), [AGENT_STOP_SUPPORT_HEADER]: '1' }
      if (cached) headers['If-None-Match'] = `"${cached.version}"`
      const res = await doFetch(`${base}/api/companies/${encodeURIComponent(companyId)}/me/agent-policy`, {
        headers, redirect: 'error', signal: AbortSignal.timeout(deps.fetchTimeoutMs ?? 15_000),
      })
      if (over()) return undefined
      if (res.status === 304) {
        confirm(companyId, cached)
        if (cached) answered(companyId, cached)
        else failed(companyId)
        return cached
      }
      if (!res.ok) {
        // 404 from an older server that has no policy yet: the same as "off".
        log.warn(`[agent-policy] ${companyId}: HTTP ${res.status}; ${keep}`)
        failed(companyId, res.status === 401 || res.status === 403 || res.status === 404)
        return cached
      }
      const data = (await res.json() as { data?: unknown })?.data
      if (over()) return undefined
      const policy = parseAgentPolicy(data)
      if (!policy) {
        log.warn(`[agent-policy] ${companyId}: unexpected response; ${keep}`)
        // The stop part on its own still counts: a stop must not wait for a sandbox setting this app cannot read.
        const stop = parseAgentStopPolicy((data as { stop?: unknown } | undefined)?.stop)
        if (stop) {
          receivedStop(companyId, stop)
          confirmed.set(keyOf(companyId), now())
        }
        failed(companyId)
        return cached
      }
      cache.set(companyId, policy)
      receivedStop(companyId, policy.stop)
      confirm(companyId, policy)
      answered(companyId, policy)
      return policy
    } catch (error) {
      if (over()) return undefined
      log.warn(`[agent-policy] ${companyId}: ${error instanceof Error ? error.message : 'request failed'}; ${keep}`)
      failed(companyId)
      return cached
    }
  }

  return {
    get: companyId => cache.get(companyId),
    refresh(companyId, options) {
      const key = `${accountKey(pinAccount(source))}\0${companyId}`
      let pending = inflight.get(key)
      if (!pending) {
        pending = load(companyId).finally(() => inflight.delete(key))
        inflight.set(key, pending)
      }
      const timeoutMs = options?.timeoutMs
      if (!timeoutMs) return pending
      let timer: ReturnType<typeof setTimeout> | undefined
      return Promise.race([
        pending,
        new Promise<AgentPolicy | undefined>(resolve => { timer = setTimeout(() => resolve(cache.get(companyId)), timeoutMs) }),
      ]).finally(() => clearTimeout(timer))
    },
    stop: stopOf,
    stoppedCompanies() {
      // Stops kept from an earlier run count before any company was asked about.
      const id = user()
      const dir = deps.dir?.()
      if (id && dir && !scanned.has(id)) {
        scanned.add(id)
        try {
          for (const name of fs.readdirSync(path.join(dir, encodeURIComponent(id)))) {
            if (!name.endsWith('.json')) continue
            try { stopOf(decodeURIComponent(name.slice(0, -'.json'.length))) } catch { /* unreadable name */ }
          }
        } catch { /* nothing kept */ }
      }
      const prefix = `${user() ?? ''}\0`
      return [...stops].filter(([key, stop]) => key.startsWith(prefix) && stop?.all).map(([key]) => key.slice(prefix.length))
    },
    onStopChange(listener) { listeners.push(listener) },
    onPolicy(listener) { policyListeners.push(listener) },
    onRefreshFailed(listener) { failedListeners.push(listener) },
    confirmedWithin(companyId, ms) {
      const at = confirmed.get(keyOf(companyId))
      if (at === undefined) return false
      const age = now() - at
      return age >= 0 && age <= ms
    },
    confirmVersion(companyId, version) {
      const cached = cache.get(companyId)
      if (cached?.version !== version) return false
      confirm(companyId, cached)
      return true
    },
    clear() { cache.clear(); stops.clear(); scanned.clear(); confirmed.clear() },
  }
}
