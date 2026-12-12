/**
 * A member's affiliation (所属, tasks.md "Each member's affiliation"; design memo 2026-12-11 §3, step 3
 * 「部署の切り離し」): the places that followed the department tab — a new 案件・プロジェクト's name, where a request is
 * put, which department's AI instruction text a consultation gets — answered from who the member belongs to. The rule
 * (the first department in the company's order, never 全社) is `shared/core/affiliation.ts`; this reads the member's
 * own rows through the company's handle only.
 */
import { homeDepartment } from '../../shared/core/affiliation'
import type { BundleKindsResult } from '../../shared/types/records'
import type { AffiliatedDepartment, MyAffiliation } from '../../shared/types/task-settings'
import type { CompanyDataSource } from '../ports/company-data'
import type { Member } from './access'
import type { Outcome } from './outcome'

export interface AffiliationDeps {
  companyData: CompanyDataSource
  /** The company's bundle kinds for the member (services/bundle-kinds.ts); refused = the records are off. */
  bundleKinds: (member: Member) => Outcome<BundleKindsResult>
}

export function createAffiliationService(deps: AffiliationDeps) {
  return {
    /** GET …/me/affiliation: the member's own. */
    mine(member: Member): MyAffiliation {
      const handle = deps.companyData.forCompany(member.companyId)
      const ordered = handle.departments.list().map((d): AffiliatedDepartment => ({ id: d.id, name: d.name, folder: d.folder }))
      const departmentIds = handle.tasks.departmentIdsOf(member.userId)
      const mine = new Set(departmentIds)
      const departments = ordered.filter(d => mine.has(d.id))
      const home = homeDepartment({ state: 'known', departmentIds }, ordered)
      const kinds = deps.bundleKinds(member)
      const homeId = home.kind === 'department' ? home.department.id : null
      const kind = kinds.ok ? (kinds.value.departments.find(d => d.departmentId === homeId)?.kind ?? kinds.value.core) : null
      const bundleKind = kind && !(kinds.ok && kinds.value.coreOff && kind.source === 'core') ? kind : null
      return {
        departmentIds: departments.map(d => d.id),
        departments,
        home: home.kind === 'department' ? home.department : null,
        bundleKind,
      }
    },
  }
}
