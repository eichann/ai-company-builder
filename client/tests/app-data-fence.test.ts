/**
 * The app's data folder, closed to every AI turn that runs tools (owner decision 2026-12-23: 「囲わない」 companies too;
 * agents/app-data-fence.ts, shared/agents/sandbox-policy.ts `appDataFenceProfile`, agents/process.ts `fence`).
 * What is protected:
 * - inside the fence a child and everything it starts cannot read, list or write the folder — a file made there later, a
 *   link into it from outside —, and reads everything else as before (real macOS Seatbelt);
 * - the profile names exactly the folders, quoted, and is never made for a folder it cannot name;
 * - a turn is fenced unless it cannot be (the company's sandbox runs it, a setting may turn Claude Code's own on, the
 *   check failed or has not answered, not a Mac) — and then it runs as before and says why, never claiming protection.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { appDataFenceProfile } from '../shared/agents/sandbox-policy'
import { claudeTurnSettingsFiles, createAppDataFence, probeFence } from '../electron/agents/app-data-fence'
import { spawnAgentProcess } from '../electron/agents/process'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const mac = process.platform === 'darwin'

test('the profile closes exactly the named folders, quoted; a folder it cannot name gives no profile', () => {
  assert.equal(appDataFenceProfile(['/Users/a/Library/Application Support/ACB/']),
    '(version 1)(allow default)(deny file-read* file-write* (subpath "/Users/a/Library/Application Support/ACB"))')
  assert.equal(appDataFenceProfile(['/x/a"b\\c']), '(version 1)(allow default)(deny file-read* file-write* (subpath "/x/a\\"b\\\\c"))')
  for (const bad of [[], ['relative/dir'], ['/'], ['/a\nb'], ['/ok', 'no']]) assert.equal(appDataFenceProfile(bad), null, JSON.stringify(bad))
})

function run(command: string, args: string[], fence?: string): Promise<{ code: number | null; out: string }> {
  return new Promise(resolve => {
    const child = spawnAgentProcess({ command, args, quiet: true, env: { PATH: '/usr/bin:/bin' }, ...(fence ? { fence } : {}) })
    let out = ''
    child.stdout?.on('data', (d: Buffer) => { out += d.toString() })
    child.on('close', code => resolve({ code, out }))
  })
}

test('inside the fence nothing the AI starts reads, lists or writes the app\'s folder; everything else as before', { skip: !mac }, async () => {
  const root = fs.realpathSync(makeTempDir('acb-fence-'))
  try {
    const data = path.join(root, 'userData')
    const other = path.join(root, 'company')
    fs.mkdirSync(path.join(data, 'Partitions'), { recursive: true })
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(data, 'Partitions', 'Cookies'), 'login')
    fs.writeFileSync(path.join(other, 'note.md'), 'company file')
    fs.symlinkSync(path.join(data, 'Partitions', 'Cookies'), path.join(other, 'alias'))
    const fence = appDataFenceProfile([data])!
    // Without the fence (today's 「囲わない」): readable — the control that makes the checks below mean something.
    assert.equal((await run('/bin/cat', [path.join(data, 'Partitions', 'Cookies')])).out, 'login')
    // With it: the company file as before; the app's folder in no way.
    assert.equal((await run('/bin/cat', [path.join(other, 'note.md')], fence)).out, 'company file')
    assert.notEqual((await run('/bin/cat', [path.join(data, 'Partitions', 'Cookies')], fence)).code, 0)
    assert.notEqual((await run('/bin/ls', [data], fence)).code, 0)
    assert.notEqual((await run('/bin/cat', [path.join(other, 'alias')], fence)).code, 0, 'a link into it')
    assert.notEqual((await run('/bin/sh', ['-c', `/bin/sh -c 'cat "$1"' _ "$0"`, path.join(data, 'Partitions', 'Cookies')], fence)).code, 0, 'a child\'s child')
    assert.notEqual((await run('/bin/sh', ['-c', 'echo x > "$0"', path.join(data, 'new.txt')], fence)).code, 0, 'no write')
    assert.equal(fs.existsSync(path.join(data, 'new.txt')), false)
    fs.writeFileSync(path.join(data, 'later.json'), 'made after the fence was named')
    assert.notEqual((await run('/bin/cat', [path.join(data, 'later.json')], fence)).code, 0, 'a file made later')
    // The check at start: true for this profile; false for one that closes nothing.
    assert.equal(await probeFence(fence, [data]), true)
    assert.equal(await probeFence('(version 1)(allow default)', [data]), false)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

function fence(opts: { platform?: string; probe?: boolean; managed?: boolean; files?: Record<string, string> } = {}) {
  return createAppDataFence({
    dirs: () => ['/Users/m/Library/Application Support/ACB'],
    platform: opts.platform ?? 'darwin', home: '/Users/m',
    probe: async () => opts.probe ?? true,
    managedSandboxPresent: () => opts.managed ?? false,
    readFile: file => opts.files?.[file] ?? null,
  })
}
const turn = { cwd: '/Users/m/Documents/AI Company Builder/acme/営業', env: {}, companySandbox: false, readsSettings: true }

test('every turn with tools is fenced unless it cannot be: then it runs as before and says why', async () => {
  const f = fence()
  assert.deepEqual(f.forTurn(turn), { skip: 'not-ready' }, 'before the check answered')
  await f.start()
  assert.ok('profile' in f.forTurn(turn))
  // The company's own sandbox runs this turn: a sandbox inside it would not start (and it already closes the folder).
  assert.deepEqual(f.forTurn({ ...turn, companySandbox: true }), { skip: 'company-sandbox' })
  const failed = fence({ probe: false }); await failed.start()
  assert.deepEqual(failed.forTurn(turn), { skip: 'unavailable' })
  const windows = fence({ platform: 'win32' }); await windows.start()
  assert.deepEqual(windows.forTurn(turn), { skip: 'not-mac' })
  const managed = fence({ managed: true }); await managed.start()
  assert.deepEqual(managed.forTurn(turn), { skip: 'own-sandbox-setting' })
})

test('a settings file the turn reads that may turn Claude Code\'s own sandbox on (member, company folder, any folder up): not fenced', async () => {
  for (const file of ['/Users/m/.claude/settings.json', '/Users/m/Documents/AI Company Builder/acme/.claude/settings.json', '/Users/m/Documents/AI Company Builder/acme/営業/.claude/settings.local.json']) {
    const f = fence({ files: { [file]: '{"sandbox":{"enabled":true}}' } }); await f.start()
    assert.deepEqual(f.forTurn(turn), { skip: 'own-sandbox-setting' }, file)
    // An unattended step reads none of them: fenced.
    assert.ok('profile' in f.forTurn({ ...turn, readsSettings: false }), file)
  }
  const moved = fence({ files: { '/elsewhere/claude/settings.json': '{"sandbox":{}}' } }); await moved.start()
  assert.deepEqual(moved.forTurn({ ...turn, env: { CLAUDE_CONFIG_DIR: '/elsewhere/claude' } }), { skip: 'own-sandbox-setting' })
  const other = fence({ files: { '/Users/m/.claude/settings.json': '{"permissions":{"deny":[]}}' } }); await other.start()
  assert.ok('profile' in other.forTurn(turn))
  assert.ok(claudeTurnSettingsFiles(turn, '/Users/m').includes('/.claude/settings.json'), 'up to the root')
})

test('the pinned Skill copies an unattended step reads live outside the app\'s folder (the fence would close them)', () => {
  const main = fs.readFileSync(path.join(import.meta.dirname, '..', 'electron', 'main.ts'), 'utf8')
  const line = main.split('\n').find(l => l.includes('copiesRoot:'))
  assert.ok(line && !line.includes('userDataDir(),') && line.includes('os.tmpdir()'), line)
})
