/**
 * 「会社で使えるようにする」 (owner decision 2026-12-23, ブラウザの「初回の見本から2周目の自動まで」 step 1): a member's own
 * Skill draft, made from their recordings (services/browser-skill-drafts.ts), becomes a company Skill —
 * `.claude/skills/<name>` with its `SKILL.md` and `browser.yaml` — approved for 「ブラウザ操作」 (services/browser-skills.ts).
 * **The server is the authority**:
 *
 * - **Who decides**: an owner / admin. Their own press on their own draft **is** the approval (owner decision 1): the server
 *   writes and approves in the same answer. Anyone else's press sends one request; every owner and admin is told once
 *   (the inbox), and one press of one of them on 「Skill の承認」 writes and approves it. Nobody else can approve, and the
 *   person's press reaches the server only through the app's own button (the consultation AI has no route here).
 * - **What is written is what was read**: the request holds the draft's `name`, `browser.yaml` and `SKILL.md` at the
 *   version the person pressed for (`expectedVersion`, compare-and-set on the draft) and never changes (DB trigger). The
 *   approver reads exactly those texts; the server writes exactly those, and approves exactly that `browser.yaml`'s hash.
 *   `browser.yaml` was checked no wider than the recordings when the draft was saved (services/browser-skill-drafts.ts).
 * - **Replaces only its own**: a company Skill of that name already there refuses (`taken`), before and at the write, unless
 *   it is still exactly what this draft's last approved request wrote — then the draft put right takes its place.
 * - **Once**: the state moves by compare-and-set (pending → writing → approved; one approver wins). A press that stopped
 *   halfway leaves `writing`: after a few minutes another press takes it again, and a Skill already written exactly so is
 *   `same` (approved without writing twice). A write that failed puts the request back to pending and says so.
 * - **Seen by**: the sender (their own) and owners / admins (every one). Anyone else: the same 404 as none.
 * - **The approval's mode**: the approver picks 「毎回確かめる」 (`per_run`) or 「前もって承認」 (`pre_approved`); an owner /
 *   admin's own press is `pre_approved`. Either way the Skill's first run shows its card once (`filesSeen` null): the first
 *   real run is when the steps written by the AI are seen working.
 */
import { browserSkillDomainProblem, browserSkillPathOf, browserSkillWriteLine, parseBrowserSkillDeclaration } from '../../shared/core/browser-skill'
import { BROWSER_SKILL_APPROVAL_MODES, type BrowserSkillApprovalMode } from '../../shared/types/browser-skills'
import type { BrowserSkillRequestPerson, BrowserSkillRequestsView, BrowserSkillRequestView } from '../../shared/types/browser-skill-requests'
import type { AccountDirectory } from '../ports/accounts'
import type { BrowserSkillFiles, BrowserSkillRequestRepository, BrowserSkillRequestRow, BrowserSkillWriter } from '../ports/browser-skill-requests'
import type { Clock, IdGenerator } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { Transactions } from '../ports/transactions'
import { logError, logId } from '../lib/error-log'
import { hasFullAccess, type Member } from './access'
import type { BrowserSkillDraftService } from './browser-skill-drafts'
import { ok, refuse, type Outcome, type Refusal } from './outcome'

export interface BrowserSkillRequestDeps {
  companyData: CompanyDataSource
  clock: Clock
  ids: IdGenerator
  transactions: Transactions
  memberships: Pick<MembershipRepository, 'listByCompany'>
  accounts: Pick<AccountDirectory, 'byIds'>
  /** The author's own draft (its own 404 for anyone else's). */
  drafts: Pick<BrowserSkillDraftService, 'get' | 'stoppedIn'>
  /**
   * Judge the Skill as the server reads it now against exactly this `browser.yaml` (services/browser-skills.ts
   * `approvalOfWritten`): the approval's insert, for the caller to run inside its own transaction, or why not.
   */
  approvalOfWritten(approver: Member, skillPath: string, declaration: string): Promise<Outcome<(mode: BrowserSkillApprovalMode) => void>>
  /** The company repository's writer (adapters/browser-skill-writer.ts), for a company with the shared folder. */
  gitWriter: BrowserSkillWriter
  /** Whether the company has the shared folder (else its Skills live on the shelf). */
  hasCompanyFolder(companyId: string): boolean
  /** The Skill shelf's publish (services/skill-shelf.ts), with the approver's authority. */
  publish(member: Member, body: unknown): Outcome<unknown>
  /** The domains the company registered for 「ブラウザ操作」 now. */
  registeredHosts(companyId: string): string[]
  /** Tell these members' apps to read their notices again. */
  noticesChanged?(companyId: string, userIds: string[]): void
}

export const BROWSER_SKILL_REQUEST_LIMITS = Object.freeze({
  /** Open requests one member has at once. */
  openPerMember: 10,
  /** Requests a list answers: every open one first (each member has at most `openPerMember`), then the latest decided. */
  listed: 500,
  /**
   * A `writing` request older than this was left behind by a press that stopped: another press may take it. Well past the
   * worst write (the company lock's wait, then up to 5 push attempts of 5 minutes each); a holder taken over can no longer
   * approve anyway (its compare-and-set on `writing_at` fails inside the approval's transaction).
   */
  staleWritingMs: 60 * 60 * 1000,
  /** A declined or replaced request's copied texts are emptied this many days after it closed (the drafts' own 30). */
  textDays: 30,
})
const L = BROWSER_SKILL_REQUEST_LIMITS

/** The admins' notice rides the admin-only browser kind, like 「Skill の承認」's own (shared/types/notifications.ts). */
export const BROWSER_SKILL_REQUEST_NOTICE_KIND = 'browser_shape_changed'
export const BROWSER_SKILL_REQUEST_NOTICE_PREFIX = 'browser_skill_request:'
const NOTICE_RE = /^browser_skill_request:(bq_[0-9a-f]{32})$/
/** The sender's notice once an owner / admin decided (`approved` / `declined`): the same kind, shown to the sender only. */
const DONE_RE = /^browser_skill_request:done:(bq_[0-9a-f]{32})$/

export const BROWSER_SKILL_REQUEST_WORDS = Object.freeze({
  notFound: 'このお願いは見つかりません。',
  draftChanged: '手順の下書きが、見ている間に直されました。読み直してから、もう一度押してください。',
  noSteps: '手順の文がまだありません。AI に手順を書いてもらってから、もう一度押してください。',
  badDeclaration: '手順の下書きの書き込み先が読めません。AI に下書きを作り直してもらってください。',
  taken: (name: string) => `会社には、もう「${name}」という Skill があります。AI に別の名前を付けてもらってから、もう一度押してください。`,
  changedSince: (name: string) => `会社の「${name}」は、前に入れた時と中身が変わっています（ほかの人が直したなど）。消さないように、入れ替えていません。AI に別の名前を付けてもらってから、もう一度押してください。`,
  cannotTell: '会社の Skill の置き場を確かめられませんでした。少し待ってから、もう一度押してください。',
  tooMany: `管理者に見てもらっているお願いが${L.openPerMember}件あります。確かめてもらうまで、少し待ってください。`,
  forbidden: '会社で使えるようにするかを決められるのは、オーナーと管理者だけです。',
  decided: 'このお願いは、もう決まっています。',
  busy: 'ほかの管理者が、いまこのお願いを進めています。少し待ってから読み直してください。',
  notRegistered: (domain: string) => `サイト「${domain}」が、まだ会社のブラウザ操作の一覧にありません。先にサイトを足してから、もう一度押してください。`,
  writeFailed: '会社の Skill の置き場に書き込めませんでした。何も変えていません。少し待ってから、もう一度押してください。',
  approveFailed: '手順は会社の置き場に置きましたが、承認を記録できませんでした。「Skill の承認」で、この Skill を承認してください。',
  /** Beside a write, for whoever decides: what the sender's own recordings said when they asked. */
  stopped: Object.freeze({
    stopped: '（実演では、送る前に止めています。サイトが受け付けるかは確かめていません）',
    unknown: '（実演の記録に読めないものがあり、実演で送ったかを確かめられません）',
  }),
  badBody: '頼み方の形が正しくありません。',
  approvedNotice: (name: string) => `ブラウザ操作：手順「${name}」が会社で使えるようになりました。次からは相談で頼むと、AI がこの手順で進めます`,
  declinedNotice: (name: string, who: string) => `ブラウザ操作：手順「${name}」は、${who}さんが見送りました。何を直せばよいか${who}さんに聞いてから、相談で AI に直してもらって、もう一度［会社で使えるようにする］を押してください`,
  notice: (who: string, name: string, domain: string) =>
    `ブラウザ操作：${who}さんが、手順「${name}」（サイト「${domain}」）を会社で使えるようにしたいと頼んでいます。管理画面の「Skill の承認」で中身を確かめて、［会社で使えるようにする］を押してください`,
})
const W = BROWSER_SKILL_REQUEST_WORDS

const REQUEST_ID_RE = /^bq_[0-9a-f]{32}$/
const DRAFT_ID_RE = /^bd_[0-9a-f]{32}$/
const HASH_RE = /^sha256:[0-9a-f]{64}$/
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const exactKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every(k => Object.prototype.hasOwnProperty.call(o, k))

export function createBrowserSkillRequestService(deps: BrowserSkillRequestDeps) {
  // Where a company's Skills live: its repository, or the shelf when it has no shared folder.
  const shelfWriter = shelfBrowserSkillWriter({ companyData: deps.companyData, publish: deps.publish })
  const writer: BrowserSkillWriter = {
    writeCompanySkill: (approver, files, earlier) => (deps.hasCompanyFolder(approver.companyId) ? deps.gitWriter : shelfWriter).writeCompanySkill(approver, files, earlier),
    companySkillTaken: (companyId, name, earlier) => (deps.hasCompanyFolder(companyId) ? deps.gitWriter : shelfWriter).companySkillTaken(companyId, name, earlier),
  }
  const repo = (companyId: string): BrowserSkillRequestRepository => deps.companyData.forCompany(companyId).browserSkillRequests
  const missing = (): Refusal => refuse('not-found', W.notFound, { code: 'BROWSER_SKILL_REQUEST_NOT_FOUND' })
  const bad = (): Refusal => refuse('bad-request', W.badBody, { code: 'BROWSER_SKILL_REQUEST_BAD' })
  const forbidden = (): Refusal => refuse('forbidden', W.forbidden, { code: 'BROWSER_SKILL_REQUEST_FORBIDDEN' })

  /** What this draft's last approved request wrote under this name (null: none) — the one thing a new version may replace. */
  const earlierOf = (companyId: string, of: { userId: string; draftId: string; name: string }): BrowserSkillFiles | null =>
    repo(companyId).decidedOf(of.userId, [of.draftId]).filter(r => r.state === 'approved' && r.name === of.name).at(-1) ?? null
  const taken = (name: string, earlier: BrowserSkillFiles | null): Refusal =>
    refuse('conflict', earlier ? W.changedSince(name) : W.taken(name), { code: 'BROWSER_SKILL_REQUEST_TAKEN' })

  /** Names as the company knows them now (null: no longer a member). */
  function people(companyId: string, ids: string[]): (id: string) => BrowserSkillRequestPerson {
    const members = new Set(deps.memberships.listByCompany(companyId).map(m => m.user_id))
    const accounts = deps.accounts.byIds([...new Set(ids)])
    return id => ({ userId: id, name: members.has(id) ? accounts.get(id)?.name ?? null : null })
  }

  function view(member: Member, r: BrowserSkillRequestRow, person: (id: string) => BrowserSkillRequestPerson): BrowserSkillRequestView {
    const open = r.state === 'pending' || r.state === 'writing'
    const parsed = open ? parseBrowserSkillDeclaration(r.declaration) : null
    const d = parsed?.ok ? parsed.declaration : null
    return {
      id: r.id, draftId: r.draftId, version: r.version, name: r.name, domain: r.domain, skillPath: browserSkillPathOf(null, r.name), state: r.state,
      requestedBy: person(r.userId), requestedAt: r.requestedAt,
      // What it asks to write, as 「Skill の承認」 shows a declaration — only while it waits for a decision.
      writes: d ? d.writes.map((w, i) => { const s = r.stopped?.[i]; return `${browserSkillWriteLine(w)}${s ? W.stopped[s] : ''}` }) : [], neverRead: d ? [...d.neverRead] : [], afterRead: d ? [...d.afterRead] : [],
      accountMarker: d?.accountMarker?.meta ?? null,
      declaration: open ? r.declaration : '', steps: open ? r.steps : '',
      domainRegistered: browserSkillDomainProblem({ domain: r.domain }, deps.registeredHosts(member.companyId)) === null,
      decidedBy: r.decidedBy ? person(r.decidedBy) : null, decidedAt: r.decidedAt, mode: r.mode, mine: r.userId === member.userId,
      ...(open && earlierOf(member.companyId, r) ? { replaces: true as const } : {}),
    }
  }
  const viewOne = (member: Member, r: BrowserSkillRequestRow) =>
    view(member, r, people(member.companyId, [r.userId, ...(r.decidedBy ? [r.decidedBy] : [])]))

  /** The request when the reader sent it or is an owner / admin; else the one 404. */
  function visible(member: Member, requestId: unknown): BrowserSkillRequestRow | null {
    if (typeof requestId !== 'string' || !REQUEST_ID_RE.test(requestId)) return null
    const row = repo(member.companyId).byId(requestId)
    return row && (row.userId === member.userId || hasFullAccess(member.role)) ? row : null
  }

  /** Every owner and admin but `except`, told once per request (the notice's key). */
  function tellAdmins(companyId: string, requestId: string, except: string): void {
    try {
      const admins = deps.memberships.listByCompany(companyId).filter(m => hasFullAccess(m.role) && m.user_id !== except).map(m => m.user_id)
      if (admins.length === 0) return
      const now = deps.clock.now()
      const written = deps.companyData.forCompany(companyId).notifications.insert(admins.map(userId => ({
        id: deps.ids.newId(), userId, kind: BROWSER_SKILL_REQUEST_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: null, actorKind: null,
        dedupeKey: `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}${requestId}`, createdAt: now, readAt: null,
      })))
      if (written.length > 0) deps.noticesChanged?.(companyId, admins)
    } catch (err) {
      logError('browser-skill-requests', 'Telling owners and admins failed', err, { company: logId(companyId) })
    }
  }

  /** The sender, told once that an owner / admin decided (not when they decided it themselves). */
  function tellSender(companyId: string, row: BrowserSkillRequestRow, by: string): void {
    if (row.userId === by) return
    try {
      const written = deps.companyData.forCompany(companyId).notifications.insert([{
        id: deps.ids.newId(), userId: row.userId, kind: BROWSER_SKILL_REQUEST_NOTICE_KIND, recordId: '', recordVersion: 0, action: '', actorId: by, actorKind: null,
        dedupeKey: `${BROWSER_SKILL_REQUEST_NOTICE_PREFIX}done:${row.id}`, createdAt: deps.clock.now(), readAt: null,
      }])
      if (written.length > 0) deps.noticesChanged?.(companyId, [row.userId])
    } catch (err) {
      logError('browser-skill-requests', 'Telling the sender failed', err, { company: logId(companyId) })
    }
  }

  /**
   * The write and the approval of a request this approver holds (`writing` since `writingAt`): written (or already exactly
   * so), judged, then — in one transaction, the approver read again first — the compare-and-set to `approved` and the
   * approval's insert together: a holder taken over meanwhile adds nothing. Anything else puts it back to pending.
   */
  async function writeAndApprove(approver: Member, row: BrowserSkillRequestRow, writingAt: string, mode: BrowserSkillApprovalMode, standsNow: () => boolean): Promise<Outcome<BrowserSkillRequestView>> {
    const r = repo(approver.companyId)
    const back = (refusal: Refusal): Refusal => { r.release(row.id, writingAt); return refusal }
    if (browserSkillDomainProblem({ domain: row.domain }, deps.registeredHosts(approver.companyId)) !== null) {
      return back(refuse('conflict', W.notRegistered(row.domain), { code: 'BROWSER_SKILL_DOMAIN_NOT_REGISTERED' }))
    }
    // Read again after the awaits that brought us here, before anything is pushed.
    if (!standsNow()) return back(forbidden())
    const earlier = earlierOf(approver.companyId, row)
    let written: Awaited<ReturnType<BrowserSkillWriter['writeCompanySkill']>>
    try {
      written = await writer.writeCompanySkill(approver, { name: row.name, steps: row.steps, declaration: row.declaration }, earlier)
    } catch (err) {
      logError('browser-skill-requests', 'Writing a company Skill failed', err, { company: logId(approver.companyId) })
      return back(refuse('unavailable', W.writeFailed, { code: 'BROWSER_SKILL_REQUEST_WRITE_FAILED' }))
    }
    if (written === 'taken') return back(taken(row.name, earlier))
    const approval = await deps.approvalOfWritten(approver, browserSkillPathOf(null, row.name), row.declaration)
    // The Skill stands (written or already so) but cannot be approved as asked: 「Skill の承認」 shows it waiting.
    if (!approval.ok) return back(refuse('conflict', W.approveFailed, { code: 'BROWSER_SKILL_REQUEST_APPROVE_FAILED' }))
    const done = deps.transactions.run((): Outcome<true> => {
      if (!standsNow()) return forbidden()
      if (!r.approve(row.id, writingAt, approver.userId, deps.clock.now(), mode)) return refuse('conflict', W.busy, { code: 'BROWSER_SKILL_REQUEST_BUSY' })
      approval.value(mode)
      return ok(true)
    })
    if (!done.ok) {
      // Taken over: the newer holder answers. Otherwise it waits again, as before the press.
      if (done.body.code !== 'BROWSER_SKILL_REQUEST_BUSY') r.release(row.id, writingAt)
      return done
    }
    tellSender(approver.companyId, row, approver.userId)
    return ok(viewOne(approver, r.byId(row.id) as BrowserSkillRequestRow))
  }

  return {
    /**
     * POST /browser-skill-drafts/:draftId/company { expectedVersion }: the person's press of ［会社で使えるようにする］ on
     * their own draft. An owner / admin: written and approved now. Anyone else: one request to the owners and admins.
     */
    async ask(member: Member, draftId: string, body: unknown, standsNow: () => boolean): Promise<Outcome<BrowserSkillRequestView>> {
      if (!DRAFT_ID_RE.test(draftId)) return missing()
      if (!isMap(body) || !exactKeys(body, ['expectedVersion']) || typeof body.expectedVersion !== 'string' || !HASH_RE.test(body.expectedVersion)) return bad()
      const got = deps.drafts.get(member, draftId)
      if (!got.ok) return got
      const draft = got.value
      if (draft.version !== body.expectedVersion) return refuse('conflict', W.draftChanged, { code: 'BROWSER_SKILL_DRAFT_CHANGED', version: draft.version })
      if (draft.steps.trim() === '') return refuse('conflict', W.noSteps, { code: 'BROWSER_SKILL_REQUEST_NO_STEPS' })
      const parsed = parseBrowserSkillDeclaration(draft.declaration)
      if (!parsed.ok) return refuse('conflict', W.badDeclaration, { code: 'BROWSER_SKILL_DRAFT_BAD_DECLARATION' })
      const earlier = earlierOf(member.companyId, { userId: member.userId, draftId: draft.id, name: draft.name })
      const standing = await writer.companySkillTaken(member.companyId, draft.name, earlier)
      if (standing === null) return refuse('unavailable', W.cannotTell, { code: 'BROWSER_SKILL_REQUEST_CANNOT_TELL' })
      if (standing) return taken(draft.name, earlier)
      // The fact alone goes to whoever decides, as it stands now (never what a recording holds): the approved Skill then runs as
      // it is declared, whatever was stopped (services/browser-skill-drafts.ts `stoppedIn`).
      const stopped = deps.drafts.stoppedIn(member, parsed.declaration)
      const self = hasFullAccess(member.role)
      const at = deps.clock.now()
      const id = `bq_${deps.ids.newToken().slice(0, 32)}`
      const inserted = deps.transactions.run((): Outcome<BrowserSkillRequestRow> => {
        const r = repo(member.companyId)
        const open = r.openOf(member.userId, draft.name)
        if (open && open.state === 'writing') return refuse('conflict', W.busy, { code: 'BROWSER_SKILL_REQUEST_BUSY' })
        if (open) r.replace(open.id, at)
        else if (r.openCount(member.userId) >= L.openPerMember) return refuse('conflict', W.tooMany, { code: 'BROWSER_SKILL_REQUEST_LIMIT' })
        const row: BrowserSkillRequestRow = {
          id, userId: member.userId, draftId: draft.id, name: draft.name, domain: draft.domain, declaration: draft.declaration,
          steps: draft.steps, version: draft.version, requestedAt: at,
          // An owner / admin's own press holds it for their write right away (no one else is told).
          state: self ? 'writing' : 'pending', writingAt: self ? at : null, decidedBy: null, decidedAt: null, mode: null, closedAt: null,
          stopped: stopped.some(s => s !== null) ? stopped : null,
        }
        r.insert(row)
        return ok(row)
      })
      if (!inserted.ok) return inserted
      if (!self) {
        tellAdmins(member.companyId, id, member.userId)
        return ok(viewOne(member, inserted.value))
      }
      return writeAndApprove(member, inserted.value, at, 'pre_approved', standsNow)
    },

    /** GET /browser-skill-requests: owners / admins every request (newest first); anyone else their own. */
    list(member: Member): Outcome<BrowserSkillRequestsView> {
      const rows = repo(member.companyId).list(L.listed, hasFullAccess(member.role) ? undefined : member.userId)
      const person = people(member.companyId, rows.flatMap(r => (r.decidedBy ? [r.userId, r.decidedBy] : [r.userId])))
      return ok({ requests: rows.map(r => view(member, r, person)) })
    },

    /** GET /browser-skill-requests/:requestId: its sender's, or an owner / admin's. */
    get(member: Member, requestId: string): Outcome<BrowserSkillRequestView> {
      const row = visible(member, requestId)
      return row ? ok(viewOne(member, row)) : missing()
    },

    /** POST /browser-skill-requests/:requestId/approve { mode } (owner / admin): write the Skill and approve it. */
    async approve(member: Member, requestId: string, body: unknown, standsNow: () => boolean): Promise<Outcome<BrowserSkillRequestView>> {
      if (!hasFullAccess(member.role)) return visible(member, requestId) ? forbidden() : missing()
      const row = visible(member, requestId)
      if (!row) return missing()
      if (!isMap(body) || !exactKeys(body, ['mode']) || !(BROWSER_SKILL_APPROVAL_MODES as readonly unknown[]).includes(body.mode)) return bad()
      if (row.state !== 'pending' && row.state !== 'writing') return refuse('conflict', W.decided, { code: 'BROWSER_SKILL_REQUEST_DECIDED' })
      const atMs = deps.clock.nowMs()
      const at = new Date(atMs).toISOString()
      if (!repo(member.companyId).claim(row.id, at, new Date(atMs - L.staleWritingMs).toISOString())) {
        return refuse('conflict', W.busy, { code: 'BROWSER_SKILL_REQUEST_BUSY' })
      }
      return writeAndApprove(member, row, at, body.mode as BrowserSkillApprovalMode, standsNow)
    },

    /** POST /browser-skill-requests/:requestId/decline (owner / admin): nothing is written. */
    decline(member: Member, requestId: string): Outcome<BrowserSkillRequestView> {
      if (!hasFullAccess(member.role)) return visible(member, requestId) ? forbidden() : missing()
      const row = visible(member, requestId)
      if (!row) return missing()
      if (!repo(member.companyId).decline(row.id, member.userId, deps.clock.now())) {
        return refuse('conflict', row.state === 'writing' ? W.busy : W.decided, { code: row.state === 'writing' ? 'BROWSER_SKILL_REQUEST_BUSY' : 'BROWSER_SKILL_REQUEST_DECIDED' })
      }
      tellSender(member.companyId, row, member.userId)
      return ok(viewOne(member, repo(member.companyId).byId(row.id) as BrowserSkillRequestRow))
    },

    /** The server clock: a declined or replaced request's copied texts, 30 days after it closed, are emptied; how many. */
    clearClosed(companyId: string): number {
      return repo(companyId).clearClosedTexts(new Date(deps.clock.nowMs() - L.textDays * 86_400_000).toISOString())
    },

    /**
     * The inbox's text of a request's notice, built when read: the admins' (owners / admins, while it is still open), or the
     * sender's own once decided (`done:`; the sender alone). Else not shown.
     */
    /** Whether an admin-browser notice's key is one of this service's (the inbox asks `noticeText` then). */
    ownsNotice(dedupeKey: string | null): boolean {
      return dedupeKey?.startsWith(BROWSER_SKILL_REQUEST_NOTICE_PREFIX) ?? false
    },

    noticeText(member: Member, dedupeKey: string | null): string | null {
      if (!dedupeKey) return null
      const done = DONE_RE.exec(dedupeKey)
      if (done) {
        // The sender's own notice: theirs alone, while the decision stands.
        const row = repo(member.companyId).byId(done[1])
        if (!row || row.userId !== member.userId) return null
        if (row.state === 'approved') return W.approvedNotice(row.name)
        if (row.state === 'declined') return W.declinedNotice(row.name, people(member.companyId, [row.decidedBy as string])(row.decidedBy as string).name ?? '管理者')
        return null
      }
      if (!hasFullAccess(member.role)) return null
      const m = NOTICE_RE.exec(dedupeKey)
      if (!m) return null
      const row = repo(member.companyId).byId(m[1])
      if (!row || (row.state !== 'pending' && row.state !== 'writing')) return null
      const who = people(member.companyId, [row.userId])(row.userId).name ?? '以前のメンバー'
      return W.notice(who, row.name, row.domain)
    },
  }
}

export type BrowserSkillRequestService = ReturnType<typeof createBrowserSkillRequestService>


/**
 * The Skill shelf's half of `BrowserSkillWriter` (a company without the shared folder): the company's Skill item `<name>`
 * published with the approver's authority (the shelf's own checks — names, sizes, secrets, who may publish — apply). An item
 * already holding exactly these two files as its current version is `same`; one holding exactly the `earlier` two gets these
 * as its next version; any other is left as it is.
 */
export function shelfBrowserSkillWriter(deps: {
  companyData: CompanyDataSource
  publish(member: Member, body: unknown): Outcome<unknown>
}): BrowserSkillWriter {
  const STEPS = 'SKILL.md'
  const DECLARATION = 'browser.yaml'
  const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64')
  const itemOf = (companyId: string, name: string) => deps.companyData.forCompany(companyId).skillShelf.itemAt('skill', null, name)
  type Item = NonNullable<ReturnType<typeof itemOf>>
  const holdsExactly = (companyId: string, item: Item, files: BrowserSkillFiles): boolean => {
    const stored = item.currentVersion ? deps.companyData.forCompany(companyId).skillShelf.versionFiles(item.id, item.currentVersion) : null
    const want = new Map([[STEPS, b64(files.steps)], [DECLARATION, b64(files.declaration)]])
    return !!stored && stored.length === want.size && stored.every(f => want.get(f.path) === f.base64)
  }
  return {
    async writeCompanySkill(approver, files, earlier = null) {
      const companyId = approver.companyId
      const there = itemOf(companyId, files.name)
      if (there) {
        if (holdsExactly(companyId, there, files)) return 'same'
        if (!earlier || !holdsExactly(companyId, there, earlier)) return 'taken'
      }
      const published = deps.publish(approver, {
        kind: 'skill', departmentId: null, name: files.name, expectedVersion: there?.currentVersion ?? null,
        files: [{ path: STEPS, base64: b64(files.steps) }, { path: DECLARATION, base64: b64(files.declaration) }],
      })
      if (published.ok) return 'written'
      // Someone published to that name in between: nothing of ours was written.
      if (published.body.code === 'SHELF_VERSION_CHANGED') return 'taken'
      throw new Error(`Shelf publish refused: ${String(published.body.code)}`)
    },
    async companySkillTaken(companyId, name, earlier = null) {
      const there = itemOf(companyId, name)
      return there !== null && (!earlier || !holdsExactly(companyId, there, earlier))
    },
  }
}
