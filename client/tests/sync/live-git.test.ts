// Short gits of other folders (another tool's, another sync's), a new one in every list: they must not make this folder
// look in use, and what goes on without its place told, or works here, still must. The single answers of ps and lsof:
// interrupted.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gitRunningIn, type Answer, type AskComputer } from '../../electron/sync/live-git'
import { World } from '../sync-harness/world'
import { settleAndCheck } from '../sync-harness/invariants'
import { makeTempDir } from '../../../shared/testing/temp-dirs'

const skip = process.platform === 'win32' && 'Windows tells no place: live-git-windows.test.ts'
const answer = (stdout: string): Answer => ({ code: 0, stdout })
const listOf = (...pids: number[]) => answer(pids.map(pid => `${pid} S    git\n`).join(''))
const placeOf = (pid: number, cwd: string) => `p${pid}\nfcwd\nn${cwd}\n`

/**
 * Every list names a git that has ended when lsof looks; lsof sees its successor (in `successorIn`), unless it is asked
 * for the listed ones by number. `staying`: in every list, its place never told.
 */
function busyComputer({ successorIn, staying = [] }: { successorIn: string | null; staying?: number[] }): AskComputer {
  let pid = 100
  return async (command, args) => {
    pid += 1
    if (command === 'ps') return listOf(pid, ...staying)
    return successorIn === null || args.includes('-p') ? { code: 1, stdout: '' } : answer(placeOf(pid, successorIn))
  }
}

const elsewhere = path.join(os.homedir(), 'elsewhere')

test('short gits of other folders, one after another, do not make this folder look in use', { skip }, async t => {
  const root = fs.realpathSync(makeTempDir('acb-live-git-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  assert.equal(await gitRunningIn(root, busyComputer({ successorIn: elsewhere })), 'no')
  assert.equal(await gitRunningIn(root, busyComputer({ successorIn: root })), 'yes', 'its successor works here')
  assert.equal(await gitRunningIn(root, busyComputer({ successorIn: elsewhere, staying: [42] })), 'unknown', 'one goes on and its place was never told')
  assert.equal(await gitRunningIn(root, busyComputer({ successorIn: null })), 'unknown', 'lsof never told a place: it may see nothing at all')
  // However late one begins to work here, a list that names it is followed by a question; one whose place is not told must have ended.
  for (let begins = 1; begins <= 6; begins++) for (const [cwd, expected] of [[root, 'yes'], [null, 'unknown']] as const) {
    const others = busyComputer({ successorIn: elsewhere })
    let lists = 0
    assert.equal(await gitRunningIn(root, async (command, args) => {
      const told = await others(command, args)
      if (command === 'ps') lists += 1
      if (lists < begins) return told
      return { ...told, stdout: told.stdout + (command === 'ps' ? '42 S    git\n' : cwd ? placeOf(42, cwd) : '') }
    }), expected, `from list ${begins}`)
  }
})

test('a look that failed or was cut off is no proof that a git has ended', { skip }, async t => {
  const root = fs.realpathSync(makeTempDir('acb-live-git-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  /** Six looks, then the list that tells whether the gits without a place have ended. */
  const LAST_LIST = 7
  for (const code of [1, null]) {
    const busy = busyComputer({ successorIn: elsewhere, staying: [42] })
    let lists = 0
    assert.equal(await gitRunningIn(root, async (command, args) => {
      if (command === 'ps' && ++lists === LAST_LIST) return { code, stdout: '' }
      return busy(command, args)
    }), 'unknown', `the last list: ${code}`)
    assert.equal(lists, LAST_LIST)
  }
  // Cut off, it may have told a part of the places: no other look makes up for it.
  const busy = busyComputer({ successorIn: elsewhere })
  let looks = 0
  assert.equal(await gitRunningIn(root, async (command, args) => {
    const told = await busy(command, args)
    if (command === 'ps') return told
    looks += 1
    return { ...told, code: null }
  }), 'unknown', 'lsof cut off')
  assert.equal(looks, 1)
})

test('a sync that stopped half-way is cleaned up while other folders keep git busy, and the member\'s edit is kept', { skip }, async t => {
  const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' } })
  const [a, b] = world.members
  b.write('x.md', 'b\n')
  assert.equal((await b.sync()).result.success, true)
  a.write('x.md', 'a\n')
  a.git(['commit', '-qam', 'local work'])
  a.git(['fetch', '-q', 'origin'])
  assert.throws(() => a.git(['rebase', 'origin/main']))
  a.write('x.md', '止まっている間に直した内容\n')
  a.askComputer = busyComputer({ successorIn: elsewhere })
  assert.equal((await a.sync()).result.error, undefined)
  const kept = a.backups().find(backup => backup.folder.endsWith('_before_recovery'))
  assert.ok(kept, JSON.stringify(a.backups()))
  assert.equal(fs.readFileSync(path.join(a.path('.backups'), kept.folder, 'x.md'), 'utf-8'), '止まっている間に直した内容\n')
  await settleAndCheck(world)
})
