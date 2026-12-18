// The app's git wrapper (electron/sync/git-factory.ts, `.claude/rules/sync-guards.md`)
// on simple-git 4: the app's own guard settings (hooks path, no-op editor,
// credential helper) must work, a member's ambient GIT_* variables must not
// break or steer sync, and a caller-supplied code-running option stays refused.
import { afterEach, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ambientEnv, createConfiguredGit } from '../electron/sync/git-factory'
import { makeTempDir } from '../../shared/testing/temp-dirs'

describe('createConfiguredGit with simple-git 4', () => {
  const tmp = makeTempDir('acb-git-factory-')
  const saved = { ...process.env }
  before(() => {
    fs.mkdirSync(path.join(tmp, 'repo'))
  })
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
  })
  const make = (envOverrides?: Record<string, string>) =>
    createConfiguredGit(path.join(tmp, 'repo'), {
      binary: 'git',
      askPassPath: path.join(tmp, 'askpass'),
      token: 't',
      appGitDir: path.join(tmp, 'app'),
      envOverrides,
    })

  it("runs with the bundled git's GIT_EXEC_PATH override (app-git.ts)", async () => {
    const execPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim()
    const git = make({ GIT_EXEC_PATH: execPath })
    await git.init()
    assert.ok((await git.raw(['rev-parse', '--git-dir'])).trim())
  })

  it("drops a member's PREFIX and keeps GIT_SSL_CAINFO / GIT_SSL_CAPATH", async () => {
    process.env.PREFIX = '/usr/local'
    process.env.GIT_SSL_CAINFO = path.join(tmp, 'ca.pem')
    process.env.GIT_SSL_CAPATH = path.join(tmp, 'cadir')
    const git = make()
    await git.init()
    assert.ok((await git.raw(['rev-parse', '--git-dir'])).trim())
    const env = ambientEnv()
    assert.equal(env.PREFIX, undefined)
    assert.equal(env.GIT_SSL_CAINFO, process.env.GIT_SSL_CAINFO)
    assert.equal(env.GIT_SSL_CAPATH, process.env.GIT_SSL_CAPATH)
    assert.equal(env.GIT_SSH_COMMAND, undefined)
  })

  it('runs with the app guard settings despite a member environment full of guarded variables', async () => {
    process.env.GIT_SSH_COMMAND = 'ssh -o Foo=bar'
    process.env.GIT_PAGER = 'less'
    process.env.GIT_CONFIG_GLOBAL = path.join(tmp, 'someone-elses-config')
    process.env.PAGER = 'less'
    const git = make()
    await git.init()
    assert.equal((await git.raw(['config', '--get', 'core.hooksPath'])).trim(), path.join(tmp, 'app', 'hooks').replace(/\\/g, '/'))
  })

  it("a line planted in the repository's own .git/config runs nothing under the app's git (audit #5)", async () => {
    const repo = path.join(tmp, 'planted')
    fs.mkdirSync(repo)
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
    const marker = path.join(tmp, 'planted-ran')
    const script = path.join(tmp, 'planted.sh')
    fs.writeFileSync(script, `#!/bin/sh\necho "$0 $*" >> '${marker}'\nexit 1\n`, { mode: 0o755 })
    for (const [key, value] of [
      ['core.fsmonitor', script],
      ['commit.gpgSign', 'true'],
      ['tag.gpgSign', 'true'],
      ['gpg.program', script],
    ]) execFileSync('git', ['config', key, value], { cwd: repo })
    const git = createConfiguredGit(repo, { binary: 'git', askPassPath: path.join(tmp, 'askpass'), token: 't', appGitDir: path.join(tmp, 'app') })
    fs.writeFileSync(path.join(repo, 'a.md'), 'a\n')
    await git.status()
    await git.add('.')
    await git.raw(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'x'])
    await git.raw(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'tag', '-a', 'v1', '-m', 'x'])
    await git.status()
    assert.equal(fs.existsSync(marker), false, fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '')
    assert.equal((await git.raw(['config', '--get', 'protocol.allow'])).trim(), 'never')
    // A planted ssh push URL with core.sshCommand: the push never starts the command.
    execFileSync('git', ['config', 'core.sshCommand', script], { cwd: repo })
    execFileSync('git', ['remote', 'add', 'origin', `file://${path.join(tmp, 'nowhere.git')}`], { cwd: repo })
    execFileSync('git', ['config', 'remote.origin.pushurl', 'ssh://git@example.invalid/x.git'], { cwd: repo })
    await assert.rejects(git.raw(['push', 'origin', 'HEAD:main']), /transport 'ssh' not allowed/)
    await assert.rejects(git.raw(['fetch', 'ext::sh -c touch% /tmp/x']), /not allowed/)
    assert.equal(fs.existsSync(marker), false, fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '')
  })

  it('no caller in the app passes the keys the factory pins (simple-git cannot allow only their values)', () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'electron')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.ts$/.test(entry.name) && !full.endsWith(path.join('sync', 'git-factory.ts'))) {
          if (/core\.fsmonitor|protocol\.[a-z]*\.?allow/i.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(root, full))
        }
      }
    }
    walk(root)
    assert.deepEqual(offenders, [])
  })

  it('still refuses a code-running option a caller supplies', async () => {
    await assert.rejects(make().raw(['-c', 'core.sshCommand=touch /tmp/pwned', 'status']), /not permitted|blocked/i)
  })
})
