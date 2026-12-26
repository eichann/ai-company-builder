// Automatic sync while the app is open (owner decision 2026-10-30; rule:
// .claude/rules/sync.md "Automatic sync"). The renderer's timer decides when
// a run is due (src/features/sync/autoSyncSchedule.ts); main decides whether
// it may run now (`autoSyncSkipReason`) and runs it (`git:autoSync`).

/** 「自動で受け取る」 (teammates' changes only) or 「自動で送る」 (the normal sync). */
export type AutoSyncMode = 'receive' | 'send'

/** Why a run did not happen. Every one is silent: the next tick tries again. */
export type AutoSyncSkipReason =
  /** The editor has edits not yet saved to disk. */
  | 'unsaved-edits'
  /** An AI turn is running in some chat (it may be writing files). */
  | 'ai-running'
  /** The last sync stopped on something only the member can resolve. */
  | 'needs-member'
  /** The computer is offline (or the server could not be reached for the fetch). */
  | 'offline'
  /** A sync (manual or automatic) is running. */
  | 'sync-running'
  /** A download-choice change is being applied. */
  | 'download-choices'
  /** A private folder is being created or set up. */
  | 'private-folder-setup'
  /** A rebase / merge / cherry-pick is in progress in the repository. */
  | 'repository-busy'
  /** A company without the shared company folder: nothing is ever synced (company-folder.ts). */
  | 'no-company-folder'

/** What the renderer knows and tells main with each request. */
export interface AutoSyncRendererState {
  unsavedEdits: boolean
  needsMember: boolean
  offline: boolean
}

/** The error type of an automatic send that stopped at a question only the member can answer. */
export const NEEDS_MEMBER_ERROR = 'needs_member'

/** What main knows. */
export interface AutoSyncMainState {
  aiRunning: boolean
  syncRunning: boolean
  /** A long operation that must not overlap a sync (download choices, private folder setup). */
  activity: 'download-choices' | 'private-folder-setup' | null
}

/**
 * Whether an automatic run must wait. Order = what the member would most
 * likely recognise first; any one of them is enough.
 */
export function autoSyncSkipReason(renderer: AutoSyncRendererState, main: AutoSyncMainState): AutoSyncSkipReason | null {
  if (renderer.needsMember) return 'needs-member'
  if (renderer.offline) return 'offline'
  if (main.syncRunning) return 'sync-running'
  if (main.activity) return main.activity
  if (renderer.unsavedEdits) return 'unsaved-edits'
  if (main.aiRunning) return 'ai-running'
  return null
}

/** Why a receive left a repository as it is (electron/sync/receive.ts decides). */
export const HELD_BACK_REASONS = [
  /** The member changed a file a teammate changed. */
  'local-changes',
  /** Something on this computer sits where a teammate added a file. */
  'in-the-way',
  /** The member's own changes have not reached the server yet. */
  'unpushed',
  /** An earlier sync stopped halfway. */
  'unfinished',
  /** Git refused to bring the files up to date. */
  'refused',
  /** A file a teammate changed is open in another app (Excel…). */
  'file-open',
  /** Git is working on it right now: over by itself, so nobody has to act. */
  'repository-busy',
] as const
export type HeldBackReason = typeof HELD_BACK_REASONS[number]

/** One thing that kept teammates' changes from arriving. */
export interface ReceiveWait {
  reason: HeldBackReason
  /** The private folder that waits, company-relative ('' = the company folder). */
  folder: string
  /** `file-open`: the open file, company-relative. */
  file?: string
}

/**
 * 「受け取る」's outcome. `received` counts files changed on this computer;
 * `heldBack` counts repositories whose update waits, and `waits` says why: the
 * whole repository waits for one reason, so the member has to hear it. The next
 * manual sync handles them with its backups.
 */
export interface ReceiveResult {
  success: boolean
  received: number
  heldBack: number
  /** The company repository's server could not be reached: nothing was checked. */
  offline?: boolean
  /** Present when `heldBack` is not 0. */
  waits?: ReceiveWait[]
}

export type AutoSyncResult<SyncResult> =
  | { status: 'skipped'; reason: AutoSyncSkipReason }
  | { status: 'received'; result: ReceiveResult }
  | { status: 'sent'; result: SyncResult }
