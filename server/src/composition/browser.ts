/**
 * 「ブラウザ操作」's wiring (agent-browser.md). Part of the composition root; like composition.ts, this module may import
 * adapters. src/composition.ts calls each function once, where its services were built before (the order of construction
 * is the root's):
 *
 * - `wireAgentBrowser`: the company's setting, before the AI's stops and the agent policy that hand it out.
 * - `wireBrowser`: everything that asks that policy. What it returns is on the root's `services` as it is, so a new
 *   service here needs no line in composition.ts.
 * - `wireBrowserSkillRequests`: 「会社で使えるようにする」, after the Skill shelf it publishes to.
 * - `browserNoticeTexts` / `browserMemberLeft`: what the notices and a member's removal ask of all of them.
 */
import type Database from 'better-sqlite3'
import { resolveAccess } from '../../shared/core/permissions'
import { fileBrowserConnectorCatalog, fileBrowserOpenedList } from '../adapters/browser-connector-catalog'
import { browserSkillSource } from '../adapters/browser-skill-source'
import { gitBrowserSkillWriter } from '../adapters/browser-skill-writer'
import { sqliteBrowserBlockedHostRepository } from '../adapters/sqlite/browser-blocked-hosts'
import { sqliteBrowserLineExecutionLookup } from '../adapters/sqlite/browser-lines'
import { sqliteBrowserExecutionLookup } from '../adapters/sqlite/browser-plans'
import { sqliteBrowserReadSendRepository } from '../adapters/sqlite/browser-read-sends'
import { sha256TokenDigest, systemMonotonicClock } from '../adapters/system'
import type { AgentBrowserRepository } from '../ports/agent-browser'
import type { BrowserOpenedListSource } from '../ports/browser-lines'
import type { BrowserConnectorCatalog } from '../ports/browser-plans'
import type { MembershipRepository } from '../ports/memberships'
import type { NotificationRow } from '../ports/notifications'
import { memberNow, type Member } from '../services/access'
import { createAgentBrowserService } from '../services/agent-browser'
import type { AgentPolicyService } from '../services/agent-policy'
import type { AgentStopService } from '../services/agent-stops'
import { createBrowserAccessRequestService } from '../services/browser-access-requests'
import { createBrowserDeviceService } from '../services/browser-devices'
import { createBrowserFrameService } from '../services/browser-frames'
import { createBrowserLineService } from '../services/browser-lines'
import { createBrowserPlanService } from '../services/browser-plans'
import { createBrowserRecordingService } from '../services/browser-recordings'
import { createBrowserRunService } from '../services/browser-runs'
import { createBrowserSiteGrants } from '../services/browser-site-grants'
import { createBrowserSkillDraftService } from '../services/browser-skill-drafts'
import { createBrowserSkillRequestService } from '../services/browser-skill-requests'
import { BROWSER_SKILL_NOTICE_PREFIX, createBrowserSkillService } from '../services/browser-skills'
import type { createNotificationService } from '../services/notifications'
import type { createSkillShelfService } from '../services/plugins'
import type { PushChannel } from '../services/push-channel'
import type { CompositionShared } from './shared'

type AgentBrowser = ReturnType<typeof createAgentBrowserService>
type Push = Pick<PushChannel, 'notify'>

/** Tells these people's apps to read their notices again (a bare version, never a content). */
const noticesChanged = (shared: CompositionShared, push: Push) => (companyId: string, userIds: string[]) => push.notify(companyId, userIds, { kind: 'notifications', version: shared.ids.newToken().slice(0, 32) })

export interface AgentBrowserWiringDeps {
  conn: Database.Database
  repos: { agentBrowser: AgentBrowserRepository; memberships: MembershipRepository }
  shared: CompositionShared
  push: Push
  /** 「使える人」 (built later: `wireBrowser`); called only after construction. */
  siteGrants: () => ReturnType<typeof createBrowserSiteGrants>
  /** This PC's check (built later: `wireBrowser`); called only after construction. */
  devices: () => ReturnType<typeof createBrowserDeviceService>['gate']
}

export function wireAgentBrowser(deps: AgentBrowserWiringDeps): AgentBrowser {
  const { conn, repos, shared, push } = deps
  // 「ブラウザ操作」 (agent-browser.md): kept here, handed to the apps in their policy.
  return createAgentBrowserService({
    ...repos, ...shared,
    // A site removed or lowered to 見るだけ clears its 変えてよい rows (agent-browser.md "Who may use a site"); built below.
    writeNoLongerAllowed: (companyId, hosts) => deps.siteGrants().writeNoLongerAllowed(companyId, hosts),
    // 「外部の読み込み先」 the members' windows refused (services/browser-blocked-hosts.ts): an owner / admin adds each one to
    // the domain's 「詳しい設定」 through its own save, or keeps it out. Reported only by a member who may use the domain
    // now, at least 見るだけ (site grants: built below, asked only after construction).
    blockedHosts: {
      repo: sqliteBrowserBlockedHostRepository(conn), companyData: shared.companyData,
      mayUse: (member, site) => deps.siteGrants().allows(member, site, 'read'),
      noticesChanged: noticesChanged(shared, push),
    },
    readSends: {
      repo: sqliteBrowserReadSendRepository(conn),
      mayUse: (member, site) => deps.siteGrants().allows(member, site, 'read'),
      memberOf: (companyId, userId) => memberNow((c, u) => repos.memberships.roleOf(c, u), companyId, userId),
      devices: deps.devices,
    },
  })
}

export interface BrowserWiringDeps {
  /** Which wait of a plugin's step a work on a site is for (built later: lane C). */
  stepWorkOf: Parameters<typeof createBrowserFrameService>[0]['stepWorkOf']
  /** What the plugins' steps say about sending (built later: lane C). */
  sendRules: NonNullable<Parameters<typeof createBrowserFrameService>[0]['sendRules']>
  conn: Database.Database
  shared: CompositionShared
  push: Push
  memberships: MembershipRepository
  agentBrowser: AgentBrowser
  agentStops: Pick<AgentStopService, 'policyFor'>
  agentPolicy: Pick<AgentPolicyService, 'announce'>
  hasCompanyFolder: (companyId: string) => boolean
  /** The approved connector combinations and the opened list, when given (tests); else the files in shared/browser-connectors/. */
  catalog?: BrowserConnectorCatalog
  opened?: BrowserOpenedListSource
  /** access.ts's own (built later): null when they are not in the company. */
  memberOf: (companyId: string, userId: string) => Member | null
  /** The notices' way out of ACB (built later: the connectors' lane). */
  noticesOutside: (companyId: string, rows: NotificationRow[]) => void
}

export function wireBrowser(deps: BrowserWiringDeps) {
  const { conn, shared, push, memberships, agentBrowser, agentStops, agentPolicy } = deps
  const tellChanged = noticesChanged(shared, push)
  // The PCs used for 「ブラウザ操作」 (agent-browser.md "This PC's registration"): the first check of both paths' gates.
  const browserDevices = createBrowserDeviceService({
    ...shared, tokenDigest: sha256TokenDigest, memberships,
    noticesChanged: tellChanged,
  })
  // Who may use which registered site, and how (agent-browser.md "Who may use a site"): both paths' gates ask it.
  const browserSiteGrants = createBrowserSiteGrants({
    ...shared, memberships, browserPolicy: member => agentBrowser.policyFor(member),
    onChange: companyId => agentPolicy.announce(companyId),
    stoppedUsing: (companyId, userId, host) => agentBrowser.readSends.forgetOfMember(companyId, userId, host),
  })
  // 「サイトを使えるようにする」: a member's sites, their level and their PC, decided with one press through the three above.
  const browserAccessRequests = createBrowserAccessRequestService({
    ...shared, memberships, sites: agentBrowser, people: browserSiteGrants, pcs: browserDevices,
    policyChanged: companyId => agentPolicy.announce(companyId),
    noticesChanged: tellChanged,
  })
  // 「ブラウザ操作」 recordings (agent-browser.md "Recording"): this PC's check and who may use the site (at least 見るだけ).
  // A Skill's draft from the member's own recordings (agent-browser.md "A Skill's draft from a recording"): its author's alone.
  const browserSkillDrafts = createBrowserSkillDraftService({ ...shared, memberships })
  const browserRecordings = createBrowserRecordingService({
    ...shared, memberships, siteGrants: browserSiteGrants, devices: browserDevices.gate, drafts: browserSkillDrafts,
  })
  // 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"): the server's own copy of the Skills.
  const browserSkills = createBrowserSkillService({
    ...shared, memberships,
    source: browserSkillSource({ companyData: shared.companyData, hasCompanyFolder: deps.hasCompanyFolder }),
    registeredHosts: companyId => agentBrowser.policyFor({ companyId, userId: '' }).sites.map(s => s.host),
    sha256: text => sha256TokenDigest.digest(text),
    // A department Skill's use: the core's read rules for that path now (private folders and read-restricted places gate).
    readsPath: (member, path) => {
      const scopes = shared.companyData.forCompany(member.companyId).scopes.listWithRules()
      return resolveAccess(member.companyId, member.userId, path, { getMemberRole: () => member.role, listScopes: () => scopes }).read
    },
    noticesChanged: tellChanged,
  })
  const browserBlockedHosts = agentBrowser.blockedHosts
  const browserReadSends = agentBrowser.readSends
  // Writes within frames (agent-browser.md "Writes within frames"): the frames from an approved Skill or the card's plan.
  const browserFrames = createBrowserFrameService({
    ...shared, monotonic: systemMonotonicClock, tokenDigest: sha256TokenDigest, skills: browserSkills, drafts: browserSkillDrafts, devices: browserDevices.gate, siteGrants: browserSiteGrants,
    browserPolicy: member => agentBrowser.policyFor(member), aiStops: member => agentStops.policyFor(member),
    // One lock per company × domain across both kinds of run (step ⑤b); called only after construction.
    operatorRunOn: (companyId, host) => browserRuns.runningOn(companyId, host),
    stepWorkOf: deps.stepWorkOf,
    sendRules: deps.sendRules,
    // A Skill run whose one work run is over lets the domain go at once (agent-browser.md "Letting a domain go").
    workRunOver: (companyId, frameRunId) => browserRuns.workRunOver(companyId, frameRunId),
    // 「管理者に頼む」 from the 準備の1枚 (UX check 12-23): an inbox notice to owners and admins.
    asks: {
      memberships,
      nameOf: (companyId, userId) => {
        if (!deps.memberOf(companyId, userId)) return null
        const a = shared.accounts.byIds([userId]).get(userId)
        return a ? (a.name ?? a.email) : null
      },
      noticesChanged: tellChanged,
    },
  })
  // 「ブラウザ操作」 plans (agent-browser.md "Plans, executions, permits and locks"): the approved
  // combinations from shared/browser-connectors/approved.json; the member's setting and stops now.
  const browserPlans = createBrowserPlanService({
    ...shared, memberships, tokenDigest: sha256TokenDigest, monotonic: systemMonotonicClock,
    catalog: deps.catalog ?? fileBrowserConnectorCatalog(), executionLookup: sqliteBrowserExecutionLookup(conn),
    browserPolicy: member => agentBrowser.policyFor(member), aiStops: member => agentStops.policyFor(member),
    devices: browserDevices.gate, siteGrants: browserSiteGrants,
  })
  // Plans of opened lines (agent-browser.md "Plans of opened lines on the server"): the opened list from
  // shared/browser-connectors/opened.json, the site's host from its approved declaration.
  const browserLines = createBrowserLineService({
    ...shared, memberships, tokenDigest: sha256TokenDigest, monotonic: systemMonotonicClock,
    opened: deps.opened ?? fileBrowserOpenedList(), catalog: deps.catalog ?? fileBrowserConnectorCatalog(),
    executionLookup: sqliteBrowserLineExecutionLookup(conn),
    browserPolicy: member => agentBrowser.policyFor(member), aiStops: member => agentStops.policyFor(member),
    devices: browserDevices.gate, siteGrants: browserSiteGrants,
    noticesChanged: tellChanged,
  })
  // The operator's runs (agent-browser.md "The operator's window tools"): the same PC, setting, stop and person checks, the
  // company × domain lock and the run log.
  const browserRuns = createBrowserRunService({
    ...shared, browserPolicy: member => agentBrowser.policyFor(member), aiStops: member => agentStops.policyFor(member),
    devices: browserDevices.gate, siteGrants: browserSiteGrants,
    frameRunOn: (companyId, host) => browserFrames.holderOn(companyId, host),
    sends: browserFrames, readsSkill: (member, skill) => browserSkills.readsSkill(member, skill),
    // A run waiting for its member's sign-in: they are told, outside ACB too (the way out is built below, called only then).
    noticesChanged: tellChanged,
    outside: (companyId, rows) => deps.noticesOutside(companyId, rows),
  })

  return {
    browserPlans, browserLines, browserSiteGrants, browserDevices, browserRecordings, browserSkillDrafts, browserAccessRequests, browserSkills,
    browserBlockedHosts, browserReadSends, browserRuns, browserFrames,
  }
}

export type BrowserWiring = ReturnType<typeof wireBrowser>

export interface BrowserSkillRequestsWiringDeps {
  shared: CompositionShared
  push: Push
  memberships: MembershipRepository
  agentBrowser: AgentBrowser
  browser: Pick<BrowserWiring, 'browserSkillDrafts' | 'browserSkills'>
  hasCompanyFolder: (companyId: string) => boolean
  skillShelf: Pick<ReturnType<typeof createSkillShelfService>, 'publish'>
}

export function wireBrowserSkillRequests(deps: BrowserSkillRequestsWiringDeps) {
  const { shared, push, memberships, agentBrowser, browser, skillShelf } = deps
  // 「会社で使えるようにする」: a member's own Skill draft becomes a company Skill (an owner / admin's press writes and approves
  // it): the shared branch through the push checker, or the shelf for a company without the shared folder.
  return createBrowserSkillRequestService({
    ...shared, memberships, drafts: browser.browserSkillDrafts,
    approvalOfWritten: (member, path, declaration) => browser.browserSkills.approvalOfWritten(member, path, declaration),
    gitWriter: gitBrowserSkillWriter(), hasCompanyFolder: companyId => deps.hasCompanyFolder(companyId),
    publish: (member, body) => skillShelf.publish(member, body),
    registeredHosts: companyId => agentBrowser.policyFor({ companyId, userId: '' }).sites.map(s => s.host),
    noticesChanged: noticesChanged(shared, push),
  })
}

type BrowserNoticeTexts = Pick<Parameters<typeof createNotificationService>[0],
  'browserAccessNoticeOf' | 'browserAccessNoticesFor' | 'browserPcReadyNoticeOf' | 'browserLoginWaitNoticeOf' | 'browserShapeNoticeOf'>

/** The words of the browser's own notices, for the notice service: each answers only its own key's shape. */
export function browserNoticeTexts(b: BrowserWiring, browserSkillRequests: ReturnType<typeof wireBrowserSkillRequests>): BrowserNoticeTexts {
  return {
    browserAccessNoticeOf: (member, dedupeKey) => b.browserAccessRequests.notice(member, dedupeKey),
    browserAccessNoticesFor: member => b.browserAccessRequests.noticesFor(member),
    browserPcReadyNoticeOf: (member, dedupeKey) => b.browserDevices.readyNoticeText(member, dedupeKey),
    browserLoginWaitNoticeOf: (member, dedupeKey) => b.browserRuns.loginWaits.noticeText(member, dedupeKey),
    // The admin-only browser notices: a Skill's approval (`browser_skill:`), else a refused 「外部の読み込み先」, a PC or a
    // site's shape.
    browserShapeNoticeOf: (member, dedupeKey) => (dedupeKey?.startsWith(BROWSER_SKILL_NOTICE_PREFIX) ? b.browserSkills.noticeText(member, dedupeKey)
      : browserSkillRequests.ownsNotice(dedupeKey) ? browserSkillRequests.noticeText(member, dedupeKey)
      // Each answers only its own key's shape (null otherwise), so the next one is asked.
      : b.browserBlockedHosts.noticeText(member, dedupeKey) ?? b.browserFrames.askNoticeText(member, dedupeKey) ?? b.browserDevices.noticeText(member, dedupeKey) ?? b.browserAccessRequests.notice(member, dedupeKey)?.text ?? b.browserLines.noticeText(member, dedupeKey)),
  }
}

/** Someone left the company (services/companies.ts `onMemberLeft`). */
export function browserMemberLeft(b: BrowserWiring, companyId: string, userId: string, actorId: string): void {
  // Their browser plans close, a claimed execution is void, their type grants go (agent-browser.md).
  b.browserPlans.memberLeft(companyId, userId)
  b.browserLines.memberLeft(companyId, userId)
  b.browserRuns.memberLeft(companyId, userId)
  b.browserFrames.memberLeft(companyId, userId)
  // Every PC registration of theirs is stopped; invited back, nothing returns.
  b.browserDevices.memberLeft(companyId, userId, actorId)
}
