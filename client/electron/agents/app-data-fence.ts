// The app's data folder, closed to every Claude Code turn that runs tools (owner decision 2026-12-23: 「囲わない」 too).
// No Electron: main hands in where the folder is.
//
// The CLI and everything it starts (commands, its MCP servers, hooks) run inside a macOS Seatbelt profile that denies the
// app's data folder and allows everything else (`appDataFenceProfile`, shared/agents/sandbox-policy.ts) — so a company
// without 「AI の囲い」 works exactly as before, minus the app's own folder. It is not put on:
// - a turn under the company's sandbox (`enforce`): Claude Code starts its own Seatbelt per command, and macOS refuses a
//   sandbox inside a sandbox (`sandbox_apply: Operation not permitted`). That turn already keeps the folder unread
//   (`resolveSandbox` denies `appDataDirs`);
// - a turn whose settings may turn Claude Code's own sandbox on (the member's or the company folder's settings, or a
//   managed setting, naming `sandbox`): the same refusal would break its commands;
// - a PC where the profile did not start once (`probe`), or not macOS, or before that check finished.
// Each of those runs as before, and the reason is logged: nothing claims protection it does not have. Kept logins still
// follow their own rule (kept-logins.ts `turnEnclosesKeptLogins`) until a shipped Mac build is checked.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appDataFenceProfile, managedSettingsTouchSandbox } from '../../shared/agents/sandbox-policy'
import { logCode, logInfo, logWarn } from '../app-log'
import { spawnAgentProcess } from './process'

/** The same start as a turn's CLI (`spawnAgentProcess` with the profile): a child runs, and cannot list the folder. */
export async function probeFence(profile: string, dirs: string[]): Promise<boolean> {
  const run = (command: string, args: string[]) => new Promise<number | null>(resolve => {
    try {
      const child = spawnAgentProcess({ command, args, fence: profile, quiet: true, env: { PATH: '/usr/bin:/bin' } })
      child.on('close', code => resolve(code))
      child.on('error', () => resolve(null))
    } catch { resolve(null) }
  })
  if (await run('/usr/bin/true', []) !== 0) return false
  for (const dir of dirs) if (await run('/bin/ls', [dir]) === 0) return false
  return true
}

export type AppDataFenceSkip = 'not-mac' | 'not-ready' | 'unavailable' | 'company-sandbox' | 'own-sandbox-setting'

/** What a Claude Code turn is about to start with (the SDK's spawn options, and what the turn decided). */
export interface AppDataFenceTurn {
  cwd?: string
  env?: Record<string, string | undefined>
  /** The company's sandbox runs this turn (Claude Code's own Seatbelt). */
  companySandbox: boolean
  /** The turn reads the member's and the project's settings (`settingSources`); an unattended step reads none. */
  readsSettings: boolean
}

export interface AppDataFenceDeps {
  /** The app's data folders (userData). */
  dirs: () => string[]
  platform?: string
  home?: string
  /** Starts the profile once on this PC: true when a child ran inside it and could not list the folder. Default: `probeFence`. */
  probe?: (profile: string, dirs: string[]) => Promise<boolean>
  /** Claude Code's managed settings name `sandbox` (claude-managed-settings.ts). */
  managedSandboxPresent: () => boolean
  readFile?: (file: string) => string | null
}

const readText = (file: string): string | null => {
  try { return fs.readFileSync(file, 'utf8') } catch (error) {
    // A settings file that exists but cannot be read may say anything: counted as naming `sandbox`.
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT' || (error as NodeJS.ErrnoException)?.code === 'ENOTDIR' ? null : '\u0000unreadable'
  }
}

/** The settings files a turn's Claude Code reads (user, and the project's from its folder up), in no order. */
export function claudeTurnSettingsFiles(turn: Pick<AppDataFenceTurn, 'cwd' | 'env'>, home: string): string[] {
  const configDir = turn.env?.CLAUDE_CONFIG_DIR || path.join(home, '.claude')
  const files = [path.join(configDir, 'settings.json'), path.join(home, '.claude', 'settings.json')]
  if (turn.cwd && path.isAbsolute(turn.cwd)) {
    // The project's settings: Claude Code finds them from the working folder up; every folder up to the root counts.
    for (let dir = path.resolve(turn.cwd); ; dir = path.dirname(dir)) {
      files.push(path.join(dir, '.claude', 'settings.json'), path.join(dir, '.claude', 'settings.local.json'))
      if (path.dirname(dir) === dir) break
    }
  }
  return [...new Set(files)]
}

export function createAppDataFence(deps: AppDataFenceDeps) {
  const platform = deps.platform ?? process.platform
  const home = deps.home ?? os.homedir()
  const read = deps.readFile ?? readText
  let state: 'not-ready' | 'ready' | 'unavailable' = 'not-ready'
  let profile: string | null = null

  const realDirs = (): string[] => deps.dirs().map(dir => { try { return fs.realpathSync(dir) } catch { return path.resolve(dir) } })

  return {
    /** Once at startup: is the profile able to start here? Until it answers, turns run as before. */
    async start(): Promise<void> {
      if (platform !== 'darwin') { state = 'unavailable'; return }
      const p = appDataFenceProfile(realDirs())
      const ok = p !== null && await (deps.probe ?? probeFence)(p, realDirs()).catch(() => false)
      profile = ok ? p : null
      state = ok ? 'ready' : 'unavailable'
      if (!ok) logWarn('agent-sandbox', 'the app data fence could not start on this PC: AI turns run without it')
    },

    /** The profile this turn's CLI starts inside, or why not (logged). */
    forTurn(turn: AppDataFenceTurn): { profile: string } | { skip: AppDataFenceSkip } {
      const skip = (reason: AppDataFenceSkip) => {
        logInfo('agent-sandbox', 'AI turn without the app data fence', { reason: logCode(reason) })
        return { skip: reason }
      }
      if (platform !== 'darwin') return { skip: 'not-mac' }
      if (state === 'not-ready') return skip('not-ready')
      if (state === 'unavailable' || !profile) return skip('unavailable')
      if (turn.companySandbox) return { skip: 'company-sandbox' }
      if (deps.managedSandboxPresent()) return skip('own-sandbox-setting')
      if (turn.readsSettings) {
        for (const file of claudeTurnSettingsFiles(turn, home)) {
          const text = read(file)
          if (text !== null && managedSettingsTouchSandbox({ kind: 'json', text })) return skip('own-sandbox-setting')
        }
      }
      return { profile }
    },
  }
}
export type AppDataFence = ReturnType<typeof createAppDataFence>
