// Is a git process working in this folder right now? The last check before a
// lock is removed or a stopped operation is cleaned up: the AI's or the member's
// own git, or a git the app left behind, are things the app knows nothing about.
// 'no' is only said of what was seen: the computer named the git processes (ps),
// and told where each of them works (lsof). One that goes on without its place told
// is 'unknown', and callers then touch nothing: lsof ends with 1 both when it finds
// nothing and on any error of its own, so its silence proves nothing.
// A git inside a nested repository (a private folder's clone, say) works on that
// repository, so it does not count. Not seen by this: a git started from elsewhere
// with GIT_DIR, and a folder name lsof escapes (a backslash, tab or line break).
// Windows names its processes (tasklist) but not where one works: there any git on
// the computer that goes on is 'unknown', and only a list without one is 'no'.

import { execFile } from 'child_process'
import fs from 'fs'
import path from 'path'

export type LiveGit = 'yes' | 'no' | 'unknown'

/** What a command answered. `code`: its exit code, 'ENOENT' when the computer has no such command, null when it was cut off. */
export interface Answer { code: number | string | null; stdout: string }
export type AskComputer = (command: 'ps' | 'lsof' | 'tasklist', args: string[]) => Promise<Answer>

const COMMANDS = {
  ...(process.platform === 'darwin' ? { ps: '/bin/ps', lsof: '/usr/sbin/lsof' } : { ps: 'ps', lsof: 'lsof' }),
  // By its full path: Windows would otherwise look in the folder the app runs in first.
  tasklist: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tasklist.exe'),
}
/**
 * Only for a command that never ends. A slow computer took 3.9 s for ps (GitHub's Mac, 2026-12-25), and one cut off
 * stops the member's sync for nothing; this is asked only when something was left behind.
 */
const ANSWER_LIMIT_MS = 15_000

export const askComputer: AskComputer = (command, args) => new Promise(resolve => {
  execFile(COMMANDS[command], args, { timeout: ANSWER_LIMIT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }, (error, stdout) => {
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

/** Git for Windows' two windows to type commands in: open all day, and no git themselves. One run in them is listed by its own name. */
const WINDOWS_OF_GIT = ['git-bash.exe', 'git-cmd.exe']

/** Between two lists on Windows: most gits are gone by the next one. */
const WINDOWS_ROUNDS = { count: 5, pauseMs: 500 }

/** Windows: does any git run on this computer? One that ends within the rounds does not hold the member's sync back. */
async function gitRunningOnWindows(ask: AskComputer): Promise<LiveGit> {
  for (let round = 0; round < WINDOWS_ROUNDS.count; round++) {
    if (round > 0) await new Promise(resolve => setTimeout(resolve, WINDOWS_ROUNDS.pauseMs))
    const listed = await ask('tasklist', ['/FO', 'CSV', '/NH'])
    const names = [...listed.stdout.matchAll(/^"([^"]+)"/gm)].map(([, name]) => name.toLowerCase())
    // A list that does not name the one that made it is not the whole list.
    if (listed.code !== 0 || !names.includes('tasklist.exe')) return 'unknown'
    if (!names.some(name => name === 'git.exe' || (name.startsWith('git-') && !WINDOWS_OF_GIT.includes(name)))) return 'no'
  }
  return 'unknown'
}

/** Looks at the gits of a Mac or Linux before an answer without a place is taken as it is. */
const ROUNDS = 5

/** `platform` is given by tests only. */
export async function gitRunningIn(repoPath: string, ask: AskComputer = askComputer, platform: NodeJS.Platform = process.platform): Promise<LiveGit> {
  if (platform === 'win32') return gitRunningOnWindows(ask)
  let root: string
  // As on disk, which is what lsof tells: the folder may be registered in other capitals.
  try { root = fs.realpathSync.native(repoPath).normalize('NFC') } catch { return 'unknown' }
  /** The processes told to work in another folder. The rest is listed and asked again: one may just have ended, or begun. */
  const elsewhere = new Set<string>()
  let untold: string[] = []
  // One more list than questions: whether those the last question told nothing of are still there.
  for (let round = 0; round <= ROUNDS; round++) {
    // This account's own: lsof tells nobody else's folder without the administrator's rights.
    const listed = await ask('ps', ['-x', '-o', 'pid=,stat=,comm='])
    // A computer without the command cannot be asked, and that must not stop sync for good.
    if (listed.code === 'ENOENT') return 'no'
    if (listed.code !== 0) return 'unknown'
    const running = gitPids(listed.stdout)
    const asked = running.filter(pid => !elsewhere.has(pid))
    if (asked.length === 0) return 'no'
    if (round === ROUNDS) {
      // Short gits of other folders, a new one in every list (another tool's, another sync's): every look saw all the
      // gits of that moment and none here. An lsof that never told a place saw nothing, though.
      return elsewhere.size > 0 && !untold.some(pid => running.includes(pid)) ? 'no' : 'unknown'
    }
    // Every git there is, not the listed ones: a short one is gone by the time it is asked about by number, its successor is not.
    const told = await ask('lsof', ['-a', '-d', 'cwd', '-c', 'git', '-Fpn'])
    if (told.code === 'ENOENT') return 'no'
    const places = placesOf(told.stdout)
    if ([...places.values()].some(cwd => (cwd === root || cwd.startsWith(`${root}${path.sep}`)) && !inNestedRepo(cwd, root))) return 'yes'
    if (told.code === null) return 'unknown'
    for (const pid of places.keys()) elsewhere.add(pid)
    untold = asked.filter(pid => !elsewhere.has(pid))
    if (untold.length === 0) return 'no'
  }
  return 'unknown'
}
