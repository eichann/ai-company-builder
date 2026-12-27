/**
 * An open text file against the file on disk (TabbedEditorPanel; see
 * "External changes to open files" in .claude/rules/files-and-editor.md).
 *
 * `originalContent` is the disk version the tab last loaded or saved. A tab
 * with no edits follows the disk (the AI's edit, a sync pull). A tab with
 * edits never silently loses either side: a disk change shows a banner and
 * pauses autosave; the member compares the two and picks one with a single
 * press (［自分の版を保存］ / ［届いた版を採用］), and the side not picked is
 * kept in the backups (the disk version before overwriting it, the edits
 * before dropping them).
 */
import type { BackupReason } from './backup-reasons'
import { isNotText, type FileText } from './file-text'

export type ExternalChange =
  | { kind: 'changed'; diskContent: string }
  | { kind: 'deleted' }
  /** What is on disk now is not text: the edits are never saved over it. */
  | { kind: 'not-text' }

export interface EditorFileState {
  content: string
  originalContent: string
  /** The file is gone on disk (shown read from memory). */
  missing?: boolean
  /** The file is not text: nothing of it is shown and nothing is saved (`content` is empty). */
  notText?: boolean
  /** Set only while the tab has edits: what happened on disk meanwhile. */
  external?: ExternalChange
  /**
   * How many changes and deletes from outside the tab has seen (missing = none). Grows on each, never
   * goes back: what was asked of the AI before it is stale (files-and-editor.md "Asking the AI to fix a passage").
   */
  outsideChanges?: number
}

export function isDirty(file: Pick<EditorFileState, 'content' | 'originalContent'>): boolean {
  return file.content !== file.originalContent
}

/** The member typed. A file that is not text takes nothing: an editor going away may still hand its last text. */
export function withTyped<T extends EditorFileState>(file: T, content: string): T {
  return file.notText ? file : { ...file, content }
}

export type DiskEventDecision =
  /** Nothing to do. */
  | { action: 'none' }
  /** No edits: show the disk version. */
  | { action: 'reload'; content: string }
  /** No edits, and the file is not text (any more). */
  | { action: 'not-text' }
  /** No edits, file gone: keep showing it, marked deleted. */
  | { action: 'mark-missing' }
  /** Edits + a different disk version (or the file is gone): banner, autosave paused. */
  | { action: 'conflict'; external: ExternalChange }
  /** Edits, and the disk is back at the version the tab loaded: no conflict any more. */
  | { action: 'clear' }
  /** The disk now holds exactly the tab's edits: they are saved. */
  | { action: 'adopt'; content: string }

/** What a watcher event means for an open tab; `disk` = the file now (null = gone). */
export function decideOnDiskEvent(file: EditorFileState, disk: FileText): DiskEventDecision {
  if (isNotText(disk)) {
    if (isDirty(file)) return file.external?.kind === 'not-text' ? { action: 'none' } : { action: 'conflict', external: { kind: 'not-text' } }
    return file.notText && !file.missing ? { action: 'none' } : { action: 'not-text' }
  }
  if (!isDirty(file)) {
    if (disk === null) return file.missing ? { action: 'none' } : { action: 'mark-missing' }
    if (disk === file.originalContent && !file.missing && !file.notText) return { action: 'none' }
    return { action: 'reload', content: disk }
  }
  if (disk === null) {
    return file.external?.kind === 'deleted' ? { action: 'none' } : { action: 'conflict', external: { kind: 'deleted' } }
  }
  if (disk === file.content) return { action: 'adopt', content: disk }
  if (disk === file.originalContent) {
    return file.external || file.missing ? { action: 'clear' } : { action: 'none' }
  }
  if (file.external?.kind === 'changed' && file.external.diskContent === disk) return { action: 'none' }
  return { action: 'conflict', external: { kind: 'changed', diskContent: disk } }
}

const sameExternal = (a: ExternalChange | undefined, b: ExternalChange) =>
  !!a && a.kind === b.kind && (a.kind !== 'changed' || b.kind !== 'changed' || a.diskContent === b.diskContent)

/**
 * The tab marked with what is on disk now (the watcher saw it, or a save or a compare button read it first):
 * the one place that sets `external`, counting it in `outsideChanges` when it is news.
 */
export function withExternal<T extends EditorFileState>(file: T, external: ExternalChange): T {
  const news = !sameExternal(file.external, external)
  return { ...file, external, missing: external.kind === 'deleted', outsideChanges: (file.outsideChanges ?? 0) + (news ? 1 : 0) }
}

/** Apply a decision to the tab state (pure). */
export function applyDiskDecision<T extends EditorFileState>(file: T, decision: DiskEventDecision): T {
  // Another version or a delete arrived (not our own save, not the loaded version back).
  const outsideChanges = (file.outsideChanges ?? 0) + 1
  switch (decision.action) {
    case 'none': return file
    case 'reload': return { ...file, content: decision.content, originalContent: decision.content, missing: false, notText: false, external: undefined, outsideChanges }
    case 'not-text': return { ...file, content: '', originalContent: '', missing: false, notText: true, external: undefined, outsideChanges }
    case 'mark-missing': return { ...file, missing: true, outsideChanges }
    case 'conflict': return withExternal(file, decision.external)
    case 'clear': return { ...file, external: undefined, missing: false }
    case 'adopt': return { ...file, originalContent: decision.content, missing: false, external: undefined }
  }
}

export type SaveDecision =
  /** The disk is still the version the tab loaded (or gone: saving recreates it). */
  | { action: 'write'; recreate: boolean }
  /** The disk already holds the tab's edits. */
  | { action: 'already-saved' }
  /** Someone else changed the file since the tab loaded it: ask, back up, then overwrite. */
  | { action: 'ask'; diskContent: string }
  /** The file is not text: never written over. */
  | { action: 'refuse' }

/** Before writing: compare the disk (`disk`, null = gone) with what the tab loaded. */
export function decideSave(file: EditorFileState, disk: FileText): SaveDecision {
  if (file.notText || isNotText(disk)) return { action: 'refuse' }
  if (disk === null) return { action: 'write', recreate: true }
  if (disk === file.content) return { action: 'already-saved' }
  if (disk === file.originalContent) return { action: 'write', recreate: false }
  return { action: 'ask', diskContent: disk }
}

export type CompareChoice = 'mine' | 'arrived'

export type CompareChoiceDecision =
  /** The disk is still the version the member compared: do what they picked. */
  | { action: 'go' }
  /** The disk already holds the tab's edits: nothing to choose any more. */
  | { action: 'already-saved' }
  /** The file changed again (or went) while they compared: change nothing, compare again. */
  | { action: 'compare-again'; external: ExternalChange }

/**
 * At the press of ［自分の版を保存］ / ［届いた版を採用］, the disk read again
 * (`disk`, null = gone) against the version the member was shown
 * (`compared`): never act on a version they did not see.
 */
export function decideCompareChoice(file: Pick<EditorFileState, 'content'>, compared: string, disk: FileText): CompareChoiceDecision {
  if (isNotText(disk)) return { action: 'compare-again', external: { kind: 'not-text' } }
  if (disk === compared) return { action: 'go' }
  if (disk === file.content) return { action: 'already-saved' }
  return { action: 'compare-again', external: disk === null ? { kind: 'deleted' } : { kind: 'changed', diskContent: disk } }
}

/** Autosave runs only for a tab with edits and nothing unresolved on disk. */
export function canAutosave(file: EditorFileState): boolean {
  return isDirty(file) && !file.external
}

// ---------------------------------------------------------------------------
// Backup of the disk version before the member overwrites it
// ---------------------------------------------------------------------------

export const EDITOR_OVERWRITE_REASON = 'editor_overwrite' satisfies BackupReason
/** The tab's edits, kept before ［届いた版を採用］ replaces them (they were never on disk). */
export const EDITOR_EDITS_REASON = 'editor_edits' satisfies BackupReason
/** A tab's edits that could not be saved, kept before ［保存せずに進む］ leaves them (sign-out, closing the window). */
export const EDITOR_LEFT_UNSAVED_REASON = 'editor_left_unsaved' satisfies BackupReason
/** Why the editor keeps a tab's edits (never on disk) in the backups. */
export type EditorEditsReason = typeof EDITOR_EDITS_REASON | typeof EDITOR_LEFT_UNSAVED_REASON
export const EDITOR_EDITS_REASONS: readonly EditorEditsReason[] = [EDITOR_EDITS_REASON, EDITOR_LEFT_UNSAVED_REASON]

/**
 * Why the app kept a version of a file before replacing it: the editor
 * overwrote a changed file, the editor dropped the tab's edits for the version
 * that arrived or left them unsaved (［保存せずに進む］), a backup was restored over it, or 「元に戻す」 in the sync
 * preview undid it. Also the backup folder's suffix.
 */
export type KeepCurrentReason = Extract<BackupReason, typeof EDITOR_OVERWRITE_REASON | EditorEditsReason | 'before_restore' | 'before_revert' | 'before_ai_edit' | 'paragraph_rewrite'>

export interface EditorOverwriteBackupMetadata {
  timestamp: string
  reason: KeepCurrentReason
  /** Company-relative path of the file that was overwritten. */
  files: string[]
  /** True when kept in .git/acb-private-backups (the file is in a private folder). */
  privateFolder: boolean
  /** The member's path → its copy's, when kept under another name (a root `_metadata.json`: `backupCopyName`). */
  copies?: Record<string, string>
}

export type EditorOverwriteBackupPlan =
  | {
      /** Where the backup folder lives, relative to the company root. */
      base: '.backups' | '.git/acb-private-backups'
      /** `<timestamp>_<reason>` (`_editor_overwrite` by default) */
      folder: string
      /** Company-relative path (forward slashes), also the path inside the backup folder. */
      rel: string
      privateFolder: boolean
    }
  | { skip: 'outside-company' | 'internal' }

function cleanRel(p: string): string {
  return p.replace(/\\/g, '/').split('/').filter(s => s && s !== '.').join('/')
}

function atOrUnder(folder: string, rel: string): boolean {
  const f = cleanRel(folder).normalize('NFC').toLowerCase()
  const r = rel.normalize('NFC').toLowerCase()
  return f !== '' && (r === f || r.startsWith(`${f}/`))
}

/** The backup folder name: same timestamp style as sync's backups. */
export function backupStamp(now: Date): string {
  return now.toISOString().replace(/[:.]/g, '-').slice(0, 23)
}

/**
 * Where to keep the disk version of `filePath` before the member overwrites
 * it. Never inside a private folder's working tree (it would be committed to
 * that folder's repository, or, at .backups/, reach the company): files in a
 * readable private folder — known from the cached /me/scopes answer, or by a
 * nested repository between the file and the company root — go to
 * `.git/acb-private-backups/`, like sync's private backups.
 */
export function editorOverwriteBackupPlan(args: {
  rootPath: string
  filePath: string
  /** Company-relative paths of the member's readable private folders. */
  privateFolders: readonly string[]
  /** A folder between the file and the root holds its own `.git`. */
  insideNestedRepo: boolean
  now: Date
  /** The folder suffix; the editor's overwrite when left out. */
  reason?: KeepCurrentReason
}): EditorOverwriteBackupPlan {
  const root = args.rootPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const file = args.filePath.replace(/\\/g, '/')
  if (!file.startsWith(`${root}/`)) return { skip: 'outside-company' }
  const rel = cleanRel(file.slice(root.length + 1))
  if (!rel || rel.split('/').includes('..')) return { skip: 'outside-company' }
  const first = rel.split('/')[0].toLowerCase()
  if (first === '.git' || first === '.backups') return { skip: 'internal' }
  const privateFolder = args.insideNestedRepo || args.privateFolders.some(f => atOrUnder(f, rel))
  return {
    base: privateFolder ? '.git/acb-private-backups' : '.backups',
    folder: `${backupStamp(args.now)}_${args.reason ?? EDITOR_OVERWRITE_REASON}`,
    rel,
    privateFolder,
  }
}
