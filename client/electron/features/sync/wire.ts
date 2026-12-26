// The sync button and its company-folder history views, wired to the app's
// git, the AI commit message, the shell's dialogs and the server API.
// git:sync itself lives in ../../sync/git-sync.ts (testable without Electron:
// tests/sync-harness).
import path from 'path'
import { createGitSync, type SyncDialog } from '../../sync/git-sync'
import { createFetchSyncServerApi } from '../../sync/server-api'
import { originRefusal } from '../../sync/remote'
import { systemLockProbe } from '../../sync/open-files'
import { createCommitMessages, type CommitMessagesDeps } from '../../services/commit-messages'
import { createSyncActivity, gitMayBeRunningElsewhere } from '../../services/sync-activity'
import type { AppGit } from '../../services/app-git'
import { ownerFolderName } from '../../account-scope'
import type { Session } from '../../services/session'
import type { WriteAccessStore } from '../../write-access-store'
import type { IpcRegistrar } from '../../ipc/registrar'
import type { PathGuard } from '../ports'
import type { WorkingFolders } from '../../services/working-folders'
import { registerGitHistoryIpc } from '../git-history/ipc'
import { registerSyncIpc } from './ipc'
import { safeLog } from '../../app-log'

export interface SyncWiring extends Omit<CommitMessagesDeps, 'cwd'> {
  paths: PathGuard
  appGit: AppGit
  userDataDir: () => string
  /** Sync's questions to the member (the shell's message boxes). */
  dialog: SyncDialog
  serverUrl: () => string
  session: Pick<Session, 'cookies' | 'userId'>
  writeAccess: WriteAccessStore
  /** An AI turn is running in some chat (automatic sync waits). */
  aiRunning: () => boolean
  /** Working folders of companies without the shared folder (services/working-folders.ts). */
  workingFolders: Pick<WorkingFolders, 'has'>
}

/** `<userData>/private-held`: what another account left in a checkout (sync/private-folders.ts `heldForOtherAccountDir`). */
export const PRIVATE_HELD_DIR = 'private-held'

export function wireSync(ipc: IpcRegistrar, { paths, appGit, userDataDir, dialog, serverUrl, session, writeAccess, aiRunning, workingFolders, ...messages }: SyncWiring) {
  const commitMessagesFor = createCommitMessages({ ...messages, cwd: () => path.join(userDataDir(), 'commit-message') })

  // The working tree and its history for the sync preview, the diff views,
  // the search tab and Cmd+P (features/git-history).
  registerGitHistoryIpc(ipc, { paths, git: appGit, commitMessagesFor, workingFolders })

  // Download-choice changes and private-folder creation, which automatic sync waits for.
  const activity = createSyncActivity()
  const gitSync = createGitSync({
    createGit: appGit.create,
    dialog,
    api: createFetchSyncServerApi({ baseUrl: serverUrl, cookies: session.cookies }),
    generateCommitMessage: commitMessagesFor(appGit.create),
    now: () => new Date(),
    // Whose the private folders' list kept in the checkout is (sync/private-sync.ts "another account's").
    owner: () => { const id = session.userId(); return id ? ownerFolderName(serverUrl(), id) : null },
    // Another account's private folders found in a checkout are held here, outside every company folder.
    heldRoot: path.join(userDataDir(), PRIVATE_HELD_DIR),
    platform: process.platform,
    log: safeLog,
    otherGitRunning: options => gitMayBeRunningElsewhere(activity, aiRunning, options),
    officeLockProbe: systemLockProbe(process.platform),
    originRefusal: repoPath => originRefusal(appGit.originVerdict(repoPath)),
  })

  registerSyncIpc(ipc, { paths, gitSync, writeAccess, activity, aiRunning, workingFolders })
  return { gitSync, activity }
}
