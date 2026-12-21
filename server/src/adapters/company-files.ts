import type { CompanyDataSource } from '../ports/company-data'
import type { RunSubjectMember } from '../ports/run-subjects'
import { buildView, CompanyFilesError, listTree, readContent, type CompanyFilesView } from '../lib/company-files'
import { COMPANY_FILES_LIMITS } from '../../shared/types/company-files'

/**
 * The member's read-only view of the company files (lib/company-files.ts:
 * company `main` minus private folders, plus the ones they may read, filtered
 * by read access, with the scopes from the company's handle). Reading files from
 * the view is lib/company-files.ts too.
 */
export function companyFileViews(companyData: CompanyDataSource) {
  return {
    build: (companyId: string, userId: string, role: string): Promise<CompanyFilesView> =>
      buildView(id => companyData.forCompany(id).scopes.listWithRules(), companyId, userId, role),
  }
}

/**
 * What a 任せた仕事's cloud runner reads (services/jobs/cloud-runs.ts `companyFiles`): the company folders as the member
 * reads them now (their own view: what they cannot read is not there, its name included). No shared company folder:
 * nothing to read. Read only — the server never writes the repository here.
 */
export function runnerCompanyFiles(companyData: CompanyDataSource, hasCompanyFolder: (companyId: string) => boolean) {
  const views = companyFileViews(companyData)
  const viewOf = async (member: RunSubjectMember) => {
    if (!hasCompanyFolder(member.companyId)) throw new Error('no company folder')
    return views.build(member.companyId, member.userId, member.role)
  }
  return {
    tree: async (member: RunSubjectMember, path: string, depth: number) => listTree(await viewOf(member), path.split('/'), depth),
    content: async (member: RunSubjectMember, path: string, offset: number) => {
      const view = await viewOf(member)
      try {
        return await readContent(view, path.split('/'), { offset, limit: COMPANY_FILES_LIMITS.contentDefaultLines, maxBytes: COMPANY_FILES_LIMITS.contentMaxBytes })
      } catch (error) {
        // Not text (a PDF, an image): said as such — the runner skips it, never a failure that gives the work back for ever.
        if (error instanceof CompanyFilesError && error.code === 'BINARY_FILE') return { binary: true }
        throw error
      }
    },
  }
}
