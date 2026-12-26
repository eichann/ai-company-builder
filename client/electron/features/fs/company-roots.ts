// Which folder a screen may make an allowed root (security review 2026-12-13 #13). A path the renderer names became a
// root as it was (`fs:registerAllowedRoot`), so a screen could widen what the app's file IPC — and, through it, a
// consultation — reaches to any folder on this computer, another account's company folder included. Now:
//   - `fs:registerAllowedRoot` adds nothing new: only a folder already inside a root (one the member picked in the
//     folder dialog during this sign-in, or a company folder opened below) is accepted.
//   - `fs:openCompanyFolder(companyId, folder)` opens a remembered company folder: only for a company of the signed-in
//     account (the server's list, electron/account-scope.ts `createMyCompanies`), and only a folder that is that
//     company's: a clone whose origin is this company's repository, or — for a company without the shared folder
//     (`none`) — a folder holding no `.git` that this account chose as the company's working folder before.
//   - Every root goes at a sign-out and when another account signs in (main.ts): the screen opens the new account's
//     company again through the check.
import fs from 'node:fs'
import path from 'node:path'
import { sameCompanyRemote } from '../../sync/company-folder'

export const NOT_YOUR_COMPANY_FOLDER = 'この会社のフォルダとして開けませんでした。会社を選び直してください。'

export interface CompanyRootCheckDeps {
  /** The signed-in account belongs to the company (null: not known). */
  isMine: (companyId: string) => Promise<boolean | null>
  /** The company's folder kind as the server answers it now (`git`, `none`, …; null when it could not be read). */
  folderKind: (companyId: string) => Promise<string | null>
  /** remote.origin.url of the clone at `folder` (null when none). */
  originOf: (folder: string) => Promise<string | null>
  serverUrl: () => string
  /**
   * What the member is told when the clone's origin is not known to be on this computer's server (null: it is;
   * services/app-git.ts originVerdict, the one rule:
   * sync-guards.md "The token goes only to this computer's server"). The company path alone would accept a clone of
   * the same company id on the server the app was pointed at before.
   */
  originRefusal: (folder: string) => string | null
  /**
   * The signed-in account chose this folder as the company's working folder before (companySetup:openWorkingFolder,
   * remembered per account: services/account-folders.ts). A company without the shared folder has no repository that
   * says whose a folder is: without this, any folder on the computer would do (Codex review 2026-12-13 #2).
   */
  chosenBefore: (companyId: string, folder: string) => boolean
}

const COMPANY = /^[A-Za-z0-9_-]{1,100}$/

type CloneFacts = Pick<CompanyRootCheckDeps, 'originOf' | 'serverUrl' | 'originRefusal'>

/** The folder itself is a clone whose origin is the company's repository. */
async function isCloneOf(deps: CloneFacts, companyId: string, folder: string): Promise<boolean> {
  if (!fs.existsSync(path.join(folder, '.git')) || deps.originRefusal(folder)) return false
  const origin = await deps.originOf(folder).catch(() => null)
  return origin !== null && sameCompanyRemote(origin, `${deps.serverUrl()}/api/git-http/${companyId}.git`)
}

/**
 * The company's own clone among the registered folders — known from the clone itself, so also before its first sync —
 * or null: none, or more than one (which is meant is not known). A folder without a repository is not one.
 */
export async function companyCloneAmong(deps: CloneFacts, companyId: string, folders: Iterable<string>): Promise<string | null> {
  const found: string[] = []
  for (const folder of folders) if (await isCloneOf(deps, companyId, folder)) found.push(folder)
  return found.length === 1 ? found[0] : null
}

/** null: `folder` is this account's company folder for `companyId`; else the sentence the screen gets. */
export async function companyRootRefusal(deps: CompanyRootCheckDeps, companyId: unknown, folder: unknown): Promise<string | null> {
  if (typeof companyId !== 'string' || !COMPANY.test(companyId) || typeof folder !== 'string' || !path.isAbsolute(folder)) return NOT_YOUR_COMPANY_FOLDER
  if ((await deps.isMine(companyId)) !== true) return NOT_YOUR_COMPANY_FOLDER
  if (fs.existsSync(path.join(folder, '.git'))) {
    const refused = deps.originRefusal(folder)
    if (refused) return refused
    return (await isCloneOf(deps, companyId, folder)) ? null : NOT_YOUR_COMPANY_FOLDER
  }
  if (!deps.chosenBefore(companyId, folder)) return NOT_YOUR_COMPANY_FOLDER
  return (await deps.folderKind(companyId).catch(() => null)) === 'none' ? null : NOT_YOUR_COMPANY_FOLDER
}
