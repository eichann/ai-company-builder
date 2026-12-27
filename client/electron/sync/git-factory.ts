// The one place that decides how the desktop app invokes git. main.ts's
// createGit and the sync test harness both build their SimpleGit through
// here, so the harness exercises exactly the configuration members run with —
// every option below is a guard in .claude/rules/sync-guards.md.

import fs from 'node:fs'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { simpleGit, type SimpleGit, type SimpleGitOptions } from 'simple-git'

export interface GitFactoryOptions {
  /** Git binary (bundled dugite git, or the system git fallback). */
  binary: string
  /** GIT_ASKPASS helper that prints $GIT_TOKEN. */
  askPassPath: string
  /** Session token handed to the askpass helper. */
  token: string
  /**
   * Directory the app owns for its git setup (main.ts: `<userData>/git`).
   * Holds `hooks/` (core.hooksPath) and `templates/` (GIT_TEMPLATE_DIR),
   * both created empty — see appGitDirs.
   */
  appGitDir: string
  /**
   * Applied after the guard variables (dugite's GIT_EXEC_PATH in the app;
   * the harness adds its identity and the pusher role here). Cannot
   * override GIT_TEMPLATE_DIR, which is always the app's empty template dir.
   */
  envOverrides?: Record<string, string>
  /** Inherited environment. Defaults to process.env. */
  baseEnv?: NodeJS.ProcessEnv
  /** Additional `-c` settings, appended after the guarded ones. */
  extraConfig?: string[]
  /** Tests only: a shorter `GIT_SILENCE_MS`. */
  silenceMs?: number
}

/** A git that says nothing for this long failed, whether it still runs or ended with its output left open. */
const GIT_SILENCE_MS = 5 * 60 * 1000

/** Shown where a caller hands git's own words on. */
export const GIT_ANSWER_INCOMPLETE = 'ファイルの状態を最後まで確認できませんでした。もう一度お試しください。'

const preparedDirs = new Map<string, { hooksDir: string; templateDir: string }>()

/**
 * The app-owned hooks and template directories under `appGitDir`, created on
 * first use. Both start empty:
 *
 *  - `hooks/` is core.hooksPath for every git the app runs, so neither the
 *    repository's own `.git/hooks/` nor a `core.hooksPath` from the member's
 *    global config runs. On a developer machine a global `init.templateDir`
 *    (git-secrets) had installed a pre-commit hook into the repository; in a
 *    partial clone that hook fetched thousands of missing blobs one by one
 *    and a commit hung for 10+ minutes (2026-10-22) — the watchdog would
 *    have killed sync. A real directory instead of `/dev/null`, which is not
 *    a path on Windows. The app owns it, so hooks the app itself needs later
 *    (e.g. git-lfs's pre-push) can be installed here deliberately.
 *  - `templates/` is GIT_TEMPLATE_DIR, so `git init` / clone copy nothing —
 *    not the member's `init.templateDir` (that git-secrets hook), not the
 *    sample hooks of the bundled git.
 */
export function appGitDirs(appGitDir: string): { hooksDir: string; templateDir: string } {
  const base = path.resolve(appGitDir)
  let dirs = preparedDirs.get(base)
  if (!dirs) {
    // Forward slashes: git accepts them on every platform.
    const toGitPath = (p: string) => p.split(path.sep).join('/')
    const hooksDir = path.join(base, 'hooks')
    const templateDir = path.join(base, 'templates')
    fs.mkdirSync(hooksDir, { recursive: true })
    fs.mkdirSync(templateDir, { recursive: true })
    dirs = { hooksDir: toGitPath(hooksDir), templateDir: toGitPath(templateDir) }
    preparedDirs.set(base, dirs)
  }
  return dirs
}

/** Marks (by identity) an answer whose output was given up on; `errors` below turns it into a failure. */
const LEFT_OPEN = Buffer.from('output left open')

/**
 * What a git printed is an answer only once its output has closed and it ended by itself. A program's end can be heard
 * before the last of what it printed, and simple-git's own rule (it settles some 50 ms after the end) then hands out an
 * empty or cut list as if git had said so. "Could not be read" must never look like "there is nothing".
 */
const ONLY_COMPLETE_ANSWERS = {
  completion: { onClose: true, onExit: false },
  errors: (error: Buffer | Error | undefined, { exitCode, stdErr }: { exitCode: number | null; stdErr: Buffer[] }) =>
    // No exit code: ended by a signal. Windows has none: a git that crashed ends there with a code no program gives itself.
    error ?? (exitCode === null || exitCode > 255 || stdErr.includes(LEFT_OPEN) ? new Error(GIT_ANSWER_INCOMPLETE) : undefined),
} satisfies Partial<SimpleGitOptions>

/**
 * simple-git's `timeout.block` ends a silent git, but stops watching once git has ended. Something git left running can
 * hold its output open from then on: after the same silence (a little later, so a running git is ended first) the
 * output is closed from this side and the call fails.
 */
function failWhenLeftOpen(stdout: Readable, stderr: Readable, silenceMs: number): void {
  const timer = setTimeout(() => {
    stderr.emit('data', LEFT_OPEN)
    stdout.destroy()
    stderr.destroy()
  }, silenceMs + Math.min(silenceMs, 10_000))
  let open = 2
  for (const stream of [stdout, stderr]) {
    stream.on('data', () => { timer.refresh() })
    stream.on('close', () => { if (--open === 0) clearTimeout(timer) })
  }
}

/** Build a SimpleGit for `repoPath` with the app's git configuration. */
export function createConfiguredGit(repoPath: string, options: GitFactoryOptions): SimpleGit {
  const { hooksDir, templateDir } = appGitDirs(options.appGitDir)
  const env = configuredEnv(options, templateDir)
  const silenceMs = options.silenceMs ?? GIT_SILENCE_MS
  return simpleGit(repoPath, {
    binary: options.binary,
    // simple-git 4 blocks configuration and environment values that can run
    // code. Each one allowed here is set by this file from app-owned values,
    // never from a member's input: the empty hooks directory and template
    // directory (appGitDirs), the no-op editors (the 2026-07-29 freeze
    // fix), the askpass helper and the empty credential helper, and the
    // host-resolved binary. Everything else stays blocked.
    // simple-git 4 also rejects a task whose explicit environment holds a
    // guarded key (GIT_*, EDITOR, PAGER, ...) not named here. The whole
    // environment is app-built (configuredEnv), so every key in it is named.
    allowEnvironment: Object.keys(env),
    unsafe: {
      allowUnsafeCustomBinary: true,
      allowUnsafeHooksPath: true,
      allowUnsafeEditor: true,
      allowUnsafeAskPass: true,
      allowUnsafeCredentialHelper: true,
      allowUnsafeTemplateDir: true,
      // The pinned keys below that switch code off (fsmonitor off, the transports allowed). simple-git
      // has no way to allow only those values; no other caller in the app passes either key
      // (git-factory-env.test.ts reads the app's code for one).
      allowUnsafeFsMonitor: true,
      allowUnsafeProtocolOverride: true,
      // GIT_EXEC_PATH: the bundled git's own libexec directory (app-git.ts).
      allowUnsafeExec: true,
      // Only for a host that supplies its own base environment (the sync
      // harness points GIT_CONFIG_GLOBAL at a test file). The default
      // environment drops such keys (ambientEnv), so the app never needs it.
      ...(options.baseEnv ? { allowUnsafeConfigPaths: true } : {}),
    },
    // Kill any git process that produces no output for 5 minutes. Without
    // this, a git process waiting on input that will never come (there is no
    // terminal) hangs `await` forever and freezes sync with it. Network
    // transfers stay alive because sync passes --progress to fetch/pull/push.
    timeout: { block: silenceMs },
    ...ONLY_COMPLETE_ANSWERS,
    config: configEntries(options, hooksDir),
    // Force fork+exec instead of posix_spawn to avoid EBADF in Electron
    // (Electron's main process inherits Chromium FDs that lack FD_CLOEXEC)
    ...(process.getuid ? { spawnOptions: { uid: process.getuid() } } : {}),
  })
    .env(env)
    .outputHandler((_command, stdout, stderr) => failWhenLeftOpen(stdout as Readable, stderr as Readable, silenceMs))
}

/**
 * The same configuration for a git process the caller spawns itself — to
 * stream its output and stop it early (the content search in
 * ../git-search.ts): the binary, the `-c` arguments that go before the
 * command, and the environment.
 */
export function configuredGitCommand(options: GitFactoryOptions): { binary: string; configArgs: string[]; env: NodeJS.ProcessEnv } {
  const { hooksDir, templateDir } = appGitDirs(options.appGitDir)
  return {
    binary: options.binary,
    configArgs: configEntries(options, hooksDir).flatMap(c => ['-c', c]),
    env: configuredEnv(options, templateDir),
  }
}

/** The `-c` settings every git the app runs carries. */
function configEntries(options: GitFactoryOptions, hooksDir: string): string[] {
  return [
    // The member's own hooks never run (appGitDirs): only the app-owned,
    // empty hooks directory is consulted.
    `core.hooksPath=${hooksDir}`,
    'credential.helper=',
    'core.quotePath=false',
    // Old clients (e.g. Apple Git 2.39, still reachable via the system git
    // fallback) have a broken chunked HTTP push — it fails even against
    // github.com over HTTP/1.1. Buffer pushes up to 500MB so git never
    // switches to chunked transfer above the 1MiB default, regardless of
    // which binary was resolved.
    'http.postBuffer=524288000',
    // A pull that fast-forwards prints a diffstat, which reads the content
    // of every file the teammates changed. In a partial clone (first setup
    // with departments picked) those are blobs the member never downloaded:
    // every sync silently fetched the teammates' changes in departments the
    // member did not pick. Nothing reads the diffstat.
    'merge.stat=false',
    // A member's own `core.safecrlf=true` makes `git add` refuse a file whose line endings the shared copy will not keep
    // (a Skill's script, local-attributes.ts): every sync would stop there. The file on disk is never changed by it.
    'core.safecrlf=false',
    // What the repository's own .git/config could make the app's git run (audit #5, sync-guards.md):
    // git runs outside the agent's sandbox with the sync pass in GIT_TOKEN, and the AI works in this
    // folder. The AI may not write inside a `.git` (write-guard.ts); these are pinned as well, so a
    // line that got there anyway runs nothing (`-c` outranks every config file). Only https / http
    // (sync, a development server) and file (the sync harness, first setup's tests) transports: a
    // planted ssh `pushurl` + `core.sshCommand`, `git://` or `ext::` never runs (sync moves an old ssh
    // origin to https before it fetches; git-sync.ts).
    'core.fsmonitor=false',
    'commit.gpgSign=false',
    'tag.gpgSign=false',
    'protocol.allow=never',
    'protocol.https.allow=always',
    'protocol.http.allow=always',
    'protocol.file.allow=always',
    // The login's token is for this computer's server only (sync-guards.md "The token goes only to this
    // computer's server"): git follows no redirect, so a server can never send it on to another host,
    // where git would ask for (and the helper print) the token again.
    'http.followRedirects=false',
    ...(options.extraConfig ?? []),
  ]
}

/** The environment every git the app runs gets. */
/**
 * The process environment without the keys simple-git 4 guards (GIT_*, EDITOR,
 * PAGER, ...). A member's own GIT_SSH_COMMAND, GIT_PAGER or GIT_CONFIG_GLOBAL
 * must neither make every sync fail nor steer the app's git; the keys the app
 * needs (GIT_ASKPASS, GIT_EDITOR, GIT_EXEC_PATH, ...) are set explicitly.
 */
export function ambientEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    // GIT_SSL_CAINFO / GIT_SSL_CAPATH stay: a company's HTTPS-intercepting proxy needs them.
    if (/^GIT_SSL_(CAINFO|CAPATH)$/i.test(key)) {
      env[key] = value
      continue
    }
    // PREFIX is read as a config path by simple-git 4, and a member's own value must not break sync.
    if (/^(GIT_|EDITOR$|VISUAL$|PAGER$|PREFIX$|SSH_ASKPASS$|SSH_ASKPASS_REQUIRE$)/i.test(key)) continue
    env[key] = value
  }
  return env
}

function configuredEnv(options: GitFactoryOptions, templateDir: string): NodeJS.ProcessEnv {
  return {
    ...(options.baseEnv ?? ambientEnv()),
    GIT_ASKPASS: options.askPassPath,
    GIT_TOKEN: options.token,
    GIT_TERMINAL_PROMPT: '0',
    // Continuing a rebase after a conflicted pick opens an editor to
    // confirm the commit message. In a GUI-launched app that editor is vi
    // with no terminal attached — it blocks forever (the 2026-07-29 sync
    // freeze). `true` accepts the recorded message non-interactively; git
    // always invokes editors via its own sh, so this works on Windows too.
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
    ...options.envOverrides,
    // After the overrides: init / clone copy no templates (appGitDirs).
    // The variable outranks the member's init.templateDir.
    GIT_TEMPLATE_DIR: templateDir,
  }
}
