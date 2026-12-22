/**
 * 「外部の読み込み先」 a registered domain's pages tried to load and a member's window refused (agent-browser.md "A domain's
 * parts and login helpers"; the report's rule: shared/core/browser-blocked-hosts.ts). Collected, never allowed by
 * themselves: a page's requests include ads, trackers and whatever a bad page asks for, and a program's host runs inside
 * the page with the member's login. An owner / admin decides each one.
 *
 * - **Reporting** (`report`): a member who may use the domain now (at least 見るだけ: `allows(…, 'read')`, which also needs
 *   the company's mode on and the domain registered). A host the domain's 「詳しい設定」 already allows for that use is
 *   left out; a new host is kept only while the domain has fewer than `undecidedPerSite` waiting. A host newly waiting tells
 *   the owners and admins (one notice per domain per day, its text built when read and gone once nothing waits).
 * - **Listing and deciding** (`list`, `decide`): owners and admins. ［追加する］ puts the host into that domain's
 *   「詳しい設定」 through the setting's own save (`saveSiteParts`: the same checks and history as the form), a program's
 *   host also as 「プログラムも読み込む」; ［追加しない］ keeps it out and it is never asked again. Only a waiting row of the
 *   kind the admin saw is decided (a picture host seen meanwhile loading a program waits for its own yes).
 * - The app reports only for a domain whose parts are the company's own or none (never one on the app's bundled
 *   declaration, which a company row would replace: client/electron/features/browser/controller.ts).
 */
import { BROWSER_BLOCKED_LIMITS, parseBrowserBlockedReport, type BrowserBlockedLoad } from '../../shared/core/browser-blocked-hosts'
import { exactBrowserHost, type BrowserSiteParts } from '../../shared/core/browser-site-parts'
import type { BrowserBlockedHostDecision, BrowserBlockedHostsView } from '../../shared/types/browser-blocked-hosts'
import type { AgentBrowserView } from '../../shared/types/agent-browser'
import type { AccountDirectory } from '../ports/accounts'
import type { BrowserBlockedHostRepository, BrowserBlockedHostRow } from '../ports/browser-blocked-hosts'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import { hasFullAccess, requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { logError, logId } from '../lib/error-log'

/** The notices ride the admin-only browser kind, as 「Skill の承認」's do (composition.ts hands `browser_parts:` keys here). */
export const BROWSER_PARTS_NOTICE_KIND = 'browser_shape_changed'
export const BROWSER_PARTS_NOTICE_PREFIX = 'browser_parts:'
const NOTICE_RE = /^browser_parts:([^:]+):\d{4}-\d{2}-\d{2}$/

export const BROWSER_BLOCKED_WORDS = Object.freeze({
  manageForbidden: '外部の読み込み先を決められるのは、オーナーと管理者だけです。',
  notAllowed: 'このサイトは、いまは使えません。会社の設定が変わった可能性があります。',
  badBody: 'うまく送れませんでした。画面を読み込み直してから、もう一度お試しください。',
  notWaiting: 'この読み込み先は、もう決まっているか、見ている間に変わりました。画面を読み込み直してください。',
})
const W = BROWSER_BLOCKED_WORDS
/** `decided_by` of a waiting row settled because the site's 「詳しい設定」 already allows it (no one pressed on this row). */
const SETTLED_BY_FORM = 'site-parts-form'

export interface BrowserBlockedHostDeps {
  repo: BrowserBlockedHostRepository
  memberships: Pick<MembershipRepository, 'listByCompany'>
  accounts: Pick<AccountDirectory, 'byIds'>
  clock: Clock
  ids: IdGenerator
  companyData: CompanyDataSource
  /** May this member use the domain now, at least 見るだけ (browser-site-grants.ts `allows`)? */
  mayUse(member: Member, site: string): boolean
  /** The domains the company registered now. */
  registeredHosts(companyId: string): string[]
  /** The company's valid 「詳しい設定」 of its domains now (agent-browser.ts `sitePartsOf`). */
  sitePartsOf(companyId: string): BrowserSiteParts[]
  /** Save one domain's 「詳しい設定」 as the form does (agent-browser.ts `setSiteParts`: its checks, its history). */
  saveSiteParts(member: Member, parts: BrowserSiteParts): Outcome<AgentBrowserView>
  /** Tell these members' apps to read their notices again (the push channel). */
  noticesChanged?(companyId: string, userIds: string[]): void
}

/** Does the domain's 「詳しい設定」 already let this load through (a picture from a parts host, a program from a script host)? */
function allowedAlready(parts: BrowserSiteParts | undefined, load: Pick<BrowserBlockedLoad, 'host' | 'kind'>): boolean {
  if (!parts) return false
  return load.kind === 'script' ? parts.scriptHosts.includes(load.host) : parts.assetHosts.includes(load.host)
}

export function createBrowserBlockedHostService(deps: BrowserBlockedHostDeps) {
  const { repo } = deps

  /** The waiting rows an owner / admin is asked about now: a registered domain's, not already allowed. */
  function waitingNow(companyId: string): BrowserBlockedHostRow[] {
    const registered = deps.registeredHosts(companyId)
    const parts = deps.sitePartsOf(companyId)
    return repo.waiting(companyId).filter(r => registered.includes(r.site) && !allowedAlready(parts.find(p => p.host === r.site), r))
  }

  function tell(companyId: string, site: string, except: string): void {
    try {
      const admins = deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role) && m.user_id !== except).map(m => m.user_id)
      if (admins.length === 0) return
      const now = deps.clock.now()
      const written = deps.companyData.forCompany(companyId).notifications.insert(admins.map(userId => ({
        id: deps.ids.newId(), userId, kind: BROWSER_PARTS_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: `${BROWSER_PARTS_NOTICE_PREFIX}${site}:${now.slice(0, 10)}`, createdAt: now, readAt: null,
      })))
      if (written.length > 0) deps.noticesChanged?.(companyId, admins)
    } catch (err) {
      logError('browser-blocked-hosts', 'Telling owners and admins failed', err, { company: logId(companyId) })
    }
  }

  /** GET …/agent-browser/blocked-hosts (owner/admin): what waits, with who found it first. */
  function list(member: Member): Outcome<BrowserBlockedHostsView> {
    const allowed = requireFullAccess(member, W.manageForbidden)
    if (!allowed.ok) return allowed
    const rows = waitingNow(member.companyId)
    const parts = deps.sitePartsOf(member.companyId)
    const members = new Set(deps.memberships.listByCompany(member.companyId).map(m => m.user_id))
    const names = deps.accounts.byIds([...new Set(rows.map(r => r.firstSeenBy))].filter(id => members.has(id)))
    return ok({
      items: rows.map(r => ({
        site: r.site, host: r.host, kind: r.kind, firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt, count: r.seenCount,
        foundBy: names.get(r.firstSeenBy)?.name ?? null,
        firstSetting: !parts.some(p => p.host === r.site),
      })),
    })
  }

  return {
    /** POST …/agent-browser/blocked-hosts `{ site, found }` (a member who may use the domain): kept for an admin to decide. */
    report(member: Member, body: unknown): Outcome<{ waiting: number }> {
      const site = body && typeof body === 'object' && !Array.isArray(body) ? exactBrowserHost((body as { site?: unknown }).site) : undefined
      if (!site || !deps.mayUse(member, site)) return refuse('forbidden', W.notAllowed, { code: 'BROWSER_NOT_ALLOWED' })
      const parsed = parseBrowserBlockedReport(body, deps.registeredHosts(member.companyId))
      if ('error' in parsed) return refuse('bad-request', W.badBody)
      const parts = deps.sitePartsOf(member.companyId).find(p => p.host === site)
      // A waiting host an admin allowed through the form meanwhile is settled first: it no longer takes a place in the cap.
      const at = deps.clock.now()
      for (const r of repo.waiting(member.companyId)) {
        if (r.site === site && allowedAlready(parts, r)) repo.decide(member.companyId, site, r.host, r.kind, 'added', SETTLED_BY_FORM, at)
      }
      const found = parsed.value.found.filter(f => !allowedAlready(parts, f))
      const asked = found.length > 0 ? repo.seen(member.companyId, site, found, member.userId, deps.clock.now(), BROWSER_BLOCKED_LIMITS.undecidedPerSite) : []
      if (asked.length > 0) tell(member.companyId, site, member.userId)
      return ok({ waiting: asked.length })
    },

    /** GET …/agent-browser/blocked-hosts (owner/admin): what waits, with who found it first. */
    list,

    /**
     * POST …/agent-browser/blocked-hosts/decide `{ site, host, kind, add }` (owner/admin). Adding saves the domain's
     * 「詳しい設定」 first (its own checks: a full list refuses, nothing decided); then the row is decided.
     */
    decide(member: Member, body: unknown): Outcome<BrowserBlockedHostsView> {
      const allowed = requireFullAccess(member, W.manageForbidden)
      if (!allowed.ok) return allowed
      const b = body as Partial<BrowserBlockedHostDecision> | null
      if (!b || typeof b !== 'object' || Array.isArray(b) || Object.keys(b).length !== 4 || typeof b.add !== 'boolean' || (b.kind !== 'script' && b.kind !== 'part')) {
        return refuse('bad-request', W.badBody)
      }
      const site = exactBrowserHost(b.site)
      const host = exactBrowserHost(b.host)
      if (!site || !host) return refuse('bad-request', W.badBody)
      // Only the row as the admin saw it: one that became a program meanwhile waits for a press that saw its warning.
      const row = waitingNow(member.companyId).find(r => r.site === site && r.host === host && r.kind === b.kind)
      if (!row) return refuse('conflict', W.notWaiting, { code: 'BROWSER_BLOCKED_NOT_WAITING' })
      if (b.add) {
        const now = deps.sitePartsOf(member.companyId).find(p => p.host === site) ?? { host: site, assetHosts: [], scriptHosts: [], loginHelpers: [] }
        const next: BrowserSiteParts = {
          ...now,
          assetHosts: now.assetHosts.includes(host) ? now.assetHosts : [...now.assetHosts, host],
          scriptHosts: row.kind === 'script' && !now.scriptHosts.includes(host) ? [...now.scriptHosts, host] : now.scriptHosts,
        }
        const saved = deps.saveSiteParts(member, next)
        if (!saved.ok) return saved
      }
      if (!repo.decide(member.companyId, site, host, row.kind, b.add ? 'added' : 'declined', member.userId, deps.clock.now())) {
        return refuse('conflict', W.notWaiting, { code: 'BROWSER_BLOCKED_NOT_WAITING' })
      }
      return list(member)
    },

    /** The inbox's text of a `browser_parts:` notice, built when read (owner / admin only; null once nothing waits there). */
    noticeText(member: Member, dedupeKey: string | null): string | null {
      if (!hasFullAccess(member.role) || !dedupeKey) return null
      const m = NOTICE_RE.exec(dedupeKey)
      if (!m) return null
      const rows = waitingNow(member.companyId).filter(r => r.site === m[1])
      if (rows.length === 0) return null
      const programs = rows.filter(r => r.kind === 'script').length
      const which = programs > 0 ? `（うち外部プログラム ${programs} 件）` : ''
      return `ブラウザ操作：「${m[1]}」のページが外部から読み込もうとして、止めた読み込み先が ${rows.length} 件あります${which}。管理画面の「ブラウザ操作」で1件ずつ確かめてください。`
    },
  }
}

export type BrowserBlockedHostService = ReturnType<typeof createBrowserBlockedHostService>
