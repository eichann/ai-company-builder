/**
 * Companies and their members: creating a company (repository, seeded folders,
 * rows, default departments, permission scopes — all or nothing), renaming it, and who
 * belongs to it with which role.
 *
 * Role rules (.claude/rules/server.md "Accounts and roles"): only owners grant owner/admin;
 * the last owner can never be demoted; removing a member — or promoting them
 * to owner/admin — deletes every rule naming them in the company.
 *
 * Who may create a company, and whom a company may add directly (2026-10-31):
 * creating one is for the server's operators (OPERATOR_USER_IDS), except the
 * very first company of a fresh server; adding an account directly is only
 * for someone who once accepted an invitation to this company — everyone
 * else joins by accepting an invitation, so nobody is put into a company
 * without agreeing to it.
 */
import type { AccountDirectory } from '../ports/accounts'
import type { Clock, IdGenerator } from '../ports/clock'
import type { ClientActivityRepository } from '../ports/client-activity'
import type { CompanyRepository, CompanyRow } from '../ports/companies'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import type { RepoStore } from '../ports/repo-store'
import type { TrackReaderChange } from './holding-tickets'
import { DEFAULT_COMPANY_FOLDER_KIND, hasCompanyFolder, type CompanyFolderKind } from '../../shared/core/company-folder'
import { STARTING_SHAPES, type StartingShape } from '../../shared/core/record-use'
import { clientBuildOf, parseClientVersion, supportsAgentEvents } from '../lib/client-version'
import { isOwner, type Member } from './access'
import type { CompanyCreationPolicy } from './company-creation-policy'
import { ok, refuse, type Outcome } from './outcome'
import { logError, logId } from '../lib/error-log'

// Default departments for new companies
// Folder names are intentionally the same as the Japanese department names —
// the department folder pattern allows Japanese (shared/core/names.ts)
export const DEFAULT_DEPARTMENTS = [
  { name: '営業部', nameEn: 'Sales', folder: '営業部', icon: 'Storefront', color: '#3b82f6', description: '顧客対応、提案書作成、売上管理' },
  { name: '経理部', nameEn: 'Accounting', folder: '経理部', icon: 'ChartPie', color: '#10b981', description: '経費処理、月次決算、予算管理' },
  { name: '人事部', nameEn: 'HR', folder: '人事部', icon: 'Users', color: '#ec4899', description: '採用、労務管理、研修企画' },
  { name: 'コンテンツ', nameEn: 'Contents', folder: 'コンテンツ', icon: 'Article', color: '#8b5cf6', description: 'ブログ、SNS、マーケティング資料' },
  { name: '開発部', nameEn: 'Development', folder: '開発部', icon: 'Code', color: '#6366f1', description: 'プロダクト開発、技術調査' },
  { name: '総務', nameEn: 'General Affairs', folder: '総務', icon: 'Buildings', color: '#f59e0b', description: '社内調整、備品管理、総合窓口' },
]

export const MAX_COMPANY_NAME_LENGTH = 100

export type MemberRole = 'owner' | 'admin' | 'member'

export interface MemberView {
  id: string
  userId: string
  companyId: string
  role: string
  createdAt: string
  email: string | null
  name: string | null
}

export interface MemberActivityView {
  userId: string
  role: string
  email: string | null
  name: string | null
  clientVersion: string | null
  build: { semver: string; sha: string | null; commitDate: string | null; dev: boolean } | null
  clientPlatform: string | null
  lastSeenAt: string | null
  lastFetchAt: string | null
  lastPushAt: string | null
  /** Does this build send the AI action log (lib/client-version.ts)? Unknown = false. */
  supportsAgentEvents: boolean
}

/**
 * The refusal of POST /api/companies for a signed-in non-operator. Japanese on
 * purpose: released desktop apps show `error` as it is (the admin console
 * shows it through the code).
 */
export const COMPANY_CREATION_FORBIDDEN = {
  code: 'COMPANY_CREATION_RESTRICTED',
  error: '新しい会社を作れるのは、このサーバーの運用担当者だけです。会社に参加するには、その会社の管理者から届いた招待リンクを開いてください。',
} as const

/**
 * POST /api/companies when a step of creating the company failed (repository,
 * seeding, rows): nothing was kept. Japanese for the admin console, which
 * shows it as it is (admin/src/lib/errors.ts).
 */
export const COMPANY_CREATION_FAILED = {
  code: 'COMPANY_CREATION_FAILED',
  error: '会社を作成できませんでした。途中までの内容は残していません。少し待ってから、もう一度お試しください。',
} as const

/** The refusal of POST /:id/members for an account that never accepted this company's invitation. */
export const INVITATION_REQUIRED = {
  code: 'INVITATION_REQUIRED',
  error: 'This account has not accepted an invitation to this company. Send an invitation link instead.',
} as const

export interface CompanyServiceDeps {
  companies: CompanyRepository
  memberships: MembershipRepository
  companyData: CompanyDataSource
  clientActivity: ClientActivityRepository
  accounts: AccountDirectory
  repoStore: RepoStore
  clock: Clock
  ids: IdGenerator
  /**
   * Joining, a role change or a removal changes who reads private folders: each runs inside it,
   * with the holding tickets it opens or cancels (services/holding-tickets.ts, private-folders.md
   * "Access removed").
   */
  trackReaderChange: TrackReaderChange
  /** COMPANY_CREATION_POLICY (services/company-creation-policy.ts); only `operator` exists today. */
  creationPolicy: CompanyCreationPolicy
  /** A server operator (OPERATOR_USER_IDS, lib/config.ts): may create companies. */
  isOperator: (userId: string) => boolean
  /**
   * Index the new company's records now (services/record-index.ts: the core types). A company
   * with the folder gets them at its first push; one without never pushes, so it is indexed
   * here (and at every start, index.ts). Never rejects. Absent → nothing.
   */
  indexRecords?: (companyId: string) => Promise<void>
  /** In removeMember's transaction: the scheduled jobs they are responsible for pause (jobs.md). Absent → nothing. */
  onMemberLeft?: (companyId: string, userId: string, actorId: string) => void
  /** In changeRole's transaction, after the change: a job the new role no longer covers pauses (jobs.md). Absent → nothing. */
  onRoleChanged?: (companyId: string, userId: string, actorId: string) => void
}

// Slug from a name: lowercase ASCII words joined by '-'
function createSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

export function createCompanyService(deps: CompanyServiceDeps) {
  const { companies, memberships, companyData, clientActivity, accounts, repoStore, clock, ids, creationPolicy, isOperator, trackReaderChange } = deps
  // Company handles (ports/company-data.ts): the company is always the member's / the one just checked.
  const scopesOf = (companyId: string) => companyData.forCompany(companyId).scopes

  // A unique slug: the requested slug (admin API) or the name, sanitized, plus
  // a suffix from the new company's own id — always, whether or not the base
  // is in use. Slugs are unique across the server, and the old rule (`abe`,
  // else `abe-2`, `abe-3`…) told the creator that another company already had
  // `abe` (2026-10-31). Now the answer depends only on the request and the
  // new id. Japanese-only names give an empty base: `company-<id>`, as before.
  // Existing slugs are never changed; nothing routes by slug.
  function buildUniqueSlug(name: string, requestedSlug: unknown, companyId: string): string {
    const trim = (s: string) => s.slice(0, 60).replace(/-+$/, '')
    const base =
      (typeof requestedSlug === 'string' && trim(createSlug(requestedSlug))) ||
      trim(createSlug(name)) ||
      'company'
    const own = companyId.toLowerCase().replace(/[^a-z0-9]/g, '')
    const short = `${base}-${own.slice(0, 8)}`
    // Another company with the same base and the same first 8 id characters:
    // the whole id is unique, and still says nothing about the other company.
    return companies.isSlugTaken(short) ? `${base}-${own}` : short
  }

  function initializeDefaultDepartments(companyId: string, userId: string): void {
    const timestamp = clock.now()
    // The company this service has just created.
    const departments = companyData.forCompany(companyId).departments
    DEFAULT_DEPARTMENTS.forEach((dept, index) => {
      departments.insert({
        id: ids.newId(),
        name: dept.name,
        nameEn: dept.nameEn,
        folder: dept.folder,
        icon: dept.icon,
        color: dept.color,
        description: dept.description,
        sortOrder: index,
        createdAt: timestamp,
        createdBy: userId,
      })
    })
  }

  /**
   * Create a company owned by `ownerId` (the route checks `mayCreate` first),
   * with the shared company folder (`git`, the default) or without (`none`: no
   * repository; not changeable later), all or nothing: the repository with its seeded department folders, then
   * the rows (company, owner membership, default departments, permission
   * scopes) in one transaction. If any step fails, the rows are rolled back,
   * the repository this call created is removed, and the answer is
   * COMPANY_CREATION_FAILED — never a company without its repository,
   * departments or scopes that only looked created (code review 2026-11).
   *
   * The repository comes first because seeding is asynchronous (a push
   * through the checker, which reads no database rows) and a SQLite
   * transaction must stay synchronous; nobody can reach the repository
   * before the membership row exists.
   */
  async function tryCreate(ownerId: string, name: string, requestedSlug: unknown, folderKind: CompanyFolderKind = DEFAULT_COMPANY_FOLDER_KIND, startingShape?: StartingShape): Promise<Outcome<CompanyRow>> {
    const id = ids.newId()
    const slug = buildUniqueSlug(name, requestedSlug, id)
    const timestamp = clock.now()
    // A company without the shared folder (owner decision 2026-11-07) gets no repository at all:
    // its departments are its rows (services/company-folder.ts).
    const withFolder = hasCompanyFolder(folderKind)

    try {
      // Filesystem = source of truth: the department folders exist before their rows
      let repoPath: string | null = null
      if (withFolder) {
        repoPath = await repoStore.createCompanyRepo(id)
        await repoStore.seedCompanyRepo(id, repoPath, DEFAULT_DEPARTMENTS.map(d => d.folder))
      }
      // Joining is a change of who reads (nothing to read yet here): memberships.insert runs only inside track.
      trackReaderChange(id, { cause: 'role', byUser: ownerId }, () => {
        companies.insert({ id, name: name.trim(), slug, ownerId, repoPath, createdAt: timestamp, folderKind })
        memberships.insert({ id: ids.newId(), userId: ownerId, companyId: id, role: 'owner', createdAt: timestamp })
        initializeDefaultDepartments(id, ownerId)
        // Company-wide `everyone: read + write` and one inheriting scope per department
        scopesOf(id).ensureCompanyScope(ownerId)
        scopesOf(id).syncCompanyScopes()
        // The records feature starts on for a new company (管理画面の見直し 2-4: business plugins,
        // minutes and tasks need it). Existing companies keep theirs; the admin console's
        // 「仕事の進め方」 has the switch (records.md "Off per company").
        companyData.forCompany(id).records.setEnabled(true, ownerId, timestamp)
        // 「最初の形」 (shared/core/record-use.ts): the 「画面に出す物」 最初の値 the creator picked, with the company or not at all.
        // None picked (an older admin console) = nothing stored: every kind on, as before.
        if (startingShape) companyData.forCompany(id).tasks.saveCompanyRecordSwitches(JSON.stringify(STARTING_SHAPES[startingShape].defaults), ownerId, timestamp)
      })
    } catch (e) {
      logError('companies', 'failed to create the company; nothing was kept', e, { company: logId(id) })
      try {
        if (withFolder) await repoStore.removeCompanyRepo(id)
      } catch (removeError) {
        logError('companies', 'failed to remove the repository of a company that was not created', removeError, { company: logId(id) })
      }
      return refuse('unavailable', COMPANY_CREATION_FAILED.error, { code: COMPANY_CREATION_FAILED.code })
    }

    // No push will ever index a company without the folder: its core types (やること…) are made now.
    if (!withFolder) await deps.indexRecords?.(id)
    return ok(companies.findById(id)!)
  }

  return {
    listForUser(userId: string): Array<CompanyRow & { role: string }> {
      return companies.listForUser(userId)
    },

    /** The company a member belongs to (undefined only if the row vanished). */
    get(member: Member): CompanyRow | undefined {
      return companies.findById(member.companyId)
    },

    /**
     * May this signed-in account create a company? Under the `operator`
     * policy (the default and only one so far): operators may; anyone else
     * only while the server has no company at all — the first account of a
     * fresh server (sign-up needs an invitation after it, and an invitation
     * needs a company) sets up the first company, as the self-hosting guide
     * says. Checked before the body (who → body → rules).
     */
    mayCreate(userId: string): Outcome<void> {
      // `approved` / `self_serve` are not implemented: the server refuses to
      // start with them, and if one ever got here it would allow nobody.
      if (creationPolicy === 'operator' && (isOperator(userId) || !companies.anyExists())) return ok(undefined)
      return refuse('forbidden', COMPANY_CREATION_FORBIDDEN.error, { code: COMPANY_CREATION_FORBIDDEN.code })
    },

    tryCreate,

    /** tryCreate for callers without an HTTP answer (tests, scripts): throws when nothing was created. */
    async create(ownerId: string, name: string, requestedSlug: unknown, folderKind?: CompanyFolderKind, startingShape?: StartingShape): Promise<CompanyRow> {
      const created = await tryCreate(ownerId, name, requestedSlug, folderKind, startingShape)
      if (!created.ok) throw new Error(`Company creation failed: ${created.body.error}`)
      return created.value
    },

    /** Only the display name changes: the slug, repository and folders stay. */
    rename(member: Member, name: string): CompanyRow {
      companies.rename(member.companyId, name, clock.now())
      return companies.findById(member.companyId)!
    },

    members(member: Member): MemberView[] {
      const rows = memberships.listByCompany(member.companyId)
      const users = accounts.byIds(rows.map(m => m.user_id))
      return rows.map(m => {
        const userInfo = users.get(m.user_id)
        return {
          id: m.id,
          userId: m.user_id,
          companyId: m.company_id,
          role: m.role,
          createdAt: m.created_at,
          email: userInfo?.email ?? null,
          name: userInfo?.name ?? null,
        }
      })
    },

    /** Which app build each member last used and when they last synced (lib/client-activity.ts). */
    clientActivity(member: Member): MemberActivityView[] {
      const rows = memberships.listByCompany(member.companyId)
      const activity = clientActivity.forCompany(member.companyId)
      const users = accounts.byIds(rows.map(m => m.user_id))
      return rows.map(m => {
        const row = activity.get(m.user_id)
        const parsed = parseClientVersion(row?.client_version)
        const userInfo = users.get(m.user_id)
        return {
          userId: m.user_id,
          role: m.role,
          email: userInfo?.email ?? null,
          name: userInfo?.name ?? null,
          clientVersion: row?.client_version ?? null,
          build: parsed ? clientBuildOf(parsed) : null,
          clientPlatform: row?.client_platform ?? null,
          lastSeenAt: row?.last_seen_at ?? null,
          lastFetchAt: row?.last_fetch_at ?? null,
          lastPushAt: row?.last_push_at ?? null,
          supportsAgentEvents: supportsAgentEvents(row?.client_version),
        }
      })
    },

    /**
     * Add an existing account (an owner/admin acting). Only owners may hand
     * out owner/admin (as with changeRole): an admin who could add an owner
     * could add a second account of their own as owner and take the company
     * over. Only an account that once accepted an invitation to this company
     * (typically a removed member coming back): anyone else — another
     * company's people included — joins by accepting an invitation, never
     * without agreeing. An unknown id and an account that never accepted get
     * the same 403, so the answer does not tell whether an account exists.
     */
    addMember(actor: Member, userId: string, role: MemberRole): Outcome<{ id: string; userId: string; companyId: string; role: MemberRole; createdAt: string }> {
      if (role !== 'member' && !isOwner(actor.role)) {
        return refuse('forbidden', 'Only owners can add owners or admins')
      }
      if (!companyData.forCompany(actor.companyId).invitations.acceptedBy(userId) || !accounts.byIds([userId]).has(userId)) {
        return refuse('forbidden', INVITATION_REQUIRED.error, { code: INVITATION_REQUIRED.code })
      }
      if (memberships.roleOf(actor.companyId, userId) !== null) {
        return refuse('conflict', 'User is already a member')
      }
      const id = ids.newId()
      const timestamp = clock.now()
      // Coming back can give private folders back (an owner / admin reads every one): the holding
      // ticket left when they were removed is cancelled in the same transaction.
      trackReaderChange(actor.companyId, { cause: 'role', byUser: actor.userId }, () =>
        memberships.insert({ id, userId, companyId: actor.companyId, role, createdAt: timestamp }))
      return ok({ id, userId, companyId: actor.companyId, role, createdAt: timestamp })
    },

    /**
     * Change a member's role (an owner acting). The last owner can never be
     * demoted — not by another owner (there is none) and not by themselves —
     * so a company always keeps someone who can manage it.
     */
    changeRole(actor: Member, targetUserId: string, role: MemberRole): Outcome<{ userId: string; companyId: string; role: MemberRole }> {
      const companyId = actor.companyId
      const current = memberships.roleOf(companyId, targetUserId)
      if (current === null) {
        return refuse('not-found', 'Member not found')
      }
      if (current !== role) {
        // A demoted owner/admin reads only the private folders a rule names them on (holding tickets for the rest).
        const changed = trackReaderChange(companyId, { cause: 'role', byUser: actor.userId }, () => {
          if (current === 'owner' && memberships.countOwners(companyId) <= 1) return false
          memberships.updateRole(companyId, targetUserId, role, clock.now())
          // Owner/admin read and write everything; rules naming them are moot
          // and must not come back unnoticed if they are demoted later.
          if (role === 'owner' || role === 'admin') scopesOf(companyId).deleteUserRules(targetUserId)
          deps.onRoleChanged?.(companyId, targetUserId, actor.userId)
          return true
        })
        if (!changed) {
          return refuse('bad-request', 'The last owner cannot be demoted. Make another member an owner first.')
        }
      }
      return ok({ userId: targetUserId, companyId, role })
    },

    /**
     * Remove a member (an owner/admin acting; never an owner). Membership,
     * management rights, every rule naming them (private folders included), their
     * business roles and their place on members-only records' lists go together: re-adding the account later starts from nothing
     * instead of silently restoring their old access.
     */
    removeMember(actor: Member, targetUserId: string): Outcome<void> {
      const companyId = actor.companyId
      if (memberships.roleOf(companyId, targetUserId) === 'owner') {
        return refuse('forbidden', 'Cannot remove the owner')
      }
      // Every private folder they read is lost to them: a holding ticket each, in this transaction.
      trackReaderChange(companyId, { cause: 'left-company', byUser: actor.userId }, () => {
        memberships.delete(companyId, targetUserId)
        scopesOf(companyId).removeManagerFromCompany(targetUserId)
        scopesOf(companyId).removeSkillEditorFromCompany(targetUserId)
        scopesOf(companyId).deleteUserRules(targetUserId)
        // They belong to no department of it any more (tasks.md "Department membership"), and are
        // in no group (below): both decide who reads restricted places, so both are recorded
        // (permission_history, server.md "Groups").
        const handle = companyData.forCompany(companyId)
        const at = clock.now()
        for (const departmentId of handle.tasks.departmentIdsOf(targetUserId)) {
          const before = handle.tasks.departmentMemberIds(departmentId)
          handle.permissionHistory.append({
            action: 'department-members', detail: { departmentId, before, after: before.filter(id => id !== targetUserId), via: 'left-company' }, at, byUser: actor.userId,
          })
        }
        for (const group of handle.groups.list().filter(g => g.memberIds.includes(targetUserId))) {
          handle.permissionHistory.append({
            action: 'group-members', detail: { groupId: group.id, before: group.memberIds, after: group.memberIds.filter(id => id !== targetUserId), via: 'left-company' }, at, byUser: actor.userId,
          })
        }
        handle.tasks.removeMember(targetUserId, actor.userId, at)
        // …and on no members-only record's list (records.md "Members-only records").
        companyData.forCompany(companyId).records.forgetMember(targetUserId)
        // …and what the AI could not correct for them (a run's own lines, read by them alone) goes.
        companyData.forCompany(companyId).aiRuns.forgetCorrectionLeft(targetUserId)
        // …and no question of a colleague's AI waits for them: it is back with the work's person (run-questions.ts).
        companyData.forCompany(companyId).runQuestions.giveBackFrom(targetUserId)
        // …and in no group (server.md "Groups"): joining again starts from nothing.
        companyData.forCompany(companyId).groups.forgetMember(targetUserId)
        // …and hold no business role (plugin-roles.md): a role reads student data through a connector's calls.
        companyData.forCompany(companyId).pluginRoles.forgetMember(targetUserId, clock.now(), actor.userId)
        // …and no Google Drive overwrite waits in their name, with its content (google-drive.md).
        companyData.forCompany(companyId).googleDrive.forgetMember(targetUserId)
        // …and no marks or reviews of 気づき (notifications.md "気づき").
        companyData.forCompany(companyId).insights.forgetMember(targetUserId)
        // …and no scheduled job runs in their name: each pauses, owners / admins are told (jobs.md).
        deps.onMemberLeft?.(companyId, targetUserId, actor.userId)
      })
      return ok(undefined)
    },
  }
}

export type CompanyService = ReturnType<typeof createCompanyService>
