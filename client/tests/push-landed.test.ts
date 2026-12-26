import { test } from 'node:test'
import assert from 'node:assert/strict'
import { overtakenByTeammate } from '../electron/sync/push-landed'

const HAVE = 'a'.repeat(40), EXPECTED = 'b'.repeat(40)
const line = (why: string) => new Error(`To https://example.invalid/r.git\n!\trefs/heads/main:refs/heads/main\t${why}\nDone\nerror: failed to push some refs`)

test('a push is said to be overtaken only by git\'s own words for it (a run is made again on this answer alone)', () => {
  assert.equal(overtakenByTeammate(line('[rejected] (fetch first)')), true)
  assert.equal(overtakenByTeammate(line('[rejected] (non-fast-forward)')), true)
  assert.equal(overtakenByTeammate(new Error(`remote: error: cannot lock ref 'refs/heads/main': is at ${HAVE} but expected ${EXPECTED}        \n!\trefs/heads/main:refs/heads/main\t[remote rejected] (failed to update ref)`)), true)
})

test('anything else is not: a refusal by a check, a lock only held, a lost connection, the words inside a file name', () => {
  for (const error of [
    line('[remote rejected] (pre-receive hook declined)'),
    line('[remote rejected] (failed to update ref)'),
    line('[rejected] (stale info)'),
    new Error("remote: error: cannot lock ref 'refs/heads/main': Unable to create '/r.git/refs/heads/main.lock': File exists."),
    new Error(`remote: error: cannot lock ref 'refs/heads/other': is at ${HAVE} but expected ${EXPECTED}`),
    new Error('remote:   - [rejected] (fetch first).md\n!\trefs/heads/main:refs/heads/main\t[remote rejected] (pre-receive hook declined)'),
    new Error('fatal: unable to access: Could not resolve host'),
    new Error('fatal: the remote end hung up unexpectedly'),
  ]) assert.equal(overtakenByTeammate(error), false, error.message)
})
