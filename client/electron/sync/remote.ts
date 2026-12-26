// The `origin` remote of a company (or private folder) repository.
//
// Never `git remote remove` + `git remote add` to change origin's URL:
// `remote remove` deletes the whole [remote "origin"] section, and in a
// partial clone (./first-setup.ts) that section is what makes origin a
// promisor remote (remote.origin.promisor / partialclonefilter). Without it
// git can no longer fetch the blobs the member did not download, so
// downloading a department later failed with "unable to read sha1 file of
// 営業部/…" — the setup path ran again when a company was reopened and
// silently turned every partial clone into a broken one (2026-10-22). It
// also deletes refs/remotes/origin/* and branch.*.remote. `git remote
// set-url` changes the URL and nothing else.
//
// ensurePromisorConfig repairs repositories that already lost the config.

import { safeLog, logErrorKind } from '../app-log'
import fs from 'fs'
import type { SimpleGit } from 'simple-git'
import type { SyncLogger } from './types'

async function configValue(git: SimpleGit, args: string[]): Promise<string> {
  return (await git.raw(['config', ...args]).catch(() => '')).trim()
}

/**
 * Point `name` (origin) at `url`: add it when missing, `remote set-url` when
 * the URL differs, nothing when it matches. Every other remote.<name>.* key
 * (promisor, partialclonefilter, fetch refspecs) is left as it is.
 */
export async function setRemoteUrl(git: SimpleGit, url: string, name = 'origin'): Promise<'added' | 'updated' | 'unchanged'> {
  const current = await configValue(git, ['--get', `remote.${name}.url`])
  if (current === url) return 'unchanged'
  if (current) {
    await git.raw(['remote', 'set-url', name, url])
    return 'updated'
  }
  try {
    await git.addRemote(name, url)
  } catch (error) {
    // A section without a URL (only promisor keys left, say): `remote add`
    // refuses it as existing. Fill in the URL and the default refspec.
    if (!/already exists/i.test(error instanceof Error ? error.message : String(error))) throw error
    await git.raw(['config', `remote.${name}.url`, url])
    if (!(await configValue(git, ['--get-all', `remote.${name}.fetch`]))) {
      await git.raw(['config', '--add', `remote.${name}.fetch`, `+refs/heads/*:refs/remotes/${name}/*`])
    }
  }
  return 'added'
}

/**
 * What git:setupCompanyRemote does to origin, on a fresh folder and on every
 * reopen of an existing clone: point it at the company's URL, and repair a
 * partial clone that lost its promisor config.
 */
export async function configureOrigin(git: SimpleGit, url: string, log: SyncLogger = safeLog): Promise<'added' | 'updated' | 'unchanged'> {
  const change = await setRemoteUrl(git, url)
  await ensurePromisorConfig(git, log).catch(e => log.warn('Git setup: promisor config check failed', { error: logErrorKind(e) }))
  return change
}

/** True when the object store holds packs fetched from a promisor remote (a partial clone). */
export async function hasPromisorPacks(git: SimpleGit): Promise<boolean> {
  let packDir: string
  try {
    packDir = (await git.raw(['rev-parse', '--path-format=absolute', '--git-path', 'objects/pack'])).trim()
  } catch {
    return false
  }
  try {
    return fs.readdirSync(packDir).some(f => f.endsWith('.promisor') && f.startsWith('pack-'))
  } catch {
    return false
  }
}

/**
 * A partial clone whose promisor config was lost (an older app version ran
 * `remote remove` + `remote add` on origin): put back exactly what
 * `git fetch --filter=blob:none origin` writes — remote.origin.promisor=true
 * and remote.origin.partialclonefilter=blob:none (git 2.53 writes no
 * extensions.partialClone; core.repositoryformatversion=1 survives the
 * removal). Only for a repository that has promisor packs and an origin URL;
 * a full clone is never touched. Returns true when something was restored.
 */
export async function ensurePromisorConfig(git: SimpleGit, log: SyncLogger = safeLog): Promise<boolean> {
  const promisor = await configValue(git, ['--type=bool', '--get', 'remote.origin.promisor'])
  const filter = await configValue(git, ['--get', 'remote.origin.partialclonefilter'])
  if (promisor === 'true' && filter) return false
  if (!(await configValue(git, ['--get', 'remote.origin.url']))) return false
  if (!(await hasPromisorPacks(git))) return false
  const restored: string[] = []
  if (promisor !== 'true') {
    await git.raw(['config', 'remote.origin.promisor', 'true'])
    restored.push('remote.origin.promisor=true')
  }
  if (!filter) {
    await git.raw(['config', 'remote.origin.partialclonefilter', 'blob:none'])
    restored.push('remote.origin.partialclonefilter=blob:none')
  }
  log.warn('Git: partial clone had lost its promisor config, restored', { keys: restored.length })
  return true
}

// ── Which server a company folder belongs to (audit 2026-12-05 High #3, residual ①) ──
// The login's token (GIT_TOKEN) is for this computer's server only. A folder cloned from another
// server (the app was pointed elsewhere since) must neither sync nor hand that server the token.

export const OTHER_SERVER_MESSAGE = 'このフォルダは別のサーバーの会社のものです。今のサーバーでは同期できません。'
export const GIT_NOT_STARTED_MESSAGE = 'アプリの部品を起動できませんでした。アプリを開き直してください。直らないときは、管理者に連絡してください。'
export const ORIGIN_NOT_ANSWERED_MESSAGE = 'このフォルダの状態を確認できませんでした。少し待ってからもう一度お試しください。直らないときは、アプリを開き直してください。'

// This computer's own names are one server (a development server reached as localhost or 127.0.0.1).
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/** `url` (a remote's URL; a user name in it aside) is on the server at `server`: same scheme, host and port. */
export function onServer(url: string, server: string): boolean {
  let a: URL
  let b: URL
  try {
    a = new URL(url)
    b = new URL(server)
  } catch {
    return false // scp-like ssh addresses, local paths, '': not this server
  }
  if (!/^https?:$/.test(a.protocol) || a.protocol !== b.protocol || a.port !== b.port) return false
  return a.hostname === b.hostname || (LOOPBACK.has(a.hostname) && LOOPBACK.has(b.hostname))
}

/**
 * Whether the app's git may be given `url` explicitly (first setup's clone and ls-remote): an
 * address on this computer's server, or a local path / file URL (no credentials go anywhere).
 */
export function explicitRemoteAllowed(url: string, server: string): boolean {
  if (/^file:\/\//i.test(url)) return true
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return onServer(url, server)
  if (/^(?:[^@/\s]+@)?[^:/\s]+:/.test(url) && !/^[A-Za-z]:[\\/]/.test(url)) return false // scp-like ssh (a Windows drive is a path)
  return true
}

/** An ssh address (`git@host:path`, `ssh://git@host/path`) of the server's host: an old clone sync moves to https. */
function sshOnServer(url: string, server: string): boolean {
  let host: string | null = null
  const scp = url.match(/^(?:[^@/\s]+@)?([^:/\s]+):(?!\/\/)/)
  if (url.startsWith('ssh://')) {
    try { host = new URL(url).hostname } catch { host = null }
  } else if (scp) host = scp[1]
  if (!host) return false
  try {
    return host.toLowerCase() === new URL(server).hostname
  } catch {
    return false
  }
}

/** `git-not-started` and `no-answer`: not known, so the folder is not used and no server gets the token. */
export type OriginVerdict = 'on-server' | 'no-origin' | 'other-server' | 'git-not-started' | 'no-answer'

/** Why a folder with this verdict is not used now (null: it is), the one place that says so. */
const REFUSALS = {
  'on-server': null,
  'no-origin': null,
  'other-server': { errorType: 'other_server', message: OTHER_SERVER_MESSAGE },
  'git-not-started': { errorType: 'unknown', message: GIT_NOT_STARTED_MESSAGE },
  'no-answer': { errorType: 'unknown', message: ORIGIN_NOT_ANSWERED_MESSAGE },
} as const satisfies Record<OriginVerdict, { errorType: string; message: string } | null>
export type OriginRefusal = NonNullable<(typeof REFUSALS)[OriginVerdict]>
export const originRefusal = (verdict: OriginVerdict): OriginRefusal | null => REFUSALS[verdict]

/**
 * Where origin points, from the addresses git itself would use (`git remote get-url --all origin`
 * and `--push`: every config file and include, `insteadOf` / `pushInsteadOf` applied; run without
 * the token, services/app-git.ts): `on-server` when every one is on `server` (an old ssh address of
 * the server's host too: sync moves it to https before anything else; a local path or file URL, which
 * no credentials reach); `other-server` when one is not; `no-answer` when git named none;
 * `no-origin` when git reported no repository or no origin (first setup, a clone, `ls-remote` by
 * an address that came from this server).
 */
export function originVerdict(urls: readonly string[] | 'no-origin', server: string): OriginVerdict {
  if (urls === 'no-origin') return 'no-origin'
  if (urls.length === 0) return 'no-answer'
  // A local path or file URL is no server at all (the sync harness, a server on this machine): no credentials go there.
  return urls.every(url => explicitRemoteAllowed(url, server) || sshOnServer(url, server)) ? 'on-server' : 'other-server'
}
