import type { SimpleGit } from 'simple-git'

/**
 * `git status`, for a decision to replace or remove what is on disk: its records (NUL-separated, `XY <path>`), or an
 * error. The heading git always writes when asked for the branch tells "nothing changed" from an empty answer.
 */
export async function answeredStatus(git: SimpleGit, options: readonly string[] = []): Promise<string[]> {
  const raw = await git.raw(['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--branch', '--no-ahead-behind', '--untracked-files=all', ...options])
  const [heading, ...records] = raw.split('\0')
  if (!heading.startsWith('## ')) throw new Error('git status gave no answer')
  return records
}
