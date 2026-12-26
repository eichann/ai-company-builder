// Setting a company folder up: what a chosen folder may become (empty →
// first setup with the department picker; a clone of this company → open;
// anything else refused — sync/company-folder.ts), and the setup itself
// (join with all or the picked departments as a partial clone, or the
// owner's first push). Reports download progress as setup:progress.
//   git:inspectCompanyFolder, git:setupCompanyRemote
// A member's first time without choices (管理画面の見直し 2-2): the departments they belong
// to (所属, set by the invitation or the admin) and the folder the company goes in by default.
//   companySetup:myDepartments, companySetup:defaultParentFolder
// A company without the shared company folder (`none`): its working folder on this PC, no git.
//   companySetup:openWorkingFolder

import fs from 'fs'
import path from 'path'
import type { SimpleGit } from 'simple-git'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { AppGit } from '../../services/app-git'
import type { Session } from '../../services/session'
import { decideCompanyFolder, inspectLocalFolder, sameCompanyRemote, watchPackBytes, type CompanyFolderDecision } from '../../sync/company-folder'
import { checkoutSelectedDepartments } from '../../sync/first-setup'
import { keepLineEndingsIfNew } from '../../sync/line-endings'
import { configureOrigin, explicitRemoteAllowed, originRefusal } from '../../sync/remote'
import { isDownloadFailure } from '../../sync/sparse'
import type { PathGuard } from '../ports'
import type { WorkingFolders } from '../../services/working-folders'
import { screenPath } from '../../../shared/pc-path'
import { isValidFolderName } from '../../../../shared/core/names'
import type { MyAffiliationAnswer } from '../../../../shared/types/task-settings'
import type { MyAffiliationReader } from '../../services/my-affiliation'
import { safeLog, logCode, logError, logInfo, logWarn } from '../../app-log'

export interface CompanySetupDeps {
  paths: PathGuard
  appGit: AppGit
  session: Session
  serverUrl: () => string
  /** The app's own folder (ls-remote by URL needs no repository; it runs there). */
  userDataDir: () => string
  /** The member's home folder (the default company folder goes under it). */
  home: () => string
  /** Working folders of companies without the shared folder (services/working-folders.ts). */
  workingFolders: WorkingFolders
  /** A working folder was opened: its company's Skills are fetched (in the background). */
  onWorkingFolder?: (companyId: string, folder: string) => void
  /** Is this folder another company's working folder? Two companies' deliveries never share one. */
  workingFolderTaken?: (companyId: string, folder: string) => boolean
  /** main's one 所属 reader (services/my-affiliation.ts): it checks the id, and forgets at a sign-out. */
  myAffiliation: MyAffiliationReader['read']
  /**
   * Before a folder becomes the signed-in account's company folder (set up, opened as a working folder): what an older
   * app or another account left there is handed over or put away first (main.ts `beforeOpening`; security review
   * 2026-12-13). False: the sign-in changed meanwhile — nothing more is done.
   */
  beforeOpening?: (companyId: string, folder: string) => Promise<boolean>
  /** A working folder this account opened (remembered per account: features/fs/company-roots.ts). */
  onWorkingFolderChosen?: (companyId: string, folder: string) => void
  /**
   * The sign-in's generation (services/session.ts): a request asked under one sign-in exposes or remembers nothing
   * after another (Codex review 2026-12-13 round 2 #2).
   */
  generation?: () => number
}

/** Where company folders go when the member is not asked (`~/AI Company Builder/<会社名>`). */
export const DEFAULT_PARENT_FOLDER_NAME = 'AI Company Builder'

const SETUP_OFFLINE_MESSAGE = 'サーバーに接続できませんでした。インターネット接続を確認して、もう一度お試しください。'
/** A folder already used as the working folder of a company without the shared folder. */
export const WORKING_FOLDER_TAKEN_MESSAGE = 'このフォルダは、全社フォルダを使わない会社の作業フォルダとして使われています。別のフォルダを選んでください。'
/** A synced company folder chosen as a working folder: it stays the other company's, untouched. */
export const SYNCED_FOLDER_MESSAGE = 'このフォルダはほかの会社と同期しているフォルダのため使えません。別のフォルダを選ぶか、「新しく作成」を使ってください。'
const NOT_WITHOUT_FOLDER_MESSAGE = 'この会社のフォルダを準備できませんでした。もう一度お試しください。'

export function registerCompanySetupIpc(ipc: IpcRegistrar, { paths, appGit, session, serverUrl, userDataDir, home, workingFolders, onWorkingFolder, workingFolderTaken, myAffiliation, beforeOpening, onWorkingFolderChosen, generation }: CompanySetupDeps): void {
  const generationNow = () => generation?.() ?? 0
  // The default parent (`~/AI Company Builder`) once the selector asked for it. Never a root itself: only a company
  // folder directly in it may be named, and only these handlers take one (Codex review 2026-12-13 round 2 #1) —
  // other accounts' company folders beside it stay out of reach.
  let defaultParent: string | null = null
  /**
   * A place the selector names: inside a folder the member picked in the dialog (an allowed root), or a company
   * folder directly in the default parent — never the parent, never a link or a file there. A department's folder of
   * such a company folder is taken the same way (`parent`: that company folder, not an allowed root until it is opened).
   */
  const placeOf = (folder: unknown, parent = defaultParent): string => {
    try {
      return paths.validate(folder as string)
    } catch (error) {
      if (!parent || typeof folder !== 'string' || !folder) throw error
      const resolved = path.resolve(folder)
      if (path.dirname(resolved) !== parent) throw error
      let entry: fs.Stats | null = null
      try { entry = fs.lstatSync(resolved) } catch { entry = null }
      if (entry && !entry.isDirectory()) throw error
      return resolved
    }
  }
  const authHeaders = (): Record<string, string> => session.cookies().length > 0 ? { 'Cookie': session.cookies().join('; ') } : {}

  // A company without the shared company folder (client/shared/company-folder.ts): its
  // working folder is a plain folder on this PC — created if missing, with a folder per
  // department (never touching what is there), and never a clone. Only when the server
  // says the company is exactly `none` (the server is the authority; an older server or a
  // git company is refused here and set up as before), and never a folder holding a `.git`
  // (another company's synced folder stays untouched). Registered as a working folder:
  // no git runs there afterwards (services/working-folders.ts).
  ipc.handle('companySetup:openWorkingFolder', async (_, folder: string, companyId: string) => {
    // Pinned to the sign-in it was asked in: a folder chosen under one account never opens, nor is remembered, for another.
    const at = generationNow()
    let safe: string
    try {
      safe = placeOf(folder)
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (typeof companyId !== 'string' || !companyId) return { success: false, error: NOT_WITHOUT_FOLDER_MESSAGE }
    const base = `${serverUrl()}/api/companies/${encodeURIComponent(companyId)}`
    let departmentFolders: string[]
    try {
      const answer = await fetch(base, { headers: authHeaders() })
      const company = answer.ok ? await answer.json() as { data?: { folderKind?: unknown } } | null : null
      if (company?.data?.folderKind !== 'none') return { success: false, error: NOT_WITHOUT_FOLDER_MESSAGE }
      const listed = await fetch(`${base}/departments`, { headers: authHeaders() })
      const departments = listed.ok ? await listed.json() as { success?: unknown; data?: unknown } | null : null
      departmentFolders = departments?.success === true && Array.isArray(departments.data)
        ? (departments.data as Array<{ folder?: unknown }>).map(d => d.folder)
          // A department's root folder only, by the department folder-name rule: never a path.
          .filter((f): f is string => typeof f === 'string' && isValidFolderName(f))
        : []
    } catch {
      return { success: false, error: SETUP_OFFLINE_MESSAGE }
    }
    if (fs.existsSync(path.join(safe, '.git'))) return { success: false, error: SYNCED_FOLDER_MESSAGE }
    if (workingFolderTaken?.(companyId, safe)) return { success: false, error: WORKING_FOLDER_TAKEN_MESSAGE }
    try {
      await fs.promises.mkdir(safe, { recursive: true })
      const inDefaultParent = path.dirname(safe) === defaultParent
      for (const name of departmentFolders) await fs.promises.mkdir(placeOf(path.join(safe, name), inDefaultParent ? safe : null), { recursive: true })
    } catch (error) {
      logError('working-folder', 'could not prepare the folder', error)
      return { success: false, error: 'フォルダを作れませんでした。別の場所を選んでください。' }
    }
    if (generationNow() !== at) return { success: false, error: NOT_WITHOUT_FOLDER_MESSAGE }
    if (beforeOpening && !(await beforeOpening(companyId, safe))) return { success: false, error: NOT_WITHOUT_FOLDER_MESSAGE }
    if (generationNow() !== at) return { success: false, error: NOT_WITHOUT_FOLDER_MESSAGE }
    workingFolders.add(safe)
    paths.add(safe)
    onWorkingFolderChosen?.(companyId, safe)
    onWorkingFolder?.(companyId, safe)
    return { success: true }
  })

  // The folder company folders are made in when nobody picks one: created if missing. Not a root: only the
  // company folder directly in it is named to the setup handlers (`placeOf`), and it becomes reachable once
  // it is set up as this account's (Codex review 2026-12-13 round 2 #1).
  ipc.handle('companySetup:defaultParentFolder', async () => {
    const parent = path.join(home(), DEFAULT_PARENT_FOLDER_NAME)
    try {
      await fs.promises.mkdir(parent, { recursive: true })
      defaultParent = path.resolve(parent)
      return { success: true, folder: screenPath(parent) }
    } catch (error) {
      logError('git-setup', 'could not prepare the default folder', error)
      return { success: false }
    }
  })

  // The departments the signed-in member belongs to (所属), read from the company server:
  // each department's members (any member may read them). Anything unreadable → not
  // success, and the selector asks the member as before.
  ipc.handle('companySetup:myDepartments', async (_, companyId: string) => {
    const userId = session.userId()
    if (!userId || typeof companyId !== 'string' || !companyId) return { success: false }
    const headers: Record<string, string> = session.cookies().length > 0 ? { 'Cookie': session.cookies().join('; ') } : {}
    const base = `${serverUrl()}/api/companies/${encodeURIComponent(companyId)}/departments`
    try {
      const listed = await fetch(base, { headers })
      const list = listed.ok ? await listed.json() as { success?: unknown; data?: unknown } : null
      if (list?.success !== true || !Array.isArray(list.data)) return { success: false }
      const departmentIds: string[] = []
      for (const department of list.data as Array<{ id?: unknown }>) {
        if (typeof department.id !== 'string') continue
        const answer = await fetch(`${base}/${encodeURIComponent(department.id)}/members`, { headers })
        if (!answer.ok) return { success: false }
        const view = await answer.json() as { data?: { members?: Array<{ userId?: unknown }> } } | null
        if (view?.data?.members?.some(m => m.userId === userId)) departmentIds.push(department.id)
      }
      return { success: true, departmentIds }
    } catch {
      return { success: false }
    }
  })

  // 所属 and what it decides in place of the department tab (tasks.md "Each member's affiliation"): the server's
  // `GET …/me/affiliation`, read strictly. Anything else — offline, an error, an older server without it, a malformed
  // answer — is `unreadable`, never 全社 and never "belongs nowhere".
  ipc.handle('companySetup:myAffiliation', (_, companyId: string): Promise<MyAffiliationAnswer> => myAffiliation(companyId))

  // The server-address rule (sync-guards.md "The token goes only to this computer's server"), asked of the app's git.
  const refusalOf = (folder: string) => originRefusal(appGit.originVerdict(folder))

  // The company's repository URL on the server (null when the server cannot say).
  async function companyRemoteUrl(companyId: string): Promise<string | null> {
    const repoInfoResponse = await fetch(`${serverUrl()}/api/git/repos/${encodeURIComponent(companyId)}`, {
      headers: session.cookies().length > 0 ? { 'Cookie': session.cookies().join('; ') } : {},
    })
    if (!repoInfoResponse.ok) return null
    const repoInfo = await repoInfoResponse.json()
    const url = typeof repoInfo.data?.httpsUrl === 'string' && repoInfo.data.httpsUrl ? repoInfo.data.httpsUrl : null
    // The login's token goes only to this computer's server (sync-guards.md): an address elsewhere is not used.
    if (url && !explicitRemoteAllowed(url, serverUrl())) {
      logWarn('git-setup', 'the repository address is not on this computer\'s server; not used')
      return null
    }
    return url
  }

  // Which setup a chosen company folder gets (./sync/company-folder.ts). Reads
  // only: nothing in the folder is created or changed. Throws when the server
  // cannot be reached (the remote's state is part of the decision).
  async function companyFolderDecision(folder: string, remoteUrl: string): Promise<{ decision: CompanyFolderDecision; remoteHasCommits: boolean }> {
    // A clone of another server (the same company id there included) is never re-pointed at this one.
    const refused = refusalOf(folder)
    if (refused) return { decision: { action: 'refuse', reason: refused.errorType === 'other_server' ? 'otherRemote' : 'notKnown', message: refused.message }, remoteHasCommits: false }
    const local = await inspectLocalFolder(folder, args => appGit.create(folder).raw(args))
    // ls-remote by URL needs no repository; run it from the app's own folder.
    const heads = await appGit.create(userDataDir()).raw(['ls-remote', '--heads', remoteUrl])
    const remoteHasCommits = heads.trim().length > 0
    return { decision: decideCompanyFolder({ ...local, remoteHasCommits }, remoteUrl), remoteHasCommits }
  }

  // CompanySelector asks before setting a folder up: 'firstSetup' shows the
  // department picker, 'refuse' explains why the folder cannot be used.
  // Offline, only a clone of this company (recognised by its origin's path,
  // /api/git-http/<companyId>) can be opened — work goes on without the server;
  // everything else needs it for the first download.
  ipc.handle('git:inspectCompanyFolder', async (_, folder: string, companyId: string) => {
    let safe: string
    try {
      safe = placeOf(folder)
    } catch (error) {
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (workingFolders.has(safe)) return { success: true, decision: { action: 'refuse', reason: 'notEmpty', message: WORKING_FOLDER_TAKEN_MESSAGE } satisfies CompanyFolderDecision }
    try {
      const remoteUrl = await companyRemoteUrl(companyId)
      if (remoteUrl) return { success: true, decision: (await companyFolderDecision(safe, remoteUrl)).decision }
    } catch (error) {
      logError('git-setup', 'could not inspect the folder online', error)
    }
    if (await isCloneOf(safe, companyId)) return { success: true, offline: true, decision: { action: 'existingClone' } satisfies CompanyFolderDecision }
    return { success: false, error: SETUP_OFFLINE_MESSAGE }
  })

  /** Offline: whether the folder is a clone of this company (its origin's path, /api/git-http/<companyId>), with commits. */
  async function isCloneOf(folder: string, companyId: unknown): Promise<boolean> {
    if (typeof companyId !== 'string' || !companyId) return false
    if (refusalOf(folder)) return false
    try {
      const local = await inspectLocalFolder(folder, args => appGit.create(folder).raw(args))
      const expected = `${serverUrl()}/api/git-http/${companyId.replace(/[^a-zA-Z0-9_-]/g, '')}.git` // as server/src/routes/git.ts builds it
      return !!(local.hasGitDir && local.originUrl && local.hasLocalCommits && sameCompanyRemote(local.originUrl, expected))
    } catch (error) {
      logError('git-setup', 'could not inspect the folder', error)
      return false
    }
  }

  /**
   * A folder becomes reachable as this sign-in's company folder: what was left in it is settled first (`beforeOpening`,
   * also offline — Codex review 2026-12-13 round 2 #7 — so the history from before the update is moved before the
   * screen shows the company's), and only while the sign-in it was asked in lasts.
   */
  async function exposeAsCompany(companyId: string, folder: string, at: number): Promise<boolean> {
    if (generationNow() !== at) return false
    if (beforeOpening && !(await beforeOpening(companyId, folder))) return false
    if (generationNow() !== at) return false
    paths.add(folder)
    return true
  }

  /** Offline at setup: an existing clone of this company still opens (work goes on without the server), settled first. */
  async function openOfflineClone(folder: string, companyId: string, at: number): Promise<void> {
    if (await isCloneOf(folder, companyId)) await exposeAsCompany(companyId, folder, at)
  }

  // Setup Git remote for a company
  //
  // While it runs, the bytes arriving in .git/objects/pack are reported to the
  // window as 'setup:progress' events: a first download of a large company
  // takes minutes, and the setup screen shows it moving.
  ipc.handle('git:setupCompanyRemote', async (event, repoPath: string, companyId: string, selectedPaths?: string[]) => {
    let stopProgress: (() => void) | null = null
    const at = generationNow()
    try {
      repoPath = placeOf(repoPath)
      if (workingFolders.has(repoPath)) return { success: false, refused: true, error: WORKING_FOLDER_TAKEN_MESSAGE }
      // The company folder itself (the screen no longer makes one directly in the default parent: it is not a root).
      await fs.promises.mkdir(repoPath, { recursive: true })
      // Fetch HTTPS URL from server API
      let remoteUrl: string | null
      try {
        remoteUrl = await companyRemoteUrl(companyId)
      } catch (fetchError) {
        logError('git-setup', 'could not reach the server', fetchError)
        await openOfflineClone(repoPath, companyId, at)
        return { success: false, error: SETUP_OFFLINE_MESSAGE }
      }
      if (!remoteUrl) {
        return { success: false, error: 'Failed to get repository info from server' }
      }

      // Backstop for the selector's own check: never re-point another
      // remote's clone at this company, and never check the company out over
      // the member's own files (./sync/company-folder.ts).
      let decision: CompanyFolderDecision
      let remoteHasCommits: boolean
      try {
        ({ decision, remoteHasCommits } = await companyFolderDecision(repoPath, remoteUrl))
      } catch (inspectError) {
        logError('git-setup', 'ls-remote failed', inspectError)
        await openOfflineClone(repoPath, companyId, at)
        return { success: false, error: SETUP_OFFLINE_MESSAGE }
      }
      if (decision.action === 'refuse') {
        return { success: false, refused: true, error: decision.message }
      }
      // Before the identity below is rewritten to this account's: what the folder's last account left is settled.
      // Reachable from here on (the screen reads its departments next), and only for the sign-in it was asked in.
      if (typeof companyId !== 'string' || !(await exposeAsCompany(companyId, repoPath, at))) {
        return { success: false, error: SETUP_OFFLINE_MESSAGE }
      }

      const git: SimpleGit = appGit.create(repoPath)

      // A repository of its own, even when the folder sits inside another
      // repository (checkIsRepo would answer for the parent, whose origin
      // would then be replaced below).
      if (!fs.existsSync(path.join(repoPath, '.git'))) {
        await git.init()
      }
      await keepLineEndingsIfNew(git)
      stopProgress = watchPackBytes(repoPath, receivedBytes => {
        if (!event.sender.isDestroyed()) event.sender.send('setup:progress', { repoPath, receivedBytes })
      })

      // Configure git user from authenticated session (local to this repo)
      try {
        const meResponse = await fetch(`${serverUrl()}/api/me`, {
          headers: session.cookies().length > 0 ? { 'Cookie': session.cookies().join('; ') } : {},
        })
        if (meResponse.ok) {
          const meData = await meResponse.json()
          if (meData.success && meData.data) {
            await git.addConfig('user.email', meData.data.email, false)
            await git.addConfig('user.name', meData.data.name || meData.data.email, false)
            logInfo('git-setup', 'configured the git user')
          }
        }
      } catch (configError) {
        logError('git-setup', 'could not configure user identity', configError)
      }

      // Windows: deep Japanese folder trees easily exceed MAX_PATH (260 chars)
      // and break checkout — opt this repo into long path support
      if (process.platform === 'win32') {
        try {
          await git.addConfig('core.longpaths', 'true', false)
        } catch (longPathError) {
          logError('git-setup', 'could not set core.longpaths', longPathError)
        }
      }

      // Add/update origin remote. set-url, never remove + add: this runs
      // again whenever a company is reopened, and `remote remove` deleted a
      // partial clone's promisor config, so downloading a department later
      // failed (./sync/remote.ts). Repair a clone that already lost it.
      await configureOrigin(git, remoteUrl, safeLog)

      if (remoteHasCommits) {
        // Check if we have local commits
        const localLog = await git.log().catch(() => null)

        // First setup with departments picked: download only those (plus what
        // the whole company shares) — a partial clone with the sparse cone set
        // before the first checkout (./sync/first-setup.ts). Only for a folder
        // with no local commits; an existing clone is never converted.
        if ((!localLog || localLog.total === 0) && Array.isArray(selectedPaths) && selectedPaths.length > 0) {
          const lsHeads = await git.listRemote(['--heads', 'origin'])
          const headMatch = lsHeads.match(/refs\/heads\/(\S+)/)
          let departments: string[] | null = null
          try {
            const deptResponse = await fetch(`${serverUrl()}/api/companies/${encodeURIComponent(companyId)}/departments`, {
              headers: session.cookies().length > 0 ? { 'Cookie': session.cookies().join('; ') } : {},
            })
            const deptData = deptResponse.ok ? await deptResponse.json() : null
            if (deptData?.success && Array.isArray(deptData.data)) {
              departments = (deptData.data as Array<{ folder?: unknown }>)
                .map(d => d.folder)
                .filter((f): f is string => typeof f === 'string' && f.length > 0 && !f.includes('/'))
            }
          } catch (deptError) {
            logError('git-setup', 'could not load departments, treating root folders as departments', deptError)
          }
          try {
            const { excluded, included } = await checkoutSelectedDepartments({
              git,
              repoPath,
              branch: headMatch ? headMatch[1] : 'main',
              departments,
              selected: selectedPaths.filter((p): p is string => typeof p === 'string'),
              log: safeLog,
            })
            return {
              success: true,
              remoteUrl,
              cloned: true,
              partial: true,
              downloadedDepartments: included,
              excludedDepartments: excluded,
              message: `Cloned from server (selected departments only): ${remoteUrl}`,
            }
          } catch (partialError) {
            const msg = partialError instanceof Error ? partialError.message : String(partialError)
            logError('git-setup', 'partial clone failed', partialError)
            return {
              success: false,
              error: isDownloadFailure(msg)
                ? 'ダウンロードできませんでした。インターネット接続を確認して、もう一度お試しください。'
                : msg,
            }
          }
        }

        // Remote has content — pull it down (member joining existing company)
        logInfo('git-setup', 'remote has commits, fetching')
        await git.fetch(['--progress', 'origin'])

        // Determine the main branch name
        const lsRemote = await git.listRemote(['--heads', 'origin'])
        const branchMatch = lsRemote.match(/refs\/heads\/(\S+)/)
        const remoteBranch = branchMatch ? branchMatch[1] : 'main'

        if (!localLog || localLog.total === 0) {
          // No local commits — checkout the remote branch
          await git.checkout(['-b', remoteBranch, `origin/${remoteBranch}`])
          logInfo('git-setup', 'checked out the remote branch', { branch: logCode(remoteBranch) })
        } else {
          // Local commits exist — set up tracking and pull
          const status = await git.status()
          const localBranch = status.current || 'main'
          const hasChanges = !status.isClean()
          if (hasChanges) {
            logInfo('git-setup', 'uncommitted changes detected, skipping pull (will resolve on next sync)')
          } else {
            try {
              await git.pull('origin', remoteBranch, ['--rebase', '--progress'])
              logInfo('git-setup', 'pulled the remote branch', { branch: logCode(remoteBranch), local: logCode(localBranch) })
            } catch (pullError) {
              logError('git-setup', 'pull failed, will resolve on next sync', pullError)
            }
          }
        }

        return {
          success: true,
          remoteUrl,
          cloned: true,
          message: `Cloned from server: ${remoteUrl}`
        }
      } else {
        // Remote is empty — initialize and push (owner's first setup)
        logInfo('git-setup', 'remote is empty, initializing')

        const localLog = await git.log().catch(() => null)
        if (!localLog || localLog.total === 0) {
          // Create .gitignore if it doesn't exist
          const gitignorePath = path.join(repoPath, '.gitignore')
          if (!fs.existsSync(gitignorePath)) {
            fs.writeFileSync(gitignorePath, '.DS_Store\n*.log\nnode_modules/\n.backups/\n.workspace/\n# Secrets — never sync (local only)\n.env\n.env.*\n!.env.example\n!.env.sample\n')
          }

          await git.raw(['add', '--sparse', '.'])
          await git.commit('Initial commit')
        }

        // Push to server
        try {
          const status = await git.status()
          const branch = status.current || 'main'
          await git.push('origin', branch, ['--set-upstream', '--progress'])
          logInfo('git-setup', 'pushed', { branch: logCode(branch) })
        } catch (pushError) {
          logError('git-setup', 'push failed (may be first time or network issue)', pushError)
        }

        return {
          success: true,
          remoteUrl,
          cloned: false,
          message: `Git remote configured: ${remoteUrl}`
        }
      }
    } catch (error) {
      logError('git-setup', 'setup failed', error)
      return { success: false, error: error instanceof Error ? error.message : 'Unknown error' }
    } finally {
      stopProgress?.()
    }
  })
}

