// Windows only: the computer's own list names a git that runs, and is whole. What the answers mean: tests/sync/interrupted.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { gitRunningIn } from '../electron/sync/live-git'

const skip = process.platform !== 'win32' && 'Windows only'

test('a git that goes on is unknown, and none is told once it is gone', { skip }, async () => {
  assert.equal(await gitRunningIn(process.cwd()), 'no', 'before')
  // It waits for its input: the longest a git goes on here.
  const git = spawn('git', ['hash-object', '--stdin'], { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true })
  await once(git, 'spawn')
  assert.equal(await gitRunningIn(process.cwd()), 'unknown', 'while it runs')
  const seen = gitRunningIn(process.cwd())
  await sleep(300)
  git.stdin.end()
  await once(git, 'exit')
  assert.equal(await seen, 'no', 'it ended while asked')
})
