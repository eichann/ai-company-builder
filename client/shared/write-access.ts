/**
 * Where the signed-in member may write in a company, and how to evaluate it
 * for one path — the same answer the server's push check gives (so the AI is
 * stopped BEFORE it edits a folder whose changes the push would reject with
 * [WRITE_DENIED] and sync would move to .backups/).
 *
 * Data: GET /api/companies/:companyId/me/write-access. The evaluation is the
 * server's own copy (shared/core/write-access.ts: evaluateWrite, built on the
 * permission model in shared/core/permissions.ts); this module adds what only
 * the app needs — turning an absolute path into a company-relative one, and
 * the message the AI sees.
 *
 * Pure (no Node, no Electron): used by the main process (chat guard) and the
 * renderer (閲覧のみ badges).
 */
import { placeInCompany } from './pc-path'

export { foldAsciiCase, normalizeRepoPath } from '../../shared/core/paths'
export {
  evaluateWrite,
  isWriteAccess,
  type WriteAccess,
  type WriteAccessScope,
  type WriteDecision,
} from '../../shared/core/write-access'

/**
 * The company-relative path of a file the app itself names (a row of its lists), or null when it is not in the folder.
 * What an AI or a command wrote is asked of `placeInCompany`, which also says when a spelling is not read.
 */
export function repoRelativePath(root: string, target: string, cwd?: string): string | null {
  const place = placeInCompany(root, target, cwd)
  return place.kind === 'inside' ? place.rel : null
}

/** The message the AI sees when an edit is refused (it should tell the member, not retry). */
export function readOnlyMessage(folder: string): string {
  const label = folder === '' ? '会社フォルダのトップ' : folder
  return `このフォルダ（${label}）は閲覧のみのため、編集できません。編集が必要な場合はフォルダの管理者に依頼してください。別の場所に保存する場合は、ユーザーに確認してください。`
}
