/**
 * Wire shapes of the company's task settings and of department membership
 * (所属する部署), stage 2 S6. The rules (validation, defaults, replyTarget)
 * are in shared/core/task-settings.ts and shared/core/business-days.ts.
 */
import type { TaskSettings } from '../core/task-settings'

/** GET|PUT /api/companies/:id/task-settings (every member reads; owner/admin change). */
export interface TaskSettingsView {
  settings: TaskSettings
  /** The caller may change them (owner/admin). */
  canEdit: boolean
  /** null while the company never changed the defaults. */
  updatedAt: string | null
  updatedBy: string | null
  updatedByName: string | null
}

/** A person who belongs to a department. */
export interface DepartmentMember {
  userId: string
  name: string | null
  email: string | null
}

/**
 * GET|PUT /api/companies/:id/departments/:departmentId/members (every member
 * reads; owner/admin and that department's managers change). Where a rule
 * names the department (subject 'department'; every department created since
 * 2026-11-06), the people who belong are the ones who write there. PUT takes
 * `force: true` (owner/admin) past 409 OUTDATED_CLIENTS.
 */
export interface DepartmentMembersView {
  members: DepartmentMember[]
  /** The caller may change who belongs (owner/admin, or a manager of this department). */
  canEdit: boolean
}

/** One department in the member's affiliation answer. */
export interface AffiliatedDepartment {
  id: string
  name: string
  folder: string
}

/**
 * GET /api/companies/:id/me/affiliation (any member, their own; tasks.md "Each member's affiliation", design memo
 * 2026-12-11 §3): what used to follow the department tab, answered from 所属 instead. Read on the app's side with
 * `affiliationFromAnswer` (shared/core/affiliation.ts): a failed read is `unreadable`, never 全社.
 */
export interface MyAffiliation {
  /** The departments the member belongs to, in the company's order (sort order); empty = belongs nowhere. */
  departmentIds: string[]
  departments: AffiliatedDepartment[]
  /**
   * The first of them (`homeDepartment`), or null when they belong nowhere. It decides, in place of the tab: the name
   * of a new 案件・プロジェクト (`bundleKind`), the place a request is put by default, and the department whose AI
   * instruction text a consultation gets. null is never 全社: the caller asks the member, or keeps it theirs alone.
   */
  home: AffiliatedDepartment | null
  /**
   * What a new 案件・プロジェクト is called and made as for this member: the home department's kind, else the company's
   * own kind; null when the records are off for the company.
   */
  bundleKind: { type: string; name: string; source: 'core' | 'plugin' } | null
}

/**
 * The app's read of it (main's `companySetup:myAffiliation`): `known` with the answer, or `unreadable` (offline, an
 * error, not signed in). The screen adds its own `loading` (shared/core/affiliation.ts `Affiliation`) while it waits.
 * `unreadable` is never 全社.
 */
export type MyAffiliationAnswer = { state: 'unreadable' } | ({ state: 'known' } & MyAffiliation)
