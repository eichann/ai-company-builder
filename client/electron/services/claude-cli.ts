// The member's own Claude Code CLI: whether it is installed, and where. Not whether anybody is signed in to it:
// that is the CLI's own answer (claude-sign-in.ts), put together with this one by `withSignIn`.
// The app never runs the SDK's bundled CLI (.claude/rules/chat-and-agents.md
// "Claude Code agent stack").

import fs from 'fs'
import os from 'os'
import path from 'path'
import { isProgramFile } from '../host-process'
import type { ClaudeCodeStatus } from '../../shared/ipc-contract'

/** What finding the file says; whether the login can be used is not in it, so nothing can read it from here. */
export type ClaudeInstalled = Omit<ClaudeCodeStatus, 'authenticated' | 'signIn' | 'signInSupported'>

export interface ClaudeCli {
  /** Whether it is installed and where; cached for 30 s unless forced. */
  status(forceRefresh?: boolean): ClaudeInstalled
  isInstalled(): boolean
  /** The CLI's path. Not installed: a bare name, which Windows never starts (host-process.ts) and a Mac looks up on PATH. */
  path(): string
}

/**
 * Where Claude Code is on Windows, best first. A real .exe starts by itself, from any path; npm's `claude.cmd` only
 * points to the package's own .exe (2.1.329 and later), so that one is named before it. A `.cmd` alone (an older
 * package) can only run through cmd.exe, which cannot carry every argument: the browser operator
 * says it is too old.
 */
export function windowsClaudePaths(home: string): string[] {
  const { join } = path.win32
  const npm = [join(home, 'AppData', 'Roaming', 'npm'), join(home, '.npm-global')]
  return [
    join(home, '.local', 'bin', 'claude.exe'), // the native installer (irm https://claude.ai/install.ps1 | iex)
    ...npm.map(prefix => join(prefix, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')),
    ...npm.map(prefix => join(prefix, 'claude.cmd')),
    join(home, '.npm-global', 'bin', 'claude.cmd'),
    join(home, '.local', 'bin', 'claude.cmd'),
  ]
}

/**
 * Whether Windows shows no sign at all of Git for Windows, whose bash Claude Code runs commands with. Claude Code does the
 * real search; this only answers yes when there is nothing to find: not in a usual place, no git on PATH, no bash of the
 * member's own choosing. A Git it cannot place counts as there, so the member is never told a false 「入っていない」.
 */
export function windowsGitMissing(env: NodeJS.ProcessEnv, isFile: (file: string) => boolean = isProgramFile): boolean {
  const { join } = path.win32
  const value = (name: string) => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? ''
  if (value('CLAUDE_CODE_GIT_BASH_PATH')) return false
  const programs = [value('ProgramFiles'), value('ProgramW6432'), value('ProgramFiles(x86)'), value('LOCALAPPDATA') && join(value('LOCALAPPDATA'), 'Programs')]
  const places = [
    ...['C:\\Program Files', 'C:\\Program Files (x86)', ...programs].filter(Boolean).map(dir => join(dir, 'Git', 'bin', 'bash.exe')),
    ...value('PATH').split(';').map(dir => dir.trim().replace(/^"|"$/g, '')).filter(Boolean).flatMap(dir => [join(dir, 'git.exe'), join(dir, 'git.cmd')]),
  ]
  return !places.some(isFile)
}

const CLAUDE_STATUS_TTL = 30_000 // Re-check every 30 seconds

/**
 * Find the Claude Code CLI binary by searching common locations.
 * Returns the full path or null if not found.
 */
function findClaudeCodeCli(): string | null {
  // NOTE: Do NOT use execSync (e.g. `which claude`, `where claude.cmd`) here.
  // execSync with stdio:'pipe' corrupts Electron's file descriptor table,
  // causing spawn EBADF errors. Look at known paths instead.

  if (process.platform === 'win32') {
    return windowsClaudePaths(os.homedir()).find(isProgramFile) ?? null
  }

  // macOS / Linux: search common paths
  const commonPaths = [
    '/usr/local/bin/claude',
    '/opt/homebrew/bin/claude',               // Homebrew on Apple Silicon
    path.join(os.homedir(), '.local', 'bin', 'claude'),
    path.join(os.homedir(), '.npm-global', 'bin', 'claude'),
  ]

  for (const p of commonPaths) {
    if (isProgramFile(p)) return p
  }

  // Search Node version manager directories (nvm, fnm, volta, nodenv, asdf, n)
  const versionManagerDirs = [
    path.join(os.homedir(), '.nvm', 'versions', 'node'),       // nvm
    path.join(os.homedir(), '.local', 'share', 'fnm', 'node-versions'), // fnm
    path.join(os.homedir(), '.nodenv', 'versions'),             // nodenv
    path.join(os.homedir(), '.asdf', 'installs', 'nodejs'),     // asdf
    '/usr/local/n/versions/node',                                // n
  ]

  for (const versionsDir of versionManagerDirs) {
    try {
      if (!fs.existsSync(versionsDir)) continue
      const versions = fs.readdirSync(versionsDir)
      // Sort descending to prefer newer versions
      versions.sort().reverse()
      for (const ver of versions) {
        const claudePath = path.join(versionsDir, ver, 'bin', 'claude')
        if (isProgramFile(claudePath)) return claudePath
      }
    } catch { /* skip */ }
  }

  // volta stores binaries directly in ~/.volta/bin
  const voltaPath = path.join(os.homedir(), '.volta', 'bin', 'claude')
  if (isProgramFile(voltaPath)) return voltaPath

  return null
}

export function createClaudeCli(): ClaudeCli {
  /** Cached result of Claude Code CLI detection */
  let cachedClaudeCodeStatus: ClaudeInstalled | null = null

  /**
   * Check Claude Code CLI status: whether it is there, and its path.
   * Results are cached for CLAUDE_STATUS_TTL milliseconds.
   */
  function status(forceRefresh = false): ClaudeInstalled {
    if (!forceRefresh && cachedClaudeCodeStatus && Date.now() - cachedClaudeCodeStatus.checkedAt < CLAUDE_STATUS_TTL) {
      return cachedClaudeCodeStatus
    }

    const result: ClaudeInstalled = {
      available: false,
      cliPath: null,
      version: null,
      error: null,
      checkedAt: Date.now(),
    }

    // Step 1: Find the CLI binary
    const cliPath = findClaudeCodeCli()
    if (!cliPath) {
      result.error = 'Claude Code CLIが見つかりません。`npm install -g @anthropic-ai/claude-code` でインストールしてください。'
      cachedClaudeCodeStatus = result
      return result
    }
    result.cliPath = cliPath

    // Step 2: Found (a program file is there); whether it runs is only known when it is started.
    // NOTE: Do NOT use execSync here (e.g. `claude --version`) — it corrupts
    // Electron's file descriptor table and causes `spawn EBADF` on subsequent
    // process spawns (e.g. when launching the Claude CLI for chat).
    // Actual auth errors will surface at API call time with a clear message.
    result.available = true
    result.version = 'installed'
    if (process.platform === 'win32' && windowsGitMissing(process.env)) result.gitMissing = true

    cachedClaudeCodeStatus = result
    return result
  }

  return {
    status,
    isInstalled: () => status().available,
    path() {
      const current = status()
      return current?.cliPath || (process.platform === 'win32' ? 'claude.cmd' : 'claude')
    },
  }
}
