/**
 * A push whose tree or changes git cannot list is refused as not checked, by the checks of file names and of folders
 * inside other repositories too (lib/push-check/check.ts "Every rule fails closed").
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'
import { rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { runPushCheck } from '../../src/lib/push-check/check'
import { utf8Bytes } from '../../src/lib/push-check/rules'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const NONE = 'e'.repeat(40)
const UNABLE = `${utf8Bytes('（変更内容を確認できませんでした: refs/heads/main）')}\n`
let repo: string, head: string, gitDir: string | undefined

beforeAll(() => {
  repo = makeTempDir('acb-push-unable-')
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' }).toString().trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'a.md'), 'a\n')
  git('add', '-A')
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--no-verify', '-m', 'a')
  head = git('rev-parse', 'HEAD')
  gitDir = process.env.GIT_DIR
  process.env.GIT_DIR = join(repo, '.git')
})
afterAll(() => {
  if (gitDir === undefined) delete process.env.GIT_DIR
  else process.env.GIT_DIR = gitDir
  rmSync(repo, { recursive: true, force: true })
})

const check = (oldSha: string, newSha: string) =>
  runPushCheck(Buffer.from(`${oldSha} ${newSha} refs/heads/main\n`), { pusherRole: 'owner', writeGate: { kind: 'allow-all' }, contentCheckAvailable: true })

describe('what git cannot list', () => {
  it('nothing is refused of a push it can', async () => {
    expect(await check('0'.repeat(40), head)).toMatchObject({ rejected: false, findings: { winpaths: '', gitlinks: '' } })
  })

  it('the pushed tree', async () => {
    expect(await check(head, NONE)).toMatchObject({ rejected: true, findings: { winpaths: UNABLE, gitlinks: UNABLE } })
  })

  it('the changes since what is there', async () => {
    expect(await check(NONE, head)).toMatchObject({ rejected: true, findings: { winpaths: UNABLE, gitlinks: UNABLE } })
  })
})
