/**
 * What a git printed is an answer only once its output has closed and it ended by itself (electron/sync/git-factory.ts):
 * otherwise the call fails, so "could not be read" never looks like "there is nothing". Played by small stand-ins.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createConfiguredGit, GIT_ANSWER_INCOMPLETE } from '../electron/sync/git-factory'
import { findLargeFiles } from '../electron/sync/large-files'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { writeFakeGit } from './fake-git'

const dir = makeTempDir('acb-git-answer-')

function git(name: string, source: string, silenceMs?: number) {
  return createConfiguredGit(dir, { binary: writeFakeGit(dir, name, source), askPassPath: path.join(dir, 'askpass'), token: '', appGitDir: path.join(dir, 'app'), silenceMs })
}
const list = (g: ReturnType<typeof git>) => g.raw(['ls-files', '-z'])

test('what git printed is used whole, also when it arrives long after git ended', async () => {
  assert.equal(await list(git('late-100', 'later(100, "all\\n")')), 'all\n')
  assert.equal(await list(git('late-400', 'later(400, "all\\n")')), 'all\n')
  assert.equal(await list(git('late-rest', 'print("some\\n"); later(400, "rest\\n")')), 'some\nrest\n')
})

test('a git ended from outside, or that crashed, has given no answer, whatever it printed', async () => {
  await assert.rejects(list(git('cut-empty', 'cutOff()')), { message: new RegExp(GIT_ANSWER_INCOMPLETE) })
  await assert.rejects(list(git('cut-part', 'print("some\\n"); cutOff("SIGTERM")')), { message: new RegExp(GIT_ANSWER_INCOMPLETE) })
})

test('an output left open with nothing said fails after the silence: no wait without an end, no cut list', async () => {
  const from = Date.now()
  await assert.rejects(list(git('left-open', 'print("some\\n"); later(30_000, "")', 3000))) // by either watch: simple-git's while git runs, the factory's after it
  assert.ok(Date.now() - from < 25_000)
})

test('git\'s own answers stay as they were: a quiet "no" is empty, an error keeps git\'s words', async () => {
  assert.equal(await list(git('quiet-no', 'process.exit(1)')), '')
  await assert.rejects(list(git('says-why', 'complain("fatal: not here\\n"); process.exit(128)')), /fatal: not here/)
})

test('the scan for large files: gone is left out, a size that cannot be read is named, a link never is', async t => {
  const repo = makeTempDir('acb-large-unread-')
  execFileSync('git', ['init', '-q'], { cwd: repo })
  for (const f of ['gone.md', 'shut/new.bin', 'big.bin']) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), 'x'.repeat(50)) }
  fs.symlinkSync('loop', path.join(repo, 'loop'))
  const closed = path.join(repo, 'own-repo', 'closed') // a repository of its own is walked by the scan, not by git
  execFileSync('git', ['add', '.'], { cwd: repo })
  fs.rmSync(path.join(repo, 'gone.md'))
  fs.mkdirSync(closed, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: path.dirname(closed) })
  // Played: a computer's rules do not stop everyone (root; on Windows a file's size can be told all the same).
  const refused = Object.assign(new Error('not allowed'), { code: 'EACCES' })
  const { stat, readdir } = fs.promises
  t.mock.method(fs.promises, 'stat', ((file: fs.PathLike, ...rest: []) => (file === path.join(repo, 'shut/new.bin') ? Promise.reject(refused) : stat(file, ...rest))) as typeof stat)
  t.mock.method(fs.promises, 'readdir', ((dir: fs.PathLike, ...rest: []) => (dir === closed ? Promise.reject(refused) : readdir(dir, ...rest))) as typeof readdir)
  const g = createConfiguredGit(repo, { binary: 'git', askPassPath: '', token: '', appGitDir: path.join(dir, 'app') })
  assert.deepEqual(await findLargeFiles(g, repo, { threshold: 10 }), { large: ['big.bin'], unread: ['own-repo/closed', 'shut/new.bin'], tracked: 4, untracked: 1 })
})
