// What sync prints (#1278, the app's half; the tagged `log.warn('Git sync: …')` lines): real sync failures are
// driven with a private folder's name, a token and file contents planted in what failed, through the log the app
// injects (features/sync/wire.ts), and the lines that reached stdout / stderr are checked to carry none of them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { SimpleGit } from 'simple-git'
import { safeLog } from '../electron/app-log'
import { placePrivateFolders } from '../electron/sync/private-sync'
import { receiveIntoRepo } from '../electron/sync/receive'
import { pushLandedDespiteError } from '../electron/sync/push-landed'
import type { SyncDeps } from '../electron/sync/types'

const TOKEN = 'better-auth.session_token=planted-session-token-7f3a'
const CONTENTS = '給与テーブル: 田中 1,200万円'
const PRIVATE_FOLDER = '人事_非公開_評価'
const PLANTED = [TOKEN, 'planted-session-token', CONTENTS, PRIVATE_FOLDER]

/** The log sync is given in the app (features/sync/wire.ts). */
const SYNC_LOG = safeLog

async function printed(run: () => Promise<unknown> | unknown): Promise<string> {
  const lines: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
  const saved = methods.map(m => console[m])
  for (const m of methods) console[m] = (...args: unknown[]) => { lines.push(args.map(a => (typeof a === 'string' ? a : String(a))).join(' ')) }
  try { await run() } finally { methods.forEach((m, i) => { console[m] = saved[i] }) }
  return lines.join('\n')
}

function assertNothingPlanted(text: string) {
  for (const p of PLANTED) assert.ok(!text.includes(p), `the log carries planted text "${p}":\n${text}`)
}

function plantedError(dir: string): Error {
  const error = new Error(`fatal: could not create work tree dir '${dir}' (${TOKEN}) ${CONTENTS}`)
  Object.assign(error, { code: 'ECLONE', stderr: CONTENTS })
  return error
}

function scope(folder: string) {
  return { scopeId: 's1', path: folder, cloneUrl: 'https://acb.example/api/git-http/c1/scopes/s1.git', clonePath: '/api/git-http/c1/scopes/s1.git', canWrite: true }
}

function deps(over: Partial<SyncDeps>): SyncDeps {
  return { log: SYNC_LOG, now: () => new Date('2026-12-19T00:00:00Z'), ...over } as SyncDeps
}

test('placing a private folder whose path has a link logs no private folder name', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-sync-log-'))
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-sync-log-out-'))
  try {
    fs.symlinkSync(outside, path.join(repo, '人事'))
    const git = { raw: async () => 'https://acb.example/git/c1.git' } as unknown as SimpleGit
    const text = await printed(() => placePrivateFolders(deps({ createGit: () => git }), repo, [scope(`人事/${PRIVATE_FOLDER}`)]))
    assert.match(text, /Git sync: Not placing a private folder: a folder on its path is a link or a file/)
    assertNothingPlanted(text)
    assert.ok(!text.includes('人事'), text)
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  }
})

test('a failed private folder download logs the error\'s kind, never the folder, its path or git\'s words', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-sync-log-'))
  try {
    const git = {
      raw: async (args: string[]) => {
        if (args[0] === 'config') return 'https://acb.example/api/git-http/c1.git'
        if (args[0] === 'clone') throw plantedError(path.join(repo, PRIVATE_FOLDER))
        return ''
      },
    } as unknown as SimpleGit
    const text = await printed(() => placePrivateFolders(deps({ createGit: () => git }), repo, [scope(PRIVATE_FOLDER)]))
    assert.match(text, /Git sync: Could not place a private folder/)
    assert.match(text, /ECLONE/)
    assertNothingPlanted(text)
    assert.ok(!text.includes(repo), `the log carries the company folder's path:\n${text}`)
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
})

test('a failed automatic receive and a push that landed despite an error log the error\'s kind only', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-sync-log-'))
  try {
    // An error whose code is token-shaped ASCII (a code is printed only when it looks like ENOENT).
    const failing = { fetch: async () => { throw Object.assign(new Error(TOKEN), { code: 'planted-session-token-7f3a' }) } } as unknown as SimpleGit
    const landed = { fetch: async () => '', raw: async () => '0\n' } as unknown as SimpleGit
    const text = await printed(async () => {
      await receiveIntoRepo(failing, repo, SYNC_LOG)
      await pushLandedDespiteError(landed, SYNC_LOG, plantedError(path.join(repo, PRIVATE_FOLDER)))
    })
    assert.match(text, /Auto receive: fetch failed \(may be offline\) error=Error$/m)
    assert.match(text, /treating it as pushed error=Error,code=ECLONE/)
    assertNothingPlanted(text)
    assert.ok(!text.includes(repo), text)
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
