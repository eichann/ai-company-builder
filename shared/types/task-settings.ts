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

/**
 * GET /api/companies/:id/department-memberships (every member): who belongs to which department, in one answer
 * (the admin's 「所属」 column and 「所属のない人」; the per-department answer above stays). Only current members.
 */
export interface DepartmentMembershipsView {
  /** Every member of the company with the departments they belong to (empty = 所属なし). */
  members: Array<{ userId: string; departmentIds: string[] }>
  /**
   * Owner / admin only (else empty): members who belong to no department and were not marked 「このままでよい」
   * (`PUT /home/without-department`). Empty while the company has no department.
   */
  withoutDepartment: string[]
}

/**
 * PUT /api/companies/:id/department-memberships/:userId `{ add, remove, force? }` (owner / admin): one person put in
 * and taken out of the departments named, each against its list as it is now (the 所属 dialog). Answers their 所属 after.
 */
export interface DepartmentBelonging {
  userId: string
  departmentIds: string[]
}
