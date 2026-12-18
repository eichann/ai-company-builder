/**
 * Wire shapes of the company's task settings and of department membership
 * (所属する部署), stage 2 S6. The rules (validation, defaults, replyTarget)
 * are in shared/core/task-settings.ts and shared/core/business-days.ts.
 */
import type { DepartmentAddHeldBack, TaskSettings } from '../core/task-settings'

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
  /**
   * The departments the viewer may change who belongs to (owner / admin: all; a manager: theirs; else none), and
   * whether they may put people in — a manager not where the department's people read a read-restricted place or use a
   * company key through 所属 (`why`; taking people off stays theirs). Absent from an older server.
   */
  mayChange?: Array<{ departmentId: string; add: boolean; why?: DepartmentAddHeldBack }>
}

/** Why a manager may not put people in a department (403 with this code when they try; tasks.md). Rule and words: core. */
export type { DepartmentAddHeldBack }

/**
 * PUT /api/companies/:id/department-memberships/:userId `{ add, remove, force? }` (owner / admin): one person put in
 * and taken out of the departments named, each against its list as it is now (the 所属 dialog). Answers their 所属 after.
 */
export interface DepartmentBelonging {
  userId: string
  departmentIds: string[]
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
