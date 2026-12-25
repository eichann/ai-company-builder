// Typed client for the API server.
//
// Requests use relative URLs: in production Caddy routes /api/* to the API
// server, and without a reverse proxy the admin's own /api/* proxy
// (src/proxy.ts) forwards them. Either way the session cookie is first-party.

import type { ZodMiniType } from 'zod/mini'

import type { ClientBuild } from '../../../shared/core/client-version'
import type { CompanyFolderKind } from '../../../shared/core/company-folder'
import type { StartingShape } from '../../../shared/core/record-use'
import type { SecurityAlertView } from '../../../shared/types/security-alerts'
import type { BrowserSiteGrantChange } from '../../../shared/types/browser-site-grants'
import {
  absenceCreatedSchema,
  absenceRemovedSchema,
  agentEventPageSchema,
  agentEventRetentionPreviewSchema,
  agentEventSettingsSchema,
  agentEventSummarySchema,
  agentEventViewersSchema,
  agentSandboxSchema,
  agentBrowserSchema,
  browserDeviceSchema,
  browserDevicesSchema,
  browserDevicesEnabledSchema,
  browserSiteGrantsSchema,
  browserRecordingDeletedSchema,
  browserSkillRevokedSchema,
  browserSkillRequestSchema,
  browserSkillRequestsSchema,
  browserSkillSchema,
  browserSkillStepsSchema,
  browserSkillsSchema,
  browserBlockedHostsSchema,
  browserRecordingSchema,
  browserRecordingsSchema,
  browserRunsSchema,
  agentStopSchema,
  recordSettingsSchema,
  secondOpinionSchema,
  mailVisibilitySchema,
  securityAlertSettingsSchema,
  securityAlertsSchema,
  insightCountsSchema,
  brokerSchema,
  capabilitiesSchema,
  clientActivitiesSchema,
  companiesSchema,
  companySchema,
  configSchema,
  connectionRenewSchema,
  coreConnectorsSchema,
  createdInvitationSchema,
  deletePrivateFolderSchema,
  departmentMembersSchema,
  departmentSchema,
  departmentsSchema,
  departmentStatsSchema,
  effectiveAccessSchema,
  googleSchema,
  googleRelaySchema,
  importReportSchema,
  inboxSettingsSchema,
  invitationAcceptSchema,
  invitationsSchema,
  invitationValidateSchema,
  makePublicSchema,
  managersSchema,
  skillEditorsSchema,
  memberAbsencesSchema,
  memberRoleSchema,
  membersSchema,
  minutesFolderSchema,
  meetingDuplicatesSchema,
  meetingDuplicatesMergedSchema,
  overviewSchema,
  adminHomeSchema,
  permissionsSchema,
  pluginListSchema,
  pluginAudiencePreviewSchema,
  pluginAudienceSchema,
  pluginMappingCheckSchema,
  pluginMoneyBatchesSchema,
  pluginSheetsSchema,
  sheetCheckSchema,
  sheetEmptySchema,
  pluginRolesSchema,
  pluginSchema,
  pluginStepSkillsSchema,
  pluginStepJobsSchema,
  stepJobSchema,
  stepJobClearedSchema,
  webhookEndpointsSchema,
  webhookEndpointSchema,
  webhookCreatedSchema,
  outsideWorkCountsSchema,
  outsideWorkRoutesSchema,
  outsideWorksSchema,
  privateFolderSchema,
  privateFoldersSchema,
  pushRejectionPageSchema,
  holdingDetailSchema,
  holdingDiscardSchema,
  holdingListSchema,
  holdingTakeSchema,
  repoFoldersSchema,
  sandboxImpactSchema,
  scopeMoveSchema,
  scopeResetSchema,
  scopeRulesResultSchema,
  slackSchema,
  taskSettingsSchema,
  featuresSchema,
  recordSwitchDefaultsSchema,
  requiredWorkSchema,
  recordUseSchema,
  departmentBelongingSchema,
  departmentMembershipsSchema,
  userSchema,
  memberGroupSchema,
  memberGroupsSchema,
  shelfListSchema,
  shelfPublishResultSchema,
  shelfRemovedSchema,
  shelfRequestContentSchema,
  shelfRequestDecidedSchema,
  shelfRequestsSchema,
  shelfVersionsSchema,
  groupDeletedSchema,
  jobListSchema,
  jobOccurrencesSchema,
  jobStartChoicesSchema,
  jobSchema,
  jobsStopSchema,
  jobRetrySchema,
  jobReconcileSchema,
  jobUpdatedSchema,
  jobProposalListSchema,
  jobProposalReturnedSchema,
} from './api-schemas'
import type {
  AgentEventQuery,
  AgentEventSettingsUpdate,
  AgentEventViewerMode,
} from '../../../shared/types/agent-events'

const API_BASE = ''

/** An HTTP error from the API, keeping the status so the UI can explain it. */
export class ApiError extends Error {
  readonly status: number
  /** The machine-readable `code` of the error body, when the API sent one. */
  readonly code: string | undefined
  /** The whole JSON error body (for errors that carry details, e.g. OUTDATED_CLIENTS). */
  readonly body: Record<string, unknown> | null
  constructor(status: number, message: string, body: Record<string, unknown> | null = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.body = body
    this.code = typeof body?.code === 'string' ? body.code : undefined
  }
}

/** `ApiError.code` of an answer that is not JSON or not the shape the page expects (describeError). */
export const INVALID_RESPONSE = 'INVALID_RESPONSE'

function invalidResponse(status: number, issues: string[] = []): ApiError {
  // Only where the shape broke (field paths), never the values.
  return new ApiError(status, 'Invalid response from the server', { code: INVALID_RESPONSE, issues })
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH'
  body?: unknown
  headers?: Record<string, string>
}

/** The server did not answer in time (a hung proxy or server): the request was abandoned. */
export class ApiTimeoutError extends Error {
  constructor() {
    super('The server did not answer in time')
    this.name = 'ApiTimeoutError'
  }
}

/** How long a request may take before it is abandoned (a page would otherwise spin forever). */
export const API_TIMEOUT_MS = 30_000

export async function apiClient<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, headers = {} } = options
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS)
  try {
    const res = await fetch(`${API_BASE}${endpoint}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'include',
      signal: controller.signal,
    })
    // An empty body (204, or a proxy's empty error page) is not a parse error.
    const text = await res.text()
    let raw: unknown = null
    if (text.trim() !== '') {
      try { raw = JSON.parse(text) } catch { raw = undefined }
    }

    if (!res.ok) {
      const error = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
      const message = typeof error?.error === 'string' ? error.error : typeof error?.message === 'string' ? error.message : ''
      throw new ApiError(res.status, message || `Request failed (${res.status})`, error)
    }
    if (raw === undefined) throw invalidResponse(res.status)
    return raw as T
  } catch (err) {
    if (controller.signal.aborted) throw new ApiTimeoutError()
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The `data` of a `{ success, data }` envelope, checked against `schema` (api-schemas.ts): an
 * answer of another shape is refused with INVALID_RESPONSE instead of being rendered. There is
 * no unchecked variant; a new call adds its schema there.
 */
async function getData<T>(endpoint: string, schema: ZodMiniType<T>, options?: RequestOptions): Promise<T> {
  const res = await apiClient<unknown>(endpoint, options)
  const data = res !== null && typeof res === 'object' && !Array.isArray(res) ? (res as { data?: unknown }).data : undefined
  const parsed = schema.safeParse(data)
  if (!parsed.success) throw invalidResponse(200, parsed.error.issues.slice(0, 10).map(i => ['data', ...i.path.map(String)].join('.')))
  return parsed.data
}

const enc = encodeURIComponent

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface User {
  id: string
  email: string
  name: string | null
  createdAt?: string
  /**
   * May this account create a company (GET /api/me; the same check POST
   * /api/companies makes)? Absent from an older server: offer it, the server
   * still refuses. Read through lib/company-creation.ts.
   */
  canCreateCompany?: boolean
}

export const authApi = {
  signIn: (email: string, password: string) =>
    apiClient('/api/auth/sign-in/email', {
      method: 'POST',
      body: { email, password },
    }),

  /**
   * After the first user exists the server only accepts sign-ups that carry a
   * valid invitation token in X-Invitation-Token (server/src/index.ts).
   */
  signUp: (email: string, password: string, name: string, invitationToken?: string) =>
    apiClient('/api/auth/sign-up/email', {
      method: 'POST',
      body: { email, password, name },
      headers: invitationToken ? { 'X-Invitation-Token': invitationToken } : {},
    }),

  signOut: () => apiClient('/api/auth/sign-out', { method: 'POST', body: {} }),
}

export const meApi = {
  getMe: () => getData('/api/me', userSchema),
}

export const configApi = {
  get: () => getData('/api/config', configSchema),
}

// ---------------------------------------------------------------------------
// Companies & members
// ---------------------------------------------------------------------------

/** A member's role: the one closed set of shared/core/roles.ts. */
export type { Role } from '../../../shared/core/roles'
import type { Role } from '../../../shared/core/roles'

export interface Company {
  id: string
  name: string
  slug: string
  ownerId: string
  repoPath: string | null
  createdAt: string
  updatedAt: string
  role?: Role
  /**
   * With the shared company folder (`git`) or without (`none`: each member works in a folder of
   * their own PC; shared/core/company-folder.ts). Absent from an older server: `git`.
   */
  folderKind?: CompanyFolderKind
}

export interface Member {
  id: string
  userId: string
  companyId: string
  role: Role
  email: string | null
  name: string | null
  createdAt: string
}

export const companiesApi = {
  list: () => getData('/api/companies', companiesSchema),

  /** `folderKind` is chosen once: it cannot be changed later. */
  create: (name: string, slug?: string, folderKind?: CompanyFolderKind, startingShape?: StartingShape) =>
    getData('/api/companies', companySchema, {
      method: 'POST',
      body: { name, slug, ...(folderKind ? { folderKind } : {}), ...(startingShape ? { startingShape } : {}) },
    }),

  get: (id: string) => getData(`/api/companies/${enc(id)}`, companySchema),

  getMembers: (id: string) => getData(`/api/companies/${enc(id)}/members`, membersSchema),

  /** owner / admin. Only the display name changes. */
  rename: (id: string, name: string) =>
    getData(`/api/companies/${enc(id)}`, companySchema, { method: 'PATCH', body: { name } }),

  /** owner only; the last owner cannot be demoted. */
  setMemberRole: (companyId: string, userId: string, role: Role) =>
    getData(
      `/api/companies/${enc(companyId)}/members/${enc(userId)}/role`, memberRoleSchema,
      { method: 'PUT', body: { role } }
    ),

  removeMember: (companyId: string, userId: string) =>
    apiClient<{ success: boolean }>(`/api/companies/${enc(companyId)}/members/${enc(userId)}`, {
      method: 'DELETE',
    }),
}

// ---------------------------------------------------------------------------
// Capabilities (what the signed-in user may do in a company)
// ---------------------------------------------------------------------------

export interface Capabilities {
  role: Role
  managedDepartmentIds: string[]
  /** May open 「AI の操作の記録」 (owner/admin; a manager while the log's viewer setting allows). */
  canViewAgentEvents: boolean
  /** 「Skill を直せる人」: named for the whole company (or 全員が直せる), or for these department folders. */
  skillEditing?: { everywhere: boolean; folders: string[] }
}

export const capabilitiesApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/me/capabilities`, capabilitiesSchema),
}

// ---------------------------------------------------------------------------
// Overview (owner / admin)
// ---------------------------------------------------------------------------

export interface OverviewMember {
  userId: string
  name: string | null
  email: string | null
  role: Role
  clientVersion: string | null
  lastSeenAt: string | null
  lastFetchAt: string | null
  lastPushAt: string | null
}

export interface PushRejection {
  id: string
  userId: string
  name: string | null
  marker: string
  paths: string[]
  createdAt: string
}

export interface Overview {
  memberCount: number
  departmentCount: number
  attention: {
    outdatedClients: OverviewMember[]
    unknownClients: OverviewMember[]
    notSyncedRecently: OverviewMember[]
    recentRejections: PushRejection[]
    /** Absent from servers older than the orphaned-rules check. */
    orphanedScopes?: OrphanedScopeSummary[]
  }
}

/** Rules whose folder is gone from the shared branch (renamed or removed by a sync). */
export interface OrphanedScopeSummary {
  scopeId: string
  path: string
  kind: PermissionScope['kind']
  ruleCount: number
  summary: EffectiveSummary
  /** When the folder was first noticed missing. */
  since: string
}

export const overviewApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/overview`, overviewSchema),
}

/** The six 「最初にやること」 (管理画面の見直し 2-1), judged by the server (server.md "Admin home"). */
export type SetupStepId = 'departments' | 'members' | 'department-members' | 'google' | 'minutes-folder' | 'holidays'

export interface SetupStep {
  id: SetupStepId
  done: boolean
  /** The operator registers it (owner decision 2026-11-02): the home shows 「運用担当者に頼む」. */
  byOperator?: boolean
  departmentsWithoutMembers?: number
  departmentsWithoutManager?: number
}

/** GET …/home: owner/admin get the steps and the whole company; a department manager their departments' members only. */
export interface AdminHome {
  view: 'admin' | 'manager'
  setup: { steps: SetupStep[]; done: number; total: number } | null
  /** Manager: the departments they manage. */
  departments: Array<{ id: string; name: string }>
  attention: Overview['attention'] & {
    orphanedScopes: OrphanedScopeSummary[]
    meetingDuplicates: number
    stoppedPlugins: Array<{ id: string; label: string; problem: string }>
    /** 「気になる動き」 of the last 7 days (owner / admin); absent from an older server. */
    securityAlerts?: SecurityAlertView[]
    /** 「預かり」 the caller may review, and those discarded by the clock within 7 days; absent from an older server. */
    holding?: { waiting: number; expiringSoon: number }
    /** Owner / admin: members who belong to no department and were not marked 「このままでよい」; absent from an older server. */
    withoutDepartment?: Array<{ userId: string; name: string | null; email: string | null }>
  }
  counts: { members: number; departments: number }
}

export const homeApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/home`, adminHomeSchema),
  /** 「会社の休みを確かめた」 (owner/admin). */
  checkHolidays: (companyId: string) =>
    getData(`/api/companies/${enc(companyId)}/home/holidays-checked`, adminHomeSchema, { method: 'PUT', body: { checked: true } }),
  /** 「このままでよい」: this member stays without a department and is not asked about again (owner/admin). */
  keepWithoutDepartment: (companyId: string, userId: string) =>
    getData(`/api/companies/${enc(companyId)}/home/without-department`, adminHomeSchema, { method: 'PUT', body: { userId } }),
}

// ---------------------------------------------------------------------------
// Client activity (#102; owner / admin)
// ---------------------------------------------------------------------------

export type { ClientBuild } from '../../../shared/core/client-version'

export interface ClientActivity {
  userId: string
  role: Role
  email: string | null
  name: string | null
  clientVersion: string | null
  build: ClientBuild | null
  clientPlatform: string | null
  lastSeenAt: string | null
  lastFetchAt: string | null
  lastPushAt: string | null
  /** Does this build send the AI action log (server cutoff AGENT_EVENTS_CLIENT_COMMIT_DATE)? false for unknown builds. */
  supportsAgentEvents: boolean
}

export const clientActivityApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/client-activity`, clientActivitiesSchema),
}

// ---------------------------------------------------------------------------
// Permissions (read-only in Phase 1)
// ---------------------------------------------------------------------------

export type EffectiveSummary = 'everyone-rw' | 'everyone-r' | 'restricted'

export interface PermissionRule {
  id: string
  /** 'group' (見える人のまとまり) only in a company without the shared folder (not edited on 「フォルダ」). */
  subjectType: 'everyone' | 'role' | 'department' | 'group' | 'user'
  subjectId: string | null
  subjectLabel: string
  canRead: boolean
  canWrite: boolean
  /** 'department' / 'group' only: who belongs to it / is in it now, for the preview. */
  memberIds?: string[]
}

export interface PermissionScope {
  id: string
  path: string
  kind: 'company' | 'department' | 'folder'
  departmentId: string | null
  repoId: string | null
  /** A company without the shared folder: this place decides who reads it (its everyone rule denies read). */
  readRestricted?: boolean
  inherited: boolean
  rules: PermissionRule[]
  effectiveSummary: EffectiveSummary
  /**
   * What this place follows when it has no rules of its own (上の階層と同じ):
   * the nearest ancestor with rules. null for the company root. Absent from
   * servers older than the per-folder choice.
   */
  inheritedFrom?: InheritedRules | null
}

export interface InheritedRules {
  scopeId: string
  path: string
  rules: PermissionRule[]
  summary: EffectiveSummary
}

/**
 * One rule of a complete rule set sent to replaceScope. `canRead` absent = true; false only where
 * the server lets a place restrict who reads it (a private folder itself, or a department / place
 * inside one in a company without the shared folder: 「見られる人」).
 */
export type RuleInput = RuleSubject & { canWrite: boolean; canRead?: boolean }

/** Who a rule is for. Rules for owners/admins are refused: they can always edit. */
export type RuleSubject =
  | { subjectType: 'everyone'; subjectId: null }
  | { subjectType: 'role'; subjectId: 'member' }
  | { subjectType: 'department'; subjectId: string }
  | { subjectType: 'group'; subjectId: string }
  | { subjectType: 'user'; subjectId: string }

export interface ScopeRulesResult {

  /** null when the folder's last rule was removed (it inherits again). */
  scope: { id: string; path: string; kind: PermissionScope['kind']; inherited: boolean } | null
  rules: PermissionRule[]
}

export interface EffectiveMember {
  userId: string
  name: string | null
  email: string | null
  role: Role
  read: boolean
  write: boolean
  reason: 'role' | 'rule' | 'no-rule' | 'not-member'
  decidedBy: { scopeId: string; path: string; subjectType: PermissionRule['subjectType']; subjectLabel: string } | null
}

export interface EffectiveAccess {
  path: string
  governingScope: { id: string; path: string; inherited: boolean } | null
  /** false until read restriction ships: everyone can read regardless. */
  readRestrictionEnforced: boolean
  members: EffectiveMember[]
}

export interface RepoFolder {
  name: string
  path: string
  scopeId: string | null
  hasRules: boolean
  /** A private folder (its own repository); absent from older servers. */
  private?: boolean
}

export interface OrphanedScope {
  scopeId: string
  path: string
  kind: PermissionScope['kind']
  departmentId: string | null
  rules: PermissionRule[]
  summary: EffectiveSummary
  since: string
}

/**
 * A member who would lose edit access but runs a desktop app that cannot
 * recover from it (409 OUTDATED_CLIENTS from any rule change).
 */
export interface OutdatedMember {
  userId: string
  name: string | null
  email: string | null
  role: Role
  clientVersion: string | null
  /** clientVersion, or 不明. */
  version: string
  lastSeenAt: string | null
}

export interface OutdatedClients {
  members: OutdatedMember[]
  /** Owners/admins may save anyway (force); managers may not. */
  canForce: boolean
}

/** The details of a 409 OUTDATED_CLIENTS, or null for any other error. */
export function outdatedClientsOf(err: unknown): OutdatedClients | null {
  if (!(err instanceof ApiError) || err.status !== 409 || err.code !== 'OUTDATED_CLIENTS') return null
  const members = Array.isArray(err.body?.members) ? (err.body.members as OutdatedMember[]) : []
  return { members, canForce: err.body?.canForce === true }
}

/** Save anyway although some members' apps are outdated (owner/admin only). */
export type ForceOption = { force?: boolean }

const permBase = (companyId: string) => `/api/companies/${enc(companyId)}/permissions`

export const permissionsApi = {
  get: (companyId: string) =>
    getData(permBase(companyId), permissionsSchema),

  /**
   * Replace a place's whole rule set in one step (what the 権限 screen saves).
   * [] = 上の階層と同じ (not allowed for the company root).
   */
  replaceScope: (companyId: string, path: string, rules: RuleInput[], { force = false }: ForceOption = {}) =>
    getData(`${permBase(companyId)}/scopes/by-path`, scopeRulesResultSchema, {
      method: 'PUT',
      body: force ? { path, rules, force } : { path, rules },
    }),

  /** Move the rules of a place (and of the places inside it) to another existing folder. */
  moveScope: (companyId: string, scopeId: string, toPath: string, { force = false }: ForceOption = {}) =>
    getData(`${permBase(companyId)}/scopes/${enc(scopeId)}/move`, scopeMoveSchema, {
      method: 'POST',
      body: force ? { toPath, force } : { toPath },
    }),

  /** Set (create or update) a subject's rule on a folder; the folder stops inheriting. */
  setRule: (companyId: string, path: string, subject: RuleSubject, canWrite: boolean) =>
    getData(`${permBase(companyId)}/rules`, scopeRulesResultSchema, {
      method: 'POST',
      body: { path, ...subject, canWrite },
    }),

  updateRule: (companyId: string, ruleId: string, canWrite: boolean) =>
    getData(`${permBase(companyId)}/rules/${enc(ruleId)}`, scopeRulesResultSchema, { method: 'PATCH', body: { canWrite } }),

  deleteRule: (companyId: string, ruleId: string) =>
    getData(`${permBase(companyId)}/rules/${enc(ruleId)}`, scopeRulesResultSchema, { method: 'DELETE' }),

  /** Remove every rule of the scope so it inherits from its parent again. */
  resetScope: (companyId: string, scopeId: string, { force = false }: ForceOption = {}) =>
    getData(`${permBase(companyId)}/scopes/${enc(scopeId)}/rules${force ? '?force=true' : ''}`, scopeResetSchema, { method: 'DELETE' }),

  effective: (companyId: string, path: string) =>
    getData(`${permBase(companyId)}/effective?path=${enc(path)}`, effectiveAccessSchema),

  folders: (companyId: string, path: string) =>
    getData(`${permBase(companyId)}/folders?path=${enc(path)}`, repoFoldersSchema),
}

// ---------------------------------------------------------------------------
// Private folders (permission plan stage 3; shared/types/private-folders.ts)
// ---------------------------------------------------------------------------

export interface PrivateFolderSummary {
  scopeId: string
  path: string
  /** Department whose folder contains it, or null (company root). */
  departmentId: string | null
  /** Members who can read it (owners/admins included). */
  viewerCount: number
  /** Members who can edit it (owners/admins included). */
  editorCount: number
  createdAt: string
  createdBy: string | null
  createdByName: string | null
}

export interface PrivateFolderMember {
  userId: string
  name: string | null
  email: string | null
  role: string
  canWrite: boolean
  /** 'role' = owner/admin (always), 'rule' = named on the folder. */
  via: 'role' | 'rule'
}

export interface PrivateFolderDetail extends PrivateFolderSummary {
  members: PrivateFolderMember[]
}

export interface CreatePrivateFolderInput {
  /** Existing folder; '' = the company root (owner/admin only). */
  parentPath: string
  name: string
  /** Omitted = the creator + the department's managers. */
  viewers?: string[]
  /** Subset of viewers; omitted = every viewer. */
  editors?: string[]
}

const privBase = (companyId: string) => `/api/companies/${enc(companyId)}/private-folders`

export const privateFoldersApi = {
  /** owner/admin: all; managers: their departments'. */
  list: (companyId: string) => getData(privBase(companyId), privateFoldersSchema),

  get: (companyId: string, scopeId: string) => getData(`${privBase(companyId)}/${enc(scopeId)}`, privateFolderSchema),

  /** 409 FOLDER_NAME_UNAVAILABLE / OUTDATED_CLIENTS, 400 PARENT_NOT_FOUND / ALREADY_PRIVATE / INVALID_MEMBERS. */
  create: (companyId: string, input: CreatePrivateFolderInput, { force = false }: ForceOption = {}) =>
    getData(privBase(companyId), privateFolderSchema, { method: 'POST', body: force ? { ...input, force } : input }),

  updateMembers: (companyId: string, scopeId: string, viewers: string[], editors?: string[]) =>
    getData(`${privBase(companyId)}/${enc(scopeId)}/members`, privateFolderSchema, {
      method: 'PUT',
      body: editors ? { viewers, editors } : { viewers },
    }),

  /** 公開に戻す (owner/admin): the contents go to everyone. */
  makePublic: (companyId: string, scopeId: string) =>
    getData(`${privBase(companyId)}/${enc(scopeId)}/make-public`, makePublicSchema, { method: 'POST', body: {} }),

  /**
   * 削除 (owner/admin): the folder disappears from its viewers' PCs at their
   * next sync; the server keeps an archive of its repository for the operator.
   * `confirm` is the folder's name as typed (400 CONFIRMATION_REQUIRED otherwise).
   */
  remove: (companyId: string, scopeId: string, confirm: string) =>
    getData(`${privBase(companyId)}/${enc(scopeId)}?confirm=${enc(confirm)}`, deletePrivateFolderSchema, { method: 'DELETE' }),
}

/** DELETE /private-folders/:scopeId?confirm=<name> (shared/types/private-folders.ts). */
export interface DeletePrivateFolderResult {
  path: string
  archived: true
}

// ---------------------------------------------------------------------------
// 「預かり」: the holding place's review (shared/types/private-holding.ts; private-folders.md "Holding: review")
// ---------------------------------------------------------------------------

export type {
  HoldingCause,
  HoldingDiscardResult,
  HoldingEntryKind,
  HoldingFileStanding,
  HoldingReviewDetail,
  HoldingReviewFile,
  HoldingReviewItem,
  HoldingReviewList,
  HoldingTakeRequest,
  HoldingTakeResult,
} from '../../../shared/types/private-holding'
import type { HoldingTakeRequest } from '../../../shared/types/private-holding'

/** Which version of a held entry to download: as handed over, as the folder had it then, or as it is now. */
export type HoldingFileVersion = 'held' | 'base' | 'current'

/** A downloaded file: its bytes and the name the server gave it (the entry's own name). */
export interface DownloadedFile {
  blob: Blob
  name: string
}

/** How long a download may take (a held file can be 50 MB). */
const DOWNLOAD_TIMEOUT_MS = 120_000

const holdBase = (companyId: string) => `/api/companies/${enc(companyId)}/holding`

/** The name in `Content-Disposition: attachment; filename*=UTF-8''…` (the server's format), else `fallback`. */
export function attachmentName(header: string | null, fallback: string): string {
  const m = header ? /filename\*=UTF-8''([^;]+)/i.exec(header) : null
  if (!m) return fallback
  try {
    const name = decodeURIComponent(m[1]).split(/[\\/]/).pop() ?? ''
    return name.trim() === '' ? fallback : name
  } catch {
    return fallback
  }
}

export const holdingApi = {
  /** The items the caller may review (others are never listed). */
  list: (companyId: string) => getData(holdBase(companyId), holdingListSchema),

  /** Its entries and how each stands against the folder now. 404 for anyone who may not review it. */
  get: (companyId: string, itemId: string) => getData(`${holdBase(companyId)}/${enc(itemId)}`, holdingDetailSchema),

  /** 「フォルダに入れる」: the chosen entries as one change, as the caller; the rest is discarded with it. */
  take: (companyId: string, itemId: string, request: HoldingTakeRequest) =>
    getData(`${holdBase(companyId)}/${enc(itemId)}/take`, holdingTakeSchema, { method: 'POST', body: request }),

  /** 「捨てる」: the item and its contents go (the page asks first). */
  discard: (companyId: string, itemId: string) =>
    getData(`${holdBase(companyId)}/${enc(itemId)}/discard`, holdingDiscardSchema, { method: 'POST', body: {} }),

  /**
   * One entry's bytes (always a download, never shown in the page: the member's bytes are not trusted).
   * A refusal is an ApiError like any other call's.
   */
  download: async (companyId: string, itemId: string, idx: number, version: HoldingFileVersion, fallbackName: string): Promise<DownloadedFile> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS)
    try {
      const res = await fetch(`${API_BASE}${holdBase(companyId)}/${enc(itemId)}/files/${idx}?version=${version}`, {
        credentials: 'include',
        signal: controller.signal,
      })
      if (!res.ok) {
        let body: Record<string, unknown> | null = null
        try {
          const raw: unknown = JSON.parse(await res.text())
          body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
        } catch {
          body = null
        }
        throw new ApiError(res.status, typeof body?.error === 'string' ? body.error : `Request failed (${res.status})`, body)
      }
      const blob = await res.blob()
      return { blob, name: attachmentName(res.headers.get('Content-Disposition'), fallbackName) }
    } catch (err) {
      if (controller.signal.aborted) throw new ApiTimeoutError()
      throw err
    } finally {
      clearTimeout(timer)
    }
  },
}

// ---------------------------------------------------------------------------
// Push rejection history (owner / admin)
// ---------------------------------------------------------------------------

export interface PushRejectionRecord {
  id: string
  userId: string
  name: string | null
  email: string | null
  marker: string
  paths: string[]
  createdAt: string
}

export interface PushRejectionPage {
  total: number
  /** Every marker recorded for this company, for the filter. */
  markers: string[]
  rejections: PushRejectionRecord[]
}

export const pushRejectionsApi = {
  list: (companyId: string, q: { userId?: string; marker?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams()
    if (q.userId) params.set('userId', q.userId)
    if (q.marker) params.set('marker', q.marker)
    if (q.limit !== undefined) params.set('limit', String(q.limit))
    if (q.offset) params.set('offset', String(q.offset))
    const qs = params.toString()
    return getData(`/api/companies/${enc(companyId)}/push-rejections${qs ? `?${qs}` : ''}`, pushRejectionPageSchema)
  },
}

// ---------------------------------------------------------------------------
// The AI action log (monitoring M1; shared/types/agent-events.ts)
// ---------------------------------------------------------------------------

// One copy of these shapes: the server builds them from the same file, and
// server/tests/integration/admin-contract.test.ts checks its answers against
// the names below.
export type {
  AgentEventDailyCount,
  AgentEventPage,
  AgentEventQuery,
  AgentEventRecord,
  AgentEventRetentionPreview,
  AgentEventSettings,
  AgentEventSettingsChange,
  AgentEventSettingsUpdate,
  AgentEventSettingsValues,
  AgentEventSummary,
  AgentEventTarget,
  AgentEventViewer,
  AgentEventViewerMode,
  AgentEventViewers,
  AgentKind,
  GuardReason,
  SandboxImpact,
  SandboxMark,
  SensitiveLocation,
  ShownFileTarget,
  ToolCategory,
  ToolDecision,
  ToolOutcome,
} from '../../../shared/types/agent-events'

export const agentEventsApi = {
  /** Newest first; pass `nextCursor` back as `cursor` for older events. */
  list: (companyId: string, q: AgentEventQuery = {}) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(q)) {
      if (value !== undefined && value !== '') params.set(key, String(value))
    }
    const qs = params.toString()
    return getData(`/api/companies/${enc(companyId)}/agent-events${qs ? `?${qs}` : ''}`, agentEventPageSchema)
  },
  /** Counts per member and day; `tzOffsetMinutes` = minutes east of UTC (540 for Japan). */
  summary: (companyId: string, q: { from?: string; to?: string; tzOffsetMinutes?: number } = {}) => {
    const params = new URLSearchParams()
    if (q.from) params.set('from', q.from)
    if (q.to) params.set('to', q.to)
    if (q.tzOffsetMinutes !== undefined) params.set('tzOffsetMinutes', String(q.tzOffsetMinutes))
    const qs = params.toString()
    return getData(`/api/companies/${enc(companyId)}/agent-events/summary${qs ? `?${qs}` : ''}`, agentEventSummarySchema)
  },
  settings: (companyId: string) =>
    getData(`/api/companies/${enc(companyId)}/agent-events/settings`, agentEventSettingsSchema),
  updateSettings: (companyId: string, update: AgentEventSettingsUpdate) =>
    getData(`/api/companies/${enc(companyId)}/agent-events/settings`, agentEventSettingsSchema, { method: 'PUT', body: update }),
  /** How many events a retention of `days` would delete (confirm before shortening). */
  retentionPreview: (companyId: string, days: number) =>
    getData(`/api/companies/${enc(companyId)}/agent-events/settings/retention-preview?days=${days}`, agentEventRetentionPreviewSchema),
  /** What the AI sandbox blocks / would block, by host, skill and secret place (「AI の囲い」). */
  sandboxImpact: (companyId: string, q: { from?: string; to?: string } = {}) => {
    const params = new URLSearchParams()
    if (q.from) params.set('from', q.from)
    if (q.to) params.set('to', q.to)
    const qs = params.toString()
    return getData(`/api/companies/${enc(companyId)}/agent-events/sandbox${qs ? `?${qs}` : ''}`, sandboxImpactSchema)
  },
  /** Who would see the log under `mode`, with their scope (the settings card's live list). */
  viewers: (companyId: string, mode: AgentEventViewerMode) =>
    getData(`/api/companies/${enc(companyId)}/agent-events/viewers?mode=${enc(mode)}`, agentEventViewersSchema),
}

// ---------------------------------------------------------------------------
// AI sandbox (「AI の囲い」): shapes from shared/types/agent-sandbox.ts
// ---------------------------------------------------------------------------

export type {
  AgentSandboxChange,
  AgentSandboxOverride,
  AgentSandboxView,
} from '../../../shared/types/agent-sandbox'
export type { AgentSandboxMode, AgentSandboxSettings, AgentSandboxUnavailable } from '../../../shared/core/agent-sandbox'

import type { AgentSandboxMode, AgentSandboxSettings } from '../../../shared/core/agent-sandbox'

export const agentSandboxApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/agent-sandbox`, agentSandboxSchema),
  update: (companyId: string, settings: AgentSandboxSettings) =>
    getData(`/api/companies/${enc(companyId)}/agent-sandbox`, agentSandboxSchema, { method: 'PUT', body: settings }),
  /** A member's own mode (staged rollout); null = follow the company again. */
  setOverride: (companyId: string, userId: string, mode: AgentSandboxMode | null) =>
    getData(`/api/companies/${enc(companyId)}/agent-sandbox/overrides/${enc(userId)}`, agentSandboxSchema, { method: 'PUT', body: { mode } }),
}

// ---------------------------------------------------------------------------
// 「ブラウザ操作」 (agent-browser.md): shapes from shared/types/agent-browser.ts. Owners/admins.
// ---------------------------------------------------------------------------

export type { AgentBrowserChange, AgentBrowserOverride, AgentBrowserSignInsInput, AgentBrowserSitePartsInput, AgentBrowserView } from '../../../shared/types/agent-browser'
import type { AgentBrowserSignInsInput, AgentBrowserSitePartsInput } from '../../../shared/types/agent-browser'
export type { BrowserOperationLevel, BrowserOperationMode, BrowserOperationSettings } from '../../../shared/core/browser-operation'

import type { BrowserOperationMode, BrowserOperationSettings } from '../../../shared/core/browser-operation'

export const agentBrowserApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/agent-browser`, agentBrowserSchema),
  update: (companyId: string, settings: BrowserOperationSettings) =>
    getData(`/api/companies/${enc(companyId)}/agent-browser`, agentBrowserSchema, { method: 'PUT', body: settings }),
  /** A member's own mode; null = follow the company again. */
  setOverride: (companyId: string, userId: string, mode: BrowserOperationMode | null) =>
    getData(`/api/companies/${enc(companyId)}/agent-browser/overrides/${enc(userId)}`, agentBrowserSchema, { method: 'PUT', body: { mode } }),
  /** A saved site's 「詳しい設定」, whole (both lists empty: back to what the app carries). */
  setSiteParts: (companyId: string, parts: AgentBrowserSitePartsInput) =>
    getData(`/api/companies/${enc(companyId)}/agent-browser/site-parts`, agentBrowserSchema, { method: 'PUT', body: parts }),
  /** A saved site's 「ログインの時に移る先」, whole (none: removed). */
  setSignIns: (companyId: string, signIns: AgentBrowserSignInsInput) =>
    getData(`/api/companies/${enc(companyId)}/agent-browser/sign-ins`, agentBrowserSchema, { method: 'PUT', body: signIns }),
}

// ---------------------------------------------------------------------------
// 「ブラウザ操作に使う PC」 and 「使える人」 (agent-browser.md "This PC's registration", "Who may use a site"):
// shapes from shared/types/browser-devices.ts and browser-site-grants.ts. Owners/admins (others 403).
// ---------------------------------------------------------------------------

export type { BrowserDeviceState, BrowserDeviceView, BrowserDevicesList } from '../../../shared/types/browser-devices'
export type { BrowserPersonLevel, BrowserSiteGrantChange, BrowserSiteGrantsView } from '../../../shared/types/browser-site-grants'

export const browserPcsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/browser-devices`, browserDevicesSchema),
  /** 使えるようにする: from 確認待ち only. */
  enable: (companyId: string, deviceId: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-devices/${enc(deviceId)}/enable`, browserDeviceSchema, { method: 'POST' }),
  /** まとめて使えるようにする: every listed PC still 確認待ち, or none (a changed one: 409, read the list again). */
  enableMany: (companyId: string, deviceIds: string[]) =>
    getData(`/api/companies/${enc(companyId)}/browser-devices-enable`, browserDevicesEnabledSchema, { method: 'POST', body: { deviceIds } }),
  /** 止める: final (the member registers again to use the PC again). */
  revoke: (companyId: string, deviceId: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-devices/${enc(deviceId)}/revoke`, browserDeviceSchema, { method: 'POST' }),
}

export type { BrowserRunSend, BrowserRunsList, BrowserRunView } from '../../../shared/types/browser-runs'

/** 「だれがどのサイトを使ったか」: the AI's runs in the members' browsers (owner/admin see everyone's; read only). */
export const browserRunsApi = {
  list: (companyId: string, query: { user?: string; host?: string; from?: string; to?: string } = {}) => {
    const search = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined)).toString()
    return getData(`/api/companies/${enc(companyId)}/browser-runs${search ? `?${search}` : ''}`, browserRunsSchema)
  },
}

export type { BrowserRecordingDetail, BrowserRecordingSummary, BrowserRecordingsList } from '../../../shared/types/browser-recordings'

/** 「ブラウザ操作の記録」: what members recorded and sent (owner/admin see every one; never given to the AI). */
export const browserRecordingsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/browser-recordings`, browserRecordingsSchema),
  get: (companyId: string, recordingId: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-recordings/${enc(recordingId)}`, browserRecordingSchema),
  /** Deleted with its content, at once. */
  remove: (companyId: string, recordingId: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-recordings/${enc(recordingId)}`, browserRecordingDeletedSchema, { method: 'DELETE' }),
}

import type { BrowserSkillMarkBody } from '../../../shared/types/browser-skills'
export type { BrowserSkillApprovalMode, BrowserSkillMarkBody, BrowserSkillStatus, BrowserSkillStepsView, BrowserSkillView, BrowserSkillsView } from '../../../shared/types/browser-skills'

/**
 * 「Skill の承認」: the company's and departments' Skills with a browser declaration; approve exactly the version seen, or
 * take it back. `skill` is the Skill's path (`BrowserSkillView.path`): two departments may each have a Skill of one name.
 */
export const browserSkillsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/browser-skill-approvals`, browserSkillsSchema),
  approve: (companyId: string, body: { skill: string; declarationHash: string; files: string; mode: 'per_run' | 'pre_approved' }) =>
    getData(`/api/companies/${enc(companyId)}/browser-skill-approvals`, browserSkillSchema, { method: 'POST', body }),
  revoke: (companyId: string, skill: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-skill-approvals/revoke`, browserSkillRevokedSchema, { method: 'POST', body: { skill } }),
  /** 「表で見て、まとめて押してよい」 for one write a person sends; `undoWords` null takes it off. */
  mark: (companyId: string, body: BrowserSkillMarkBody) =>
    getData(`/api/companies/${enc(companyId)}/browser-skill-approvals/marks`, browserSkillSchema, { method: 'POST', body: { ...body } }),
  /** Its steps now, who changed them when, and the steps its approval saw. */
  steps: (companyId: string, skill: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-skill-approvals?steps=${encodeURIComponent(skill)}`, browserSkillStepsSchema),
}

export type { BrowserSkillRequestView } from '../../../shared/types/browser-skill-requests'

/**
 * 「会社で使えるようにする」: members' Skill drafts asked to become company Skills. Approving writes the Skill and approves it
 * in one press (the server writes exactly the texts shown); declining writes nothing.
 */
export const browserSkillRequestsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/browser-skill-requests`, browserSkillRequestsSchema),
  approve: (companyId: string, requestId: string, mode: 'per_run' | 'pre_approved') =>
    getData(`/api/companies/${enc(companyId)}/browser-skill-requests/${enc(requestId)}/approve`, browserSkillRequestSchema, { method: 'POST', body: { mode } }),
  decline: (companyId: string, requestId: string) =>
    getData(`/api/companies/${enc(companyId)}/browser-skill-requests/${enc(requestId)}/decline`, browserSkillRequestSchema, { method: 'POST', body: {} }),
}

export type { BrowserBlockedHostItem, BrowserBlockedHostsView } from '../../../shared/types/browser-blocked-hosts'

/**
 * 「外部の読み込み先」 the members' windows refused, waiting for an owner / admin: ［追加する］ puts the host into that
 * site's 「詳しい設定」 (a program's host also as 「プログラムも読み込む」), ［追加しない］ keeps it out for good.
 */
export const browserBlockedHostsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/agent-browser/blocked-hosts`, browserBlockedHostsSchema),
  /** `kind` as the row showed it: a host that became a program meanwhile is refused (its warning was not seen). */
  decide: (companyId: string, body: { site: string; host: string; kind: 'script' | 'part'; add: boolean }) =>
    getData(`/api/companies/${enc(companyId)}/agent-browser/blocked-hosts/decide`, browserBlockedHostsSchema, {
      method: 'POST', body: { site: body.site, host: body.host, kind: body.kind, add: body.add },
    }),
}

export const browserPeopleApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/browser-site-grants`, browserSiteGrantsSchema),
  /** One person × one registered site: 使わない / 見るだけ / 変えてよい (the site's level caps it). */
  set: (companyId: string, userId: string, change: BrowserSiteGrantChange) =>
    getData(`/api/companies/${enc(companyId)}/browser-site-grants/${enc(userId)}`, browserSiteGrantsSchema, {
      method: 'PUT',
      body: { host: change.host, level: change.level },
    }),
}

// ---------------------------------------------------------------------------
// 「気になる動き」 (security-alerts.md): shapes from shared/types/security-alerts.ts. Owners/admins.
// ---------------------------------------------------------------------------

export type { SecurityAlertSettings, SecurityAlertView, SecurityAlertsView } from '../../../shared/types/security-alerts'

export const securityAlertsApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/security-alerts`, securityAlertsSchema),
  setSlackDm: (companyId: string, slackDm: boolean) =>
    getData(`/api/companies/${enc(companyId)}/security-alerts/settings`, securityAlertSettingsSchema, { method: 'PUT', body: { slackDm } }),
}

// ---------------------------------------------------------------------------
// 「気づきの数」 (notifications.md "気づき"): shapes from shared/types/insights.ts. Owners/admins; per-kind day
// totals only, days and kinds with 5 members or more (the server leaves the rest out).
// ---------------------------------------------------------------------------

export type { InsightCountRow, InsightCountsAnswer } from '../../../shared/types/insights'

export const insightCountsApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/insight-counts`, insightCountsSchema),
}

// ---------------------------------------------------------------------------
// 「もう一方の AI に聞く」 (chat-and-agents.md "Asking the other AI"): shapes from
// shared/types/second-opinion.ts. Owners/admins; the apps enforce it.
// ---------------------------------------------------------------------------

export type { SecondOpinionView } from '../../../shared/types/second-opinion'

export const secondOpinionApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/second-opinion`, secondOpinionSchema),
  update: (companyId: string, allowed: boolean) =>
    getData(`/api/companies/${enc(companyId)}/second-opinion`, secondOpinionSchema, { method: 'PUT', body: { allowed } }),
}

// ---------------------------------------------------------------------------
// 「送ったメールを見られる人」 (outbound-mail.md "Who reads a sent mail"): shapes from
// shared/types/mail-visibility.ts. Owners/admins; widening needs `confirmWiden` (the screen asks first).
// ---------------------------------------------------------------------------

import type { MailVisibility } from '../../../shared/core/mail-visibility'
export type { MailVisibilityView } from '../../../shared/types/mail-visibility'

export const mailVisibilityApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/mail-visibility`, mailVisibilitySchema),
  update: (companyId: string, level: MailVisibility, confirmWiden: boolean) =>
    getData(`/api/companies/${enc(companyId)}/mail-visibility`, mailVisibilitySchema, { method: 'PUT', body: { level, ...(confirmWiden ? { confirmWiden: true } : {}) } }),
}

// ---------------------------------------------------------------------------
// 「記録とやることの一覧を使う」 (records.md "Off per company"): the per-company switch, owners/admins.
// Turning it off deletes nothing; the app's やること・来た連絡・議事録・案件 stop until it is on again.
// ---------------------------------------------------------------------------

export type { RecordSettings } from '../../../shared/types/records'

export const recordSettingsApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/records/settings`, recordSettingsSchema),
  update: (companyId: string, enabled: boolean) =>
    getData(`/api/companies/${enc(companyId)}/records/settings`, recordSettingsSchema, { method: 'PUT', body: { enabled } }),
}

// ---------------------------------------------------------------------------
// 「使う機能」 (records.md "Features on and off"): the five feature switches, every member reads,
// owners/admins change one at a time. Turning one off deletes nothing: its records stay, 見るだけ.
// ---------------------------------------------------------------------------

export type { FeaturesView } from '../../../shared/types/features'
export type { CompanyFeatures, FeatureId } from '../../../shared/core/features'

import type { FeatureId } from '../../../shared/core/features'

export const featuresApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/features`, featuresSchema),
  set: (companyId: string, feature: FeatureId, on: boolean) =>
    getData(`/api/companies/${enc(companyId)}/features`, featuresSchema, { method: 'PUT', body: { feature, on } }),
}

// 「使う記録」 (tasks.md "Each member's record switches"): what a member who never chose starts with. Not a permission.
export type { RecordSwitchDefaults } from '../../../shared/types/record-switches'
export type { RecordSwitch, RecordSwitchValue } from '../../../shared/core/record-switches'

import type { RecordSwitch, RecordSwitchValue } from '../../../shared/core/record-switches'

export const recordSwitchDefaultsApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/record-switch-defaults`, recordSwitchDefaultsSchema),
  set: (companyId: string, which: RecordSwitch, value: RecordSwitchValue) =>
    getData(`/api/companies/${enc(companyId)}/record-switch-defaults`, recordSwitchDefaultsSchema, { method: 'PUT', body: { switch: which, value } }),
}

// 会社が必須にする仕事 (tasks.md "Automatic work"): runs for a member whose 「使う記録」 is off. Owner / admin only.
export type { RequiredWorkView, RequiredWorkItem } from '../../../shared/types/record-switches'

export const requiredWorkApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/required-work`, requiredWorkSchema),
  set: (companyId: string, kind: 'job' | 'plugin-step', id: string, required: boolean) =>
    getData(`/api/companies/${enc(companyId)}/required-work`, requiredWorkSchema, { method: 'PUT', body: { kind, id, required } }),
}

export type { RecordUseView } from '../../../shared/types/record-switches'
export type { RecordUse } from '../../../shared/core/record-use'

import type { RecordUse } from '../../../shared/core/record-use'

/** 「使う機能」's one choice per kind (owner/admin): the server writes the feature and the 最初の値 together. */
export const recordUseApi = {
  choose: (companyId: string, which: RecordSwitch, use: RecordUse) =>
    getData(`/api/companies/${enc(companyId)}/record-use`, recordUseSchema, { method: 'PUT', body: { switch: which, use } }),
}

// ---------------------------------------------------------------------------
// Emergency stop (「AI の緊急停止」, M2): shapes from shared/types/agent-stop.ts
// ---------------------------------------------------------------------------

export type {
  AgentStopEntry,
  AgentStopRequest,
  AgentStopToolKind,
  AgentStopUnsupportedMember,
  AgentStopView,
} from '../../../shared/types/agent-stop'

import type { AgentStopRequest } from '../../../shared/types/agent-stop'

export const agentStopApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/agent-stops`, agentStopSchema),
  stop: (companyId: string, request: AgentStopRequest) =>
    getData(`/api/companies/${enc(companyId)}/agent-stops`, agentStopSchema, { method: 'POST', body: request }),
  release: (companyId: string, stopId: string) =>
    getData(`/api/companies/${enc(companyId)}/agent-stops/${enc(stopId)}`, agentStopSchema, { method: 'DELETE' }),
}

// ---------------------------------------------------------------------------
// Invitations
// ---------------------------------------------------------------------------

export interface Invitation {
  id: string
  companyId: string
  companyName: string
  token: string
  role: Role
  createdBy: string
  createdByName: string | null
  createdByEmail: string | null
  usedBy: string | null
  usedByName: string | null
  usedByEmail: string | null
  usedAt: string | null
  expiresAt: string
  createdAt: string
  isExpired: boolean
  isUsed: boolean
  /** The departments the invitee will belong to (所属) once they accept; [] = none chosen. */
  departmentIds: string[]
}

/** POST /companies/:id/invitations (201): the new link only — no creator/use details yet. */
export type CreatedInvitation = Pick<Invitation, 'id' | 'token' | 'companyId' | 'companyName' | 'role' | 'expiresAt' | 'createdAt' | 'departmentIds'>

/** GET /invitations/:token (public): what the invitation page shows before an account exists. */
export interface InvitationPreview {
  companyName: string
  role: Role
  expiresAt: string
  /** Who created the link (name, else email); null when that account is gone. */
  inviterName: string | null
  /** The 所属 departments' names. */
  departmentNames: string[]
}

export const invitationsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/invitations`, invitationsSchema),

  create: (companyId: string, role: 'admin' | 'member' = 'member', expiresInDays: number = 7, departmentIds: string[] = []) =>
    getData(`/api/companies/${enc(companyId)}/invitations`, createdInvitationSchema, {
      method: 'POST',
      body: { role, expiresInDays, departmentIds },
    }),

  delete: (companyId: string, invitationId: string) =>
    apiClient<{ success: boolean }>(`/api/companies/${enc(companyId)}/invitations/${enc(invitationId)}`, {
      method: 'DELETE',
    }),

  validate: (token: string) =>
    getData(`/api/invitations/${enc(token)}`, invitationValidateSchema),

  accept: (token: string) =>
    getData(`/api/invitations/${enc(token)}/accept`, invitationAcceptSchema, {
      method: 'POST',
    }),
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------

export interface Department {
  id: string
  companyId: string
  parentId: string | null
  name: string
  nameEn: string | null
  folder: string
  icon: string
  color: string
  description: string | null
  sortOrder: number
  isActive: boolean
  createdAt: string
  updatedAt: string
  createdBy: string | null
}

export interface CreateDepartmentInput {
  name: string
  nameEn?: string
  folder: string
  icon?: string
  color?: string
  description?: string
}

export interface UpdateDepartmentInput {
  name?: string
  nameEn?: string | null
  folder?: string
  icon?: string
  color?: string
  description?: string | null
}

export interface DepartmentManager {
  userId: string
  name: string | null
  email: string | null
}

/** 「Skill を直せる人」: the whole company's list and each department's that has someone on it. */
export interface SkillEditors {
  /** 「全員が直せる」: everyone with write access; the lists are kept and count again when it goes off. */
  everyone: boolean
  company: DepartmentManager[]
  departments: Array<{ departmentId: string; editors: DepartmentManager[] }>
}

export const skillEditorsApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/skill-editors`, skillEditorsSchema),

  setEveryone: (companyId: string, everyone: boolean) =>
    getData(`/api/companies/${enc(companyId)}/skill-editors/everyone`, skillEditorsSchema, { method: 'PUT', body: { everyone } }),

  /** Replace one list; `departmentId` null: the whole company. */
  set: (companyId: string, departmentId: string | null, userIds: string[]) =>
    getData(`/api/companies/${enc(companyId)}/skill-editors`, skillEditorsSchema, {
      method: 'PUT',
      body: { departmentId, userIds },
    }),
}

export type { MemberGroup, MemberGroupsView } from '../../../shared/types/groups'

const groupsBase = (companyId: string) => `/api/companies/${enc(companyId)}/groups`

/** 見える人のまとまり (owners and admins). A group holds exactly the members put in it. */
export const groupsApi = {
  list: (companyId: string) => getData(groupsBase(companyId), memberGroupsSchema),

  create: (companyId: string, name: string, userIds: string[] = []) =>
    getData(groupsBase(companyId), memberGroupSchema, { method: 'POST', body: { name, userIds } }),

  rename: (companyId: string, groupId: string, name: string) =>
    getData(`${groupsBase(companyId)}/${enc(groupId)}`, memberGroupSchema, { method: 'PATCH', body: { name } }),

  setMembers: (companyId: string, groupId: string, userIds: string[]) =>
    getData(`${groupsBase(companyId)}/${enc(groupId)}/members`, memberGroupSchema, { method: 'PUT', body: { userIds } }),

  /** 409 GROUP_IN_USE (with `places`) while a place's rules name it. */
  delete: (companyId: string, groupId: string) =>
    getData(`${groupsBase(companyId)}/${enc(groupId)}`, groupDeletedSchema, { method: 'DELETE' }),
}

export type {
  ShelfHistoryEntry, ShelfItemView, ShelfKind, ShelfListView, ShelfPublishResult, ShelfRequestContent, ShelfRequestDecided, ShelfRequestView,
  ShelfRequestsView, ShelfVersionView, ShelfVersionsView,
} from '../../../shared/types/skill-shelf'

const shelfBase = (companyId: string) => `/api/companies/${enc(companyId)}/skill-shelf`

/**
 * 会社の Skill (a company without the shared folder; plugins.md "The Skill shelf"). The list holds
 * what the caller may read; publishing new content is the desktop app's. 409
 * SHELF_VERSION_CHANGED when someone changed it first; 403 SHELF_NOT_ALLOWED.
 */
export const skillShelfApi = {
  list: (companyId: string) => getData(shelfBase(companyId), shelfListSchema),

  versions: (companyId: string, itemId: string) =>
    getData(`${shelfBase(companyId)}/${enc(itemId)}/versions`, shelfVersionsSchema),

  restore: (companyId: string, itemId: string, version: string, expectedVersion: string | null) =>
    getData(`${shelfBase(companyId)}/${enc(itemId)}/restore`, shelfPublishResultSchema, { method: 'POST', body: { version, expectedVersion } }),

  unpublish: (companyId: string, itemId: string, expectedVersion: string | null) =>
    getData(`${shelfBase(companyId)}/${enc(itemId)}/unpublish`, shelfPublishResultSchema, { method: 'POST', body: { expectedVersion } }),

  /** Owners and admins: remove an old version (never the current one, 409 SHELF_VERSION_IS_CURRENT). */
  removeVersion: (companyId: string, itemId: string, version: string) =>
    getData(`${shelfBase(companyId)}/${enc(itemId)}/versions/${enc(version)}`, shelfVersionsSchema, { method: 'DELETE' }),

  /** Owners and admins: remove an item that is taken off, with its versions (409 SHELF_ITEM_PUBLISHED otherwise). */
  removeItem: (companyId: string, itemId: string) =>
    getData(`${shelfBase(companyId)}/${enc(itemId)}`, shelfRemovedSchema, { method: 'DELETE' }),

  /** 「公開のお願い」: the caller's own requests and those they may decide (places they read only). */
  requests: (companyId: string) => getData(`${shelfBase(companyId)}-requests`, shelfRequestsSchema),

  /** A pending request's files (409 SHELF_REQUEST_DECIDED once decided). */
  requestFiles: (companyId: string, requestId: string) =>
    getData(`${shelfBase(companyId)}-requests/${enc(requestId)}/files`, shelfRequestContentSchema),

  /**
   * 公開する: published as a new version. `requestVersion` is the version of the request's files the
   * page showed (409 SHELF_REQUEST_CHANGED when they are not what is there now; 409
   * SHELF_VERSION_CHANGED when the item changed since the page saw it; 400 SHELF_OUTPUTS_INSIDE
   * `{ paths }` when files look like outputs — sent again with `withoutOutputs` (外して出す) they are left out).
   */
  publishRequest: (companyId: string, requestId: string, requestVersion: string, expectedVersion: string | null, withoutOutputs = false) =>
    getData(`${shelfBase(companyId)}-requests/${enc(requestId)}/publish`, shelfRequestDecidedSchema, {
      method: 'POST',
      body: { requestVersion, expectedVersion, ...(withoutOutputs ? { withoutOutputs: true } : {}) },
    }),

  /** 見送る, with a short reason or none (`requestVersion` as for 公開する). */
  declineRequest: (companyId: string, requestId: string, requestVersion: string, reason: string) =>
    getData(`${shelfBase(companyId)}-requests/${enc(requestId)}/decline`, shelfRequestDecidedSchema, { method: 'POST', body: { requestVersion, reason } }),
}

const deptBase = (companyId: string) => `/api/companies/${enc(companyId)}/departments`

export const departmentsApi = {
  list: (companyId: string) => getData(`${deptBase(companyId)}?flat=true`, departmentsSchema),

  create: (companyId: string, data: CreateDepartmentInput) =>
    getData(deptBase(companyId), departmentSchema, { method: 'POST', body: data }),

  update: (companyId: string, departmentId: string, data: UpdateDepartmentInput) =>
    getData(`${deptBase(companyId)}/${enc(departmentId)}`, departmentSchema, { method: 'PUT', body: data }),

  delete: (companyId: string, departmentId: string) =>
    apiClient<{ success: boolean; deletedFiles?: number; deletedFolders?: number }>(
      `${deptBase(companyId)}/${enc(departmentId)}`,
      { method: 'DELETE' }
    ),

  reorder: (companyId: string, items: Array<{ id: string; sortOrder: number }>) =>
    apiClient<{ success: boolean }>(`${deptBase(companyId)}/reorder`, { method: 'POST', body: { items } }),

  stats: (companyId: string, departmentId: string) =>
    getData(
      `${deptBase(companyId)}/${enc(departmentId)}/stats`, departmentStatsSchema
    ),

  /** Register top-level folders that exist in the repository but not as departments. */
  sync: (companyId: string) =>
    apiClient<{ success: boolean; added: number; removed: number }>(`${deptBase(companyId)}/sync`, {
      method: 'POST',
    }),

  getManagers: (companyId: string, departmentId: string) =>
    getData(`${deptBase(companyId)}/${enc(departmentId)}/managers`, managersSchema),

  /**
   * Replace the managers. `expectedUserIds` is the list the admin saw: when
   * someone changed it since, the server writes nothing and answers 409
   * `MANAGERS_CHANGED` with today's list (`body.managers`).
   */
  setManagers: (companyId: string, departmentId: string, userIds: string[], expectedUserIds: string[]) =>
    getData(`${deptBase(companyId)}/${enc(departmentId)}/managers`, managersSchema, {
      method: 'PUT',
      body: { userIds, expectedUserIds },
    }),

  /**
   * Who belongs to the department (所属する部署). In a department created since
   * 2026-11-06 they are the ones who may edit its files (everyone else reads).
   */
  getMembers: (companyId: string, departmentId: string) =>
    getData(`${deptBase(companyId)}/${enc(departmentId)}/members`, departmentMembersSchema),

  /**
   * Owner/admin, or a manager of this department; replaces the set. Someone
   * losing edit access on an outdated app → 409 OUTDATED_CLIENTS
   * (outdatedClientsOf); `force` is for owners/admins.
   */
  setMembers: (companyId: string, departmentId: string, userIds: string[], { force = false }: ForceOption = {}) =>
    getData(`${deptBase(companyId)}/${enc(departmentId)}/members`, departmentMembersSchema, {
      method: 'PUT',
      body: force ? { userIds, force: true } : { userIds },
    }),

  /** Every member's departments at once (所属), and 所属なし for owner/admin. */
  memberships: (companyId: string) =>
    getData(`/api/companies/${enc(companyId)}/department-memberships`, departmentMembershipsSchema),

  /** 「このままでよい」 from 「部署」 (owner/admin): this member is not asked about again; answers the memberships. */
  keepWithoutDepartment: (companyId: string, userId: string) =>
    getData(`/api/companies/${enc(companyId)}/without-department-ok`, departmentMembershipsSchema, { method: 'PUT', body: { userId } }),

  /**
   * Owner/admin: one person put in `add` and taken out of `remove`, each department as it is now on the server (the
   * 所属 dialog; departments not named are left alone). 409 OUTDATED_CLIENTS as `setMembers`; `force` for the same.
   */
  setBelonging: (companyId: string, userId: string, change: { add: string[]; remove: string[] }, { force = false }: ForceOption = {}) =>
    getData(`/api/companies/${enc(companyId)}/department-memberships/${enc(userId)}`, departmentBelongingSchema, {
      method: 'PUT',
      body: force ? { ...change, force: true } : change,
    }),
}

// ---------------------------------------------------------------------------
// Task settings (やることの一覧の設定) and department membership: shapes from
// shared/types/task-settings.ts, rules in shared/core/task-settings.ts.
// ---------------------------------------------------------------------------

export type { DepartmentAddHeldBack, DepartmentBelonging, DepartmentMember, DepartmentMembershipsView, DepartmentMembersView, TaskSettingsView } from '../../../shared/types/task-settings'
export type { CompanyHoliday, ReplyRule, TaskSettings } from '../../../shared/core/task-settings'

import type { TaskSettings } from '../../../shared/core/task-settings'

export const taskSettingsApi = {
  /** Every member reads; canEdit says whether the caller may change them. */
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/task-settings`, taskSettingsSchema),
  /** Owner/admin: the whole document. */
  update: (companyId: string, settings: TaskSettings) =>
    getData(`/api/companies/${enc(companyId)}/task-settings`, taskSettingsSchema, { method: 'PUT', body: settings }),
}

// The intake settings (来た連絡の細かい決まり, inbox.md): shapes from shared/types/inbox.ts,
// rules in shared/core/intake-settings.ts.
export type { InboxSettingsView } from '../../../shared/types/inbox'
export type { IntakeSettings, SharedAddress } from '../../../shared/core/intake-settings'

import type { IntakeSettings } from '../../../shared/core/intake-settings'

// What one meeting's reading made twice (minutes.md "Outputs made once"): owner/admin list them and
// merge (each duplicate cancelled / retracted with a note naming the kept one; nothing is deleted).
export type { MeetingDuplicateGroup, MeetingDuplicates, MeetingDuplicatesMerged } from '../../../shared/types/meeting-outputs'

export const meetingDuplicatesApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/records/meeting-duplicates`, meetingDuplicatesSchema),
  merge: (companyId: string, keepId: string, duplicateIds: string[]) =>
    getData(`/api/companies/${enc(companyId)}/records/meeting-duplicates/merge`, meetingDuplicatesMergedSchema, { method: 'POST', body: { keepId, duplicateIds } }),
}

export const inboxSettingsApi = {
  /** Every member reads; canEdit says whether the caller may change them. */
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/inbox-settings`, inboxSettingsSchema),
  /** Owner/admin: the whole document. */
  update: (companyId: string, settings: IntakeSettings) =>
    getData(`/api/companies/${enc(companyId)}/inbox-settings`, inboxSettingsSchema, { method: 'PUT', body: settings }),
}

// ---------------------------------------------------------------------------
// Absence and the delegate (不在・代わりの人): shapes from shared/types/absences.ts,
// rules in shared/core/absences.ts. The member, owner/admin, or a manager of a
// department the member belongs to.
// ---------------------------------------------------------------------------

export type { AbsenceCreated, AbsenceCreateRequest, AbsenceView, CoveringView, MemberAbsencesView } from '../../../shared/types/absences'

import type { AbsenceCreateRequest } from '../../../shared/types/absences'

export const absencesApi = {
  /** Absences of `userId` that have not ended yet, soonest first. */
  list: (companyId: string, userId: string) =>
    getData(`/api/companies/${enc(companyId)}/absences?userId=${enc(userId)}`, memberAbsencesSchema),
  /** 400 / 409 carry a Japanese `error` meant to be shown as is. */
  create: (companyId: string, body: AbsenceCreateRequest & { userId: string }) =>
    getData(`/api/companies/${enc(companyId)}/absences`, absenceCreatedSchema, { method: 'POST', body }),
  remove: (companyId: string, absenceId: string) =>
    getData(`/api/companies/${enc(companyId)}/absences/${enc(absenceId)}`, absenceRemovedSchema, { method: 'DELETE' }),
}

// ---------------------------------------------------------------------------
// API keys (key broker, 「API キー」): shapes from shared/types/key-broker.ts.
// Write-only: a key's value is sent to the server and never comes back.
// ---------------------------------------------------------------------------

export type {
  BrokerChange,
  BrokerChangeDetail,
  BrokerKeyCheck,
  BrokerKeyCreate,
  BrokerKeySnapshot,
  BrokerKeySummary,
  BrokerKeyUpdate,
  BrokerKeyUser,
  BrokerRelayServiceSave,
  BrokerServiceSetting,
  BrokerServiceView,
  BrokerSettings,
  BrokerView,
} from '../../../shared/types/key-broker'
export type {
  BrokerAudience,
  BrokerCaps,
  BrokerDestinations,
  BrokerKeyCheckResult,
  BrokerKeyRule,
  BrokerKeyStatus,
  BrokerRelayDefinition,
  BrokerServiceCategory,
  BrokerStatusReason,
} from '../../../shared/core/key-broker'

import type { BrokerDefaultKeyChoice, BrokerKeyCreate, BrokerKeyUpdate, BrokerOwnKeysSwitch, BrokerRelayServiceSave, BrokerServiceSetting } from '../../../shared/types/key-broker'

export const keyBrokerApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/broker`, brokerSchema),
  create: (companyId: string, key: BrokerKeyCreate) =>
    getData(`/api/companies/${enc(companyId)}/broker/keys`, brokerSchema, { method: 'POST', body: key }),
  replaceSecret: (companyId: string, keyId: string, secret: string) =>
    getData(`/api/companies/${enc(companyId)}/broker/keys/${enc(keyId)}/secret`, brokerSchema, { method: 'PUT', body: { secret } }),
  update: (companyId: string, keyId: string, update: BrokerKeyUpdate) =>
    getData(`/api/companies/${enc(companyId)}/broker/keys/${enc(keyId)}`, brokerSchema, { method: 'PATCH', body: update }),
  remove: (companyId: string, keyId: string) =>
    getData(`/api/companies/${enc(companyId)}/broker/keys/${enc(keyId)}`, brokerSchema, { method: 'DELETE' }),
  setService: (companyId: string, service: string, setting: BrokerServiceSetting) =>
    getData(`/api/companies/${enc(companyId)}/broker/services/${enc(service)}`, brokerSchema, { method: 'PUT', body: setting }),
  /** The one switch 「メンバーが自分の鍵を使ってよい」 for a service whose destination is known (the server sets rule and hosts). */
  setOwnKeys: (companyId: string, service: string, allowed: boolean) =>
    getData(`/api/companies/${enc(companyId)}/broker/services/${enc(service)}/own-keys`, brokerSchema, { method: 'PUT', body: { allowed } satisfies BrokerOwnKeysSwitch }),
  /** 「このサービスは、この鍵を使う」: which company key the service uses when several exist (null: none chosen). */
  setDefaultKey: (companyId: string, service: string, keyId: string | null) =>
    getData(`/api/companies/${enc(companyId)}/broker/services/${enc(service)}/default-key`, brokerSchema, { method: 'PUT', body: { keyId } satisfies BrokerDefaultKeyChoice }),
  /** A generic service (K9): register or change its destination and how the key travels. */
  saveRelayService: (companyId: string, service: string, definition: BrokerRelayServiceSave) =>
    getData(`/api/companies/${enc(companyId)}/broker/relay-services/${enc(service)}`, brokerSchema, { method: 'PUT', body: definition }),
  removeRelayService: (companyId: string, service: string) =>
    getData(`/api/companies/${enc(companyId)}/broker/relay-services/${enc(service)}`, brokerSchema, { method: 'DELETE' }),
  setMemberKeysAllowed: (companyId: string, memberKeysAllowed: boolean) =>
    getData(`/api/companies/${enc(companyId)}/broker/settings`, brokerSchema, { method: 'PUT', body: { memberKeysAllowed } }),
  /** Emergency stop: every key disabled and every live token revoked, now. */
  stopAll: (companyId: string) => getData(`/api/companies/${enc(companyId)}/broker/stop-all`, brokerSchema, { method: 'POST' }),
  /** The relay's exception: hosts allowed to resolve to an internal address. */
  setInternalHosts: (companyId: string, internalHosts: string[]) =>
    getData(`/api/companies/${enc(companyId)}/broker/settings`, brokerSchema, { method: 'PUT', body: { internalHosts } }),
}

// ---------------------------------------------------------------------------
// Connections to outside systems (「つなぎ先」, connector plugins, milestone 3):
// shapes from shared/types/plugins.ts. Owner/admin only. No answer holds a
// key value: an install names its key by id (the page shows the key's last 4
// characters from GET /broker).
// ---------------------------------------------------------------------------

export type {
  PluginAudiencePreview,
  PluginAudienceSubject,
  PluginAudienceView,
  ImportObjectReport,
  ImportReport,
  PluginDetail,
  PluginFieldPolicyView,
  PluginInstallView,
  PluginListItem,
  PluginMappingCheck,
  PluginOperationView,
  PluginPackageView,
  PluginProblem,
  PluginReadScopeView,
  PluginMoneyBatchesView,
  PluginSheetsView,
  SheetAudienceVerdict,
  SheetOpenersView,
  SheetDestinationView,
  PluginRolesView,
  PluginStepSkillsView,
  PluginStepJobsView,
  StepJobView,
} from '../../../shared/types/plugins'
export type { FieldPolicy } from '../../../shared/core/plugins'

import type { PluginAudienceSubject, PluginReadScopeView } from '../../../shared/types/plugins'

const pluginPath = (companyId: string, pluginId: string) => `/api/companies/${enc(companyId)}/plugins/${enc(pluginId)}`

export const pluginsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/plugins`, pluginListSchema),
  get: (companyId: string, pluginId: string) => getData(pluginPath(companyId, pluginId), pluginSchema),
  /** Install (first time) or choose another version / key. */
  install: (companyId: string, pluginId: string, version: string, keyId: string | null) =>
    getData(pluginPath(companyId, pluginId), pluginSchema, { method: 'PUT', body: { version, keyId } }),
  setEnabled: (companyId: string, pluginId: string, enabled: boolean) =>
    getData(`${pluginPath(companyId, pluginId)}/enabled`, pluginSchema, { method: 'PUT', body: { enabled } }),
  /** Who may read the outside system through the relay (departments / members; empty = nobody). */
  setReadScope: (companyId: string, pluginId: string, scope: PluginReadScopeView) =>
    getData(`${pluginPath(companyId, pluginId)}/read-scope`, pluginSchema, { method: 'PUT', body: scope }),
  /** 「見られる人」 of a business's records (owner/admin). */
  audience: (companyId: string, pluginId: string) => getData(`${pluginPath(companyId, pluginId)}/audience`, pluginAudienceSchema),
  /** What saving that choice would do; changes nothing. */
  previewAudience: (companyId: string, pluginId: string, subjects: PluginAudienceSubject[]) =>
    getData(`${pluginPath(companyId, pluginId)}/audience/preview`, pluginAudiencePreviewSchema, { method: 'POST', body: { subjects } }),
  /** `revision`: the one the screen was read with; someone saved meanwhile → 409 PLUGIN_AUDIENCE_CHANGED. */
  saveAudience: (companyId: string, pluginId: string, subjects: PluginAudienceSubject[], revision: number) =>
    getData(`${pluginPath(companyId, pluginId)}/audience`, pluginAudienceSchema, { method: 'PUT', body: { subjects, revision } }),
  /** A new mapping version; `acknowledgeAuto` = the fields the admin confirmed trigger no HubSpot workflow. */
  saveMapping: (companyId: string, pluginId: string, text: string, acknowledgeAuto: string[] = []) =>
    getData(`${pluginPath(companyId, pluginId)}/mapping`, pluginSchema, { method: 'PUT', body: { text, acknowledgeAuto } }),
  restoreMapping: (companyId: string, pluginId: string, version: number, acknowledgeAuto: string[] = []) =>
    getData(`${pluginPath(companyId, pluginId)}/mapping/restore`, pluginSchema, { method: 'POST', body: { version, acknowledgeAuto } }),
  /** 「HubSpot に聞いて確かめる」: the text being edited (or the mapping in force) against the outside property list. */
  checkMapping: (companyId: string, pluginId: string, text?: string) =>
    getData(`${pluginPath(companyId, pluginId)}/mapping/check`, pluginMappingCheckSchema, { method: 'POST', body: text === undefined ? {} : { text } }),
  import: (companyId: string, pluginId: string) =>
    getData(`${pluginPath(companyId, pluginId)}/import`, importReportSchema, { method: 'POST', body: {} }),
  /** The outside account changed on purpose: start a new connection. */
  renewConnection: (companyId: string, pluginId: string) =>
    getData(`${pluginPath(companyId, pluginId)}/connection/renew`, connectionRenewSchema, { method: 'POST', body: {} }),
  /** A business plugin's roles (役割, plan C3): declared roles, the company's holders, まとまり overrides, history. */
  roles: (companyId: string, pluginId: string) => getData(`${pluginPath(companyId, pluginId)}/roles`, pluginRolesSchema),
  /** The company's holders of one role (empty = nobody; an approval then goes to an owner / admin). */
  assignRole: (companyId: string, pluginId: string, role: string, userIds: string[]) =>
    getData(`${pluginPath(companyId, pluginId)}/roles/${enc(role)}`, pluginRolesSchema, { method: 'PUT', body: { userIds } }),
  /** 「見込みの金額はまとめて承認」: each money field and its batch setting (null = approved one by one). */
  moneyBatches: (companyId: string, pluginId: string) => getData(`${pluginPath(companyId, pluginId)}/money-batches`, pluginMoneyBatchesSchema),
  /** One money field's threshold (whole yen) and window, or null to approve its changes one by one again. */
  setMoneyBatch: (companyId: string, pluginId: string, field: string, setting: { thresholdYen: number; window: 'day' | 'week' } | null) =>
    getData(`${pluginPath(companyId, pluginId)}/money-batches/${enc(field)}`, pluginMoneyBatchesSchema, { method: 'PUT', body: setting ?? { setting: null } }),
  /** The business's sheets copied into company spreadsheets: where each is copied, and places with rows left to empty. */
  sheets: (companyId: string, pluginId: string) => getData(`${pluginPath(companyId, pluginId)}/sheets`, pluginSheetsSchema),
  /** Who can open the file at `link`, read with the admin's own Google account (nothing is written). */
  checkSheetFile: (companyId: string, pluginId: string, sheet: string, link: string) =>
    getData(`${pluginPath(companyId, pluginId)}/sheets/${enc(sheet)}/check`, sheetCheckSchema, { method: 'POST', body: { link } }),
  /** Copy the sheet into the file at `link`: ACB's tab is added with its headings (the groups are those the admin saw). */
  approveSheet: (companyId: string, pluginId: string, sheet: string, link: string, groups: string[], viewers: boolean) =>
    getData(`${pluginPath(companyId, pluginId)}/sheets/${enc(sheet)}/approve`, pluginSheetsSchema, { method: 'POST', body: { link, groups, ...(viewers ? { viewers } : {}) } }),
  /** Who can open the file the sheet is copied into now, read with the asking admin's own account. */
  sheetOpeners: (companyId: string, pluginId: string, sheet: string) =>
    getData(`${pluginPath(companyId, pluginId)}/sheets/${enc(sheet)}/check`, sheetCheckSchema, { method: 'POST', body: {} }),
  /** Whether whoever opens the file may also see the records only the business's viewers read. */
  chooseSheetViewers: (companyId: string, pluginId: string, sheet: string, allowed: boolean) =>
    getData(`${pluginPath(companyId, pluginId)}/sheets/${enc(sheet)}/approve`, pluginSheetsSchema, { method: 'POST', body: { viewers: allowed } }),
  /** Stop copying the sheet (rows already written stay until emptied). */
  endSheet: (companyId: string, pluginId: string, sheet: string) =>
    getData(`${pluginPath(companyId, pluginId)}/sheets/${enc(sheet)}/end`, pluginSheetsSchema, { method: 'POST', body: {} }),
  /** 「残った内容を消す」: rows that must leave, emptied with the pressing admin's own Google account. */
  emptySheetPlace: (companyId: string, pluginId: string, destinationId: string) =>
    getData(`/api/companies/${enc(companyId)}/plugins/${enc(pluginId)}/sheet-places/${enc(destinationId)}/empty`, sheetEmptySchema, { method: 'POST', body: {} }),
  /** A business plugin's steps a company may run with one of its Skills (plan C5): each step and the company's Skill. */
  stepSkills: (companyId: string, pluginId: string) => getData(`${pluginPath(companyId, pluginId)}/step-skills`, pluginStepSkillsSchema),
  /** The company's Skill for an overridable step (null = the business's own procedure). */
  setStepSkill: (companyId: string, pluginId: string, step: string, skill: string | null) =>
    getData(`${pluginPath(companyId, pluginId)}/step-skills/${enc(step)}`, pluginStepSkillsSchema, { method: 'PUT', body: { skill } }),
  /** How the company runs a step: 「自動で始める」 for a person's step, the deliverable folder (null = from the step's name). */
  setStepSettings: (companyId: string, pluginId: string, step: string, body: { autoStart?: boolean; deliverableFolder?: string | null }) =>
    getData(`${pluginPath(companyId, pluginId)}/step-settings/${enc(step)}`, pluginStepSkillsSchema, { method: 'PUT', body }),
  /** A business's steps started by a time (`when:`) and who runs each (null = nobody: it never runs). */
  stepJobs: (companyId: string, pluginId: string) => getData(`${pluginPath(companyId, pluginId)}/step-jobs`, pluginStepJobsSchema),
  /** Who runs a timed step (they accept it on 「自動の仕事」); the server refuses one who cannot see the business's records. */
  chooseStepJob: (companyId: string, pluginId: string, step: string, userId: string) =>
    getData(`${pluginPath(companyId, pluginId)}/step-jobs/${enc(step)}`, stepJobSchema, { method: 'PUT', body: { userId } }),
  /** Nobody runs it any more (its 自動の仕事 is retired). */
  clearStepJob: (companyId: string, pluginId: string, step: string) =>
    getData(`${pluginPath(companyId, pluginId)}/step-jobs/${enc(step)}`, stepJobClearedSchema, { method: 'DELETE' }),
}

// The Google connection (「つなぎ先」→「Google」, milestone 4 G3): shapes from shared/types/google.ts.
// The client secret is sent once in `saveClient` and never answered (last 4 only).
export type {
  GoogleAdminView,
  GoogleChange,
  GoogleChangeAction,
  GoogleClientSave,
  GoogleFeature,
  GoogleGrantStatus,
  GoogleGrantSummary,
  GooglePickerSave,
  GooglePickerView,
  GoogleRelayAdminView,
  GoogleRelayMember,
  GoogleRelayRecord,
  GoogleRelaySave,
  GoogleRelaySharedDrive,
} from '../../../shared/types/google'

import type { GoogleClientSave, GoogleFeature, GooglePickerSave, GoogleRelaySave } from '../../../shared/types/google'

export const googleApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/google`, googleSchema),
  /** `clientSecret` only when the admin typed one (left out = keep the stored one). */
  saveClient: (companyId: string, save: GoogleClientSave) =>
    getData(`/api/companies/${enc(companyId)}/google/client`, googleSchema, { method: 'PUT', body: save }),
  setEnabled: (companyId: string, enabled: boolean) =>
    getData(`/api/companies/${enc(companyId)}/google/enabled`, googleSchema, { method: 'PUT', body: { enabled } }),
  /** A feature on / off for the whole company (never asked of members while off). */
  setFeature: (companyId: string, feature: GoogleFeature, on: boolean) =>
    getData(`/api/companies/${enc(companyId)}/google/features`, googleSchema, { method: 'PUT', body: { feature, on } }),
  /** Google Picker (Drive, google-drive.md): the API key (left out = keep) and the project number; `appId: null` removes it. */
  savePicker: (companyId: string, save: GooglePickerSave) =>
    getData(`/api/companies/${enc(companyId)}/google/picker`, googleSchema, { method: 'PUT', body: save }),
  /** 「止める」: stops a member's permission (revoked at Google too). */
  stopGrant: (companyId: string, userId: string) =>
    getData(`/api/companies/${enc(companyId)}/google/grants/${enc(userId)}`, googleSchema, { method: 'DELETE' }),
  /** 「API キー」→「本人の許可で中継する」→ Google (google-connector.md "The relay"). */
  relay: (companyId: string) => getData(`/api/companies/${enc(companyId)}/google/relay`, googleRelaySchema),
  /** Services on / off, the per-member daily cap, the company-wide stop (any subset). */
  saveRelay: (companyId: string, save: GoogleRelaySave) =>
    getData(`/api/companies/${enc(companyId)}/google/relay`, googleRelaySchema, { method: 'PUT', body: save }),
  /** One member's relay stopped / resumed (their Google permission stays). */
  setRelayMemberStopped: (companyId: string, userId: string, stopped: boolean) =>
    getData(`/api/companies/${enc(companyId)}/google/relay/members/${enc(userId)}`, googleRelaySchema, { method: 'PUT', body: { stopped } }),
  /** A shared drive whose sheets the relay may write into (its address or id, and a name). */
  addRelaySharedDrive: (companyId: string, drive: string, name: string) =>
    getData(`/api/companies/${enc(companyId)}/google/relay/shared-drives`, googleRelaySchema, { method: 'POST', body: { drive, ...(name.trim() ? { name } : {}) } }),
  removeRelaySharedDrive: (companyId: string, driveId: string) =>
    getData(`/api/companies/${enc(companyId)}/google/relay/shared-drives/${enc(driveId)}`, googleRelaySchema, { method: 'DELETE' }),
}

// The Slack connection (「つなぎ先」→「Slack」, stage 3 A3, slack-connector.md): shapes from shared/types/slack.ts.
// The secrets and the bot token are sent once in `saveApp` and never answered (last 4 / "registered" only).
export type {
  MySlack,
  SlackAdminView,
  SlackAppSave,
  SlackFeature,
  SlackGrantStatus,
  SlackGrantSummary,
} from '../../../shared/types/slack'

import type { SlackAppSave } from '../../../shared/types/slack'

export const slackApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/slack`, slackSchema),
  /** Secrets and the bot token only when the admin typed them (left out = keep the stored ones). */
  saveApp: (companyId: string, save: SlackAppSave) =>
    getData(`/api/companies/${enc(companyId)}/slack/app`, slackSchema, { method: 'PUT', body: save }),
  setEnabled: (companyId: string, enabled: boolean) =>
    getData(`/api/companies/${enc(companyId)}/slack/enabled`, slackSchema, { method: 'PUT', body: { enabled } }),
  /** 「止める」: stops a member's permission (revoked at Slack too). */
  stopGrant: (companyId: string, userId: string) =>
    getData(`/api/companies/${enc(companyId)}/slack/grants/${enc(userId)}`, slackSchema, { method: 'DELETE' }),
}

// 「つないでいるサービス」 (stage 3, connector-roles.md): the core connectors built into ACB (Google),
// the roles they serve and the admin's choice when two could serve one. Shapes from shared/types/core-connectors.ts.
export type {
  CoreConnectorStatus,
  CoreConnectorView,
  CoreConnectorsView,
  CoreRoleView,
} from '../../../shared/types/core-connectors'


export const coreConnectorsApi = {
  get: (companyId: string) => getData(`/api/companies/${enc(companyId)}/connectors`, coreConnectorsSchema),
  /** The connector's own on / off (Google: the same switch as 「Google」's 「オンにする / オフにする」). */
  setEnabled: (companyId: string, connectorId: string, enabled: boolean) =>
    getData(`/api/companies/${enc(companyId)}/connectors/${enc(connectorId)}/enabled`, coreConnectorsSchema, { method: 'PUT', body: { enabled } }),
  /** Which connector serves a role when two could (null clears the choice). */
  chooseRole: (companyId: string, role: string, connectorId: string | null) =>
    getData(`/api/companies/${enc(companyId)}/connector-roles/${enc(role)}`, coreConnectorsSchema, { method: 'PUT', body: { connectorId } }),
}

// The minutes folder (「つなぎ先」→「Google」, milestone 4 G7, minutes.md): the department folder
// meeting records go to (never a private folder), and which meetings are read. Shapes from
// shared/types/minutes.ts and shared/core/minutes.ts.
export type { MinutesFolderSetting } from '../../../shared/types/minutes'
export type { MeetingIntake } from '../../../shared/core/minutes'

import type { MeetingIntake } from '../../../shared/core/minutes'

export const minutesApi = {
  folder: (companyId: string) => getData(`/api/companies/${enc(companyId)}/google/minutes-folder`, minutesFolderSchema),
  /** `null`: no folder (nothing is read until one is chosen). */
  setFolder: (companyId: string, folder: string | null) =>
    getData(`/api/companies/${enc(companyId)}/google/minutes-folder`, minutesFolderSchema, { method: 'PUT', body: { folder } }),
  /** Which meetings are read: `external` (only with someone from outside; the default) or `all`. */
  setMeetings: (companyId: string, meetings: MeetingIntake) =>
    getData(`/api/companies/${enc(companyId)}/google/minutes-folder`, minutesFolderSchema, { method: 'PUT', body: { meetings } }),
  /** Days 「どのまとまりの会議ですか？」 stays in a member's あなたの番 after a meeting is read (1–30). */
  setBundleQuestionDays: (companyId: string, bundleQuestionDays: number) =>
    getData(`/api/companies/${enc(companyId)}/google/minutes-folder`, minutesFolderSchema, { method: 'PUT', body: { bundleQuestionDays } }),
}

// ---------------------------------------------------------------------------
// 「自動の仕事」 (jobs.md "The screens", PR 4): owners/admins create, edit, approve, pause and stop the
// company's scheduled jobs; each job's occurrences. Shapes from shared/types/jobs.ts; the definition
// is shared/core/jobs.ts's (the server parses it again, strictly).
// ---------------------------------------------------------------------------

export type { JobList, JobOccurrenceView, JobRetryResult, JobVersionView, JobView, JobWaiting } from '../../../shared/types/jobs'
export type { JobDefinition } from '../../../shared/core/jobs'

import { JOB_ACCEPT_HEADER, JOB_ACCEPT_SEPARATE, JOB_SCHEMAS_HEADER, type JobDefinition } from '../../../shared/core/jobs'
import { ADMIN_JOB_SCHEMAS } from './jobs'

/** The states of a やること an event job may start watching from (not finished: it can still reach the state watched). */
export const JOB_START_STATES = ['todo', 'in_progress', 'review', 'waiting', 'awaiting_acceptance', 'declined'] as const
/** How many of them the start-record list shows at a time (searched by name, paged). */
export const JOB_START_PAGE = 50

/**
 * Every job request says which definition shapes this console reads (jobs.md "Shapes this build does not know"):
 * the server answers a newer one without its definition and refuses to approve, accept or edit it from here. A
 * console from before this header (a tab left open) is treated as reading schema 1 only. What this console's form
 * round-trips (`ADMIN_JOB_SCHEMAS`, stage 4b-0.5), never what the shared parser reads.
 */
const JOB_READS = { headers: { [JOB_SCHEMAS_HEADER]: ADMIN_JOB_SCHEMAS.join(',') } }

// ---------------------------------------------------------------------------
// 外から届く知らせ (owners / admins; webhooks.md, outside-works.md)
// ---------------------------------------------------------------------------

export type { OutsideWorkCountsView, OutsideWorkRouteView, OutsideWorkView, OutsideWorksPage } from '../../../shared/types/outside-works'
export type { OutsideEventView, WebhookEndpointCreated, WebhookEndpointView, WebhookEndpointsAnswer } from '../../../shared/types/webhooks'

const outsideBase = (companyId: string) => `/api/companies/${enc(companyId)}`
/** `?a=1&b=2` of the values given (none: ''). */
const query = (params: Record<string, string | undefined>): string => {
  const set = Object.entries(params).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== '')
  return set.length === 0 ? '' : `?${set.map(([k, v]) => `${k}=${enc(v)}`).join('&')}`
}

export const outsideApi = {
  /** The endpoints and the newest received events (`before` for the next page; `pluginId`: one connector's only). */
  endpoints: (companyId: string, before?: string, pluginId?: string) =>
    getData(`${outsideBase(companyId)}/webhook-endpoints${query({ before, pluginId })}`, webhookEndpointsSchema),
  /** A new endpoint for a connector: its URL and its secret, shown this once. */
  createEndpoint: (companyId: string, pluginId: string) =>
    getData(`${outsideBase(companyId)}/webhook-endpoints`, webhookCreatedSchema, { method: 'POST', body: { pluginId } }),
  /** A normal rotation: the secret before still signs for a while. */
  rotateSecret: (companyId: string, endpointId: string, secretVersion: number) =>
    getData(`${outsideBase(companyId)}/webhook-endpoints/${enc(endpointId)}/secret`, webhookCreatedSchema, { method: 'POST', body: { secretVersion } }),
  /** An emergency: the secret before stops at once. */
  revokeSecret: (companyId: string, endpointId: string, secretVersion: number) =>
    getData(`${outsideBase(companyId)}/webhook-endpoints/${enc(endpointId)}/revoke`, webhookCreatedSchema, { method: 'POST', body: { secretVersion } }),
  setEndpointEnabled: (companyId: string, endpointId: string, enabled: boolean) =>
    getData(`${outsideBase(companyId)}/webhook-endpoints/${enc(endpointId)}/enabled`, webhookEndpointSchema, { method: 'PUT', body: { enabled } }),
  routes: (companyId: string) => getData(`${outsideBase(companyId)}/outside-work-routes`, outsideWorkRoutesSchema),
  setRoute: (companyId: string, pluginId: string, work: string, body: { responsibleUserId: string; enabled: boolean; dailyCap?: number; backupUserIds?: string[]; handoverMinutes?: number }) =>
    getData(`${outsideBase(companyId)}/plugins/${enc(pluginId)}/works/${enc(work)}/route`, outsideWorkRoutesSchema, { method: 'PUT', body }),
  /** Every work, newest first (`pluginId`: one business's only, narrowed before the page; `before`: the next page). */
  works: (companyId: string, opts: { pluginId?: string; before?: string } = {}) =>
    getData(`${outsideBase(companyId)}/outside-works${query({ scope: 'all', ...opts })}`, outsideWorksSchema),
  /** How each kind's works ended, per company day, as they stand now (never a person). */
  counts: (companyId: string, days = 14) => getData(`${outsideBase(companyId)}/outside-work-counts?days=${days}`, outsideWorkCountsSchema),
}

export const jobsApi = {
  list: (companyId: string) => getData(`/api/companies/${enc(companyId)}/jobs`, jobListSchema, JOB_READS),
  get: (companyId: string, jobId: string) => getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}`, jobSchema, JOB_READS),
  occurrences: (companyId: string, jobId: string) => getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}/occurrences`, jobOccurrencesSchema),
  create: (companyId: string, definition: JobDefinition) =>
    getData(`/api/companies/${enc(companyId)}/jobs`, jobSchema, { ...JOB_READS, method: 'POST', body: { definition } }),
  /**
   * A new version (the approved one keeps running until this one is approved). `baseVersion`: the version the form was made
   * from — sent for a job from a member's proposal (the server needs it there and refuses a stale one); left out otherwise,
   * as a server before member proposals takes `{ definition }` only.
   */
  update: (companyId: string, jobId: string, definition: JobDefinition, baseVersion?: number) =>
    getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}`, jobUpdatedSchema, {
      ...JOB_READS, method: 'PUT', body: baseVersion === undefined ? { definition } : { definition, baseVersion },
    }),
  /** `fingerprint`: the version as shown — the server refuses when it is not that version any more. */
  approve: (companyId: string, jobId: string, version: number, fingerprint: string) =>
    getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}/approve`, jobSchema, { ...JOB_READS, method: 'POST', body: { version, fingerprint } }),
  /**
   * The caller's own acceptance (they are the version's responsible person), from its own 「受け取る」 press — never
   * the approval's: the header says so, and the server refuses the version's own approver without it (jobs.md).
   */
  accept: (companyId: string, jobId: string, version: number, fingerprint: string) =>
    getData(`/api/companies/${enc(companyId)}/me/jobs/${enc(jobId)}/accept`, jobSchema, {
      headers: { ...JOB_READS.headers, [JOB_ACCEPT_HEADER]: JOB_ACCEPT_SEPARATE }, method: 'POST', body: { version, fingerprint },
    }),
  pause: (companyId: string, jobId: string) => getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}/pause`, jobSchema, { ...JOB_READS, method: 'POST' }),
  resume: (companyId: string, jobId: string) => getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}/resume`, jobSchema, { ...JOB_READS, method: 'POST' }),
  setStopped: (companyId: string, stopped: boolean) =>
    getData(`/api/companies/${enc(companyId)}/jobs-stop`, jobsStopSchema, { method: 'PUT', body: { stopped } }),
  /**
   * The open やること of a member that this console's user reads (the server's own reader filters): what an event job may
   * watch first (jobs.md "Event-triggered jobs"). The server checks again that both of them read it.
   */
  startChoices: (companyId: string, assignee: string, text = '', offset = 0) =>
    getData(`/api/companies/${enc(companyId)}/records/query`, jobStartChoicesSchema, {
      method: 'POST',
      body: { type: 'task', state: [...JOB_START_STATES], fields: { assignee }, limit: JOB_START_PAGE, offset, ...(text.trim() ? { text: text.trim() } : {}) },
    }),
  /** 「もう一度」: the occurrence back to its turn with a new deadline (the server checks everything again). */
  retryOccurrence: (companyId: string, jobId: string, occurrenceId: string) =>
    getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}/occurrences/${enc(occurrenceId)}/retry`, jobRetrySchema, { method: 'POST' }),
  /** Whether an outside operation of the occurrence's run whose result was unknown happened (`done`) or not; `seen`: which attempt the page showed. */
  reconcileOccurrence: (companyId: string, jobId: string, occurrenceId: string, key: string, done: boolean, seen?: string) =>
    getData(`/api/companies/${enc(companyId)}/jobs/${enc(jobId)}/occurrences/${enc(occurrenceId)}/operations/${enc(key)}/reconcile`, jobReconcileSchema, { method: 'POST', body: { done, ...(seen !== undefined ? { seen } : {}) } }),
}

// Member proposals (jobs.md "Member proposals", PR B): what members sent from the AI chat, for owners / admins. Approving goes
// through `jobsApi.approve` (the job's newest version with its fingerprint); a return names one fixed reason code, never text.
export type { JobProposalView } from '../../../shared/types/job-proposals'
import type { JobProposalReturnReason, JobProposalState } from '../../../shared/core/job-proposals'

export const jobProposalsApi = {
  list: (companyId: string, state?: JobProposalState) =>
    getData(`/api/companies/${enc(companyId)}/job-proposals${state ? `?state=${enc(state)}` : ''}`, jobProposalListSchema),
  returnProposal: (companyId: string, proposalId: string, reason: JobProposalReturnReason) =>
    getData(`/api/companies/${enc(companyId)}/job-proposals/${enc(proposalId)}/return`, jobProposalReturnedSchema, { method: 'POST', body: { reason } }),
}
