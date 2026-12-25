// Is a git process working in this folder right now? The last check before a
// lock is removed or a stopped operation is cleaned up: the AI's or the member's
// own git, or a git the app left behind, are things the app knows nothing about.
// 'no' is only said of what was seen: the computer named the git processes (ps),
// and told where each of them works (lsof). One it could not tell the place of is
// 'unknown', and callers then touch nothing: lsof ends with 1 both when it finds
// nothing and on any error of its own, so its silence proves nothing.
// A git inside a nested repository (a private folder's clone, say) works on that
// repository, so it does not count. Not seen by this: a git started from elsewhere
// with GIT_DIR, a folder name lsof escapes (a backslash, tab or line break), and
// any git on Windows, which has neither command. The lock's age and
// `otherGitRunning` still apply there.

import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'

export type LiveGit = 'yes' | 'no' | 'unknown'

/** What a command answered. `code`: its exit code, 'ENOENT' when the computer has no such command, null when it was cut off. */
export interface Answer { code: number | string | null; stdout: string }
export type AskComputer = (command: 'ps' | 'lsof', args: string[]) => Promise<Answer>

const LSOF = process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof'
export const askComputer: AskComputer = (command, args) => new Promise(resolve => {
  execFile(command === 'lsof' ? LSOF : command, args, { timeout: 3000, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }, (error, stdout) => {
    resolve({ code: error ? error.killed ? null : error.code ?? null : 0, stdout: String(stdout) })
  })
})

/** `cwd` lies in a repository of its own below `root`. */
function inNestedRepo(cwd: string, root: string): boolean {
  for (let dir = cwd; dir !== root && dir.startsWith(`${root}${path.sep}`); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return true
  }
  return false
}

/** The member's git processes (git-remote-https and friends too); an ended one its parent has not collected yet is none. */
function gitPids(ps: string): string[] {
  return ps.split('\n').flatMap(line => {
    const [, pid, state, command] = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line) ?? []
    return pid && !state.startsWith('Z') && path.basename(command).startsWith('git') ? [pid] : []
  })
}

/** Process → the folder it works in, for those lsof gave a folder of (it writes its error where the folder would be). */
function placesOf(lsof: string): Map<string, string> {
  const places = new Map<string, string>()
  let pid = ''
  for (const line of lsof.split('\n')) {
    if (line.startsWith('p')) pid = line.slice(1)
    else if (line.startsWith('n/')) places.set(pid, line.slice(1).normalize('NFC'))
  }
  return places
}

export async function gitRunningIn(repoPath: string, ask: AskComputer = askComputer): Promise<LiveGit> {
  if (process.platform === 'win32') return 'no'
  let root: string
  try { root = fs.realpathSync(repoPath).normalize('NFC') } catch { return 'unknown' }
  /** The processes whose place was not told so far; null: none asked yet. Asked again, as one may just have ended. */
  let untold: string[] | null = null
  for (let round = 0; round < 3; round++) {
    const listed = await ask('ps', ['-x', '-o', 'pid=,stat=,comm='])
    // A computer without the command cannot be asked, and that must not stop sync for good.
    if (listed.code === 'ENOENT') return 'no'
    if (listed.code !== 0) return 'unknown'
    const running = gitPids(listed.stdout)
    const asked: string[] = untold === null ? running : running.filter(pid => untold!.includes(pid))
    if (asked.length === 0) return 'no'
    const told = await ask('lsof', ['-a', '-d', 'cwd', '-p', asked.join(','), '-Fpn'])
    if (told.code === 'ENOENT') return 'no'
    const places = placesOf(told.stdout)
    if ([...places.values()].some(cwd => (cwd === root || cwd.startsWith(`${root}${path.sep}`)) && !inNestedRepo(cwd, root))) return 'yes'
    if (told.code === null) return 'unknown'
    untold = asked.filter(pid => !places.has(pid))
    if (untold.length === 0) return 'no'
  }
  return 'unknown'
}
