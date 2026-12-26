// Line endings on a computer whose git changes them by itself (Git for Windows: `core.autocrlf=true`): a private folder
// arrives as the company has it, and a folder downloaded before the app said so goes on exactly as it was.
// The company folder's own first download: tests/ipc-git.test.ts.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { World, type SyncOutcome } from '../sync-harness/world'

const ASKS_FOR_CRLF = '[core]\n\tautocrlf = true\n'
const ok = (outcome: SyncOutcome) => { assert.equal(outcome.result.success, true, JSON.stringify(outcome.result)) }

test('a private folder downloaded now keeps its files\' line endings, and shares a member\'s own as written', async t => {
  const world = World.create(t, { members: [{ name: 'a' }], departments: ['人事'], seed: { '人事/x.md': 'x\n' } })
  const { bare } = world.createPrivateFolder('人事/評価', { viewers: ['a'], files: { 'run.sh': '#!/bin/sh\necho a\n', 'windows.txt': 'a\r\n' } })
  world.appendGlobalConfig(ASKS_FOR_CRLF)
  const a = world.member('a')
  ok(await a.sync())
  const read = (name: string) => fs.readFileSync(path.join(a.dir, '人事', '評価', name), 'utf8')
  assert.deepEqual([read('run.sh'), read('windows.txt')], ['#!/bin/sh\necho a\n', 'a\r\n'])

  a.write('人事/評価/mine.txt', 'b\r\n')
  ok(await a.sync())
  assert.equal(world.git(bare, ['cat-file', 'blob', 'main:mine.txt']), 'b\r\n')
})

test('a company folder downloaded in CRLF before: a sync shares only the real edit, and its files and settings stay', async t => {
  const world = World.create(t, { members: [{ name: 'a' }], departments: ['営業部'], seed: { '営業部/x.md': 'x\n', '営業部/y.md': '1\n2\n' } })
  world.appendGlobalConfig(ASKS_FOR_CRLF)
  const a = world.member('a')
  const at = (name: string) => path.join(a.dir, '営業部', name)
  // Downloaded again under those settings, as an older app did.
  for (const name of ['x.md', 'y.md']) fs.rmSync(at(name))
  world.git(a.dir, ['checkout', '--', '.'])
  assert.equal(fs.readFileSync(at('x.md'), 'utf8'), 'x\r\n', 'the starting point')

  fs.writeFileSync(at('y.md'), '1\r\nTWO\r\n')
  ok(await a.sync())
  assert.equal(world.git(world.bare, ['diff', '--numstat', 'main~1', 'main', '--', '営業部']).split('\n').filter(Boolean).length, 1)
  assert.equal(world.git(world.bare, ['cat-file', 'blob', 'main:営業部/y.md']), '1\nTWO\n')
  assert.equal(fs.readFileSync(at('x.md'), 'utf8'), 'x\r\n')
  assert.throws(() => world.git(a.dir, ['config', '--local', '--get', 'core.autocrlf']))
})
