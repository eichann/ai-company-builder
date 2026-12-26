/**
 * 「サイトを使えるようにする」 (design memo 12-25 §3, owner decision 2026-12-25): what a member's 「ブラウザ操作」 waits for on the
 * admin's side — the sites registered, their own level on each, their PC — asked for as one card and decided with one press,
 * instead of three screens. **It holds no permission of its own**: a decision calls what each screen calls
 * (`agentBrowser.addSites`, `browserSiteGrants.set`, `browserDevices.enableMany`), which keep their own rules.
 *
 * Invariants (tests/integration/browser-access-requests.test.ts):
 * - **Who decides**: an owner / admin (`requireFullAccess`, and again in each service called). Their press on their own ask is
 *   the decision. The routes are a person's session only: an AI neither asks nor decides.
 * - **What is pressed is what was read**: the card is worked out from things as they are now, each time; `seen` digests
 *   everything it says (the PC by its registration, not its name). A press recomputes it inside its transaction: anything
 *   changed since → refused, nothing written.
 * - **All or nothing**: the request's move and every change are one transaction; a refusal from any of them undoes the rest
 *   and is the answer.
 * - **Applied means usable**: refused while the asker's browser part is off, their PC is neither waiting nor usable, or a
 *   site's registration would change another setting unseen (`agentBrowser.newSiteProblem`).
 * - **A PC someone else stopped is not brought back here** (a stop of the member's own does not count, nor hide an earlier
 *   one): the card says so and the PCs' own screen decides.
 * - **Never lowers** a site or a person. What it cannot do stays the admin console's: turning 「ブラウザ操作」 on, a site's
 *   「詳しい設定」 and sign-in screens, 消してよい.
 * - **Once**: pending → applied / declined / withdrawn (its asker) by compare-and-set. A member asking again for what a
 *   request of theirs already waits for (same sites and levels, same PC, whatever the reason) is answered that request.
 * - **One row for the admins, one notice for the asker**: the PC is told of by its request alone. A waiting request with
 *   nothing left to do (settled by another, or on the admin console) is no admin's to decide and is not counted; its card says `ready`.
 *   Ended without a yes, a PC registered with its press ends with it (unless another request waits for it): nobody else was told of it.
 * - **Seen by** the asker and owners / admins; anyone else gets the same 404 as none. The request of someone who left (or left
 *   and came back since) is nobody's to decide: it reads as none.
 */
import { browserHostOfAddress, hasOtherLetters, lookalikeBrowserHosts } from '../../shared/core/browser-address'
import { BROWSER_OPERATION_LIMITS, BROWSER_PERSON_LEVELS, levelAllows, type BrowserOperationSettings, type BrowserPersonLevel } from '../../shared/core/browser-operation'
import {
  BROWSER_ACCESS_LEVELS,
  type BrowserAccessCard, type BrowserAccessLevel, type BrowserAccessPreview, type BrowserAccessRequestsView, type BrowserAccessRequestState,
  type BrowserAccessRequestView, type BrowserAccessSite, type BrowserAccessStop,
} from '../../shared/types/browser-access-requests'
import type { AccountDirectory } from '../ports/accounts'
import type { BrowserAccessRequestRepository, BrowserAccessRequestRow } from '../ports/browser-access-requests'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { Transactions } from '../ports/transactions'
import { sha256Hex } from '../lib/content-hash'
import { logError, logId } from '../lib/error-log'
import { hasFullAccess, type Member } from './access'
import type { AgentBrowserService } from './agent-browser'
import type { BrowserDeviceService } from './browser-devices'
import type { BrowserSiteGrants } from './browser-site-grants'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

export interface BrowserAccessRequestDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  memberships: Pick<MembershipRepository, 'listByCompany' | 'joinedAt'>
  accounts: Pick<AccountDirectory, 'byIds'>
  sites: Pick<AgentBrowserService, 'policyFor' | 'settingsFingerprint' | 'newSiteProblem' | 'addSites'>
  people: Pick<BrowserSiteGrants, 'levelOf' | 'set'>
  pcs: Pick<BrowserDeviceService, 'mine' | 'enableMany' | 'endAsked'>
  /** The company's setting changed: its apps read their policy again. */
  policyChanged(companyId: string): void
  /** Tell these members' apps to read their notices again. */
  noticesChanged?(companyId: string, userIds: string[]): void
}

export const BROWSER_ACCESS_REQUEST_LIMITS = Object.freeze({
  sites: 10,
  purposeLength: 120,
  /** Requests one member has waiting at once. */
  openPerMember: 5,
  /** Requests a list answers, the waiting ones first. */
  listed: 200,
})
const L = BROWSER_ACCESS_REQUEST_LIMITS

/** Both notices ride the browser kind the inbox already shows by its key (like 「会社で使えるようにする」's). */
export const BROWSER_ACCESS_NOTICE_KIND = 'browser_shape_changed'
export const BROWSER_ACCESS_NOTICE_PREFIX = 'browser_access_request:'
const NOTICE_RE = /^browser_access_request:(done:)?(bar_[0-9a-f]{32})$/

export const BROWSER_ACCESS_REQUEST_WORDS = Object.freeze({
  notFound: 'このお願いは見つかりません。',
  forbidden: 'サイトを使えるようにするかを決められるのは、オーナーと管理者だけです。',
  badBody: '頼み方の形が正しくありません。',
  badSites: `サイトは1件から${L.sites}件までです。`,
  badAddress: 'サイトの住所が読めません。https:// で始まる住所か、サイトの名前（例 app.example.com）を入れてください。',
  twice: (host: string) => `同じサイト（${host}）が2回入っています。1つにまとめてください。`,
  badPurpose: `何のために使うかを、1行（${L.purposeLength}文字まで）で書いてください。`,
  changed: '見ている間に、設定が変わりました。何も変えていません。読み直してから、もう一度押してください。',
  decided: 'このお願いは、もう決まっています。',
  nothing: 'もう使えるようになっています。お願いすることはありません。',
  tooMany: `管理者の返事を待っているお願いが${L.openPerMember}件あります。返事が来るまで、少し待ってください。`,
  off: '会社の「ブラウザ操作」がオフか、この人だけオフになっています。管理画面の「ブラウザ操作」で「使う」にしてから、もう一度押してください。',
  noPc: 'この PC は、まだブラウザ操作に使う PC として登録されていません。登録してから、もう一度押してください。',
  pcStopped: 'お願いした人の PC は、ブラウザ操作に使えないように止められています。その PC でもう一度登録してもらってください。',
  pcStoppedBefore: 'この PC は、前に止められています。管理画面の「ブラウザ操作に使う PC」で確かめて、使えるようにしてから、もう一度押してください。',
  siteLimit: `会社で使えるサイトは${BROWSER_OPERATION_LIMITS.sites}件までです。管理画面の「ブラウザ操作」で、使わないサイトを外してから、もう一度押してください。`,
  notYours: 'お願いを取り下げられるのは、頼んだ本人だけです。',
  siteProblem: (host: string, words: string) => `${host}：${words}`,
  someone: '以前のメンバー',
  sites: (hosts: string[]) => (hosts.length > 1 ? `${hosts[0]} ほか${hosts.length - 1}件` : hosts[0]),
  /** For an app without the card: what to do next (its own words are `notice`). */
  noticeOldApp: '。決めるには、ACB アプリを新しい版にしてください',
  notice: (who: string, sites: string) => `${who}さんが、${sites}を AI のブラウザ操作で使いたいと頼んでいます。確かめて決めてください`,
  appliedNotice: (sites: string) => `${sites}を、AI のブラウザ操作で使えるようになりました`,
  declinedNotice: (sites: string, who: string) => `${sites}は、${who}さんが見送りました。理由は${who}さんに聞いてください`,
})
const W = BROWSER_ACCESS_REQUEST_WORDS

const REQUEST_ID_RE = /^bar_[0-9a-f]{32}$/
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k))
const digest = (v: unknown) => `sha256:${sha256Hex(new TextEncoder().encode(JSON.stringify(v)))}`
const reaches = (has: BrowserPersonLevel, wanted: BrowserAccessLevel) => BROWSER_PERSON_LEVELS.indexOf(has) >= BROWSER_PERSON_LEVELS.indexOf(wanted)

type Asked = BrowserAccessRequestRow['sites']
type Asker = Pick<Member, 'companyId' | 'userId'>
type Pc = { id: string; label: string; state: 'pending' | 'enabled' | 'revoked'; stoppedBefore: BrowserAccessCard['pc']['stoppedBefore'] }
/** A change refused partway: the whole press is undone and this is its answer. */
class Undone extends Error { constructor(readonly refusal: Refusal) { super('browser access request undone') } }

export function createBrowserAccessRequestService(deps: BrowserAccessRequestDeps) {
  const repo = (companyId: string): BrowserAccessRequestRepository => deps.companyData.forCompany(companyId).browserAccessRequests
  const missing = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_ACCESS_NOT_FOUND' })
  const bad = (words: string): Refusal => refuse('bad-request', words, { code: 'BROWSER_ACCESS_BAD' })
  const changed = (): Refusal => refuse('conflict', W.changed, { code: 'BROWSER_ACCESS_CHANGED' })
  const decided = (): Refusal => refuse('conflict', W.decided, { code: 'BROWSER_ACCESS_DECIDED' })
  const stopped = (stops: BrowserAccessStop[]): Refusal => refuse('conflict', stops.map(s => s.words).join('\n'), { code: 'BROWSER_ACCESS_STOPPED' })

  function parseSites(raw: unknown): Outcome<Asked> {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > L.sites) return bad(W.badSites)
    const sites: Asked = []
    for (const s of raw as unknown[]) {
      if (!isMap(s) || !exactKeys(s, ['address', 'level', 'purpose']) || !(BROWSER_ACCESS_LEVELS as readonly unknown[]).includes(s.level)) return bad(W.badBody)
      const host = browserHostOfAddress(s.address)
      if (!host) return bad(W.badAddress)
      if (sites.some(x => x.host === host)) return bad(W.twice(host))
      const purpose = typeof s.purpose === 'string' ? s.purpose.trim() : ''
      // Control and direction characters would let the line show otherwise than it reads.
      if (!purpose || purpose.length > L.purposeLength || /[\p{C}\p{Zl}\p{Zp}]/u.test(purpose)) return bad(W.badPurpose)
      sites.push({ host, level: s.level as BrowserAccessLevel, purpose })
    }
    return ok(sites)
  }

  /** The card for these sites and this PC of `asker`, as things are now. */
  function cardOf(asker: Asker, sites: Asked, pc: Pc | null): BrowserAccessCard {
    const policy: BrowserOperationSettings = deps.sites.policyFor(asker)
    const registered = policy.sites.map(s => s.host)
    const stops: BrowserAccessStop[] = []
    const stop = (code: BrowserAccessStop['code'], words: string) => { stops.push({ code, words }) }
    if (policy.mode !== 'on') stop('off', W.off)
    if (!pc) stop('no-pc', W.noPc)
    else if (pc.state === 'revoked') stop('pc-stopped', W.pcStopped)
    else if (pc.stoppedBefore) stop('pc-stopped-before', W.pcStoppedBefore)
    if (registered.length + sites.filter(s => !registered.includes(s.host)).length > BROWSER_OPERATION_LIMITS.sites) stop('site-limit', W.siteLimit)
    const shown = sites.map((want): BrowserAccessSite => {
      const siteLevel = policy.sites.find(s => s.host === want.host)?.level ?? null
      const personLevel = deps.people.levelOf(asker, want.host)
      if (siteLevel === null) {
        const problem = deps.sites.newSiteProblem(asker.companyId, want.host)
        if (problem) stop('site', W.siteProblem(want.host, problem.words))
      }
      return {
        ...want, siteLevel, personLevel,
        ready: siteLevel !== null && levelAllows(siteLevel, want.level) && reaches(personLevel, want.level),
        opensToAll: siteLevel === null,
        alike: siteLevel === null
          ? lookalikeBrowserHosts(want.host, [...new Set([...registered, ...sites.map(s => s.host)])]).map(host => ({ host, registered: registered.includes(host) }))
          : [],
        otherLetters: hasOtherLetters(want.host),
      }
    })
    const said = { sites: shown, pc: { label: pc?.label ?? null, state: pc?.state ?? 'none' as const, stoppedBefore: pc?.stoppedBefore ?? null }, stops }
    return { ...said, ready: stops.length === 0 && pc?.state === 'enabled' && shown.every(s => s.ready), seen: digest([asker.userId, pc?.id ?? null, said]) }
  }

  /** What the asker reads before asking: whether their press only asks or decides is part of what they read. */
  function previewOf(member: Member, sites: Asked, pc: Pc | null): { preview: BrowserAccessPreview; card: BrowserAccessCard } {
    const card = cardOf(member, sites, pc)
    const decides = hasFullAccess(member.role)
    return { preview: { ...card, decides, seen: digest([card.seen, decides]) }, card }
  }

  /** This PC of the member (its key), or null when it is not registered. */
  function pcOf(member: Member, deviceKey: string | undefined): Outcome<Pc | null> {
    if (deviceKey === undefined) return ok(null)
    const mine = deps.pcs.mine(member, deviceKey)
    if (!mine.ok) return mine
    return ok(mine.value.state === 'none' ? null : pcById(member, mine.value.id))
  }

  /** The asker's own PC by its registration, while it waits with the stop that still stands; null: not theirs. */
  function pcById({ companyId, userId }: Asker, deviceId: string): Pc | null {
    const pcs = deps.companyData.forCompany(companyId).browserDevices
    const d = pcs.byId(deviceId)
    if (!d || d.userId !== userId) return null
    const stop = d.state === 'pending' ? pcs.standingStopOf(d.keyHash) : null
    const by = stop?.revokedBy ?? ''
    return {
      id: d.id, label: d.label, state: d.state,
      stoppedBefore: stop ? { at: stop.revokedAt ?? stop.requestedAt, by: { userId: by, name: namesOf(companyId, [by])(by) } } : null,
    }
  }

  /** The card of a stored request, its PC read by its registration (the asker's own, as it was asked with). */
  function cardOfRow(companyId: string, row: BrowserAccessRequestRow): BrowserAccessCard {
    const asker = { companyId, userId: row.userId }
    return cardOf(asker, row.sites, pcById(asker, row.deviceId))
  }

  /** Asked while the asker is a member this time. */
  function stands(companyId: string, row: BrowserAccessRequestRow): boolean {
    const joined = deps.memberships.joinedAt(companyId, row.userId)
    return typeof joined === 'string' && joined <= row.requestedAt
  }

  /** Still something to decide: pending, and not everything it asks for is there already. */
  const waits = (companyId: string, row: BrowserAccessRequestRow): boolean =>
    row.state === 'pending' && stands(companyId, row) && !cardOfRow(companyId, row).ready

  /** The request when the reader asked it or is an owner / admin; else the one 404. */
  function visible(member: Member, requestId: unknown): BrowserAccessRequestRow | null {
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) return null
    const row = repo(member.companyId).byId(requestId)
    return row && stands(member.companyId, row) && (row.userId === member.userId || hasFullAccess(member.role)) ? row : null
  }

  /** Names as the company knows them now (null: no longer a member). */
  function namesOf(companyId: string, ids: string[]): (id: string) => string | null {
    const members = new Set(deps.memberships.listByCompany(companyId).map(m => m.user_id))
    const accounts = deps.accounts.byIds([...new Set(ids)])
    return id => (members.has(id) ? accounts.get(id)?.name?.trim() || null : null)
  }

  function view(member: Member, rows: BrowserAccessRequestRow[]): BrowserAccessRequestView[] {
    const names = namesOf(member.companyId, rows.flatMap(r => (r.decidedBy ? [r.userId, r.decidedBy] : [r.userId])))
    const person = (id: string) => ({ userId: id, name: names(id) })
    return rows.map(r => ({
      id: r.id, state: r.state, requestedBy: person(r.userId), requestedAt: r.requestedAt,
      decidedBy: r.decidedBy ? person(r.decidedBy) : null, decidedAt: r.decidedAt, mine: r.userId === member.userId,
      asks: r.sites, card: r.state === 'pending' ? cardOfRow(member.companyId, r) : null,
    }))
  }
  const viewOne = (member: Member, id: string): BrowserAccessRequestView => view(member, [repo(member.companyId).byId(id) as BrowserAccessRequestRow])[0]

  const noticeRow = (userId: string, dedupeKey: string, actorId: string | null, createdAt: string) =>
    ({ id: deps.ids.newId(), userId, kind: BROWSER_ACCESS_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId, actorKind: null, dedupeKey, createdAt, readAt: null })
  function tell(companyId: string, userIds: string[], dedupeKey: string, actorId: string | null): void {
    if (userIds.length === 0) return
    try {
      const at = deps.clock.now()
      const written = deps.companyData.forCompany(companyId).notifications.insert(userIds.map(userId => noticeRow(userId, dedupeKey, actorId, at)))
      if (written.length > 0) deps.noticesChanged?.(companyId, userIds)
    } catch (err) {
      // A notice never undoes what it tells of: the requests are listed all the same.
      logError('browser-access-requests', 'Writing a notice failed', err, { company: logId(companyId) })
    }
  }
  /** Decided: the notice of everyone who could decide shows nothing now, so their apps (the decider's other PCs too) read again. */
  const decidersReadAgain = (companyId: string) =>
    deps.noticesChanged?.(companyId, deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role)).map(m => m.user_id))
  const tellAsker = (row: BrowserAccessRequestRow, companyId: string, by: string) => {
    if (row.userId !== by) tell(companyId, [row.userId], `${BROWSER_ACCESS_NOTICE_PREFIX}done:${row.id}`, by)
  }

  /** Inside the press's transaction: the request decided and everything it asks for changed; throws `Undone` otherwise. */
  function apply(admin: Member, row: BrowserAccessRequestRow, seen: string): void {
    const must = <T>(r: Outcome<T>): T => { if (!r.ok) throw new Undone(r); return r.value }
    // First, so the second of two presses is told it is decided; everything below is undone with it.
    if (!repo(admin.companyId).decide(row.id, 'applied', admin.userId, deps.clock.now())) throw new Undone(decided())
    const card = cardOfRow(admin.companyId, row)
    if (card.seen !== seen) throw new Undone(changed())
    if (card.stops.length > 0) throw new Undone(stopped(card.stops))
    const raise = card.sites.filter(s => s.siteLevel === null || !levelAllows(s.siteLevel, s.level))
    if (raise.length > 0) {
      must(deps.sites.addSites(admin, { sites: raise.map(s => ({ host: s.host, level: s.level })), expected: deps.sites.settingsFingerprint(admin.companyId), run: row.id }))
    }
    for (const s of card.sites) {
      if (!reaches(s.personLevel, s.level)) must(deps.people.set(admin, row.userId, { host: s.host, level: s.level }, { expected: s.personLevel, runId: row.id }))
    }
    if (card.pc.state === 'pending') must(deps.pcs.enableMany(admin, { deviceIds: [row.deviceId] }, { told: false }))
  }

  /** Inside the transaction that turns a request down or takes it back: true for the one caller that moved it. */
  function end(companyId: string, row: BrowserAccessRequestRow, state: 'declined' | 'withdrawn', by: string): boolean {
    const r = repo(companyId)
    if (!r.decide(row.id, state, by, deps.clock.now())) return false
    const others = r.list(L.listed, row.userId).some(q => q.state === 'pending' && q.deviceId === row.deviceId && stands(companyId, q))
    if (!others) deps.pcs.endAsked(companyId, row.deviceId, by)
    return true
  }

  /** One transaction; `Undone` rolls all of it back and answers its refusal. */
  function whole<T>(fn: () => Outcome<T>): Outcome<T> {
    try { return deps.transactions.run(fn) } catch (e) {
      if (e instanceof Undone) return e.refusal
      throw e
    }
  }

  return {
    /** POST /browser-access-preview: the card for these sites on this PC, for the member to read before they ask. */
    preview(member: Member, deviceKey: string | undefined, body: unknown): Outcome<BrowserAccessPreview> {
      if (!isMap(body) || !exactKeys(body, ['sites'])) return bad(W.badBody)
      const sites = parseSites(body.sites)
      if (!sites.ok) return sites
      const pc = pcOf(member, deviceKey)
      return pc.ok ? ok(previewOf(member, sites.value, pc.value).preview) : pc
    },

    /**
     * POST /browser-access-requests { sites, seen }: the member's press on the card they read. A member: one request, told to
     * the owners and admins. An owner / admin: decided and applied at once.
     */
    ask(member: Member, deviceKey: string | undefined, body: unknown): Outcome<BrowserAccessRequestView> {
      if (!isMap(body) || !exactKeys(body, ['sites', 'seen']) || typeof body.seen !== 'string') return bad(W.badBody)
      const { seen } = body
      const sites = parseSites(body.sites)
      if (!sites.ok) return sites
      const decides = hasFullAccess(member.role)
      const out = whole((): Outcome<{ row: BrowserAccessRequestRow; fresh: boolean }> => {
        const pc = pcOf(member, deviceKey)
        if (!pc.ok) return pc
        const { preview, card } = previewOf(member, sites.value, pc.value)
        if (preview.seen !== seen) return changed()
        if (card.ready) return refuse('conflict', W.nothing, { code: 'BROWSER_ACCESS_NOTHING' })
        // What only the admin can settle about a site is still theirs to be asked; the rest an answer would not help.
        if (!pc.value || pc.value.state === 'revoked' || deps.sites.policyFor(member).mode !== 'on') return stopped(card.stops)
        const r = repo(member.companyId)
        const content = digest([member.userId, deps.memberships.joinedAt(member.companyId, member.userId), pc.value.id, sites.value])
        const open = r.list(L.listed, member.userId).filter(q => waits(member.companyId, q))
        // Their own press decides exactly what they read; one that only asks is answered the request that covers it.
        const { id: pcId } = pc.value
        const covers = (q: BrowserAccessRequestRow) => q.deviceId === pcId && sites.value.every(s => q.sites.some(x => x.host === s.host && x.level === s.level))
        const same = open.find(q => (decides ? q.content === content : covers(q)))
        if (!same && !decides && open.length >= L.openPerMember) return refuse('conflict', W.tooMany, { code: 'BROWSER_ACCESS_LIMIT' })
        const row: BrowserAccessRequestRow = same ?? {
          id: `bar_${deps.ids.newToken().slice(0, 32)}`, userId: member.userId, sites: sites.value, deviceId: pc.value.id, content,
          state: 'pending', requestedAt: deps.clock.now(), decidedBy: null, decidedAt: null,
        }
        if (!same) r.insert(row)
        if (decides) apply(member, row, card.seen)
        return ok({ row, fresh: !same })
      })
      if (!out.ok) return out
      const { row, fresh } = out.value
      if (decides) {
        deps.policyChanged(member.companyId)
        if (!fresh) decidersReadAgain(member.companyId)
      }
      else if (fresh) {
        const admins = deps.memberships.listByCompany(member.companyId).filter(m => hasFullAccess(m.role)).map(m => m.user_id)
        tell(member.companyId, admins, `${BROWSER_ACCESS_NOTICE_PREFIX}${row.id}`, null)
      }
      return ok(viewOne(member, row.id))
    },

    /** GET /browser-access-requests: owners / admins every request (waiting ones first); anyone else their own. */
    list(member: Member): BrowserAccessRequestsView {
      const rows = repo(member.companyId).list(L.listed, hasFullAccess(member.role) ? undefined : member.userId)
      return { requests: view(member, rows.filter(r => stands(member.companyId, r))) }
    },

    /** GET /browser-access-requests/:requestId: its asker's, or an owner / admin's. */
    get(member: Member, requestId: string): Outcome<BrowserAccessRequestView> {
      const row = visible(member, requestId)
      return row ? ok(view(member, [row])[0]) : missing()
    },

    /** POST /browser-access-requests/:requestId/approve { seen } (owner / admin): all it asks for, or nothing. */
    approve(member: Member, requestId: string, body: unknown): Outcome<BrowserAccessRequestView> {
      const found = visible(member, requestId)
      if (!found) return missing()
      if (!hasFullAccess(member.role)) return refuse('forbidden', W.forbidden, { code: 'BROWSER_ACCESS_FORBIDDEN' })
      if (!isMap(body) || !exactKeys(body, ['seen']) || typeof body.seen !== 'string') return bad(W.badBody)
      const { seen } = body
      const out = whole((): Outcome<true> => { apply(member, found, seen); return ok(true) })
      if (!out.ok) return out
      deps.policyChanged(member.companyId)
      tellAsker(found, member.companyId, member.userId)
      decidersReadAgain(member.companyId)
      return ok(viewOne(member, found.id))
    },

    /** POST /browser-access-requests/:requestId/decline (owner / admin): nothing is changed. */
    decline(member: Member, requestId: string): Outcome<BrowserAccessRequestView> {
      const found = visible(member, requestId)
      if (!found) return missing()
      if (!hasFullAccess(member.role)) return refuse('forbidden', W.forbidden, { code: 'BROWSER_ACCESS_FORBIDDEN' })
      const out = whole((): Outcome<true> => (end(member.companyId, found, 'declined', member.userId) ? ok(true) : decided()))
      if (!out.ok) return out
      tellAsker(found, member.companyId, member.userId)
      decidersReadAgain(member.companyId)
      return ok(viewOne(member, found.id))
    },

    /** POST /browser-access-requests/:requestId/withdraw: its asker alone, while it waits; the owners' and admins' notice goes. */
    withdraw(member: Member, requestId: string): Outcome<BrowserAccessRequestView> {
      const found = visible(member, requestId)
      if (!found) return missing()
      if (found.userId !== member.userId) return refuse('forbidden', W.notYours, { code: 'BROWSER_ACCESS_FORBIDDEN' })
      // Its notice is deleted, not only hidden: asking and taking back in turn must not push other notices off a list.
      const told = whole((): Outcome<string[]> => end(member.companyId, found, 'withdrawn', member.userId)
        ? ok(deps.companyData.forCompany(member.companyId).notifications.removeKey(`${BROWSER_ACCESS_NOTICE_PREFIX}${found.id}`))
        : decided())
      if (!told.ok) return told
      if (told.value.length > 0) deps.noticesChanged?.(member.companyId, told.value)
      return ok(viewOne(member, found.id))
    },

    /**
     * Before a member's notices are read: one who became an owner / admin after a request was sent has its notice too
     * (whichever way they became one), once each. Nobody else is told, so reading again writes nothing more.
     */
    noticesFor(member: Member): void {
      if (!hasFullAccess(member.role)) return
      const { notifications } = deps.companyData.forCompany(member.companyId)
      const missing = repo(member.companyId).list(L.listed).filter(r => r.state === 'pending' && stands(member.companyId, r))
        .map(r => `${BROWSER_ACCESS_NOTICE_PREFIX}${r.id}`).filter(key => !notifications.usersWithKey(key).includes(member.userId))
      if (missing.length > 0) notifications.insert(missing.map(key => noticeRow(member.userId, key, null, deps.clock.now())))
    },

    /**
     * The inbox's notice of a request (its text, and which request a screen opens), built when read (null: not this service's, or not shown): the owners' and
     * admins' only while it waits; the asker's own once it is decided. `words`: for an app that has the card; `text`: for any.
     */
    notice(member: Member, dedupeKey: string | null): { text: string; words: string; requestId: string; state: BrowserAccessRequestState } | null {
      const m = dedupeKey ? NOTICE_RE.exec(dedupeKey) : null
      const row = m ? visible(member, m[2]) : null
      if (!m || !row) return null
      const nameOf = (id: string) => namesOf(member.companyId, [id])(id) ?? W.someone
      const sites = W.sites(row.sites.map(s => s.host))
      const say = (words: string, text = words) => ({ text, words, requestId: row.id, state: row.state })
      if (!m[1]) {
        if (!hasFullAccess(member.role) || !waits(member.companyId, row)) return null
        const words = W.notice(nameOf(row.userId), sites)
        return say(words, words + W.noticeOldApp)
      }
      if (row.userId !== member.userId || !row.decidedBy) return null
      if (row.state === 'applied') return say(W.appliedNotice(sites))
      return row.state === 'declined' ? say(W.declinedNotice(sites, nameOf(row.decidedBy))) : null
    },
  }
}

export type BrowserAccessRequestService = ReturnType<typeof createBrowserAccessRequestService>
