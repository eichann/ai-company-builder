/**
 * The company's task settings and department membership (所属する部署),
 * stage 2 S6 (.claude/rules/tasks.md). Shapes and validation:
 * shared/core/task-settings.ts; wire: shared/types/task-settings.ts.
 *
 * - Settings: every member reads them (the app needs them to show the task
 *   list and the reply 目安); only owners and admins change them.
 * - Membership: every member sees who belongs to a department; owners, admins
 *   and that department's managers change it. Belonging is also a rule
 *   subject (shared/core/permissions.ts 'department'): a department created
 *   since 2026-11-06 lets only the people who belong to it write, so changing
 *   who belongs changes who writes there. The change therefore runs under the
 *   permission editor's outdated-app guard (409 OUTDATED_CLIENTS, `force`
 *   for owners/admins), like a rule change. In departments without such a
 *   rule (older ones) belonging changes nobody's folder access.
 */
import { defaultTaskSettings, DEPARTMENT_ADD_HELD_BACK_WORDS, parseTaskSettings, type TaskSettings } from '../../shared/core/task-settings'
import type { DepartmentAddHeldBack, DepartmentBelonging, DepartmentMembershipsView, DepartmentMembersView, TaskSettingsView } from '../../shared/types/task-settings'
import type { AccountDirectory } from '../ports/accounts'
import type { Clock } from '../ports/clock'
import type { CompanyDataSource } from '../ports/company-data'
import type { MembershipRepository } from '../ports/memberships'
import { hasFullAccess, requireFullAccess, type Member } from './access'
import { ok, refuse, type Outcome } from './outcome'
import { logId, logWarn } from '../lib/error-log'

export const TASK_SETTINGS_FORBIDDEN = 'Only owners and admins can change the task settings'
export const DEPARTMENT_MEMBERS_FORBIDDEN = 'Only owners, admins and this department\'s managers can change who belongs to it'
export const MAX_DEPARTMENT_MEMBERS = 1000
/**
 * The admin home's mark 「所属なしでよい」 for one member (`admin_setup_marks`, `<prefix><userId>`): they are not listed
 * among the people without a department any more. Set once, kept (no new table: the marks the home already has).
 */
export const WITHOUT_DEPARTMENT_OK = 'without-department-ok:'
export const WITHOUT_DEPARTMENT_FORBIDDEN = 'Only owners and admins can do this'
/** The permission editor's answer to a manager's `force` (routes/permission-rules.ts parseForce). */
export const FORCE_NOT_ALLOWED_ERROR = 'Only owners and admins can save despite outdated apps'

export interface TaskSettingsDeps {
  companyData: CompanyDataSource
  memberships: MembershipRepository
  accounts: AccountDirectory
  clock: Clock
  /**
   * The permission editor's outdated-app guard (services/permission-editor.ts
   * guardWrite): runs `mutate` in a transaction and refuses with 409
   * OUTDATED_CLIENTS when someone losing write access under `roots` is on an
   * app that cannot recover from [WRITE_DENIED].
   */
  guardWrite<T>(actor: Member, force: boolean, roots: string[], mutate: () => T): Outcome<T>
  /**
   * Belonging to the department makes someone a person of a company key (key-broker.md "Who may use a company key"):
   * only who manages keys (owner / admin) may then add people to it. Absent = no key names a department.
   */
  departmentGivesKeys?: (companyId: string, departmentId: string) => boolean
}

export function createTaskSettingsService(deps: TaskSettingsDeps) {
  const { companyData, memberships, accounts, clock, guardWrite } = deps
  const handle = (companyId: string) => companyData.forCompany(companyId)

  /**
   * The settings in force: the stored document re-validated (one that no
   * longer validates falls back to the defaults), departments that are gone
   * left out of the task-list list. `taskListDepartmentIds` is still read and
   * answered as stored: the admin console no longer asks it (2026-12-12), and it
   * stops being read when the app's department bar goes (tasks.md).
   */
  function settingsOf(companyId: string): TaskSettings {
    const stored = handle(companyId).tasks.get()
    if (!stored) return defaultTaskSettings()
    let parsed: unknown
    try { parsed = JSON.parse(stored.settings) } catch { parsed = null }
    const result = parseTaskSettings(parsed)
    if ('error' in result) {
      logWarn('task-settings', 'stored settings are invalid; using the defaults', { company: logId(companyId) })
      return defaultTaskSettings()
    }
    const settings = result.value
    if (settings.taskListDepartmentIds) {
      const departments = handle(companyId).departments
      settings.taskListDepartmentIds = settings.taskListDepartmentIds.filter(id => departments.exists(id))
    }
    return settings
  }

  function view(member: Member): TaskSettingsView {
    const stored = handle(member.companyId).tasks.get()
    const by = stored?.updatedBy ?? null
    return {
      settings: settingsOf(member.companyId),
      canEdit: hasFullAccess(member.role),
      updatedAt: stored?.updatedAt ?? null,
      updatedBy: by,
      updatedByName: by ? accounts.byIds([by]).get(by)?.name ?? null : null,
    }
  }

  /** Owners, admins, and managers of this department. */
  function mayEditMembers(member: Member, departmentId: string): boolean {
    return hasFullAccess(member.role) || handle(member.companyId).scopes.managedDepartmentIds(member.userId).includes(departmentId)
  }

  const before = (member: Member, departmentId: string) => new Set(handle(member.companyId).tasks.departmentMemberIds(departmentId))

  /**
   * Why `member` may not put people in the department, or null when they may — the one rule for every way people are
   * added (a department's list, the 所属 dialog, the screens that grey a department out): owners / admins always may; a
   * manager not where the department's people read a read-restricted place (owner decision 2026-11-07, server.md
   * "Groups": adding would widen its readers) or use a company key through 所属 (key-broker.md "Who may use a company
   * key": only who manages keys widens who may use one). Taking people off stays the manager's.
   */
  function addHeldBack(member: Member, departmentId: string): DepartmentAddHeldBack | null {
    if (hasFullAccess(member.role)) return null
    const grantsRestrictedRead = handle(member.companyId).scopes.listWithRules().some(s => s.readRestricted === true
      && s.rules.some(r => r.subjectType === 'department' && r.subjectId === departmentId && r.canRead))
    if (grantsRestrictedRead) return 'READERS_OWNER_ONLY'
    if (deps.departmentGivesKeys?.(member.companyId, departmentId)) return 'KEY_USERS_OWNER_ONLY'
    return null
  }

  function membersView(member: Member, departmentId: string): DepartmentMembersView {
    const ids = handle(member.companyId).tasks.departmentMemberIds(departmentId)
    const current = new Set(memberships.listByCompany(member.companyId).map(m => m.user_id))
    const people = ids.filter(id => current.has(id))
    const users = accounts.byIds(people)
    return {
      members: people.map(id => ({ userId: id, name: users.get(id)?.name ?? null, email: users.get(id)?.email ?? null })),
      canEdit: mayEditMembers(member, departmentId),
    }
  }

  /** Every current member with the departments they belong to (所属), oldest membership first. */
  function belongings(companyId: string): Array<{ userId: string; departmentIds: string[] }> {
    const h = handle(companyId)
    const by = new Map<string, string[]>()
    for (const d of h.departments.list()) for (const id of h.tasks.departmentMemberIds(d.id)) by.set(id, [...(by.get(id) ?? []), d.id])
    return memberships.listByCompany(companyId).map(m => ({ userId: m.user_id, departmentIds: by.get(m.user_id) ?? [] }))
  }

  /**
   * Members who belong to no department and were not marked 「このままでよい」 — what the admin home and the
   * departments page ask about (design 4-3: without the department bar, 所属 is the one clue left). Empty while the
   * company has no department (the home's 「部署を作る」 step says that instead).
   */
  function withoutDepartment(companyId: string): string[] {
    const h = handle(companyId)
    if (h.departments.count() === 0) return []
    return belongings(companyId)
      .filter(m => m.departmentIds.length === 0 && h.tasks.setupMark(WITHOUT_DEPARTMENT_OK + m.userId) === null)
      .map(m => m.userId)
  }

  const service = {
    /** The settings in force for a company (for the task list and the AI's turn). */
    settingsOf,

    withoutDepartment,

    /** GET …/department-memberships (any member: who belongs is visible to all, like each department's list). */
    departmentMemberships(member: Member): DepartmentMembershipsView {
      return {
        members: belongings(member.companyId),
        withoutDepartment: hasFullAccess(member.role) ? withoutDepartment(member.companyId) : [],
        mayChange: handle(member.companyId).departments.list().filter(d => mayEditMembers(member, d.id)).map(d => {
          const held = addHeldBack(member, d.id)
          return held ? { departmentId: d.id, add: false, why: held } : { departmentId: d.id, add: true }
        }),
      }
    },

    /**
     * PUT …/home/without-department { userId } (owner/admin): 「このままでよい」 — this member stays without a
     * department and is not asked about again. Changes nobody's access. Check order: who → body.
     */
    markWithoutDepartmentOk(member: Member, body: unknown): Outcome<void> {
      const allowed = requireFullAccess(member, WITHOUT_DEPARTMENT_FORBIDDEN)
      if (!allowed.ok) return allowed
      const userId = (body as { userId?: unknown } | null)?.userId
      if (typeof userId !== 'string' || userId.length === 0) return refuse('bad-request', 'Body: { userId }')
      if (memberships.roleOf(member.companyId, userId) === null) return refuse('not-found', 'Member not found')
      handle(member.companyId).tasks.saveSetupMark(WITHOUT_DEPARTMENT_OK + userId, member.userId, clock.now())
      return ok(undefined)
    },

    /**
     * PUT …/without-department-ok { userId } (owner/admin): the same mark from 「部署」, answered with what that page shows
     * (every member's departments, 所属なし) — not the whole admin home.
     */
    keepWithoutDepartment(member: Member, body: unknown): Outcome<DepartmentMembershipsView> {
      const marked = service.markWithoutDepartmentOk(member, body)
      if (!marked.ok) return marked
      return ok(service.departmentMemberships(member))
    },

    /** GET …/task-settings (any member). */
    get(member: Member): TaskSettingsView {
      return view(member)
    },

    /** PUT …/task-settings (owner/admin): the whole document. */
    update(member: Member, body: unknown): Outcome<TaskSettingsView> {
      const allowed = requireFullAccess(member, TASK_SETTINGS_FORBIDDEN)
      if (!allowed.ok) return allowed
      const parsed = parseTaskSettings(body)
      if ('error' in parsed) return refuse('bad-request', parsed.error)
      const settings = parsed.value
      if (settings.taskListDepartmentIds) {
        const departments = handle(member.companyId).departments
        // Another company's department is "not a department" here (the handle cannot see it).
        if (settings.taskListDepartmentIds.some(id => !departments.exists(id))) {
          return refuse('bad-request', 'taskListDepartmentIds names a department that does not exist')
        }
      }
      handle(member.companyId).tasks.save({ settings: JSON.stringify(settings), updatedAt: clock.now(), updatedBy: member.userId })
      return ok(view(member))
    },

    /**
     * The company's 受信を読む 使ってよいか alone (the admin's Google `inbox` switch writes it:
     * google-connector.md "One consent"); the role check is the caller's.
     */
    setReadIncomingAllowed(companyId: string, allowed: boolean, by: string): void {
      const settings = settingsOf(companyId)
      settings.readIncoming = { ...settings.readIncoming, allowed }
      handle(companyId).tasks.save({ settings: JSON.stringify(settings), updatedAt: clock.now(), updatedBy: by })
    },

    /** GET …/departments/:id/members (any member). */
    departmentMembers(member: Member, departmentId: string): Outcome<DepartmentMembersView> {
      if (!handle(member.companyId).departments.exists(departmentId)) return refuse('not-found', 'Department not found')
      return ok(membersView(member, departmentId))
    },

    /**
     * PUT …/department-memberships/:userId `{ add, remove, force? }` (owner/admin, or a manager for the departments
     * they manage — adding only where `addHeldBack` lets them; `force` owner/admin only): the admin console's 所属 dialog.
     * Puts one person in the departments named in `add` and takes them out of those in `remove`, each against the
     * department's list as it is now, in one transaction — departments not named stay as they are, so a dialog left
     * open never undoes another admin's change (nor gives back the access a department's rules gave). Runs under the
     * outdated-app guard like a department's list. Check order: who → body → person → departments → each department's
     * rules → force.
     */
    setBelonging(member: Member, userId: string, body: unknown): Outcome<DepartmentBelonging> {
      if (!hasFullAccess(member.role) && handle(member.companyId).scopes.managedDepartmentIds(member.userId).length === 0) {
        return refuse('forbidden', DEPARTMENT_MEMBERS_FORBIDDEN)
      }
      const b = body as { add?: unknown; remove?: unknown; force?: unknown } | null
      const ids = (v: unknown) => Array.isArray(v) && v.every(id => typeof id === 'string' && id.length > 0) ? [...new Set(v as string[])] : null
      const add = ids(b?.add)
      const remove = ids(b?.remove)
      if (!add || !remove) return refuse('bad-request', 'Body: { add: departmentIds, remove: departmentIds }')
      if (add.some(id => remove.includes(id))) return refuse('bad-request', 'A department cannot be both added and removed')
      if (memberships.roleOf(member.companyId, userId) === null) return refuse('not-found', 'Member not found')
      const departments = handle(member.companyId).departments
      if ([...add, ...remove].some(id => !departments.exists(id))) return refuse('not-found', 'Department not found')
      // The same rules as a department's own list: only where the caller may change it, and adding as `addHeldBack` says.
      if ([...add, ...remove].some(id => !mayEditMembers(member, id))) return refuse('forbidden', DEPARTMENT_MEMBERS_FORBIDDEN)
      for (const departmentId of add) {
        if (before(member, departmentId).has(userId)) continue
        const held = addHeldBack(member, departmentId)
        if (held) return refuse('forbidden', DEPARTMENT_ADD_HELD_BACK_WORDS[held], { code: held })
      }
      if (b?.force === true && !hasFullAccess(member.role)) return refuse('forbidden', FORCE_NOT_ALLOWED_ERROR, { code: 'FORCE_NOT_ALLOWED' })
      const done = guardWrite(member, b?.force === true, [''], () => {
        const tasks = handle(member.companyId).tasks
        const at = clock.now()
        const changes = [...add, ...remove].flatMap(departmentId => {
          const before = tasks.departmentMemberIds(departmentId)
          const has = before.includes(userId)
          if (has === add.includes(departmentId)) return []
          return [{ departmentId, before, after: has ? before.filter(id => id !== userId) : [...before, userId] }]
        })
        // Checked for every department before any is written: all or nothing.
        if (changes.some(c => c.after.length > MAX_DEPARTMENT_MEMBERS)) {
          return refuse('bad-request', `A department can have at most ${MAX_DEPARTMENT_MEMBERS} members`)
        }
        for (const { departmentId, before, after } of changes) {
          tasks.replaceDepartmentMembers(departmentId, after, member.userId, at)
          handle(member.companyId).permissionHistory.append({ action: 'department-members', detail: { departmentId, before, after }, at, byUser: member.userId })
        }
        return ok(undefined)
      })
      if (!done.ok) return done
      if (!done.value.ok) return done.value
      return ok(belongings(member.companyId).find(m => m.userId === userId) ?? { userId, departmentIds: [] })
    },

    /**
     * PUT …/departments/:id/members `{ userIds, force? }` (owner/admin, or a
     * manager of this department): replaces who belongs. Every one must be a
     * member. Who belongs may decide who writes (department rules), so the
     * change runs under the outdated-app guard over the whole company (a
     * department rule may sit on any folder); `force: true` is for
     * owners/admins only (403 FORCE_NOT_ALLOWED otherwise).
     * Check order: who → department → body → rules.
     */
    setDepartmentMembers(member: Member, departmentId: string, body: unknown): Outcome<DepartmentMembersView> {
      if (!mayEditMembers(member, departmentId)) return refuse('forbidden', DEPARTMENT_MEMBERS_FORBIDDEN)
      if (!handle(member.companyId).departments.exists(departmentId)) return refuse('not-found', 'Department not found')
      const userIds = (body as { userIds?: unknown } | null)?.userIds
      if (!Array.isArray(userIds) || !userIds.every(id => typeof id === 'string' && id.length > 0)) {
        return refuse('bad-request', 'userIds must be an array of user IDs')
      }
      const unique = [...new Set(userIds as string[])]
      if (unique.length > MAX_DEPARTMENT_MEMBERS) return refuse('bad-request', `A department can have at most ${MAX_DEPARTMENT_MEMBERS} members`)
      const current = new Set(memberships.listByCompany(member.companyId).map(m => m.user_id))
      if (unique.some(id => !current.has(id))) return refuse('bad-request', 'Every user must be a member of this company')
      if (unique.some(id => !before(member, departmentId).has(id))) {
        const held = addHeldBack(member, departmentId)
        if (held) return refuse('forbidden', DEPARTMENT_ADD_HELD_BACK_WORDS[held], { code: held })
      }
      const force = (body as { force?: unknown }).force === true
      if (force && !hasFullAccess(member.role)) return refuse('forbidden', FORCE_NOT_ALLOWED_ERROR, { code: 'FORCE_NOT_ALLOWED' })
      const done = guardWrite(member, force, [''], () => {
        const tasks = handle(member.companyId).tasks
        const before = tasks.departmentMemberIds(departmentId)
        const at = clock.now()
        tasks.replaceDepartmentMembers(departmentId, unique, member.userId, at)
        // Who belongs decides who reads / writes where a rule names the department (server.md
        // "Groups"): recorded with the rule changes, in the same transaction.
        const after = tasks.departmentMemberIds(departmentId)
        if (before.length !== after.length || before.some(id => !after.includes(id))) {
          handle(member.companyId).permissionHistory.append({ action: 'department-members', detail: { departmentId, before, after }, at, byUser: member.userId })
        }
      })
      if (!done.ok) return done
      return ok(membersView(member, departmentId))
    },
  }
  return service
}

export type TaskSettingsService = ReturnType<typeof createTaskSettingsService>
