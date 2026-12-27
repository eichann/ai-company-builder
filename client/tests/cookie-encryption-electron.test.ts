/**
 * Cookies on disk are encrypted (agent-browser.md "Keeping a login on disk": the backstage guard for what runs outside
 * the company sandbox, e.g. the member's own MCP servers). What is protected:
 * - the shipped build flips Electron's `EnableCookieEncryption` fuse, so a kept login's cookie file holds no cookie
 *   value in plain text (and turns off running as Node and `--inspect`: the test's first case);
 * - the upgrade: a store an earlier, unencrypted build wrote is still read by the encrypting build (encrypted on its
 *   next write), so nobody loses a cookie the day this build arrives.
 * The real check copies this checkout's Electron, flips the fuse with the same `@electron/fuses` electron-builder uses,
 * and runs a small harness against one `persist:` partition (macOS; Chromium's mock keychain, so no Keychain item).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronEnv } from './electron-env'
import { electronPath, skip } from './real-electron'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)

test('the shipped build encrypts cookies on disk and cannot be started as plain Node or with a debugger, and flips no other fuse', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(clientDir, 'package.json'), 'utf8')) as { build: { electronFuses?: unknown } }
  // Audit 2026-12-05 中17: ELECTRON_RUN_AS_NODE and `--inspect` would let anything that can start the signed app run
  // its own code under the app's identity (its Keychain items, its sign-in). NODE_OPTIONS stays: its fuse also drops
  // NODE_EXTRA_CA_CERTS, which a company behind a TLS-inspecting proxy needs (deployment.md "Electron fuses").
  assert.deepEqual(pkg.build.electronFuses, {
    enableCookieEncryption: true,
    runAsNode: false,
    enableNodeCliInspectArguments: false,
  })
})

function run(electron: string, dir: string, set: string | null): Promise<{ read: string | null }> {
  fs.rmSync(path.join(dir, 'result.json'), { force: true })
  return new Promise<{ read: string | null }>((resolve, reject) => {
    // Started outside the client folder (a copied Electron started there loads the client's own package instead), with
    // tsx's loader by its full path.
    const tsx = pathToFileURL(require.resolve('tsx')).href
    const child = spawn(electron, [path.join(clientDir, 'tests/cookie-encryption-harness/main.ts')], {
      cwd: dir,
      env: electronEnv({ NODE_OPTIONS: `--import ${tsx}`, COOKIE_TEST_DIR: dir, COOKIE_TEST_SET: set ?? '' }),
      stdio: 'ignore',
    })
    stopWithTempDirs(child)
    // On a timeout the child is killed and its end awaited before failing, so the folder it writes in can be
    // removed after it (`shared/testing/temp-dirs.ts`).
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 60_000)
    child.on('close', () => {
      clearTimeout(timer)
      if (timedOut) { reject(new Error('the harness did not finish')); return }
      const file = path.join(dir, 'result.json')
      if (!fs.existsSync(file)) { reject(new Error('no result')); return }
      const result = JSON.parse(fs.readFileSync(file, 'utf8')) as { read: string | null; error?: string }
      if (result.error) reject(new Error(result.error)); else resolve(result)
    })
  })
}

function cookieRow(dir: string): { file: string; value: string; encrypted: string } {
  const find = (p: string): string | null => {
    for (const name of fs.readdirSync(p)) {
      const full = path.join(p, name)
      if (fs.lstatSync(full).isDirectory()) { const hit = find(full); if (hit) return hit } else if (name === 'Cookies') return full
    }
    return null
  }
  const file = find(path.join(dir, 'userData', 'Partitions', 'acb-browser-keep-test'))
  assert.ok(file, 'the partition\'s cookie store is on disk')
  const sql = "select value, hex(encrypted_value) from cookies where name = 'sid'"
  // GitHub's Windows has no sqlite3 program; its Python reads the same file.
  const out = (process.platform === 'win32'
    ? execFileSync('python', ['-I', '-c', "import sqlite3, sys; db = sqlite3.connect(sys.argv[1]); print('|'.join(db.execute(sys.argv[2]).fetchone())); db.close()", file, sql], { encoding: 'utf8' })
    : execFileSync('sqlite3', ['-readonly', '-separator', '|', file, sql], { encoding: 'utf8' })).trim()
  const [value, encrypted] = out.split('|')
  return { file, value: value ?? '', encrypted: encrypted ?? '' }
}

/** A copy of this checkout's Electron, to flip its fuse as electron-builder does (on a Mac an APFS clone: cheap). */
function copyOf(plain: string, work: string): string {
  if (process.platform !== 'darwin') {
    fs.cpSync(path.dirname(plain), path.join(work, 'electron'), { recursive: true })
    return path.join(work, 'electron', path.basename(plain))
  }
  const app = path.join(work, 'Electron.app')
  execFileSync('cp', ['-cR', plain.replace(/\/Contents\/MacOS\/Electron$/, ''), app])
  return path.join(app, 'Contents', 'MacOS', 'Electron')
}

test('with the fuse a cookie is stored encrypted; a store an unencrypted build wrote is still read', { skip: process.platform === 'linux' ? 'macOS and Windows' : skip }, async () => {
  const work = makeTempDir('acb-cookie-enc-')
  try {
    const plain = electronPath()
    const flipped = copyOf(plain, work)
    const electronBuilder = createRequire(require.resolve('electron-builder'))
    const fuses = createRequire(electronBuilder.resolve('app-builder-lib'))('@electron/fuses') as typeof import('@electron/fuses')
    await fuses.flipFuses(flipped, { version: fuses.FuseVersion.V1, resetAdHocDarwinSignature: true, [fuses.FuseV1Options.EnableCookieEncryption]: true })

    const dir = path.join(work, 'run')
    fs.mkdirSync(dir)
    // An earlier build without the fuse: plain text on disk.
    await run(plain, dir, 'plain-before')
    assert.equal(cookieRow(dir).value, 'plain-before', 'without the fuse the value is plain text (what an older build left)')
    // The encrypting build reads it, then writes encrypted.
    assert.equal((await run(flipped, dir, 'kept-secret')).read, 'plain-before', 'the upgrade keeps the cookie')
    const row = cookieRow(dir)
    assert.equal(row.value, '', 'no plain value')
    assert.match(row.encrypted, /^763130/, 'encrypted (v10)')
    assert.ok(!fs.readFileSync(row.file).includes('kept-secret'), 'the value is nowhere in the file')
    assert.equal((await run(flipped, dir, null)).read, 'kept-secret', 'and read back after a restart')
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
})
