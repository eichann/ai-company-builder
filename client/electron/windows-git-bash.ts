// The bash that comes with Git for Windows: where it is, for the app's own use of it. The same places say whether Git for
// Windows is there at all (`windowsGitMissing`, services/claude-cli.ts).
import path from 'node:path'
import { isProgramFile } from './host-process'

const { join, dirname } = path.win32

export const windowsEnvValue = (env: NodeJS.ProcessEnv, name: string): string => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? ''

/** Where its installer puts bash. */
export function installedGitBashes(env: NodeJS.ProcessEnv): string[] {
  const local = windowsEnvValue(env, 'LOCALAPPDATA')
  const programs = [windowsEnvValue(env, 'ProgramFiles'), windowsEnvValue(env, 'ProgramW6432'), windowsEnvValue(env, 'ProgramFiles(x86)'), local && join(local, 'Programs')]
  return ['C:\\Program Files', 'C:\\Program Files (x86)', ...programs].filter(Boolean).map(dir => join(dir, 'Git', 'bin', 'bash.exe'))
}

/** The folders of PATH, without the quotes some have. */
export const windowsPathFolders = (env: NodeJS.ProcessEnv): string[] =>
  windowsEnvValue(env, 'PATH').split(';').map(dir => dir.trim().replace(/^"|"$/g, '')).filter(Boolean)

/**
 * The full path of Git for Windows' bash, or null. The member's own choice for Claude Code is the only one looked at when
 * there is one, as Claude Code does. A `bash.exe` merely on PATH is not taken: Windows' own starts Linux, where the paths
 * the app's guards read name other files.
 */
export function findWindowsGitBash(env: NodeJS.ProcessEnv, isFile: (file: string) => boolean = isProgramFile): string | null {
  const chosen = windowsEnvValue(env, 'CLAUDE_CODE_GIT_BASH_PATH')
  if (chosen) return isFile(chosen) ? chosen : null
  // `Git\cmd\git.exe` and `Git\bin\git.exe` lie one folder below Git's own, `Git\mingw64\bin\git.exe` two.
  const besideGit = windowsPathFolders(env).filter(dir => isFile(join(dir, 'git.exe')))
    .flatMap(dir => [dirname(dir), dirname(dirname(dir))].map(git => join(git, 'bin', 'bash.exe')))
  return [...installedGitBashes(env), ...besideGit].find(isFile) ?? null
}
