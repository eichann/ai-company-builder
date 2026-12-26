// A Skill's script written with Windows line endings does not run on a Mac: it is shared with LF, whoever wrote it.
// Nothing else changes its endings, and what the company already has is not turned into a change by anyone's sync.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { World, type SyncOutcome } from '../sync-harness/world'

const ok = (outcome: SyncOutcome) => { assert.equal(outcome.result.success, true, JSON.stringify(outcome.result)) }
const AT = '営業部/.claude/skills/hello/scripts'
const CODEX = '.agents/skills/hello/scripts'

test('a Skill\'s new .sh and .py reach the company and the others with LF; every other file as it was written', async t => {
  const world = World.create(t, { members: [{ name: 'a', role: 'owner' }, { name: 'b' }], departments: ['営業部'], seed: { '営業部/x.md': 'x\n' } })
  const a = world.member('a'), b = world.member('b')
  a.write(`${AT}/run.sh`, '#!/bin/sh\r\necho a\r\n').write(`${AT}/calc.py`, 'print(1)\r\n')
    .write(`${CODEX}/run.sh`, 'echo c\r\n').write(`${CODEX}/calc.py`, 'print(2)\r\n')
    .write(`${AT}/windows.bat`, 'echo a\r\n').write('営業部/run.sh', 'echo b\r\n').write('営業部/memo.txt', 'memo\r\n')
  ok(await a.sync())
  ok(await b.sync())
  assert.deepEqual([b.read(`${AT}/run.sh`).toString(), b.read(`${AT}/calc.py`).toString()], ['#!/bin/sh\necho a\n', 'print(1)\n'])
  assert.deepEqual([b.read(`${CODEX}/run.sh`).toString(), b.read(`${CODEX}/calc.py`).toString()], ['echo c\n', 'print(2)\n'])
  assert.deepEqual([b.read(`${AT}/windows.bat`).toString(), b.read('営業部/run.sh').toString(), b.read('営業部/memo.txt').toString()], ['echo a\r\n', 'echo b\r\n', 'memo\r\n'])

  // Written once more in the same way: nothing changed, nothing is sent.
  const before = world.git(world.bare, ['rev-parse', 'main'])
  a.write(`${AT}/run.sh`, '#!/bin/sh\r\necho a\r\n')
  ok(await a.sync())
  assert.equal(world.git(world.bare, ['rev-parse', 'main']), before)
})

test('a script the company already has with Windows line endings: a member who may not edit Skills never sends it as a change', async t => {
  const world = World.create(t, { members: [{ name: 'a' }], departments: ['営業部'], seed: { '営業部/x.md': 'x\n', [`${AT}/old.sh`]: 'echo a\r\n' } })
  const a = world.member('a')
  a.write(`${AT}/old.sh`, 'echo a\r\n').write('営業部/x.md', 'y\n')
  const outcome = await a.sync()
  ok(outcome)
  assert.equal((outcome.result as { restoredProtectedFiles?: string[] }).restoredProtectedFiles, undefined, 'never refused for a file they did not change')
  assert.equal(world.git(a.dir, ['status', '--porcelain']), '')
  assert.equal(world.git(world.bare, ['cat-file', 'blob', `main:${AT}/old.sh`]), 'echo a\r\n')
  assert.equal(world.git(world.bare, ['cat-file', 'blob', 'main:営業部/x.md']), 'y\n')
})

test('a member whose own git refuses to change line endings (core.safecrlf) still syncs, and their file stays as they wrote it', async t => {
  const world = World.create(t, { members: [{ name: 'a', role: 'owner' }], departments: ['営業部'], seed: { '営業部/x.md': 'x\n' } })
  const a = world.member('a')
  world.appendGlobalConfig('[core]\n\tsafecrlf = true')
  a.write(`${AT}/run.sh`, 'echo a\r\n').write('営業部/memo.txt', 'memo\r\n')
  ok(await a.sync())
  assert.equal(world.git(world.bare, ['cat-file', 'blob', `main:${AT}/run.sh`]), 'echo a\n')
  assert.equal(world.git(world.bare, ['cat-file', 'blob', 'main:営業部/memo.txt']), 'memo\r\n')
  assert.equal(a.read(`${AT}/run.sh`).toString(), 'echo a\r\n')
})
