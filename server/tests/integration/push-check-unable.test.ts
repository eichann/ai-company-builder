/**
 * A push git cannot read is refused as not checked, by the checks of keys, of file names and of folders of outside
 * repositories too (lib/push-check/check.ts "Every rule fails closed") — and one it can read, of any shape, passes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { runPushCheck } from '../../src/lib/push-check/check'
import { utf8Bytes } from '../../src/lib/push-check/rules'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const ZERO = '0'.repeat(40)
const UNKNOWN = 'e'.repeat(40)
const UNABLE = `${utf8Bytes('（変更内容を確認できませんでした: refs/heads/main）')}\n`
const ACCEPTED = { rejected: false, findings: { secrets: '', winpaths: '', gitlinks: '' } }
const before = { PATH: process.env.PATH, GIT_DIR: process.env.GIT_DIR }
/** `repo`: the member's. `server`: the bare one, with refs of its own; it finds the member's objects, as those of a push under way. */
let dir: string, repo: string, server: string, first: string, second: string, third: string

const at = (gitDir: string, args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_DIR: gitDir, FAIL_ON: '' } }).toString().trim()
const git = (...args: string[]) => at(join(repo, '.git'), args)
const commit = (...files: string[]) => {
  for (const f of files) writeFileSync(join(repo, f), `${f}\n`)
  git('add', '-A')
  git('commit', '-q', '--no-verify', '--allow-empty', '-m', 'c')
  return git('rev-parse', 'HEAD')
}

beforeAll(() => {
  dir = makeTempDir('acb-push-unable-')
  repo = join(dir, 'repo')
  mkdirSync(repo)
  // A git that fails when its arguments hold FAIL_ON, first in the PATH.
  const real = execFileSync('which', ['git']).toString().trim()
  mkdirSync(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'git'), `#!/bin/sh\n[ -n "$FAIL_ON" ] && case " $* " in *"$FAIL_ON"*) exit 1;; esac\nexec "${real}" "$@"\n`)
  chmodSync(join(dir, 'bin', 'git'), 0o755)
  process.env.PATH = `${join(dir, 'bin')}:${before.PATH}`
  delete process.env.GIT_DIR
  server = join(dir, 'server.git')
  for (const args of [['-b', 'work', repo], ['--bare', '-b', 'main', server]]) execFileSync('git', ['init', '-q', ...args], { stdio: 'pipe' })
  writeFileSync(join(server, 'objects', 'info', 'alternates'), `${join(repo, '.git', 'objects')}\n`)
  process.env.GIT_DIR = server
  git('config', 'user.name', 't')
  git('config', 'user.email', 't@example.com')
  first = commit('a.md')
  second = commit('b.md')
  third = commit('c.md')
})
// The server has the first commit; the rest is new to it.
beforeEach(() => { delete process.env.FAIL_ON; git('checkout', '-q', '--detach', third); refs(first) })
afterAll(() => {
  delete process.env.FAIL_ON
  for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  rmSync(dir, { recursive: true, force: true })
})

/** The server's main is at `sha` (null: it has no ref at all). */
const refs = (sha: string | null) => { at(server, sha === null ? ['update-ref', '-d', 'refs/heads/main'] : ['update-ref', 'refs/heads/main', sha]) }
const check = (oldSha: string, newSha: string) =>
  runPushCheck(Buffer.from(`${oldSha} ${newSha} refs/heads/main\n`), { pusherRole: 'owner', writeGate: { kind: 'allow-all' }, contentCheckAvailable: true })

describe('what git cannot list', () => {
  it('the pushed tree', async () => {
    expect(await check(first, UNKNOWN)).toMatchObject({ rejected: true, findings: { secrets: `  - ${UNABLE}`, winpaths: UNABLE, gitlinks: UNABLE } })
  })

  it('the changes since what is there', async () => {
    expect(await check(UNKNOWN, third)).toMatchObject({ rejected: true, findings: { secrets: `  - ${UNABLE}`, winpaths: UNABLE, gitlinks: UNABLE } })
  })
})

describe('each step of the check of keys', () => {
  it.each([
    ['a new branch: the files of its last commit', ZERO, 'diff-tree --no-commit-id --name-only -r -z --diff-filter=d'],
    ['a new branch: what those files hold', ZERO, ' diff --no-color'],
    ['a new branch: the commits new to the server', ZERO, '--not --all'],
    ['a new branch: what each commit changed', ZERO, ' -M -p '],
    ['a branch there already: what changed', '', ' diff --no-color'],
    ['a branch there already: the commits new to the server', '', '--not --all'],
    ['a branch there already: what each commit changed', '', ' -M -p '],
  ])('%s', async (_what, oldSha, failing) => {
    process.env.FAIL_ON = failing
    expect(await check(oldSha || first, third)).toMatchObject({ rejected: true, findings: { secrets: `  - ${UNABLE}` } })
  })

  it('a key found before the step that failed is named too', async () => {
    writeFileSync(join(repo, 'key.md'), `${['AKIA', 'ABCDEFGHIJKLMNOP'].join('')}\n`)
    const withKey = commit('d.md')
    process.env.FAIL_ON = ' -M -p '
    expect((await check(first, withKey)).findings.secrets).toBe(`  - key.md (AWS Access Key ID)\n  - ${UNABLE}`)
  })
})

describe('a push git can read passes', () => {
  it('a branch there already, by one commit and by several', async () => {
    expect(await check(first, second)).toMatchObject(ACCEPTED)
    expect(await check(first, third)).toMatchObject(ACCEPTED)
    // Not told its parents, every commit is read.
    process.env.FAIL_ON = '--parents'
    expect(await check(first, second)).toMatchObject(ACCEPTED)
  })

  it('a new branch, one with nothing new, and the first push of all', async () => {
    expect(await check(ZERO, third)).toMatchObject(ACCEPTED)
    expect(await check(ZERO, first)).toMatchObject(ACCEPTED)
    refs(null)
    expect(await check(ZERO, first)).toMatchObject(ACCEPTED)
    expect(await check(ZERO, third)).toMatchObject(ACCEPTED)
  })

  it('a commit that changes nothing, a merge, a root of its own, and a branch taken away', async () => {
    const empty = commit()
    git('checkout', '-q', '--detach', first)
    commit('side.md')
    git('merge', '-q', '--no-edit', third)
    const merge = git('rev-parse', 'HEAD')
    const root = git('commit-tree', git('rev-parse', `${third}^{tree}`), '-m', 'root')
    for (const sha of [empty, merge, root]) for (const old of [first, ZERO]) expect(await check(old, sha), `${old} ${sha}`).toMatchObject(ACCEPTED)
    expect(await check(third, first), 'back to an earlier one').toMatchObject(ACCEPTED)
    expect(await check(first, ZERO)).toMatchObject(ACCEPTED)
  })

  it('a great many files with long names, more than one command line holds', async () => {
    const many = commit(...Array.from({ length: 6000 }, (_, i) => `${'長い名前'.repeat(15)}${i}.md`))
    expect(await check(first, many)).toMatchObject(ACCEPTED)
    expect(await check(ZERO, many)).toMatchObject(ACCEPTED)
  }, 60_000)
})
