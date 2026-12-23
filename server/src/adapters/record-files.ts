import { appendHistoryLine } from '../../shared/core/records'
import { commitFileEdit, type CommitIdentity } from '../lib/bare-commit'
import { withCompanyLock } from '../lib/company-lock'
import { companyRepoPath } from '../lib/config'
import { gitAsync } from '../lib/git-exec'
import { existingPaths } from '../lib/repo-paths'
import { resolveSharedBranch } from '../lib/repo-folders'
import { existsSync } from 'fs'
import { privateRepoPath } from '../lib/private-folders'
import { readRecordFiles } from '../lib/record-files'
import type { RecordFileRepo, RecordFileSource, RecordFileWriter } from '../ports/record-files'

const repoPath = (companyId: string, repo: RecordFileRepo) =>
  (repo.kind === 'company' ? companyRepoPath(companyId) : privateRepoPath(companyId, repo.repoId))

/** Record files from the company's bare repositories (lib/record-files.ts). */
export function gitRecordFileSource(): RecordFileSource {
  return {
    read: (companyId, repo, since) => readRecordFiles(repoPath(companyId, repo), since),
    existing: (companyId, repo, paths) => existingPaths(repoPath(companyId, repo), paths),
  }
}

const HISTORY_IDENTITY: CommitIdentity = { name: 'AI Company Builder', email: 'system@ai-company-builder' }
// As the department commits (adapters/git-repo-store.ts): the push runs the checker.
const TIMEOUTS = { local: 60_000, push: 300_000 }

/** The engine's history lines as the server's own commits (lib/bare-commit.ts commitFileEdit). */
export function gitRecordFileWriter(): RecordFileWriter {
  return {
    appendHistoryLine: (companyId, repo, path, line) =>
      withCompanyLock(companyId, () => commitFileEdit(repoPath(companyId, repo), path, {
        message: '経緯に1行を追加しました',
        identity: HISTORY_IDENTITY,
        timeouts: TIMEOUTS,
      }, current => (current === null ? null : appendHistoryLine(current, line)))),
    async fileAtCommit(companyId, repo, path, commit) {
      if (!/^[0-9a-f]{40,64}$/.test(commit) || path.includes('\n')) return false
      try {
        const type = await gitAsync(['-C', repoPath(companyId, repo), 'cat-file', '-t', `${commit}:${path}`], { timeoutMs: TIMEOUTS.local })
        return type.trim() === 'blob'
      } catch {
        return false
      }
    },
  }
}

/**
 * The git blob id of `path` in `repo` at `at` — a commit, or `'now'`: the shared branch's tip (the OK of 「見てもらう」,
 * services/record-engine/reviewed-files.ts). Null when no file is there; throws when git cannot tell (no repository, no
 * shared branch, git failing), so the OK is refused rather than given on a guess.
 */
export async function gitBlobAt(companyId: string, repo: RecordFileRepo, path: string, at: string): Promise<string | null> {
  if (path === '' || path.includes('\n') || (at !== 'now' && !/^[0-9a-f]{40,64}$/.test(at))) return null
  const dir = repoPath(companyId, repo)
  if (!existsSync(dir)) throw new Error('No repository')
  let rev = at
  if (at === 'now') {
    const ref = await resolveSharedBranch(dir)
    if (!ref) throw new Error('No shared branch')
    rev = (await gitAsync(['-C', dir, 'rev-parse', ref], { timeoutMs: TIMEOUTS.local })).trim()
  }
  // `<sha> <type> <size>`, or `<object> missing` (a path not there, or a commit the repository lacks).
  const line = (await gitAsync(['-C', dir, 'cat-file', '--batch-check'], { input: `${rev}:${path}\n`, timeoutMs: TIMEOUTS.local })).split('\n')[0]
  const [sha, type] = line.split(' ')
  return type === 'blob' && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}
