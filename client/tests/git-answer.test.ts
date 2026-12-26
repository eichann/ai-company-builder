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

const posix = { skip: process.platform === 'win32' ? 'the stand-ins are shell scripts' : false }
const dir = makeTempDir('acb-git-answer-')

function git(name: string, script: string, silenceMs?: number) {
  const binary = path.join(dir, name)
  fs.writeFileSync(binary, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
  return createConfiguredGit(dir, { binary, askPassPath: path.join(dir, 'askpass'), token: '', appGitDir: path.join(dir, 'app'), silenceMs })
}
const list = (g: ReturnType<typeof git>) => g.raw(['ls-files', '-z'])

test('what git printed is used whole, also when it arrives long after git ended', posix, async () => {
  assert.equal(await list(git('late-100', '(sleep 0.1; echo all) & exit 0')), 'all\n')
  assert.equal(await list(git('late-400', '(sleep 0.4; echo all) & exit 0')), 'all\n')
  assert.equal(await list(git('late-rest', 'echo some; (sleep 0.4; echo rest) & exit 0')), 'some\nrest\n')
})

test('a git ended by a signal has given no answer, whatever it printed', posix, async () => {
  await assert.rejects(list(git('cut-empty', 'kill -KILL $$')), { message: new RegExp(GIT_ANSWER_INCOMPLETE) })
  await assert.rejects(list(git('cut-part', 'echo some; kill -TERM $$')), { message: new RegExp(GIT_ANSWER_INCOMPLETE) })
})

test('an output left open with nothing said fails after the silence: no wait without an end, no cut list', posix, async () => {
  const from = Date.now()
  await assert.rejects(list(git('left-open', 'echo some; sleep 30 & exit 0', 3000))) // by either watch: simple-git's while git runs, the factory's after it
  assert.ok(Date.now() - from < 25_000)
})

test('git\'s own answers stay as they were: a quiet "no" is empty, an error keeps git\'s words', posix, async () => {
  assert.equal(await list(git('quiet-no', 'exit 1')), '')
  await assert.rejects(list(git('says-why', 'echo "fatal: not here" >&2; exit 128')), /fatal: not here/)
})

test('the scan for large files: gone is left out, a size that cannot be read is named, a link never is', { skip: posix.skip || (process.getuid?.() === 0 ? 'root reads everything' : false) }, async t => {
  const repo = makeTempDir('acb-large-unread-')
  execFileSync('git', ['init', '-q'], { cwd: repo })
  for (const f of ['gone.md', 'shut/new.bin', 'big.bin']) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), 'x'.repeat(50)) }
  fs.symlinkSync('loop', path.join(repo, 'loop'))
  const closed = path.join(repo, 'own-repo', 'closed') // a repository of its own is walked by the scan, not by git
  execFileSync('git', ['add', '.'], { cwd: repo })
  fs.rmSync(path.join(repo, 'gone.md'))
  fs.mkdirSync(closed, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: path.dirname(closed) })
  fs.chmodSync(path.join(repo, 'shut'), 0o444) // named by git, not reachable
  fs.chmodSync(closed, 0o000)
  t.after(() => { for (const d of [path.join(repo, 'shut'), closed]) fs.chmodSync(d, 0o755) })
  const g = createConfiguredGit(repo, { binary: 'git', askPassPath: '', token: '', appGitDir: path.join(dir, 'app') })
  assert.deepEqual(await findLargeFiles(g, repo, { threshold: 10 }), { large: ['big.bin'], unread: ['own-repo/closed', 'shut/new.bin'], tracked: 4, untracked: 1 })
})
