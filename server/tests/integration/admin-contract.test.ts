/**
 * Integration Test: the admin console's hand-written API types
 * (admin/src/lib/api.ts) against what the server really answers.
 *
 * The admin declares ~37 of the server's response types by hand (since R2 it
 * imports the shared rules from shared/core, but not the API types); its own tests run against
 * hand-written fixtures (admin/tests/fixtures.ts) that follow those types.
 * Nothing tied either to the server. Here every endpoint the admin calls is
 * called on the real routes (real SQLite, a real bare repository) and its
 * `data` is checked against the admin's declared type with the TypeScript
 * compiler's view of it (tests/helpers/type-shape.ts):
 *
 * - errors: a field the admin reads is missing or has another type → fails;
 * - extra:  the server sends fields the admin type does not declare → logged
 *   (harmless, but shows where the admin's copy lags behind).
 *
 * Known mismatches (reported, not fixed here) are listed in KNOWN_MISMATCHES
 * and must keep occurring, so a fix asks for its entry to be removed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { putSampleHub } from '../helpers/plugin-packages'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { randomBytes } from 'crypto'
import { loadTypeShapes, type TypeShapes } from '../helpers/type-shape'
import { JOB_ACCEPT_HEADER, JOB_ACCEPT_SEPARATE } from '../../shared/core/jobs'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const currentUser = vi.hoisted(() => ({ id: 'ac-owner' as string | null }))

vi.mock('../../src/lib/auth', () => ({
  getUserFromRequest: vi.fn().mockImplementation(async () =>
    currentUser.id
      ? { id: currentUser.id, email: `${currentUser.id}@example.com`, name: currentUser.id, image: null, emailVerified: true }
      : null),
  getUsersByIds: vi.fn().mockImplementation((ids: string[]) =>
    new Map(ids.map(id => [id, { email: `${id}@example.com`, name: `Name ${id}` }]))),
  auth: {
    handler: vi.fn().mockResolvedValue(new Response('', { status: 200 })),
    api: { getSession: vi.fn().mockResolvedValue(null) },
  },
}))

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

process.env.GIT_AUTHOR_NAME = 'test'
process.env.GIT_AUTHOR_EMAIL = 'test@example.com'
process.env.GIT_COMMITTER_NAME = 'test'
process.env.GIT_COMMITTER_EMAIL = 'test@example.com'

const ADMIN_API = resolve(__dirname, '../../../admin/src/lib/api.ts')

/** Response `data` type per admin call, written as admin/src/lib/api.ts declares it. */
const TYPES: Record<string, string> = {
  User: 'User',
  Companies: 'Company[]',
  Company: 'Company',
  Members: 'Member[]',
  MemberRole: '{ userId: string; companyId: string; role: Role }',
  Capabilities: 'Capabilities',
  Overview: 'Overview',
  AdminHome: 'AdminHome',
  HoldingList: 'HoldingReviewList',
  ClientActivity: 'ClientActivity[]',
  Permissions: '{ scopes: PermissionScope[]; orphanedScopes?: OrphanedScope[] }',
  ScopeRulesResult: 'ScopeRulesResult',
  ResetScope: '{ removed: number }',
  MoveScope: '{ moved: number; toPath: string; scopeId: string | null }',
  Effective: 'EffectiveAccess',
  Folders: '{ path: string; folders: RepoFolder[] }',
  PrivateFolders: 'PrivateFolderSummary[]',
  PrivateFolder: 'PrivateFolderDetail',
  PushRejections: 'PushRejectionPage',
  AgentEvents: 'AgentEventPage',
  AgentEventSummary: 'AgentEventSummary',
  AgentEventSettings: 'AgentEventSettings',
  AgentEventRetentionPreview: 'AgentEventRetentionPreview',
  AgentEventViewers: 'AgentEventViewers',
  AgentSandbox: 'AgentSandboxView',
  AgentBrowser: 'AgentBrowserView',
  BrowserPcs: 'BrowserDevicesList',
  BrowserPc: 'BrowserDeviceView',
  BrowserPeople: 'BrowserSiteGrantsView',
  BrowserRecordings: 'BrowserRecordingsList',
  BrowserRuns: 'BrowserRunsList',
  BrowserRecording: 'BrowserRecordingDetail',
  BrowserRecordingDeleted: '{ deleted: true }',
  BrowserSkills: 'BrowserSkillsView',
  BrowserSkill: 'BrowserSkillView',
  BrowserSkillRevoked: '{ revoked: true }',
  AgentStops: 'AgentStopView',
  SecondOpinion: 'SecondOpinionView',
  MailVisibility: 'MailVisibilityView',
  SecurityAlerts: 'SecurityAlertsView',
  SecurityAlertSettings: 'SecurityAlertSettings',
  InsightCounts: 'InsightCountsAnswer',
  RecordSettings: 'RecordSettings',
  Features: 'FeaturesView',
  RecordSwitchDefaults: 'RecordSwitchDefaults',
  RecordUse: 'RecordUseView',
  RequiredWork: 'RequiredWorkView',
  DepartmentMemberships: 'DepartmentMembershipsView',
  DepartmentBelonging: 'DepartmentBelonging',
  SandboxImpact: 'SandboxImpact',
  Broker: 'BrokerView',
  Google: 'GoogleAdminView',
  GoogleRelay: 'GoogleRelayAdminView',
  Slack: 'SlackAdminView',
  CoreConnectors: 'CoreConnectorsView',
  MinutesFolder: 'MinutesFolderSetting',
  Plugins: '{ plugins: PluginListItem[] }',
  Plugin: 'PluginDetail',
  PluginRoles: 'PluginRolesView',
  Invitations: 'Invitation[]',
  CreatedInvitation: 'CreatedInvitation',
  InvitationValidate: 'InvitationPreview',
  InvitationAccept: '{ companyId: string; companyName: string; role: Role }',
  Departments: 'Department[]',
  Department: 'Department',
  DepartmentStats: '{ files: number; folders: number; exists: boolean }',
  Managers: '{ managers: DepartmentManager[] }',
  SkillEditors: 'SkillEditors',
  Groups: 'MemberGroupsView',
  Group: 'MemberGroup',
  GroupDeleted: '{ deleted: true }',
  ShelfList: 'ShelfListView',
  ShelfVersions: 'ShelfVersionsView',
  ShelfPublishResult: 'ShelfPublishResult',
  ShelfRemoved: '{ removed: true }',
  ShelfRequests: 'ShelfRequestsView',
  ShelfRequestContent: 'ShelfRequestContent',
  ShelfRequestDecided: 'ShelfRequestDecided',
  DepartmentMembers: 'DepartmentMembersView',
  TaskSettings: 'TaskSettingsView',
  InboxSettings: 'InboxSettingsView',
  Absences: 'MemberAbsencesView',
  AbsenceCreated: 'AbsenceCreated',
  AbsenceRemoved: '{ removed: true }',
  Success: '{ success: boolean }',
  DepartmentDelete: '{ success: boolean; deletedFiles?: number; deletedFolders?: number }',
  DepartmentSync: '{ success: boolean; added: number; removed: number }',
  MakePublic: '{ path: string; commit: string }',
  PrivateFolderDelete: 'DeletePrivateFolderResult',
  OutdatedClientsBody: '{ error: string; code: "OUTDATED_CLIENTS"; members: OutdatedMember[]; canForce: boolean }',
  Jobs: 'JobList',
  Job: 'JobView',
  JobUpdated: 'JobView & { changed: boolean }',
  JobOccurrences: '{ occurrences: JobOccurrenceView[] }',
  JobsStop: '{ stopped: boolean }',
  JobRetry: 'JobRetryResult',
  WebhookEndpoints: 'WebhookEndpointsAnswer',
  OutsideRoutes: '{ routes: OutsideWorkRouteView[] }',
  OutsideWorks: 'OutsideWorksPage',
  OutsideCounts: 'OutsideWorkCountsView',
}

/** Known, reported differences: `<call>: <field path>` of a ShapeReport error. */
// None: the last one (invitation-create-partial) was fixed by typing the
// POST …/invitations answer as CreatedInvitation.
const KNOWN_MISMATCHES: Array<{ id: string; describe: string; error: RegExp }> = []

const CO = 'acco'
/** A mapping for the sample-hub fixture: one field written automatically. */
const CONTRACT_MAPPING = `
deal:
  visible_to_folder: 営業部
  fields:
    title:     { from: dealname, write: false }
    next_step: { from: hs_next_step, write: true }
    amount:    { from: amount, write: true }
policy:
  next_step: auto
`
const base = `/api/companies/${CO}`
const USERS = { owner: 'ac-owner', admin: 'ac-admin', member: 'ac-member', newbie: 'ac-newbie' } as const
/** A server-operation job (placement e) for the admin's calls (jobs.md). */
const CONTRACT_JOB = {
  schema: 1, name: '契約の定期', actingUser: USERS.admin,
  trigger: { every: 'week', weekday: 'mon', at: '09:00', businessDaysBefore: 0 },
  check: { kind: 'none' },
  run: { kind: 'operation', operation: 'create_task', title: '週の報告を書く', dueBusinessDays: 1 },
  placement: 'e',
  missed: { policy: 'latest_only', expiresAfterMinutes: 720 },
  grant: { tools: [], creates: ['task'], routes: [], reads: { paths: [], calls: [] }, writes: { area: 'none' }, outbound: 'none', limits: { minutes: 5, runsPerDay: 1 } },
}

let shapes: TypeShapes
let workDir: string
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let app: any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any

const errorsSeen: Array<{ call: string; error: string }> = []
const extrasSeen = new Map<string, string[]>()
const knownSeen = new Set<string>()

async function call(user: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; json: Loose }> {
  currentUser.id = user
  const init: RequestInit = { method, headers: {} }
  // The console's 受け取る says it is a press of its own, as `jobsApi.accept` does (jobs.md "Approving is not accepting").
  if (/\/me\/jobs\/[^/]+\/accept$/.test(path)) (init.headers as Record<string, string>)[JOB_ACCEPT_HEADER] = JOB_ACCEPT_SEPARATE
  if (body !== undefined) {
    init.body = JSON.stringify(body)
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
  }
  const res = await app.request(path, init)
  const text = await res.text()
  let json: Loose = null
  try { json = JSON.parse(text) } catch { /* empty */ }
  return { status: res.status, json }
}

/** Call as `user`, expect a 2xx envelope, and check `data` against the admin's type. */
async function expectShape(name: keyof typeof TYPES, user: string, method: string, path: string, body?: unknown, envelope = true): Promise<Loose> {
  const r = await call(user, method, path, body)
  expect(r.status, `${method} ${path}: ${JSON.stringify(r.json)}`).toBeLessThan(300)
  const data = envelope ? r.json?.data : r.json
  record(`${method} ${path.replace(base, '…')} → ${TYPES[name]}`, shapes.check(name, data))
  return data
}

function record(callName: string, report: { errors: string[]; extra: string[] }) {
  for (const error of report.errors) {
    const known = KNOWN_MISMATCHES.find(k => k.error.test(`${callName}: ${error}`))
    if (known) knownSeen.add(known.id)
    else errorsSeen.push({ call: callName, error })
  }
  if (report.extra.length > 0) extrasSeen.set(callName, report.extra)
}

const git = (args: string[], cwd?: string) => execFileSync('git', args, { stdio: 'pipe', ...(cwd ? { cwd } : {}) }).toString()

beforeAll(async () => {
  // The key broker on, with a throwaway KEK outside DATA_DIR (before the composition root loads).
  const kekDir = makeTempDir('acb-admin-contract-kek-')
  writeFileSync(join(kekDir, 'kek'), randomBytes(32).toString('base64'), { mode: 0o600 })
  process.env.BROKER_KEK_FILE = join(kekDir, 'kek')
  // The plugin shelf (「つなぎ先」): one HubSpot-shaped package, also before the composition root loads.
  const shelfDir = makeTempDir('acb-admin-contract-shelf-')
  putSampleHub(shelfDir)
  process.env.PLUGINS_DIR = shelfDir
  shapes = loadTypeShapes(
    `import type * as A from ${JSON.stringify(ADMIN_API.replace(/\.ts$/, ''))}\n`
    + `type Role = A.Role\n`
    + Object.entries(TYPES).map(([name, t]) => `export type T_${name} = ${t.replace(/\b([A-Z][A-Za-z]+)\b(?!["'])/g, (m) => (m === 'OUTDATED_CLIENTS' ? m : `A.${m}`))}`).join('\n'),
  )
  workDir = makeTempDir('acb-admin-contract-')
  const Database = (await import('better-sqlite3')).default
  const dbModule = await import('../../src/db')
  dbModule.initDatabase()
  const db = dbModule.db
  const now = new Date().toISOString()
  db.prepare('INSERT INTO companies (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(CO, '契約テスト', 'admin-contract', USERS.owner, now, now)
  const authDb = new Database(join(process.env.DATA_DIR!, 'auth.sqlite'))
  for (const [role, id] of Object.entries(USERS)) {
    authDb.prepare('INSERT INTO user (id, email, name) VALUES (?, ?, ?)').run(id, `${id}@example.com`, id)
    if (role === 'newbie') continue
    db.prepare('INSERT INTO memberships (id, user_id, company_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(`m-${id}`, id, CO, role, now, now)
  }
  authDb.close()
  const { ensureCompanyScope } = await import('../../src/adapters/sqlite/permission-store')
  ensureCompanyScope(db, CO)

  // Company repository with two departments' folders.
  const { configureBareRepo } = await import('../../src/routes/git')
  const bare = join(process.env.REPOS_DIR!, `${CO}.git`)
  git(['init', '-q', '--bare', '--initial-branch=main', bare])
  configureBareRepo(bare)
  const seed = join(workDir, 'seed')
  git(['init', '-q', '--initial-branch=main', seed])
  for (const [rel, content] of [['営業部/契約書/a.md', 'a\n'], ['development/README.md', 'dev\n'], ['人事/README.md', 'hr\n']]) {
    mkdirSync(dirname(join(seed, rel)), { recursive: true })
    writeFileSync(join(seed, rel), content)
  }
  git(['add', '-A'], seed)
  git(['commit', '-q', '--no-verify', '-m', 'seed'], seed)
  git(['push', '-q', bare, 'HEAD:main'], seed)
  db.prepare('UPDATE companies SET repo_path = ? WHERE id = ?').run(bare, CO)

  const { Hono } = await import('hono')
  const { meRoute } = await import('../../src/routes/me')
  const { companiesRoute } = await import('../../src/routes/companies')
  const { departmentsRoute } = await import('../../src/routes/departments')
  const { permissionsRoute } = await import('../../src/routes/permissions')
  const { permissionRulesRoute } = await import('../../src/routes/permission-rules')
  const { skillEditorsRoute } = await import('../../src/routes/skill-editors')
  const { groupsRoute } = await import('../../src/routes/groups')
  const { privateFoldersRoute } = await import('../../src/routes/private-folders')
  const { invitationsRoute } = await import('../../src/routes/invitations')
  const { agentEventsRoute } = await import('../../src/routes/agent-events')
  const { agentSandboxRoute } = await import('../../src/routes/agent-sandbox')
  const { agentBrowserRoute } = await import('../../src/routes/agent-browser')
  const { secondOpinionRoute } = await import('../../src/routes/second-opinion')
  const { mailVisibilityRoute } = await import('../../src/routes/mail-visibility')
  const { taskSettingsRoute } = await import('../../src/routes/task-settings')
  const { inboxRoute } = await import('../../src/routes/inbox')
  const { agentStopsRoute } = await import('../../src/routes/agent-stops')
  const { keyBrokerRoute } = await import('../../src/routes/key-broker')
  const { pluginsRoute } = await import('../../src/routes/plugins')
  const { googleRoute } = await import('../../src/routes/google')
  const { coreConnectorsRoute } = await import('../../src/routes/core-connectors')
  await (await import('../../src/composition')).services.pluginShelf.load()
  // The same mounts as src/app.ts.
  app = new Hono()
  app.route('/api/me', meRoute)
  app.route('/api/companies', companiesRoute)
  app.route('/api/companies/:companyId/departments', departmentsRoute)
  app.route('/api/companies/:companyId', permissionsRoute)
  app.route('/api/companies/:companyId', permissionRulesRoute)
  app.route('/api/companies/:companyId', skillEditorsRoute)
  app.route('/api/companies/:companyId', groupsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/skill-shelf')).skillShelfRoute)
  app.route('/api/companies/:companyId', privateFoldersRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/holding-review')).holdingReviewRoute)
  app.route('/api/companies/:companyId', agentEventsRoute)
  app.route('/api/companies/:companyId', agentSandboxRoute)
  app.route('/api/companies/:companyId', agentBrowserRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-devices')).browserDevicesRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-recordings')).browserRecordingsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-runs')).browserRunsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-skills')).browserSkillsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/browser-lines')).browserLinesRoute)
  app.route('/api/companies/:companyId', secondOpinionRoute)
  app.route('/api/companies/:companyId', mailVisibilityRoute)
  app.route('/api/companies/:companyId', taskSettingsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/admin-home')).adminHomeRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/security-alerts')).securityAlertsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/insights')).insightsRoute)
  app.route('/api/companies/:companyId', inboxRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/absences')).absencesRoute)
  app.route('/api/companies/:companyId', agentStopsRoute)
  app.route('/api/companies/:companyId', keyBrokerRoute)
  app.route('/api/companies/:companyId', pluginsRoute)
  app.route('/api/companies/:companyId', googleRoute)
  app.route('/api/companies/:companyId', coreConnectorsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/webhooks')).webhookEndpointsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/outside-works')).outsideWorksRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/slack-connection')).slackRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/minutes')).minutesRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/records')).recordsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/jobs')).jobsRoute)
  app.route('/api/companies/:companyId', (await import('../../src/routes/job-proposals')).jobProposalsRoute)
  app.route('/api', invitationsRoute)

  // A push rejection for the overview / history.
  db.prepare(`INSERT INTO push_rejections (id, company_id, user_id, marker, paths, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run('rej-1', CO, USERS.member, 'PROTECTED_CONFIG', JSON.stringify(['.mcp.json']), now)
})

afterAll(() => {
  if (workDir) rmSync(workDir, { recursive: true, force: true })
})

describe('admin API types (admin/src/lib/api.ts) match the server', () => {
  it('auth / companies / members', async () => {
    await expectShape('User', USERS.owner, 'GET', '/api/me')
    await expectShape('Companies', USERS.owner, 'GET', '/api/companies')
    await expectShape('Company', USERS.owner, 'GET', base)
    await expectShape('Company', USERS.owner, 'PATCH', base, { name: '契約テスト株式会社' })
    await expectShape('Members', USERS.owner, 'GET', `${base}/members`)
    await expectShape('MemberRole', USERS.owner, 'PUT', `${base}/members/${USERS.member}/role`, { role: 'member' })
    await expectShape('ClientActivity', USERS.owner, 'GET', `${base}/client-activity`)
  })

  it('capabilities / overview / push rejections', async () => {
    await expectShape('Capabilities', USERS.member, 'GET', `${base}/me/capabilities`)
    await expectShape('Overview', USERS.owner, 'GET', `${base}/overview`)
    await expectShape('AdminHome', USERS.owner, 'GET', `${base}/home`)
    await expectShape('AdminHome', USERS.owner, 'PUT', `${base}/home/holidays-checked`, { checked: true })
    // 「預かり」 (A1): the list (its items' shape is the shared contract the admin re-exports).
    await expectShape('HoldingList', USERS.owner, 'GET', `${base}/holding`)
    await expectShape('PushRejections', USERS.owner, 'GET', `${base}/push-rejections?limit=10`)
  })

  it('departments and their managers', async () => {
    const created = await expectShape('Department', USERS.owner, 'POST', `${base}/departments`, { name: '経理部', folder: '経理部', icon: 'Calculator', color: '#3b82f6' })
    await expectShape('Departments', USERS.owner, 'GET', `${base}/departments?flat=true`)
    await expectShape('Department', USERS.owner, 'PUT', `${base}/departments/${created.id}`, { description: '説明' })
    await expectShape('DepartmentStats', USERS.owner, 'GET', `${base}/departments/${created.id}/stats`)
    await expectShape('Managers', USERS.owner, 'PUT', `${base}/departments/${created.id}/managers`, { userIds: [USERS.member] })
    await expectShape('Managers', USERS.owner, 'GET', `${base}/departments/${created.id}/managers`)
    await expectShape('SkillEditors', USERS.owner, 'PUT', `${base}/skill-editors`, { departmentId: created.id, userIds: [USERS.member] })
    await expectShape('SkillEditors', USERS.owner, 'GET', `${base}/skill-editors`)
    await expectShape('SkillEditors', USERS.owner, 'PUT', `${base}/skill-editors/everyone`, { everyone: false })
    // 見える人のまとまり (server.md "Groups").
    const group = await expectShape('Group', USERS.owner, 'POST', `${base}/groups`, { name: '採用チーム', userIds: [USERS.member] })
    await expectShape('Groups', USERS.owner, 'GET', `${base}/groups`)
    await expectShape('Group', USERS.owner, 'PATCH', `${base}/groups/${group.id}`, { name: '採用の人' })
    await expectShape('Group', USERS.owner, 'PUT', `${base}/groups/${group.id}/members`, { userIds: [] })
    await expectShape('GroupDeleted', USERS.owner, 'DELETE', `${base}/groups/${group.id}`)

    await expectShape('DepartmentMembers', USERS.owner, 'PUT', `${base}/departments/${created.id}/members`, { userIds: [USERS.member] })
    await expectShape('DepartmentMembers', USERS.member, 'GET', `${base}/departments/${created.id}/members`)
    await expectShape('Success', USERS.owner, 'POST', `${base}/departments/reorder`, { items: [{ id: created.id, sortOrder: 0 }] }, false)
    await expectShape('DepartmentSync', USERS.owner, 'POST', `${base}/departments/sync`, undefined, false)
    await expectShape('DepartmentDelete', USERS.owner, 'DELETE', `${base}/departments/${created.id}`, undefined, false)
  })

  it('不在・代わりの人 (absences)', async () => {
    const today = (await expectShape('Absences', USERS.owner, 'GET', `${base}/absences?userId=${USERS.member}`)).today as string
    const created = await expectShape('AbsenceCreated', USERS.owner, 'POST', `${base}/absences`, { userId: USERS.member, from: today, until: today, delegateId: USERS.admin })
    await expectShape('Absences', USERS.member, 'GET', `${base}/absences?userId=${USERS.member}`)
    await expectShape('AbsenceRemoved', USERS.owner, 'DELETE', `${base}/absences/${created.absence.id}`)
  })

  it('permissions: read, edit, effective access, folders, the outdated-apps refusal', async () => {
    const set = await expectShape('ScopeRulesResult', USERS.owner, 'POST', `${base}/permissions/rules`,
      { path: '営業部', subjectType: 'user', subjectId: USERS.member, canWrite: true })
    const ruleId = set.rules.find((r: Loose) => r.subjectType === 'user').id
    await expectShape('ScopeRulesResult', USERS.owner, 'PATCH', `${base}/permissions/rules/${ruleId}`, { canWrite: true })
    // Taking writing away from members whose app version is unknown: 409 with details.
    const refused = await call(USERS.owner, 'PUT', `${base}/permissions/scopes/by-path`,
      { path: '営業部/契約書', rules: [{ subjectType: 'everyone', subjectId: null, canWrite: false }] })
    expect(refused.status).toBe(409)
    record('PUT …/permissions/scopes/by-path (409) → OutdatedClients body', shapes.check('OutdatedClientsBody', refused.json))
    const replaced = await expectShape('ScopeRulesResult', USERS.owner, 'PUT', `${base}/permissions/scopes/by-path`,
      { path: '営業部/契約書', rules: [{ subjectType: 'everyone', subjectId: null, canWrite: false }], force: true })
    await expectShape('Permissions', USERS.owner, 'GET', `${base}/permissions`)
    await expectShape('Effective', USERS.owner, 'GET', `${base}/permissions/effective?path=${encodeURIComponent('営業部/契約書')}`)
    await expectShape('Folders', USERS.owner, 'GET', `${base}/permissions/folders?path=`)
    await expectShape('MoveScope', USERS.owner, 'POST', `${base}/permissions/scopes/${replaced.scope.id}/move`, { toPath: 'development', force: true })
    await expectShape('ScopeRulesResult', USERS.owner, 'DELETE', `${base}/permissions/rules/${ruleId}`)
    const permissions = await call(USERS.owner, 'GET', `${base}/permissions`)
    const moved = permissions.json.data.scopes.find((s: Loose) => s.path === 'development')
    await expectShape('ResetScope', USERS.owner, 'DELETE', `${base}/permissions/scopes/${moved.id}/rules?force=true`)
  })

  it('private folders', async () => {
    const cv = await import('../../src/lib/client-version')
    cv.setPrivateFoldersClientCutoffForTests('20260101000000')
    const created = await expectShape('PrivateFolder', USERS.owner, 'POST', `${base}/private-folders`,
      { parentPath: '人事', name: '評価', viewers: [USERS.member], force: true })
    await expectShape('PrivateFolders', USERS.owner, 'GET', `${base}/private-folders`)
    await expectShape('PrivateFolder', USERS.owner, 'GET', `${base}/private-folders/${created.scopeId}`)
    await expectShape('PrivateFolder', USERS.owner, 'PUT', `${base}/private-folders/${created.scopeId}/members`, { viewers: [USERS.member, USERS.admin] })
    await expectShape('MakePublic', USERS.owner, 'POST', `${base}/private-folders/${created.scopeId}/make-public`, {})
    const second = await expectShape('PrivateFolder', USERS.owner, 'POST', `${base}/private-folders`, { parentPath: '人事', name: '給与', force: true })
    await expectShape('PrivateFolderDelete', USERS.owner, 'DELETE', `${base}/private-folders/${second.scopeId}?confirm=${encodeURIComponent('給与')}`)
  })

  it('the AI action log', async () => {
    // Events of every target kind, sent the way the app does.
    const at = new Date().toISOString()
    const targets = [
      { kind: 'file', path: '営業部/契約書/a.md' }, { kind: 'outside', sensitive: 'ssh' },
      { kind: 'files', files: [{ kind: 'file', path: '人事/README.md' }], more: 2 },
      { kind: 'command', programs: ['git push'], redirect: true }, { kind: 'web', host: 'example.com' },
      { kind: 'mcp', server: 'github', tool: 'create_issue' }, { kind: 'subagent', subagentType: 'Explore' }, { kind: 'none' },
    ]
    const events = targets.map((target, i) => ({
      version: 1, id: `ac-ev-${i}`, callId: `toolu_${i}`, at, durationMs: 5, conversationId: 'conv', turnId: 'turn', department: '営業部',
      agent: 'claude-code', model: 'm', tool: 'Read', category: 'read', target, decision: i % 2 ? 'auto-allowed' : 'guard-denied',
      ...(i % 2 ? { outcome: 'ok' } : { guardReason: 'read-only-folder' }),
    }))
    const sent = await call(USERS.member, 'POST', `${base}/agent-events`, { events })
    expect(sent.json?.data).toEqual({ accepted: targets.length, duplicates: 0, rejected: 0 })

    await expectShape('AgentEvents', USERS.owner, 'GET', `${base}/agent-events?limit=50`)
    await expectShape('AgentEventSummary', USERS.owner, 'GET', `${base}/agent-events/summary?tzOffsetMinutes=540`)
    await expectShape('AgentEventSettings', USERS.owner, 'GET', `${base}/agent-events/settings`)
    await expectShape('AgentEventSettings', USERS.owner, 'PUT', `${base}/agent-events/settings`, { retentionDays: 90, viewers: 'admins-and-managers' })
    await expectShape('AgentEventRetentionPreview', USERS.owner, 'GET', `${base}/agent-events/settings/retention-preview?days=30`)
    await expectShape('AgentEventViewers', USERS.owner, 'GET', `${base}/agent-events/viewers?mode=admins-and-managers`)
    await expectShape('SandboxImpact', USERS.owner, 'GET', `${base}/agent-events/sandbox`)
  })

  it('AI sandbox (「AI の囲い」)', async () => {
    await expectShape('TaskSettings', USERS.member, 'GET', `${base}/task-settings`)
    await expectShape('TaskSettings', USERS.owner, 'PUT', `${base}/task-settings`, {
      taskListDepartmentIds: null, reply: { rule: 'same-day', sameDayCutoff: '17:00' },
      autoRun: { enabled: false, dailyLimit: 30, stopAfterFailures: 3 }, companyHolidays: [{ date: '2026-12-29', name: '年末' }],
    })
    await expectShape('InboxSettings', USERS.member, 'GET', `${base}/inbox-settings`)
    await expectShape('InboxSettings', USERS.owner, 'PUT', `${base}/inbox-settings`, {
      multipleTo: 'unsure', ccOnly: 'nothing', memberReply: 'close', excludeInternal: true, internalDomains: ['group.example'], excludeBulk: true, sharedAddresses: [],
    })
    await expectShape('AgentSandbox', USERS.owner, 'GET', `${base}/agent-sandbox`)
    await expectShape('AgentSandbox', USERS.owner, 'PUT', `${base}/agent-sandbox`, { mode: 'observe', allowedDomains: ['api.github.com'], deniedReadPaths: ['~/x'], onUnavailable: 'record-only' })
    await expectShape('AgentSandbox', USERS.owner, 'PUT', `${base}/agent-sandbox/overrides/${USERS.member}`, { mode: 'enforce' })
  })

  it('「ブラウザ操作」', async () => {
    await expectShape('AgentBrowser', USERS.owner, 'GET', `${base}/agent-browser`)
    await expectShape('AgentBrowser', USERS.owner, 'PUT', `${base}/agent-browser`, {
      mode: 'on', sites: [{ host: 'crm.example.com', level: 'write', assetHosts: ['cdn.example.net'] }],
    })
    await expectShape('AgentBrowser', USERS.owner, 'PUT', `${base}/agent-browser/overrides/${USERS.member}`, { mode: 'off' })
    await expectShape('AgentBrowser', USERS.owner, 'PUT', `${base}/agent-browser/site-parts`, {
      host: 'crm.example.com', assetHosts: ['img.example.net'], scriptHosts: [], loginHelpers: [{ host: 'check.example.org', pathPrefix: '/c/', frame: true, post: false }],
    })
    await expectShape('AgentBrowser', USERS.owner, 'PUT', `${base}/agent-browser/sign-ins`, {
      host: 'crm.example.com', providers: [{ host: 'login.idp.example', pathPrefixes: ['/'] }],
    })
  })

  it('「ブラウザ操作に使う PC」 and 「使える人」', async () => {
    // A member registers a PC the way the app does (the PC's key only in its header), so the list has a row.
    currentUser.id = USERS.member
    const registered = await app.request(`${base}/browser-devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ACB-Browser-Device': `v1.${'A'.repeat(43)}` },
      body: JSON.stringify({ label: '契約の PC' }),
    })
    expect(registered.status).toBe(201)
    const deviceId = ((await registered.json()) as Loose).data.id as string
    const pcs = await expectShape('BrowserPcs', USERS.owner, 'GET', `${base}/browser-devices`)
    expect(pcs.items).toHaveLength(1)
    await expectShape('BrowserPc', USERS.admin, 'POST', `${base}/browser-devices/${deviceId}/enable`)
    await expectShape('BrowserPc', USERS.owner, 'POST', `${base}/browser-devices/${deviceId}/revoke`)
    // 「使える人」 per registered site (agent-browser.md "Who may use a site").
    currentUser.id = USERS.owner
    const saved = await app.request(`${base}/agent-browser`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'on', sites: [{ host: 'crm.example.com', level: 'write', assetHosts: [] }] }),
    })
    expect(saved.status).toBe(200)
    const people = await expectShape('BrowserPeople', USERS.owner, 'GET', `${base}/browser-site-grants`)
    expect(people.sites).toEqual([{ host: 'crm.example.com', level: 'write' }])
    const granted = await expectShape('BrowserPeople', USERS.admin, 'PUT', `${base}/browser-site-grants/${USERS.member}`, { host: 'crm.example.com', level: 'write' })
    expect(granted.grants).toHaveLength(1)
    await expectShape('BrowserPeople', USERS.owner, 'PUT', `${base}/browser-site-grants/${USERS.member}`, { host: 'crm.example.com', level: 'none' })
  })

  it('「ブラウザ操作の記録」', async () => {
    await expectShape('AgentBrowser', USERS.owner, 'PUT', `${base}/agent-browser`, { mode: 'on', sites: [{ host: 'shop.example.test', level: 'read', assetHosts: [] }] })
    // The owner sends one the way the app does: from a registered and enabled PC, its key in the header.
    const ownerPc = `v1.${'B'.repeat(42)}A`
    currentUser.id = USERS.owner
    const registered = await app.request(`${base}/browser-devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ACB-Browser-Device': ownerPc },
      body: JSON.stringify({ label: 'オーナーの PC' }),
    })
    expect(registered.status).toBe(201)
    // The owner's own PC is usable once registered; the admin's ［使えるようにする］ is checked on a member's PC.
    currentUser.id = USERS.member
    const memberPc = await app.request(`${base}/browser-devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ACB-Browser-Device': `v1.${'C'.repeat(42)}A` },
      body: JSON.stringify({ label: 'メンバーの PC' }),
    })
    expect(memberPc.status).toBe(201)
    await expectShape('BrowserPc', USERS.admin, 'POST', `${base}/browser-devices/${((await memberPc.json()) as Loose).data.id as string}/enable`)
    currentUser.id = USERS.owner
    const sent = await app.request(`${base}/browser-recordings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ACB-Browser-Device': ownerPc },
      body: JSON.stringify({ domain: 'shop.example.test', content: { format: 1, domain: 'shop.example.test', steps: [{ id: 1, kind: 'page', address: '/orders/{n}' }], hosts: [] } }),
    })
    expect(sent.status).toBe(201)
    const id = ((await sent.json()) as Loose).data.id as string
    const list = await expectShape('BrowserRecordings', USERS.admin, 'GET', `${base}/browser-recordings`)
    expect(list.items).toHaveLength(1)
    await expectShape('BrowserRecording', USERS.admin, 'GET', `${base}/browser-recordings/${id}`)
    await expectShape('BrowserRecordingDeleted', USERS.owner, 'DELETE', `${base}/browser-recordings/${id}`)
    currentUser.id = USERS.owner
    const started = await app.request(`${base}/browser-runs`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ACB-Browser-Device': ownerPc }, body: JSON.stringify({ host: 'shop.example.test' }),
    })
    expect(started.status).toBe(201)
    // A finish larger than any log: refused for its size, as a log that is not one (it would otherwise be taken: its steps are fine).
    const runId = ((await started.json()) as Loose).data.runId as string
    const large = await app.request(`${base}/browser-runs/${runId}/finish`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: `${JSON.stringify({ outcome: 'done', steps: [] })}${' '.repeat(600 * 1024)}`,
    })
    expect([large.status, ((await large.json()) as Loose).code]).toEqual([400, 'BROWSER_BAD_RUN'])
    expect((await expectShape('BrowserRuns', USERS.admin, 'GET', `${base}/browser-runs?host=shop.example.test`)).runs).toHaveLength(1)
  })

  it('「Skill の承認」 (a shelf Skill with a browser declaration)', async () => {
    const { db } = await import('../../src/db')
    db.prepare("UPDATE companies SET folder_kind = 'none' WHERE id = ?").run(CO)
    try {
      await expectShape('AgentBrowser', USERS.owner, 'PUT', `${base}/agent-browser`, { mode: 'on', sites: [{ host: 'shop.example.test', level: 'write', assetHosts: [] }] })
      const yaml = 'domain: shop.example.test\nwrites:\n  - { method: POST, path: /api/orders/register, max: 1 }\n'
      const files = [
        { path: 'SKILL.md', base64: Buffer.from('# copy\n').toString('base64') },
        { path: 'browser.yaml', base64: Buffer.from(yaml).toString('base64') },
      ]
      // A member on 「Skill を直せる人」 would wait for approval; the owner's own publish counts as approved, so the list
      // is read before the after-publish step may have run and both states are valid shapes.
      const published = await call(USERS.owner, 'POST', `${base}/skill-shelf`, { kind: 'skill', departmentId: null, name: 'browser-contract', files, expectedVersion: null })
      expect(published.status).toBe(201)
      const list = await expectShape('BrowserSkills', USERS.admin, 'GET', `${base}/browser-skill-approvals`)
      const item = (list.items as Loose[]).find(i => i.name === 'browser-contract') as Loose
      expect(item).toBeDefined()
      record('GET …/browser-skill-approvals → BrowserSkillView', shapes.check('BrowserSkill', item))
      await expectShape('BrowserSkill', USERS.owner, 'POST', `${base}/browser-skill-approvals`, { skill: 'browser-contract', declarationHash: item.declarationHash, files: item.files, mode: 'pre_approved' })
      await expectShape('BrowserSkillRevoked', USERS.owner, 'POST', `${base}/browser-skill-approvals/revoke`, { skill: 'browser-contract' })
    } finally {
      db.prepare("UPDATE companies SET folder_kind = 'git' WHERE id = ?").run(CO)
    }
  })

  it('「もう一方の AI に聞く」', async () => {
    await expectShape('SecondOpinion', USERS.owner, 'GET', `${base}/second-opinion`)
    await expectShape('SecondOpinion', USERS.admin, 'PUT', `${base}/second-opinion`, { allowed: true })
    await expectShape('MailVisibility', USERS.owner, 'GET', `${base}/mail-visibility`)
    await expectShape('MailVisibility', USERS.admin, 'PUT', `${base}/mail-visibility`, { level: 'parties' })
  })

  it('「気になる動き」', async () => {
    await expectShape('SecurityAlerts', USERS.owner, 'GET', `${base}/security-alerts`)
    await expectShape('SecurityAlertSettings', USERS.admin, 'PUT', `${base}/security-alerts/settings`, { slackDm: true })
  })

  it('「気づきの数」 (per-kind day totals only)', async () => {
    await expectShape('InsightCounts', USERS.owner, 'GET', `${base}/insight-counts`)
  })

  it('「記録とやることの一覧を使う」 (the records switch)', async () => {
    await expectShape('RecordSettings', USERS.owner, 'GET', `${base}/records/settings`)
    await expectShape('RecordSettings', USERS.admin, 'PUT', `${base}/records/settings`, { enabled: false })
    await expectShape('Features', USERS.member, 'GET', `${base}/features`)
    await expectShape('Features', USERS.admin, 'PUT', `${base}/features`, { feature: 'projects', on: false })
    await expectShape('Features', USERS.owner, 'PUT', `${base}/features`, { feature: 'projects', on: true })
    // 「使う機能」's 最初の値 (「画面に出す物」) and 所属 at once (design 4-3).
    await expectShape('RecordSwitchDefaults', USERS.owner, 'GET', `${base}/record-switch-defaults`)
    await expectShape('RecordSwitchDefaults', USERS.admin, 'PUT', `${base}/record-switch-defaults`, { switch: 'projects', value: 'on' })
    await expectShape('RecordUse', USERS.owner, 'PUT', `${base}/record-use`, { switch: 'projects', use: 'on' })
    // 会社が必須にする仕事 (F20): the list, and unmarking something (always allowed, changes nothing here).
    await expectShape('RequiredWork', USERS.owner, 'GET', `${base}/required-work`)
    await expectShape('RequiredWork', USERS.admin, 'PUT', `${base}/required-work`, { kind: 'job', id: 'job.none', required: false })
    await expectShape('DepartmentMemberships', USERS.owner, 'GET', `${base}/department-memberships`)
    await expectShape('DepartmentBelonging', USERS.owner, 'PUT', `${base}/department-memberships/${USERS.member}`, { add: [], remove: [] })
    await expectShape('AdminHome', USERS.owner, 'PUT', `${base}/home/without-department`, { userId: USERS.member })
    await expectShape('DepartmentMemberships', USERS.owner, 'PUT', `${base}/without-department-ok`, { userId: USERS.member })
  })

  it('emergency stop (「AI の緊急停止」)', async () => {
    await expectShape('AgentStops', USERS.owner, 'GET', `${base}/agent-stops`)
    const made = await expectShape('AgentStops', USERS.owner, 'POST', `${base}/agent-stops`, { userId: USERS.member, tool: 'command', reason: '契約テスト' })
    await expectShape('AgentStops', USERS.owner, 'DELETE', `${base}/agent-stops/${made.active[0].id}`)
  })

  it('API keys (「API キー」)', async () => {
    await expectShape('Broker', USERS.owner, 'GET', `${base}/broker`)
    const created = await expectShape('Broker', USERS.owner, 'POST', `${base}/broker/keys`, {
      service: 'gemini', displayName: '契約テスト', secret: 'fake-test-key-NOT-REAL-contract-0000',
      audience: { allDepartments: true, departmentIds: [], everyone: true, addUserIds: [], removeUserIds: [USERS.member] }, caps: { requestsPerDay: 10 },
    })
    const id = created.keys[0].id
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/keys/${id}/secret`, { secret: 'fake-test-key-NOT-REAL-contract-1111' })
    await expectShape('Broker', USERS.owner, 'PATCH', `${base}/broker/keys/${id}`, { status: 'disabled', allowPrivateContent: true })
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/services/gmail`, { category: 'person', rule: 'user-only', ownKeyHosts: ['gmail.googleapis.com'] })
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/services/gemini/own-keys`, { allowed: true })
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/services/gemini/default-key`, { keyId: null })
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/relay-services/crm`, { label: '顧客管理', baseUrl: 'https://api.crm.example.com/v2', header: 'x-api-key', format: '{key}', checkPath: '/me' })
    await expectShape('Broker', USERS.owner, 'DELETE', `${base}/broker/relay-services/crm`)
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/settings`, { memberKeysAllowed: false })
    await expectShape('Broker', USERS.owner, 'PUT', `${base}/broker/settings`, { internalHosts: ['crm.example.com'] })
    await expectShape('Broker', USERS.owner, 'POST', `${base}/broker/stop-all`)
    await expectShape('Broker', USERS.owner, 'DELETE', `${base}/broker/keys/${id}`)
  })

  it('会社の Skill (a company without the shared folder)', async () => {
    const { db } = await import('../../src/db')
    // The shelf answers only a company without the folder: this one is made so for this block.
    db.prepare("UPDATE companies SET folder_kind = 'none' WHERE id = ?").run(CO)
    try {
      const skill = [{ path: 'SKILL.md', base64: Buffer.from('---\nname: x\n---\n見積\n').toString('base64') }]
      const first = await call(USERS.owner, 'POST', `${base}/skill-shelf`, { kind: 'skill', departmentId: null, name: 'contract', files: skill, expectedVersion: null })
      expect(first.status).toBe(201)
      const item = first.json.data.item
      const second = await call(USERS.owner, 'POST', `${base}/skill-shelf`, { kind: 'skill', departmentId: null, name: 'contract', files: [{ ...skill[0], base64: Buffer.from('v2').toString('base64') }], expectedVersion: item.version })
      expect(second.status).toBe(200)
      await expectShape('ShelfList', USERS.owner, 'GET', `${base}/skill-shelf`)
      await expectShape('ShelfVersions', USERS.owner, 'GET', `${base}/skill-shelf/${item.id}/versions`)
      await expectShape('ShelfPublishResult', USERS.owner, 'POST', `${base}/skill-shelf/${item.id}/restore`, { version: item.version, expectedVersion: second.json.data.item.version })
      await expectShape('ShelfPublishResult', USERS.owner, 'POST', `${base}/skill-shelf/${item.id}/unpublish`, { expectedVersion: item.version })
      await expectShape('ShelfVersions', USERS.owner, 'DELETE', `${base}/skill-shelf/${item.id}/versions/${second.json.data.item.version}`)
      await expectShape('ShelfRemoved', USERS.owner, 'DELETE', `${base}/skill-shelf/${item.id}`)
      // 公開のお願い: a member who may not publish asks; the owner looks, publishes one and declines another.
      const asked = await call(USERS.member, 'POST', `${base}/skill-shelf-requests`, { departmentId: null, name: 'asked', files: skill })
      expect(asked.status).toBe(201)
      const other = await call(USERS.member, 'POST', `${base}/skill-shelf-requests`, { departmentId: null, name: 'asked-too', files: skill })
      expect(other.status).toBe(201)
      await expectShape('ShelfRequests', USERS.owner, 'GET', `${base}/skill-shelf-requests`)
      await expectShape('ShelfRequestContent', USERS.owner, 'GET', `${base}/skill-shelf-requests/${asked.json.data.id}/files`)
      await expectShape('ShelfRequestDecided', USERS.owner, 'POST', `${base}/skill-shelf-requests/${asked.json.data.id}/publish`, { requestVersion: asked.json.data.version, expectedVersion: null })
      await expectShape('ShelfRequestDecided', USERS.owner, 'POST', `${base}/skill-shelf-requests/${other.json.data.id}/decline`, { requestVersion: other.json.data.version, reason: '今回は見送ります' })
    } finally {
      db.prepare("UPDATE companies SET folder_kind = 'git' WHERE id = ?").run(CO)
    }
  })

  it('つなぎ先 → Slack', async () => {
    await expectShape('Slack', USERS.owner, 'GET', `${base}/slack`)
    // No bot key: saving it would ask Slack (nothing leaves this test).
    await expectShape('Slack', USERS.owner, 'PUT', `${base}/slack/app`, { teamId: 'T0CONTRACT', clientId: '1111.2222', clientSecret: 'slack-NOT-REAL-contract-0000', signingSecret: 'slack-NOT-REAL-signing-0000' })
    await expectShape('Slack', USERS.owner, 'PUT', `${base}/slack/enabled`, { enabled: false })
    const { db } = await import('../../src/db')
    db.prepare(`INSERT INTO connector_grants (company_id, user_id, provider, grant_id, account_email, scopes, refresh_token_sealed, status, created_at, updated_at)
      VALUES (?, ?, 'slack', 's-contract', 'm@example.com', '[]', NULL, 'revoked', ?, ?)`).run(CO, USERS.member, new Date().toISOString(), new Date().toISOString())
    const view = await expectShape('Slack', USERS.owner, 'DELETE', `${base}/slack/grants/${USERS.member}`)
    expect(view.grants.map((g: Loose) => g.userId)).toEqual([USERS.member])
    expect(JSON.stringify(view)).not.toContain('slack-NOT-REAL')
  })

  it('つなぎ先 → Google', async () => {
    await expectShape('Google', USERS.owner, 'GET', `${base}/google`)
    await expectShape('Google', USERS.owner, 'PUT', `${base}/google/client`, { clientId: '123456789012-contract.apps.googleusercontent.com', clientSecret: 'GOCSPX-NOT-REAL-contract-0000', domain: 'example.com' })
    await expectShape('Google', USERS.owner, 'PUT', `${base}/google/enabled`, { enabled: false })
    await expectShape('Google', USERS.owner, 'PUT', `${base}/google/features`, { feature: 'inbox', on: false })
    await expectShape('GoogleRelay', USERS.owner, 'GET', `${base}/google/relay`)
    await expectShape('GoogleRelay', USERS.owner, 'PUT', `${base}/google/relay`, { services: { sheets: true }, capPerMemberPerDay: 300 })
    await expectShape('GoogleRelay', USERS.owner, 'PUT', `${base}/google/relay/members/${USERS.member}`, { stopped: true })
    // A member's permission as the callback stores it (the admin stops it).
    const { db } = await import('../../src/db')
    db.prepare(`INSERT INTO connector_grants (company_id, user_id, provider, grant_id, account_email, scopes, refresh_token_sealed, status, created_at, updated_at)
      VALUES (?, ?, 'google', 'g-contract', 'm@example.com', '[]', NULL, 'revoked', ?, ?)`).run(CO, USERS.member, new Date().toISOString(), new Date().toISOString())
    const view = await expectShape('Google', USERS.owner, 'DELETE', `${base}/google/grants/${USERS.member}`)
    expect(view.grants.map((g: Loose) => g.userId)).toEqual([USERS.member])
    expect(JSON.stringify(view)).not.toContain('GOCSPX-NOT-REAL-contract-0000')
    await expectShape('MinutesFolder', USERS.owner, 'GET', `${base}/google/minutes-folder`)
    const chosen = await expectShape('MinutesFolder', USERS.owner, 'PUT', `${base}/google/minutes-folder`, { folder: '営業部' })
    expect(chosen.folder).toBe('営業部')
    await expectShape('MinutesFolder', USERS.owner, 'PUT', `${base}/google/minutes-folder`, { folder: null })
  })

  it('つなぎ先 → つないでいるサービス', async () => {
    const view = await expectShape('CoreConnectors', USERS.owner, 'GET', `${base}/connectors`)
    expect(view.connectors.map((c: Loose) => c.id)).toEqual(['google', 'slack'])
    await expectShape('CoreConnectors', USERS.owner, 'PUT', `${base}/connector-roles/mail`, { connectorId: 'google' })
    await expectShape('CoreConnectors', USERS.owner, 'PUT', `${base}/connector-roles/mail`, { connectorId: null })
    await expectShape('CoreConnectors', USERS.owner, 'PUT', `${base}/connectors/google/enabled`, { enabled: true })
  })

  it('つなぎ先 (connector plugins)', async () => {
    await expectShape('Plugins', USERS.owner, 'GET', `${base}/plugins`)
    // A business plugin and the connector it uses, each on its own (owner decision 2026-11-01).
    await expectShape('Plugin', USERS.owner, 'PUT', `${base}/plugins/sample-sales`, { version: '0.1.0', keyId: null })
    await expectShape('Plugin', USERS.owner, 'PUT', `${base}/plugins/sample-sales/enabled`, { enabled: true })
    await expectShape('Plugin', USERS.owner, 'PUT', `${base}/plugins/sample-hub`, { version: '0.1.0', keyId: null })
    await expectShape('Plugin', USERS.owner, 'GET', `${base}/plugins/sample-hub`)
    await expectShape('Plugin', USERS.owner, 'PUT', `${base}/plugins/sample-sales/mapping`, { text: CONTRACT_MAPPING, acknowledgeAuto: ['next_step'] })
    await expectShape('Plugin', USERS.owner, 'POST', `${base}/plugins/sample-sales/mapping/restore`, { version: 1 })
    await expectShape('Plugin', USERS.owner, 'PUT', `${base}/plugins/sample-hub/enabled`, { enabled: false })
    await expectShape('Plugin', USERS.owner, 'PUT', `${base}/plugins/sample-hub/read-scope`, { departmentIds: [], userIds: [USERS.owner] })
    // Business roles (plan C3): this package declares none, the shape is the same.
    await expectShape('PluginRoles', USERS.owner, 'GET', `${base}/plugins/sample-sales/roles`)
  })

  it('invitations', async () => {
    const inv = await expectShape('CreatedInvitation', USERS.owner, 'POST', `${base}/invitations`, { role: 'member', expiresInDays: 7 })
    await expectShape('Invitations', USERS.owner, 'GET', `${base}/invitations`)
    await expectShape('InvitationValidate', USERS.newbie, 'GET', `/api/invitations/${inv.token}`)
    await expectShape('InvitationAccept', USERS.newbie, 'POST', `/api/invitations/${inv.token}/accept`)
    const other = await expectShape('CreatedInvitation', USERS.owner, 'POST', `${base}/invitations`, { role: 'member', expiresInDays: 1 })
    await expectShape('Success', USERS.owner, 'DELETE', `${base}/invitations/${other.id}`, undefined, false)
    await expectShape('Success', USERS.owner, 'DELETE', `${base}/members/${USERS.newbie}`, undefined, false)
  })

  it('自動の仕事 (jobs.md "The screens")', async () => {
    const job = await expectShape('Job', USERS.owner, 'POST', `${base}/jobs`, { definition: CONTRACT_JOB })
    await expectShape('Jobs', USERS.owner, 'GET', `${base}/jobs`)
    const detail = await expectShape('Job', USERS.owner, 'GET', `${base}/jobs/${job.id}`)
    await expectShape('JobUpdated', USERS.owner, 'PUT', `${base}/jobs/${job.id}`, { definition: { ...CONTRACT_JOB, name: '契約の定期（改）' } })
    await expectShape('Job', USERS.owner, 'POST', `${base}/jobs/${job.id}/approve`, { version: 1, fingerprint: detail.versions[0].fingerprint })
    await expectShape('Job', USERS.admin, 'POST', `${base}/me/jobs/${job.id}/accept`, { version: 1, fingerprint: detail.versions[0].fingerprint })
    await expectShape('Job', USERS.owner, 'POST', `${base}/jobs/${job.id}/pause`)
    await expectShape('Job', USERS.owner, 'POST', `${base}/jobs/${job.id}/resume`)
    // 「もう一度」 (B PR 5b) on an occurrence that expired (a slot no later one has come after). The weekly job's next slot
    // leaves room for a run except in the 10 minutes before a Monday 09:00 (Tokyo), when the press is refused: a run
    // then is moved past it.
    const jst = new Date(Date.now() + 9 * 3_600_000)
    const beforeMonday9 = jst.getUTCDay() === 1 && jst.getUTCHours() === 8 && jst.getUTCMinutes() >= 45
    if (beforeMonday9) vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * 60_000 })
    try {
      const { db } = await import('../../src/db')
      const occ = `occ.${'c'.repeat(32)}`
      const at = new Date().toISOString()
      db.prepare(`INSERT INTO ai_job_occurrences (company_id, id, job_id, job_version, due_slot, time_zone, due_at, expires_at, state, outcome_code, created_at, updated_at)
        VALUES (?, ?, ?, 1, '2099-01-05T09:00', 'Asia/Tokyo', ?, ?, 'expired', 'EXPIRED', ?, ?)`).run(CO, occ, job.id, at, at, at, at)
      await expectShape('JobOccurrences', USERS.owner, 'GET', `${base}/jobs/${job.id}/occurrences`)
      await expectShape('JobRetry', USERS.owner, 'POST', `${base}/jobs/${job.id}/occurrences/${occ}/retry`)
    } finally {
      if (beforeMonday9) vi.useRealTimers()
    }
    await expectShape('JobsStop', USERS.owner, 'PUT', `${base}/jobs-stop`, { stopped: false })
  })

  it('外から届く知らせ (outside-works.md): the endpoints and events, who each kind goes to, the works', async () => {
    await expectShape('WebhookEndpoints', USERS.owner, 'GET', `${base}/webhook-endpoints`)
    await expectShape('OutsideRoutes', USERS.owner, 'GET', `${base}/outside-work-routes`)
    await expectShape('OutsideWorks', USERS.owner, 'GET', `${base}/outside-works?scope=all`)
    await expectShape('OutsideWorks', USERS.owner, 'GET', `${base}/outside-works?scope=all&pluginId=sample-sales`)
    await expectShape('WebhookEndpoints', USERS.owner, 'GET', `${base}/webhook-endpoints?pluginId=sample-hub`)
    await expectShape('OutsideCounts', USERS.owner, 'GET', `${base}/outside-work-counts?days=14`)
  })

  it('no field the admin reads is missing or of another type', () => {
    for (const [callName, extra] of extrasSeen) console.log(`[admin-contract] extra fields (not in the admin type) ${callName}: ${extra.join(', ')}`)
    for (const k of KNOWN_MISMATCHES) {
      expect(knownSeen.has(k.id), `known mismatch "${k.id}" no longer occurs — remove it: ${k.describe}`).toBe(true)
    }
    expect(errorsSeen.map(e => `${e.call}: ${e.error}`)).toEqual([])
  })
})

/**
 * The other direction: the admin's own request builders (admin/src/lib/api.ts:
 * method, URL, query and body) are run against the real routes, and the
 * server's state is read back. A request the server refuses throws ApiError;
 * one it accepts but misreads (a renamed body field, a query parameter it does
 * not know) leaves the database unchanged — either fails here.
 */
describe('the admin console\'s requests do what the admin means on the server', () => {
  let A: typeof import('../../../admin/src/lib/api')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let db: any
  const row = (sql: string, ...args: unknown[]) => db.prepare(sql).get(...args) as Loose
  const rules = (path: string) => db.prepare(`SELECT r.subject_type, r.subject_id, r.can_read, r.can_write FROM scope_rules r
    JOIN scopes s ON s.id = r.scope_id WHERE s.company_id = ? AND s.path = ? ORDER BY r.subject_type, r.subject_id`).all(CO, path)

  beforeAll(async () => {
    A = await import('../../../admin/src/lib/api')
    db = (await import('../../src/db')).db
    currentUser.id = USERS.owner
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => app.request(String(input), init))
    // The member runs an app that recovers from a refused push, so taking
    // writing away from them needs no "save anyway" (outdated-app guard).
    const { WRITE_DENIED_RECOVERY_COMMIT_DATE } = await import('../../src/lib/client-version')
    db.prepare(`INSERT OR REPLACE INTO client_activity (user_id, company_id, client_version, last_seen_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
      .run(USERS.member, CO, `0.0.1+a031b73.${WRITE_DENIED_RECOVERY_COMMIT_DATE}`, new Date().toISOString(), new Date().toISOString())
  })
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('company rename and member role change', async () => {
    await A.companiesApi.rename(CO, '改名テスト')
    expect(row('SELECT name FROM companies WHERE id = ?', CO).name).toBe('改名テスト')
    await A.companiesApi.setMemberRole(CO, USERS.member, 'admin')
    expect(row('SELECT role FROM memberships WHERE company_id = ? AND user_id = ?', CO, USERS.member).role).toBe('admin')
    await A.companiesApi.setMemberRole(CO, USERS.member, 'member')
    expect(row('SELECT role FROM memberships WHERE company_id = ? AND user_id = ?', CO, USERS.member).role).toBe('member')
  })

  it('the records switch reaches the server as chosen', async () => {
    const before = (await A.recordSettingsApi.get(CO)).enabled
    expect((await A.recordSettingsApi.update(CO, !before)).enabled).toBe(!before)
    expect(row('SELECT enabled FROM record_settings WHERE company_id = ?', CO).enabled).toBe(before ? 0 : 1)
    expect((await A.recordSettingsApi.update(CO, before)).enabled).toBe(before)
    expect(row('SELECT enabled FROM record_settings WHERE company_id = ?', CO).enabled).toBe(before ? 1 : 0)
  })

  it('department order and managers', async () => {
    const dept = await A.departmentsApi.create(CO, { name: '総務部', folder: '総務部', icon: 'Folder', color: '#3b82f6' })
    await A.departmentsApi.reorder(CO, [{ id: dept.id, sortOrder: 7 }])
    expect(row('SELECT sort_order FROM departments WHERE id = ?', dept.id).sort_order).toBe(7)
    await A.departmentsApi.setManagers(CO, dept.id, [USERS.member], [])
    expect(db.prepare('SELECT user_id FROM department_managers WHERE department_id = ?').all(dept.id)).toEqual([{ user_id: USERS.member }])
    expect((await A.departmentsApi.getManagers(CO, dept.id)).managers.map(m => m.userId)).toEqual([USERS.member])
    await A.departmentsApi.setMembers(CO, dept.id, [USERS.member, USERS.admin])
    expect((await A.departmentsApi.getMembers(CO, dept.id)).members.map(m => m.userId).sort()).toEqual([USERS.admin, USERS.member].sort())
  })

  it('permission edits: writing changes as asked, reading is never taken away', async () => {
    const set = await A.permissionsApi.setRule(CO, '営業部', { subjectType: 'user', subjectId: USERS.member }, true)
    expect(rules('営業部')).toContainEqual({ subject_type: 'user', subject_id: USERS.member, can_read: 1, can_write: 1 })
    const ruleId = set.rules.find(r => r.subjectId === USERS.member)!.id

    await A.permissionsApi.updateRule(CO, ruleId, false)
    expect(rules('営業部')).toContainEqual({ subject_type: 'user', subject_id: USERS.member, can_read: 1, can_write: 0 })
    const effective = await A.permissionsApi.effective(CO, '営業部')
    expect(effective.members.find(m => m.userId === USERS.member)).toMatchObject({ read: true, write: false })

    await A.permissionsApi.replaceScope(CO, '営業部', [
      { subjectType: 'everyone', subjectId: null, canWrite: false },
      { subjectType: 'user', subjectId: USERS.member, canWrite: true },
    ])
    expect(rules('営業部')).toEqual([
      { subject_type: 'everyone', subject_id: null, can_read: 1, can_write: 0 },
      { subject_type: 'user', subject_id: USERS.member, can_read: 1, can_write: 1 },
    ])
    const folders = await A.permissionsApi.folders(CO, '')
    expect(folders.folders.find(f => f.path === '営業部')).toMatchObject({ hasRules: true })

    const memberRule = row(`SELECT r.id FROM scope_rules r JOIN scopes s ON s.id = r.scope_id
      WHERE s.company_id = ? AND s.path = ? AND r.subject_id = ?`, CO, '営業部', USERS.member).id
    await A.permissionsApi.deleteRule(CO, memberRule)
    expect(rules('営業部')).toEqual([{ subject_type: 'everyone', subject_id: null, can_read: 1, can_write: 0 }])

    const scopeId = row('SELECT id FROM scopes WHERE company_id = ? AND path = ?', CO, '営業部').id
    expect((await A.permissionsApi.resetScope(CO, scopeId)).removed).toBe(1)
    expect(rules('営業部')).toEqual([])
  })

  it('push rejection filters and paging reach the query', async () => {
    const now = new Date().toISOString()
    const add = db.prepare(`INSERT INTO push_rejections (id, company_id, user_id, marker, paths, created_at) VALUES (?, ?, ?, ?, '[]', ?)`)
    add.run('rej-2', CO, USERS.admin, 'SECRET_DETECTED', now)
    add.run('rej-3', CO, USERS.member, 'SECRET_DETECTED', now)
    const filtered = await A.pushRejectionsApi.list(CO, { userId: USERS.member, marker: 'SECRET_DETECTED' })
    expect(filtered.rejections.map(r => r.id)).toEqual(['rej-3'])
    expect(filtered.total).toBe(1)
    const first = await A.pushRejectionsApi.list(CO, { limit: 1 })
    const second = await A.pushRejectionsApi.list(CO, { limit: 1, offset: 1 })
    expect(first.total).toBe(3)
    expect(first.rejections).toHaveLength(1)
    expect(second.rejections).toHaveLength(1)
    expect(second.rejections[0].id).not.toBe(first.rejections[0].id)
  })

  it('API keys: the admin\'s key, who-may-use, service rule and switch reach the database as chosen', async () => {
    const created = await A.keyBrokerApi.create(CO, {
      service: 'openai', displayName: '翻訳用', secret: 'fake-test-key-NOT-REAL-builder-2222',
      destinations: { hosts: ['api.openai.com'], pathPrefixes: ['/v1/chat/'], models: ['gpt-5-mini'] },
      audience: { allDepartments: false, departmentIds: [row('SELECT id FROM departments WHERE company_id = ? ORDER BY rowid LIMIT 1', CO).id], everyone: false, addUserIds: [USERS.member], removeUserIds: [] },
      caps: { requestsPerMemberPerDay: 50 }, allowPrivateContent: false,
    })
    const id = created.keys.find(k => k.displayName === '翻訳用')!.id
    // The new key's id comes through the admin's schema (a connector's page chooses it by this, never by a guess).
    expect(created.createdKeyId).toBe(id)
    const stored = row('SELECT service, last4, destinations, audience, caps FROM broker_keys WHERE id = ?', id)
    expect(stored.last4).toBe('2222')
    expect(JSON.parse(stored.destinations)).toEqual({ hosts: ['api.openai.com'], pathPrefixes: ['/v1/chat/'], models: ['gpt-5-mini'] })
    expect(JSON.parse(stored.audience)).toMatchObject({ allDepartments: false, everyone: false, addUserIds: [USERS.member] })
    expect(JSON.parse(stored.caps).requestsPerMemberPerDay).toBe(50)
    await A.keyBrokerApi.setDefaultKey(CO, 'openai', id)
    expect(row('SELECT default_key_id FROM broker_services WHERE company_id = ? AND service = ?', CO, 'openai').default_key_id).toBe(id)
    await A.keyBrokerApi.setDefaultKey(CO, 'openai', null)
    expect(row('SELECT default_key_id FROM broker_services WHERE company_id = ? AND service = ?', CO, 'openai').default_key_id).toBeNull()
    await A.keyBrokerApi.update(CO, id, { status: 'disabled' })
    expect(row('SELECT status FROM broker_keys WHERE id = ?', id).status).toBe('disabled')
    await A.keyBrokerApi.replaceSecret(CO, id, 'fake-test-key-NOT-REAL-builder-3333')
    expect(row('SELECT last4 FROM broker_keys WHERE id = ?', id).last4).toBe('3333')
    await A.keyBrokerApi.setService(CO, 'openai', { category: 'tool', rule: 'company-first', ownKeyHosts: ['api.openai.com'] })
    expect(row('SELECT rule FROM broker_services WHERE company_id = ? AND service = ?', CO, 'openai').rule).toBe('company-first')
    // The one switch: the server fills the built-in host and 会社優先.
    await A.keyBrokerApi.setOwnKeys(CO, 'anthropic', true)
    expect(row('SELECT rule, own_key_hosts FROM broker_services WHERE company_id = ? AND service = ?', CO, 'anthropic'))
      .toEqual({ rule: 'company-first', own_key_hosts: '["api.anthropic.com"]' })
    await A.keyBrokerApi.saveRelayService(CO, 'crm', { label: '顧客管理', baseUrl: 'https://API.crm.example.com/v2/', header: 'X-Api-Key', format: 'Bearer {key}', checkPath: '/me' })
    expect(JSON.parse(row('SELECT relay FROM broker_services WHERE company_id = ? AND service = ?', CO, 'crm').relay))
      .toEqual({ label: '顧客管理', host: 'api.crm.example.com', basePath: '/v2', header: 'x-api-key', format: 'Bearer {key}', checkPath: '/me' })
    await A.keyBrokerApi.removeRelayService(CO, 'crm')
    expect(row('SELECT service FROM broker_services WHERE company_id = ? AND service = ?', CO, 'crm')).toBeUndefined()
    await A.keyBrokerApi.setMemberKeysAllowed(CO, true)
    expect(row('SELECT member_keys_allowed FROM broker_settings WHERE company_id = ?', CO).member_keys_allowed).toBe(1)
    await A.keyBrokerApi.remove(CO, id)
    expect(row('SELECT id FROM broker_keys WHERE id = ?', id)).toBeUndefined()
  })

  it('つなぎ先 → Google: the client, the domain and the switch reach the server as chosen; an empty secret keeps the stored one', async () => {
    await A.googleApi.saveClient(CO, { clientId: '123456789012-builder.apps.googleusercontent.com', clientSecret: 'GOCSPX-NOT-REAL-builder-4444', domain: 'Example.CO.JP' })
    expect(row('SELECT client_id, secret_last4, domain FROM google_oauth_clients WHERE company_id = ?', CO))
      .toEqual({ client_id: '123456789012-builder.apps.googleusercontent.com', secret_last4: '4444', domain: 'example.co.jp' })
    await A.googleApi.saveClient(CO, { clientId: '123456789012-builder.apps.googleusercontent.com', domain: 'example.co.jp' })
    expect(row('SELECT secret_last4 FROM google_oauth_clients WHERE company_id = ?', CO).secret_last4).toBe('4444')
    await A.googleApi.setEnabled(CO, false)
    expect(row('SELECT enabled FROM google_oauth_clients WHERE company_id = ?', CO).enabled).toBe(0)
    await A.googleApi.setEnabled(CO, true)
    expect(row('SELECT enabled FROM google_oauth_clients WHERE company_id = ?', CO).enabled).toBe(1)
  })

  it('つなぎ先 → Slack: the app and the switch reach the server as chosen; empty secrets keep the stored ones', async () => {
    await A.slackApi.saveApp(CO, { teamId: 'T0BUILDER', clientId: '3333.4444', clientSecret: 'slack-NOT-REAL-builder-5555', signingSecret: 'slack-NOT-REAL-signing-6666' })
    expect(row('SELECT team_id, client_id, client_secret_last4 FROM slack_apps WHERE company_id = ?', CO))
      .toEqual({ team_id: 'T0BUILDER', client_id: '3333.4444', client_secret_last4: '5555' })
    await A.slackApi.saveApp(CO, { teamId: 'T0BUILDER', clientId: '3333.4444' })
    expect(row('SELECT client_secret_last4 FROM slack_apps WHERE company_id = ?', CO).client_secret_last4).toBe('5555')
    await A.slackApi.setEnabled(CO, false)
    expect(row('SELECT enabled FROM slack_apps WHERE company_id = ?', CO).enabled).toBe(0)
    await A.slackApi.setEnabled(CO, true)
    expect(row('SELECT enabled FROM slack_apps WHERE company_id = ?', CO).enabled).toBe(1)
  })

  it('つないでいるサービス: the switch and the role choice reach the server as chosen', async () => {
    await A.coreConnectorsApi.setEnabled(CO, 'google', false)
    expect(row('SELECT enabled FROM google_oauth_clients WHERE company_id = ?', CO).enabled).toBe(0)
    await A.coreConnectorsApi.setEnabled(CO, 'google', true)
    expect(row('SELECT enabled FROM google_oauth_clients WHERE company_id = ?', CO).enabled).toBe(1)
    await A.coreConnectorsApi.chooseRole(CO, 'calendar', 'google')
    expect(row('SELECT connector_id FROM connector_role_choices WHERE company_id = ? AND role = ?', CO, 'calendar').connector_id).toBe('google')
    await A.coreConnectorsApi.chooseRole(CO, 'calendar', null)
    expect(row('SELECT connector_id FROM connector_role_choices WHERE company_id = ? AND role = ?', CO, 'calendar')).toBeUndefined()
  })

  it('つなぎ先: version, key, mapping with its auto acknowledgement, restore and the switch reach the server as chosen', async () => {
    await A.pluginsApi.install(CO, 'sample-sales', '0.1.0', null)
    await A.pluginsApi.setEnabled(CO, 'sample-sales', true)
    await A.pluginsApi.install(CO, 'sample-hub', '0.1.0', null)
    expect(row('SELECT version, key_id FROM plugin_installs WHERE company_id = ? AND plugin_id = ?', CO, 'sample-hub')).toEqual({ version: '0.1.0', key_id: null })
    const text = CONTRACT_MAPPING.replace('amount:    { from: amount, write: true }', 'amount:    { from: amount, write: false }')
    const saved = await A.pluginsApi.saveMapping(CO, 'sample-sales', text, ['next_step'])
    expect(row('SELECT text FROM plugin_mappings WHERE company_id = ? AND plugin_id = ? AND version = ?', CO, 'sample-sales', saved.mapping!.version).text).toBe(text)
    expect(row('SELECT acknowledged_by FROM plugin_policy_acks WHERE company_id = ? AND plugin_id = ? AND field = ?', CO, 'sample-sales', 'next_step').acknowledged_by).toBe(USERS.owner)
    const restored = await A.pluginsApi.restoreMapping(CO, 'sample-sales', saved.mapping!.version - 1)
    expect(restored.mapping!.version).toBe(saved.mapping!.version + 1)
    // 「HubSpot に聞いて確かめる」 and the import reach their routes (no key chosen: refused before anything is sent).
    await expect(A.pluginsApi.checkMapping(CO, 'sample-sales', text)).rejects.toMatchObject({ status: 409, code: 'PLUGIN_NOT_READY', body: { problem: 'no-key' } })
    await expect(A.pluginsApi.import(CO, 'sample-sales')).rejects.toMatchObject({ status: 409, code: 'PLUGIN_NOT_ACTIVE' })
    await expect(A.pluginsApi.setEnabled(CO, 'sample-hub', true)).rejects.toMatchObject({ status: 409, code: 'PLUGIN_NOT_READY' })
    expect((await A.pluginsApi.setReadScope(CO, 'sample-hub', { departmentIds: [], userIds: [USERS.owner] })).readScope).toEqual({ departmentIds: [], userIds: [USERS.owner] })
    expect(row('SELECT enabled FROM plugin_installs WHERE company_id = ? AND plugin_id = ?', CO, 'sample-hub').enabled).toBe(0)
  })

  it('外から届く知らせ: one business\'s works and one connector\'s events are asked as the admin means', async () => {
    const at = new Date().toISOString()
    for (const [id, plugin] of [['contract-w1', 'sample-sales'], ['contract-w2', 'another-business']]) {
      db.prepare(`INSERT INTO outside_works (id, company_id, plugin_id, work, subject, responsible_user_id, connection_id, state, attempt, created_at, created_by, updated_at)
        VALUES (?, ?, ?, 'reply', 'S-1', ?, 'conn', 'open', 0, ?, ?, ?)`).run(id, CO, plugin, USERS.owner, at, USERS.owner, at)
    }
    expect((await A.outsideApi.works(CO, { pluginId: 'sample-sales' })).works.map(w => w.id)).toEqual(['contract-w1'])
    expect((await A.outsideApi.works(CO)).works.map(w => w.id).sort()).toEqual(['contract-w1', 'contract-w2'])
    await expect(A.outsideApi.works(CO, { before: 'not-a-point' })).rejects.toMatchObject({ status: 400 })
    expect((await A.outsideApi.endpoints(CO, undefined, 'sample-hub')).endpoints.every(e => e.pluginId === 'sample-hub')).toBe(true)
    await expect(A.outsideApi.endpoints(CO, undefined, 'Not An Id')).rejects.toMatchObject({ status: 400 })
    db.prepare("DELETE FROM outside_works WHERE id IN ('contract-w1', 'contract-w2')").run()
  })

  it('自動の仕事: the definition, the version approved, the pause and the stop reach the server as chosen', async () => {
    const made = await A.jobsApi.create(CO, CONTRACT_JOB as Parameters<typeof A.jobsApi.create>[1])
    const stored = row('SELECT definition, fingerprint FROM ai_job_versions WHERE company_id = ? AND job_id = ? AND version = 1', CO, made.id)
    expect(JSON.parse(stored.definition)).toEqual(CONTRACT_JOB)
    const updated = await A.jobsApi.update(CO, made.id, { ...CONTRACT_JOB, name: '契約の定期 2' } as Parameters<typeof A.jobsApi.update>[2])
    expect(updated).toMatchObject({ changed: true, latestVersion: 2 })
    await A.jobsApi.approve(CO, made.id, 1, stored.fingerprint)
    expect(row('SELECT approved_version FROM ai_jobs WHERE company_id = ? AND id = ?', CO, made.id).approved_version).toBe(1)
    // A fingerprint that is not the version's is refused (the version shown is the one approved).
    await expect(A.jobsApi.approve(CO, made.id, 2, stored.fingerprint)).rejects.toMatchObject({ code: 'JOB_VERSION_FINGERPRINT' })
    await A.jobsApi.pause(CO, made.id)
    expect(row('SELECT state, paused_reason FROM ai_jobs WHERE company_id = ? AND id = ?', CO, made.id)).toEqual({ state: 'paused', paused_reason: 'ADMIN' })
    await A.jobsApi.resume(CO, made.id)
    expect(row('SELECT state FROM ai_jobs WHERE company_id = ? AND id = ?', CO, made.id).state).toBe('active')
    await A.jobsApi.setStopped(CO, true)
    expect(row('SELECT stopped FROM ai_job_settings WHERE company_id = ?', CO).stopped).toBe(1)
    await A.jobsApi.setStopped(CO, false)
    expect(row('SELECT stopped FROM ai_job_settings WHERE company_id = ?', CO).stopped).toBe(0)
    // An event job's first watched やること (stage 4a): the records query, answered in its shape.
    const choices = await A.jobsApi.startChoices(CO, USERS.owner)
    expect(Array.isArray(choices.records)).toBe(true)
    // Member proposals (PR B): an edit naming the version it was made from, a stale one refused; the list and a return's route.
    expect(await A.jobsApi.update(CO, made.id, { ...CONTRACT_JOB, name: '契約の定期 3' } as Parameters<typeof A.jobsApi.update>[2], 2)).toMatchObject({ changed: true, latestVersion: 3 })
    await expect(A.jobsApi.update(CO, made.id, { ...CONTRACT_JOB, name: '契約の定期 4' } as Parameters<typeof A.jobsApi.update>[2], 2)).rejects.toMatchObject({ code: 'JOB_VERSION_NOT_LATEST' })
    expect((await A.jobProposalsApi.list(CO, 'submitted')).proposals).toEqual([])
    await expect(A.jobProposalsApi.returnProposal(CO, 'jp.' + '0'.repeat(32), 'OTHER')).rejects.toMatchObject({ status: 404, code: 'JOB_PROPOSAL_NOT_FOUND' })
  })

  it('an invitation gets the role and expiry the admin chose', async () => {
    const inv = await A.invitationsApi.create(CO, 'admin', 30)
    const stored = row('SELECT role, expires_at FROM invitations WHERE id = ?', inv.id)
    expect(stored.role).toBe('admin')
    expect((new Date(stored.expires_at).getTime() - Date.now()) / 86_400_000).toBeGreaterThan(29.9)
    expect((await A.invitationsApi.list(CO)).map(i => i.id)).toContain(inv.id)
  })
})
