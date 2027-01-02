/**
 * Integration Test: the permission matrix — every API route × every kind of caller.
 *
 * Callers: the company's owner, an admin, a plain member, a department manager
 * (a member who manages 営業部), an outsider (signed in, owner of another
 * company) and a signed-out request. Server operators (OPERATOR_USER_IDS, who
 * may create companies) are nobody, except on rows that name them. For each route the matrix states the
 * status code each of them gets; a guard that is removed or loosened changes
 * a 401 / 403 / 404 into something else and fails the row.
 *
 * Routes are read from the real application (src/app.ts, the one index.ts
 * serves): a route that is not in the matrix fails the test, so a new
 * endpoint is placed in the matrix the day it is added.
 *
 * Requests are chosen so an allowed caller passes the guard without changing
 * anything another row depends on: an invalid body (400: the check order is
 * who → body → rules), a missing target (404 after the role check), or a
 * target the endpoint refuses for its own reason (a department that holds a
 * private folder cannot be deleted). Where the guard depends on the target
 * (a manager inside / outside their department) the route has a row per case.
 *
 * What each refusal means is the route's rule, not this file's: 401 no
 * session, 403 wrong role, 404 not a member (a non-member learns nothing about
 * the company) or a private folder the caller cannot read (private-folders.md:
 * its name never leaks). Git over HTTP is checked here on the advertisement and
 * HEAD; who may push what is git-http-access.test.ts and the push checker's
 * tests. The key broker's relay takes a token, never a session.
 *
 * Cross-company axis (multi-tenant foundation 案 A, `.claude/rules/server.md`
 * "Company handle"): every route that takes an object id is also called by
 * the owner of this company with an object of ANOTHER company (department,
 * rule, scope, private folder, member, sandbox override, emergency stop, key,
 * relay service, token, invitation) in this company's URL. The answer must be
 * exactly the answer for an id that does not exist (status and body), and
 * nothing of the other company may change. A new route with an object id that
 * has no cross-company row fails the test (or is listed in NOT_OBJECT_IDS
 * with its reason).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { randomBytes } from 'crypto'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const USER_HEADER = 'x-matrix-user'

vi.mock('../../src/lib/auth', async () => {
  const Database = (await import('better-sqlite3')).default
  const { join: joinPath } = await import('path')
  return {
    authDb: new Database(joinPath(process.env.DATA_DIR!, 'auth.sqlite')),
    getUserFromRequest: vi.fn().mockImplementation(async (req: Request) => {
      const id = req.headers.get('x-matrix-user')
      return id ? { id, email: `${id}@example.com`, name: id, image: null, emailVerified: true } : null
    }),
    getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
      new Map(ids.map(id => [id, { email: `${id}@example.com`, name: id }]))),
    auth: {
      handler: vi.fn().mockImplementation(async () => new Response('{}', { status: 200 })),
      api: { getSession: vi.fn().mockResolvedValue(null) },
    },
  }
})

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

const ROLES = ['owner', 'admin', 'member', 'manager', 'outsider', 'signedOut'] as const
type Role = typeof ROLES[number]
const USER: Record<Exclude<Role, 'signedOut'>, string> = {
  owner: 'pm-owner', admin: 'pm-admin', member: 'pm-member', manager: 'pm-manager', outsider: 'pm-outsider',
}

/** Ids made while seeding, used to build the URLs. */
interface World {
  co: string
  sales: string // 営業部, managed by the manager; holds the private folder
  accounting: string // 経理部, no manager
  privateScope: string // 営業部/評価 (owner, admin, manager can read; the member cannot)
  /** 営業部/人事面談: owners / admins only — the 営業部 manager does not read it, so may not know of it (owner decision 2026-12-13). */
  hiddenScope: string
  /** A received (waiting) holding item of that private folder: its reviewers are owner, admin and the manager. */
  holdingItem: string
  salesScope: string
  salesRule: string
  salesEveryoneRule: string
  accountingScope: string
  accountingRule: string
  accountingEveryoneRule: string
  companyScope: string
  key: string
  memberToken: string
  invitationToken: string
  /** Objects of ANOTHER company (the outsider's), for the cross-company axis. */
  other: {
    co: string
    department: string
    scope: string
    rule: string
    privateScope: string
    privateName: string
    member: string
    stop: string
    key: string
    relayService: string
    token: string
    invitation: string
    record: string
    recordToken: string
    /** A plugin package available only to the other company, installed there. */
    plugin: string
    /** An operation record (操作の控え) of the other company. */
    operation: string
    googleGrant: string
    sharedDrive: string
    /** An approval request of the other company. */
    approval: string
    /** A waiver of a rule's OK (「OK を省く」) of the other company. */
    okWaiver: string
    /** A mail draft of the other company's member (outbound-mail.md). */
    outboundMail: string
    /** An absence of the other company's member (代わりの人). */
    absence: string
    /** A group (見える人のまとまり) of the other company, with its member in it. */
    group: string
    /** An execution run of the other company's member, with an operation of unknown result (records.md "Execution runs"). */
    aiRun: string
    /** A question of the other company's member (run-questions.ts), open with this very caller: only the company keeps it from them. */
    runQuestion: string
    /** A 「仕事の説明」 of the other company with this very caller on its list, handed over once: only the company keeps it from them. */
    workStory: string
    /** A Skill on the other company's shelf (plugins.md "The Skill shelf"). */
    shelfItem: string
    shelfRequest: string
    /** A scheduled job of the other company, approved, its member responsible (jobs.md). */
    job: string
    /** A Google Picker pick ticket of the other company's member (google-drive.md). */
    pickTicket: string
    driveConfirmation: string
    trustedFolder: string
    viewPick: string
    /** A 「ブラウザ操作」 plan of the other company's member, approved, and its permitted execution (agent-browser.md). */
    browserPlan: string
    browserExecution: string
    /** A plan of an opened line of the other company's member, claimed, and its running execution (agent-browser.md "Plans of opened lines on the server"). */
    browserLinePlan: string
    browserLineExecution: string
    /** A frames run of the other company's member, open, with a write permitted (agent-browser.md "Writes within frames"). */
    browserFrameRun: string
    /** An application of the other company's member, drafted (services/browser-requests.ts). */
    browserRequest: string
    /** A PC registration of the other company's member, pending (agent-browser.md "This PC's registration"). */
    browserDevice: string
    /** A 「ブラウザ操作」 recording the other company's member sent (agent-browser.md "Recording"). */
    browserRecording: string
    /** A read send the other company's member kept (services/browser-read-sends.ts). */
    browserReadSend: string
    /** A Skill draft the other company's member made from their recording (agent-browser.md "A Skill's draft from a recording"). */
    browserSkillDraft: string
    browserSkillRequest: string
    browserAccessRequest: string
    /** An operator run of the other company's member, running (agent-browser.md "The operator's window tools"). */
    browserRun: string
    reminder: string
    siteWatch: string
    /** A holding ticket and item of the other company's member (private-folders.md "Holding: the member's upload"). */
    holdingTicket: string
    holdingItem: string
    /** A received (waiting) item of the other company's private folder (private-folders.md "Holding: review"). */
    holdingWaiting: string
    /** A webhook endpoint of the other company (webhooks.md). */
    webhookEndpoint: string
    /** An outside work of the other company (outside-works.md). */
    outsideWork: string
  }
}

interface Req { path: string; body?: unknown; query?: string }
/** Expected status for [owner, admin, member, manager, outsider, signedOut]. */
type Expect = [number, number, number, number, number, number]
interface Row {
  route: string; why?: string; req: (w: World) => Req; expect: Expect
  /** Callers listed in OPERATOR_USER_IDS (server operators) while this row runs; nobody otherwise. */
  operators?: Array<Exclude<Role, 'signedOut'>>
}

const r = (route: string, req: (w: World) => Req, expect: Expect, why?: string, operators?: Row['operators']): Row => ({ route, req, expect, why, operators })
const C = (w: World) => `/api/companies/${w.co}`

const ALL_SIGNED_IN: Expect = [200, 200, 200, 200, 200, 401]
const MEMBERS: Expect = [200, 200, 200, 200, 404, 401]

const NO_SUCH_JOB = `job.${'0'.repeat(32)}`
const NO_SUCH_PLAN = `bp_${'0'.repeat(32)}`
const NO_SUCH_EXECUTION = `bx_${'0'.repeat(32)}`
const OTHER_JOB = `job.${'e'.repeat(32)}`
const NO_SUCH_OCC = `occ.${'0'.repeat(32)}`
const OTHER_OCC = `occ.${'b'.repeat(32)}`
const NO_SUCH_CANDIDATE = `jc.${'0'.repeat(32)}`
const NO_SUCH_PROPOSAL = `jp.${'0'.repeat(32)}`
/** The other company's candidate and proposal, made by this company's owner (who is also there): the cross axis's worst case. */
const OTHER_CANDIDATE = `jc.${'e'.repeat(32)}`
/** A well-formed change from the card (revise): the cross-tenant rows must reach the candidate lookup, not the body check. */
const REVISE_INPUT = {
  skill: 'weekly', trigger: { every: 'day', at: '09:00', businessDaysOnly: false }, check: { kind: 'new_meetings' }, reads: [], deliverable: null,
  readRecords: false, mailDrafts: false, minutes: 15, missed: { policy: 'skip', expiresAfterMinutes: 1440 },
}
const OTHER_PROPOSAL = `jp.${'e'.repeat(32)}`
/** A 任せた仕事 of the other company, asked by this company's owner (who is also there): the cross axis's worst case. */
const OTHER_WORK = `wk_${'e'.repeat(32)}`
const NO_SUCH_WORK = `wk_${'0'.repeat(32)}`
const OTHER_PLAN = `bp_${'e'.repeat(32)}`
const OTHER_EXECUTION = `bx_${'e'.repeat(32)}`
const NO_SUCH_LINE_PLAN = `bl_${'0'.repeat(32)}`
const NO_SUCH_LINE_EXECUTION = `bw_${'0'.repeat(32)}`
const OTHER_LINE_PLAN = `bl_${'e'.repeat(32)}`
const NO_SUCH_FRAME_RUN = `bf_${'0'.repeat(32)}`
const OTHER_FRAME_RUN = `bf_${'e'.repeat(32)}`
const OTHER_REQUEST = `br_${'e'.repeat(32)}`
const NO_SUCH_REQUEST = `br_${'0'.repeat(32)}`
const OTHER_LINE_EXECUTION = `bw_${'e'.repeat(32)}`
const NO_SUCH_DEVICE = `bd_${'0'.repeat(32)}`
const OTHER_DEVICE = `bd_${'e'.repeat(32)}`
const NO_SUCH_RECORDING = `br_${'0'.repeat(32)}`
const OTHER_RECORDING = `br_${'e'.repeat(32)}`
const NO_SUCH_DRAFT = `bd_${'0'.repeat(32)}`
const OTHER_DRAFT = `bd_${'e'.repeat(32)}`
const NO_SUCH_SKILL_REQUEST = `bq_${'0'.repeat(32)}`
const OTHER_SKILL_REQUEST = `bq_${'e'.repeat(32)}`
const NO_SUCH_ACCESS_REQUEST = `bar_${'0'.repeat(32)}`
const OTHER_ACCESS_REQUEST = `bar_${'e'.repeat(32)}`
const NO_SUCH_REMINDER = 'reminder-nosuch'
const NO_SUCH_RUN = `bo_${'0'.repeat(32)}`
const OTHER_RUN = `bo_${'e'.repeat(32)}`
const OTHER_REMINDER = 'reminder-other-1'
const NO_SUCH_HOLDING = '00000000-0000-4000-8000-0000000401d0'

const MATRIX: Row[] = [
  // Public
  r('GET /', () => ({ path: '/' }), [200, 200, 200, 200, 200, 200]),
  r('GET /api/config', () => ({ path: '/api/config' }), [200, 200, 200, 200, 200, 200]),
  r('GET /api/auth/**', () => ({ path: '/api/auth/get-session' }), [200, 200, 200, 200, 200, 200]),
  r('POST /api/auth/**', () => ({ path: '/api/auth/sign-up/email', body: {} }), [403, 403, 403, 403, 403, 403],
    'sign-up after the first account needs an invitation'),
  r('GET /api/invitations/:token', w => ({ path: `/api/invitations/${w.invitationToken}` }), [200, 200, 200, 200, 200, 200],
    'the sign-up page checks a link before an account exists'),

  // Signed in, any company
  r('GET /api/me', () => ({ path: '/api/me' }), ALL_SIGNED_IN),
  r('GET /api/companies', () => ({ path: '/api/companies' }), ALL_SIGNED_IN),
  r('POST /api/companies', () => ({ path: '/api/companies', body: {} }), [403, 403, 403, 403, 403, 401],
    'only server operators create companies, owners of one included'),
  r('POST /api/companies', () => ({ path: '/api/companies', body: {} }), [403, 403, 403, 403, 400, 401],
    'the outsider is a server operator', ['outsider']),
  r('POST /api/invitations/:token/accept', () => ({ path: '/api/invitations/no-such-token/accept', body: {} }), [404, 404, 404, 404, 404, 401]),
  // The holding place (private-folders.md "Holding: the member's upload"): signed in, no membership; only one's own ticket.
  r('GET /api/me/holding/tickets', () => ({ path: '/api/me/holding/tickets' }), ALL_SIGNED_IN),
  r('POST /api/me/holding/tickets/:ticketId/items', () => ({ path: `/api/me/holding/tickets/${NO_SUCH_HOLDING}/items`, body: {} }), [404, 404, 404, 404, 404, 401],
    'nobody holds a ticket: the same 404 for everyone'),
  r('PUT /api/me/holding/items/:itemId/blobs/:sha256', () => ({ path: `/api/me/holding/items/${NO_SUCH_HOLDING}/blobs/${'a'.repeat(64)}`, body: 'x' }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/me/holding/items/:itemId/finish', () => ({ path: `/api/me/holding/items/${NO_SUCH_HOLDING}/finish` }), [404, 404, 404, 404, 404, 401]),
  // The review (private-folders.md "Holding: review"): readers of the folder who are owner / admin or its department's
  // manager; the member (no reader) gets the 404 of an item that does not exist.
  r('GET /api/companies/:companyId/holding', w => ({ path: `${C(w)}/holding` }), MEMBERS, 'everyone gets the list of what they may review (the member: none)'),
  r('GET /api/companies/:companyId/holding/:itemId', w => ({ path: `${C(w)}/holding/${w.holdingItem}` }), [200, 200, 404, 200, 404, 401]),
  r('GET /api/companies/:companyId/holding/:itemId/files/:idx', w => ({ path: `${C(w)}/holding/${w.holdingItem}/files/0`, query: 'version=nonsense' }), [400, 400, 404, 400, 404, 401],
    'an unknown version: 400 for a reviewer, the 404 for anyone else'),
  r('POST /api/companies/:companyId/holding/:itemId/take', w => ({ path: `${C(w)}/holding/${w.holdingItem}/take`, body: {} }), [400, 400, 404, 400, 404, 401],
    'invalid body: 400 for a reviewer, nothing taken in'),
  r('POST /api/companies/:companyId/holding/:itemId/discard', w => ({ path: `${C(w)}/holding/${NO_SUCH_HOLDING}/discard` }), [404, 404, 404, 404, 404, 401],
    'no such item: nothing discarded'),

  // Companies
  r('GET /api/companies/:companyId', w => ({ path: C(w) }), MEMBERS),
  r('PATCH /api/companies/:companyId', w => ({ path: C(w), body: {} }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/members', w => ({ path: `${C(w)}/members` }), MEMBERS),
  r('POST /api/companies/:companyId/members', w => ({ path: `${C(w)}/members`, body: {} }), [400, 400, 403, 403, 403, 401]),
  r('PUT /api/companies/:companyId/members/:userId/role', w => ({ path: `${C(w)}/members/${USER.member}/role`, body: {} }), [400, 403, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/members/:userId', w => ({ path: `${C(w)}/members/pm-nobody` }), [200, 200, 403, 403, 403, 401],
    'removing someone who is not a member changes nothing'),
  r('GET /api/companies/:companyId/client-activity', w => ({ path: `${C(w)}/client-activity` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/shape', w => ({ path: `${C(w)}/shape` }), [200, 200, 403, 403, 404, 401],
    'the company\'s shape for an FDE (services/plugins/company-shape.ts): owners and admins only'),

  // Departments
  r('GET /api/companies/:companyId/departments', w => ({ path: `${C(w)}/departments` }), MEMBERS),
  r('GET /api/companies/:companyId/departments/:id', w => ({ path: `${C(w)}/departments/${w.sales}` }), MEMBERS),
  r('POST /api/companies/:companyId/departments', w => ({ path: `${C(w)}/departments`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/departments/:id', w => ({ path: `${C(w)}/departments/${w.sales}`, body: { folder: 'a/b' } }), [400, 400, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/departments/:id', w => ({ path: `${C(w)}/departments/${w.sales}` }), [409, 409, 403, 403, 404, 401],
    '営業部 holds a private folder, so an allowed caller is refused for that'),
  r('GET /api/companies/:companyId/departments/:id/stats', w => ({ path: `${C(w)}/departments/${w.sales}/stats` }), MEMBERS),
  r('POST /api/companies/:companyId/departments/reorder', w => ({ path: `${C(w)}/departments/reorder`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/departments/sync', w => ({ path: `${C(w)}/departments/sync` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/departments/:id/managers', w => ({ path: `${C(w)}/departments/${w.sales}/managers` }), MEMBERS),
  r('PUT /api/companies/:companyId/departments/:id/managers', w => ({ path: `${C(w)}/departments/${w.sales}/managers`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 「Skill を直せる人」: owner/admin only, a department's manager included in the refusal
  r('GET /api/companies/:companyId/skill-editors', w => ({ path: `${C(w)}/skill-editors` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/skill-editors', w => ({ path: `${C(w)}/skill-editors`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/skill-editors/everyone', w => ({ path: `${C(w)}/skill-editors/everyone`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 見える人のまとまり (server.md "Groups"): owners and admins only, a manager too gets 403.
  r('GET /api/companies/:companyId/groups', w => ({ path: `${C(w)}/groups` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/groups', w => ({ path: `${C(w)}/groups`, body: {} }), [400, 400, 403, 403, 404, 401], 'no name'),
  r('PATCH /api/companies/:companyId/groups/:groupId', w => ({ path: `${C(w)}/groups/no-such-group`, body: { name: 'x' } }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/groups/:groupId/members', w => ({ path: `${C(w)}/groups/no-such-group/members`, body: { userIds: [] } }), [404, 404, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/groups/:groupId', w => ({ path: `${C(w)}/groups/no-such-group` }), [404, 404, 403, 403, 404, 401]),
  // 自動の仕事 (jobs.md): owner/admin manage; a member lists the jobs they are responsible for (none here), and
  // anyone else's job answers like a missing one; accept is the responsible person's only.
  r('GET /api/companies/:companyId/jobs', w => ({ path: `${C(w)}/jobs` }), MEMBERS),
  r('GET /api/companies/:companyId/automations', w => ({ path: `${C(w)}/automations` }), MEMBERS),
  r('GET /api/companies/:companyId/jobs/:jobId', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/jobs/:jobId/occurrences', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}/occurrences` }), [404, 404, 404, 404, 404, 401]),
  // 「もう一度」 (B PR 5b): owner / admin only — a member and a manager are refused before anything is read.
  r('POST /api/companies/:companyId/jobs/:jobId/occurrences/:occurrenceId/retry', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}/occurrences/${NO_SUCH_OCC}/retry` }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/jobs/:jobId/occurrences/:occurrenceId/operations/:key/reconcile', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}/occurrences/${NO_SUCH_OCC}/operations/k1/reconcile`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/jobs', w => ({ path: `${C(w)}/jobs`, body: {} }), [400, 400, 403, 403, 404, 401], 'no definition'),
  r('PUT /api/companies/:companyId/jobs/:jobId', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/jobs/:jobId/approve', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}/approve`, body: { version: 1 } }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/jobs/:jobId/pause', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}/pause` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/jobs/:jobId/resume', w => ({ path: `${C(w)}/jobs/${NO_SUCH_JOB}/resume` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/jobs/:jobId/accept', w => ({ path: `${C(w)}/me/jobs/${NO_SUCH_JOB}/accept`, body: { version: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/jobs/:jobId/watch', w => ({ path: `${C(w)}/me/jobs/${NO_SUCH_JOB}/watch`, body: { version: 1, recordId: 'task-0000000000000000' } }), [404, 404, 404, 404, 404, 401]),
  r('PUT /api/companies/:companyId/jobs-stop', w => ({ path: `${C(w)}/jobs-stop`, body: {} }), [400, 400, 403, 403, 404, 401], 'no stopped'),
  // A PC job's claim (B PR 5a): any member lists their own turns (none here) and may claim (body first: 400).
  r('GET /api/companies/:companyId/me/job-turns', w => ({ path: `${C(w)}/me/job-turns` }), MEMBERS),
  // Stage 4b-1 (D11): the event PC occurrences the caller ran as responsible person — every member, their own only.
  r('GET /api/companies/:companyId/me/job-occurrences', w => ({ path: `${C(w)}/me/job-occurrences` }), MEMBERS),
  // 4b-4 PR3: a correction of a set watch's judgement — the occurrence's responsible person only (anyone else: the one 404).
  r('POST /api/companies/:companyId/me/job-occurrences/:occurrenceId/feedback', w => ({ path: `${C(w)}/me/job-occurrences/${NO_SUCH_OCC}/feedback`, body: { kind: 'too_early' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/job-run-claims', w => ({ path: `${C(w)}/job-run-claims`, body: {} }), [400, 400, 400, 400, 404, 401], 'no occurrence'),
  // クラウド実行 Level 2–3 (cloud-continue.test.ts): a PC run's confirmed step and its hand-over — the run's own member only
  // (anyone else's or a missing run: the one 404; no cloud set up on this server: the hand-over is refused before any run is
  // read, the same for every run) —, an occurrence's progress (its responsible person only), the company's cloud limits.
  r('POST /api/companies/:companyId/job-runs/:runId/steps', w => ({ path: `${C(w)}/job-runs/no-such-run/steps`, body: { generation: 1, key: 'meeting-1', note: 'x' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/job-runs/:runId/handover', w => ({ path: `${C(w)}/job-runs/no-such-run/handover`, body: { generation: 1 } }), [409, 409, 409, 409, 404, 401], 'no cloud runner on this server'),
  r('GET /api/companies/:companyId/me/job-occurrences/:occurrenceId/progress', w => ({ path: `${C(w)}/me/job-occurrences/${NO_SUCH_OCC}/progress` }), [404, 404, 404, 404, 404, 401]),
  // 「自分の契約をつなぐ」: every member, their own runner only (no runner set up on this server: said as not set up / 503).
  r('GET /api/companies/:companyId/me/cloud-runner', w => ({ path: `${C(w)}/me/cloud-runner` }), MEMBERS),
  r('DELETE /api/companies/:companyId/me/cloud-runner', w => ({ path: `${C(w)}/me/cloud-runner` }), [503, 503, 503, 503, 404, 401], 'no cloud runner on this server'),
  r('POST /api/companies/:companyId/me/cloud-runner/connect', w => ({ path: `${C(w)}/me/cloud-runner/connect` }), [503, 503, 503, 503, 404, 401], 'no cloud runner on this server'),
  r('GET /api/companies/:companyId/cloud-limits', w => ({ path: `${C(w)}/cloud-limits` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/cloud-limits', w => ({ path: `${C(w)}/cloud-limits`, body: {} }), [200, 200, 403, 403, 404, 401]),
  // Member proposals (jobs.md "Member proposals"): every member proposes (owner decision Q2) — their own candidates and
  // proposals only (anyone else's: the one 404); owners / admins list and return them; the AI's routes take a record token.
  r('GET /api/companies/:companyId/me/job-set-watch-skills', w => ({ path: `${C(w)}/me/job-set-watch-skills` }), MEMBERS),
  r('POST /api/companies/:companyId/me/job-candidates', w => ({ path: `${C(w)}/me/job-candidates`, body: {} }), [409, 409, 409, 409, 404, 401], 'no X-ACB-Job-Schemas naming 5'),
  r('GET /api/companies/:companyId/me/job-candidates/:candidateId', w => ({ path: `${C(w)}/me/job-candidates/${NO_SUCH_CANDIDATE}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/job-candidates/:candidateId/discard', w => ({ path: `${C(w)}/me/job-candidates/${NO_SUCH_CANDIDATE}/discard` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/job-candidates/:candidateId/revise', w => ({ path: `${C(w)}/me/job-candidates/${NO_SUCH_CANDIDATE}/revise`, body: {} }), [400, 400, 400, 400, 404, 401], 'no fingerprint'),
  r('POST /api/companies/:companyId/me/job-candidates/:candidateId/submit', w => ({ path: `${C(w)}/me/job-candidates/${NO_SUCH_CANDIDATE}/submit`, body: {} }), [400, 400, 400, 400, 404, 401], 'no fingerprint'),
  r('GET /api/companies/:companyId/me/job-proposals', w => ({ path: `${C(w)}/me/job-proposals` }), MEMBERS),
  // 「任せた仕事」 (routes/works.ts): every member's own; anyone else's is the one 404; the session only.
  r('POST /api/companies/:companyId/phone/ops/:name', w => ({ path: `${C(w)}/phone/ops/works.stop`, body: { workId: NO_SUCH_WORK } }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/me/works', w => ({ path: `${C(w)}/me/works` }), MEMBERS),
  r('GET /api/companies/:companyId/me/work-start', w => ({ path: `${C(w)}/me/work-start` }), MEMBERS),
  r('POST /api/companies/:companyId/me/works', w => ({ path: `${C(w)}/me/works`, body: {} }), [400, 400, 400, 400, 404, 401], 'no title'),
  r('POST /api/companies/:companyId/me/work-withdraw', w => ({ path: `${C(w)}/me/work-withdraw`, body: {} }), [400, 400, 400, 400, 404, 401], 'no title'),
  r('GET /api/companies/:companyId/me/works/:workId', w => ({ path: `${C(w)}/me/works/${NO_SUCH_WORK}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/works/:workId/confirm', w => ({ path: `${C(w)}/me/works/${NO_SUCH_WORK}/confirm`, body: { version: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/works/:workId/drop', w => ({ path: `${C(w)}/me/works/${NO_SUCH_WORK}/drop`, body: { version: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/works/:workId/stop', w => ({ path: `${C(w)}/me/works/${NO_SUCH_WORK}/stop` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/job-proposals/:proposalId/withdraw', w => ({ path: `${C(w)}/me/job-proposals/${NO_SUCH_PROPOSAL}/withdraw` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/job-proposals', w => ({ path: `${C(w)}/job-proposals` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/job-proposals/:proposalId/return', w => ({ path: `${C(w)}/job-proposals/${NO_SUCH_PROPOSAL}/return`, body: {} }), [400, 400, 403, 403, 404, 401], 'no reason'),
  // Department membership (所属する部署): any member reads; owner/admin and the department's own managers change it
  r('GET /api/companies/:companyId/departments/:id/members', w => ({ path: `${C(w)}/departments/${w.sales}/members` }), MEMBERS),
  r('PUT /api/companies/:companyId/departments/:id/members', w => ({ path: `${C(w)}/departments/${w.sales}/members`, body: {} }), [400, 400, 403, 400, 404, 401], 'the manager\'s department'),
  r('PUT /api/companies/:companyId/departments/:id/members', w => ({ path: `${C(w)}/departments/${w.accounting}/members`, body: {} }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('PUT /api/companies/:companyId/departments/:id/members', w => ({ path: `${C(w)}/departments/${w.sales}/members`, body: { userIds: [], force: true } }), [200, 200, 403, 403, 404, 401],
    'saving despite outdated apps (who belongs decides who writes in a new department): owners and admins only; nobody belongs, so nothing changes'),

  // Files (read-only views)
  r('GET /api/companies/:companyId/folder-sizes', w => ({ path: `${C(w)}/folder-sizes`, query: `path=${encodeURIComponent('営業部')}` }), MEMBERS),
  r('GET /api/companies/:companyId/files/tree', w => ({ path: `${C(w)}/files/tree` }), MEMBERS),
  r('GET /api/companies/:companyId/files/content', w => ({ path: `${C(w)}/files/content`, query: `path=${encodeURIComponent('営業部/.gitkeep')}` }), MEMBERS),
  r('GET /api/companies/:companyId/files/search', w => ({ path: `${C(w)}/files/search`, query: 'q=matrix' }), MEMBERS),

  // Permissions (views)
  r('GET /api/companies/:companyId/overview', w => ({ path: `${C(w)}/overview` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/capabilities', w => ({ path: `${C(w)}/me/capabilities` }), MEMBERS),
  r('GET /api/companies/:companyId/me/write-access', w => ({ path: `${C(w)}/me/write-access` }), MEMBERS),
  r('GET /api/companies/:companyId/push-rejections', w => ({ path: `${C(w)}/push-rejections` }), [200, 200, 403, 403, 404, 401]),

  // Permissions (editing): owners, admins, and a manager inside their own department
  r('GET /api/companies/:companyId/permissions', w => ({ path: `${C(w)}/permissions` }), [200, 200, 403, 200, 404, 401]),
  r('GET /api/companies/:companyId/permissions/effective', w => ({ path: `${C(w)}/permissions/effective`, query: `path=${encodeURIComponent('営業部')}` }), [200, 200, 403, 200, 404, 401]),
  r('GET /api/companies/:companyId/permissions/folders', w => ({ path: `${C(w)}/permissions/folders` }), [200, 200, 403, 403, 404, 401], 'the company root is no manager\'s'),
  r('GET /api/companies/:companyId/permissions/effective', w => ({ path: `${C(w)}/permissions/effective`, query: `path=${encodeURIComponent('経理部')}` }), [200, 200, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('GET /api/companies/:companyId/permissions/folders', w => ({ path: `${C(w)}/permissions/folders`, query: `path=${encodeURIComponent('営業部')}` }), [200, 200, 403, 200, 404, 401], 'the manager\'s department'),
  r('PUT /api/companies/:companyId/permissions/scopes/by-path', w => ({ path: `${C(w)}/permissions/scopes/by-path`, body: { path: '営業部' } }), [400, 400, 403, 400, 404, 401]),
  r('PUT /api/companies/:companyId/permissions/scopes/by-path', w => ({ path: `${C(w)}/permissions/scopes/by-path`, body: { path: '経理部' } }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('POST /api/companies/:companyId/permissions/rules', w => ({ path: `${C(w)}/permissions/rules`, body: { path: '営業部' } }), [400, 400, 403, 400, 404, 401]),
  r('POST /api/companies/:companyId/permissions/rules', w => ({ path: `${C(w)}/permissions/rules`, body: { path: '経理部' } }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('PATCH /api/companies/:companyId/permissions/rules/:ruleId', w => ({ path: `${C(w)}/permissions/rules/${w.salesRule}`, body: {} }), [400, 400, 403, 400, 404, 401]),
  r('PATCH /api/companies/:companyId/permissions/rules/:ruleId', w => ({ path: `${C(w)}/permissions/rules/${w.accountingRule}`, body: {} }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('DELETE /api/companies/:companyId/permissions/rules/:ruleId', w => ({ path: `${C(w)}/permissions/rules/${w.salesEveryoneRule}` }), [400, 400, 403, 400, 404, 401],
    'the everyone rule cannot go while other rules exist'),
  r('DELETE /api/companies/:companyId/permissions/rules/:ruleId', w => ({ path: `${C(w)}/permissions/rules/${w.accountingEveryoneRule}` }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('DELETE /api/companies/:companyId/permissions/scopes/:scopeId/rules', w => ({ path: `${C(w)}/permissions/scopes/${w.privateScope}/rules` }), [400, 400, 403, 400, 404, 401],
    'a private folder keeps its rules'),
  r('DELETE /api/companies/:companyId/permissions/scopes/:scopeId/rules', w => ({ path: `${C(w)}/permissions/scopes/${w.companyScope}/rules` }), [400, 400, 403, 403, 404, 401],
    'the company-wide rule stays; the company root is no manager\'s'),
  r('POST /api/companies/:companyId/permissions/scopes/:scopeId/move', w => ({ path: `${C(w)}/permissions/scopes/${w.salesScope}/move`, body: {} }), [400, 400, 403, 400, 404, 401]),
  r('POST /api/companies/:companyId/permissions/scopes/:scopeId/move', w => ({ path: `${C(w)}/permissions/scopes/${w.accountingScope}/move`, body: {} }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),

  // Private folders (営業部/評価: the owner, admins and the 営業部 manager read it; the member does not)
  r('POST /api/companies/:companyId/private-folders', w => ({ path: `${C(w)}/private-folders`, body: { parentPath: '営業部', name: '評価' } }), [409, 409, 403, 409, 404, 401], 'the name is taken'),
  r('POST /api/companies/:companyId/private-folders', w => ({ path: `${C(w)}/private-folders`, body: { parentPath: '経理部', name: '評価', viewers: 'x' } }), [400, 400, 403, 403, 404, 401], 'outside the manager\'s department'),
  r('GET /api/companies/:companyId/private-folders', w => ({ path: `${C(w)}/private-folders` }), [200, 200, 403, 200, 404, 401]),
  r('GET /api/companies/:companyId/private-folders/:scopeId', w => ({ path: `${C(w)}/private-folders/${w.privateScope}` }), [200, 200, 404, 200, 404, 401]),
  r('PUT /api/companies/:companyId/private-folders/:scopeId/members', w => ({ path: `${C(w)}/private-folders/${w.privateScope}/members`, body: {} }), [400, 400, 404, 400, 404, 401]),
  r('GET /api/companies/:companyId/private-folders/:scopeId', w => ({ path: `${C(w)}/private-folders/${w.hiddenScope}` }), [200, 200, 404, 404, 404, 401], 'one the manager does not read'),
  r('PUT /api/companies/:companyId/private-folders/:scopeId/members', w => ({ path: `${C(w)}/private-folders/${w.hiddenScope}/members`, body: { viewers: 'x' } }), [400, 400, 404, 404, 404, 401], 'one the manager does not read (owners: a bad body, nothing changes)'),
  r('POST /api/companies/:companyId/permissions/rules', w => ({ path: `${C(w)}/permissions/rules`, body: { path: '営業部/人事面談', subjectType: 'user', subjectId: USER.manager, canRead: false, canWrite: true, force: true } }), [400, 400, 403, 403, 404, 401], 'a rule on one the manager does not read: as for a folder that is not there (managers: force is owners\' and admins\'; owners: a write-only reader is refused)'),
  r('POST /api/companies/:companyId/private-folders/:scopeId/make-public', w => ({ path: `${C(w)}/private-folders/no-such-scope/make-public` }), [404, 404, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/private-folders/:scopeId', w => ({ path: `${C(w)}/private-folders/${w.privateScope}` }), [400, 400, 403, 403, 404, 401], 'no typed confirmation'),
  r('GET /api/companies/:companyId/me/private-folders', w => ({ path: `${C(w)}/me/private-folders` }), MEMBERS),
  r('GET /api/companies/:companyId/me/scopes', w => ({ path: `${C(w)}/me/scopes` }), MEMBERS),
  r('POST /api/companies/:companyId/paths/check', w => ({ path: `${C(w)}/paths/check`, body: {} }), [400, 400, 400, 400, 404, 401]),

  // AI action log, sandbox, emergency stop
  r('POST /api/companies/:companyId/agent-events', w => ({ path: `${C(w)}/agent-events`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/agent-events', w => ({ path: `${C(w)}/agent-events` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-events/summary', w => ({ path: `${C(w)}/agent-events/summary` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-events/sandbox', w => ({ path: `${C(w)}/agent-events/sandbox` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-events/settings', w => ({ path: `${C(w)}/agent-events/settings` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/agent-events/settings', w => ({ path: `${C(w)}/agent-events/settings`, body: { retentionDays: -1 } }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-events/settings/retention-preview', w => ({ path: `${C(w)}/agent-events/settings/retention-preview` }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-events/viewers', w => ({ path: `${C(w)}/agent-events/viewers` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-sandbox', w => ({ path: `${C(w)}/agent-sandbox` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/agent-sandbox', w => ({ path: `${C(w)}/agent-sandbox`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/agent-sandbox/overrides/:userId', w => ({ path: `${C(w)}/agent-sandbox/overrides/${USER.member}`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  // 「ブラウザ操作」 (agent-browser.md): owner/admin, like the sandbox.
  r('GET /api/companies/:companyId/agent-browser', w => ({ path: `${C(w)}/agent-browser` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/agent-browser', w => ({ path: `${C(w)}/agent-browser`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/agent-browser/overrides/:userId', w => ({ path: `${C(w)}/agent-browser/overrides/${USER.member}`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  // A registered domain's 「詳しい設定」 (redesign step ②; agent-browser.md "A domain's parts and login helpers"): owner/admin.
  r('PUT /api/companies/:companyId/agent-browser/site-parts', w => ({ path: `${C(w)}/agent-browser/site-parts`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  // Refused 「外部の読み込み先」: a member who may use the domain reports (no domain → 403 for all), owner/admin list and decide.
  r('POST /api/companies/:companyId/agent-browser/blocked-hosts', w => ({ path: `${C(w)}/agent-browser/blocked-hosts`, body: { x: 1 } }), [403, 403, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/agent-browser/blocked-hosts', w => ({ path: `${C(w)}/agent-browser/blocked-hosts` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/agent-browser/blocked-hosts/decide', w => ({ path: `${C(w)}/agent-browser/blocked-hosts/decide`, body: { x: 1 } }), [400, 400, 403, 403, 404, 401]),
  // A registered domain's sign-in providers (「ログインの時に移る先」): owner/admin.
  r('PUT /api/companies/:companyId/agent-browser/sign-ins', w => ({ path: `${C(w)}/agent-browser/sign-ins`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  // 「もう一方の AI に聞く」 (chat-and-agents.md "Asking the other AI"): owner/admin, like the other AI settings.
  r('GET /api/companies/:companyId/second-opinion', w => ({ path: `${C(w)}/second-opinion` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/second-opinion', w => ({ path: `${C(w)}/second-opinion`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/mail-visibility', w => ({ path: `${C(w)}/mail-visibility` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/mail-visibility', w => ({ path: `${C(w)}/mail-visibility`, body: 'x' }), [400, 400, 403, 403, 404, 401]),

  // Task settings (tasks.md): every member reads, owner/admin change
  // The admin console's home: owner/admin; a department manager sees their departments' attention only
  r('GET /api/companies/:companyId/home', w => ({ path: `${C(w)}/home` }), [200, 200, 403, 200, 404, 401]),
  r('PUT /api/companies/:companyId/home/holidays-checked', w => ({ path: `${C(w)}/home/holidays-checked`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 「所属なしでよい」 (design 4-3): owner/admin.
  r('PUT /api/companies/:companyId/home/without-department', w => ({ path: `${C(w)}/home/without-department`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/without-department-ok', w => ({ path: `${C(w)}/without-department-ok`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 「気になる動き」 (security-alerts.md): owners and admins only.
  r('GET /api/companies/:companyId/security-alerts', w => ({ path: `${C(w)}/security-alerts` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/security-alerts/settings', w => ({ path: `${C(w)}/security-alerts/settings`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/task-settings', w => ({ path: `${C(w)}/task-settings` }), MEMBERS),
  r('PUT /api/companies/:companyId/task-settings', w => ({ path: `${C(w)}/task-settings`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  // Who belongs where, all at once (any member, like each department's list; 所属なし named to owner/admin only).
  r('GET /api/companies/:companyId/department-memberships', w => ({ path: `${C(w)}/department-memberships` }), MEMBERS),
  r('PUT /api/companies/:companyId/department-memberships/:userId', w => ({ path: `${C(w)}/department-memberships/${USER.member}`, body: {} }), [400, 400, 403, 400, 404, 401], 'a manager reaches the body: the departments named decide'),
  r('GET /api/companies/:companyId/features', w => ({ path: `${C(w)}/features` }), MEMBERS),
  r('PUT /api/companies/:companyId/features', w => ({ path: `${C(w)}/features`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  // 自分の設定 (受信を読む, AI が自動で進める; tasks.md): any member, their own only.
  r('GET /api/companies/:companyId/me/work-switches', w => ({ path: `${C(w)}/me/work-switches` }), MEMBERS),
  r('PUT /api/companies/:companyId/me/work-switches', w => ({ path: `${C(w)}/me/work-switches`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // 「画面に出す物」 (tasks.md "Each member's record switches"): a member's own; the company's 最初の値 by owners and admins only.
  r('GET /api/companies/:companyId/me/record-switches', w => ({ path: `${C(w)}/me/record-switches` }), MEMBERS),
  r('GET /api/companies/:companyId/me/affiliation', w => ({ path: `${C(w)}/me/affiliation` }), MEMBERS),
  r('PUT /api/companies/:companyId/me/record-switches', w => ({ path: `${C(w)}/me/record-switches`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/record-switch-defaults', w => ({ path: `${C(w)}/record-switch-defaults` }), MEMBERS),
  r('PUT /api/companies/:companyId/record-switch-defaults', w => ({ path: `${C(w)}/record-switch-defaults`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 会社が必須にする仕事 (F20): owner / admin only, before the body; no object id in the URL (an id in the body is a work of this company only).
  r('GET /api/companies/:companyId/required-work', w => ({ path: `${C(w)}/required-work` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/required-work', w => ({ path: `${C(w)}/required-work`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/record-use', w => ({ path: `${C(w)}/record-use`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 見られる人 (records.md "Who can see it"): any member, only what they read is answered.
  r('POST /api/companies/:companyId/viewers', w => ({ path: `${C(w)}/viewers`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/viewers/can-open', w => ({ path: `${C(w)}/viewers/can-open`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  // Absence and the delegate (代わりの人): the member, owner/admin, managers of a department the member belongs to.
  r('GET /api/companies/:companyId/absences', w => ({ path: `${C(w)}/absences` }), MEMBERS, 'the caller\'s own'),
  r('GET /api/companies/:companyId/absences', w => ({ path: `${C(w)}/absences`, query: `userId=${USER.member}` }), [200, 200, 200, 403, 404, 401],
    'the member\'s: the manager is not a manager of a department the member belongs to'),
  r('POST /api/companies/:companyId/absences', w => ({ path: `${C(w)}/absences`, body: {} }), [400, 400, 400, 400, 404, 401], 'the caller\'s own'),
  r('POST /api/companies/:companyId/absences', w => ({ path: `${C(w)}/absences`, body: { userId: USER.member } }), [400, 400, 400, 403, 404, 401],
    'the member\'s: the manager is not a manager of a department the member belongs to'),
  r('DELETE /api/companies/:companyId/absences/:absenceId', w => ({ path: `${C(w)}/absences/no-such-absence` }), [404, 404, 404, 404, 404, 401]),
  // Execution runs of 「AI の番」 (records.md "Execution runs"): every member, their own runs only
  r('GET /api/companies/:companyId/ai-runs', w => ({ path: `${C(w)}/ai-runs` }), MEMBERS),
  r('POST /api/companies/:companyId/ai-run-claims', w => ({ path: `${C(w)}/ai-run-claims`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/ai-runs/:runId', w => ({ path: `${C(w)}/ai-runs/no-such-run` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/ai-runs/:runId/renew', w => ({ path: `${C(w)}/ai-runs/no-such-run/renew`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/ai-runs/:runId/finish', w => ({ path: `${C(w)}/ai-runs/no-such-run/finish`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // An AI's question goes only from its own run, and nobody is told which run is not theirs or cannot ask.
  r('POST /api/companies/:companyId/ai-runs/:runId/question', w => ({ path: `${C(w)}/ai-runs/no-such-run/question`, body: { generation: 1, to: null, question: '前回は？' } }), [403, 403, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/ai-runs/:runId/retry', w => ({ path: `${C(w)}/ai-runs/no-such-run/retry` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/ai-runs/:runId/operations/:key/reconcile', w => ({ path: `${C(w)}/ai-runs/no-such-run/operations/k1/reconcile`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // 「確かめて1回押す」: what the member's own run prepared, and its one press (services/prepared-press.ts)
  r('GET /api/companies/:companyId/ai-runs/:runId/prepared', w => ({ path: `${C(w)}/ai-runs/no-such-run/prepared` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/prepared-sets', w => ({ path: `${C(w)}/prepared-sets?record=task-nosuch1` }), MEMBERS),
  r('POST /api/companies/:companyId/ai-runs/:runId/prepared/press', w => ({ path: `${C(w)}/ai-runs/no-such-run/prepared/press`, body: { hash: 'sha256:x', slots: [] } }), [404, 404, 404, 404, 404, 401]),
  // 「直す」 and its 「やめる」: the run's own person alone
  r('POST /api/companies/:companyId/ai-runs/:runId/correct', w => ({ path: `${C(w)}/ai-runs/no-such-run/correct`, body: { deviceId: 'device-aaaa' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/ai-runs/:runId/stop-correcting', w => ({ path: `${C(w)}/ai-runs/no-such-run/stop-correcting`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // The body is a good one, so the answer is about the question: nobody but its two people learns of it (run-questions.test.ts has them).
  // 「仕事の説明」: nobody reads one they are not on the list of, an owner and an administrator included (work-stories.test.ts).
  r('GET /api/companies/:companyId/work-stories', w => ({ path: `${C(w)}/work-stories` }), MEMBERS),
  r('GET /api/companies/:companyId/work-stories/:storyId', w => ({ path: `${C(w)}/work-stories/work_story-nosuch0001` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/work-stories/:storyId/versions/:version', w => ({ path: `${C(w)}/work-stories/work_story-nosuch0001/versions/1` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/work-stories/:storyId/hand-over', w => ({ path: `${C(w)}/work-stories/work_story-nosuch0001/hand-over`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/work-stories/:storyId/propose', w => ({ path: `${C(w)}/work-stories/work_story-nosuch0001/propose`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/work-stories/:storyId/versions/:version/agree', w => ({ path: `${C(w)}/work-stories/work_story-nosuch0001/versions/1/agree`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/work-stories/:storyId/discard-draft', w => ({ path: `${C(w)}/work-stories/work_story-nosuch0001/discard-draft`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/records-ai/work-stories', () => ({ path: '/api/records-ai/work-stories', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/work-stories/:storyId', () => ({ path: '/api/records-ai/work-stories/x' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/work-stories/:storyId/versions/:version', () => ({ path: '/api/records-ai/work-stories/x/versions/1' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('PUT /api/records-ai/work-stories/:storyId/draft', () => ({ path: '/api/records-ai/work-stories/x/draft', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/companies/:companyId/run-questions', w => ({ path: `${C(w)}/run-questions` }), MEMBERS),
  r('POST /api/companies/:companyId/run-questions/:questionId/press', w => ({ path: `${C(w)}/run-questions/no-such-question/press`, body: { to: { member: 'pm-owner' }, question: 'どちらですか？' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/run-questions/:questionId/ask-another', w => ({ path: `${C(w)}/run-questions/no-such-question/ask-another`, body: { to: { member: 'pm-owner' }, question: 'どちらですか？' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/run-questions/:questionId/answer-self', w => ({ path: `${C(w)}/run-questions/no-such-question/answer-self`, body: { text: '左です' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/run-questions/:questionId/stop-reminders', w => ({ path: `${C(w)}/run-questions/no-such-question/stop-reminders` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/run-questions/:questionId/take-back', w => ({ path: `${C(w)}/run-questions/no-such-question/take-back` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/run-questions/:questionId/answer', w => ({ path: `${C(w)}/run-questions/no-such-question/answer`, body: { text: '左です' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/run-questions/:questionId/hand-back', w => ({ path: `${C(w)}/run-questions/no-such-question/hand-back`, body: { why: 'unknown' } }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/me/agent-policy', w => ({ path: `${C(w)}/me/agent-policy` }), MEMBERS),
  r('GET /api/companies/:companyId/agent-stops', w => ({ path: `${C(w)}/agent-stops` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/agent-stops', w => ({ path: `${C(w)}/agent-stops`, body: { tool: 'no-such-tool' } }), [400, 400, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/agent-stops/:stopId', w => ({ path: `${C(w)}/agent-stops/no-such-stop` }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/events', w => ({ path: `${C(w)}/me/events` }), MEMBERS),

  // The company map (light ontology 4-2; records.md). On for this company (seed).
  r('GET /api/companies/:companyId/records/settings', w => ({ path: `${C(w)}/records/settings` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/records/settings', w => ({ path: `${C(w)}/records/settings`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/records/problems', w => ({ path: `${C(w)}/records/problems` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/records/reindex', w => ({ path: `${C(w)}/records/reindex`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // What one meeting made twice (minutes.md "Outputs made once"): owner/admin list and merge.
  r('GET /api/companies/:companyId/records/meeting-duplicates', w => ({ path: `${C(w)}/records/meeting-duplicates` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/records/meeting-duplicates/merge', w => ({ path: `${C(w)}/records/meeting-duplicates/merge`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/records/types', w => ({ path: `${C(w)}/records/types` }), MEMBERS),
  r('GET /api/companies/:companyId/records/bundle-kinds', w => ({ path: `${C(w)}/records/bundle-kinds` }), MEMBERS),
  r('POST /api/companies/:companyId/records/query', w => ({ path: `${C(w)}/records/query`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/records/find', w => ({ path: `${C(w)}/records/find`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/records/find-home', w => ({ path: `${C(w)}/records/find-home`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/records/item/:recordId', w => ({ path: `${C(w)}/records/item/deal-nosuch01` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/topics', w => ({ path: `${C(w)}/records/topics`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/records/my-turn', w => ({ path: `${C(w)}/records/my-turn` }), MEMBERS),
  r('POST /api/companies/:companyId/records/item', w => ({ path: `${C(w)}/records/item`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  // 「AI の番」 and decisions (milestone 4): any member; no object id in the URL (a linked record id
  // in the body is looked up behind the company handle: tests/unit/record-service-types.test.ts).
  r('GET /api/companies/:companyId/records/ai-turn', w => ({ path: `${C(w)}/records/ai-turn` }), MEMBERS),
  r('POST /api/companies/:companyId/records/decisions', w => ({ path: `${C(w)}/records/decisions`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/records-ai/ai-turn', () => ({ path: '/api/records-ai/ai-turn' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/decisions', () => ({ path: '/api/records-ai/decisions', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/companies/:companyId/records/item/:recordId/actions/:action', w => ({ path: `${C(w)}/records/item/deal-nosuch01/actions/start`, body: { expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/undo', w => ({ path: `${C(w)}/records/item/deal-nosuch01/undo`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/records/item/:recordId/history', w => ({ path: `${C(w)}/records/item/deal-nosuch01/history` }), [404, 404, 404, 404, 404, 401]),
  // Linking a file later: any member who reads the record and the file (a missing record → 404 for all).
  r('POST /api/companies/:companyId/records/item/:recordId/file-links', w => ({ path: `${C(w)}/records/item/deal-nosuch01/file-links`, body: { path: '営業部/a.md', expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/file-links/remove', w => ({ path: `${C(w)}/records/item/deal-nosuch01/file-links/remove`, body: { path: '営業部/a.md', expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/record-links', w => ({ path: `${C(w)}/records/item/deal-nosuch01/record-links`, body: { link: 'bundle', target: 'deal-nosuch02', expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/record-links/remove', w => ({ path: `${C(w)}/records/item/deal-nosuch01/record-links/remove`, body: { link: 'bundle', target: 'deal-nosuch02', expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  // The app opened a record (the turn-holder's first opening is kept): any member who reads it.
  r('POST /api/companies/:companyId/records/item/:recordId/opened', w => ({ path: `${C(w)}/records/item/deal-nosuch01/opened`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/share', w => ({ path: `${C(w)}/records/item/deal-nosuch01/share`, body: { folder: '営業部', expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/members', w => ({ path: `${C(w)}/records/item/deal-nosuch01/members`, body: { add: [], expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/members/remove', w => ({ path: `${C(w)}/records/item/deal-nosuch01/members/remove`, body: { remove: [], expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/records/item/:recordId/members/choices', w => ({ path: `${C(w)}/records/item/deal-nosuch01/members/choices` }), [404, 404, 404, 404, 404, 401]),
  // 「非公開にする」 (records.md "Making a 案件・プロジェクト private"): a missing record → 404 for every member.
  r('GET /api/companies/:companyId/records/item/:recordId/make-private', w => ({ path: `${C(w)}/records/item/deal-nosuch01/make-private` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/records/item/:recordId/make-private', w => ({ path: `${C(w)}/records/item/deal-nosuch01/make-private`, body: { folder: '営業部/x', expectedVersion: 0 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/records-ai/item/:recordId/file-links', () => ({ path: '/api/records-ai/item/deal-nosuch01/file-links', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/item/:recordId/file-links/remove', () => ({ path: '/api/records-ai/item/deal-nosuch01/file-links/remove', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/companies/:companyId/me/record-tokens', w => ({ path: `${C(w)}/me/record-tokens`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('DELETE /api/companies/:companyId/me/record-tokens/:tokenId', w => ({ path: `${C(w)}/me/record-tokens/no-such-token` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/skill-uses', w => ({ path: `${C(w)}/me/skill-uses`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // 気づき (notifications.md "気づき"): any member, their own only; a bad key or body → 400 before anything is read.
  r('GET /api/companies/:companyId/me/insights', w => ({ path: `${C(w)}/me/insights` }), [200, 200, 200, 200, 404, 401]),
  r('POST /api/companies/:companyId/me/insights-review', w => ({ path: `${C(w)}/me/insights-review` }), [200, 200, 200, 200, 404, 401]),
  r('POST /api/companies/:companyId/me/insights/:key/snooze', w => ({ path: `${C(w)}/me/insights/x/snooze`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/me/insights/:key/dismiss', w => ({ path: `${C(w)}/me/insights/x/dismiss`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/me/insights/:key/checked', w => ({ path: `${C(w)}/me/insights/x/checked`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/me/insights/:key/acted', w => ({ path: `${C(w)}/me/insights/x/acted`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // 「決めること」 of the new inbox (decide-list.md): any member, their own only; read only.
  r('GET /api/companies/:companyId/me/decide', w => ({ path: `${C(w)}/me/decide` }), [200, 200, 200, 200, 404, 401]),
  // 「AI が済ませたもの」 (decide-list.md): any member, their own only; read only.
  r('GET /api/companies/:companyId/me/decide/ai-done', w => ({ path: `${C(w)}/me/decide/ai-done` }), [200, 200, 200, 200, 404, 401]),
  // The admin's per-kind day figures of 気づき (notifications.md "気づき"): owners and admins only.
  r('GET /api/companies/:companyId/insight-counts', w => ({ path: `${C(w)}/insight-counts` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/me/insights-mute', w => ({ path: `${C(w)}/me/insights-mute`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // とまりの数 (notifications.md "とまりの数"): any member reports their own day (bad body → 400); only owners / admins read.
  r('POST /api/companies/:companyId/me/tomari-counts', w => ({ path: `${C(w)}/me/tomari-counts`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/tomari-counts', w => ({ path: `${C(w)}/tomari-counts` }), [200, 200, 403, 403, 404, 401]),
  // The Skill shelf is only for a company without the shared folder; this one has it (409
  // SKILL_SHELF_NOT_HERE). Who may do what in a company without it: tests/integration/skill-shelf.test.ts.
  r('GET /api/companies/:companyId/skill-shelf', w => ({ path: `${C(w)}/skill-shelf` }), [409, 409, 409, 409, 404, 401]),
  r('POST /api/companies/:companyId/skill-shelf', w => ({ path: `${C(w)}/skill-shelf`, body: {} }), [409, 409, 409, 409, 404, 401]),
  r('GET /api/companies/:companyId/skill-shelf/:itemId/versions', w => ({ path: `${C(w)}/skill-shelf/no-such-item/versions` }), [409, 409, 409, 409, 404, 401]),
  r('GET /api/companies/:companyId/skill-shelf/:itemId/versions/:version', w => ({ path: `${C(w)}/skill-shelf/no-such-item/versions/${'0'.repeat(64)}` }), [409, 409, 409, 409, 404, 401]),
  r('POST /api/companies/:companyId/skill-shelf/:itemId/restore', w => ({ path: `${C(w)}/skill-shelf/no-such-item/restore`, body: {} }), [409, 409, 409, 409, 404, 401]),
  r('POST /api/companies/:companyId/skill-shelf/:itemId/unpublish', w => ({ path: `${C(w)}/skill-shelf/no-such-item/unpublish`, body: {} }), [409, 409, 409, 409, 404, 401]),
  r('DELETE /api/companies/:companyId/skill-shelf/:itemId/versions/:version', w => ({ path: `${C(w)}/skill-shelf/no-such-item/versions/${'0'.repeat(64)}` }), [409, 409, 409, 409, 404, 401]),
  r('DELETE /api/companies/:companyId/skill-shelf/:itemId', w => ({ path: `${C(w)}/skill-shelf/no-such-item` }), [409, 409, 409, 409, 404, 401]),
  r('GET /api/companies/:companyId/skill-shelf-requests', w => ({ path: `${C(w)}/skill-shelf-requests` }), [409, 409, 409, 409, 404, 401]),
  r('POST /api/companies/:companyId/skill-shelf-requests', w => ({ path: `${C(w)}/skill-shelf-requests`, body: {} }), [409, 409, 409, 409, 404, 401]),
  r('GET /api/companies/:companyId/skill-shelf-requests/:requestId/files', w => ({ path: `${C(w)}/skill-shelf-requests/no-such-request/files` }), [409, 409, 409, 409, 404, 401]),
  r('POST /api/companies/:companyId/skill-shelf-requests/:requestId/publish', w => ({ path: `${C(w)}/skill-shelf-requests/no-such-request/publish`, body: {} }), [409, 409, 409, 409, 404, 401]),
  r('POST /api/companies/:companyId/skill-shelf-requests/:requestId/decline', w => ({ path: `${C(w)}/skill-shelf-requests/no-such-request/decline`, body: {} }), [409, 409, 409, 409, 404, 401]),
  r('GET /api/companies/:companyId/me/skill-shelf',w => ({ path: `${C(w)}/me/skill-shelf` }), [409, 409, 409, 409, 404, 401]),
  // The AI's routes take a record token (Bearer), never a session: every caller here has only a session.
  r('GET /api/records-ai/types', () => ({ path: '/api/records-ai/types' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/my-turn', () => ({ path: '/api/records-ai/my-turn' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/query', () => ({ path: '/api/records-ai/query', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/item/:recordId', () => ({ path: '/api/records-ai/item/deal-nosuch01' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/item/:recordId/history', () => ({ path: '/api/records-ai/item/deal-nosuch01/history' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/item', () => ({ path: '/api/records-ai/item', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/item/:recordId/actions/:action', () => ({ path: '/api/records-ai/item/deal-nosuch01/actions/start', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/item/:recordId/undo', () => ({ path: '/api/records-ai/item/deal-nosuch01/undo', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/companies/:companyId/records/item/:recordId/versions/:version', w => ({ path: `${C(w)}/records/item/deal-nosuch01/versions/1` }), [404, 404, 404, 404, 404, 401]),

  // Key broker (「API キー」)
  r('GET /api/companies/:companyId/broker', w => ({ path: `${C(w)}/broker` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/broker/keys', w => ({ path: `${C(w)}/broker/keys`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/keys/:keyId/secret', w => ({ path: `${C(w)}/broker/keys/${w.key}/secret`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PATCH /api/companies/:companyId/broker/keys/:keyId', w => ({ path: `${C(w)}/broker/keys/${w.key}`, body: { displayName: 1 } }), [400, 400, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/broker/keys/:keyId', w => ({ path: `${C(w)}/broker/keys/no-such-key` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/services/:service', w => ({ path: `${C(w)}/broker/services/gemini`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/services/:service/own-keys', w => ({ path: `${C(w)}/broker/services/gemini/own-keys`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/services/:service/read-only', w => ({ path: `${C(w)}/broker/services/hubspot/read-only`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/services/:service/default-key', w => ({ path: `${C(w)}/broker/services/gemini/default-key`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/relay-services/:service', w => ({ path: `${C(w)}/broker/relay-services/matrix-svc`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/broker/relay-services/:service', w => ({ path: `${C(w)}/broker/relay-services/no-such-service` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/broker/settings', w => ({ path: `${C(w)}/broker/settings`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/me/broker-tokens', w => ({ path: `${C(w)}/me/broker-tokens`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('DELETE /api/companies/:companyId/me/broker-tokens/:tokenId', w => ({ path: `${C(w)}/me/broker-tokens/${w.memberToken}` }), [404, 404, 200, 404, 404, 401],
    'the member\'s token: only its holder ends it'),
  // After the token rows: stopping every key also revokes every relay token of the company (key-broker.md), and rows run in order.
  r('POST /api/companies/:companyId/broker/stop-all', w => ({ path: `${C(w)}/broker/stop-all`, body: 'x' }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/broker-keys', w => ({ path: `${C(w)}/me/broker-keys` }), MEMBERS),
  r('PUT /api/companies/:companyId/me/broker-keys/:service', w => ({ path: `${C(w)}/me/broker-keys/gemini`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('DELETE /api/companies/:companyId/me/broker-keys/:service', w => ({ path: `${C(w)}/me/broker-keys/no-such-service` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/broker/:service/*', () => ({ path: '/api/broker/gemini/v1beta/models' }), [401, 401, 401, 401, 401, 401], 'a session is not a relay token'),
  r('POST /api/broker/:service/*', () => ({ path: '/api/broker/gemini/v1beta/models', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a relay token'),
  r('PUT /api/broker/:service/*', () => ({ path: '/api/broker/gemini/v1beta/models', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a relay token'),
  r('PATCH /api/broker/:service/*', () => ({ path: '/api/broker/gemini/v1beta/models', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a relay token'),
  r('DELETE /api/broker/:service/*', () => ({ path: '/api/broker/gemini/v1beta/models' }), [401, 401, 401, 401, 401, 401], 'a session is not a relay token'),

  // Git. A POST here carries no git body: 415 means the caller got past sign-in and access.
  // In the company repository what a member may push is the push checker's (path rules).
  r('GET /api/git/repos/:companyId', w => ({ path: `/api/git/repos/${w.co}` }), MEMBERS),
  r('GET /api/git-http/:repo/info/refs', w => ({ path: `/api/git-http/${w.co}.git/info/refs`, query: 'service=git-upload-pack' }), [200, 200, 200, 200, 403, 401]),
  r('POST /api/git-http/:repo/git-upload-pack', w => ({ path: `/api/git-http/${w.co}.git/git-upload-pack` }), [415, 415, 415, 415, 403, 401]),
  r('POST /api/git-http/:repo/git-receive-pack', w => ({ path: `/api/git-http/${w.co}.git/git-receive-pack` }), [415, 415, 415, 415, 403, 401]),
  r('GET /api/git-http/:repo/HEAD', w => ({ path: `/api/git-http/${w.co}.git/HEAD` }), [200, 200, 200, 200, 403, 401]),
  r('GET /api/git-http/:company/scopes/:repo/info/refs', w => ({ path: `/api/git-http/${w.co}/scopes/${w.privateScope}.git/info/refs`, query: 'service=git-upload-pack' }), [200, 200, 404, 200, 404, 401]),
  r('GET /api/git-http/:company/scopes/:repo/info/refs', w => ({ path: `/api/git-http/${w.co}/scopes/${w.privateScope}.git/info/refs`, query: 'service=git-receive-pack' }), [200, 200, 404, 403, 404, 401],
    'the manager reads the private folder but may not write in it'),
  r('POST /api/git-http/:company/scopes/:repo/git-upload-pack', w => ({ path: `/api/git-http/${w.co}/scopes/${w.privateScope}.git/git-upload-pack` }), [415, 415, 404, 415, 404, 401]),
  r('POST /api/git-http/:company/scopes/:repo/git-receive-pack', w => ({ path: `/api/git-http/${w.co}/scopes/${w.privateScope}.git/git-receive-pack` }), [415, 415, 404, 403, 404, 401]),
  r('GET /api/git-http/:company/scopes/:repo/HEAD', w => ({ path: `/api/git-http/${w.co}/scopes/${w.privateScope}.git/HEAD` }), [200, 200, 404, 200, 404, 401]),

  // Connector plugins (plugins.md): owners and admins; an unknown plugin is 404 after the role check.
  r('GET /api/companies/:companyId/plugins', w => ({ path: `${C(w)}/plugins` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/plugins/:pluginId', w => ({ path: `${C(w)}/plugins/no-such-plugin` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId', w => ({ path: `${C(w)}/plugins/no-such-plugin`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/enabled', w => ({ path: `${C(w)}/plugins/no-such-plugin/enabled`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/mapping', w => ({ path: `${C(w)}/plugins/no-such-plugin/mapping`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/read-scope', w => ({ path: `${C(w)}/plugins/no-such-plugin/read-scope`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/plugins/:pluginId/audience', w => ({ path: `${C(w)}/plugins/no-such-plugin/audience` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/audience', w => ({ path: `${C(w)}/plugins/no-such-plugin/audience`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/audience/preview', w => ({ path: `${C(w)}/plugins/no-such-plugin/audience/preview`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/plugins/:pluginId/users', w => ({ path: `${C(w)}/plugins/no-such-plugin/users` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/users', w => ({ path: `${C(w)}/plugins/no-such-plugin/users`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/plugin-use', w => ({ path: `${C(w)}/me/plugin-use` }), [200, 200, 200, 200, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/mapping/restore', w => ({ path: `${C(w)}/plugins/no-such-plugin/mapping/restore`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/mapping/check', w => ({ path: `${C(w)}/plugins/no-such-plugin/mapping/check`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/import', w => ({ path: `${C(w)}/plugins/no-such-plugin/import`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/records/:recordId/operations/:operation', w => ({ path: `${C(w)}/plugins/no-such-plugin/records/deal-nosuch01/operations/update_deal`, body: {} }), [404, 404, 404, 404, 404, 401],
    'any member: the record (it does not exist), the operation\'s who and the field policies decide'),
  r('GET /api/companies/:companyId/plugins/:pluginId/operations/:operationId', w => ({ path: `${C(w)}/plugins/no-such-plugin/operations/no-such-op` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/undo', w => ({ path: `${C(w)}/plugins/no-such-plugin/operations/no-such-op/undo`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/reconcile', w => ({ path: `${C(w)}/plugins/no-such-plugin/operations/no-such-op/reconcile`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/records-ai/plugins', () => ({ path: '/api/records-ai/plugins' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // Approval requests (approvals.md): any member reads what concerns them; approving is a session's, never the AI's.
  r('GET /api/companies/:companyId/approvals', w => ({ path: `${C(w)}/approvals`, query: 'scope=everyone' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/approvals/:approvalId', w => ({ path: `${C(w)}/approvals/approval-nosuch001` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/approvals/:approvalId/approve', w => ({ path: `${C(w)}/approvals/approval-nosuch001/approve`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/approvals/:approvalId/send-back', w => ({ path: `${C(w)}/approvals/approval-nosuch001/send-back`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/approvals/:approvalId/withdraw', w => ({ path: `${C(w)}/approvals/approval-nosuch001/withdraw`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/approvals/:approvalId/same-as', w => ({ path: `${C(w)}/approvals/approval-nosuch001/same-as`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/approval-batches', w => ({ path: `${C(w)}/approval-batches` }), [200, 200, 200, 200, 404, 401]),
  r('POST /api/companies/:companyId/approval-batches/:key/approve', w => ({ path: `${C(w)}/approval-batches/day:2026-12-21/approve`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/approval-batches/:key/send-back', w => ({ path: `${C(w)}/approval-batches/day:2026-12-21/send-back`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // 「OK を省く」 (ok-waivers.test.ts): a person's own on ACB's screen; an unknown type / rule / waiver is 404 (a grant missing its range 400); ending every one
  // of the company is an owner's / admin's.
  r('GET /api/companies/:companyId/ok-waivers', w => ({ path: `${C(w)}/ok-waivers` }), [200, 200, 200, 200, 404, 401]),
  r('POST /api/companies/:companyId/ok-waivers', w => ({ path: `${C(w)}/ok-waivers`, body: { type: 'nosuch', rule: 'nosuch' } }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/ok-waivers/decline', w => ({ path: `${C(w)}/ok-waivers/decline`, body: { type: 'nosuch', rule: 'nosuch' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/ok-waivers/stop-all', w => ({ path: `${C(w)}/ok-waivers/stop-all` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/ok-waiver-ends/:waiverId', w => ({ path: `${C(w)}/ok-waiver-ends/okw_nosuch0001` }), [404, 404, 404, 404, 404, 401]),
  // 「管理する人に頼む」 (approvals.md "Skills asked to be shared"): any member asks and reads their own; the files only for whoever may approve.
  r('GET /api/companies/:companyId/skill-asks', w => ({ path: `${C(w)}/skill-asks` }), [200, 200, 200, 200, 404, 401]),
  r('POST /api/companies/:companyId/skill-asks', w => ({ path: `${C(w)}/skill-asks`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/skill-asks/:approvalId/files', w => ({ path: `${C(w)}/skill-asks/approval-nosuch001/files` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/skill-asks/:approvalId/approve', w => ({ path: `${C(w)}/skill-asks/approval-nosuch001/approve`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/skill-asks/:approvalId/may-place', w => ({ path: `${C(w)}/skill-asks/approval-nosuch001/may-place` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/skill-asks/:approvalId/placed', w => ({ path: `${C(w)}/skill-asks/approval-nosuch001/placed`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/records-ai/approvals', () => ({ path: '/api/records-ai/approvals' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/approvals/:approvalId', () => ({ path: '/api/records-ai/approvals/approval-nosuch001' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/companies/:companyId/plugins/:pluginId/create/:operation', w => ({ path: `${C(w)}/plugins/no-such-plugin/create/create_deal`, body: {} }), [409, 409, 409, 409, 404, 401],
    'any member: the plugin (not running here), the operation\'s who and its policy decide; never auto (milestone 4)'),
  r('POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/recreate', w => ({ path: `${C(w)}/plugins/no-such-plugin/operations/no-such-op/recreate`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/calls/:call', w => ({ path: `${C(w)}/plugins/no-such-plugin/calls/diagnose`, body: {} }), [409, 409, 409, 409, 404, 401],
    'any member: the plugin (not running here) and the call\'s who decide'),
  r('GET /api/companies/:companyId/plugins/:pluginId/access-log', w => ({ path: `${C(w)}/plugins/no-such-plugin/access-log` }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/records-ai/plugins/:pluginId/calls/:call', () => ({ path: '/api/records-ai/plugins/no-such-plugin/calls/diagnose', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/plugins/:pluginId/ops/:op', () => ({ path: '/api/records-ai/plugins/no-such-plugin/ops/compute.run', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/plugins/:pluginId/create/:operation', () => ({ path: '/api/records-ai/plugins/no-such-plugin/create/create_deal', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/plugins/:pluginId/records/:recordId/operations/:operation', () => ({ path: '/api/records-ai/plugins/no-such-plugin/records/deal-nosuch01/operations/update_deal', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/plugins/:pluginId/operations/:operationId', () => ({ path: '/api/records-ai/plugins/no-such-plugin/operations/no-such-op' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/companies/:companyId/plugins/:pluginId/connection/renew', w => ({ path: `${C(w)}/plugins/no-such-plugin/connection/renew`, body: {} }), [404, 404, 403, 403, 404, 401]),

  // Outbound mail (outbound-mail.md): any member drafts; a draft is its author's only (404 for
  // everyone else, like a missing one). Sending, typed addresses, resolve and discard: the
  // session routes only — the AI's routes have none of them.
  r('POST /api/companies/:companyId/outbound-recipients', w => ({ path: `${C(w)}/outbound-recipients`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/outbound', w => ({ path: `${C(w)}/outbound`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/outbound/:messageId', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001` }), [404, 404, 404, 404, 404, 401]),
  r('PUT /api/companies/:companyId/outbound/:messageId', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/outbound/:messageId/recipients', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/recipients` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/outbound/:messageId/recipients', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/recipients`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/outbound/:messageId/send', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/send`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/outbound/:messageId/resolve', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/resolve`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/outbound/:messageId/discard', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/discard`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // PDF attachments (outbound-mail.md "Attachments"): the draft's author only, like every draft route.
  r('POST /api/companies/:companyId/outbound/:messageId/attachments', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/attachments`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('DELETE /api/companies/:companyId/outbound/:messageId/attachments/:sha256', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/attachments/0000000000000000000000000000000000000000000000000000000000000000?expectedVersion=1` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/outbound/:messageId/attachments/:sha256', w => ({ path: `${C(w)}/outbound/outbound_message-nosuch0000000001/attachments/0000000000000000000000000000000000000000000000000000000000000000` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/records-ai/outbound-recipients', () => ({ path: '/api/records-ai/outbound-recipients', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/outbound', () => ({ path: '/api/records-ai/outbound', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/outbound/:messageId', () => ({ path: '/api/records-ai/outbound/outbound_message-nosuch0000000001' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('PUT /api/records-ai/outbound/:messageId', () => ({ path: '/api/records-ai/outbound/outbound_message-nosuch0000000001', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/outbound/:messageId/attachments', () => ({ path: '/api/records-ai/outbound/outbound_message-nosuch0000000001/attachments', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('DELETE /api/records-ai/outbound/:messageId/attachments/:sha256', () => ({ path: '/api/records-ai/outbound/outbound_message-nosuch0000000001/attachments/0000000000000000000000000000000000000000000000000000000000000000' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),

  // The Google connection (google-connector.md): the client and members' grants are owner/admin;
  // a member's own permission is any member's; Google's return to the server is public.
  r('GET /api/companies/:companyId/google', w => ({ path: `${C(w)}/google` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/google/client', w => ({ path: `${C(w)}/google/client`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/google/enabled', w => ({ path: `${C(w)}/google/enabled`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/google/picker', w => ({ path: `${C(w)}/google/picker`, body: {} }), [404, 404, 403, 403, 404, 401], 'Google is not set up here: the owner / admin pass the role check and find no client'),
  r('DELETE /api/companies/:companyId/google/grants/:userId', w => ({ path: `${C(w)}/google/grants/pm-nobody` }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/google', w => ({ path: `${C(w)}/me/google` }), MEMBERS),
  r('POST /api/companies/:companyId/me/google/connect', w => ({ path: `${C(w)}/me/google/connect`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('DELETE /api/companies/:companyId/me/google', w => ({ path: `${C(w)}/me/google` }), MEMBERS, 'nothing to stop: answers the member\'s own (empty) state'),
  // The minutes intake (minutes.md): the folder setting is owner/admin; a member checks their own calendar
  // (Google is not set up here: refused, nothing is read) and reads minutes they are the assignee or an attendee of.
  r('GET /api/companies/:companyId/google/minutes-folder', w => ({ path: `${C(w)}/google/minutes-folder` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/google/minutes-folder', w => ({ path: `${C(w)}/google/minutes-folder`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/me/minutes/check', w => ({ path: `${C(w)}/me/minutes/check`, body: {} }), [403, 403, 403, 403, 404, 401], 'Google is not set up in this company: GOOGLE_STOPPED, nothing is read (no folder is needed since 2026-11-04)'),
  r('GET /api/companies/:companyId/me/minutes/item/:recordId/text', w => ({ path: `${C(w)}/me/minutes/item/minutes-nosuch01/text` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/me/minutes/item/:recordId/findings', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/findings` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/minutes/item/:recordId/findings/hide', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/findings/hide`, body: { version: 'v', finding: 'all' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/minutes/item/:recordId/findings/put-back', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/findings/put-back`, body: { version: 'v', finding: 'all' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/minutes/item/:recordId/bundle', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/bundle`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/minutes/item/:recordId/no-bundle', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/no-bundle`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/me/minutes/item/:recordId/bundle-question', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/bundle-question` }), [404, 404, 404, 404, 404, 401]),
  // Meetings for their attendees (minutes.md): any member sees their own 「届きました」; the buttons
  // answer one of a meeting's people only (anyone else: the meeting does not exist — 404).
  r('GET /api/companies/:companyId/me/minutes/arrivals', w => ({ path: `${C(w)}/me/minutes/arrivals` }), MEMBERS, 'only meetings the member is on the list of'),
  r('POST /api/companies/:companyId/me/minutes/item/:recordId/read-request', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/read-request`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/minutes/item/:recordId/skip', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/skip`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('PUT /api/companies/:companyId/me/minutes/item/:recordId/auto-series', w => ({ path: `${C(w)}/me/minutes/item/meeting-nosuch01/auto-series`, body: { auto: true } }), [404, 404, 404, 404, 404, 401]),
  // 「届いた議事録を AI が自動で読む」: the member's own setting only (no member id in the path or body).
  r('GET /api/companies/:companyId/me/minutes/auto-read', w => ({ path: `${C(w)}/me/minutes/auto-read` }), MEMBERS, 'the caller\'s own setting'),
  r('PUT /api/companies/:companyId/me/minutes/auto-read', w => ({ path: `${C(w)}/me/minutes/auto-read`, body: { mode: 'sometimes' } }), [400, 400, 400, 400, 404, 401], 'the caller\'s own setting; a bad mode is refused before anything is written'),
  r('GET /api/companies/:companyId/me/minutes/bundle-questions', w => ({ path: `${C(w)}/me/minutes/bundle-questions` }), MEMBERS, 'only the member\'s own meetings are answered'),
  r('GET /api/records-ai/minutes/:recordId/text', () => ({ path: '/api/records-ai/minutes/minutes-nosuch01/text' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/minutes/:recordId/finish', () => ({ path: '/api/records-ai/minutes/meeting-nosuch01/finish', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/minutes/:recordId/bundle', () => ({ path: '/api/records-ai/minutes/meeting-nosuch01/bundle', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // The member's own notices (notifications.md): any member, their own only (no user id in the path).
  r('GET /api/companies/:companyId/me/notifications', w => ({ path: `${C(w)}/me/notifications` }), MEMBERS),
  r('POST /api/companies/:companyId/me/notifications/read', w => ({ path: `${C(w)}/me/notifications/read`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/me/notifications/settings', w => ({ path: `${C(w)}/me/notifications/settings` }), MEMBERS),
  r('PUT /api/companies/:companyId/me/notifications/settings', w => ({ path: `${C(w)}/me/notifications/settings`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // A colleague's nudge (催促, notifications.md "A colleague's nudge"): any member's own press, a session only.
  r('POST /api/companies/:companyId/nudges', w => ({ path: `${C(w)}/nudges`, body: {} }), [400, 400, 400, 400, 404, 401], 'any member; who it reaches is the record\'s rule'),
  // Google Drive (google-drive.md): the member's own pick tickets and picks (any member); the AI's routes need a record token.
  r('POST /api/companies/:companyId/me/google/drive/picker', w => ({ path: `${C(w)}/me/google/drive/picker`, body: {} }), [400, 400, 400, 400, 404, 401], 'released apps\' Picker window: fails closed for everyone with a body'),
  r('POST /api/companies/:companyId/me/google/drive/pick-tickets', w => ({ path: `${C(w)}/me/google/drive/pick-tickets`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/me/google/drive/pick-tickets/:ticketId', w => ({ path: `${C(w)}/me/google/drive/pick-tickets/ticket-nosuch` }), [404, 404, 404, 404, 404, 401], 'the member\'s own ticket only'),
  r('DELETE /api/companies/:companyId/me/google/drive/pick-tickets/:ticketId', w => ({ path: `${C(w)}/me/google/drive/pick-tickets/ticket-nosuch` }), [404, 404, 404, 404, 404, 401], 'the member\'s own ticket only'),
  r('POST /api/companies/:companyId/me/google/drive/picks', w => ({ path: `${C(w)}/me/google/drive/picks`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/me/google/drive/attach-copy', w => ({ path: `${C(w)}/me/google/drive/attach-copy`, body: { fileId: 'file-nosuch' } }), [403, 403, 403, 403, 404, 401], 'only a file the caller picked or put, refused before Google (google-drive.test.ts)'),
  r('GET /api/companies/:companyId/me/google/drive/files', w => ({ path: `${C(w)}/me/google/drive/files` }), MEMBERS, 'only the caller\'s own picks and puts (google-drive.test.ts)'),
  r('POST /api/companies/:companyId/me/google/drive/overwrite-confirmations/:confirmationId', w => ({ path: `${C(w)}/me/google/drive/overwrite-confirmations/drive-confirm-nosuch`, body: { action: 'confirm' } }), [404, 404, 404, 404, 404, 401], 'the member\'s own confirmation only (google-drive-continue.test.ts)'),
  r('GET /api/companies/:companyId/me/google/drive/trusted-folders', w => ({ path: `${C(w)}/me/google/drive/trusted-folders` }), MEMBERS, 'only the caller\'s own trusted folders (google-drive-audience.test.ts)'),
  r('DELETE /api/companies/:companyId/me/google/drive/trusted-folders/:folderId', w => ({ path: `${C(w)}/me/google/drive/trusted-folders/fake-folder-nosuch-0001` }), [404, 404, 404, 404, 404, 401], 'the member\'s own trust only (google-drive-audience.test.ts)'),
  r('GET /api/companies/:companyId/me/google/drive/view/:fileId', w => ({ path: `${C(w)}/me/google/drive/view/fake-video-nosuch-0001` }), [403, 403, 403, 403, 404, 401], 'session only; the member\'s own view pick (google-drive-stream.test.ts); Google is not set up here: GOOGLE_STOPPED'),
  // The member's AI asks when the member is taken (calendar.md "Free slots for the AI"): its own calendar only, times only.
  r('GET /api/records-ai/calendar/busy', () => ({ path: '/api/records-ai/calendar/busy' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/google/drive/status', () => ({ path: '/api/records-ai/google/drive/status' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/google/drive/read', () => ({ path: '/api/records-ai/google/drive/read', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/google/drive/put', () => ({ path: '/api/records-ai/google/drive/put', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/job-proposals-ai/places', () => ({ path: '/api/records-ai/job-proposals-ai/places' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/job-proposals-ai/candidates', () => ({ path: '/api/records-ai/job-proposals-ai/candidates', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/google/drive/puts/:putId', () => ({ path: '/api/records-ai/google/drive/puts/drive-put-nosuch' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /manual', () => ({ path: '/manual' }), [301, 301, 301, 301, 301, 401], 'the user manual, for any signed-in account (owner decision 2026-11-23); /manual → /manual/index.html'),
  r('GET /manual/*', () => ({ path: '/manual/index.html' }), [200, 200, 200, 200, 200, 401], 'the user manual (built from manual/ for this test), the same for every signed-in account, whatever its company; none without a session (owner decision 2026-11-23)'),
  // The outsider owns another company: an owner / admin anywhere reads the guide (it is the same for every company).
  r('GET /manual-admin', () => ({ path: '/manual-admin' }), [301, 301, 404, 404, 301, 401], 'the administrator guide, for owners and admins of any company; anyone else signed in gets the 404 of a path that names nothing; /manual-admin → /manual-admin/index.html'),
  r('GET /manual-admin/*', () => ({ path: '/manual-admin/index.html' }), [200, 200, 404, 404, 200, 401], 'the administrator guide (built from manual-admin/ for this test): owners and admins of this or another company (the outsider owns one); a member or 部署の管理役 gets 404, as for a page that does not exist; none without a session'),
  // The phone page (routes/phone.ts): any signed-in account opens its files (what it shows is each company's own, by session).
  r('GET /m', () => ({ path: '/m' }), [200, 200, 200, 200, 200, 401], 'the phone page, for any signed-in account; none without a session'),
  r('GET /m/*', () => ({ path: '/m/phone.js' }), [200, 200, 200, 200, 200, 401], 'the phone page\'s fixed files, for any signed-in account; none without a session'),
  r('GET /api/google-picker', () => ({ path: '/api/google-picker' }), [200, 200, 200, 200, 200, 200], 'public: the static Picker page; it holds no secret (the pick ticket is in the URL fragment)'),
  r('POST /api/google-picker/config', () => ({ path: '/api/google-picker/config', body: {} }), [410, 410, 410, 410, 410, 410], 'public: the one-time pick ticket is the proof; no ticket, nothing'),
  r('POST /api/google-picker/result', () => ({ path: '/api/google-picker/result', body: {} }), [410, 410, 410, 410, 410, 410], 'public: the one-time pick ticket is the proof; no ticket, nothing'),
  r('GET /api/oauth/:provider/callback', () => ({ path: '/api/oauth/google/callback' }), [400, 400, 400, 400, 400, 400], 'public: Google sends the browser back without a session; no state finds nothing'),
  // 「今日の予定」 (calendar.md): any member, their own calendar only (nothing in the request names
  // another person); Google is not set up here, so the answer is an empty list with a reason.
  r('GET /api/companies/:companyId/me/calendar/today', w => ({ path: `${C(w)}/me/calendar/today` }), MEMBERS, 'Google not set up: an empty list and `stopped`, nothing read'),
  r('GET /api/companies/:companyId/me/calendar/upcoming', w => ({ path: `${C(w)}/me/calendar/upcoming` }), MEMBERS, 'とまり N10, the same: own calendar only, 14 days at most, nothing read here'),

  // Invitations
  r('GET /api/companies/:companyId/invitations', w => ({ path: `${C(w)}/invitations` }), [200, 200, 403, 403, 403, 401]),
  r('POST /api/companies/:companyId/invitations', w => ({ path: `${C(w)}/invitations`, body: { role: 'nobody' } }), [400, 400, 403, 403, 403, 401]),
  r('DELETE /api/companies/:companyId/invitations/:invitationId', w => ({ path: `${C(w)}/invitations/no-such-invitation` }), [404, 404, 403, 403, 403, 401]),

  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // 「仕事の道具をつなぐ」 (google-connector.md): the admin's company-level feature switch; a member's 「あとで」.
  r('PUT /api/companies/:companyId/google/features', w => ({ path: `${C(w)}/google/features`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/me/calendar/entries/:entryId/check', w => ({ path: `${C(w)}/me/calendar/entries/entry-nosuch-01/check`, body: {} }), [400, 400, 400, 400, 404, 401], 'the member\'s own calendar only (calendar-entry.test.ts)'),
  r('PUT /api/companies/:companyId/me/calendar/entries/:entryId', w => ({ path: `${C(w)}/me/calendar/entries/entry-nosuch-01`, body: {} }), [400, 400, 400, 400, 404, 401], 'the member\'s own calendar only'),
  r('DELETE /api/companies/:companyId/me/calendar/entries/:entryId', w => ({ path: `${C(w)}/me/calendar/entries/entry-nosuch-01` }), MEMBERS, 'own calendar only; Google not set up: `stopped`, nothing deleted'),
  r('PUT /api/companies/:companyId/me/google/seen', w => ({ path: `${C(w)}/me/google/seen` }), MEMBERS, 'the member\'s own seen list (nothing offered while Google is not set up)'),
  r('PUT /api/companies/:companyId/me/slack/seen', w => ({ path: `${C(w)}/me/slack/seen` }), MEMBERS, 'the member\'s own seen list (nothing offered while Slack is not set up)'),
  // 「つないでいるサービス」 (connector-roles.md): owners / admins; a role or connector name is not an object.
  r('GET /api/companies/:companyId/connectors', w => ({ path: `${C(w)}/connectors` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/connector-roles/:role', w => ({ path: `${C(w)}/connector-roles/calendar`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/connectors/:connectorId/enabled', w => ({ path: `${C(w)}/connectors/google/enabled`, body: {} }), [400, 400, 403, 403, 404, 401]),
  // 受信を読む … off / on (google-connector.md): any member, their own grant only.
  r('PUT /api/companies/:companyId/me/google/features', w => ({ path: `${C(w)}/me/google/features`, body: {} }), [400, 400, 400, 400, 404, 401]),
  // 「本人の許可で中継する」 (google-connector.md "The relay"): the settings are owners / admins; a member reads their own.
  r('GET /api/companies/:companyId/google/relay', w => ({ path: `${C(w)}/google/relay` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/google/relay', w => ({ path: `${C(w)}/google/relay`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/google/relay/members/:userId', w => ({ path: `${C(w)}/google/relay/members/pm-nobody`, body: { stopped: true } }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/google/relay/shared-drives', w => ({ path: `${C(w)}/google/relay/shared-drives`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/google/relay/shared-drives/:driveId', w => ({ path: `${C(w)}/google/relay/shared-drives/0AnoSuchDrive000000` }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/google/relay', w => ({ path: `${C(w)}/me/google/relay` }), MEMBERS, 'the member\'s own relay view and records'),
  // The Slack connection (slack-connector.md): the company's app and members' grants are owner/admin;
  // a member's own permission is theirs. Slack's events are public: an unsigned request is an empty 401 for everyone.
  r('GET /api/companies/:companyId/slack', w => ({ path: `${C(w)}/slack` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/slack/app', w => ({ path: `${C(w)}/slack/app`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/slack/enabled', w => ({ path: `${C(w)}/slack/enabled`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/slack/grants/:userId', w => ({ path: `${C(w)}/slack/grants/pm-nobody` }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/slack', w => ({ path: `${C(w)}/me/slack` }), MEMBERS),
  r('POST /api/companies/:companyId/me/slack/connect', w => ({ path: `${C(w)}/me/slack/connect`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('PUT /api/companies/:companyId/me/slack/features', w => ({ path: `${C(w)}/me/slack/features`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('DELETE /api/companies/:companyId/me/slack', w => ({ path: `${C(w)}/me/slack` }), MEMBERS, 'nothing to stop: answers the member\'s own (empty) state'),
  r('POST /api/slack/events/:companyId', w => ({ path: `/api/slack/events/${w.co}`, body: {} }), [401, 401, 401, 401, 401, 401], 'public: Slack signs with the company\'s own signing secret; unsigned → 401'),
  // The card's 元のスレッド (outbound-mail.md "Replies"): any member, only a record they read; a missing one is 404.
  r('GET /api/companies/:companyId/threads/:recordId', w => ({ path: `${C(w)}/threads/interaction-nosuch01` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/records-ai/threads/:recordId', () => ({ path: '/api/records-ai/threads/interaction-nosuch01' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // 「返事の下書きを、わたしの書き方に合わせる」: the member's own sent messages, only through a connector serving a role now.
  r('GET /api/companies/:companyId/me/writing-sources', w => ({ path: `${C(w)}/me/writing-sources` }), MEMBERS, 'the member\'s own sources (none while nothing is connected)'),
  r('GET /api/companies/:companyId/me/writing-sources/:connectorId/history', w => ({ path: `${C(w)}/me/writing-sources/nosuch/history?after=2026-11-01&page=1` }), [404, 404, 404, 404, 404, 401], 'no connector serves a role with the capability in this company'),
  r('PUT /api/companies/:companyId/me/writing-history', w => ({ path: `${C(w)}/me/writing-history`, body: {} }), [400, 400, 400, 400, 404, 401], 'the member\'s own history permission: on must be given'),
  r('GET /api/companies/:companyId/me/writing-sources/:connectorId/samples', w => ({ path: `${C(w)}/me/writing-sources/nosuch/samples` }), [404, 404, 404, 404, 404, 401], 'no connector serves a role with the capability in this company'),
  // Webhooks (webhooks.md): owners and admins manage it; the mouth itself is public, its secret the proof.
  r('GET /api/companies/:companyId/webhook-endpoints', w => ({ path: `${C(w)}/webhook-endpoints` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/webhook-endpoints', w => ({ path: `${C(w)}/webhook-endpoints?pluginId=sample-hub` }), [200, 200, 403, 403, 404, 401], 'one connector\'s share narrows, never widens: still owners / admins'),
  r('POST /api/companies/:companyId/webhook-endpoints', w => ({ path: `${C(w)}/webhook-endpoints`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/webhook-endpoints/:endpointId/secret', w => ({ path: `${C(w)}/webhook-endpoints/nosuch/secret`, body: { secretVersion: 1 } }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/webhook-endpoints/:endpointId/revoke', w => ({ path: `${C(w)}/webhook-endpoints/nosuch/revoke`, body: { secretVersion: 1 } }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/webhook-endpoints/:endpointId/enabled', w => ({ path: `${C(w)}/webhook-endpoints/nosuch/enabled`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/webhooks/:endpointId', () => ({ path: `/api/webhooks/wh_${'0'.repeat(43)}`, body: {} }), [401, 401, 401, 401, 401, 401], 'public: the endpoint\'s own secret signs the body; unsigned → 401'),
  // lane A ▲
  // lane B ▼
  // Matching people and companies (名寄せ, identity.md): any member, only records they can read;
  // an unreadable or missing 相手 / proposal is one answer (404).
  r('GET /api/companies/:companyId/identities/records/:recordId', w => ({ path: `${C(w)}/identities/records/customer-nosuch01` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/identities/records/:recordId/split', w => ({ path: `${C(w)}/identities/records/customer-nosuch01/split` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/identities/proposals', w => ({ path: `${C(w)}/identities/proposals` }), MEMBERS),
  r('POST /api/companies/:companyId/identities/proposals', w => ({ path: `${C(w)}/identities/proposals`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/identities/proposals/:proposalId/approve', w => ({ path: `${C(w)}/identities/proposals/no-such-proposal/approve` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/identities/proposals/:proposalId/reject', w => ({ path: `${C(w)}/identities/proposals/no-such-proposal/reject` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/records-ai/identities/proposals', () => ({ path: '/api/records-ai/identities/proposals', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/identities/records/:recordId', () => ({ path: '/api/records-ai/identities/records/customer-nosuch01' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // Messages that came in (来た連絡, inbox.md): settings read by any member, changed by owners/admins;
  // everything else is the caller's own (status, set-aside list) or what they can read (department, claim).
  r('GET /api/companies/:companyId/inbox-settings', w => ({ path: `${C(w)}/inbox-settings` }), MEMBERS),
  r('PUT /api/companies/:companyId/inbox-settings', w => ({ path: `${C(w)}/inbox-settings`, body: { multipleTo: 'nobody' } }), [400, 400, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/inbox/status', w => ({ path: `${C(w)}/inbox/status` }), MEMBERS),
  r('POST /api/companies/:companyId/inbox/backfill', w => ({ path: `${C(w)}/inbox/backfill`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/inbox/set-aside', w => ({ path: `${C(w)}/inbox/set-aside` }), MEMBERS),
  r('GET /api/companies/:companyId/inbox/department', w => ({ path: `${C(w)}/inbox/department` }), MEMBERS),
  r('POST /api/companies/:companyId/inbox/items/:recordId/claim', w => ({ path: `${C(w)}/inbox/items/interaction-nosuch01/claim`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // 返事が要る (inbox.md "返事が要る"): a message the caller does not read is the missing record's 404, before the body.
  r('POST /api/companies/:companyId/inbox/items/:recordId/needs-reply', w => ({ path: `${C(w)}/inbox/items/interaction-nosuch01/needs-reply`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // 「連絡」1枚 (inbox.md "One contact"): a contact the caller does not read is the missing record's 404, before the body.
  r('GET /api/companies/:companyId/inbox/items/:recordId/contact', w => ({ path: `${C(w)}/inbox/items/interaction-nosuch01/contact` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/inbox/items/:recordId/finish', w => ({ path: `${C(w)}/inbox/items/interaction-nosuch01/finish`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/inbox/items/:recordId/finish/undo', w => ({ path: `${C(w)}/inbox/items/interaction-nosuch01/finish/undo`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/inbox/items/:recordId/drafts/:draftId/restore', w => ({ path: `${C(w)}/inbox/items/interaction-nosuch01/drafts/outbound_message-nosuch01/restore`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/records-ai/inbox/items/:recordId', () => ({ path: '/api/records-ai/inbox/items/interaction-nosuch01' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('GET /api/records-ai/inbox/reply-context/:recordId', () => ({ path: '/api/records-ai/inbox/reply-context/interaction-nosuch01' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/inbox/items/:recordId/judgement', () => ({ path: '/api/records-ai/inbox/items/interaction-nosuch01/judgement', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/inbox/items/:recordId/reply-check', () => ({ path: '/api/records-ai/inbox/items/interaction-nosuch01/reply-check', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // A plugin screen's bridge (plugin-frame.md): any member's session; a plugin nobody granted is the bridge's one 403.
  r('POST /api/companies/:companyId/plugin-bridge', w => ({ path: `${C(w)}/plugin-bridge`, body: { pluginId: 'no-such-plugin', version: '0.1.0', op: 'records.query', args: { type: 'deal' } } }), [403, 403, 403, 403, 404, 401]),
  // lane B ▲
  // lane C ▼
  // Plugin trust P2: any member, their own company's signed documents only (no object id: the company is the member's).
  r('GET /api/companies/:companyId/plugin-trust', w => ({ path: `${C(w)}/plugin-trust` }), [200, 200, 200, 200, 404, 401]),
  // Plugin packages for the members' apps (plan C2): any member, only a version their policy lists (none here: 404).
  r('GET /api/companies/:companyId/plugins/:pluginId/package/:version', w => ({ path: `${C(w)}/plugins/no-such-plugin/package/0.1.0` }), [404, 404, 404, 404, 404, 401]),
  // Business roles (plan C3, plugin-roles.md): the company's assignment is owner/admin; a まとまり's override
  // also its department's manager (the plugin and the まとまり are looked up first: 404 for everyone here).
  r('GET /api/companies/:companyId/plugins/:pluginId/step-jobs', w => ({ path: `${C(w)}/plugins/no-such-plugin/step-jobs` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/step-jobs/:step', w => ({ path: `${C(w)}/plugins/no-such-plugin/step-jobs/morning`, body: { userId: 'u' } }), [404, 404, 403, 403, 404, 401]),
  r('DELETE /api/companies/:companyId/plugins/:pluginId/step-jobs/:step', w => ({ path: `${C(w)}/plugins/no-such-plugin/step-jobs/morning` }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/plugins/:pluginId/roles', w => ({ path: `${C(w)}/plugins/no-such-plugin/roles` }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/plugins/:pluginId/money-batches', w => ({ path: `${C(w)}/plugins/no-such-plugin/money-batches` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/money-batches/:field', w => ({ path: `${C(w)}/plugins/no-such-plugin/money-batches/amount`, body: {} }), [404, 404, 403, 403, 404, 401]),
  // The company spreadsheets a business's sheets are copied into (services/sheet-copies.ts): owner / admin only.
  r('GET /api/companies/:companyId/plugins/:pluginId/sheets', w => ({ path: `${C(w)}/plugins/no-such-plugin/sheets` }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/sheets/:sheet/check', w => ({ path: `${C(w)}/plugins/no-such-plugin/sheets/forecast/check`, body: { link: 'https://docs.google.com/spreadsheets/d/abc/edit' } }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/sheets/:sheet/approve', w => ({ path: `${C(w)}/plugins/no-such-plugin/sheets/forecast/approve`, body: { link: 'https://docs.google.com/spreadsheets/d/abc/edit', groups: [] } }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/sheets/:sheet/end', w => ({ path: `${C(w)}/plugins/no-such-plugin/sheets/forecast/end`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/sheet-places/:destinationId/empty', w => ({ path: `${C(w)}/plugins/no-such-plugin/sheet-places/no-such-place/empty`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/roles/:role', w => ({ path: `${C(w)}/plugins/no-such-plugin/roles/approver`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/roles/:role/bundles/:recordId', w => ({ path: `${C(w)}/plugins/no-such-plugin/roles/approver/bundles/deal-nosuch01`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // A business plugin's steps (plan C5, plugin-steps.md): the company's Skill per step is owner/admin; a member's
  // 「AI の番」 of steps, the steps on a record and a person's start are any member's (the record decides: 404 here).
  r('GET /api/companies/:companyId/plugins/:pluginId/step-skills', w => ({ path: `${C(w)}/plugins/no-such-plugin/step-skills` }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/step-skills/:step', w => ({ path: `${C(w)}/plugins/no-such-plugin/step-skills/work`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/step-settings/:step', w => ({ path: `${C(w)}/plugins/no-such-plugin/step-settings/work`, body: {} }), [404, 404, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/me/plugin-step-turns', w => ({ path: `${C(w)}/me/plugin-step-turns` }), MEMBERS),
  r('GET /api/companies/:companyId/me/plugin-steps/records/:recordId', w => ({ path: `${C(w)}/me/plugin-steps/records/deal-nosuch01` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/me/plugin-steps/records/:recordId/made-files', w => ({ path: `${C(w)}/me/plugin-steps/records/deal-nosuch01/made-files` }), [200, 200, 200, 200, 404, 401], 'none listed: the same empty list whether the record exists or not'),
  r('GET /api/companies/:companyId/me/plugin-steps/meetings/:recordId', w => ({ path: `${C(w)}/me/plugin-steps/meetings/meeting-nosuch01` }), [200, 200, 200, 200, 404, 401], 'one not read by the member is answered as one with nothing to say'),
  r('POST /api/companies/:companyId/me/plugin-steps/meetings/:recordId/start', w => ({ path: `${C(w)}/me/plugin-steps/meetings/meeting-nosuch01/start` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/me/plugin-steps/consultations', w => ({ path: `${C(w)}/me/plugin-steps/consultations`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/me/plugin-steps/results', w => ({ path: `${C(w)}/me/plugin-steps/results`, body: { conversationId: 'conv-none', runId: 'bf_none', result: { result: 'done' } } }), MEMBERS, 'a consultation or a work that is not the caller\'s own moves nothing and is answered as one with nothing to move (on-result.test.ts)'),
  r('GET /api/companies/:companyId/me/plugin-steps/consultations/:conversationId', w => ({ path: `${C(w)}/me/plugin-steps/consultations/conv-none` }), MEMBERS),
  r('POST /api/companies/:companyId/me/plugin-steps/records/:recordId/:pluginId/:step/start', w => ({ path: `${C(w)}/me/plugin-steps/records/deal-nosuch01/no-such-plugin/work/start`, body: {} }), [404, 404, 404, 404, 404, 401]),
  // 「ブラウザ操作」 plans (agent-browser.md "Plans, executions, permits and locks"): a person's session; a plan and
  // its execution are their member's own (anyone else's is one that does not exist); grants are owner/admin's;
  // the report takes the execution's secret, never a session.
  r('POST /api/companies/:companyId/browser-plans', w => ({ path: `${C(w)}/browser-plans`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-plans-open', w => ({ path: `${C(w)}/browser-plans-open` }), MEMBERS),
  r('GET /api/companies/:companyId/browser-plans/:planId', w => ({ path: `${C(w)}/browser-plans/${NO_SUCH_PLAN}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-plans/:planId/approve', w => ({ path: `${C(w)}/browser-plans/${NO_SUCH_PLAN}/approve`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-plans/:planId/cancel', w => ({ path: `${C(w)}/browser-plans/${NO_SUCH_PLAN}/cancel` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-plans/:planId/claim', w => ({ path: `${C(w)}/browser-plans/${NO_SUCH_PLAN}/claim` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-executions/:executionId/send-permit', w => ({ path: `${C(w)}/browser-executions/${NO_SUCH_EXECUTION}/send-permit` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-executions/:executionId/confirm', w => ({ path: `${C(w)}/browser-executions/${NO_SUCH_EXECUTION}/confirm`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/browser-executions-waiting', w => ({ path: `${C(w)}/browser-executions-waiting` }), MEMBERS),
  r('GET /api/companies/:companyId/browser-type-grants', w => ({ path: `${C(w)}/browser-type-grants` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/browser-type-grants/:userId', w => ({ path: `${C(w)}/browser-type-grants/${USER.member}`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/browser-executions/report', () => ({ path: '/api/browser-executions/report', body: { result: 'succeeded' } }), [401, 401, 401, 401, 401, 401], 'the execution secret, never a session'),
  // クラウド実行 Level 1: the cloud runner's own route — its key, its id and a pass, never a session (cloud-runner.test.ts).
  r('POST /api/cloud-runner/claim', () => ({ path: '/api/cloud-runner/claim', body: {} }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('GET /api/cloud-runner/stop', () => ({ path: '/api/cloud-runner/stop' }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('POST /api/cloud-runner/renew', () => ({ path: '/api/cloud-runner/renew', body: { generation: 1 } }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('GET /api/cloud-runner/skill', () => ({ path: '/api/cloud-runner/skill' }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('GET /api/cloud-runner/minutes/:meetingId', () => ({ path: '/api/cloud-runner/minutes/meeting-0000000000000000' }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('POST /api/cloud-runner/finish', () => ({ path: '/api/cloud-runner/finish', body: {} }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('GET /api/cloud-runner/run', () => ({ path: '/api/cloud-runner/run' }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('POST /api/cloud-runner/quota-wait', () => ({ path: '/api/cloud-runner/quota-wait', body: { generation: 1 } }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('GET /api/cloud-runner/files', () => ({ path: '/api/cloud-runner/files?path=x' }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('GET /api/cloud-runner/file', () => ({ path: '/api/cloud-runner/file?path=x' }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  r('POST /api/cloud-runner/steps', () => ({ path: '/api/cloud-runner/steps', body: { generation: 1, key: 'meeting-1', note: 'x' } }), [401, 401, 401, 401, 401, 401], 'the runner\'s key and pass, never a session'),
  // Plans of opened lines (agent-browser.md "Plans of opened lines on the server"): as the old path's — a plan and its
  // execution are their member's own, grants and the shape notices' list owner/admin's, the report the secret's.
  r('POST /api/companies/:companyId/browser-line-plans', w => ({ path: `${C(w)}/browser-line-plans`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-line-plans/:planId', w => ({ path: `${C(w)}/browser-line-plans/${NO_SUCH_LINE_PLAN}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-line-plans/:planId/result', w => ({ path: `${C(w)}/browser-line-plans/${NO_SUCH_LINE_PLAN}/result`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-line-plans/:planId/approve', w => ({ path: `${C(w)}/browser-line-plans/${NO_SUCH_LINE_PLAN}/approve`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-line-plans/:planId/cancel', w => ({ path: `${C(w)}/browser-line-plans/${NO_SUCH_LINE_PLAN}/cancel` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-line-plans/:planId/claim', w => ({ path: `${C(w)}/browser-line-plans/${NO_SUCH_LINE_PLAN}/claim` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-line-executions/:executionId/permit', w => ({ path: `${C(w)}/browser-line-executions/${NO_SUCH_LINE_EXECUTION}/permit`, body: { index: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-line-executions/:executionId/confirm', w => ({ path: `${C(w)}/browser-line-executions/${NO_SUCH_LINE_EXECUTION}/confirm`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/browser-line-grants', w => ({ path: `${C(w)}/browser-line-grants` }), [200, 200, 403, 403, 404, 401]),
  // Replaced by the site grants (agent-browser.md "Who may use a site"): owners / admins get 410, others 403 as before.
  r('PUT /api/companies/:companyId/browser-line-grants/:userId', w => ({ path: `${C(w)}/browser-line-grants/${USER.member}`, body: 'x' }), [410, 410, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/browser-site-grants', w => ({ path: `${C(w)}/browser-site-grants` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/browser-site-grants/:userId', w => ({ path: `${C(w)}/browser-site-grants/${USER.member}`, body: 'x' }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-shape-notices', w => ({ path: `${C(w)}/browser-shape-notices`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-shape-notices', w => ({ path: `${C(w)}/browser-shape-notices` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/browser-line-executions/report', () => ({ path: '/api/browser-line-executions/report', body: { index: 1, result: 'done' } }), [401, 401, 401, 401, 401, 401], 'the execution secret, never a session'),
  r('GET /api/companies/:companyId/browser-lines-mine', w => ({ path: `${C(w)}/browser-lines-mine` }), MEMBERS),
  // The PCs used for 「ブラウザ操作」 (agent-browser.md "This PC's registration"): any member registers, reads and withdraws
  // their own PC (no key header → 400 for each); owners / admins list, enable and stop.
  r('POST /api/companies/:companyId/browser-devices', w => ({ path: `${C(w)}/browser-devices`, body: { label: 'x' } }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-devices-me', w => ({ path: `${C(w)}/browser-devices-me` }), [400, 400, 400, 400, 404, 401]),
  r('DELETE /api/companies/:companyId/browser-devices-me', w => ({ path: `${C(w)}/browser-devices-me` }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-readiness', w => ({ path: `${C(w)}/browser-readiness` }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/browser-readiness/ask', w => ({ path: `${C(w)}/browser-readiness/ask`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-devices', w => ({ path: `${C(w)}/browser-devices` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-devices-enable', w => ({ path: `${C(w)}/browser-devices-enable`, body: { deviceIds: [NO_SUCH_DEVICE] } }), [409, 409, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-devices/:deviceId/enable', w => ({ path: `${C(w)}/browser-devices/${NO_SUCH_DEVICE}/enable` }), [404, 404, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-devices/:deviceId/revoke', w => ({ path: `${C(w)}/browser-devices/${NO_SUCH_DEVICE}/revoke` }), [404, 404, 403, 403, 404, 401]),
  // 「ブラウザ操作」 recordings (agent-browser.md "Recording"): any member sends (the PC check comes first: no caller here
  // has a registered PC, so everyone, the owner included since D5, is refused it: 403) and lists their own;
  // a recording is read or deleted by its sender or an owner / admin (none here → 404 for everyone).
  r('POST /api/companies/:companyId/browser-recordings', w => ({ path: `${C(w)}/browser-recordings`, body: { x: 1 } }), [403, 403, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/browser-recordings', w => ({ path: `${C(w)}/browser-recordings` }), MEMBERS),
  r('GET /api/companies/:companyId/browser-recordings/:recordingId', w => ({ path: `${C(w)}/browser-recordings/${NO_SUCH_RECORDING}` }), [404, 404, 404, 404, 404, 401]),
  r('DELETE /api/companies/:companyId/browser-recordings/:recordingId', w => ({ path: `${C(w)}/browser-recordings/${NO_SUCH_RECORDING}` }), [404, 404, 404, 404, 404, 401]),
  // The sends a member showed for reading (services/browser-read-sends.ts): anyone keeps their own (the body's shape comes
  // first) and lists (an owner / admin everyone's); one that is not theirs to delete is not found.
  r('POST /api/companies/:companyId/agent-browser/read-sends', w => ({ path: `${C(w)}/agent-browser/read-sends`, body: { x: 1 } }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/agent-browser/read-sends', w => ({ path: `${C(w)}/agent-browser/read-sends` }), MEMBERS),
  r('DELETE /api/companies/:companyId/agent-browser/read-sends/:id', w => ({ path: `${C(w)}/agent-browser/read-sends/brs_none` }), [404, 404, 404, 404, 404, 401]),
  // A Skill's draft from the member's own recordings (agent-browser.md "A Skill's draft from a recording"): every member
  // their own; nobody else's, owners and admins included.
  r('GET /api/companies/:companyId/browser-skill-drafts', w => ({ path: `${C(w)}/browser-skill-drafts` }), MEMBERS),
  r('POST /api/companies/:companyId/browser-skill-drafts', w => ({ path: `${C(w)}/browser-skill-drafts`, body: { x: 1 } }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-skill-drafts/:draftId', w => ({ path: `${C(w)}/browser-skill-drafts/${NO_SUCH_DRAFT}` }), [404, 404, 404, 404, 404, 401]),
  r('PUT /api/companies/:companyId/browser-skill-drafts/:draftId', w => ({ path: `${C(w)}/browser-skill-drafts/${NO_SUCH_DRAFT}`, body: { x: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('DELETE /api/companies/:companyId/browser-skill-drafts/:draftId', w => ({ path: `${C(w)}/browser-skill-drafts/${NO_SUCH_DRAFT}` }), [404, 404, 404, 404, 404, 401]),
  // 「会社で使えるようにする」 (services/browser-skill-requests.ts): the press on one's own draft; the requests, sender or owner / admin.
  r('POST /api/companies/:companyId/browser-skill-drafts/:draftId/company', w => ({ path: `${C(w)}/browser-skill-drafts/${NO_SUCH_DRAFT}/company`, body: { expectedVersion: `sha256:${'1'.repeat(64)}` } }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/browser-skill-requests', w => ({ path: `${C(w)}/browser-skill-requests` }), MEMBERS),
  r('GET /api/companies/:companyId/browser-skill-requests/:requestId', w => ({ path: `${C(w)}/browser-skill-requests/${NO_SUCH_SKILL_REQUEST}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-skill-requests/:requestId/approve', w => ({ path: `${C(w)}/browser-skill-requests/${NO_SUCH_SKILL_REQUEST}/approve`, body: { mode: 'per_run' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-skill-requests/:requestId/decline', w => ({ path: `${C(w)}/browser-skill-requests/${NO_SUCH_SKILL_REQUEST}/decline` }), [404, 404, 404, 404, 404, 401]),
  // 「サイトを使えるようにする」 (services/browser-access-requests.ts): any member asks; the requests, asker or owner / admin.
  r('POST /api/companies/:companyId/browser-access-preview', w => ({ path: `${C(w)}/browser-access-preview`, body: { x: 1 } }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/browser-access-requests', w => ({ path: `${C(w)}/browser-access-requests`, body: { x: 1 } }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-access-requests', w => ({ path: `${C(w)}/browser-access-requests` }), MEMBERS),
  r('GET /api/companies/:companyId/browser-access-requests/:requestId', w => ({ path: `${C(w)}/browser-access-requests/${NO_SUCH_ACCESS_REQUEST}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-access-requests/:requestId/approve', w => ({ path: `${C(w)}/browser-access-requests/${NO_SUCH_ACCESS_REQUEST}/approve`, body: { seen: 'x' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-access-requests/:requestId/decline', w => ({ path: `${C(w)}/browser-access-requests/${NO_SUCH_ACCESS_REQUEST}/decline` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-access-requests/:requestId/withdraw', w => ({ path: `${C(w)}/browser-access-requests/${NO_SUCH_ACCESS_REQUEST}/withdraw` }), [404, 404, 404, 404, 404, 401]),
  // 「Skill の承認」 (agent-browser.md "A Skill's browser declaration and its approval"): owners / admins only (a body that is
  // no approval → 400 after the role check); the Skill is named in the body, so no CROSS row (no object id in the URL).
  r('GET /api/companies/:companyId/browser-skill-approvals', w => ({ path: `${C(w)}/browser-skill-approvals` }), [200, 200, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-skill-approvals', w => ({ path: `${C(w)}/browser-skill-approvals`, body: { x: 1 } }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-skill-approvals/revoke', w => ({ path: `${C(w)}/browser-skill-approvals/revoke`, body: { x: 1 } }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/browser-skill-approvals/marks', w => ({ path: `${C(w)}/browser-skill-approvals/marks`, body: { x: 1 } }), [400, 400, 403, 403, 404, 401]),
  // The operator's runs (agent-browser.md "The operator's window tools"): any member starts, continues and finishes their own
  // (a bad body → 400; no such run → 404) and lists them (owners / admins everyone's).
  // 任せた催促: a member's own alone, whatever their role.
  r('POST /api/companies/:companyId/entrusted-reminders-preview', w => ({ path: `${C(w)}/entrusted-reminders-preview`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/entrusted-reminders', w => ({ path: `${C(w)}/entrusted-reminders`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/entrusted-reminders', w => ({ path: `${C(w)}/entrusted-reminders` }), MEMBERS),
  r('POST /api/companies/:companyId/entrusted-reminders/:id/subject', w => ({ path: `${C(w)}/entrusted-reminders/${NO_SUCH_REMINDER}/subject`, body: { subject: 'R-1' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/entrusted-reminders/:id/stop', w => ({ path: `${C(w)}/entrusted-reminders/${NO_SUCH_REMINDER}/stop` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/entrusted-reminders/:id/looks', w => ({ path: `${C(w)}/entrusted-reminders/${NO_SUCH_REMINDER}/looks` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/entrusted-reminders/:id/looks/:lookId/answer', w => ({ path: `${C(w)}/entrusted-reminders/${NO_SUCH_REMINDER}/looks/look-nosuch/answer`, body: { subject: 'R-1', standing: { is: 'unsure' } } }), [404, 404, 404, 404, 404, 401]),
  // 見守り: a member's own alone, whatever their role.
  r('POST /api/companies/:companyId/site-watches', w => ({ path: `${C(w)}/site-watches`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/site-watches', w => ({ path: `${C(w)}/site-watches` }), MEMBERS),
  r('POST /api/companies/:companyId/site-watches/:id/stop', w => ({ path: `${C(w)}/site-watches/watch-nosuch/stop` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/site-watches/:id/looks', w => ({ path: `${C(w)}/site-watches/watch-nosuch/looks` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/site-watches/:id/looks/:lookId/answer', w => ({ path: `${C(w)}/site-watches/watch-nosuch/looks/look-nosuch/answer`, body: { is: 'unsure' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-runs', w => ({ path: `${C(w)}/browser-runs`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/browser-runs/:runId/continue', w => ({ path: `${C(w)}/browser-runs/${NO_SUCH_RUN}/continue` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-runs/:runId/finish', w => ({ path: `${C(w)}/browser-runs/${NO_SUCH_RUN}/finish`, body: { outcome: 'done', steps: [] } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-runs/:runId/login-wait', w => ({ path: `${C(w)}/browser-runs/${NO_SUCH_RUN}/login-wait` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/browser-runs', w => ({ path: `${C(w)}/browser-runs` }), MEMBERS),
  // What a dead app of the caller's PC left: their own PC's runs only, so no key → no answer.
  r('GET /api/companies/:companyId/browser-runs-left-behind', w => ({ path: `${C(w)}/browser-runs-left-behind` }), [403, 403, 403, 403, 404, 401]),
  // Writes within frames (agent-browser.md "Writes within frames"): a run is its member's own (anyone else's: 404).
  r('POST /api/companies/:companyId/browser-frame-runs', w => ({ path: `${C(w)}/browser-frame-runs`, body: 'x' }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-frame-runs/:runId', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/approve', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/approve`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/promise', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/promise`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/promise-add', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/promise-add`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/frame-add', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/frame-add`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/permit', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/permit`, body: { frame: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/presses', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/presses`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/presses/:press/press', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/presses/1/press`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/report', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/report`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/confirm', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/confirm`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/end', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/end` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/trial-check', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/trial-check`, body: { frame: 1 } }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/browser-trials', w => ({ path: `${C(w)}/browser-trials` }), [400, 400, 400, 400, 404, 401]),
  // One application as one operation (services/browser-requests.ts): the member's own only; a malformed body first.
  r('POST /api/companies/:companyId/browser-requests', w => ({ path: `${C(w)}/browser-requests`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/browser-requests/:id', w => ({ path: `${C(w)}/browser-requests/${NO_SUCH_REQUEST}` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-request-presses', w => ({ path: `${C(w)}/browser-request-presses`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/browser-request-presses/press', w => ({ path: `${C(w)}/browser-request-presses/press`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/browser-requests/:id/settle', w => ({ path: `${C(w)}/browser-requests/${NO_SUCH_REQUEST}/settle`, body: { result: 'done' } }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/requests/:id/admit', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/requests/${NO_SUCH_REQUEST}/admit` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/browser-frame-runs/:runId/requests/:id/read-back', w => ({ path: `${C(w)}/browser-frame-runs/${NO_SUCH_FRAME_RUN}/requests/${NO_SUCH_REQUEST}/read-back`, body: { result: 'same' } }), [404, 404, 404, 404, 404, 401]),
  // Outside works (outside-works.md): a person starts one (body first), its responsible member or an owner / admin looks;
  // the AI's read / write take a record token; reading the events list is owners' / admins'.
  r('POST /api/companies/:companyId/plugins/:pluginId/outside-works', w => ({ path: `${C(w)}/plugins/no-such-plugin/outside-works`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('POST /api/companies/:companyId/plugins/:pluginId/polls/:poll/run', w => ({ path: `${C(w)}/plugins/no-such-plugin/polls/events/run` }), [409, 409, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/outside-works/:workId', w => ({ path: `${C(w)}/outside-works/nosuch` }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/outside-works', w => ({ path: `${C(w)}/outside-works` }), [400, 400, 400, 400, 404, 401], 'scope is required: mine (any member) or all (owners / admins)'),
  r('GET /api/companies/:companyId/outside-works', w => ({ path: `${C(w)}/outside-works?scope=all&pluginId=sample-sales` }), [200, 200, 403, 403, 404, 401], 'one business\'s works: `all` stays owners / admins'),
  r('GET /api/companies/:companyId/outside-works', w => ({ path: `${C(w)}/outside-works?scope=mine&pluginId=sample-sales` }), [200, 200, 200, 200, 404, 401], 'the member\'s own works, narrowed'),
  r('GET /api/companies/:companyId/me/outside-work-turns', w => ({ path: `${C(w)}/me/outside-work-turns` }), [200, 200, 200, 200, 404, 401], 'the member\'s own works only'),
  r('POST /api/companies/:companyId/outside-work-claims', w => ({ path: `${C(w)}/outside-work-claims`, body: {} }), [400, 400, 400, 400, 404, 401]),
  r('GET /api/companies/:companyId/outside-work-routes', w => ({ path: `${C(w)}/outside-work-routes` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/companies/:companyId/outside-work-counts', w => ({ path: `${C(w)}/outside-work-counts` }), [200, 200, 403, 403, 404, 401]),
  r('PUT /api/companies/:companyId/plugins/:pluginId/works/:work/route', w => ({ path: `${C(w)}/plugins/no-such-plugin/works/reply/route`, body: {} }), [400, 400, 403, 403, 404, 401]),
  r('POST /api/companies/:companyId/outside-works/:workId/close', w => ({ path: `${C(w)}/outside-works/nosuch/close` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/companies/:companyId/outside-works/:workId/reconcile', w => ({ path: `${C(w)}/outside-works/nosuch/reconcile` }), [404, 404, 404, 404, 404, 401]),
  r('POST /api/records-ai/outside-works/:workId/read', () => ({ path: '/api/records-ai/outside-works/nosuch/read' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/outside-works/:workId/context/:name', () => ({ path: '/api/records-ai/outside-works/nosuch/context/person', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  r('POST /api/records-ai/outside-works/:workId/write', () => ({ path: '/api/records-ai/outside-works/nosuch/write', body: {} }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // A plugin's step started from outside (step-arrivals.ts): the assignee's own turns; the counts are owners' / admins'.
  r('POST /api/companies/:companyId/step-arrival-claims', w => ({ path: `${C(w)}/step-arrival-claims`, body: {} }), [404, 404, 404, 404, 404, 401]),
  r('GET /api/companies/:companyId/plugins/:pluginId/step-arrivals', w => ({ path: `${C(w)}/plugins/sample-sales/step-arrivals` }), [200, 200, 403, 403, 404, 401]),
  r('GET /api/records-ai/arrival', () => ({ path: '/api/records-ai/arrival' }), [401, 401, 401, 401, 401, 401], 'a session is not a record token'),
  // lane C ▲
]

/**
 * The cross-company axis: `req(w, id)` is sent once with the other company's
 * object (`other(w)`) and once with an id that exists nowhere (`missing`);
 * both answers must be the same.
 */
/** `inBody`: the object is named in the request's body, not its URL (run like any row, not counted as a URL id). */
interface CrossRow { route: string; req: (w: World, id: string) => Req; other: (w: World) => string; missing?: string; inBody?: true }
const NO_SUCH_ID = '00000000-0000-4000-8000-00000000c0de'
const x = (route: string, req: CrossRow['req'], other: CrossRow['other'], missing?: string): CrossRow => ({ route, req, other, missing })
const xBody = (route: string, req: CrossRow['req'], other: CrossRow['other'], missing?: string): CrossRow => ({ route, req, other, missing, inBody: true })
const D = (w: World, id: string) => `${C(w)}/departments/${id}`
const GIT_SCOPE = (w: World, id: string) => `/api/git-http/${w.co}/scopes/${id}.git`

const CROSS: CrossRow[] = [
  x('GET /api/companies/:companyId/departments/:id', (w, id) => ({ path: D(w, id) }), w => w.other.department),
  x('PUT /api/companies/:companyId/departments/:id', (w, id) => ({ path: D(w, id), body: { name: '乗っ取り' } }), w => w.other.department),
  x('DELETE /api/companies/:companyId/departments/:id', (w, id) => ({ path: D(w, id) }), w => w.other.department),
  x('GET /api/companies/:companyId/departments/:id/stats', (w, id) => ({ path: `${D(w, id)}/stats` }), w => w.other.department),
  x('GET /api/companies/:companyId/departments/:id/managers', (w, id) => ({ path: `${D(w, id)}/managers` }), w => w.other.department),
  x('PUT /api/companies/:companyId/departments/:id/managers', (w, id) => ({ path: `${D(w, id)}/managers`, body: { userIds: [] } }), w => w.other.department),
  x('GET /api/companies/:companyId/departments/:id/members', (w, id) => ({ path: `${D(w, id)}/members` }), w => w.other.department),
  x('PUT /api/companies/:companyId/departments/:id/members', (w, id) => ({ path: `${D(w, id)}/members`, body: { userIds: [] } }), w => w.other.department),
  xBody('PUT /api/companies/:companyId/department-memberships/:userId', (w, id) => ({ path: `${C(w)}/department-memberships/${USER.member}`, body: { add: [id], remove: [] } }), w => w.other.department),

  x('PATCH /api/companies/:companyId/permissions/rules/:ruleId', (w, id) => ({ path: `${C(w)}/permissions/rules/${id}`, body: { canRead: true, canWrite: false, force: true } }), w => w.other.rule),
  x('DELETE /api/companies/:companyId/permissions/rules/:ruleId', (w, id) => ({ path: `${C(w)}/permissions/rules/${id}`, query: 'force=true' }), w => w.other.rule),
  x('DELETE /api/companies/:companyId/permissions/scopes/:scopeId/rules', (w, id) => ({ path: `${C(w)}/permissions/scopes/${id}/rules`, query: 'force=true' }), w => w.other.scope),
  x('POST /api/companies/:companyId/permissions/scopes/:scopeId/move', (w, id) => ({ path: `${C(w)}/permissions/scopes/${id}/move`, body: { toPath: '経理部', force: true } }), w => w.other.scope),

  x('GET /api/companies/:companyId/private-folders/:scopeId', (w, id) => ({ path: `${C(w)}/private-folders/${id}` }), w => w.other.privateScope),
  x('PUT /api/companies/:companyId/private-folders/:scopeId/members', (w, id) => ({ path: `${C(w)}/private-folders/${id}/members`, body: { viewers: [], editors: [] } }), w => w.other.privateScope),
  x('POST /api/companies/:companyId/private-folders/:scopeId/make-public', (w, id) => ({ path: `${C(w)}/private-folders/${id}/make-public` }), w => w.other.privateScope),
  x('DELETE /api/companies/:companyId/private-folders/:scopeId', (w, id) => ({ path: `${C(w)}/private-folders/${id}`, query: `confirm=${encodeURIComponent(w.other.privateName)}` }), w => w.other.privateScope),
  x('GET /api/git-http/:company/scopes/:repo/info/refs', (w, id) => ({ path: `${GIT_SCOPE(w, id)}/info/refs`, query: 'service=git-receive-pack' }), w => w.other.privateScope),
  x('POST /api/git-http/:company/scopes/:repo/git-upload-pack', (w, id) => ({ path: `${GIT_SCOPE(w, id)}/git-upload-pack` }), w => w.other.privateScope),
  x('POST /api/git-http/:company/scopes/:repo/git-receive-pack', (w, id) => ({ path: `${GIT_SCOPE(w, id)}/git-receive-pack` }), w => w.other.privateScope),
  x('GET /api/git-http/:company/scopes/:repo/HEAD', (w, id) => ({ path: `${GIT_SCOPE(w, id)}/HEAD` }), w => w.other.privateScope),

  x('PUT /api/companies/:companyId/members/:userId/role', (w, id) => ({ path: `${C(w)}/members/${id}/role`, body: { role: 'admin' } }), w => w.other.member, 'pm-nobody'),
  x('DELETE /api/companies/:companyId/members/:userId', (w, id) => ({ path: `${C(w)}/members/${id}` }), w => w.other.member, 'pm-nobody'),
  x('PUT /api/companies/:companyId/department-memberships/:userId', (w, id) => ({ path: `${C(w)}/department-memberships/${id}`, body: { add: [], remove: [] } }), w => w.other.member, 'pm-nobody'),
  x('PUT /api/companies/:companyId/agent-sandbox/overrides/:userId', (w, id) => ({ path: `${C(w)}/agent-sandbox/overrides/${id}`, body: { mode: 'off' } }), w => w.other.member, 'pm-nobody'),
  x('PUT /api/companies/:companyId/agent-browser/overrides/:userId', (w, id) => ({ path: `${C(w)}/agent-browser/overrides/${id}`, body: { mode: 'on' } }), w => w.other.member, 'pm-nobody'),
  x('DELETE /api/companies/:companyId/agent-stops/:stopId', (w, id) => ({ path: `${C(w)}/agent-stops/${id}` }), w => w.other.stop),

  x('PUT /api/companies/:companyId/broker/keys/:keyId/secret', (w, id) => ({ path: `${C(w)}/broker/keys/${id}/secret`, body: { secret: 'fake-test-key-NOT-REAL-cross-0123456789' } }), w => w.other.key),
  x('PATCH /api/companies/:companyId/broker/keys/:keyId', (w, id) => ({ path: `${C(w)}/broker/keys/${id}`, body: { displayName: '乗っ取り' } }), w => w.other.key),
  x('DELETE /api/companies/:companyId/broker/keys/:keyId', (w, id) => ({ path: `${C(w)}/broker/keys/${id}` }), w => w.other.key),
  x('DELETE /api/companies/:companyId/broker/relay-services/:service', (w, id) => ({ path: `${C(w)}/broker/relay-services/${id}` }), w => w.other.relayService, 'nosuchservice'),
  x('DELETE /api/companies/:companyId/me/broker-tokens/:tokenId', (w, id) => ({ path: `${C(w)}/me/broker-tokens/${id}` }), w => w.other.token),

  x('GET /api/companies/:companyId/records/item/:recordId', (w, id) => ({ path: `${C(w)}/records/item/${id}` }), w => w.other.record, 'deal-nosuch01'),
  // 気づき: a key names a record; another company's is a key about a record that exists nowhere.
  x('POST /api/companies/:companyId/me/insights/:key/snooze', (w, id) => ({ path: `${C(w)}/me/insights/asked_not_accepted:${id}:v1/snooze`, body: { until: 'tomorrow' } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/me/insights/:key/dismiss', (w, id) => ({ path: `${C(w)}/me/insights/asked_not_accepted:${id}:v1/dismiss`, body: {} }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/me/insights/:key/checked', (w, id) => ({ path: `${C(w)}/me/insights/asked_not_accepted:${id}:v1/checked`, body: {} }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/me/insights/:key/acted', (w, id) => ({ path: `${C(w)}/me/insights/asked_not_accepted:${id}:v1/acted`, body: { action: 'openRecord' } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/actions/:action', (w, id) => ({ path: `${C(w)}/records/item/${id}/actions/start`, body: { expectedVersion: 0 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/undo', (w, id) => ({ path: `${C(w)}/records/item/${id}/undo`, body: { version: 1, expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/records/item/:recordId/history', (w, id) => ({ path: `${C(w)}/records/item/${id}/history` }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/file-links', (w, id) => ({ path: `${C(w)}/records/item/${id}/file-links`, body: { path: '営業部/a.md', expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/file-links/remove', (w, id) => ({ path: `${C(w)}/records/item/${id}/file-links/remove`, body: { path: '営業部/a.md', expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/record-links', (w, id) => ({ path: `${C(w)}/records/item/${id}/record-links`, body: { link: 'related', target: 'task-nosuch02', expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/record-links/remove', (w, id) => ({ path: `${C(w)}/records/item/${id}/record-links/remove`, body: { link: 'related', target: 'task-nosuch02', expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/opened', (w, id) => ({ path: `${C(w)}/records/item/${id}/opened`, body: {} }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/share', (w, id) => ({ path: `${C(w)}/records/item/${id}/share`, body: { folder: '営業部', expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/members', (w, id) => ({ path: `${C(w)}/records/item/${id}/members`, body: { add: [], expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/members/remove', (w, id) => ({ path: `${C(w)}/records/item/${id}/members/remove`, body: { remove: [], expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/records/item/:recordId/members/choices', (w, id) => ({ path: `${C(w)}/records/item/${id}/members/choices` }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/records/item/:recordId/make-private', (w, id) => ({ path: `${C(w)}/records/item/${id}/make-private` }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/records/item/:recordId/make-private', (w, id) => ({ path: `${C(w)}/records/item/${id}/make-private`, body: { folder: '営業部/x', expectedVersion: 1 } }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/records/item/:recordId/versions/:version', (w, id) => ({ path: `${C(w)}/records/item/${id}/versions/1` }), w => w.other.record, 'deal-nosuch01'),

  x('GET /api/companies/:companyId/ai-runs/:runId', (w, id) => ({ path: `${C(w)}/ai-runs/${id}` }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/renew', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/renew`, body: { generation: 1 } }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/finish', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/finish`, body: { generation: 1, outcome: 'done' } }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/retry', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/retry` }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/operations/:key/reconcile', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/operations/k1/reconcile`, body: { done: true } }), w => w.other.aiRun),
  x('GET /api/companies/:companyId/ai-runs/:runId/prepared', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/prepared` }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/question', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/question`, body: { generation: 1, to: null, question: '前回は？' } }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/correct', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/correct`, body: { deviceId: 'device-aaaa', conversationId: 'conv-1' } }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/stop-correcting', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/stop-correcting`, body: {} }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/ai-runs/:runId/prepared/press', (w, id) => ({ path: `${C(w)}/ai-runs/${id}/prepared/press`, body: { hash: 'sha256:x', slots: [] } }), w => w.other.aiRun),
  x('GET /api/companies/:companyId/work-stories/:storyId', (w, id) => ({ path: `${C(w)}/work-stories/${id}` }), w => w.other.workStory),
  x('GET /api/companies/:companyId/work-stories/:storyId/versions/:version', (w, id) => ({ path: `${C(w)}/work-stories/${id}/versions/1` }), w => w.other.workStory),
  x('POST /api/companies/:companyId/work-stories/:storyId/hand-over', (w, id) => ({ path: `${C(w)}/work-stories/${id}/hand-over`, body: {} }), w => w.other.workStory),
  x('POST /api/companies/:companyId/work-stories/:storyId/propose', (w, id) => ({ path: `${C(w)}/work-stories/${id}/propose`, body: {} }), w => w.other.workStory),
  x('POST /api/companies/:companyId/work-stories/:storyId/versions/:version/agree', (w, id) => ({ path: `${C(w)}/work-stories/${id}/versions/1/agree`, body: {} }), w => w.other.workStory),
  x('POST /api/companies/:companyId/work-stories/:storyId/discard-draft', (w, id) => ({ path: `${C(w)}/work-stories/${id}/discard-draft`, body: {} }), w => w.other.workStory),
  x('POST /api/companies/:companyId/run-questions/:questionId/press', (w, id) => ({ path: `${C(w)}/run-questions/${id}/press`, body: { to: { member: 'pm-owner' }, question: 'どちらですか？' } }), w => w.other.runQuestion),
  x('POST /api/companies/:companyId/run-questions/:questionId/ask-another', (w, id) => ({ path: `${C(w)}/run-questions/${id}/ask-another`, body: { to: { member: 'pm-owner' }, question: 'どちらですか？' } }), w => w.other.runQuestion),
  x('POST /api/companies/:companyId/run-questions/:questionId/answer-self', (w, id) => ({ path: `${C(w)}/run-questions/${id}/answer-self`, body: { text: '左です' } }), w => w.other.runQuestion),
  x('POST /api/companies/:companyId/run-questions/:questionId/stop-reminders', (w, id) => ({ path: `${C(w)}/run-questions/${id}/stop-reminders` }), w => w.other.runQuestion),
  x('POST /api/companies/:companyId/run-questions/:questionId/take-back', (w, id) => ({ path: `${C(w)}/run-questions/${id}/take-back` }), w => w.other.runQuestion),
  x('POST /api/companies/:companyId/run-questions/:questionId/answer', (w, id) => ({ path: `${C(w)}/run-questions/${id}/answer`, body: { text: '左です' } }), w => w.other.runQuestion),
  x('POST /api/companies/:companyId/run-questions/:questionId/hand-back', (w, id) => ({ path: `${C(w)}/run-questions/${id}/hand-back`, body: { why: 'unknown' } }), w => w.other.runQuestion),

  x('DELETE /api/companies/:companyId/me/record-tokens/:tokenId', (w, id) => ({ path: `${C(w)}/me/record-tokens/${id}` }), w => w.other.recordToken),

  // A package listed only for the other company (available_to) is a plugin that does not exist here.
  x('GET /api/companies/:companyId/plugins/:pluginId', (w, id) => ({ path: `${C(w)}/plugins/${id}` }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId', (w, id) => ({ path: `${C(w)}/plugins/${id}`, body: { version: '0.1.0', keyId: null } }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/enabled', (w, id) => ({ path: `${C(w)}/plugins/${id}/enabled`, body: { enabled: true } }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/mapping', (w, id) => ({ path: `${C(w)}/plugins/${id}/mapping`, body: { text: 'deal: {}' } }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/read-scope', (w, id) => ({ path: `${C(w)}/plugins/${id}/read-scope`, body: { userIds: [] } }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/audience', (w, id) => ({ path: `${C(w)}/plugins/${id}/audience` }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/audience', (w, id) => ({ path: `${C(w)}/plugins/${id}/audience`, body: { subjects: [{ type: 'everyone', id: '' }], revision: 0 } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/audience/preview', (w, id) => ({ path: `${C(w)}/plugins/${id}/audience/preview`, body: { subjects: [{ type: 'everyone', id: '' }] } }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/users', (w, id) => ({ path: `${C(w)}/plugins/${id}/users` }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/users', (w, id) => ({ path: `${C(w)}/plugins/${id}/users`, body: { subjects: null, revision: 0 } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/import', (w, id) => ({ path: `${C(w)}/plugins/${id}/import`, body: {} }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/records/:recordId/operations/:operation', (w, id) => ({ path: `${C(w)}/plugins/other-sales/records/${id}/operations/update_deal`, body: { expectedVersion: 1, fields: { next_step: '乗っ取り' } } }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/plugins/:pluginId/operations/:operationId', (w, id) => ({ path: `${C(w)}/plugins/other-sales/operations/${id}` }), w => w.other.operation, 'no-such-op'),
  x('POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/undo', (w, id) => ({ path: `${C(w)}/plugins/other-sales/operations/${id}/undo`, body: {} }), w => w.other.operation, 'no-such-op'),
  x('POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/reconcile', (w, id) => ({ path: `${C(w)}/plugins/other-sales/operations/${id}/reconcile`, body: {} }), w => w.other.operation, 'no-such-op'),
  x('POST /api/companies/:companyId/plugins/:pluginId/calls/:call', (w, id) => ({ path: `${C(w)}/plugins/${id}/calls/diagnose`, body: {} }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/access-log', (w, id) => ({ path: `${C(w)}/plugins/${id}/access-log` }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/create/:operation', (w, id) => ({ path: `${C(w)}/plugins/${id}/create/create_deal`, body: { title: '乗っ取り', fields: {} } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/operations/:operationId/recreate', (w, id) => ({ path: `${C(w)}/plugins/other-sales/operations/${id}/recreate`, body: { confirm: true } }), w => w.other.operation, 'no-such-op'),
  x('GET /api/companies/:companyId/me/minutes/item/:recordId/text', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/text` }), w => w.other.record, 'minutes-nosuch01'),
  x('GET /api/companies/:companyId/me/minutes/item/:recordId/findings', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/findings` }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/minutes/item/:recordId/findings/hide', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/findings/hide`, body: { version: 'v', finding: 'all' } }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/minutes/item/:recordId/findings/put-back', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/findings/put-back`, body: { version: 'v', finding: 'all' } }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/minutes/item/:recordId/bundle', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/bundle`, body: { bundleId: id } }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/minutes/item/:recordId/no-bundle', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/no-bundle`, body: {} }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/minutes/item/:recordId/read-request', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/read-request`, body: {} }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/minutes/item/:recordId/skip', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/skip`, body: {} }), w => w.other.record, 'meeting-nosuch01'),
  x('PUT /api/companies/:companyId/me/minutes/item/:recordId/auto-series', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/auto-series`, body: { auto: true } }), w => w.other.record, 'meeting-nosuch01'),
  x('GET /api/companies/:companyId/me/minutes/item/:recordId/bundle-question', (w, id) => ({ path: `${C(w)}/me/minutes/item/${id}/bundle-question` }), w => w.other.record, 'meeting-nosuch01'),
  x('DELETE /api/companies/:companyId/google/grants/:userId', (w, id) => ({ path: `${C(w)}/google/grants/${id}` }), w => w.other.googleGrant, 'pm-nobody'),
  x('PUT /api/companies/:companyId/google/relay/members/:userId', (w, id) => ({ path: `${C(w)}/google/relay/members/${id}`, body: { stopped: true } }), w => w.other.googleGrant, 'pm-nobody'),
  x('DELETE /api/companies/:companyId/google/relay/shared-drives/:driveId', (w, id) => ({ path: `${C(w)}/google/relay/shared-drives/${id}` }), w => w.other.sharedDrive, '0AnoSuchDrive000000'),
  x('POST /api/companies/:companyId/plugins/:pluginId/connection/renew', (w, id) => ({ path: `${C(w)}/plugins/${id}/connection/renew`, body: {} }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/mapping/restore', (w, id) => ({ path: `${C(w)}/plugins/${id}/mapping/restore`, body: { version: 1 } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/mapping/check', (w, id) => ({ path: `${C(w)}/plugins/${id}/mapping/check`, body: {} }), w => w.other.plugin, 'no-such-plugin'),

  x('GET /api/companies/:companyId/approvals/:approvalId', (w, id) => ({ path: `${C(w)}/approvals/${id}` }), w => w.other.approval, 'approval-nosuch001'),
  x('GET /api/companies/:companyId/skill-asks/:approvalId/files', (w, id) => ({ path: `${C(w)}/skill-asks/${id}/files` }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/skill-asks/:approvalId/approve', (w, id) => ({ path: `${C(w)}/skill-asks/${id}/approve`, body: { hash: 'sha256:' + '0'.repeat(64), reason: 'よい' } }), w => w.other.approval, 'approval-nosuch001'),
  x('GET /api/companies/:companyId/skill-asks/:approvalId/may-place', (w, id) => ({ path: `${C(w)}/skill-asks/${id}/may-place` }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/skill-asks/:approvalId/placed', (w, id) => ({ path: `${C(w)}/skill-asks/${id}/placed`, body: { hash: 'sha256:' + '0'.repeat(64) } }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/approvals/:approvalId/approve', (w, id) => ({ path: `${C(w)}/approvals/${id}/approve`, body: { hash: `sha256:${'0'.repeat(64)}`, reason: '乗っ取り' } }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/approvals/:approvalId/send-back', (w, id) => ({ path: `${C(w)}/approvals/${id}/send-back`, body: { reason: '乗っ取り' } }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/approvals/:approvalId/withdraw', (w, id) => ({ path: `${C(w)}/approvals/${id}/withdraw`, body: {} }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/approvals/:approvalId/same-as', (w, id) => ({ path: `${C(w)}/approvals/${id}/same-as`, body: { recordId: id } }), w => w.other.approval, 'approval-nosuch001'),
  x('POST /api/companies/:companyId/ok-waiver-ends/:waiverId', (w, id) => ({ path: `${C(w)}/ok-waiver-ends/${id}` }), w => w.other.okWaiver, 'okw_nosuch0001'),
  x('GET /api/companies/:companyId/outbound/:messageId', (w, id) => ({ path: `${C(w)}/outbound/${id}` }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('PUT /api/companies/:companyId/outbound/:messageId', (w, id) => ({ path: `${C(w)}/outbound/${id}`, body: { expectedVersion: 1, body: '乗っ取り' } }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('GET /api/companies/:companyId/outbound/:messageId/recipients', (w, id) => ({ path: `${C(w)}/outbound/${id}/recipients` }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('POST /api/companies/:companyId/outbound/:messageId/recipients', (w, id) => ({ path: `${C(w)}/outbound/${id}/recipients`, body: { email: 'spy@attacker.example' } }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('POST /api/companies/:companyId/outbound/:messageId/send', (w, id) => ({ path: `${C(w)}/outbound/${id}/send`, body: { hash: `sha256:${'0'.repeat(64)}` } }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('POST /api/companies/:companyId/outbound/:messageId/resolve', (w, id) => ({ path: `${C(w)}/outbound/${id}/resolve`, body: { sent: true } }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('POST /api/companies/:companyId/outbound/:messageId/discard', (w, id) => ({ path: `${C(w)}/outbound/${id}/discard`, body: {} }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('POST /api/companies/:companyId/outbound/:messageId/attachments', (w, id) => ({ path: `${C(w)}/outbound/${id}/attachments`, body: { expectedVersion: 1, name: '乗っ取り.pdf', contentBase64: Buffer.from('%PDF-1.7 x').toString('base64') } }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('DELETE /api/companies/:companyId/outbound/:messageId/attachments/:sha256', (w, id) => ({ path: `${C(w)}/outbound/${id}/attachments/0000000000000000000000000000000000000000000000000000000000000000?expectedVersion=1` }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),
  x('GET /api/companies/:companyId/outbound/:messageId/attachments/:sha256', (w, id) => ({ path: `${C(w)}/outbound/${id}/attachments/0000000000000000000000000000000000000000000000000000000000000000` }), w => w.other.outboundMail, 'outbound_message-nosuch0000000001'),

  x('DELETE /api/companies/:companyId/invitations/:invitationId', (w, id) => ({ path: `${C(w)}/invitations/${id}` }), w => w.other.invitation),
  x('DELETE /api/companies/:companyId/absences/:absenceId', (w, id) => ({ path: `${C(w)}/absences/${id}` }), w => w.other.absence),
  x('GET /api/companies/:companyId/me/google/drive/pick-tickets/:ticketId', (w, id) => ({ path: `${C(w)}/me/google/drive/pick-tickets/${id}` }), w => w.other.pickTicket),
  x('DELETE /api/companies/:companyId/me/google/drive/pick-tickets/:ticketId', (w, id) => ({ path: `${C(w)}/me/google/drive/pick-tickets/${id}` }), w => w.other.pickTicket),
  x('DELETE /api/companies/:companyId/me/google/drive/trusted-folders/:folderId', (w, id) => ({ path: `${C(w)}/me/google/drive/trusted-folders/${id}` }), w => w.other.trustedFolder, 'fake-folder-nosuch-0001'),
  x('GET /api/companies/:companyId/me/google/drive/view/:fileId', (w, id) => ({ path: `${C(w)}/me/google/drive/view/${id}` }), w => w.other.viewPick, 'fake-video-nosuch-0001'),
  x('POST /api/companies/:companyId/me/google/drive/overwrite-confirmations/:confirmationId', (w, id) => ({ path: `${C(w)}/me/google/drive/overwrite-confirmations/${id}`, body: { action: 'confirm' } }), w => w.other.driveConfirmation, 'drive-confirm-nosuch'),
  x('PATCH /api/companies/:companyId/groups/:groupId', (w, id) => ({ path: `${C(w)}/groups/${id}`, body: { name: '乗っ取り' } }), w => w.other.group),
  x('PUT /api/companies/:companyId/groups/:groupId/members', (w, id) => ({ path: `${C(w)}/groups/${id}/members`, body: { userIds: [] } }), w => w.other.group),
  x('DELETE /api/companies/:companyId/groups/:groupId', (w, id) => ({ path: `${C(w)}/groups/${id}` }), w => w.other.group),
  x('GET /api/companies/:companyId/jobs/:jobId', (w, id) => ({ path: `${C(w)}/jobs/${id}` }), w => w.other.job, NO_SUCH_JOB),
  x('GET /api/companies/:companyId/jobs/:jobId/occurrences', (w, id) => ({ path: `${C(w)}/jobs/${id}/occurrences` }), w => w.other.job, NO_SUCH_JOB),
  x('POST /api/companies/:companyId/me/job-occurrences/:occurrenceId/feedback', (w, id) => ({ path: `${C(w)}/me/job-occurrences/${id}/feedback`, body: { kind: 'too_early' } }), () => OTHER_OCC, NO_SUCH_OCC),
  x('GET /api/companies/:companyId/me/job-occurrences/:occurrenceId/progress', (w, id) => ({ path: `${C(w)}/me/job-occurrences/${id}/progress` }), () => OTHER_OCC, NO_SUCH_OCC),
  x('POST /api/companies/:companyId/job-runs/:runId/steps', (w, id) => ({ path: `${C(w)}/job-runs/${id}/steps`, body: { generation: 1, key: 'meeting-1', note: 'x' } }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/job-runs/:runId/handover', (w, id) => ({ path: `${C(w)}/job-runs/${id}/handover`, body: { generation: 1 } }), w => w.other.aiRun),
  x('POST /api/companies/:companyId/jobs/:jobId/occurrences/:occurrenceId/retry', (w, id) => ({ path: `${C(w)}/jobs/${id}/occurrences/${OTHER_OCC}/retry` }), w => w.other.job, NO_SUCH_JOB),
  x('POST /api/companies/:companyId/jobs/:jobId/occurrences/:occurrenceId/operations/:key/reconcile', (w, id) => ({ path: `${C(w)}/jobs/${id}/occurrences/${OTHER_OCC}/operations/k1/reconcile`, body: { done: true } }), w => w.other.job, NO_SUCH_JOB),
  x('PUT /api/companies/:companyId/jobs/:jobId', (w, id) => ({ path: `${C(w)}/jobs/${id}`, body: { definition: { schema: 1 } } }), w => w.other.job, NO_SUCH_JOB),
  x('POST /api/companies/:companyId/jobs/:jobId/approve', (w, id) => ({ path: `${C(w)}/jobs/${id}/approve`, body: { version: 1 } }), w => w.other.job, NO_SUCH_JOB),
  x('POST /api/companies/:companyId/jobs/:jobId/pause', (w, id) => ({ path: `${C(w)}/jobs/${id}/pause` }), w => w.other.job, NO_SUCH_JOB),
  x('POST /api/companies/:companyId/jobs/:jobId/resume', (w, id) => ({ path: `${C(w)}/jobs/${id}/resume` }), w => w.other.job, NO_SUCH_JOB),
  x('POST /api/companies/:companyId/me/jobs/:jobId/accept', (w, id) => ({ path: `${C(w)}/me/jobs/${id}/accept`, body: { version: 1 } }), w => w.other.job, NO_SUCH_JOB),
  x('GET /api/companies/:companyId/me/works/:workId', (w, id) => ({ path: `${C(w)}/me/works/${id}` }), () => OTHER_WORK, NO_SUCH_WORK),
  x('POST /api/companies/:companyId/me/works/:workId/confirm', (w, id) => ({ path: `${C(w)}/me/works/${id}/confirm`, body: { version: 1 } }), () => OTHER_WORK, NO_SUCH_WORK),
  x('POST /api/companies/:companyId/me/works/:workId/drop', (w, id) => ({ path: `${C(w)}/me/works/${id}/drop`, body: { version: 1 } }), () => OTHER_WORK, NO_SUCH_WORK),
  x('POST /api/companies/:companyId/me/works/:workId/stop', (w, id) => ({ path: `${C(w)}/me/works/${id}/stop` }), () => OTHER_WORK, NO_SUCH_WORK),
  x('GET /api/companies/:companyId/me/job-candidates/:candidateId', (w, id) => ({ path: `${C(w)}/me/job-candidates/${id}` }), () => OTHER_CANDIDATE, NO_SUCH_CANDIDATE),
  x('POST /api/companies/:companyId/me/job-candidates/:candidateId/discard', (w, id) => ({ path: `${C(w)}/me/job-candidates/${id}/discard` }), () => OTHER_CANDIDATE, NO_SUCH_CANDIDATE),
  x('POST /api/companies/:companyId/me/job-candidates/:candidateId/revise', (w, id) => ({ path: `${C(w)}/me/job-candidates/${id}/revise`, body: { fingerprint: 'sha256:f', input: REVISE_INPUT } }), () => OTHER_CANDIDATE, NO_SUCH_CANDIDATE),
  x('POST /api/companies/:companyId/me/job-candidates/:candidateId/submit', (w, id) => ({ path: `${C(w)}/me/job-candidates/${id}/submit`, body: { fingerprint: 'sha256:f' } }), () => OTHER_CANDIDATE, NO_SUCH_CANDIDATE),
  x('POST /api/companies/:companyId/me/job-proposals/:proposalId/withdraw', (w, id) => ({ path: `${C(w)}/me/job-proposals/${id}/withdraw` }), () => OTHER_PROPOSAL, NO_SUCH_PROPOSAL),
  x('POST /api/companies/:companyId/job-proposals/:proposalId/return', (w, id) => ({ path: `${C(w)}/job-proposals/${id}/return`, body: { reason: 'OTHER' } }), () => OTHER_PROPOSAL, NO_SUCH_PROPOSAL),
  x('POST /api/companies/:companyId/me/jobs/:jobId/watch', (w, id) => ({ path: `${C(w)}/me/jobs/${id}/watch`, body: { version: 1, recordId: 'task-0000000000000000' } }), w => w.other.job, NO_SUCH_JOB),
  x('GET /api/companies/:companyId/skill-shelf/:itemId/versions', (w, id) => ({ path: `${C(w)}/skill-shelf/${id}/versions` }), w => w.other.shelfItem),
  x('GET /api/companies/:companyId/skill-shelf/:itemId/versions/:version', (w, id) => ({ path: `${C(w)}/skill-shelf/${id}/versions/${'a'.repeat(64)}` }), w => w.other.shelfItem),
  x('POST /api/companies/:companyId/skill-shelf/:itemId/restore', (w, id) => ({ path: `${C(w)}/skill-shelf/${id}/restore`, body: { version: 'a'.repeat(64), expectedVersion: null } }), w => w.other.shelfItem),
  x('DELETE /api/companies/:companyId/skill-shelf/:itemId/versions/:version', (w, id) => ({ path: `${C(w)}/skill-shelf/${id}/versions/${'a'.repeat(64)}` }), w => w.other.shelfItem),
  x('DELETE /api/companies/:companyId/skill-shelf/:itemId', (w, id) => ({ path: `${C(w)}/skill-shelf/${id}` }), w => w.other.shelfItem),
  x('GET /api/companies/:companyId/skill-shelf-requests/:requestId/files', (w, id) => ({ path: `${C(w)}/skill-shelf-requests/${id}/files` }), w => w.other.shelfRequest),
  x('POST /api/companies/:companyId/skill-shelf-requests/:requestId/publish', (w, id) => ({ path: `${C(w)}/skill-shelf-requests/${id}/publish`, body: { expectedVersion: null } }), w => w.other.shelfRequest),
  x('POST /api/companies/:companyId/skill-shelf-requests/:requestId/decline', (w, id) => ({ path: `${C(w)}/skill-shelf-requests/${id}/decline`, body: {} }), w => w.other.shelfRequest),
  x('POST /api/companies/:companyId/skill-shelf/:itemId/unpublish',(w, id) => ({ path: `${C(w)}/skill-shelf/${id}/unpublish`, body: { expectedVersion: 'a'.repeat(64) } }), w => w.other.shelfItem),

  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // Another company's member (with a grant there) is missing here, like nobody.
  x('DELETE /api/companies/:companyId/slack/grants/:userId', (w, id) => ({ path: `${C(w)}/slack/grants/${id}` }), w => w.other.googleGrant, 'pm-nobody'),
  // Another company's record is missing here (an unreadable / owner-only one: tests/integration/threads.test.ts).
  x('GET /api/companies/:companyId/threads/:recordId', (w, id) => ({ path: `${C(w)}/threads/${id}` }), w => w.other.record, 'interaction-nosuch01'),
  // Another company's endpoint is missing here: not renewed, not switched, not a mouth of this company.
  x('POST /api/companies/:companyId/webhook-endpoints/:endpointId/secret', (w, id) => ({ path: `${C(w)}/webhook-endpoints/${id}/secret`, body: { secretVersion: 1 } }), w => w.other.webhookEndpoint),
  x('POST /api/companies/:companyId/webhook-endpoints/:endpointId/revoke', (w, id) => ({ path: `${C(w)}/webhook-endpoints/${id}/revoke`, body: { secretVersion: 1 } }), w => w.other.webhookEndpoint),
  x('PUT /api/companies/:companyId/webhook-endpoints/:endpointId/enabled', (w, id) => ({ path: `${C(w)}/webhook-endpoints/${id}/enabled`, body: { enabled: false } }), w => w.other.webhookEndpoint),
  // lane A ▲
  // lane B ▼
  x('GET /api/companies/:companyId/identities/records/:recordId', (w, id) => ({ path: `${C(w)}/identities/records/${id}` }), w => w.other.record, 'deal-nosuch01'),
  x('POST /api/companies/:companyId/identities/records/:recordId/split', (w, id) => ({ path: `${C(w)}/identities/records/${id}/split` }), w => w.other.record, 'deal-nosuch01'),
  // The world seeds no proposal of the other company (its seed is outside the lane markers): another
  // company's real proposal, decided by this company's owner, is missing there: tests/unit/identities.test.ts.
  x('POST /api/companies/:companyId/identities/proposals/:proposalId/approve', (w, id) => ({ path: `${C(w)}/identities/proposals/${id}/approve` }), () => 'identity-proposal-other'),
  x('POST /api/companies/:companyId/identities/proposals/:proposalId/reject', (w, id) => ({ path: `${C(w)}/identities/proposals/${id}/reject` }), () => 'identity-proposal-other'),
  // Another company's record is missing here (its own interactions: tests/unit/inbox.test.ts "companies apart").
  x('POST /api/companies/:companyId/inbox/items/:recordId/claim', (w, id) => ({ path: `${C(w)}/inbox/items/${id}/claim`, body: { expectedVersion: 1 } }), w => w.other.record, 'interaction-nosuch01'),
  x('POST /api/companies/:companyId/inbox/items/:recordId/needs-reply', (w, id) => ({ path: `${C(w)}/inbox/items/${id}/needs-reply`, body: { expectedVersion: 1 } }), w => w.other.record, 'interaction-nosuch01'),
  x('GET /api/companies/:companyId/inbox/items/:recordId/contact', (w, id) => ({ path: `${C(w)}/inbox/items/${id}/contact` }), w => w.other.record, 'interaction-nosuch01'),
  x('POST /api/companies/:companyId/inbox/items/:recordId/finish', (w, id) => ({ path: `${C(w)}/inbox/items/${id}/finish`, body: { interaction: { expectedVersion: 1 }, replyRequest: { id: 'reply_request-nosuch01', expectedVersion: 1, action: 'close' } } }), w => w.other.record, 'interaction-nosuch01'),
  x('POST /api/companies/:companyId/inbox/items/:recordId/finish/undo', (w, id) => ({ path: `${C(w)}/inbox/items/${id}/finish/undo`, body: { replyRequest: { id: 'reply_request-nosuch01', version: 2, expectedVersion: 2 } } }), w => w.other.record, 'interaction-nosuch01'),
  x('POST /api/companies/:companyId/inbox/items/:recordId/drafts/:draftId/restore', (w, id) => ({ path: `${C(w)}/inbox/items/${id}/drafts/outbound_message-nosuch01/restore`, body: { expectedVersion: 1 } }), w => w.other.record, 'interaction-nosuch01'),
  // lane B ▲
  // lane C ▼
  x('GET /api/companies/:companyId/plugins/:pluginId/package/:version', (w, id) => ({ path: `${C(w)}/plugins/${id}/package/0.1.0` }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/step-jobs', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-jobs` }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/step-jobs/:step', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-jobs/morning`, body: { userId: 'u' } }), w => w.other.plugin, 'no-such-plugin'),
  x('DELETE /api/companies/:companyId/plugins/:pluginId/step-jobs/:step', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-jobs/morning` }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/roles', (w, id) => ({ path: `${C(w)}/plugins/${id}/roles` }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/money-batches', (w, id) => ({ path: `${C(w)}/plugins/${id}/money-batches` }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/money-batches/:field', (w, id) => ({ path: `${C(w)}/plugins/${id}/money-batches/amount`, body: { thresholdYen: 1000, window: 'day' } }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/sheets', (w, id) => ({ path: `${C(w)}/plugins/${id}/sheets` }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/sheets/:sheet/check', (w, id) => ({ path: `${C(w)}/plugins/${id}/sheets/forecast/check`, body: { link: 'https://docs.google.com/spreadsheets/d/abc/edit' } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/sheets/:sheet/approve', (w, id) => ({ path: `${C(w)}/plugins/${id}/sheets/forecast/approve`, body: { link: 'https://docs.google.com/spreadsheets/d/abc/edit', groups: [] } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/sheets/:sheet/end', (w, id) => ({ path: `${C(w)}/plugins/${id}/sheets/forecast/end`, body: {} }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/sheet-places/:destinationId/empty', (w, id) => ({ path: `${C(w)}/plugins/${id}/sheet-places/no-such-place/empty`, body: {} }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/roles/:role', (w, id) => ({ path: `${C(w)}/plugins/${id}/roles/approver`, body: { userIds: [] } }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/roles/:role/bundles/:recordId', (w, id) => ({ path: `${C(w)}/plugins/other-sales/roles/approver/bundles/${id}`, body: { userIds: [] } }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/plugins/:pluginId/step-skills', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-skills` }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/plugins/:pluginId/step-arrivals', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-arrivals` }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/step-skills/:step', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-skills/work`, body: { skill: null } }), w => w.other.plugin, 'no-such-plugin'),
  x('PUT /api/companies/:companyId/plugins/:pluginId/step-settings/:step', (w, id) => ({ path: `${C(w)}/plugins/${id}/step-settings/work`, body: { autoStart: false } }), w => w.other.plugin, 'no-such-plugin'),
  x('GET /api/companies/:companyId/me/plugin-steps/records/:recordId', (w, id) => ({ path: `${C(w)}/me/plugin-steps/records/${id}` }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/me/plugin-steps/records/:recordId/made-files', (w, id) => ({ path: `${C(w)}/me/plugin-steps/records/${id}/made-files` }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/me/plugin-steps/meetings/:recordId', (w, id) => ({ path: `${C(w)}/me/plugin-steps/meetings/${id}` }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/plugin-steps/meetings/:recordId/start', (w, id) => ({ path: `${C(w)}/me/plugin-steps/meetings/${id}/start` }), w => w.other.record, 'meeting-nosuch01'),
  x('POST /api/companies/:companyId/me/plugin-steps/records/:recordId/:pluginId/:step/start', (w, id) => ({ path: `${C(w)}/me/plugin-steps/records/${id}/other-sales/work/start`, body: {} }), w => w.other.record, 'deal-nosuch01'),
  x('GET /api/companies/:companyId/browser-plans/:planId', (w, id) => ({ path: `${C(w)}/browser-plans/${id}` }), w => w.other.browserPlan, NO_SUCH_PLAN),
  x('POST /api/companies/:companyId/browser-plans/:planId/approve', (w, id) => ({ path: `${C(w)}/browser-plans/${id}/approve`, body: { contentHash: `sha256:${'a'.repeat(64)}` } }), w => w.other.browserPlan, NO_SUCH_PLAN),
  x('POST /api/companies/:companyId/browser-plans/:planId/cancel', (w, id) => ({ path: `${C(w)}/browser-plans/${id}/cancel` }), w => w.other.browserPlan, NO_SUCH_PLAN),
  x('POST /api/companies/:companyId/browser-plans/:planId/claim', (w, id) => ({ path: `${C(w)}/browser-plans/${id}/claim` }), w => w.other.browserPlan, NO_SUCH_PLAN),
  x('POST /api/companies/:companyId/browser-executions/:executionId/send-permit', (w, id) => ({ path: `${C(w)}/browser-executions/${id}/send-permit` }), w => w.other.browserExecution, NO_SUCH_EXECUTION),
  x('POST /api/companies/:companyId/browser-executions/:executionId/confirm', (w, id) => ({ path: `${C(w)}/browser-executions/${id}/confirm`, body: { result: 'done' } }), w => w.other.browserExecution, NO_SUCH_EXECUTION),
  // The holding place: no company in the URL; the other company's member's ticket / item asked for by this company's owner.
  x('POST /api/me/holding/tickets/:ticketId/items', (_w, id) => ({ path: `/api/me/holding/tickets/${id}/items`, body: { deviceKey: 'device-owner-1', baseCommit: null, manifest: [{ path: 'a.md', kind: 'deleted', size: 0, sha256: null }] } }), w => w.other.holdingTicket),
  x('PUT /api/me/holding/items/:itemId/blobs/:sha256', (_w, id) => ({ path: `/api/me/holding/items/${id}/blobs/${'a'.repeat(64)}`, body: 'x' }), w => w.other.holdingItem),
  x('POST /api/me/holding/items/:itemId/finish', (_w, id) => ({ path: `/api/me/holding/items/${id}/finish` }), w => w.other.holdingItem),
  // The review: the other company's received item, named in this company's URL by its owner.
  x('GET /api/companies/:companyId/holding/:itemId', (w, id) => ({ path: `${C(w)}/holding/${id}` }), w => w.other.holdingWaiting, NO_SUCH_HOLDING),
  x('GET /api/companies/:companyId/holding/:itemId/files/:idx', (w, id) => ({ path: `${C(w)}/holding/${id}/files/0` }), w => w.other.holdingWaiting, NO_SUCH_HOLDING),
  x('POST /api/companies/:companyId/holding/:itemId/take', (w, id) => ({ path: `${C(w)}/holding/${id}/take`, body: { files: [0] } }), w => w.other.holdingWaiting, NO_SUCH_HOLDING),
  x('POST /api/companies/:companyId/holding/:itemId/discard', (w, id) => ({ path: `${C(w)}/holding/${id}/discard` }), w => w.other.holdingWaiting, NO_SUCH_HOLDING),
  x('GET /api/companies/:companyId/browser-line-plans/:planId', (w, id) => ({ path: `${C(w)}/browser-line-plans/${id}` }), w => w.other.browserLinePlan, NO_SUCH_LINE_PLAN),
  x('POST /api/companies/:companyId/browser-line-plans/:planId/result', (w, id) => ({ path: `${C(w)}/browser-line-plans/${id}/result`, body: { reads: {}, checks: [] } }), w => w.other.browserLinePlan, NO_SUCH_LINE_PLAN),
  x('POST /api/companies/:companyId/browser-line-plans/:planId/approve', (w, id) => ({ path: `${C(w)}/browser-line-plans/${id}/approve`, body: { contentHash: `sha256:${'a'.repeat(64)}` } }), w => w.other.browserLinePlan, NO_SUCH_LINE_PLAN),
  x('POST /api/companies/:companyId/browser-line-plans/:planId/cancel', (w, id) => ({ path: `${C(w)}/browser-line-plans/${id}/cancel` }), w => w.other.browserLinePlan, NO_SUCH_LINE_PLAN),
  x('POST /api/companies/:companyId/browser-line-plans/:planId/claim', (w, id) => ({ path: `${C(w)}/browser-line-plans/${id}/claim` }), w => w.other.browserLinePlan, NO_SUCH_LINE_PLAN),
  x('GET /api/companies/:companyId/browser-frame-runs/:runId', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}` }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/approve', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/approve`, body: { planHash: `sha256:${'a'.repeat(64)}` } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/promise', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/promise`, body: { values: [], binds: [], decisions: [] } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/promise-add', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/promise-add`, body: { frame: 1, fields: ['a'], targets: [], binds: [] } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/frame-add', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/frame-add`, body: { method: 'POST', path: '/api/a' } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/permit', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/permit`, body: { frame: 1 } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/presses', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/presses`, body: { frame: 1, fingerprint: 'a'.repeat(64) } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/presses/:press/press', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/presses/1/press`, body: { pressToken: 'a'.repeat(64), fingerprint: 'a'.repeat(64) } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/report', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/report`, body: { write: 1, result: 'done' } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/confirm', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/confirm`, body: { write: 1, answer: 'not_done' } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/end', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/end` }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/trial-check', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/trial-check`, body: { frame: 1, request: { method: 'POST', path: '/a', fields: {} } } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('GET /api/companies/:companyId/browser-requests/:id', (w, id) => ({ path: `${C(w)}/browser-requests/${id}` }), w => w.other.browserRequest, NO_SUCH_REQUEST),
  x('POST /api/companies/:companyId/browser-requests/:id/settle', (w, id) => ({ path: `${C(w)}/browser-requests/${id}/settle`, body: { result: 'done' } }), w => w.other.browserRequest, NO_SUCH_REQUEST),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/requests/:id/admit', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/requests/${OTHER_REQUEST}/admit` }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-frame-runs/:runId/requests/:id/read-back', (w, id) => ({ path: `${C(w)}/browser-frame-runs/${id}/requests/${OTHER_REQUEST}/read-back`, body: { result: 'same' } }), w => w.other.browserFrameRun, NO_SUCH_FRAME_RUN),
  x('POST /api/companies/:companyId/browser-line-executions/:executionId/permit', (w, id) => ({ path: `${C(w)}/browser-line-executions/${id}/permit`, body: { index: 1 } }), w => w.other.browserLineExecution, NO_SUCH_LINE_EXECUTION),
  x('POST /api/companies/:companyId/browser-line-executions/:executionId/confirm', (w, id) => ({ path: `${C(w)}/browser-line-executions/${id}/confirm`, body: { index: 1, result: 'done' } }), w => w.other.browserLineExecution, NO_SUCH_LINE_EXECUTION),
  x('PUT /api/companies/:companyId/browser-site-grants/:userId', (w, id) => ({ path: `${C(w)}/browser-site-grants/${id}`, body: { host: 'shop.example.com', level: 'write' } }), w => w.other.member, 'pm-nobody'),
  // Another company's PC in a 「まとめて使えるようにする」: the same answer as a PC that exists nowhere.
  xBody('POST /api/companies/:companyId/browser-devices-enable', (w, id) => ({ path: `${C(w)}/browser-devices-enable`, body: { deviceIds: [id] } }), w => w.other.browserDevice, NO_SUCH_DEVICE),
  x('POST /api/companies/:companyId/browser-devices/:deviceId/enable', (w, id) => ({ path: `${C(w)}/browser-devices/${id}/enable` }), w => w.other.browserDevice, NO_SUCH_DEVICE),
  x('POST /api/companies/:companyId/browser-devices/:deviceId/revoke', (w, id) => ({ path: `${C(w)}/browser-devices/${id}/revoke` }), w => w.other.browserDevice, NO_SUCH_DEVICE),
  x('GET /api/companies/:companyId/browser-recordings/:recordingId', (w, id) => ({ path: `${C(w)}/browser-recordings/${id}` }), w => w.other.browserRecording, NO_SUCH_RECORDING),
  x('DELETE /api/companies/:companyId/browser-recordings/:recordingId', (w, id) => ({ path: `${C(w)}/browser-recordings/${id}` }), w => w.other.browserRecording, NO_SUCH_RECORDING),
  x('DELETE /api/companies/:companyId/agent-browser/read-sends/:id', (w, id) => ({ path: `${C(w)}/agent-browser/read-sends/${id}` }), w => w.other.browserReadSend, 'brs_none'),
  // Another company's recording named to make a draft from: the same 404 as a recording that exists nowhere.
  // Another company's record named in a nudge: the same 404 as a record that exists nowhere.
  xBody('POST /api/companies/:companyId/records/topics', (w, id) => ({ path: `${C(w)}/records/topics`, body: { ids: [id] } }), w => w.other.record, 'deal-nosuch01'),
  xBody('POST /api/companies/:companyId/nudges', (w, id) => ({ path: `${C(w)}/nudges`, body: { recordId: id, to: USER.member } }), w => w.other.record, 'deal-nosuch01'),
  xBody('POST /api/companies/:companyId/browser-skill-drafts', (w, id) => ({ path: `${C(w)}/browser-skill-drafts`, body: { recordingIds: [id] } }), w => w.other.browserRecording, NO_SUCH_RECORDING),
  x('GET /api/companies/:companyId/browser-skill-drafts/:draftId', (w, id) => ({ path: `${C(w)}/browser-skill-drafts/${id}` }), w => w.other.browserSkillDraft, NO_SUCH_DRAFT),
  x('PUT /api/companies/:companyId/browser-skill-drafts/:draftId', (w, id) => ({ path: `${C(w)}/browser-skill-drafts/${id}`, body: { expectedVersion: `sha256:${'1'.repeat(64)}`, steps: 'x' } }), w => w.other.browserSkillDraft, NO_SUCH_DRAFT),
  x('DELETE /api/companies/:companyId/browser-skill-drafts/:draftId', (w, id) => ({ path: `${C(w)}/browser-skill-drafts/${id}` }), w => w.other.browserSkillDraft, NO_SUCH_DRAFT),
  x('POST /api/companies/:companyId/browser-skill-drafts/:draftId/company', (w, id) => ({ path: `${C(w)}/browser-skill-drafts/${id}/company`, body: { expectedVersion: `sha256:${'1'.repeat(64)}` } }), w => w.other.browserSkillDraft, NO_SUCH_DRAFT),
  x('GET /api/companies/:companyId/browser-skill-requests/:requestId', (w, id) => ({ path: `${C(w)}/browser-skill-requests/${id}` }), w => w.other.browserSkillRequest, NO_SUCH_SKILL_REQUEST),
  x('POST /api/companies/:companyId/browser-skill-requests/:requestId/approve', (w, id) => ({ path: `${C(w)}/browser-skill-requests/${id}/approve`, body: { mode: 'per_run' } }), w => w.other.browserSkillRequest, NO_SUCH_SKILL_REQUEST),
  x('POST /api/companies/:companyId/browser-skill-requests/:requestId/decline', (w, id) => ({ path: `${C(w)}/browser-skill-requests/${id}/decline` }), w => w.other.browserSkillRequest, NO_SUCH_SKILL_REQUEST),
  x('GET /api/companies/:companyId/browser-access-requests/:requestId', (w, id) => ({ path: `${C(w)}/browser-access-requests/${id}` }), w => w.other.browserAccessRequest, NO_SUCH_ACCESS_REQUEST),
  x('POST /api/companies/:companyId/browser-access-requests/:requestId/approve', (w, id) => ({ path: `${C(w)}/browser-access-requests/${id}/approve`, body: { seen: 'x' } }), w => w.other.browserAccessRequest, NO_SUCH_ACCESS_REQUEST),
  x('POST /api/companies/:companyId/browser-access-requests/:requestId/decline', (w, id) => ({ path: `${C(w)}/browser-access-requests/${id}/decline` }), w => w.other.browserAccessRequest, NO_SUCH_ACCESS_REQUEST),
  x('POST /api/companies/:companyId/browser-access-requests/:requestId/withdraw', (w, id) => ({ path: `${C(w)}/browser-access-requests/${id}/withdraw` }), w => w.other.browserAccessRequest, NO_SUCH_ACCESS_REQUEST),
  x('POST /api/companies/:companyId/entrusted-reminders/:id/subject', (w, id) => ({ path: `${C(w)}/entrusted-reminders/${id}/subject`, body: { subject: 'R-1' } }), w => w.other.reminder, NO_SUCH_REMINDER),
  x('POST /api/companies/:companyId/entrusted-reminders/:id/stop', (w, id) => ({ path: `${C(w)}/entrusted-reminders/${id}/stop` }), w => w.other.reminder, NO_SUCH_REMINDER),
  x('POST /api/companies/:companyId/entrusted-reminders/:id/looks', (w, id) => ({ path: `${C(w)}/entrusted-reminders/${id}/looks` }), w => w.other.reminder, NO_SUCH_REMINDER),
  x('POST /api/companies/:companyId/entrusted-reminders/:id/looks/:lookId/answer', (w, id) => ({ path: `${C(w)}/entrusted-reminders/${id}/looks/look-other/answer`, body: { subject: 'R-1', standing: { is: 'unsure' } } }), w => w.other.reminder, NO_SUCH_REMINDER),
  x('POST /api/companies/:companyId/site-watches/:id/stop', (w, id) => ({ path: `${C(w)}/site-watches/${id}/stop` }), w => w.other.siteWatch, 'watch-nosuch'),
  x('POST /api/companies/:companyId/site-watches/:id/looks', (w, id) => ({ path: `${C(w)}/site-watches/${id}/looks` }), w => w.other.siteWatch, 'watch-nosuch'),
  x('POST /api/companies/:companyId/site-watches/:id/looks/:lookId/answer', (w, id) => ({ path: `${C(w)}/site-watches/${id}/looks/look-other/answer`, body: { is: 'unsure' } }), w => w.other.siteWatch, 'watch-nosuch'),
  x('POST /api/companies/:companyId/browser-runs/:runId/continue', (w, id) => ({ path: `${C(w)}/browser-runs/${id}/continue` }), w => w.other.browserRun, NO_SUCH_RUN),
  x('POST /api/companies/:companyId/browser-runs/:runId/finish', (w, id) => ({ path: `${C(w)}/browser-runs/${id}/finish`, body: { outcome: 'done', steps: [] } }), w => w.other.browserRun, NO_SUCH_RUN),
  x('POST /api/companies/:companyId/browser-runs/:runId/login-wait', (w, id) => ({ path: `${C(w)}/browser-runs/${id}/login-wait` }), w => w.other.browserRun, NO_SUCH_RUN),
  x('PUT /api/companies/:companyId/browser-type-grants/:userId', (w, id) => ({ path: `${C(w)}/browser-type-grants/${id}`, body: { connector: 'lstep', operation: 'reminder_step_add_template', declarationHash: `sha256:${'a'.repeat(64)}`, allowed: true } }), w => w.other.member, 'pm-nobody'),
  // Another company's outside work, and another company's business plugin, are missing here (outside-works.md).
  x('GET /api/companies/:companyId/outside-works/:workId', (w, id) => ({ path: `${C(w)}/outside-works/${id}` }), w => w.other.outsideWork),
  x('POST /api/companies/:companyId/outside-works/:workId/reconcile', (w, id) => ({ path: `${C(w)}/outside-works/${id}/reconcile` }), w => w.other.outsideWork),
  xBody('POST /api/companies/:companyId/outside-work-claims', (w, id) => ({ path: `${C(w)}/outside-work-claims`, body: { workId: id, deviceId: 'device-cross-1', conversationId: 'conv-cross' } }), w => w.other.outsideWork),
  x('POST /api/companies/:companyId/outside-works/:workId/close', (w, id) => ({ path: `${C(w)}/outside-works/${id}/close` }), w => w.other.outsideWork),
  x('PUT /api/companies/:companyId/plugins/:pluginId/works/:work/route', (w, id) => ({ path: `${C(w)}/plugins/${id}/works/reply/route`, body: { responsibleUserId: 'x', enabled: true } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/outside-works', (w, id) => ({ path: `${C(w)}/plugins/${id}/outside-works`, body: { work: 'reply', subject: 'T-1' } }), w => w.other.plugin, 'no-such-plugin'),
  x('POST /api/companies/:companyId/plugins/:pluginId/polls/:poll/run', (w, id) => ({ path: `${C(w)}/plugins/${id}/polls/events/run` }), w => w.other.plugin, 'no-such-plugin'),
  // lane C ▲
]

/**
 * Routes whose parameters name no object of a company, with the reason. Every
 * other route with a parameter beyond the company must have a CROSS row.
 */
const NOT_OBJECT_IDS: Record<string, string> = {
  // The app's own name for a proposal: the server only ever derives an event id on the CALLER's calendar from it and the
  // URL's company, so there is no one else's object it could name.
  'POST /api/companies/:companyId/me/calendar/entries/:entryId/check': 'a proposal id, resolved on the caller\'s own calendar',
  'PUT /api/companies/:companyId/me/calendar/entries/:entryId': 'a proposal id, resolved on the caller\'s own calendar',
  'DELETE /api/companies/:companyId/me/calendar/entries/:entryId': 'a proposal id, resolved on the caller\'s own calendar',
  'POST /api/companies/:companyId/phone/ops/:name': 'an operation\'s name from the operations list (services/operations/registry.ts), not an object; the works it names in the body are checked as GET /me/works/:workId is (its CROSS rows)',
  'POST /api/companies/:companyId/approval-batches/:key/approve': 'a window key (day:2026-12-21), not an object: each item is read through this company\'s approvals (approval-batches.test.ts)',
  'POST /api/companies/:companyId/approval-batches/:key/send-back': 'a window key (day:2026-12-21), not an object: each item is read through this company\'s approvals (approval-batches.test.ts)',
  'GET /api/cloud-runner/minutes/:meetingId': 'the cloud runner: the company, member and occurrence come from its pass, and only a meeting its turn found is read (cloud-runner.test.ts)',
  'GET /api/companies/:companyId/me/writing-sources/:connectorId/history': 'a connector name: only the connector serving a role in this company now, read with the caller\'s own permission (writing-samples.test.ts)',
  'GET /api/companies/:companyId/me/writing-sources/:connectorId/samples': 'a connector name: only the connector serving a role in this company now, read with the caller\'s own permission (writing-samples.test.ts)',
  'GET /api/companies/:companyId/me/plugin-steps/consultations/:conversationId': "the caller's own consultation id, looked up only among their own bindings in this company; anyone else's is null (plugin-steps.test.ts)",
  'GET /api/oauth/:provider/callback': 'a provider name, not an object: the company comes from the state, found only inside it (member-oauth.test.ts)',
  'PUT /api/companies/:companyId/browser-line-grants/:userId': 'gone since the site grants: 410 to owners / admins whatever the id, reading and writing nothing (browser-lines.test.ts); the site grants\' PUT has its CROSS row',
  'GET /api/invitations/:token': 'an invitation link: the token finds the company (control plane; invitations tests)',
  'POST /api/invitations/:token/accept': 'an invitation link: the token finds the company (control plane; invitations tests)',
  'GET /api/broker/:service/*': 'the relay: the company comes from the relay token, never from the URL',
  'POST /api/broker/:service/*': 'the relay: the company comes from the relay token, never from the URL',
  'PUT /api/broker/:service/*': 'the relay: the company comes from the relay token, never from the URL',
  'PATCH /api/broker/:service/*': 'the relay: the company comes from the relay token, never from the URL',
  'DELETE /api/broker/:service/*': 'the relay: the company comes from the relay token, never from the URL',
  'PUT /api/companies/:companyId/broker/services/:service': 'a service name: sets this company\'s own settings row for it',
  'PUT /api/companies/:companyId/broker/services/:service/own-keys': 'a service name: sets this company\'s own settings row for it',
  'PUT /api/companies/:companyId/broker/services/:service/read-only': 'a service name: sets this company\'s own settings row for it',
  'PUT /api/companies/:companyId/broker/services/:service/default-key': 'a service name: sets this company\'s own settings row for it; the key must be this company\'s (404 otherwise, broker-key-choice.test.ts)',
  'PUT /api/companies/:companyId/broker/relay-services/:service': 'a service name this company defines for itself (creates its own row)',
  'PUT /api/companies/:companyId/me/broker-keys/:service': 'a service name: the caller\'s own key in this company',
  'DELETE /api/companies/:companyId/me/broker-keys/:service': 'a service name: the caller\'s own key in this company',
  'GET /api/records-ai/outbound/:messageId': 'the AI\'s routes: the company comes from the record token, never from the URL (outbound-mail.test.ts)',
  'PUT /api/records-ai/outbound/:messageId': 'the AI\'s routes: the company comes from the record token, never from the URL (outbound-mail.test.ts)',
  'POST /api/records-ai/outbound/:messageId/attachments': 'the AI\'s routes: the company comes from the record token, never from the URL (outbound-mail.test.ts)',
  'DELETE /api/records-ai/outbound/:messageId/attachments/:sha256': 'the AI\'s routes: the company comes from the record token, never from the URL (outbound-mail.test.ts)',
  'GET /api/records-ai/item/:recordId': 'the AI\'s routes: the company comes from the record token, never from the URL (another company\'s record: tests/integration/record-tokens.test.ts)',
  'GET /api/records-ai/item/:recordId/history': 'the AI\'s routes: the company comes from the record token, never from the URL',
  'POST /api/records-ai/item/:recordId/actions/:action': 'the AI\'s routes: the company comes from the record token, never from the URL (record-tokens.test.ts)',
  'POST /api/records-ai/item/:recordId/undo': 'the AI\'s routes: the company comes from the record token, never from the URL (ai-asked-close.test.ts)',
  'POST /api/records-ai/item/:recordId/file-links': 'the AI\'s routes: the company comes from the record token, never from the URL (another company\'s record: record-tokens.test.ts)',
  'POST /api/records-ai/item/:recordId/file-links/remove': 'the AI\'s routes: the company comes from the record token, never from the URL',
  'POST /api/records-ai/plugins/:pluginId/records/:recordId/operations/:operation': 'the AI\'s routes: the company comes from the record token, never from the URL (plugin-operations.test.ts)',
  'POST /api/records-ai/plugins/:pluginId/calls/:call': 'the AI\'s routes: the company comes from the record token, never from the URL (plugin-calls.test.ts)',
  'POST /api/records-ai/plugins/:pluginId/ops/:op': 'the AI\'s routes: the company comes from the record token, never from the URL (operations-compute-ai.test.ts)',
  'POST /api/records-ai/plugins/:pluginId/create/:operation': 'the AI\'s routes: the company comes from the record token, never from the URL (plugin-operations.test.ts)',
  'GET /api/records-ai/plugins/:pluginId/operations/:operationId': 'the AI\'s routes: the company comes from the record token, never from the URL',
  'GET /api/records-ai/approvals/:approvalId': 'the AI\'s routes: the company comes from the record token, never from the URL (approvals.test.ts)',
  'GET /api/records-ai/google/drive/puts/:putId': 'the AI\'s routes: the company comes from the record token, never from the URL (another member\'s put: tests/integration/google-drive.test.ts)',
  'GET /api/records-ai/minutes/:recordId/text': 'the AI\'s routes: the company comes from the record token, never from the URL (another company\'s minutes: tests/integration/minutes.test.ts)',
  'POST /api/records-ai/minutes/:recordId/finish': 'the AI\'s routes: the company comes from the record token, never from the URL',
  'POST /api/records-ai/minutes/:recordId/bundle': 'the AI\'s routes: the company comes from the record token, never from the URL',

  // Lanes (server.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  'PUT /api/companies/:companyId/connector-roles/:role': 'a role name (connector-roles.ts): sets this company\'s own choice for it',
  'PUT /api/companies/:companyId/connectors/:connectorId/enabled': 'a built-in connector name (builtin-connectors.ts): switches this company\'s own connection',
  'POST /api/webhooks/:endpointId': 'the endpoint id is the whole address (no company in the URL): the server finds its company from the endpoint row; anything unsigned by that endpoint\'s own secret is the same empty 401 (tests/integration/webhooks.test.ts)',
  'GET /api/records-ai/threads/:recordId': 'the AI\'s routes: the company comes from the record token, never from the URL (tests/integration/threads.test.ts)',
  // lane A ▲
  // lane B ▼
  'GET /api/records-ai/work-stories/:storyId': 'the AI\'s routes: the company comes from the record token, never from the URL (work-stories.test.ts)',
  'GET /api/records-ai/work-stories/:storyId/versions/:version': 'the AI\'s routes: the company comes from the record token, never from the URL (work-stories.test.ts)',
  'PUT /api/records-ai/work-stories/:storyId/draft': 'the AI\'s routes: the company comes from the record token, never from the URL (work-stories.test.ts)',
  'GET /api/records-ai/identities/records/:recordId': 'the AI\'s routes: the company comes from the record token, never from the URL (tests/unit/identities.test.ts)',
  'GET /api/records-ai/inbox/items/:recordId': 'the AI\'s routes: the company comes from the record token, never from the URL (tests/unit/inbox.test.ts)',
  'GET /api/records-ai/inbox/reply-context/:recordId': 'the AI\'s routes: the company comes from the record token, never from the URL (tests/unit/reply-context.test.ts)',
  'POST /api/records-ai/inbox/items/:recordId/judgement': 'the AI\'s routes: the company comes from the record token, never from the URL (tests/unit/inbox.test.ts)',
  'POST /api/records-ai/inbox/items/:recordId/reply-check': 'the AI\'s routes: the company comes from the record token, never from the URL (tests/unit/inbox.test.ts)',
  // lane B ▲
  // lane C ▼
  'POST /api/records-ai/outside-works/:workId/read': 'the AI\'s routes: the company comes from the record token, never from the URL (outside-works.test.ts: another member\'s or company\'s work is not found)',
  'POST /api/records-ai/outside-works/:workId/write': 'the AI\'s routes: the company comes from the record token, never from the URL (outside-works.test.ts)',
  'POST /api/records-ai/outside-works/:workId/context/:name': 'the AI\'s routes: the company comes from the record token, never from the URL (outside-work-context.test.ts: another company\'s member finds no work)',
  // lane C ▲
}

/** The parameters of a route that name something other than the company in the URL. */
function objectParams(path: string): string[] {
  const params = [...path.matchAll(/:(\w+)/g)].map(m => m[1])
  return params.filter((p, i) =>
    p !== 'companyId' && p !== 'company' &&
    !(i === 0 && p === 'repo' && path.startsWith('/api/git-http/:repo')))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any
let world: World
let kekDir: string
// The plugin shelf, read when the composition is first imported (in seed()).
const shelfDir = makeTempDir('acb-matrix-shelf-')
process.env.PLUGINS_DIR = shelfDir
// The user manual as the image builds it (server.md "The user manual"): the repository's own manual/.
const manualSite = join(makeTempDir('acb-matrix-manual-'), 'site')
process.env.MANUAL_DIR = manualSite
// The administrator guide as the image builds it (server.md "The administrator guide"): manual-admin/.
const manualAdminSite = join(join(manualSite, '..'), 'admin-site')
process.env.MANUAL_ADMIN_DIR = manualAdminSite

function headersFor(role: Role): Record<string, string> {
  if (role === 'signedOut') return {}
  const id = USER[role]
  return {
    [USER_HEADER]: id,
    // git over HTTP signs in with the session token as the Basic password
    Authorization: `Basic ${Buffer.from(`git:tok-${id}`).toString('base64')}`,
  }
}

/** The body as text (an event stream: none — it is hung up on, as the app would). */
async function bodyAs(role: Role, method: string, req: Req): Promise<string> {
  const hangUp = new AbortController()
  const res: Response = await app.request(`http://acb.test${req.path}${req.query ? `?${req.query}` : ''}`, { method, headers: headersFor(role), signal: hangUp.signal })
  if (res.headers.get('content-type')?.startsWith('text/event-stream')) {
    hangUp.abort()
    return ''
  }
  return Buffer.from(await res.arrayBuffer()).toString('utf8')
}

async function send(role: Role, method: string, req: Req): Promise<number> {
  const headers: Record<string, string> = headersFor(role)
  const init: RequestInit = { method, headers }
  if (req.body !== undefined) {
    init.body = JSON.stringify(req.body)
    headers['Content-Type'] = 'application/json'
  }
  // /me/events is a stream that never ends by itself: hang up as the app would.
  const hangUp = new AbortController()
  init.signal = hangUp.signal
  const res: Response = await app.request(`http://acb.test${req.path}${req.query ? `?${req.query}` : ''}`, init)
  if (res.headers.get('content-type')?.startsWith('text/event-stream')) hangUp.abort()
  else await res.arrayBuffer()
  return res.status
}

async function seed(): Promise<World> {
  const { db, initDatabase } = await import('../../src/db')
  initDatabase()
  const { services } = await import('../../src/composition')
  const { authDb } = await import('../../src/lib/auth')
  const expires = new Date(Date.now() + 3600_000).toISOString()
  for (const id of Object.values(USER)) {
    authDb.prepare('INSERT INTO user (id, email, name) VALUES (?, ?, ?)').run(id, `${id}@example.com`, id)
    authDb.prepare('INSERT INTO session (id, userId, token, expiresAt) VALUES (?, ?, ?, ?)').run(`s-${id}`, id, `tok-${id}`, expires)
  }

  const company = await services.companies.create(USER.owner, 'Matrix', 'matrix')
  await services.companies.create(USER.outsider, 'Elsewhere', 'elsewhere')
  const co = company.id
  const owner = { companyId: co, userId: USER.owner, role: 'owner' }
  for (const [user, role] of [[USER.admin, 'admin'], [USER.member, 'member'], [USER.manager, 'member']] as const) {
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`m-${user}`, user, co, role, expires, expires)
  }
  const dept = (folder: string) => (db.prepare('SELECT id FROM departments WHERE company_id = ? AND folder = ?').get(co, folder) as { id: string }).id
  const sales = dept('営業部')
  const accounting = dept('経理部')
  db.prepare(`INSERT INTO department_managers (company_id, department_id, user_id, created_at) VALUES ('${co}', ?, ?, ?)`).run(sales, USER.manager, new Date().toISOString())

  const call = async (role: Role, method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { ...headersFor(role), 'Content-Type': 'application/json' }
    const res: Response = await app.request(`http://acb.test${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    const json = await res.json().catch(() => null)
    if (res.status >= 300) throw new Error(`seed ${method} ${path} → ${res.status} ${JSON.stringify(json)}`)
    return json.data
  }

  const { setPrivateFoldersClientCutoffForTests } = await import('../../src/lib/client-version')
  setPrivateFoldersClientCutoffForTests('20260101000000')
  const pf = await call('owner', 'POST', `/api/companies/${co}/private-folders`, {
    parentPath: '営業部', name: '評価', viewers: [USER.manager], editors: [], force: true,
  })
  const hiddenPf = await call('owner', 'POST', `/api/companies/${co}/private-folders`, {
    parentPath: '営業部', name: '人事面談', viewers: [], editors: [], force: true,
  })

  const ruleOn = async (folder: string) => {
    const made = await call('owner', 'POST', `/api/companies/${co}/permissions/rules`, {
      path: folder, subjectType: 'user', subjectId: USER.member, canWrite: true, force: true,
    })
    const rules = made.rules as Array<{ id: string; subjectType: string; subjectId: string | null }>
    return {
      scope: made.scope.id as string,
      rule: rules.find(x => x.subjectId === USER.member)!.id,
      everyone: rules.find(x => x.subjectType === 'everyone')!.id,
    }
  }
  const salesRules = await ruleOn('営業部')
  const accountingRules = await ruleOn('経理部')
  const companyScope = (db.prepare("SELECT id FROM scopes WHERE company_id = ? AND path = ''").get(co) as { id: string }).id

  const key = await services.keyBroker.create(owner, {
    service: 'gemini', displayName: 'Matrix Gemini', secret: 'fake-test-key-NOT-REAL-matrix-0123456789',
    audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] },
  })
  if (!key.ok) throw new Error(`key: ${JSON.stringify(key)}`)
  const token = await call('member', 'POST', `/api/companies/${co}/me/broker-tokens`, { conversationId: 'conv-matrix', department: '営業部' })
  const inv = await call('owner', 'POST', `/api/companies/${co}/invitations`, { role: 'member' })

  // Another company (the outsider owns it) and one object of each kind there.
  const other = (db.prepare('SELECT company_id FROM memberships WHERE user_id = ?').get(USER.outsider) as { company_id: string }).company_id
  const O = `/api/companies/${other}`
  const otherMember = 'pm-other-member'
  db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('m-other-member', otherMember, other, 'member', expires, expires)
  const otherDept = (db.prepare('SELECT id FROM departments WHERE company_id = ? AND folder = ?').get(other, '営業部') as { id: string }).id
  // Someone belongs to it (所属する部署): a cross-company PUT …/members must not empty it.
  await call('outsider', 'PUT', `${O}/departments/${otherDept}/members`, { userIds: [otherMember] })
  const otherRule = await call('outsider', 'POST', `${O}/permissions/rules`, {
    path: '営業部', subjectType: 'user', subjectId: otherMember, canWrite: true, force: true,
  })
  const otherPf = await call('outsider', 'POST', `${O}/private-folders`, {
    parentPath: '経理部', name: '機密', viewers: [otherMember], editors: [], force: true,
  })
  const otherStop = await call('outsider', 'POST', `${O}/agent-stops`, { userId: otherMember, tool: 'web' })
  const otherKey = await services.keyBroker.create({ companyId: other, userId: USER.outsider, role: 'owner' }, {
    service: 'gemini', displayName: 'Other Gemini', secret: 'fake-test-key-NOT-REAL-other-0123456789',
    audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [] },
  })
  if (!otherKey.ok) throw new Error(`other key: ${JSON.stringify(otherKey)}`)
  await call('outsider', 'PUT', `${O}/broker/relay-services/crm`, { label: '顧客管理', baseUrl: 'https://api.crm.example.com/v2/', header: 'Authorization', format: 'Token token={key}' })
  const otherToken = await call('outsider', 'POST', `${O}/me/broker-tokens`, { conversationId: 'conv-other', department: '営業部' })
  const otherInv = await call('outsider', 'POST', `${O}/invitations`, { role: 'member' })
  // The other company's Google with a shared drive registered for relay writes (rows written directly).
  db.prepare(`INSERT INTO google_oauth_clients (company_id, client_id, secret_last4, client_secret_sealed, domain, enabled, created_at, created_by, updated_at, updated_by, relay)
    VALUES (?, 'other-client.apps.googleusercontent.com', 'abcd', 'sealed', 'other.example', 1, ?, ?, ?, ?, ?)`)
    .run(other, expires, USER.outsider, expires, USER.outsider, JSON.stringify({ sharedDrives: [{ driveId: '0AotherDrive0000001', name: '他社', addedAt: expires, addedBy: USER.outsider }] }))

  // The company map, on in both companies (rows written directly: turning it on
  // through the API would start an index run in the background), with a record in the other.
  // A company made through the API already starts with it on (管理画面の見直し 2-4).
  for (const c of [co, other]) {
    db.prepare(`INSERT INTO record_settings (company_id, enabled, updated_at, updated_by) VALUES (?, 1, ?, ?)
      ON CONFLICT(company_id) DO UPDATE SET enabled = 1`).run(c, expires, USER.owner)
  }
  db.prepare("INSERT INTO records (company_id, id, type, path, title, created_at, updated_at) VALUES (?, 'deal-other001', 'deal', '営業部/商談.md', '他社の商談', ?, ?)")
    .run(other, expires, expires)
  db.prepare("INSERT INTO record_ai_tokens (id, company_id, user_id, token_hash, scope, agent, conversation_id, created_at, expires_at) VALUES ('rt-other-1', ?, ?, 'hash-other', 'act', 'claude', 'conv', ?, ?)")
    .run(other, otherMember, expires, expires)

  // The shelf: a connector and the business plugin using it, both only for the other company, installed there
  // (the business plugin with its recommended mapping; owner decision 2026-11-01).
  const { cpSync, readFileSync: readText } = await import('fs')
  cpSync(join(__dirname, '../fixtures/plugins/sample-crm'), join(shelfDir, 'other-crm@0.1.0'), { recursive: true })
  const manifest = join(shelfDir, 'other-crm@0.1.0/plugin.yaml')
  writeFileSync(manifest, readText(manifest, 'utf8').replace('id: sample-crm', 'id: other-crm') + `\navailable_to: [${other}]\n`)
  cpSync(join(__dirname, '../fixtures/plugins/sample-crm-sales'), join(shelfDir, 'other-sales@0.1.0'), { recursive: true })
  const business = join(shelfDir, 'other-sales@0.1.0/plugin.yaml')
  writeFileSync(business, readText(business, 'utf8').replace('id: sample-crm-sales', 'id: other-sales').replace('connector: sample-crm >=', 'connector: other-crm >=') + `available_to: [${other}]\n`)
  await services.pluginShelf.load()
  const otherOwner = { companyId: other, userId: USER.outsider, role: 'owner' }
  if (!(await services.plugins.install(otherOwner, 'other-crm', { version: '0.1.0', keyId: null })).ok) throw new Error('connector')
  const installed = await services.plugins.install(otherOwner, 'other-sales', { version: '0.1.0', keyId: null })
  if (!installed.ok) throw new Error(`plugin: ${JSON.stringify(installed)}`)
  db.prepare(`INSERT INTO plugin_operations (company_id, id, plugin_id, operation, plugin_version, fingerprint, mapping_version, connection_id, account_id, object,
    external_id, record_id, actor_id, actor_kind, state, fields, written, previous, created_at, updated_at)
    VALUES (?, 'op-other-1', 'other-sales', 'update_deal', '0.1.0', 'f', 1, 'c', '1', 'deal', '1', 'deal-other001', ?, 'human', 'applied', '{}', '{}', '{}', ?, ?)`)
    .run(other, USER.outsider, expires, expires)
  // An approval request of the other company, waiting for its owner.
  db.prepare("INSERT INTO records (company_id, id, type, title, created_at, updated_at) VALUES (?, 'approval-other001', 'approval', '金額の変更', ?, ?)").run(other, expires, expires)
  db.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, 'approval-other001', 'pending', ?, 1, ?)")
    .run(other, JSON.stringify({ requested_by: USER.outsider, assignee: USER.outsider, next_actor: USER.outsider, approver_rule: 'self' }), expires)
  // A waiver of a rule's OK in the other company, in force.
  db.prepare(`INSERT INTO ok_waivers (id, company_id, type, rule, rule_hash, bounds, per_day, shown, granted_by, granted_at, granted_how)
    VALUES ('okw_other0001', ?, 'deal', 'amount', 'h', '{}', 5, '{}', ?, ?, 'card')`).run(other, USER.outsider, expires)

  // A Google permission of the other company's member (a row as the callback writes it, token cleared).
  db.prepare(`INSERT INTO connector_grants (company_id, user_id, provider, grant_id, account_email, scopes, refresh_token_sealed, status, status_reason, created_at, updated_at)
    VALUES (?, ?, 'google', 'g-other-1', 'other@example.com', '[]', NULL, 'stopped', 'admin', ?, ?)`).run(other, otherMember, expires, expires)

  // A mail draft of the other company's member (rows as services/mail/outbound-mail.ts writes them).
  db.prepare("INSERT INTO records (company_id, id, type, path, title, created_at, updated_at) VALUES (?, 'outbound_message-other00000001', 'outbound_message', NULL, '他社のメール', ?, ?)")
    .run(other, expires, expires)
  db.prepare("INSERT INTO record_state (company_id, record_id, state, fields, version, updated_at) VALUES (?, 'outbound_message-other00000001', 'draft', ?, 1, ?)")
    .run(other, JSON.stringify({ requested_by: otherMember, assignee: otherMember, payload_version: 1, payload_hash: `sha256:${'0'.repeat(64)}` }), expires)
  db.prepare("INSERT INTO outbound_mails (company_id, message_id, author_id, from_email, minutes_id, deal_id, created_at) VALUES (?, 'outbound_message-other00000001', ?, 'other@example.com', NULL, 'deal-other001', ?)")
    .run(other, otherMember, expires)

  // A Google Picker pick ticket of the other company's member, open until far ahead.
  db.prepare("INSERT INTO google_drive_pick_tickets (id, company_id, user_id, ticket_hash, mode, max_items, file_ids, state, created_at, expires_at) VALUES ('pick-ticket-other-1', ?, ?, ?, 'folder', 1, '[]', 'open', ?, '2100-01-01T00:00:00.000Z')")
    .run(other, otherMember, 'f'.repeat(64), expires)
  // A Google document overwrite waiting for the other company's member's press (google-drive.md "Continuing a document people edited").
  db.prepare(`INSERT INTO google_drive_overwrite_confirmations (id, company_id, user_id, conversation_id, request_key, folder_id, file_id, name, kind, sha256, content,
      fingerprint, revision, revision_at, comments_seen, state, created_at, expires_at)
    VALUES ('drive-confirm-other-1', ?, ?, 'conv-other', 'key-other-0001', 'folderOther000001', 'fileOther00000001', '他社の文書', 'markdown', ?, ?, ?, 'rev-other', ?, ?, 'open', ?, '2100-01-01T00:00:00.000Z')`)
    .run(other, otherMember, 'a'.repeat(64), Buffer.from('# 他社\n'), 'b'.repeat(64), expires, 'c'.repeat(64), expires)
  // The other company's member's 「このフォルダはもう聞かない」 (google-drive.md "Asking before a put").
  db.prepare(`INSERT INTO google_drive_folder_trust (company_id, user_id, folder_id, folder_name, audience_sig, created_at)
    VALUES (?, ?, 'folderOtherTrusted01', '他社のフォルダ', ?, ?)`).run(other, otherMember, 'd'.repeat(64), expires)
  // The other company's member's view pick of a Drive video (google-drive.md "Streaming a picked video").
  db.prepare(`INSERT INTO google_drive_view_picks (company_id, user_id, account_email, file_id, name, mime_type, picked_at, expires_at)
    VALUES (?, ?, 'other@other.example', 'fakeVideoOther000001', '他社の動画.mp4', 'video/mp4', ?, '2100-01-01T00:00:00.000Z')`).run(other, otherMember, expires)
  // An absence of the other company's member, current until far ahead.
  db.prepare("INSERT INTO member_absences (company_id, id, user_id, from_day, until_day, delegate_id, set_by, set_at) VALUES (?, 'absence-other-1', ?, '2000-01-01', '2100-12-31', ?, ?, ?)")
    .run(other, otherMember, USER.outsider, USER.outsider, expires)
  // A group of the other company with its member in it (server.md "Groups").
  db.prepare("INSERT INTO member_groups (id, company_id, name, name_key, created_at, created_by) VALUES ('group-other-1', ?, '他社のまとまり', '他社のまとまり', ?, ?)")
    .run(other, expires, USER.outsider)
  db.prepare("INSERT INTO member_group_members (company_id, group_id, user_id, added_at, added_by) VALUES (?, 'group-other-1', ?, ?, ?)")
    .run(other, otherMember, expires, USER.outsider)
  // An execution run of the other company's member, waiting for reconciliation (rows as services/ai-runs.ts writes them).
  db.prepare(`INSERT INTO ai_runs (company_id, id, record_id, step, user_id, state, generation, failure_class, created_at, updated_at)
    VALUES (?, 'run-other-1', 'deal-other001', 'task-prep', ?, 'waiting_reconcile', 1, 'unknown-result', ?, ?)`).run(other, otherMember, expires, expires)
  db.prepare(`INSERT INTO ai_run_operations (company_id, run_id, key, fingerprint, kind, state, generation, created_at, updated_at)
    VALUES (?, 'run-other-1', 'k1', 'f', 'plugin-operation', 'unknown', 1, ?, ?)`).run(other, expires, expires)
  // A question that member's work waits for, sent to this company's owner (rows as adapters/sqlite writes them).
  db.prepare(`INSERT INTO run_waits (company_id, id, record_id, run_id, generation, user_id, state, created_at)
    VALUES (?, 'wait-other-1', 'deal-other001', 'run-other-1', 1, ?, 'waiting', ?)`).run(other, otherMember, expires)
  db.prepare(`INSERT INTO run_questions (company_id, id, wait_id, asked_by, asked_to, state, question, pressed_by, created_at, sent_at)
    VALUES (?, 'question-other-1', 'wait-other-1', ?, ?, 'open', 'どちらですか？', ?, ?, ?)`).run(other, otherMember, USER.owner, otherMember, expires, expires)
  db.prepare("INSERT INTO records (company_id, id, type, title, personal_owner, created_at, updated_at) VALUES (?, 'work_story-other0001', 'work_story', '他社の仕事', '@members', ?, ?)").run(other, expires, expires)
  db.prepare("INSERT INTO record_viewers (company_id, record_id, user_id, added_by, added_at) VALUES (?, 'work_story-other0001', ?, ?, ?)").run(other, USER.owner, otherMember, expires)
  db.prepare("INSERT INTO work_story_version_texts (company_id, story_id, version, story) VALUES (?, 'work_story-other0001', 1, '{}')").run(other)
  db.prepare("INSERT INTO work_story_versions (company_id, story_id, version, kind, made_by, made_at, hash) VALUES (?, 'work_story-other0001', 1, 'now', ?, ?, ?)").run(other, otherMember, expires, `sha256:${'e'.repeat(64)}`)
  // A 「ブラウザ操作」 plan of the other company's member, claimed, and its permitted execution holding its target
  // (rows as adapters/sqlite/browser-plans.ts writes them).
  db.prepare(`INSERT INTO browser_plans (company_id, id, user_id, connector_id, connector_version, operation, declaration_hash, checker_hash, facts_version,
    account, content, content_hash, state, created_at, expires_at, approved_at) VALUES (?, ?, ?, 'lstep', '0.2.0', 'reminder_step_add_template', ?, ?, 1, 'acc1', '{}', ?, 'claimed', ?, '2100-01-01T00:00:00.000Z', ?)`)
    .run(other, OTHER_PLAN, otherMember, `sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`, `sha256:${'c'.repeat(64)}`, expires, expires)
  db.prepare(`INSERT INTO browser_executions (company_id, id, plan_id, user_id, secret_hash, lock_key, state, claimed_at, permitted_at)
    VALUES (?, ?, ?, ?, ?, 'lock-other', 'permitted', ?, ?)`).run(other, OTHER_EXECUTION, OTHER_PLAN, otherMember, 'd'.repeat(64), expires, expires)
  db.prepare("INSERT INTO browser_target_locks (company_id, lock_key, execution_id, created_at) VALUES (?, 'lock-other', ?, ?)").run(other, OTHER_EXECUTION, expires)
  // A plan of an opened line of the other company's member, claimed, its execution running with write 1 permitted and its
  // lock (rows as adapters/sqlite/browser-lines.ts writes them).
  db.prepare(`INSERT INTO browser_line_plans (company_id, id, user_id, shape, site, line_name, line_version, map_version, meaning_hash, mechanics_hash, writes,
    content, content_hash, state, created_at, expires_at, approved_at) VALUES (?, ?, ?, 2, 'lstep', 'landing_inspect', '1.0.0', '1.0.1', ?, ?, 2, '{}', ?, 'claimed', ?, '2100-01-01T00:00:00.000Z', ?)`)
    .run(other, OTHER_LINE_PLAN, otherMember, `sha256:${'a'.repeat(64)}`, `sha256:${'b'.repeat(64)}`, `sha256:${'c'.repeat(64)}`, expires, expires)
  db.prepare(`INSERT INTO browser_line_executions (company_id, id, plan_id, user_id, secret_hash, state, claimed_at, first_permitted_at)
    VALUES (?, ?, ?, ?, ?, 'running', ?, ?)`).run(other, OTHER_LINE_EXECUTION, OTHER_LINE_PLAN, otherMember, 'f'.repeat(64), expires, expires)
  db.prepare(`INSERT INTO browser_execution_steps (company_id, execution_id, idx, write_kind, state, permitted_at) VALUES (?, ?, 1, 'create', 'permitted', ?), (?, ?, 2, 'change', 'pending', NULL)`)
    .run(other, OTHER_LINE_EXECUTION, expires, other, OTHER_LINE_EXECUTION)
  db.prepare("INSERT INTO browser_line_locks (company_id, lock_key, execution_id, created_at) VALUES (?, 'lock-other-line', ?, ?)").run(other, OTHER_LINE_EXECUTION, expires)
  // A frames run of the other company's member, open, its frame with one unit used by a write in flight (rows as
  // adapters/sqlite/browser-frames.ts writes them).
  db.prepare(`INSERT INTO browser_frame_runs (company_id, id, user_id, host, source, plan_hash, state, approval, approved_at, created_at, expires_at)
    VALUES (?, ?, ?, 'shop.example.test', 'adhoc', ?, 'open', 'card', ?, ?, '2100-01-01T00:00:00.000Z')`).run(other, OTHER_FRAME_RUN, otherMember, `sha256:${'a'.repeat(64)}`, expires, expires)
  db.prepare(`INSERT INTO browser_frames (company_id, run_id, idx, method, path, fields, max, used) VALUES (?, ?, 1, 'POST', '/api/orders/register', '{}', 2, 1)`).run(other, OTHER_FRAME_RUN)
  db.prepare(`INSERT INTO browser_frame_writes (company_id, run_id, seq, frame_idx, state, permitted_at) VALUES (?, ?, 1, 1, 'permitted', '2100-01-01T00:00:00.000Z')`).run(other, OTHER_FRAME_RUN)
  // An application of the other company's member, drafted (rows as adapters/sqlite/browser-frames.ts writes them).
  db.prepare(`INSERT INTO browser_requests (company_id, id, user_id, origin, capability, item, host, pages, version, payload_digest, parts, state, page_states, created_at)
    VALUES (?, ?, ?, 'origin-other', 'submit', 'line-1', 'shop.example.test', 1, 1, ?, ?, 'drafted', '["none"]', ?)`).run(other, OTHER_REQUEST, otherMember, `hmac:${'a'.repeat(64)}`, JSON.stringify([`hmac:${'b'.repeat(64)}`]), expires)
  // A PC registration of the other company's member, pending (rows as adapters/sqlite/browser-devices.ts writes them).
  db.prepare(`INSERT INTO browser_devices (company_id, id, user_id, key_hash, label, state, requested_at) VALUES (?, ?, ?, ?, 'other PC', 'pending', ?)`)
    .run(other, OTHER_DEVICE, otherMember, '9'.repeat(64), expires)
  // A 「ブラウザ操作」 recording the other company's member sent (rows as adapters/sqlite/browser-recordings.ts writes them).
  db.prepare(`INSERT INTO browser_recordings (company_id, id, user_id, domain, lines, content, created_at, delete_at) VALUES (?, ?, ?, 'shop.example.test', 1, '{}', ?, '2100-01-01T00:00:00.000Z')`)
    .run(other, OTHER_RECORDING, otherMember, expires)
  // A read send the other company's member kept (rows as adapters/sqlite/browser-read-sends.ts writes them).
  db.prepare(`INSERT INTO browser_read_sends (id, company_id, user_id, site, within_key, host, path, rule, shape_key, created_at)
    VALUES ('brs_other', ?, ?, 'shop.example.test', '[]', 'data.example.test', '/x', '{}', 'k', ?)`).run(other, otherMember, expires)
  // A Skill draft the other company's member made (rows as adapters/sqlite/browser-skill-drafts.ts writes them).
  db.prepare(`INSERT INTO browser_skill_drafts (company_id, id, user_id, name, domain, recording_ids, base_declaration, base_notes, declaration, steps, version, tried_version, created_at, updated_at, delete_at)
    VALUES (?, ?, ?, 'draft-other', 'shop.example.test', ?, 'x', '{}', 'x', '', ?, NULL, ?, ?, '2100-01-01T00:00:00.000Z')`)
    .run(other, OTHER_DRAFT, otherMember, JSON.stringify([OTHER_RECORDING]), `sha256:${'1'.repeat(64)}`, expires, expires)
  // A request to make it a company Skill, waiting (rows as adapters/sqlite/browser-skill-requests.ts writes them).
  db.prepare(`INSERT INTO browser_skill_requests (company_id, id, user_id, draft_id, name, domain, declaration, steps, version, state, requested_at)
    VALUES (?, ?, ?, ?, 'draft-other', 'shop.example.test', 'x', 'x', ?, 'pending', ?)`).run(other, OTHER_SKILL_REQUEST, otherMember, OTHER_DRAFT, `sha256:${'1'.repeat(64)}`, expires)
  // 「サイトを使えるようにする」, waiting (rows as adapters/sqlite/browser-access-requests.ts writes them).
  db.prepare(`INSERT INTO browser_access_requests (company_id, id, user_id, sites, device_id, content, state, requested_at)
    VALUES (?, ?, ?, '[{"host":"shop.example.test","level":"read","purpose":"x"}]', ?, 'c', 'pending', ?)`).run(other, OTHER_ACCESS_REQUEST, otherMember, OTHER_DEVICE, expires)
  // A reminder the other company's member entrusted, in force (rows as adapters/sqlite/entrusted-reminders.ts writes them).
  db.prepare(`INSERT INTO entrusted_reminders (id, company_id, user_id, press_id, record_id, content, content_hash, round_count, text_count, entrusted_at, look_id, look_started_at)
    VALUES (?, ?, ?, 'press-other', 'record-other', '{}', ?, 1, 1, ?, 'look-other', ?)`).run(OTHER_REMINDER, other, otherMember, `sha256:${'1'.repeat(64)}`, expires, expires)
  // A 見守り of the other company's member, going on (rows as adapters/sqlite/site-watches.ts writes them).
  db.prepare(`INSERT INTO site_watches (id, company_id, user_id, press_id, record_id, title, until_text, site, keys, thing_key, created_at, look_id, look_started_at, next_at)
    VALUES ('watch-other-1', ?, ?, 'press-other', 'record-other', 't', 'u', 'other.example', '["k"]', 'k', ?, 'look-other', ?, ?)`).run(other, otherMember, expires, expires, expires)
  // An operator run of the other company's member, running (rows as adapters/sqlite/browser-runs.ts writes them).
  db.prepare(`INSERT INTO browser_runs (company_id, id, user_id, host, state, started_at, lease_until) VALUES (?, ?, ?, 'shop.example.com', 'running', ?, '2100-01-01T00:00:00.000Z')`)
    .run(other, OTHER_RUN, otherMember, expires)
  // A Skill on the other company's shelf, published (rows as adapters/sqlite/skill-shelf.ts writes them).
  db.prepare(`INSERT INTO shelf_items (id, company_id, kind, department_id, name, current_version, created_at, created_by, changed_at, changed_by)
    VALUES ('shelf-other-1', ?, 'skill', NULL, 'other-skill', ?, ?, ?, ?, ?)`).run(other, 'a'.repeat(64), expires, otherMember, expires, otherMember)
  db.prepare(`INSERT INTO shelf_versions (company_id, item_id, version, files, file_count, total_bytes, autorun, published_at, published_by)
    VALUES (?, 'shelf-other-1', ?, '[]', 0, 0, 0, ?, ?)`).run(other, 'a'.repeat(64), expires, otherMember)
  // A scheduled job of the other company, approved and accepted, its member responsible (rows as adapters/sqlite/jobs.ts writes them).
  db.prepare(`INSERT INTO ai_jobs (company_id, id, name, state, acting_user_id, latest_version, approved_version, approved_fingerprint, accepted_version, accepted_consent,
    created_by, created_at, updated_at) VALUES (?, ?, '他社の自動の仕事', 'active', ?, 1, 1, 'sha256:f', 1, 'sha256:c', ?, ?, ?)`).run(other, OTHER_JOB, otherMember, USER.outsider, expires, expires)
  db.prepare(`INSERT INTO ai_job_versions (company_id, job_id, version, schema, definition, fingerprint, consent_fingerprint, acting_user_id, created_by, created_at, approved_by, approved_at)
    VALUES (?, ?, 1, 1, '{}', 'sha256:f', 'sha256:c', ?, ?, ?, ?, ?)`).run(other, OTHER_JOB, otherMember, USER.outsider, expires, USER.outsider, expires)
  // One of its occurrences (rows as adapters/sqlite/jobs.ts writes them, B PR 3b).
  db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, run_id, outcome_code, created_at, updated_at)
    VALUES (?, ?, ?, 1, '2026-11-16T09:00', 'Asia/Tokyo', ?, ?, 'held', NULL, 'JOB_PAUSED', ?, ?)`).run(other, OTHER_OCC, OTHER_JOB, expires, expires, expires, expires)
  // A candidate and a submitted proposal (of the other company's job) made there by this company's owner (rows as
  // adapters/sqlite/jobs.ts writes them; jobs.md "Member proposals").
  db.prepare(`INSERT INTO ai_job_candidates (company_id, id, created_by, definition, fingerprint, created_at, expires_at) VALUES (?, ?, ?, '{}', 'sha256:f', ?, ?)`)
    .run(other, OTHER_CANDIDATE, USER.owner, expires, '2999-01-01T00:00:00.000Z')
  db.prepare(`INSERT INTO ai_job_proposals (company_id, id, job_id, proposer_id, candidate_id, submitted_version, submitted_fingerprint, state, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 1, 'sha256:f', 'submitted', ?, ?)`).run(other, OTHER_PROPOSAL, OTHER_JOB, USER.owner, OTHER_CANDIDATE, expires, expires)
  // A draft 任せた仕事 of the other company asked there by this company's owner (a row as adapters/sqlite/works.ts writes it).
  db.prepare(`INSERT INTO ai_works (company_id, id, user_id, title, goal, inputs, done_when, checker_id, place, kind, source, state, version, created_at, updated_at)
    VALUES (?, ?, ?, '他社の仕事', '他社の目的', '[]', '他社の条件', ?, 'auto', 'company', 'phone', 'draft', 1, ?, ?)`).run(other, OTHER_WORK, USER.owner, USER.owner, expires, expires)
  // A holding ticket and a receiving item of the other company's member (rows as adapters/sqlite/holding.ts writes them).
  db.prepare(`INSERT INTO holding_tickets (id, company_id, user_id, scope_id, repo_id, folder_path, cause, state, created_at, updated_at, expires_at, by_user)
    VALUES ('holding-ticket-other-1', ?, ?, ?, NULL, '機密', 'readers', 'open', ?, ?, '2999-01-01T00:00:00.000Z', ?)`).run(other, otherMember, otherPf.scopeId, expires, expires, USER.outsider)
  db.prepare(`INSERT INTO holding_items (id, company_id, ticket_id, user_id, device_key, scope_id, folder_path, state, total_bytes, created_at, updated_at)
    VALUES ('holding-item-other-1', ?, 'holding-ticket-other-1', ?, 'device-other-1', ?, '機密', 'receiving', 1, ?, ?)`).run(other, otherMember, otherPf.scopeId, expires, expires)
  db.prepare(`INSERT INTO holding_files (company_id, item_id, idx, path, kind, size, sha256) VALUES (?, 'holding-item-other-1', 0, 'a.md', 'changed', 1, ?)`)
    .run(other, 'a'.repeat(64))
  // A received (waiting) item of each company's private folder, for the review's rows.
  for (const [company, scopeId, suffix, owner] of [[other, otherPf.scopeId, 'other-2', otherMember], [co, pf.scopeId, 'here-1', USER.member]] as const) {
    db.prepare(`INSERT INTO holding_tickets (id, company_id, user_id, scope_id, repo_id, folder_path, cause, state, created_at, updated_at, expires_at, by_user)
      VALUES (?, ?, ?, ?, NULL, '機密', 'readers', 'expired', ?, ?, '2999-01-01T00:00:00.000Z', ?)`).run(`holding-ticket-${suffix}`, company, owner, scopeId, expires, expires, owner)
    db.prepare(`INSERT INTO holding_items (id, company_id, ticket_id, user_id, device_key, scope_id, folder_path, state, total_bytes, created_at, updated_at, finished_at)
      VALUES (?, ?, ?, ?, 'device-1', ?, '機密', 'waiting', 1, ?, ?, ?)`).run(`holding-item-${suffix}`, company, `holding-ticket-${suffix}`, owner, scopeId, expires, expires, expires)
    db.prepare(`INSERT INTO holding_files (company_id, item_id, idx, path, kind, size, sha256, stored) VALUES (?, ?, 0, 'a.md', 'changed', 1, ?, 1)`)
      .run(company, `holding-item-${suffix}`, 'b'.repeat(64))
  }
  // A webhook endpoint of the other company, on (rows as adapters/sqlite/webhooks.ts writes them; the sealed secret is a placeholder).
  db.prepare(`INSERT INTO webhook_endpoints (id, company_id, plugin_id, connection_id, secret_sealed, secret_set_at, secret_set_by, enabled, created_at, created_by, updated_at, updated_by)
    VALUES ('wh_otherCompanyEndpoint00000000000000000000001', ?, 'other-portal', 'conn-other-1', '{}', ?, ?, 1, ?, ?, ?, ?)`).run(other, expires, otherMember, expires, otherMember, expires, otherMember)
  // An outside work of the other company's member (rows as adapters/sqlite/outside-works.ts writes them).
  db.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state, attempt, created_at, created_by, updated_at)
    VALUES ('outside-work-other-1', ?, 'other-sales', 'reply', 'T-1', ?, 'conn-other-1', 'needs_person', 0, ?, ?, ?)`).run(other, otherMember, expires, otherMember, expires)
  // A pending request to publish a Skill on the other company's shelf (rows as adapters/sqlite/skill-shelf.ts writes them).
  db.prepare(`INSERT INTO shelf_requests (id, company_id, department_id, name, requested_by, requested_at, version, files, file_count, total_bytes, autorun, state)
    VALUES ('shelf-request-other-1', ?, NULL, 'other-request', ?, ?, ?, '[]', 0, 0, 0, 'pending')`).run(other, otherMember, expires, 'a'.repeat(64))

  return {
    co, sales, accounting,
    privateScope: pf.scopeId, hiddenScope: hiddenPf.scopeId, companyScope, holdingItem: 'holding-item-here-1',
    salesScope: salesRules.scope, salesRule: salesRules.rule, salesEveryoneRule: salesRules.everyone,
    accountingScope: accountingRules.scope, accountingRule: accountingRules.rule, accountingEveryoneRule: accountingRules.everyone,
    key: (db.prepare('SELECT id FROM broker_keys WHERE company_id = ?').get(co) as { id: string }).id,
    memberToken: token.tokenId,
    invitationToken: inv.token,
    other: {
      co: other,
      department: otherDept,
      scope: otherRule.scope.id,
      rule: (otherRule.rules as Array<{ id: string; subjectId: string | null }>).find(x => x.subjectId === otherMember)!.id,
      privateScope: otherPf.scopeId,
      privateName: '機密',
      member: otherMember,
      stop: (otherStop.active as Array<{ id: string }>)[0].id,
      key: (db.prepare('SELECT id FROM broker_keys WHERE company_id = ?').get(other) as { id: string }).id,
      relayService: 'crm',
      token: otherToken.tokenId,
      invitation: otherInv.id,
      record: 'deal-other001',
      recordToken: 'rt-other-1',
      plugin: 'other-sales',
      operation: 'op-other-1',
      googleGrant: otherMember,
      sharedDrive: '0AotherDrive0000001',
      approval: 'approval-other001',
      okWaiver: 'okw_other0001',
      outboundMail: 'outbound_message-other00000001',
      absence: 'absence-other-1',
      group: 'group-other-1',
      aiRun: 'run-other-1',
      runQuestion: 'question-other-1',
      workStory: 'work_story-other0001',
      shelfItem: 'shelf-other-1',
      shelfRequest: 'shelf-request-other-1',
      job: OTHER_JOB,
      pickTicket: 'pick-ticket-other-1',
      driveConfirmation: 'drive-confirm-other-1',
      trustedFolder: 'folderOtherTrusted01',
      viewPick: 'fakeVideoOther000001',
      browserPlan: OTHER_PLAN,
      browserExecution: OTHER_EXECUTION,
      holdingTicket: 'holding-ticket-other-1',
      holdingItem: 'holding-item-other-1',
      holdingWaiting: 'holding-item-other-2',
      browserLinePlan: OTHER_LINE_PLAN,
      browserLineExecution: OTHER_LINE_EXECUTION,
      browserFrameRun: OTHER_FRAME_RUN,
      browserRequest: OTHER_REQUEST,
      browserDevice: OTHER_DEVICE,
      browserRecording: OTHER_RECORDING,
      browserReadSend: 'brs_other',
      browserSkillDraft: OTHER_DRAFT,
      browserSkillRequest: OTHER_SKILL_REQUEST,
      browserAccessRequest: OTHER_ACCESS_REQUEST,
      browserRun: OTHER_RUN,
      reminder: OTHER_REMINDER, siteWatch: 'watch-other-1',
      webhookEndpoint: 'wh_otherCompanyEndpoint00000000000000000000001',
      outsideWork: 'outside-work-other-1',
    },
  }
}

/** Every row of the other company, table by table (tables with company_id), plus its private folder's repository. */
async function otherCompanyState(w: World): Promise<unknown> {
  const { db } = await import('../../src/db')
  const { existsSync } = await import('fs')
  const { privateRepoPath } = await import('../../src/lib/private-folders')
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>)
    .map(t => t.name)
    .filter(t => (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).some(c => c.name === 'company_id'))
  const rows = Object.fromEntries(tables.map(t => [t, db.prepare(`SELECT * FROM ${t} WHERE company_id = ? ORDER BY rowid`).all(w.other.co)]))
  const folder = (db.prepare('SELECT repo_id FROM scopes WHERE id = ?').get(w.other.privateScope) as { repo_id: string | null } | undefined)?.repo_id
  return { rows, repo: folder ? existsSync(privateRepoPath(w.other.co, folder)) : 'gone' }
}

async function answer(method: string, req: Req, hide: string): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = headersFor('owner')
  const init: RequestInit = { method, headers }
  if (req.body !== undefined) {
    init.body = JSON.stringify(req.body)
    headers['Content-Type'] = 'application/json'
  }
  const res: Response = await app.request(`http://acb.test${req.path}${req.query ? `?${req.query}` : ''}`, init)
  const body = (await res.text()).split(hide).join('<id>')
  return { status: res.status, body }
}

beforeAll(async () => {
  const { buildManualSite } = await import('../../src/lib/manual-build')
  buildManualSite(join(__dirname, '../../../manual'), manualSite, join(__dirname, '../../shared/design-tokens'), 'manual')
  buildManualSite(join(__dirname, '../../../manual-admin'), manualAdminSite, join(__dirname, '../../shared/design-tokens'), 'manual-admin')
  kekDir = makeTempDir('acb-matrix-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'))
  chmodSync(join(kekDir, 'kek'), 0o600)
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  app = (await import('../../src/app')).app
  world = await seed()
})

afterAll(() => {
  rmSync(kekDir, { recursive: true, force: true })
  rmSync(shelfDir, { recursive: true, force: true })
  rmSync(join(manualSite, '..'), { recursive: true, force: true })
  delete process.env.MANUAL_DIR
  delete process.env.MANUAL_ADMIN_DIR
  delete process.env.BROKER_KEK_FILE
})

describe('permission matrix', () => {
  it('has a row for every route of the application', () => {
    const routes = new Set<string>()
    for (const route of app.routes as Array<{ method: string; path: string }>) {
      if (route.method !== 'ALL') routes.add(`${route.method} ${route.path}`)
    }
    expect(routes.size).toBeGreaterThan(90)
    const inMatrix = new Set(MATRIX.map(row => row.route))
    expect([...routes].filter(k => !inMatrix.has(k)), 'routes missing from the permission matrix').toEqual([])
    expect([...inMatrix].filter(k => !routes.has(k)), 'matrix rows for routes that no longer exist').toEqual([])
  })

  it('every route that takes an object id has a cross-company row (or a reason it names none)', () => {
    const withIds = new Set<string>()
    for (const route of app.routes as Array<{ method: string; path: string }>) {
      if (route.method !== 'ALL' && objectParams(route.path).length > 0) withIds.add(`${route.method} ${route.path}`)
    }
    const covered = new Set([...CROSS.filter(row => !row.inBody).map(row => row.route), ...Object.keys(NOT_OBJECT_IDS)])
    expect([...withIds].filter(k => !covered.has(k)), 'routes with an object id but no cross-company row').toEqual([])
    expect([...covered].filter(k => !withIds.has(k)), 'cross-company rows for routes that no longer take an id').toEqual([])
  })

  it('another company\'s object in this company\'s URL is answered like one that does not exist, and stays unchanged', async () => {
    const before = await otherCompanyState(world)
    const wrong: string[] = []
    for (const row of CROSS) {
      const method = row.route.split(' ')[0]
      const id = row.other(world)
      expect(id, `${row.route}: the other company's object was not seeded`).toBeTruthy()
      const missing = row.missing ?? NO_SUCH_ID
      const theirs = await answer(method, row.req(world, id), id)
      const none = await answer(method, row.req(world, missing), missing)
      if (theirs.status !== none.status || theirs.body !== none.body) {
        wrong.push(`${row.route}: another company's object → ${theirs.status} ${theirs.body}; a missing one → ${none.status} ${none.body}`)
      }
    }
    expect(wrong, `Cross-company answers differ from not-found:\n${wrong.join('\n')}`).toEqual([])
    expect(await otherCompanyState(world), 'the other company changed').toEqual(before)
  })

  it('a department manager who does not read a private folder of their department never gets its name or id from any GET route', async () => {
    // Inventory: every GET route of the application is in MATRIX (the first test), so a new list, count,
    // search or history route is swept here the day it is added (owner decision 2026-12-13).
    const leaks: string[] = []
    let swept = 0
    for (const row of MATRIX) {
      if (!row.route.startsWith('GET ')) continue
      const req = row.req(world)
      if (req.path.includes(world.hiddenScope)) continue // the rows that name it: 404 above
      const body = await bodyAs('manager', 'GET', req)
      swept++
      if (body.includes('人事面談') || body.includes(world.hiddenScope)) leaks.push(`${row.route}${row.why ? ` (${row.why})` : ''}: ${body.slice(0, 300)}`)
    }
    expect(swept).toBeGreaterThan(50)
    expect(leaks, `A manager learned of a private folder they do not read:\n${leaks.join('\n')}`).toEqual([])
    // The owner does see it (the sweep would pass vacuously otherwise).
    expect(await bodyAs('owner', 'GET', { path: `${C(world)}/private-folders` })).toContain('人事面談')
  })

  it('each caller gets the expected status on every route', async () => {
    const wrong: string[] = []
    for (const row of MATRIX) {
      const method = row.route.split(' ')[0]
      const req = row.req(world)
      process.env.OPERATOR_USER_IDS = (row.operators ?? []).map(role => USER[role]).join(',')
      for (const [i, role] of ROLES.entries()) {
        const status = await send(role, method, req)
        if (status !== row.expect[i]) {
          wrong.push(`${row.route}${row.why ? ` (${row.why})` : ''} as ${role}: ${status}, expected ${row.expect[i]}`)
        }
      }
      delete process.env.OPERATOR_USER_IDS
    }
    expect(wrong, `Callers got a different answer than the matrix says:\n${wrong.join('\n')}`).toEqual([])
  })
})
