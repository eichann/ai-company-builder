/**
 * A push git cannot read is refused as not checked, never as something found in it: the [HOOK_ERROR] line, on which the
 * apps send the same work again at the next sync (lib/push-check/check.ts "Every rule fails closed"). One it can read, of
 * any shape, passes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { runPushCheck, type PushCheckContext } from '../../src/lib/push-check/check'
import { emptyFindings } from '../../src/lib/push-check/report'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const ZERO = '0'.repeat(40)
const UNKNOWN = 'e'.repeat(40)
const ACCEPTED = { rejected: false, findings: emptyFindings() }
const before = { PATH: process.env.PATH, GIT_DIR: process.env.GIT_DIR }
/** `repo`: the member's. `server`: the bare one, with refs of its own; it finds the member's objects, as those of a push under way. */
let dir: string, repo: string, server: string, first: string, second: string, third: string

const at = (gitDir: string, args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_DIR: gitDir, FAIL_ON: '' } }).toString().trim()
const git = (...args: string[]) => at(join(repo, '.git'), args)
const commit = (...files: string[]) => {
  for (const f of files) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), `${f}\n`) }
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
const OWNER: PushCheckContext = { pusherRole: 'owner', writeGate: { kind: 'allow-all' }, contentCheckAvailable: true }
const check = (oldSha: string, newSha: string, by: Partial<PushCheckContext> = {}) =>
  runPushCheck(Buffer.from(`${oldSha} ${newSha} refs/heads/main\n`), { ...OWNER, ...by })
const notChecked = async (...push: Parameters<typeof check>) => {
  const r = await check(...push)
  expect({ rejected: r.rejected, findings: r.findings }).toEqual({ rejected: true, findings: emptyFindings() })
  expect(r.output.toString()).toMatch(/^\[HOOK_ERROR\] サーバーで変更内容を確認できませんでした（.+）。時間をおいて再度同期してください\n$/)
}

describe('what git cannot list', () => {
  it('the pushed tree, or the changes since what is there', async () => {
    await notChecked(first, UNKNOWN)
    await notChecked(UNKNOWN, third)
  })
})

describe('each step of the check of keys', () => {
  it.each([
    ['a new branch: the files of its last commit', ZERO, 'diff-tree --no-commit-id --name-only -r -z --diff-filter=d'],
    ['a new branch: what those files hold', ZERO, ' diff --no-color'],
    ['a new branch: what each commit changed', ZERO, ' -M -p '],
    ['a branch there already: what changed', '', ' diff --no-color'],
    ['a branch there already: what each commit changed', '', ' -M -p '],
  ])('%s', async (_what, oldSha, failing) => {
    process.env.FAIL_ON = failing
    await notChecked(oldSha || first, third)
  })
})

describe('each other check', () => {
  const MEMBER = { pusherRole: 'member' }
  it.each<[string, string, Partial<PushCheckContext>, string[]]>([
    ['the commits new to the server', '--not --all', {}, []],
    ['file names: the whole tree', ' ls-tree ', {}, []],
    ['file names: the new ones', '--diff-filter=A ', {}, []],
    ['folders of outside repositories', 'core.quotePath=false diff-tree -r ', {}, []],
    ['personal files', '--no-renames --diff-filter=d ', {}, []],
    ['shared settings', '--no-renames --name-only ', MEMBER, []],
    ['folders the member may not change', '--no-renames --name-only ', { writeGate: { kind: 'deny-all' } }, []],
    ['skills that start by themselves: what changed', 'diff-tree -r --no-renames --no-abbrev -z ', MEMBER, ['.claude/skills/x/SKILL.md']],
    ['skills that start by themselves: what each commit changed', '-c --no-renames --no-abbrev ', MEMBER, ['.claude/skills/x/SKILL.md']],
    ['skills that start by themselves: what they hold', ' cat-file ', MEMBER, ['.claude/skills/x/SKILL.md']],
    ['definitions of records: which changed', '-- .acb/types', {}, ['.acb/types/a.md']],
    ['definitions of records: what they hold', ' cat-file ', {}, ['.acb/types/a.md']],
  ])('%s', async (_what, failing, by, files) => {
    const was = commit(...files)
    for (const f of files) writeFileSync(join(repo, f), 'changed\n')
    git('commit', '-qam', 'c', '--allow-empty')
    refs(was)
    // What the member may do anyway is not in question here.
    const may = { ...by, ...(by.pusherRole === 'member' ? { skillEditing: { everywhere: true, folders: [] } } : {}) }
    process.env.FAIL_ON = failing
    await notChecked(was, git('rev-parse', 'HEAD'), may)
  })
})

it('what was found is told, and only that', async () => {
  writeFileSync(join(repo, 'key.md'), `${['AKIA', 'ABCDEFGHIJKLMNOP'].join('')}\n`)
  const withKey = commit('d.md')
  for (const failing of [' -M -p ', ' ls-tree ']) {
    process.env.FAIL_ON = failing
    const r = await check(first, withKey)
    expect(r.findings, failing).toEqual({ ...emptyFindings(), secrets: '  - key.md (AWS Access Key ID)\n' })
    expect(r.output.toString()).not.toContain('HOOK_ERROR')
  }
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
