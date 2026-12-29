/**
 * The browser-operation setting (「ブラウザ操作」, .claude/rules/agent-browser.md): whether the
 * chat AI may operate sites at all, which sites (one operated host, the hosts its pages load
 * parts from, a level), plus per-member mode overrides (try it with one person first).
 * Validation is shared/core/browser-operation.ts.
 *
 * - The setting and the overrides: owner/admin only; every change is recorded.
 * - The caller's own policy (`/me/agent-policy`): any member; the override replaces only
 *   the mode, and only one set while the person is a member this time — an override from
 *   before they left the company never comes back with them.
 * - A registered domain's 「詳しい設定」 (redesign step ②: its parts hosts and login helpers,
 *   shared/core/browser-site-parts.ts): owner/admin only, recorded; stored beside the setting (never
 *   inside it: released apps validate its shape) and re-checked against the registered domains on
 *   every read, so a domain registered later can never be another domain's part.
 * - A registered domain's sign-in providers (「ログインの時に移る先」, shared/core/browser-sign-ins.ts): owner/admin
 *   only, recorded; stored beside the parts (never inside them: released apps validate that shape, and a save of the
 *   parts must not erase them), re-checked on every read against the registered domains and the domain's parts.
 */
import {
  BROWSER_OPERATION_LEVELS,
  BROWSER_OPERATION_MODES,
  DEFAULT_BROWSER_OPERATION_SETTINGS,
  levelAllows,
  normalizeBrowserHost,
  browserSettingsWire, parseBrowserOperationSettings,
  type BrowserOperationLevel,
  type BrowserOperationMode,
  type BrowserOperationSettings,
} from '../../shared/core/browser-operation'
import { parseBrowserSignIns, validBrowserSignIns, type BrowserSignIns } from '../../shared/core/browser-sign-ins'
import { parseBrowserSiteParts, validBrowserSiteParts, type BrowserSiteParts } from '../../shared/core/browser-site-parts'
import type { AgentBrowserChange, AgentBrowserPolicy, AgentBrowserView } from '../../shared/types/agent-browser'
import type { AccountDirectory } from '../ports/accounts'
import type { AgentBrowserRepository, StoredAgentBrowserOverride } from '../ports/agent-browser'
import type { Clock, IdGenerator } from '../ports/clock'
import type { MembershipRepository } from '../ports/memberships'
import type { Transactions } from '../ports/transactions'
import { requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { logId, safeLog, type SafeLog } from '../lib/error-log'
import { sha256Hex } from '../lib/content-hash'
import { createBrowserBlockedHostService, type BrowserBlockedHostDeps } from './browser-blocked-hosts'
import { createBrowserReadSendService, type BrowserReadSendDeps } from './browser-read-sends'

export const AGENT_BROWSER_FORBIDDEN = 'Only owners and admins can manage browser operation'
const HISTORY_LIMIT = 20

export interface AgentBrowserDeps {
  agentBrowser: AgentBrowserRepository
  memberships: MembershipRepository
  accounts: AccountDirectory
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  /**
   * In the save's transaction: the hosts on which writing is no longer allowed (removed, or lowered to 見るだけ), so the
   * people's 変えてよい there is cleared and never silently comes back when the site is raised or registered again
   * (agent-browser.md "Who may use a site").
   */
  writeNoLongerAllowed?: (companyId: string, hosts: string[]) => void
  /**
   * 「外部の読み込み先」 the members' windows refused (browser-blocked-hosts.ts): what they wait for is a place in a
   * domain's 「詳しい設定」, so they are built here, on this setting's own reads and save.
   */
  blockedHosts: Pick<BrowserBlockedHostDeps, 'repo' | 'companyData' | 'mayUse' | 'noticesChanged'>
  /** The sends members showed for reading (browser-read-sends.ts): forgotten with their site, so built here too. */
  readSends: Pick<BrowserReadSendDeps, 'repo' | 'mayUse' | 'memberOf' | 'devices'>
  log?: Pick<SafeLog, 'warn'>
}

export interface NewSiteProblem { code: 'AGENT_BROWSER_SITE_HAS_OLD_SETTING' | 'AGENT_BROWSER_SITE_LENT'; words: string }
const NEW_SITE_PROBLEMS: Readonly<Record<'old' | 'lent', NewSiteProblem>> = {
  old: { code: 'AGENT_BROWSER_SITE_HAS_OLD_SETTING', words: '前に登録した時の「詳しい設定」が残っているサイトです。ブラウザ操作の設定で確かめてから登録してください' },
  lent: { code: 'AGENT_BROWSER_SITE_LENT', words: 'ほかのサイトの「詳しい設定」で使っているサイトです。そちらの設定で決めてください' },
}

/** The hosts of `before` on which `after` no longer allows writing (removed, or lowered below 変えてよい). */
export function hostsNoLongerWritable(before: BrowserOperationSettings, after: BrowserOperationSettings): string[] {
  return before.sites.filter(s => {
    const now = after.sites.find(a => a.host === s.host)
    return !now || !levelAllows(now.level, 'write')
  }).map(s => s.host)
}

/** `{ host, useAppDefault: true }`: remove a domain's 「詳しい設定」 (back to what the app carries). */
function isAppDefault(body: unknown): body is { host: string; useAppDefault: true } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const keys = Object.keys(body)
  const b = body as { host?: unknown; useAppDefault?: unknown }
  return keys.length === 2 && b.useAppDefault === true && typeof b.host === 'string'
}

const defaults = (): BrowserOperationSettings => ({ ...DEFAULT_BROWSER_OPERATION_SETTINGS, sites: [] })

const isMode = (value: unknown): value is BrowserOperationMode => (BROWSER_OPERATION_MODES as readonly unknown[]).includes(value)

export function createAgentBrowserService(deps: AgentBrowserDeps) {
  const { agentBrowser, memberships, accounts, clock, ids } = deps
  const log = deps.log ?? safeLog

  /** The stored setting, re-validated (a row that no longer validates falls back to the defaults). */
  function settingsOf(companyId: string): { settings: BrowserOperationSettings; updatedAt: string | null; updatedBy: string | null } {
    const stored = agentBrowser.get(companyId)
    if (!stored) return { settings: defaults(), updatedAt: null, updatedBy: null }
    let parsed: unknown
    try { parsed = JSON.parse(stored.settings) } catch { parsed = null }
    const result = parseBrowserOperationSettings(parsed)
    if ('error' in result) {
      log.warn('agent-browser', 'stored setting is invalid; using the defaults', { company: logId(companyId) })
      return { settings: defaults(), updatedAt: stored.updatedAt, updatedBy: stored.updatedBy }
    }
    return { settings: result.value, updatedAt: stored.updatedAt, updatedBy: stored.updatedBy }
  }

  /**
   * Whether an override still applies: its mode is known and it was set while the person is a
   * member this time (memberships' created_at; a member who left and came back starts over).
   */
  function applies(override: StoredAgentBrowserOverride, joinedAt: string | null | undefined): boolean {
    return isMode(override.mode) && typeof joinedAt === 'string' && override.updatedAt >= joinedAt
  }

  /**
   * The company's 「詳しい設定」 of its registered domains, each valid against the registered hosts now. A host
   * registered as a domain since a setting lent it is taken out of that setting (logged), the rest kept — even
   * when nothing is left, so the domain then uses nothing rather than the app's fallback and the admin sees what
   * applies. A removed domain's row is not handed out; a row that does not read is left out, logged.
   */
  function sitePartsOf(companyId: string, settings: BrowserOperationSettings): BrowserSiteParts[] {
    const operated = settings.sites.map(s => s.host)
    let narrowed = 0
    const rows = agentBrowser.siteParts(companyId).filter(r => operated.includes(r.host)).map(r => {
      let raw: unknown
      try { raw = JSON.parse(r.parts) } catch { return null }
      if (!raw || typeof raw !== 'object') return raw
      const row = raw as { assetHosts?: unknown; scriptHosts?: unknown; loginHelpers?: unknown }
      const lent = (h: unknown) => typeof h === 'string' && operated.includes(h)
      if (!Array.isArray(row.assetHosts) || !Array.isArray(row.scriptHosts) || !Array.isArray(row.loginHelpers)) return raw
      const assetHosts = row.assetHosts.filter(h => !lent(h))
      const scriptHosts = row.scriptHosts.filter(h => !lent(h))
      const loginHelpers = row.loginHelpers.filter(h => !lent((h as { host?: unknown } | null)?.host))
      if (assetHosts.length !== row.assetHosts.length || loginHelpers.length !== row.loginHelpers.length) narrowed += 1
      return { ...row, assetHosts, scriptHosts, loginHelpers }
    })
    if (narrowed > 0) log.warn('agent-browser', 'domain settings named a host now registered as a domain; taken out', { count: narrowed, company: logId(companyId) })
    const { valid, dropped } = validBrowserSiteParts(rows, operated)
    if (dropped > 0) log.warn('agent-browser', 'stored domain settings no longer valid; left out', { count: dropped, company: logId(companyId) })
    return valid
  }

  /** The hosts a domain already uses for something else (its parts hosts and login helpers): never a sign-in page. */
  const takenBy = (parts: readonly BrowserSiteParts[]) => (host: string): string[] => {
    const own = parts.find(p => p.host === host)
    return own ? [...own.assetHosts, ...own.loginHelpers.map(h => h.host)] : []
  }

  /**
   * The company's sign-in providers of its registered domains, each valid now. A provider whose host was registered as
   * a domain since, or is now one of the domain's parts hosts or login helpers, is taken out (logged), the rest kept; a
   * row that does not read is left out, logged. A removed domain's row is not handed out.
   */
  function signInsOf(companyId: string, settings: BrowserOperationSettings, parts: readonly BrowserSiteParts[]): BrowserSignIns[] {
    const operated = settings.sites.map(s => s.host)
    const rows = agentBrowser.signIns(companyId).filter(r => operated.includes(r.host)).map(r => {
      try { return JSON.parse(r.providers) as unknown } catch { return null }
    })
    const { valid, dropped, narrowed } = validBrowserSignIns(rows, operated, takenBy(parts))
    if (narrowed > 0) log.warn('agent-browser', 'sign-in providers named a host now used otherwise; taken out', { count: narrowed, company: logId(companyId) })
    if (dropped > 0) log.warn('agent-browser', 'stored sign-in providers no longer valid; left out', { count: dropped, company: logId(companyId) })
    return valid
  }

  /**
   * After the registered domains or a domain's parts changed: a stored provider now taken out (a registered domain, a
   * parts host or login helper) is removed from storage, recorded, so it never comes back on its own when that changes
   * again. A removed domain's rows are left as they are (like its parts).
   */
  function pruneSignIns(companyId: string, by: string) {
    const { settings } = settingsOf(companyId)
    const parts = sitePartsOf(companyId, settings)
    const applies = signInsOf(companyId, settings, parts)
    const operated = settings.sites.map(s => s.host)
    for (const row of agentBrowser.signIns(companyId).filter(r => operated.includes(r.host))) {
      const now = applies.find(s => s.host === row.host) ?? null
      if (row.providers === (now ? JSON.stringify(now) : null)) continue
      let before: unknown = null
      try { before = JSON.parse(row.providers) } catch { before = null }
      const at = clock.now()
      agentBrowser.saveSignIns(
        companyId, row.host,
        now ? { host: now.host, providers: JSON.stringify(now), updatedAt: at, updatedBy: by } : null,
        { id: ids.newId(), changedAt: at, changedBy: by, change: JSON.stringify({ target: 'sign-ins', host: row.host, before, after: now }) },
      )
    }
  }

  /** Every host a stored 「詳しい設定」 names (parts, scripts, login helpers); a row that does not read names none. */
  function partsHostsOf(parts: string): string[] {
    let raw: unknown
    try { raw = JSON.parse(parts) } catch { return [] }
    if (!raw || typeof raw !== 'object') return []
    const row = raw as { assetHosts?: unknown; scriptHosts?: unknown; loginHelpers?: unknown }
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((h): h is string => typeof h === 'string') : [])
    const helpers = Array.isArray(row.loginHelpers) ? row.loginHelpers.map(h => (h as { host?: unknown } | null)?.host) : []
    return [...strs(row.assetHosts), ...strs(row.scriptHosts), ...strs(helpers)]
  }

  /**
   * What registering `host` would bring back or take away unseen in the 「詳しい設定」 and the parts hosts: a row of its own from
   * when it was registered before, or being named by a site registered now (a removed site's row is kept, unused:
   * `sitePartsOf`). Null: neither.
   */
  function partsProblem(companyId: string, settings: BrowserOperationSettings, host: string): NewSiteProblem | null {
    const stored = agentBrowser.siteParts(companyId)
    if (stored.some(r => r.host === host)) return NEW_SITE_PROBLEMS.old
    const registered = new Set(settings.sites.map(s => s.host))
    const named = [...stored.filter(r => registered.has(r.host)).flatMap(r => partsHostsOf(r.parts)), ...settings.sites.flatMap(s => s.assetHosts)]
    return named.includes(host) ? NEW_SITE_PROBLEMS.lent : null
  }

  /** The company setting's digest (`settingsFingerprint`): its mode and every site, in their stored order. */
  function settingsFingerprint(settings: BrowserOperationSettings): string {
    return `sha256:${sha256Hex(new TextEncoder().encode(JSON.stringify(settings)))}`
  }

  function view(companyId: string): AgentBrowserView {
    const { settings, updatedAt, updatedBy } = settingsOf(companyId)
    const joined = new Map(memberships.listByCompany(companyId).map(m => [m.user_id, m.created_at]))
    const overrides = agentBrowser.overrides(companyId).filter(o => applies(o, joined.get(o.userId)))
    const history = agentBrowser.history(companyId, HISTORY_LIMIT)
    const siteParts = sitePartsOf(companyId, settings)
    const parsedHistory = history.map(h => {
      try { return { row: h, change: JSON.parse(h.change) as AgentBrowserChange['change'] } } catch { return null }
    }).filter((h): h is { row: typeof history[number]; change: AgentBrowserChange['change'] } => h !== null)
    const people = accounts.byIds([...new Set([
      ...overrides.map(o => o.userId),
      ...parsedHistory.map(h => h.row.changedBy),
      ...parsedHistory.flatMap(h => h.change.target === 'member' ? [h.change.userId] : []),
    ])])
    return {
      settings,
      overrides: overrides.map(o => ({
        userId: o.userId,
        name: people.get(o.userId)?.name ?? null,
        email: people.get(o.userId)?.email ?? null,
        mode: o.mode as BrowserOperationMode,
        updatedAt: o.updatedAt,
      })),
      updatedAt,
      updatedBy,
      history: parsedHistory.map(({ row, change }) => ({
        id: row.id,
        changedAt: row.changedAt,
        changedBy: row.changedBy,
        name: people.get(row.changedBy)?.name ?? null,
        email: people.get(row.changedBy)?.email ?? null,
        change: change.target === 'member' ? { ...change, memberName: people.get(change.userId)?.name ?? null } : change,
      })),
      siteParts,
      signIns: signInsOf(companyId, settings, siteParts),
    }
  }

  /** The override in force for this member, or null. */
  function overrideOf(companyId: string, userId: string): BrowserOperationMode | null {
    const own = agentBrowser.override(companyId, userId)
    if (!own) return null
    return applies(own, memberships.joinedAt(companyId, userId)) ? own.mode as BrowserOperationMode : null
  }

  const readSends = createBrowserReadSendService({
    ...deps.readSends, accounts, clock, ids,
    settingsOf: companyId => settingsOf(companyId).settings,
    sitePartsOf: companyId => sitePartsOf(companyId, settingsOf(companyId).settings),
    signInsOf: companyId => {
      const { settings } = settingsOf(companyId)
      return signInsOf(companyId, settings, sitePartsOf(companyId, settings))
    },
  })

  const service = {
    /** GET …/agent-browser (owner/admin). */
    get(member: Member): Outcome<AgentBrowserView> {
      const allowed = requireFullAccess(member, AGENT_BROWSER_FORBIDDEN)
      if (!allowed.ok) return allowed
      return ok(view(member.companyId))
    },

    /** PUT …/agent-browser (owner/admin): the whole setting; recorded when it changes. */
    update(member: Member, body: unknown): Outcome<AgentBrowserView> {
      const allowed = requireFullAccess(member, AGENT_BROWSER_FORBIDDEN)
      if (!allowed.ok) return allowed
      const parsed = parseBrowserOperationSettings(body)
      if ('error' in parsed) return refuse('bad-request', parsed.error)
      const before = settingsOf(member.companyId).settings
      const after = parsed.value
      // A screen that does not know a site's limit (an older one left open) sends the site without it: never taken for the whole host.
      const lost = before.sites.find(b => b.within && after.sites.some(a => a.host === b.host && !a.within))
      if (lost) return refuse('conflict', `「${lost.host}」には、使える範囲が決めてあります。範囲を外すときは、サイトを一度外して保存してから、登録し直してください。`, { code: 'AGENT_BROWSER_LIMIT_LOST' })
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        const at = clock.now()
        deps.transactions.run(() => {
          agentBrowser.save(
            member.companyId,
            { settings: JSON.stringify(browserSettingsWire(after)), updatedAt: at, updatedBy: member.userId },
            { id: ids.newId(), changedAt: at, changedBy: member.userId, change: JSON.stringify({ target: 'company', before, after }) },
          )
          const narrowed = hostsNoLongerWritable(before, after)
          if (narrowed.length > 0) deps.writeNoLongerAllowed?.(member.companyId, narrowed)
          readSends.settingsChanged(member.companyId, before, after)
        })
        pruneSignIns(member.companyId, member.userId)
      }
      return ok(view(member.companyId))
    },

    /**
     * What the company setting is now, as a caller that reads it first passes back to `addSites` (「まとめて整える」): a digest
     * of the setting (mode and every site), not a lock.
     */
    settingsFingerprint(companyId: string): string {
      return settingsFingerprint(settingsOf(companyId).settings)
    },

    /**
     * Why registering `host` is the admin console's to do (null: it is not): `addSites`'s own refusals, and the sign-in
     * screens, which `addSites` changes without asking — a registered site signs in there (registering it takes that away),
     * or some are kept from when `host` was registered before (they would apply again).
     */
    newSiteProblem(companyId: string, host: string): NewSiteProblem | null {
      const { settings } = settingsOf(companyId)
      const parts = partsProblem(companyId, settings, host)
      if (parts) return parts
      if (agentBrowser.signIns(companyId).some(r => r.host === host)) return NEW_SITE_PROBLEMS.old
      const signIns = signInsOf(companyId, settings, sitePartsOf(companyId, settings))
      return signIns.some(s => s.providers.some(p => p.host === host)) ? NEW_SITE_PROBLEMS.lent : null
    },

    /**
     * For 「まとめて整える」 (design memo 12-23 PR 11; a caller inside the server only, owner/admin): add the given hosts at
     * their level, or raise a registered one to it — all of them in one transaction or none. Never lowers, never removes,
     * never touches another host, its parts or the company's mode (on/off), and never goes above 変えてよい (`write`: 消してよい
     * is the admin's own choice on the screen). Refused, nothing written:
     * - a host not written as the setting stores it, or a level above `write`: bad request;
     * - the setting changed since the caller read it (`expected`, `settingsFingerprint`): `AGENT_BROWSER_CHANGED`;
     * - a new host is one another registered site's 「詳しい設定」 names (parts, scripts, a login helper) or one of a site's
     *   own parts hosts: registering it would take it out of that site's setting (`sitePartsOf`), so it is the admin's to
     *   decide there: `AGENT_BROWSER_SITE_LENT`;
     * - a new host still has a 「詳しい設定」 from when it was registered before: adding it would bring that back unseen
     *   (`sitePartsOf` reads a row again once its host is registered): `AGENT_BROWSER_SITE_HAS_OLD_SETTING`;
     * - the result would not be a valid setting (too many sites…).
     * One history line (`target: company`, before → after, and `run`), as a screen's change. The caller announces the
     * policy (the route does for `update`).
     */
    addSites(member: Member, input: { sites: ReadonlyArray<{ host: string; level: BrowserOperationLevel }>; expected: string; run?: string }): Outcome<{ changed: boolean }> {
      const allowed = requireFullAccess(member, AGENT_BROWSER_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (input.run !== undefined && (typeof input.run !== 'string' || input.run.length === 0 || input.run.length > 100)) return refuse('bad-request', 'run is a short id')
      const out = deps.transactions.run((): Outcome<{ changed: boolean }> => {
        const before = settingsOf(member.companyId).settings
        if (settingsFingerprint(before) !== input.expected) return refuse('conflict', 'ブラウザ操作の設定が変わりました。画面を開き直してください', { code: 'AGENT_BROWSER_CHANGED' })
        const rank = (l: BrowserOperationLevel) => BROWSER_OPERATION_LEVELS.indexOf(l)
        const sites = before.sites.map(s => ({ ...s, assetHosts: [...s.assetHosts] }))
        const fresh: string[] = []
        for (const want of input.sites) {
          const host = normalizeBrowserHost(want.host)
          if (!host || host !== want.host || (want.level !== 'read' && want.level !== 'write')) return refuse('bad-request', 'site host or level is not valid (read or write)')
          const found = sites.find(s => s.host === host)
          if (!found) { sites.push({ host, level: want.level, assetHosts: [] }); fresh.push(host) }
          else if (rank(want.level) > rank(found.level)) found.level = want.level
        }
        for (const host of fresh) {
          const problem = partsProblem(member.companyId, before, host)
          if (problem) return refuse('conflict', problem.words, { code: problem.code })
        }
        const parsed = parseBrowserOperationSettings({ mode: before.mode, sites })
        if ('error' in parsed) return refuse('conflict', parsed.error, { code: 'AGENT_BROWSER_TOO_MANY' })
        const after = parsed.value
        if (JSON.stringify(before) === JSON.stringify(after)) return ok({ changed: false })
        const at = clock.now()
        agentBrowser.save(
          member.companyId,
          { settings: JSON.stringify(browserSettingsWire(after)), updatedAt: at, updatedBy: member.userId },
          { id: ids.newId(), changedAt: at, changedBy: member.userId, change: JSON.stringify({ target: 'company', before, after, ...(input.run ? { run: input.run } : {}) }) },
        )
        readSends.settingsChanged(member.companyId, before, after)
        return ok({ changed: true })
      })
      // A domain registered here may be a stored sign-in provider: removed, as `update` does.
      if (out.ok && out.value.changed) pruneSignIns(member.companyId, member.userId)
      return out
    },

    /**
     * PUT …/agent-browser/overrides/:userId `{ mode }` (off / on, or null to follow the
     * company again) — owner/admin; the user must be a member.
     */
    setOverride(member: Member, userId: string, body: unknown): Outcome<AgentBrowserView> {
      const allowed = requireFullAccess(member, AGENT_BROWSER_FORBIDDEN)
      if (!allowed.ok) return allowed
      if (!body || typeof body !== 'object' || Array.isArray(body) || !('mode' in body)) return refuse('bad-request', 'mode is required (off, on or null)')
      const mode = (body as { mode: unknown }).mode
      if (mode !== null && !isMode(mode)) return refuse('bad-request', 'mode must be off, on or null')
      if (memberships.roleOf(member.companyId, userId) === null) return refuse('not-found', 'Member not found')
      const before = overrideOf(member.companyId, userId)
      // A stale row (from before the person left) is replaced or removed even when `before` reads null.
      const stale = before === null && agentBrowser.override(member.companyId, userId) !== null
      if (stale && mode === null) {
        // Nothing changes for anyone (it already did not apply): drop the row, record nothing.
        agentBrowser.saveOverride(member.companyId, userId, null, null)
      } else if (before !== mode || stale) {
        const at = clock.now()
        agentBrowser.saveOverride(
          member.companyId,
          userId,
          mode === null ? null : { userId, mode, updatedAt: at, updatedBy: member.userId },
          { id: ids.newId(), changedAt: at, changedBy: member.userId, change: JSON.stringify({ target: 'member', userId, before, after: mode }) },
        )
      }
      return ok(view(member.companyId))
    },

    /**
     * PUT …/agent-browser/site-parts (owner/admin): one registered domain's 「詳しい設定」, whole. Saved with
     * nothing in it, it means "nothing" (the app's fallback no longer applies there); `{ host, useAppDefault: true }`
     * removes it (the domain then uses what the app carries, if anything). Refused: a domain not registered, a
     * registered domain as a part or helper, a host not in its exact spelling, a script host that is no parts host,
     * a POST helper not framed or too broad (shared/core/browser-site-parts.ts). Recorded when it changes.
     */
    setSiteParts(member: Member, body: unknown): Outcome<AgentBrowserView> {
      const allowed = requireFullAccess(member, AGENT_BROWSER_FORBIDDEN)
      if (!allowed.ok) return allowed
      const { settings } = settingsOf(member.companyId)
      const operated = settings.sites.map(s => s.host)
      let host: string
      let after: BrowserSiteParts | null
      if (isAppDefault(body)) {
        if (!operated.includes(body.host)) return refuse('not-found', 'host must be a registered site')
        host = body.host
        after = null
      } else {
        const parsed = parseBrowserSiteParts(body, operated)
        if ('error' in parsed) return refuse(parsed.problem === 'not-registered' ? 'not-found' : 'bad-request', parsed.error)
        host = parsed.value.host
        after = parsed.value
      }
      const before = sitePartsOf(member.companyId, settings).find(p => p.host === host) ?? null
      const stale = before === null && agentBrowser.siteParts(member.companyId).some(r => r.host === host)
      if (JSON.stringify(before) !== JSON.stringify(after) || stale) {
        const at = clock.now()
        agentBrowser.saveSiteParts(
          member.companyId,
          host,
          after ? { host: after.host, parts: JSON.stringify(after), updatedAt: at, updatedBy: member.userId } : null,
          { id: ids.newId(), changedAt: at, changedBy: member.userId, change: JSON.stringify({ target: 'site-parts', host, before, after }) },
        )
        pruneSignIns(member.companyId, member.userId)
      }
      return ok(view(member.companyId))
    },

    /**
     * The 「詳しい設定」 the caller's app takes (`/me/agent-policy` `browserParts`): the company's valid ones,
     * only while the member's browser part is on.
     */
    sitePartsFor(member: Pick<Member, 'companyId' | 'userId'>): BrowserSiteParts[] {
      const { settings } = settingsOf(member.companyId)
      const own = overrideOf(member.companyId, member.userId)
      if ((own ?? settings.mode) !== 'on') return []
      return sitePartsOf(member.companyId, settings)
    },

    /** The company's valid 「詳しい設定」 now, whatever any member's mode (the refused loads' check: browser-blocked-hosts.ts). */
    companySiteParts(companyId: string): BrowserSiteParts[] {
      return sitePartsOf(companyId, settingsOf(companyId).settings)
    },

    /**
     * PUT …/agent-browser/sign-ins (owner/admin): one registered domain's sign-in providers, whole; with none, they are
     * removed. Refused: a domain not registered, a registered domain or one of the domain's parts hosts / login helpers
     * as a provider, a host not in its exact spelling, a path that is neither `/` nor `/whole/segments/`
     * (shared/core/browser-sign-ins.ts). Recorded when it changes.
     */
    setSignIns(member: Member, body: unknown): Outcome<AgentBrowserView> {
      const allowed = requireFullAccess(member, AGENT_BROWSER_FORBIDDEN)
      if (!allowed.ok) return allowed
      const { settings } = settingsOf(member.companyId)
      const operated = settings.sites.map(s => s.host)
      const parts = sitePartsOf(member.companyId, settings)
      const host = body && typeof body === 'object' && !Array.isArray(body) ? (body as { host?: unknown }).host : undefined
      const parsed = parseBrowserSignIns(body, operated, typeof host === 'string' ? takenBy(parts)(host) : [])
      if ('error' in parsed) return refuse(parsed.problem === 'not-registered' ? 'not-found' : 'bad-request', parsed.error)
      const after = parsed.value.providers.length > 0 ? parsed.value : null
      const before = signInsOf(member.companyId, settings, parts).find(s => s.host === parsed.value.host) ?? null
      // What is stored may hold more than what applies now (a provider taken out on read): a save of what the admin sees
      // replaces it, so a provider taken out never comes back on its own later.
      const stored = agentBrowser.signIns(member.companyId).find(r => r.host === parsed.value.host)?.providers ?? null
      if (JSON.stringify(before) !== JSON.stringify(after) || stored !== (after ? JSON.stringify(after) : null)) {
        const at = clock.now()
        agentBrowser.saveSignIns(
          member.companyId,
          parsed.value.host,
          after ? { host: after.host, providers: JSON.stringify(after), updatedAt: at, updatedBy: member.userId } : null,
          { id: ids.newId(), changedAt: at, changedBy: member.userId, change: JSON.stringify({ target: 'sign-ins', host: parsed.value.host, before, after }) },
        )
      }
      return ok(view(member.companyId))
    },

    /**
     * The sign-in providers the caller's app takes (`/me/agent-policy` `browserSignIns`): the company's valid ones, only
     * while the member's browser part is on.
     */
    signInsFor(member: Pick<Member, 'companyId' | 'userId'>): BrowserSignIns[] {
      const { settings } = settingsOf(member.companyId)
      const own = overrideOf(member.companyId, member.userId)
      if ((own ?? settings.mode) !== 'on') return []
      return signInsOf(member.companyId, settings, sitePartsOf(member.companyId, settings))
    },

    /** The sends the caller's app may let through for reading (`/me/agent-policy` `browserReadSends`): their own. */
    readSendsFor: readSends.forMember,

    /** The caller's browser policy: the company setting with their own override's mode. */
    policyFor(member: Pick<Member, 'companyId' | 'userId'>): AgentBrowserPolicy {
      const { settings } = settingsOf(member.companyId)
      const own = overrideOf(member.companyId, member.userId)
      if (own) return { ...settings, mode: own, source: 'member' }
      return { ...settings, source: 'company' }
    },
  }

  return {
    ...service,
    readSends,
    /** 「外部の読み込み先」 waiting for an owner / admin: added through `setSiteParts`, like the form's save. */
    blockedHosts: createBrowserBlockedHostService({
      ...deps.blockedHosts, memberships, accounts, clock, ids,
      registeredHosts: companyId => settingsOf(companyId).settings.sites.map(s => s.host),
      sitePartsOf: service.companySiteParts,
      saveSiteParts: (member, parts) => service.setSiteParts(member, parts),
    }),
  }
}

export type AgentBrowserService = ReturnType<typeof createAgentBrowserService>
