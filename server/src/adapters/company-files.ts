// これを外すと起きる事故：任せた仕事のクラウドの実行係が、頼んだ人だけが読める非公開フォルダの中身を読み、それから作ったできたものを、そのフォルダを読めない確かめる人が読めてしまう（#1362）
import type { CompanyDataSource } from '../ports/company-data'
import type { RunSubjectMember } from '../ports/run-subjects'
import type { ScopeWithRules } from '../../shared/core/permissions'
import { buildView, CompanyFilesError, listTree, readContent, viewReadByAll, type CompanyFilesView } from '../lib/company-files'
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
 * What a 任せた仕事's cloud runner reads (services/jobs/cloud-runs.ts `companyFiles`): the company folders as **every one of
 * `readers`** reads them now — the work's requester first, then whoever else will read what the run makes (its checker).
 * What any of them cannot read is not there, its name included: what the run makes may carry what it read, and the checker
 * is shown it while they read the work's folders (services/works `view`) — not every private or narrower folder below them.
 * No shared company folder: nothing to read. Read only — the server never writes the repository here.
 */
export function runnerCompanyFiles(companyData: CompanyDataSource, hasCompanyFolder: (companyId: string) => boolean) {
  const viewOf = async (readers: readonly RunSubjectMember[]) => {
    const [requester, ...others] = readers
    if (!requester || !hasCompanyFolder(requester.companyId)) throw new Error('no company folder')
    if (others.some(o => o.companyId !== requester.companyId)) throw new Error('readers of another company')
    // One reading of the folders' rules for all of them (read where buildView asks first, after its snapshot): never an
    // intersection of two different moments' rules.
    let scopes: ScopeWithRules[] | null = null
    const build = (m: RunSubjectMember) => buildView(id => (scopes ??= companyData.forCompany(id).scopes.listWithRules()), m.companyId, m.userId, m.role)
    const view = await build(requester)
    if (others.length === 0) return view
    return viewReadByAll(view, await Promise.all(others.map(build)))
  }
  return {
    tree: async (readers: readonly RunSubjectMember[], path: string, depth: number) => listTree(await viewOf(readers), path.split('/'), depth),
    content: async (readers: readonly RunSubjectMember[], path: string, offset: number) => {
      const view = await viewOf(readers)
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
