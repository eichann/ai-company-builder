// Signing in to the member's own Claude Code from the app, without a terminal.
// The app starts the official CLI's own `claude auth login` (which opens
// Anthropic's page in the browser and keeps the login itself) and asks
// `claude auth status --json`. It never reads, stores, logs or relays the
// login: only the state, the account kind and, for the member's own screen, the
// address and organisation leave this file (chat-and-agents.md "Signing in to Claude Code").
// A login Anthropic stopped accepting (a turn said so: `loginRejected`) is signed in for
// the CLI but not for the app; 「ログインし直す」 then signs out with the CLI's own
// `claude auth logout` before its `claude auth login`.

import {
  claudeSignInMessage, claudeSignInSupported, readClaudeAuthStatus, signInPageUrl, UNKNOWN_SIGN_IN,
  type ClaudeSignIn, type ClaudeSignInOutcome, type ClaudeSignInResult,
} from '../../shared/claude-sign-in'
import type { ClaudeCodeStatus } from '../../shared/ipc-contract'
import type { ClaudeInstalled } from './claude-cli'

type Readable = { on(event: 'data', fn: (chunk: Buffer | string) => void): unknown } | null

/** The part of a spawned process this service uses (a ChildProcess fits). */
export interface SignInChild {
  stdout: Readable
  stderr: Readable
  stdin: { end(): unknown } | null
  on(event: 'close', fn: (code: number | null) => void): unknown
  on(event: 'error', fn: (error: Error) => void): unknown
  kill(signal?: NodeJS.Signals): boolean
}

export interface ClaudeSignInDeps {
  /** The member's `claude` (services/claude-cli.ts), or null when it is not installed. */
  cliPath: () => string | null
  env: () => Record<string, string>
  /** `<cli> --version` output, '' when it does not answer. */
  readVersion: (cli: string, env: Record<string, string>) => Promise<string>
  /**
   * Starts the CLI with the AI environment in `cwd` (agents/process.ts `spawnAgentProcess`, quiet):
   * the company folder the chat runs in, whose project settings may sign Claude Code in another way.
   */
  spawn: (cli: string, args: string[], env: Record<string, string>, cwd: string) => SignInChild
  /** Stops the child and what it started (Windows: a `.cmd` runs under cmd.exe). */
  kill?: (child: SignInChild, signal: NodeJS.Signals) => void
  openExternal: (url: string) => Promise<void>
  loginTimeoutMs?: number
  statusTimeoutMs?: number
  statusHardLimitMs?: number
  logoutTimeoutMs?: number
  killGraceMs?: number
}

export interface ClaudeSignInCheck {
  signIn: ClaudeSignIn
  /** False for a missing or too old CLI: the app offers no sign-in button there. */
  signInSupported: boolean
}

export interface ClaudeSignInService {
  /**
   * What the CLI says in `cwd` (the company folder the chat runs in); without one, unknown.
   * Several callers at once for one folder share one `auth status`.
   */
  check(cwd: string | undefined): Promise<ClaudeSignInCheck>
  /**
   * Starts `claude auth login` in `cwd`, or joins the one already running (any window, any company).
   * A login a turn showed rejected is signed out first (`claude auth logout`): only the member's press calls this.
   */
  start(cwd: string | undefined): Promise<ClaudeSignInResult>
  /**
   * A turn working in `cwd` failed because Anthropic does not accept the login (`isClaudeLoginRejected`): the account
   * signed in there now is read and, for that account only, checks answer `rejected`.
   */
  loginRejected(cwd: string | undefined): void
  /** A turn started at `startedAt` (epoch ms) ended well: a rejection recorded before it began is forgotten. */
  loginAccepted(startedAt: number): void
  /** Stops a running sign-in; false when none runs. */
  cancel(): boolean
  /** Opens the sign-in page again when the browser did not open; false without one. */
  openPage(): Promise<boolean>
  /** On quit: stops a sign-in and any status check still running. */
  stop(): void
}

/**
 * The chat's gate: only the CLI's own "signed out" stops it. Unknown (an old CLI, an answer the
 * app cannot read, no company folder) keeps today's behaviour.
 */
export function withSignIn(installed: ClaudeInstalled, check: ClaudeSignInCheck): ClaudeCodeStatus {
  if (!installed.available) return { ...installed, authenticated: false }
  const usable = check.signIn.state !== 'signed-out' && check.signIn.state !== 'rejected'
  return { ...installed, authenticated: usable, signIn: check.signIn, signInSupported: check.signInSupported }
}

/** A turn's rejected login: when it was recorded, the read of the account then, and that account. */
interface Rejection { at: number; bound: Promise<void>; account?: string }
interface RunningSignIn { promise: Promise<ClaudeSignInResult>; cancel: () => void; pageUrl?: string }
type StopReason = { by?: 'member' | 'timeout' }

const LOGIN_TIMEOUT_MS = 10 * 60_000
const STATUS_TIMEOUT_MS = 15_000
const STATUS_HARD_LIMIT_MS = 2 * 60_000
const OUTPUT_LIMIT = 16_384
const KILL_GRACE_MS = 5_000
const LOGOUT_TIMEOUT_MS = 30_000
// `claude auth login` exits with 130 when the member stops it; /bin/sh answers 127 when the CLI is gone.
const EXIT_CANCELLED = 130
const EXIT_NOT_FOUND = 127
const UNKNOWN: ClaudeSignInCheck = { signIn: UNKNOWN_SIGN_IN, signInSupported: false }

export function createClaudeSignIn(deps: ClaudeSignInDeps): ClaudeSignInService {
  const supportedPaths = new Set<string>()
  const checking = new Map<string, Promise<ClaudeSignInCheck>>()
  const statusChildren = new Set<SignInChild>()
  let running: RunningSignIn | undefined
  // A turn's rejection, bound to the account signed in where that turn ran (read right after it failed): another
  // account signed in meanwhile (the terminal, the desktop app) is never the rejected one, never signed out.
  let rejection: Rejection | undefined
  const accountOf = (signIn: ClaudeSignIn) => `${signIn.email ?? ''}\n${signIn.orgName ?? ''}`
  const settled = async () => { await rejection?.bound }
  const rejected = (signIn: ClaudeSignIn): boolean =>
    !!rejection?.account && signIn.state === 'signed-in' && rejection.account === accountOf(signIn)
  const shown = (signIn: ClaudeSignIn): ClaudeSignIn => rejected(signIn) ? { ...signIn, state: 'rejected' } : signIn

  // Read through a function: the mark may be replaced or dropped while its account is read.
  const current = () => rejection
  function markRejected(cwd: string | undefined): void {
    if (rejection || !cwd) return
    const mark: Rejection = { at: Date.now(), bound: Promise.resolve() }
    mark.bound = (async () => {
      const cli = deps.cliPath()
      const env = deps.env()
      const now = cli && await supported(cli, env).catch(() => false) ? await runStatus(cli, env, cwd) : UNKNOWN_SIGN_IN
      // Signed in with an account the CLI names: that one is rejected. Anything else: nothing to sign out.
      if (current() !== mark) return
      // An account the CLI does not name cannot be told from another: nothing is signed out for it.
      if (now.state === 'signed-in' && (now.email || now.orgName)) mark.account = accountOf(now)
      else rejection = undefined
    })().catch(() => { if (current() === mark) rejection = undefined })
    rejection = mark
  }
  const kill = (child: SignInChild, signal: NodeJS.Signals) => {
    if (deps.kill) deps.kill(child, signal)
    else child.kill(signal)
  }

  async function supported(cli: string, env: Record<string, string>): Promise<boolean> {
    if (supportedPaths.has(cli)) return true
    const ok = claudeSignInSupported(await deps.readVersion(cli, env).catch(() => ''))
    // Only a passing CLI is remembered: the member may update an old one meanwhile.
    if (ok) supportedPaths.add(cli)
    return ok
  }

  function runStatus(cli: string, env: Record<string, string>, cwd: string): Promise<ClaudeSignIn> {
    return new Promise(resolve => {
      let out = ''
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = (value: ClaudeSignIn) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value) } }
      let child: SignInChild
      try { child = deps.spawn(cli, ['auth', 'status', '--json'], env, cwd) }
      catch { resolve(UNKNOWN_SIGN_IN); return }
      statusChildren.add(child)
      // A slow answer is unknown, but the CLI is left to finish: stopping it mid token refresh is
      // the very sign-out the version floor avoids. Only a CLI stuck for minutes is stopped.
      timer = setTimeout(() => done(UNKNOWN_SIGN_IN), deps.statusTimeoutMs ?? STATUS_TIMEOUT_MS)
      const hardLimit = setTimeout(() => kill(child, 'SIGTERM'), deps.statusHardLimitMs ?? STATUS_HARD_LIMIT_MS)
      const ended = () => { clearTimeout(hardLimit); statusChildren.delete(child) }
      child.stdout?.on('data', chunk => { if (out.length < OUTPUT_LIMIT) out += chunk.toString() })
      child.stdin?.end()
      child.on('error', () => { ended(); done(UNKNOWN_SIGN_IN) })
      // The exit code is not trusted alone: only the CLI's own `loggedIn: false` means signed out.
      child.on('close', () => { ended(); done(readClaudeAuthStatus(out)) })
    })
  }

  async function freshCheck(cwd: string): Promise<ClaudeSignInCheck> {
    const cli = deps.cliPath()
    if (!cli) return UNKNOWN
    const env = deps.env()
    if (!(await supported(cli, env))) return UNKNOWN
    return { signIn: await runStatus(cli, env, cwd), signInSupported: true }
  }

  function check(cwd: string | undefined): Promise<ClaudeSignInCheck> {
    // Without the chat's folder the answer could differ from the chat's own (project settings).
    if (!cwd) return Promise.resolve(UNKNOWN)
    let pending = checking.get(cwd)
    if (!pending) {
      pending = freshCheck(cwd).finally(() => checking.delete(cwd))
      checking.set(cwd, pending)
    }
    return pending.then(async answer => { await settled(); return { ...answer, signIn: shown(answer.signIn) } })
  }

  /**
   * The CLI's own sign-out, waited for until it has ended (a sign-out still running must not undo the login after it):
   * stopped by やめる or after its time limit (SIGTERM, then SIGKILL). Its answer does not matter: the login and the
   * check after it decide. False when it has not ended even after SIGKILL: no login may start beside it.
   */
  function signOut(cli: string, env: Record<string, string>, cwd: string, entry: RunningSignIn, stopped: StopReason): Promise<boolean> {
    return new Promise(resolve => {
      let child: SignInChild
      try { child = deps.spawn(cli, ['auth', 'logout'], env, cwd) }
      catch { resolve(true); return }
      let ended = false
      let force: ReturnType<typeof setTimeout> | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = () => { if (!ended) { ended = true; clearTimeout(timer); clearTimeout(force); resolve(true) } }
      const grace = deps.killGraceMs ?? KILL_GRACE_MS
      const stop = (by?: 'member') => {
        if (by) stopped.by ??= by
        kill(child, 'SIGTERM')
        // SIGKILL is only asked for (taskkill on Windows runs on its own): its end is still waited for, a while.
        force ??= setTimeout(() => {
          kill(child, 'SIGKILL')
          force = setTimeout(() => { if (!ended) { ended = true; clearTimeout(timer); resolve(false) } }, grace)
        }, grace)
      }
      timer = setTimeout(() => stop(), deps.logoutTimeoutMs ?? LOGOUT_TIMEOUT_MS)
      entry.cancel = () => stop('member')
      child.stdout?.on('data', () => undefined)
      child.stderr?.on('data', () => undefined)
      child.stdin?.end()
      child.on('error', done)
      child.on('close', done)
      if (stopped.by) stop()
    })
  }

  const result = (outcome: ClaudeSignInOutcome, signIn?: ClaudeSignIn): ClaudeSignInResult =>
    ({ outcome, message: claudeSignInMessage(outcome), ...(signIn ? { signIn } : {}) })

  async function signIn(cli: string, env: Record<string, string>, cwd: string, entry: RunningSignIn, stopped: StopReason): Promise<ClaudeSignInResult> {
    const exit = await new Promise<number | null | Error>(resolve => {
      let child: SignInChild
      try { child = deps.spawn(cli, ['auth', 'login'], env, cwd) }
      catch (error) { resolve(error instanceof Error ? error : new Error(String(error))); return }
      let out = ''
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let force: ReturnType<typeof setTimeout> | undefined
      const done = (value: number | null | Error) => { if (!settled) { settled = true; clearTimeout(timer); clearTimeout(force); resolve(value) } }
      // A CLI that ignores SIGTERM is killed and the sign-in ends anyway: never a half-done state.
      const stop = (by: 'member' | 'timeout') => {
        stopped.by ??= by
        kill(child, 'SIGTERM')
        force ??= setTimeout(() => { kill(child, 'SIGKILL'); done(null) }, deps.killGraceMs ?? KILL_GRACE_MS)
      }
      timer = setTimeout(() => stop('timeout'), deps.loginTimeoutMs ?? LOGIN_TIMEOUT_MS)
      entry.cancel = () => stop('member')
      // stdin stays open: closing it could read as "no code pasted". Both streams are read for the
      // page address and never logged.
      const read = (chunk: Buffer | string) => {
        if (out.length < OUTPUT_LIMIT) out += chunk.toString()
        entry.pageUrl ??= signInPageUrl(out)
      }
      child.stdout?.on('data', read)
      child.stderr?.on('data', read)
      child.on('error', error => done(error))
      child.on('close', code => done(code))
    })
    if (stopped.by === 'timeout') return result('timed-out')
    if (stopped.by) return result('cancelled')
    if (exit instanceof Error) return result((exit as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-installed' : 'failed')
    if (exit === EXIT_CANCELLED) return result('cancelled')
    if (exit === EXIT_NOT_FOUND) return result('not-installed')
    if (exit !== 0) return result('failed')
    // The CLI finished a new login: whatever it was rejected for is gone, even if the check below cannot tell.
    rejection = undefined
    // Success is what the CLI reports afterwards, not the exit code alone.
    const after = await runStatus(cli, env, cwd)
    if (after.state === 'signed-in') return result('signed-in', after)
    return after.state === 'signed-out' ? result('still-signed-out', after) : result('unverified', after)
  }

  async function begin(cwd: string | undefined, entry: RunningSignIn, stopped: StopReason): Promise<ClaudeSignInResult> {
    if (!cwd) return result('failed')
    const cli = deps.cliPath()
    if (!cli) return result('not-installed')
    const env = deps.env()
    if (!(await supported(cli, env))) return result('outdated')
    // Already signed in (another window finished, or the terminal / desktop app did): change nothing,
    // unless a turn showed that login rejected — then the CLI signs out first, so the login replaces it.
    await settled()
    const before = await runStatus(cli, env, cwd)
    const replace = rejected(before)
    if (before.state === 'signed-in' && !replace) return result('signed-in', before)
    if (stopped.by) return result('cancelled')
    if (replace) {
      const ended = await signOut(cli, env, cwd, entry, stopped)
      if (stopped.by) return result('cancelled')
      if (!ended) return result('timed-out')
    }
    return signIn(cli, env, cwd, entry, stopped)
  }

  function start(cwd: string | undefined): Promise<ClaudeSignInResult> {
    if (running) return running.promise
    const stopped: StopReason = {}
    const entry: RunningSignIn = { promise: Promise.resolve(result('failed')), cancel: () => { stopped.by ??= 'member' } }
    running = entry
    entry.promise = begin(cwd, entry, stopped)
      .catch(() => result('failed'))
      .finally(() => { if (running === entry) running = undefined })
    return entry.promise
  }

  return {
    check,
    start,
    loginRejected: markRejected,
    loginAccepted(startedAt) { if (rejection && startedAt > rejection.at) rejection = undefined },
    cancel() {
      if (!running) return false
      running.cancel()
      return true
    },
    async openPage() {
      const url = running?.pageUrl
      if (!url) return false
      await deps.openExternal(url)
      return true
    },
    stop() {
      running?.cancel()
      // Best effort at quit: the app is going, so a check left running would only outlive it.
      for (const child of statusChildren) kill(child, 'SIGTERM')
    },
  }
}
