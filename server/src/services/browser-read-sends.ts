/**
 * The sends a member showed, so that a site's screen which asks another address by POST can be read while the AI operates
 * (the rule and what it cannot say: shared/core/browser-read-send.ts). The app lets them through; this keeps them.
 *
 * - **Keeping** (`keep`): the member themself, from a PC allowed to use 「ブラウザ操作」, for a site they may use now (at least
 *   見るだけ). Never a registered domain's address (writes live there), nor one the site uses for its login.
 * - **Handing out** (`forMember`, their policy): their own only, while the site is theirs to use and its limit is the one it
 *   was shown under.
 * - **Listing and deleting**: a member their own; an owner / admin everyone's.
 * - **Forgetting** (`settingsChanged`): a site removed or given another limit, or an address registered as a site, takes its
 *   rows with it, so setting it back brings nothing back.
 */
import { browserReadSendNames, parseBrowserReadSendRule, BROWSER_READ_SEND_LIMITS, type BrowserReadSendRule } from '../../shared/core/browser-read-send'
import { exactBrowserHost, type BrowserSiteParts } from '../../shared/core/browser-site-parts'
import type { BrowserSignIns } from '../../shared/core/browser-sign-ins'
import type { BrowserOperationSettings } from '../../shared/core/browser-operation'
import type { BrowserReadSendGrant, BrowserReadSendItem, BrowserReadSendsView } from '../../shared/types/browser-read-sends'
import type { AccountDirectory } from '../ports/accounts'
import type { BrowserReadSendRepository, BrowserReadSendRow } from '../ports/browser-read-sends'
import type { Clock, IdGenerator } from '../ports/clock'
import { sha256Hex } from '../lib/content-hash'
import { hasFullAccess, type Member } from './access'
import type { BrowserDeviceGate } from './browser-devices'
import { ok, refuse, type Outcome } from './outcome'

export const BROWSER_READ_SEND_WORDS = Object.freeze({
  badBody: 'うまく送れませんでした。画面を読み込み直してから、もう一度お試しください。',
  notAllowed: 'このサイトは、いまは使えません。会社の設定が変わった可能性があります。',
  address: 'この問い合わせ先は、覚えられない住所です。管理者に相談してください。',
  full: 'このサイトで覚えている問い合わせが上限です。「設定 › ブラウザ操作」で、使わないものを消してください。',
  notFound: 'この記録は、もうありません。画面を読み込み直してください。',
})
const W = BROWSER_READ_SEND_WORDS

export interface BrowserReadSendDeps {
  repo: BrowserReadSendRepository
  accounts: Pick<AccountDirectory, 'byIds'>
  clock: Clock
  ids: IdGenerator
  /** May this member use the domain now, at least 見るだけ (browser-site-grants.ts `allows`)? */
  mayUse(member: Member, site: string): boolean
  /** The member as their membership reads now (services/access.ts), or null. */
  memberOf(companyId: string, userId: string): Member | null
  /** This PC's check (browser-devices.ts), built later than this. */
  devices(): Pick<BrowserDeviceGate, 'check'>
  settingsOf(companyId: string): BrowserOperationSettings
  sitePartsOf(companyId: string): BrowserSiteParts[]
  signInsOf(companyId: string): BrowserSignIns[]
}

const withinKeyOf = (settings: BrowserOperationSettings, site: string) => JSON.stringify(settings.sites.find(s => s.host === site)?.within ?? [])

export function createBrowserReadSendService(deps: BrowserReadSendDeps) {
  const { repo } = deps

  /** The addresses no kept send may go to: every registered domain, every parts and login address of any of them. */
  function closedHosts(companyId: string): Set<string> {
    const closed = new Set(deps.settingsOf(companyId).sites.flatMap(s => [s.host, ...s.assetHosts]))
    for (const p of deps.sitePartsOf(companyId)) for (const h of [...p.assetHosts, ...p.loginHelpers.map(l => l.host)]) closed.add(h)
    for (const s of deps.signInsOf(companyId)) for (const p of s.providers) closed.add(p.host)
    return closed
  }

  const readRule = (row: BrowserReadSendRow): BrowserReadSendRule | null => {
    try { return parseBrowserReadSendRule(JSON.parse(row.rule)) } catch { return null }
  }

  function view(member: Member): BrowserReadSendsView {
    const all = hasFullAccess(member.role)
    const rows = all ? repo.ofCompany(member.companyId) : repo.ofMember(member.companyId, member.userId)
    const names = all ? deps.accounts.byIds([...new Set(rows.map(r => r.userId))]) : new Map<string, { name?: string | null }>()
    const items: BrowserReadSendItem[] = []
    for (const r of rows) {
      const rule = readRule(r)
      items.push({
        id: r.id, site: r.site, host: r.host, path: r.path, names: rule ? browserReadSendNames(rule) : [], createdAt: r.createdAt,
        ...(all ? { userId: r.userId, userName: names.get(r.userId)?.name ?? null } : {}),
      })
    }
    return { items }
  }

  return {
    /** POST …/agent-browser/read-sends `{ site, rule }` + this PC's key: the member keeps one of their own. */
    keep(member: Member, deviceKey: string | undefined, body: unknown): Outcome<{ kept: true }> {
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 2) return refuse('bad-request', W.badBody)
      const site = exactBrowserHost((body as { site?: unknown }).site)
      const rule = parseBrowserReadSendRule((body as { rule?: unknown }).rule)
      if (!site || !rule) return refuse('bad-request', W.badBody)
      const pc = deps.devices().check(member, deviceKey, null)
      if (!pc.ok) return pc
      if (!deps.mayUse(member, site)) return refuse('forbidden', W.notAllowed, { code: 'BROWSER_NOT_ALLOWED' })
      if (closedHosts(member.companyId).has(rule.host)) return refuse('bad-request', W.address, { code: 'BROWSER_READ_SEND_ADDRESS' })
      const kept = repo.add({
        id: deps.ids.newId(), companyId: member.companyId, userId: member.userId, site,
        withinKey: withinKeyOf(deps.settingsOf(member.companyId), site), host: rule.host, path: rule.path,
        rule: JSON.stringify(rule), shapeKey: sha256Hex(Buffer.from(JSON.stringify([rule.query, rule.body]))), createdAt: deps.clock.now(),
      }, BROWSER_READ_SEND_LIMITS.perSite)
      return kept === 'full' ? refuse('conflict', W.full, { code: 'BROWSER_READ_SEND_FULL' }) : ok({ kept: true })
    },

    /** GET …/agent-browser/read-sends: the caller's own; an owner / admin: everyone's. */
    list(member: Member): Outcome<BrowserReadSendsView> {
      return ok(view(member))
    },

    /** DELETE …/agent-browser/read-sends/:id: one's own, or any as owner / admin. Another's is not found. */
    remove(member: Member, id: string): Outcome<BrowserReadSendsView> {
      const row = repo.byId(member.companyId, id)
      if (!row || (row.userId !== member.userId && !hasFullAccess(member.role))) return refuse('not-found', W.notFound)
      repo.remove(member.companyId, id)
      return ok(view(member))
    },

    /** What the member's app may let through now (`/me/agent-policy` `browserReadSends`). */
    forMember(member: Pick<Member, 'companyId' | 'userId'>): BrowserReadSendGrant[] {
      const rows = repo.ofMember(member.companyId, member.userId)
      if (rows.length === 0) return []
      const settings = deps.settingsOf(member.companyId)
      const closed = closedHosts(member.companyId)
      const who = deps.memberOf(member.companyId, member.userId)
      if (!who) return []
      const grants: BrowserReadSendGrant[] = []
      for (const r of rows) {
        const rule = readRule(r)
        if (!rule || r.withinKey !== withinKeyOf(settings, r.site) || closed.has(rule.host) || !deps.mayUse(who, r.site)) continue
        grants.push({ site: r.site, rule })
      }
      return grants
    },

    /** In the person's-level save's transaction: they may no longer use the site, so what they showed there goes. */
    forgetOfMember(companyId: string, userId: string, site: string): void {
      repo.forgetOfMember(companyId, userId, site)
    },

    /** In the save of the registered sites: what a removed or re-limited site, or a newly registered address, takes with it. */
    settingsChanged(companyId: string, before: BrowserOperationSettings, after: BrowserOperationSettings): void {
      const sites = before.sites.filter(b => !after.sites.some(a => a.host === b.host && JSON.stringify(a.within ?? []) === JSON.stringify(b.within ?? []))).map(s => s.host)
      const hosts = after.sites.filter(a => !before.sites.some(b => b.host === a.host)).map(s => s.host)
      if (sites.length > 0 || hosts.length > 0) repo.forget(companyId, sites, hosts)
    },
  }
}

export type BrowserReadSendService = ReturnType<typeof createBrowserReadSendService>
