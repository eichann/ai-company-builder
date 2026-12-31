// What the admin checks in the server's answers before rendering them (api.ts getData: every
// call passes one of these; there is no unchecked path).
//
// The server is the authority, but a proxy's error page, an older or newer server, or a bug
// can answer with a different shape; rendering that as if it were right shows broken or
// misleading data (a member list without roles, an empty overview). Each schema checks the
// fields the pages rely on and lets extra fields through (servers add fields over time).
// Each is typed against the interface in api.ts, so the two cannot drift apart unnoticed.
//
// zod/mini keeps the bundle small (tree-shaken functions instead of the chained classes).

import * as z from 'zod/mini'

import { MAIL_VISIBILITY_LEVELS } from '../../../shared/core/mail-visibility'
import type { MailVisibilityView } from '../../../shared/types/mail-visibility'
import type { AbsenceCreated, MemberAbsencesView } from '../../../shared/types/absences'
import type {
  AgentEventPage,
  AgentEventRetentionPreview,
  AgentEventSettings,
  AgentEventSummary,
  AgentEventViewers,
  SandboxImpact,
} from '../../../shared/types/agent-events'
import type { AgentSandboxView } from '../../../shared/types/agent-sandbox'
import type { AgentBrowserView } from '../../../shared/types/agent-browser'
import type { BrowserDeviceView, BrowserDevicesList } from '../../../shared/types/browser-devices'
import type { BrowserSiteGrantsView } from '../../../shared/types/browser-site-grants'
import type { BrowserRecordingDetail, BrowserRecordingsList } from '../../../shared/types/browser-recordings'
import type { BrowserRunsList } from '../../../shared/types/browser-runs'
import type { BrowserSkillStepsView, BrowserSkillView, BrowserSkillsView } from '../../../shared/types/browser-skills'
import type { BrowserSkillRequestView, BrowserSkillRequestsView } from '../../../shared/types/browser-skill-requests'
import type { BrowserBlockedHostsView } from '../../../shared/types/browser-blocked-hosts'
import type { RecordQueryResult } from '../../../shared/types/records'
import type { AgentStopView } from '../../../shared/types/agent-stop'
import type { FeaturesView } from '../../../shared/types/features'
import type { CoreConnectorsView } from '../../../shared/types/core-connectors'
import type { GoogleAdminView, GoogleRelayAdminView } from '../../../shared/types/google'
import type { MemberGroup, MemberGroupsView } from '../../../shared/types/groups'
import type { StoryList, StoryListLine } from '../../../shared/types/work-stories'
import type { OutsideWorkCountsView, OutsideWorkRouteView, OutsideWorksPage } from '../../../shared/types/outside-works'
import type { WebhookEndpointCreated, WebhookEndpointView, WebhookEndpointsAnswer } from '../../../shared/types/webhooks'
import type { InboxSettingsView } from '../../../shared/types/inbox'
import type { JobList, JobOccurrenceView, JobRetryResult, JobView } from '../../../shared/types/jobs'
import type { JobProposalView } from '../../../shared/types/job-proposals'
import type { BrokerView } from '../../../shared/types/key-broker'
import type { MinutesFolderSetting } from '../../../shared/types/minutes'
import type { MeetingDuplicates, MeetingDuplicatesMerged } from '../../../shared/types/meeting-outputs'
import type {
  ImportReport,
  PluginDetail,
  PluginListItem,
  PluginAudiencePreview,
  PluginAudienceView,
  PluginMappingCheck,
  PluginSheetsView,
  SheetAudienceVerdict,
  SheetOpenersView,
  PluginRolesView,
  PluginStepSkillsView,
  PluginStepJobsView,
  StepJobView,
} from '../../../shared/types/plugins'
import type {
  HoldingDiscardResult,
  HoldingReviewDetail,
  HoldingReviewFile,
  HoldingReviewItem,
  HoldingReviewList,
  HoldingTakeResult,
} from '../../../shared/types/private-holding'
import type { RecordSettings } from '../../../shared/types/records'
import type { SecondOpinionView } from '../../../shared/types/second-opinion'
import type { SecurityAlertSettings, SecurityAlertView, SecurityAlertsView } from '../../../shared/types/security-alerts'
import type { InsightCountsAnswer } from '../../../shared/types/insights'
import type { ShelfListView, ShelfPublishResult, ShelfRequestContent, ShelfRequestDecided, ShelfRequestsView, ShelfVersionsView } from '../../../shared/types/skill-shelf'
import type { SlackAdminView } from '../../../shared/types/slack'
import type { DepartmentBelonging, DepartmentMembershipsView, DepartmentMembersView, TaskSettingsView } from '../../../shared/types/task-settings'
import type { RecordSwitchDefaults, RecordUseView, RequiredWorkView } from '../../../shared/types/record-switches'
import type {
  Capabilities,
  ClientActivity,
  Company,
  CreatedInvitation,
  DeletePrivateFolderResult,
  Department,
  DepartmentManager,
  SkillEditors,
  EffectiveAccess,
  Invitation,
  InvitationPreview,
  Member,
  OrphanedScope,
  AdminHome,
  Overview,
  OverviewMember,
  OrphanedScopeSummary,
  PermissionScope,
  PrivateFolderDetail,
  PrivateFolderSummary,
  PushRejection,
  PushRejectionPage,
  RepoFolder,
  Role,
  ScopeRulesResult,
  User,
} from './api'

const str = z.string()
const nullableStr = z.nullable(z.string())
const role = z.enum(['owner', 'admin', 'member'])
const summary = z.enum(['everyone-rw', 'everyone-r', 'restricted'])

export const userSchema: z.ZodMiniType<User> = z.looseObject({
  id: str,
  email: str,
  name: nullableStr,
  createdAt: z.optional(str),
  canCreateCompany: z.optional(z.boolean()),
})

export const configSchema: z.ZodMiniType<{ name: string; version: string; setupComplete: boolean; appDownloadUrl?: string | null }> = z.looseObject({
  name: str,
  version: str,
  setupComplete: z.boolean(),
  // Older servers do not send it (the invitation page then says to get the app from the admin).
  appDownloadUrl: z.optional(nullableStr),
})

export const companySchema: z.ZodMiniType<Company> = z.looseObject({
  id: str,
  name: str,
  slug: str,
  ownerId: str,
  repoPath: nullableStr,
  createdAt: str,
  updatedAt: str,
  role: z.optional(role),
  // Older servers do not send it (= git).
  folderKind: z.optional(z.enum(['git', 'none'])),
})

export const companiesSchema = z.array(companySchema)

const memberSchema: z.ZodMiniType<Member> = z.looseObject({
  id: str,
  userId: str,
  companyId: str,
  role,
  email: nullableStr,
  name: nullableStr,
  createdAt: str,
})

export const membersSchema = z.array(memberSchema)

export const capabilitiesSchema: z.ZodMiniType<Capabilities> = z.looseObject({
  role,
  managedDepartmentIds: z.array(str),
  canViewAgentEvents: z.boolean(),
  skillEditing: z.optional(z.looseObject({ everywhere: z.boolean(), folders: z.array(str) })),
})

const overviewMemberSchema: z.ZodMiniType<OverviewMember> = z.looseObject({
  userId: str,
  name: nullableStr,
  email: nullableStr,
  role,
  clientVersion: nullableStr,
  lastSeenAt: nullableStr,
  lastFetchAt: nullableStr,
  lastPushAt: nullableStr,
})

const pushRejectionSchema: z.ZodMiniType<PushRejection> = z.looseObject({
  id: str,
  userId: str,
  name: nullableStr,
  marker: str,
  paths: z.array(str),
  createdAt: str,
})

const orphanedScopeSummarySchema: z.ZodMiniType<OrphanedScopeSummary> = z.looseObject({
  scopeId: str,
  path: str,
  kind: z.enum(['company', 'department', 'folder']),
  ruleCount: z.number(),
  summary,
  since: str,
})

export const overviewSchema: z.ZodMiniType<Overview> = z.looseObject({
  memberCount: z.number(),
  departmentCount: z.number(),
  attention: z.looseObject({
    outdatedClients: z.array(overviewMemberSchema),
    unknownClients: z.array(overviewMemberSchema),
    notSyncedRecently: z.array(overviewMemberSchema),
    recentRejections: z.array(pushRejectionSchema),
    orphanedScopes: z.optional(z.array(orphanedScopeSummarySchema)),
  }),
})

// 「気になる動き」 (shared/types/security-alerts.ts). An unknown kind still shows: the words come from the server.
const securityAlertSchema: z.ZodMiniType<SecurityAlertView> = z.looseObject({
  id: str,
  kind: str,
  title: str,
  detail: str,
  action: str,
  userId: nullableStr,
  name: nullableStr,
  createdAt: str,
}) as unknown as z.ZodMiniType<SecurityAlertView>
export const securityAlertSettingsSchema: z.ZodMiniType<SecurityAlertSettings> = z.looseObject({ slackDm: z.boolean(), updatedAt: nullableStr })
export const securityAlertsSchema: z.ZodMiniType<SecurityAlertsView> = z.looseObject({
  items: z.array(securityAlertSchema),
  settings: securityAlertSettingsSchema,
})

// 「気づきの数」 (shared/types/insights.ts): per-kind day totals only. An unknown kind is still a string here; the
// page names only the kinds it knows.
export const insightCountsSchema: z.ZodMiniType<InsightCountsAnswer> = z.looseObject({
  from: str,
  to: str,
  minMembers: z.number(),
  rows: z.array(z.looseObject({
    day: str,
    kind: str,
    surfaced: z.nullable(z.number()),
    acted: z.nullable(z.number()),
    snoozed: z.nullable(z.number()),
    dismissed: z.nullable(z.number()),
  })),
}) as unknown as z.ZodMiniType<InsightCountsAnswer>

export const adminHomeSchema: z.ZodMiniType<AdminHome> = z.looseObject({
  view: z.enum(['admin', 'manager']),
  setup: z.nullable(z.looseObject({
    steps: z.array(z.looseObject({
      id: z.enum(['departments', 'members', 'department-members', 'google', 'minutes-folder', 'holidays']),
      done: z.boolean(),
      byOperator: z.optional(z.boolean()),
      departmentsWithoutMembers: z.optional(z.number()),
      departmentsWithoutManager: z.optional(z.number()),
    })),
    done: z.number(),
    total: z.number(),
  })),
  departments: z.array(z.looseObject({ id: str, name: str })),
  attention: z.looseObject({
    outdatedClients: z.array(overviewMemberSchema),
    unknownClients: z.array(overviewMemberSchema),
    notSyncedRecently: z.array(overviewMemberSchema),
    recentRejections: z.array(pushRejectionSchema),
    orphanedScopes: z.array(orphanedScopeSummarySchema),
    meetingDuplicates: z.number(),
    stoppedPlugins: z.array(z.looseObject({ id: str, label: str, problem: str })),
    // Absent from a server before 「気になる動き」.
    securityAlerts: z.optional(z.array(securityAlertSchema)),
    // Absent from a server before the holding place's review (private-folders.md "Holding: review").
    holding: z.optional(z.looseObject({ waiting: z.number(), expiringSoon: z.number() })),
    // Absent from a server before 所属なし (design 4-3).
    withoutDepartment: z.optional(z.array(z.looseObject({ userId: str, name: z.nullable(str), email: z.nullable(str) }))),
  }),
  counts: z.looseObject({ members: z.number(), departments: z.number() }),
})

const clientActivitySchema: z.ZodMiniType<ClientActivity> = z.looseObject({
  userId: str,
  role,
  email: nullableStr,
  name: nullableStr,
  clientVersion: nullableStr,
  build: z.nullable(z.looseObject({ semver: str, sha: nullableStr, commitDate: nullableStr, dev: z.boolean() })),
  clientPlatform: nullableStr,
  lastSeenAt: nullableStr,
  lastFetchAt: nullableStr,
  lastPushAt: nullableStr,
  supportsAgentEvents: z.boolean(),
})

export const clientActivitiesSchema = z.array(clientActivitySchema)

export const departmentSchema: z.ZodMiniType<Department> = z.looseObject({
  id: str,
  companyId: str,
  parentId: nullableStr,
  name: str,
  nameEn: nullableStr,
  folder: str,
  icon: str,
  color: str,
  description: nullableStr,
  sortOrder: z.number(),
  isActive: z.boolean(),
  createdAt: str,
  updatedAt: str,
  createdBy: nullableStr,
})

export const departmentsSchema = z.array(departmentSchema)

// ---------------------------------------------------------------------------
// The other answers: every top-level field is checked for its kind (text, number, yes/no, list,
// object, or missing/null where the type allows it). What is inside a list or object is not
// checked here; those shapes come from shared/types and the server's real answers are held to
// them by server/tests/integration/admin-contract.test.ts. `topLevel` makes the compiler insist
// on every field of the type, so a field added to the type cannot be left unchecked.
// ---------------------------------------------------------------------------

type Kind<V> = V extends string ? string
  : V extends number ? number
  : V extends boolean ? boolean
  : V extends null ? null
  : V extends undefined ? undefined
  : V extends readonly unknown[] ? unknown[]
  : object

type TopLevel<T> = { [K in keyof T]-?: z.ZodMiniType<Kind<T[K]>> }

function topLevel<T extends object>(shape: TopLevel<T>): z.ZodMiniType<T> {
  // The compiler has checked `shape` against every field of T; the nested parts are T's own.
  return z.looseObject(shape as Record<string, z.ZodMiniType>) as unknown as z.ZodMiniType<T>
}

const num = z.number()
const bool = z.boolean()
const list = z.array(z.unknown())
const obj = z.looseObject({})
const nullableObj = z.nullable(obj)
const optionalList = z.optional(list)

// Members, roles and invitations
export const memberRoleSchema = topLevel<{ userId: string; companyId: string; role: Role }>({ userId: str, companyId: str, role })
export const invitationValidateSchema = topLevel<InvitationPreview>({ companyName: str, role, expiresAt: str, inviterName: nullableStr, departmentNames: z.array(str) })
export const invitationAcceptSchema = topLevel<{ companyId: string; companyName: string; role: Role }>({ companyId: str, companyName: str, role })
export const invitationsSchema = z.array(topLevel<Invitation>({
  id: str, companyId: str, companyName: str, token: str, role, createdBy: str,
  createdByName: nullableStr, createdByEmail: nullableStr,
  usedBy: nullableStr, usedByName: nullableStr, usedByEmail: nullableStr, usedAt: nullableStr,
  expiresAt: str, createdAt: str, isExpired: bool, isUsed: bool, departmentIds: z.array(str),
}))
export const createdInvitationSchema = topLevel<CreatedInvitation>({
  id: str, token: str, companyId: str, companyName: str, role, expiresAt: str, createdAt: str, departmentIds: z.array(str),
})

// Permissions
export const permissionsSchema = topLevel<{ scopes: PermissionScope[]; orphanedScopes?: OrphanedScope[] }>({ scopes: list, orphanedScopes: optionalList })
export const scopeRulesResultSchema = topLevel<ScopeRulesResult>({ scope: nullableObj, rules: list })
export const scopeMoveSchema = topLevel<{ moved: number; toPath: string; scopeId: string | null }>({ moved: num, toPath: str, scopeId: nullableStr })
export const scopeResetSchema = topLevel<{ removed: number }>({ removed: num })
export const effectiveAccessSchema = topLevel<EffectiveAccess>({ path: str, governingScope: nullableObj, readRestrictionEnforced: bool, members: list })
export const repoFoldersSchema = topLevel<{ path: string; folders: RepoFolder[] }>({ path: str, folders: list })
export const pushRejectionPageSchema = topLevel<PushRejectionPage>({ total: num, markers: list, rejections: list })

// Private folders
const privateFolderFields = {
  scopeId: str, path: str, departmentId: nullableStr, viewerCount: num, editorCount: num,
  createdAt: str, createdBy: nullableStr, createdByName: nullableStr,
}
export const privateFoldersSchema = z.array(topLevel<PrivateFolderSummary>(privateFolderFields))
export const privateFolderSchema = topLevel<PrivateFolderDetail>({ ...privateFolderFields, members: list })
export const makePublicSchema = topLevel<{ path: string; commit: string }>({ path: str, commit: str })
export const deletePrivateFolderSchema = topLevel<DeletePrivateFolderResult>({ path: str, archived: bool })

// Departments
export const departmentStatsSchema = topLevel<{ files: number; folders: number; exists: boolean }>({ files: num, folders: num, exists: bool })
export const managersSchema = topLevel<{ managers: DepartmentManager[] }>({ managers: list })
export const skillEditorsSchema = topLevel<SkillEditors>({ everyone: bool, company: list, departments: list })
export const departmentMembersSchema = topLevel<DepartmentMembersView>({ members: list, canEdit: bool })
export const departmentMembershipsSchema = topLevel<DepartmentMembershipsView>({ members: list, withoutDepartment: list, mayChange: z.optional(list) })
export const departmentBelongingSchema = topLevel<DepartmentBelonging>({ userId: str, departmentIds: list })

// The AI action log, sandbox and emergency stop
export const agentEventPageSchema = topLevel<AgentEventPage>({ events: list, nextCursor: nullableStr })
export const agentEventSummarySchema = topLevel<AgentEventSummary>({ from: str, to: str, tzOffsetMinutes: num, days: list, members: list })
export const agentEventSettingsSchema = topLevel<AgentEventSettings>({
  updatedAt: nullableStr, updatedBy: nullableStr, history: list, retentionDays: num, viewers: str,
})
export const agentEventRetentionPreviewSchema = topLevel<AgentEventRetentionPreview>({ days: num, olderThan: str, wouldDelete: num })
export const agentEventViewersSchema = topLevel<AgentEventViewers>({ mode: str, viewers: list })
export const sandboxImpactSchema = topLevel<SandboxImpact>({
  from: str, to: str, byHost: list, bySkill: list, byPlace: list, total: num, truncated: bool,
})
export const agentSandboxSchema = topLevel<AgentSandboxView>({
  settings: obj, defaultAllowedDomains: list, overrides: list, updatedAt: nullableStr, updatedBy: nullableStr, history: list,
})
// 「ブラウザ操作」 (shared/types/agent-browser.ts)
export const agentBrowserSchema = topLevel<AgentBrowserView>({
  settings: obj, overrides: list, updatedAt: nullableStr, updatedBy: nullableStr, history: list, siteParts: z.optional(list), signIns: z.optional(list),
})
// 「ブラウザ操作に使う PC」 (shared/types/browser-devices.ts) and 「使える人」 (shared/types/browser-lines.ts)
export const browserDevicesSchema = topLevel<BrowserDevicesList>({ items: list, more: bool, history: list })
// 「だれがどのサイトを使ったか」 (shared/types/browser-runs.ts)
export const browserRunsSchema = topLevel<BrowserRunsList>({ runs: list, more: bool, unanswered: list, people: list, hosts: list })
// 「ブラウザ操作の記録」 (shared/types/browser-recordings.ts)
export const browserRecordingsSchema = topLevel<BrowserRecordingsList>({ items: list, more: bool })
export const browserRecordingSchema = topLevel<BrowserRecordingDetail>({
  id: str, userId: str, name: nullableStr, domain: str, lines: num, createdAt: str, deleteAt: str, mine: bool, content: obj,
})
export const browserRecordingDeletedSchema = topLevel<{ deleted: true }>({ deleted: z.literal(true) })
// 「外部の読み込み先」 waiting for an owner / admin (shared/types/browser-blocked-hosts.ts)
export const browserBlockedHostsSchema = topLevel<BrowserBlockedHostsView>({ items: list })
// 「Skill の承認」 (shared/types/browser-skills.ts)
export const browserSkillsSchema = topLevel<BrowserSkillsView>({ items: list, complete: z.optional(z.boolean()) })
export const browserSkillSchema = topLevel<BrowserSkillView>({
  name: str, path: str, department: nullableStr, declarationHash: str, files: str,
  status: z.enum(['waiting', 'approved', 'pre_approved', 'text_changed', 'revoked', 'invalid']),
  problem: nullableStr, domain: nullableStr, writes: list, neverRead: list, afterRead: list, accountMarker: nullableStr,
  approval: z.nullable(obj), sends: z.optional(list),
})
/** GET /browser-skill-approvals?steps=: a Skill's steps now, who changed them when, and the steps its approval saw. */
export const browserSkillStepsSchema = topLevel<BrowserSkillStepsView>({
  skill: str, files: str, now: z.nullable(list), editedBy: z.nullable(obj), editedAt: nullableStr, textChanged: bool, atApproval: z.nullable(obj),
})
export const browserSkillRevokedSchema = topLevel<{ revoked: true }>({ revoked: z.literal(true) })
export const browserSkillRequestsSchema = topLevel<BrowserSkillRequestsView>({ requests: list })
export const browserSkillRequestSchema = topLevel<BrowserSkillRequestView>({
  id: str, draftId: str, version: z.optional(str), name: str, domain: str, skillPath: str, state: z.enum(['pending', 'writing', 'approved', 'declined', 'replaced']),
  requestedBy: obj, requestedAt: str, writes: list, neverRead: list, afterRead: list, accountMarker: nullableStr, declaration: str, steps: str, domainRegistered: bool,
  decidedBy: z.nullable(obj), decidedAt: nullableStr, mode: z.nullable(z.enum(['per_run', 'pre_approved'])), mine: bool, replaces: z.optional(z.literal(true)),
})
/** POST /browser-devices-enable: every PC made usable with one press. */
export const browserDevicesEnabledSchema = topLevel<{ devices: BrowserDeviceView[] }>({ devices: list })
export const browserDeviceSchema = topLevel<BrowserDeviceView>({
  id: str, userId: str, label: str, state: z.enum(['pending', 'enabled', 'revoked']), revokeReason: nullableStr,
  requestedAt: str, enabledAt: nullableStr, enabledBy: nullableStr, revokedAt: nullableStr, revokedBy: nullableStr, lastUsedAt: nullableStr,
})
export const browserSiteGrantsSchema = topLevel<BrowserSiteGrantsView>({ sites: list, defaultLevel: str, grants: list })
export const agentStopSchema = topLevel<AgentStopView>({ active: list, history: list, unsupported: list, keys: obj })

// 「もう一方の AI に聞く」 (shared/types/second-opinion.ts)
export const secondOpinionSchema = topLevel<SecondOpinionView>({ allowed: bool, updatedAt: nullableStr, updatedByName: nullableStr })

// 「送ったメールを見られる人」 (shared/types/mail-visibility.ts)
export const mailVisibilitySchema = topLevel<MailVisibilityView>({ level: z.enum(MAIL_VISIBILITY_LEVELS), updatedAt: nullableStr, updatedByName: nullableStr })

// 「記録とやることの一覧を使う」 (shared/types/records.ts)
export const recordSettingsSchema = topLevel<RecordSettings>({ enabled: bool, updatedAt: nullableStr })

// 「使う機能」 (shared/types/features.ts)
export const featuresSchema = topLevel<FeaturesView>({ features: obj, canEdit: bool, updatedAt: nullableStr, updatedBy: nullableStr, updatedByName: nullableStr })
// 「画面に出す物」's company 最初の値 (shared/types/record-switches.ts); `following` only for owners / admins.
export const recordSwitchDefaultsSchema = topLevel<RecordSwitchDefaults>({
  defaults: obj, canEdit: bool, updatedAt: nullableStr, updatedBy: nullableStr, updatedByName: nullableStr, following: z.optional(obj), members: z.optional(z.number()),
})
// 会社が必須にする仕事 (shared/types/record-switches.ts RequiredWorkView).
export const requiredWorkSchema = topLevel<RequiredWorkView>({ work: list })
// 「使う機能」's one choice: both views after it (shared/types/record-switches.ts RecordUseView).
export const recordUseSchema = topLevel<RecordUseView>({ features: featuresSchema, defaults: recordSwitchDefaultsSchema })

// Tasks, inbox and absences
export const taskSettingsSchema = topLevel<TaskSettingsView>({
  settings: obj, canEdit: bool, updatedAt: nullableStr, updatedBy: nullableStr, updatedByName: nullableStr,
})
export const inboxSettingsSchema = topLevel<InboxSettingsView>({ settings: obj, canEdit: bool, updatedAt: nullableStr, updatedBy: nullableStr })
export const memberAbsencesSchema = topLevel<MemberAbsencesView>({ userId: str, absences: list, canEdit: bool, covering: list, today: str })
export const absenceCreatedSchema = topLevel<AbsenceCreated>({ absence: obj, delegateCannotRead: num })
export const absenceRemovedSchema = topLevel<{ removed: true }>({ removed: bool })

// 見える人のまとまり (groups)
export const memberGroupSchema = topLevel<MemberGroup>({ id: str, name: str, memberIds: list, usedIn: list, createdAt: str })
export const memberGroupsSchema = topLevel<MemberGroupsView>({ groups: list })
// 仕事の説明: those handed over that the caller reads.
export const workStoriesSchema = topLevel<StoryList>({
  stories: z.array(topLevel<StoryListLine>({ id: str, title: str, speaker: str, version: num, handedAt: str, due: nullableStr })),
  more: z.optional(z.literal(true)),
})
// 外から届く知らせ (webhooks.md, outside-works.md): endpoints, events, who a kind of work goes to, the works.
export const webhookEndpointsSchema = topLevel<WebhookEndpointsAnswer>({ endpoints: list, events: list, nextBefore: nullableStr })
export const webhookEndpointSchema = topLevel<WebhookEndpointView>({
  id: str, pluginId: str, label: str, url: str, enabled: bool, problem: nullableStr, eventTypes: list, secretVersion: num, previousValidUntil: nullableStr,
  lastReceivedAt: nullableStr, ignored: z.nullable(obj), createdAt: str, createdBy: str, secretSetAt: str, secretSetBy: str, updatedAt: str, updatedBy: str,
})
export const webhookCreatedSchema = topLevel<WebhookEndpointCreated>({ endpoint: obj, secret: str })
export const outsideWorkRoutesSchema = topLevel<{ routes: OutsideWorkRouteView[] }>({ routes: list })
export const outsideWorksSchema = topLevel<OutsideWorksPage>({ works: list, nextBefore: z.optional(nullableStr) })
export const outsideWorkCountsSchema = topLevel<OutsideWorkCountsView>({ days: list, kinds: list })
export const groupDeletedSchema = topLevel<{ deleted: true }>({ deleted: bool })

// 自動の仕事 (shared/types/jobs.ts)
const jobShape = {
  id: str, name: str, state: str, actingUserId: str, latestVersion: z.number(), approvedVersion: z.nullable(z.number()), accepted: z.boolean(),
  pausedReason: nullableStr, waiting: nullableStr, createdBy: str, createdAt: str, updatedAt: str,
  // Absent from a server before PR 4: the page says less, nothing breaks.
  trigger: z.optional(z.looseObject({})), placement: z.optional(str), nextSlot: z.optional(nullableStr),
  lastOccurrence: z.optional(z.nullable(z.looseObject({}))), versions: z.optional(z.array(z.unknown())),
  approved: z.optional(z.nullable(z.looseObject({}))), latestConsentAccepted: z.optional(z.boolean()), you: z.optional(z.looseObject({})),
  // A deliverable place outside (jobs.md): absent from an older server.
  deliverTo: z.optional(z.nullable(z.looseObject({}))),
  // Stage 4-0: the version shown is of a shape this console does not read (absent from an older server).
  needsUpdate: z.optional(z.literal(true)),
  // Stage 4a ①: an event job's stopped chain, worded for this viewer (absent from an older server).
  chainStopped: z.optional(z.nullable(z.looseObject({}))),
  // Member proposals (jobs.md "Member proposals"): the proposal a job came from (absent from an older server; shown by PR B).
  proposal: z.optional(z.nullable(z.looseObject({}))),
}
export const jobSchema = topLevel<JobView>(jobShape)
export const jobUpdatedSchema = topLevel<JobView & { changed: boolean }>({ ...jobShape, changed: z.boolean() })
export const jobListSchema = topLevel<JobList>({ stopped: z.boolean(), canManage: z.boolean(), jobs: z.array(z.unknown()) })
export const jobOccurrencesSchema = topLevel<{ occurrences: JobOccurrenceView[] }>({ occurrences: z.array(z.unknown()) })
export const jobsStopSchema = topLevel<{ stopped: boolean }>({ stopped: z.boolean() })
// An event-triggered job's start record (jobs.md "Event-triggered jobs"): the records the admin reads, from the query.
export const jobStartChoicesSchema = topLevel<RecordQueryResult>({ total: z.number(), records: z.array(z.unknown()), more: z.optional(z.literal(true)), outside: z.optional(obj) })
// 「もう一度」 (jobs.md, B PR 5b)
export const jobRetrySchema = topLevel<JobRetryResult>({ occurrence: obj })
export const jobReconcileSchema = topLevel<{ occurrenceId: string }>({ occurrenceId: str })
// Member proposals (jobs.md "Member proposals", PR B): an owner / admin's list and a return. Each entry's fields the page reads.
const jobProposalEntry = z.looseObject({
  id: str, jobId: str, proposerId: str, submittedVersion: num, state: str, returnReason: z.nullable(str), createdAt: str,
}) as unknown as z.ZodMiniType<JobProposalView>
export const jobProposalListSchema = topLevel<{ proposals: JobProposalView[] }>({ proposals: z.array(jobProposalEntry) })
export const jobProposalReturnedSchema = topLevel<{ proposal: JobProposalView }>({ proposal: jobProposalEntry })

// 会社の Skill (the Skill shelf of a company without the shared folder)
export const shelfListSchema = topLevel<ShelfListView>({ items: list })
export const shelfVersionsSchema = topLevel<ShelfVersionsView>({ item: obj, versions: list, history: list })
export const shelfPublishResultSchema = topLevel<ShelfPublishResult>({ item: obj, changed: bool })
export const shelfRemovedSchema = topLevel<{ removed: true }>({ removed: bool })
export const shelfRequestsSchema = topLevel<ShelfRequestsView>({ requests: list })
export const shelfRequestContentSchema = topLevel<ShelfRequestContent>({ id: str, name: str, version: str, files: list })
export const shelfRequestDecidedSchema = topLevel<ShelfRequestDecided>({ request: obj, item: z.optional(obj) })

// API keys, plugins and connectors
export const brokerSchema = topLevel<BrokerView>({
  status: obj, settings: obj, services: list, keys: list, departments: list, history: list, check: z.optional(obj), createdKeyId: z.optional(z.string()),
})
export const pluginListSchema = topLevel<{ plugins: PluginListItem[] }>({ plugins: list })
export const pluginSchema = topLevel<PluginDetail>({
  plugin: obj, mapping: nullableObj, mappingVersions: list, policies: list, labels: obj,
  mappingErrors: list, autoAcknowledgements: list, history: list, readScope: obj,
})
export const pluginAudienceSchema = topLevel<PluginAudienceView>({ chosen: bool, revision: num, subjects: list, records: num, cannotReadFolder: list })
export const pluginAudiencePreviewSchema = topLevel<PluginAudiencePreview>({ records: num, gained: obj, cannotReadFolder: list })
export const pluginMappingCheckSchema = topLevel<PluginMappingCheck>({ reachable: bool, reason: nullableStr, objects: obj, checkedAt: str })
export const importReportSchema = topLevel<ImportReport>({ status: str, reason: nullableStr, objects: obj, startedAt: str, finishedAt: str })
export const connectionRenewSchema = topLevel<{ connectionId: string }>({ connectionId: str })
export const pluginRolesSchema = topLevel<PluginRolesView>({ pluginId: str, label: str, roles: list, overrides: list, history: list })
/** A business's sheets copied into company spreadsheets (server services/sheet-copies.ts). */
export const pluginSheetsSchema = topLevel<PluginSheetsView>({ pluginId: str, sheets: list })
/** Who can open a file, before choosing it (nothing written). */
export const sheetCheckSchema = topLevel<SheetOpenersView>({
  verdict: str as unknown as z.ZodMiniType<SheetAudienceVerdict>, groups: list as unknown as z.ZodMiniType<string[]>, people: list as unknown as z.ZodMiniType<string[]>, companyWide: bool,
})
/** What a press of 「残った内容を消す」 did: rows emptied, rows still left, why the first one left was not emptied. */
export const sheetEmptySchema = topLevel<{ emptied: number; left: number; reason: string | null }>({ emptied: num, left: num, reason: nullableStr })
export const pluginStepSkillsSchema = topLevel<PluginStepSkillsView>({ steps: list })
/** A plugin's timed steps and who runs each: each row checked (a row the screen cannot read refuses the answer). */
export const stepJobSchema = topLevel<StepJobView>({
  step: str, label: str, responsible: nullableStr, jobId: nullableStr,
  state: z.nullable(z.enum(['draft', 'active', 'paused', 'retired'])),
  suggested: z.array(str),
  choosable: z.array(str),
})
export const pluginStepJobsSchema = topLevel<PluginStepJobsView>({ steps: z.array(stepJobSchema) })
export const stepJobClearedSchema = topLevel<{ cleared: boolean }>({ cleared: bool })
export const googleSchema = topLevel<GoogleAdminView>({
  vaultEnabled: bool, configured: bool, clientId: nullableStr, secretLast4: nullableStr, domain: nullableStr,
  enabled: bool, redirectUri: str, practice: bool, operatorStopped: bool, updatedAt: nullableStr,
  updatedBy: nullableStr, grants: list, history: list, picker: obj, featuresOff: list, companyFeatures: list,
})
export const googleRelaySchema = topLevel<GoogleRelayAdminView>({
  available: bool, reason: nullableStr, services: list, capPerMemberPerDay: num, stopped: bool, members: list, records: list,
  sharedDrives: optionalList,
})
export const slackSchema = topLevel<SlackAdminView>({
  vaultEnabled: bool, configured: bool, teamId: nullableStr, clientId: nullableStr, clientSecretLast4: nullableStr,
  hasBotToken: bool, enabled: bool, operatorStopped: bool, practice: bool, redirectUri: str, eventsUrl: str,
  grants: list, history: list,
})
export const coreConnectorsSchema = topLevel<CoreConnectorsView>({ connectors: list, roles: list })
export const minutesFolderSchema = topLevel<MinutesFolderSetting>({ folder: nullableStr, choices: list, meetings: str, bundleQuestionDays: num })
export const meetingDuplicatesSchema = topLevel<MeetingDuplicates>({ groups: list })
export const meetingDuplicatesMergedSchema = topLevel<MeetingDuplicatesMerged>({ keptId: str, merged: list, failed: list })

// 「預かり」: the holding place's review (shared/types/private-holding.ts, private-folders.md "Holding: review").
// Checked field by field: the page decides what may be taken in from these, so a shape it does not
// know is refused rather than guessed at.
const holdingKind = z.enum(['changed', 'deleted', 'backup', 'personal', 'names-only'])
const holdingItemShape = {
  itemId: str,
  scopeId: str,
  folderPath: str,
  folderGone: z.boolean(),
  userId: str,
  userName: nullableStr,
  cause: z.enum(['readers', 'left-company', 'folder-deleted', 'role', 'rules']),
  state: z.enum(['waiting', 'taking']),
  receivedAt: str,
  expiresAt: str,
  counts: z.looseObject({ changed: z.number(), deleted: z.number(), backup: z.number(), personal: z.number(), namesOnly: z.number() }),
  bytes: z.number(),
}
const holdingItemSchema: z.ZodMiniType<HoldingReviewItem> = z.looseObject(holdingItemShape)
const holdingFileSchema: z.ZodMiniType<HoldingReviewFile> = z.looseObject({
  idx: z.number(),
  path: str,
  kind: holdingKind,
  size: z.number(),
  label: nullableStr,
  held: z.boolean(),
  dropped: z.nullable(z.enum(['too-large', 'secret'])),
  takeable: z.boolean(),
  standing: z.enum(['unchanged', 'changed', 'unknown']),
  inFolderNow: z.boolean(),
})
export const holdingListSchema: z.ZodMiniType<HoldingReviewList> = z.looseObject({ items: z.array(holdingItemSchema) })
export const holdingDetailSchema: z.ZodMiniType<HoldingReviewDetail> = z.looseObject({ ...holdingItemShape, files: z.array(holdingFileSchema) })
export const holdingTakeSchema = topLevel<HoldingTakeResult>({ state: z.literal('taken'), commit: nullableStr, placed: list, skipped: list })
export const holdingDiscardSchema = topLevel<HoldingDiscardResult>({ state: z.literal('discarded') })
