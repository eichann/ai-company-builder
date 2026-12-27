// The server could not read what was sent (its git failed for a moment): nothing is wrong with the member's files, so
// they are told only that it did not arrive, their unsent versions stay as they are, and the next sync sends them.

import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { World } from '../sync-harness/world'
import { settleAndCheck } from '../sync-harness/invariants'
import { PUSH_FAILED_MESSAGE } from '../../shared/sync-notice-text'

/**
 * The server's git fails at commands holding `failing` until `mend()`; `failed()`: how often it did. Told to the checker
 * as it starts, not by a stand-in `git` on its PATH: Windows would not start a script by that name.
 */
function brokenServerGit(world: World, failing: string) {
  const dir = path.join(path.dirname(world.bare), 'server-git')
  const [log, broken, preload] = ['failed', 'broken', 'preload.cjs'].map(name => path.join(dir, name).replaceAll('\\', '/'))
  let mended = false
  fs.mkdirSync(dir)
  fs.writeFileSync(log, '')
  fs.writeFileSync(broken, '')
  fs.writeFileSync(preload, `
    const fs = require('fs'), processes = require('child_process'), { spawn } = processes
    processes.spawn = (command, args, options) => {
      if (command !== 'git' || !fs.existsSync(${JSON.stringify(broken)}) || !(' ' + args.join(' ') + ' ').includes(${JSON.stringify(failing)})) return spawn(command, args, options)
      fs.appendFileSync(${JSON.stringify(log)}, 'x')
      return spawn(process.execPath, ['-e', 'process.exit(1)'], options)
    }
    require('module').syncBuiltinESMExports()`)
  const hook = path.join(world.bare, 'hooks', 'pre-receive')
  const call = '"$acb_node" --import'
  const asInstalled = fs.readFileSync(hook, 'utf-8')
  assert.ok(asInstalled.includes(call), 'the hook starts the checker another way now')
  fs.writeFileSync(hook, asInstalled.replace(call, () => `"$acb_node" --require '${preload}' --import`))
  return {
    failed: () => fs.readFileSync(log, 'utf-8').length,
    mend: () => { if (!mended) fs.rmSync(broken); mended = true },
  }
}

describe('the server could not check what was sent', { concurrency: 4 }, () => {
  for (const [what, failing, unsent] of [
    ['one unsent version', ' diff --no-color', 1],
    ['two unsent versions', ' diff --no-color', 2],
    ['the names of the files', ' ls-tree -r --name-only ', 2],
  ] as const) {
    test(`${what}: told that it did not arrive, kept as it is however often it fails, sent by the next sync`, async t => {
      const world = World.create(t, { members: [{ name: 'a' }], seed: { 'x.md': '0\n' } })
      const [a] = world.members
      const server = brokenServerGit(world, failing)
      const before = world.serverHead()
      if (unsent === 2) {
        a.offline().write('x.md', '1\n')
        assert.equal((await a.sync()).result.errorType, 'push_failed')
        a.online()
      }
      a.write('new.md', 'n\n')
      let head = ''
      for (let press = 1; press <= 3; press++) {
        const failed = server.failed()
        const { result } = await a.sync()
        assert.ok(server.failed() > failed, 'the server\'s git did not fail')
        assert.deepEqual([result.success, result.errorType, result.error, result.secretDetected], [false, 'push_failed', PUSH_FAILED_MESSAGE, undefined])
        assert.equal(a.hasPendingPush(), true)
        assert.equal(world.serverHead(), before)
        assert.equal(a.git(['rev-list', '--count', 'origin/main..HEAD']).trim(), String(unsent))
        if (press > 1) assert.equal(a.git(['rev-parse', 'HEAD']).trim(), head)
        head = a.git(['rev-parse', 'HEAD']).trim()
      }
      server.mend()
      assert.equal((await a.sync()).result.success, true)
      assert.equal(world.serverHead(), head)
      assert.equal(a.hasPendingPush(), false)
      await settleAndCheck(world)
    })
  }
})
