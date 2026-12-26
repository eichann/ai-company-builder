// The app's git: which binary (dugite's bundled git, else the system git),
// HTTPS credentials through GIT_ASKPASS with the session token, and the
// guarded configuration of sync/git-factory.ts (.claude/rules/sync-guards.md). Every git the app runs comes from here.

import { logCode, logError, logId, logInfo, logWarn } from '../app-log'
import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { resolveGitBinary, resolveGitExecPath } from 'dugite'
import type { SimpleGit } from 'simple-git'
import { gitIdentityConfig } from '../client-identity'
import { ASK_FOLDER_AGAIN_MS } from '../../shared/company-folder'
import { isProgramFile, neverRan } from '../host-process'
import { configuredGitCommand, createConfiguredGit } from '../sync/git-factory'
import { originRefusal, originVerdict, type OriginVerdict } from '../sync/remote'

export interface AppGitDeps {
  /** The session token git presents to the server ('' when signed out). */
  token: () => string
  /**
   * This computer's server ('' when none): the token goes only to a repository whose origin is on it
   * (or that has no origin yet), and the helper prints it only when git asks for that server.
   */
  serverUrl: () => string
  /** <userData>/git: the app-owned hooks/ and templates/ (empty). */
  appGitDir: () => string
  /** Tests only: the computer's own gits. */
  systemGits?: () => string[]
  /** Tests only: other limits than `LIMITS_MS`. */
  limitsMs?: Partial<typeof LIMITS_MS>
}

export interface AppGit {
  /** A simple-git instance for the repository, with HTTPS token authentication. */
  create(repoPath: string, extraEnv?: Record<string, string>): SimpleGit
  /** The same configuration for a git process that is streamed and stopped early (read-only, no token). */
  searchCommand(): ReturnType<typeof configuredGitCommand>
  /** Bundled git, or the system-git fallback (the UI warns about the latter). */
  binaryStatus(): { bundled: boolean; binary: string }
  /**
   * Whether the repository's origin is on this computer's server (sync/remote.ts originVerdict),
   * asked of git without the token; `no-origin` when no server is given (deps.serverUrl).
   * What to do with it: originRefusal (sync/remote.ts).
   */
  originVerdict(repoPath: string): OriginVerdict
}

/** How long a git is waited for: whether it runs, and what a folder's origin is (both hold the app up). */
const LIMITS_MS = { start: 3_000, origin: 5_000 }

/** How long one answer of `originVerdict` is reused for a folder (git is asked synchronously). */
const ORIGIN_VERDICT_TTL_MS = ASK_FOLDER_AGAIN_MS - 1_000

const ASKPASS_FILE = 'git-askpass.sh'
// The pass only when git asks for this computer's server ($GIT_TOKEN_SERVERS, `scheme://host[:port]` each):
// git's prompt names the address it authenticates to ("Username for 'https://host': ", "Password for
// 'https://user@host': "), so a rewritten address, a redirect or a clone elsewhere gets nothing. One helper for
// every system: git for Windows brings its own sh and runs a `#!/bin/sh` file with it.
const ASKPASS_CONTENT = [
  '#!/bin/sh',
  'for server in $GIT_TOKEN_SERVERS; do',
  '  case "$1" in',
  `    *" for '$server': "|*" for '\${server%%://*}://"*"@\${server#*://}': ")`,
  `      printf '%s\\n' "$GIT_TOKEN"`,
  '      exit 0 ;;',
  '  esac',
  'done',
  'exit 1',
  '',
].join('\n')

/** The addresses the helper answers for: the server's origin (this computer's own names count as one). */
export function tokenServers(server: string): string {
  let url: URL
  try { url = new URL(server) } catch { return '' }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
  const port = url.port ? `:${url.port}` : ''
  const loopback = ['localhost', '127.0.0.1', '[::1]']
  const hosts = loopback.includes(url.hostname) ? loopback : [url.hostname]
  return hosts.map(host => `${url.protocol}//${host}${port}`).join(' ')
}

/**
 * The GIT_ASKPASS helper (prints $GIT_TOKEN, the session's sync pass): git runs it, outside the
 * agent's sandbox, whenever HTTPS needs credentials. Audit B-M8: anything able to rewrite it would
 * run code at the next sync and read the pass — it was in the shared temp folder, written once and
 * reused as found. So it lives in the app's own folder (`<userData>/git/askpass/`, which the
 * agent's sandbox neither reads nor writes: agent-sandbox.md), the folder 0700 and the file 0700
 * (owner only, no group / other bits), and it is checked **before every use**: a regular file (not
 * a symlink), exactly the app's content, nobody else may write it — anything else is replaced
 * first (written beside it, then renamed over it). Returns the helper's path.
 */
export function ensureAskPass(appGitDir: string): string {
  const dir = path.join(path.resolve(appGitDir), 'askpass')
  const scriptPath = path.join(dir, ASKPASS_FILE)
  const dirStat = lstatOrNull(dir)
  if (dirStat && !dirStat.isDirectory()) fs.rmSync(dir, { force: true, recursive: true })
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700)
  if (askPassIntact(scriptPath)) return scriptPath
  const temp = path.join(dir, `.${ASKPASS_FILE}.${process.pid}.${Date.now()}`)
  fs.writeFileSync(temp, ASKPASS_CONTENT, { mode: 0o700, flag: 'wx' })
  if (process.platform !== 'win32') fs.chmodSync(temp, 0o700)
  fs.renameSync(temp, scriptPath)
  return scriptPath
}

function lstatOrNull(p: string): fs.Stats | null {
  try { return fs.lstatSync(p) } catch { return null }
}

/** The helper as the app wrote it: a regular file, its content byte for byte, writable by its owner only. */
function askPassIntact(scriptPath: string): boolean {
  const st = lstatOrNull(scriptPath)
  if (!st || !st.isFile()) return false
  if (process.platform !== 'win32') {
    if ((st.mode & 0o022) !== 0) return false
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false
  }
  try { return fs.readFileSync(scriptPath, 'utf8') === ASKPASS_CONTENT } catch { return false }
}

const SYSTEM_GIT = ['/usr/bin/git', '/usr/local/bin/git', '/opt/homebrew/bin/git']

/** The computer's own gits, each the full path of a file (as host-process.ts asks of every program it starts). */
export function systemGits(searchPath: string, known: readonly string[] = SYSTEM_GIT): string[] {
  const name = process.platform === 'win32' ? 'git.exe' : 'git'
  return [...known, ...searchPath.split(path.delimiter).map(dir => path.join(dir, name))].filter(isProgramFile)
}

/** The computer had no time or room for it: nothing is said about the program itself. */
const wasBusy = (error: unknown): boolean =>
  ['ETIMEDOUT', 'EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM', 'EBADF'].includes(String((error as NodeJS.ErrnoException).code))

/** Whether this git runs. A busy computer is not an answer (a first start can take many times the limit). */
function tryGit(binary: string, limitMs: number): { is: 'running'; version: string } | { is: 'busy' | 'broken'; error: unknown } {
  try {
    return { is: 'running', version: execFileSync(binary, ['--version'], { timeout: limitMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }) }
  } catch (error) {
    return { is: wasBusy(error) ? 'busy' : 'broken', error }
  }
}

interface ResolvedGit {
  binary: string
  envOverrides: Record<string, string>
  fallback: boolean
  /** Neither the app's git nor the computer's runs: known, so nobody is asked anything. */
  broken?: true
}

// Resolve git binary: dugite's bundled git, and the system git only when the bundled one is known not to run
// (a Mac without the developer tools has a /usr/bin/git that does not run either, so that one is tried too).
// The mac build ships a universal (arm64 + x86_64) bundled git
// (scripts/universal-git.mjs). The system-git fallback is a last resort only:
// Apple Git 2.39 at /usr/bin/git has a broken chunked HTTP push and known
// CVEs, which is what Intel Macs ran while the bundled git was arm64-only.
function resolveAppGit(ofThisComputer: () => string[], limitMs: number): ResolvedGit {
  const machine = { platform: logCode(process.platform), arch: logCode(process.arch) }
  const bundled: ResolvedGit = {
    binary: resolveGitBinary(),
    envOverrides: {
      // Where it is differs on Windows; '' = not the member's own GIT_EXEC_PATH.
      GIT_EXEC_PATH: resolveGitExecPath(undefined, ''),
      // GIT_TEMPLATE_DIR is set by the git factory for every binary: an
      // empty app-owned directory, so init/clone copy no templates.
    },
    fallback: false,
  }
  const tried = tryGit(bundled.binary, limitMs)
  if (tried.is === 'running') {
    logInfo('git', 'using bundled git', { version: logId(/\d+(?:\.\d+)+/.exec(tried.version)?.[0] ?? null), ...machine })
    return bundled
  }
  if (tried.is === 'busy') {
    logWarn('git', 'bundled git was not tried to the end; using it', machine)
    return bundled
  }
  logError('git', 'bundled git failed; falling back to system git', tried.error, machine)
  const system = ofThisComputer().find(binary => tryGit(binary, limitMs).is !== 'broken')
  if (system) {
    logInfo('git', 'using system git', { at: logCode(SYSTEM_GIT.includes(system) ? system.slice(1).replace(/\//g, '.') : 'PATH') })
    return { binary: system, envOverrides: {}, fallback: true }
  }
  logWarn('git', 'no system git runs')
  return { ...bundled, broken: true }
}

export function createAppGit(deps: AppGitDeps): AppGit {
  /** The GIT_ASKPASS helper, checked (and put back if changed) before every use: ensureAskPass. */
  function getGitAskPassPath(): string {
    return ensureAskPass(deps.appGitDir())
  }

  const limits = { ...LIMITS_MS, ...deps.limitsMs }

  // Cache the resolved git binary (checked once, on first use)
  let resolvedGit: ResolvedGit | null = null
  function getResolvedGit() {
    if (!resolvedGit) resolvedGit = resolveAppGit(deps.systemGits ?? (() => systemGits(process.env.PATH ?? '')), limits.start)
    return resolvedGit
  }

  // origin's addresses as git itself would use them (every config file, includes, insteadOf),
  // asked without the token. Synchronous: createGit decides the token before git starts.
  const verdicts = new Map<string, { verdict: OriginVerdict; at: number }>()
  function readOriginVerdict(repoPath: string): OriginVerdict {
    const server = deps.serverUrl()
    if (getResolvedGit().broken) return 'git-not-started'
    // Only the folder's own repository: git would otherwise answer for a repository around it.
    if (!fs.existsSync(path.join(repoPath, '.git'))) return 'no-origin'
    const key = `${path.resolve(repoPath)}\0${server}`
    const cached = verdicts.get(key)
    if (cached && Date.now() - cached.at < ORIGIN_VERDICT_TTL_MS) return cached.verdict
    const { binary, configArgs, env } = searchCommand()
    const urls = (push: boolean): string[] | 'no-origin' | 'git-not-started' | 'no-answer' => {
      try {
        return execFileSync(binary, [...configArgs, '-C', repoPath, 'remote', 'get-url', ...(push ? ['--push'] : []), '--all', 'origin'], {
          env: { ...env, LC_ALL: 'C', LANGUAGE: 'C' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: limits.origin, windowsHide: true,
        }).split(/\r?\n/).map(line => line.trim()).filter(Boolean)
      } catch (error) {
        if (wasBusy(error)) return 'no-answer'
        if (neverRan(error)) return 'git-not-started'
        const stderr = String((error as { stderr?: unknown }).stderr ?? '')
        // No repository here, or no origin: an address given on the command line (clone, ls-remote).
        if (/not a git repository|No such remote/i.test(stderr) || !fs.existsSync(repoPath)) return 'no-origin'
        return 'no-answer' // anything else: not known to be this server, nor another
      }
    }
    const fetchUrls = urls(false)
    const verdict = typeof fetchUrls === 'string' ? fetchUrls : (() => {
      const pushUrls = urls(true)
      if (typeof pushUrls === 'string' && pushUrls !== 'no-origin') return pushUrls
      return originVerdict(pushUrls === 'no-origin' ? fetchUrls : [...fetchUrls, ...pushUrls], server)
    })()
    verdicts.set(key, { verdict, at: Date.now() })
    return verdict
  }

  function searchCommand() {
    const { binary, envOverrides } = getResolvedGit()
    return configuredGitCommand({
      binary,
      askPassPath: getGitAskPassPath(),
      token: '', // read-only local commands: no server access
      appGitDir: deps.appGitDir(),
      envOverrides,
      extraConfig: gitIdentityConfig(),
    })
  }

  // Create a simpleGit instance with HTTPS token authentication
  function createGit(repoPath: string, extraEnv?: Record<string, string>): SimpleGit {
    const { binary, envOverrides } = getResolvedGit()
    return createConfiguredGit(repoPath, {
      binary,
      askPassPath: getGitAskPassPath(),
      // A folder of another server, or of one not known, never gets this login's token (sync/remote.ts).
      token: originRefusal(readOriginVerdict(repoPath)) ? '' : deps.token(),
      // App-owned hooks/ and templates/ (empty): the member's git hooks and
      // init.templateDir never run in the app (sync/git-factory.ts appGitDirs).
      appGitDir: deps.appGitDir(),
      envOverrides: { ...envOverrides, ...extraEnv, GIT_TOKEN_SERVERS: tokenServers(deps.serverUrl()) },
      // X-ACB-Client-Version / X-ACB-Client-Platform on git's HTTP requests,
      // so the server records which build synced (electron/client-identity.ts).
      extraConfig: gitIdentityConfig(),
    })
  }

  return {
    create: createGit,
    // Search tab / Cmd+P / history panel: electron/git-search.ts (limits, what
    // is searched, no lazy fetch). The same git configuration as createGit, for a
    // process whose output is streamed and stopped early.
    searchCommand,
    binaryStatus() {
      const { binary, fallback } = getResolvedGit()
      return { bundled: !fallback, binary }
    },
    originVerdict: readOriginVerdict,
  }
}
