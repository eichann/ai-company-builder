// What the next sync does about a sync that never finished (.claude/rules/
// sync-guards.md "Repository state and concurrency"): the app quit or crashed,
// git was killed. Whatever the member (or the AI) changed on disk while it was
// stopped survives the clean-up in the backups; a backup that fails stops with
// everything in place; a lock nobody holds any more does not stop sync forever.

import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { REAL_COMPUTER, World, type Member, type SyncOutcome } from '../sync-harness/world'
import { settleAndCheck } from '../sync-harness/invariants'
import { createGitSync } from '../../electron/sync/git-sync'
import { privateBackupsDir } from '../../electron/sync/private-folders'
import { INDEX_LOCK_STALE_MS, REPOSITORY_BUSY_MESSAGE, REPOSITORY_RECORD_MESSAGE, RECOVERY_FAILED_MESSAGE, RECOVERY_UNREADABLE_MESSAGE, lockFailureMessage, nestedRepoInTheWayMessage, recoveryBackupFailedMessage } from '../../electron/sync/interrupted'
import { gitRunningIn, type Answer } from '../../electron/sync/live-git'
import { spawn, type ChildProcessByStdio } from 'node:child_process'
import { once } from 'node:events'
import type { Writable } from 'node:stream'
import { makeTempDir } from '../../../shared/testing/temp-dirs'
import { readOnly, unreadable } from '../../../shared/testing/read-only'

const CONCURRENCY = Number(process.env.SYNC_HARNESS_CONCURRENCY) || 4
const scenario = (name: string, fn: (t: TestContext) => Promise<void>) => test(name, { timeout: 10 * 60_000 }, fn)

function ok(outcome: SyncOutcome, who = ''): SyncOutcome {
  assert.equal(outcome.result.success, true, `${who} sync failed: ${JSON.stringify(outcome.result)}`)
  return outcome
}

function create(t: TestContext) {
  const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'y.md': 'y\n' } })
  return { world, a: world.member('a'), b: world.member('b') }
}

/** Ends a git that reads its input, by itself: on Windows `git` is a small starter, and the git it started outlives a kill. */
async function ended(git: ChildProcessByStdio<Writable, null, null>): Promise<void> {
  if (git.exitCode !== null) return
  git.stdin.end()
  await once(git, 'exit')
}

/** A teammate and the member changed x.md; `stop` runs what a killed sync left behind. */
async function conflictingCommit(a: Member, b: Member) {
  b.write('x.md', 'b\n')
  ok(await b.sync(), 'b')
  a.write('x.md', 'a\n')
  a.git(['commit', '-qam', 'local work'])
  a.git(['fetch', '-q', 'origin'])
}

async function stoppedRebase(a: Member, b: Member) {
  await conflictingCommit(a, b)
  assert.throws(() => a.git(['rebase', 'origin/main']))
}

/** A second stop after the first was cleaned up: the teammate changes x.md again. */
async function stoppedRebaseAgain(a: Member, b: Member) {
  ok(await b.sync(), 'b')
  b.write('x.md', 'b again\n')
  ok(await b.sync(), 'b')
  a.write('x.md', 'a again\n')
  a.git(['commit', '-qam', 'local work again'])
  a.git(['fetch', '-q', 'origin'])
  assert.throws(() => a.git(['rebase', 'origin/main']))
}

const stopped = (m: Member) => ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some(s => fs.existsSync(m.path(`.git/${s}`)))

function recoveryBackup(m: Member) {
  const found = m.backups().filter(b => b.folder.endsWith('_before_recovery'))
  assert.equal(found.length, 1, JSON.stringify(m.backups()))
  return found[0]
}

const backupFile = (m: Member, root: string, rel: string) => fs.readFileSync(path.join(root, recoveryBackup(m).folder.replace(/^private:/, ''), rel), 'utf-8')

/** Backups cannot be written until `unlock`, which the scenario calls before it goes on. */
function lockBackups(m: Member) {
  const dir = m.path('.backups')
  fs.mkdirSync(dir, { recursive: true })
  return readOnly(dir)
}

function leaveIndexLock(m: Member, ageMs: number, dir = m.dir) {
  return leaveLock(m, 'index.lock', ageMs, dir)
}

function leaveLock(m: Member, name: string, ageMs: number, dir = m.dir) {
  const lock = path.join(dir, '.git', name)
  fs.writeFileSync(lock, '')
  const at = new Date(Date.now() - ageMs)
  fs.utimesSync(lock, at, at)
  return lock
}

const OLD = INDEX_LOCK_STALE_MS + 60_000

/** One git runs, somewhere. */
const PS: Answer = { code: 0, stdout: '    7 S    /usr/sbin/distnoted\n   42 S+   /usr/local/bin/git\n' }
/** The ways ps and lsof fail to say where it works. lsof ends with 1 on any error of its own, as when it finds nothing. */
const UNSURE: Record<string, Record<'ps' | 'lsof', Answer>> = {
  'lsof cut off': { ps: PS, lsof: { code: null, stdout: '' } },
  'lsof failed': { ps: PS, lsof: { code: 1, stdout: '' } },
  'lsof failed otherwise': { ps: PS, lsof: { code: 2, stdout: '' } },
  'no place told': { ps: PS, lsof: { code: 0, stdout: 'p42\nfcwd\nncwd info error: Operation not permitted\n' } },
  'ps cut off': { ps: { code: null, stdout: '' }, lsof: { code: 0, stdout: '' } },
  'ps failed': { ps: { code: 1, stdout: '' }, lsof: { code: 0, stdout: '' } },
}

describe('a sync that never finished', { concurrency: CONCURRENCY }, () => {
  scenario('files edited while a rebase was stopped are in .backups after the next sync, and the member is told', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    a.write('y.md', '衝突していないファイルも直した\n')

    const out = ok(await a.sync(), 'a')

    const backup = recoveryBackup(a)
    assert.equal(backup.metadata.reason, 'before_recovery')
    assert.deepEqual(backup.files, ['x.md', 'y.md'])
    assert.equal(backupFile(a, a.path('.backups'), 'x.md'), '止まっている間に直した内容\n')
    assert.equal(backupFile(a, a.path('.backups'), 'y.md'), '衝突していないファイルも直した\n')
    assert.deepEqual(out.result.recoveredFiles, ['x.md', 'y.md'])
    assert.equal(out.result.recoveryBackupPath, a.path(`.backups/${backup.folder}`))
    assert.match(String(out.result.message), /前回の同期が途中で止まっていたため/)
    assert.match(String(out.result.message), /『x\.md』/)
    await settleAndCheck(world)
  })

  scenario('a file edited during a stopped merge or cherry-pick is kept too', async t => {
    for (const stop of [
      (m: Member) => m.git(['merge', 'origin/main']),
      (m: Member) => m.git(['cherry-pick', 'origin/main']),
    ]) {
      const { world, a, b } = create(t)
      await conflictingCommit(a, b)
      assert.throws(() => stop(a))
      a.write('x.md', '止まっている間に直した内容\n')
      ok(await a.sync(), 'a')
      assert.equal(backupFile(a, a.path('.backups'), 'x.md'), '止まっている間に直した内容\n')
      await settleAndCheck(world)
    }
  })

  scenario('git refuses to abort because a staged file was edited: the copy exists, so sync goes back anyway', async t => {
    for (const stop of [
      (m: Member) => m.git(['merge', 'origin/main']),
      (m: Member) => m.git(['cherry-pick', 'origin/main']),
    ]) {
      const { world, a, b } = create(t)
      b.write('y.md', 'bの変更\n')
      await conflictingCommit(a, b)
      assert.throws(() => stop(a))
      a.write('y.md', '止まっている間に直した内容\n')
      assert.throws(() => a.git([fs.existsSync(a.path('.git/MERGE_HEAD')) ? 'merge' : 'cherry-pick', '--abort']), /not uptodate/)

      ok(await a.sync(), 'a')

      assert.equal(stopped(a), false)
      assert.equal(backupFile(a, a.path('.backups'), 'y.md'), '止まっている間に直した内容\n')
      await settleAndCheck(world)
    }
  })

  scenario('a rebase git cannot read back any more is cleaned up too, on the member\'s branch', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    fs.rmSync(a.path('.git/rebase-merge/head-name'))

    ok(await a.sync(), 'a')

    assert.equal(backupFile(a, a.path('.backups'), 'x.md'), '止まっている間に直した内容\n')
    assert.equal(a.git(['symbolic-ref', 'HEAD']).trim(), 'refs/heads/main')
    await settleAndCheck(world)
  })

  scenario('a leftover HEAD.lock under a stopped rebase is no dead end', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    leaveLock(a, 'HEAD.lock', OLD)
    ok(await a.sync(), 'a')
    assert.equal(backupFile(a, a.path('.backups'), 'x.md'), '止まっている間に直した内容\n')
    await settleAndCheck(world)
  })

  scenario('a clean-up that half failed never costs the member\'s text: the next try gets its own folder', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'zlock/z.md': 'z0\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    a.write('x.md', '何時間もかけて直した内容\n')
    a.git(['add', 'x.md'])
    a.write('x.md', '何時間もかけて直した内容、さらに直した\n')
    a.write('zlock/z.md', 'z\n')
    // This folder cannot be written (a file another app holds): abort and reset fail half-way,
    // after git has already put x.md back.
    const writable = readOnly(a.path('zlock'))

    a.mayLeaveOperation = true
    const failed = await a.sync()
    assert.equal(failed.result.error, RECOVERY_FAILED_MESSAGE)
    assert.ok(failed.result.recoveryBackupPath, 'the member can reach the copy from the failed sync')
    assert.notEqual(a.readText('x.md'), '何時間もかけて直した内容、さらに直した\n', 'the reset did rewrite it')
    const first = failed.result.recoveryBackupPath as string
    writable()
    a.mayLeaveOperation = false

    const out = ok(await a.sync(), 'a')

    assert.equal(fs.readFileSync(path.join(first, 'x.md'), 'utf-8'), '何時間もかけて直した内容、さらに直した\n')
    assert.equal(out.result.recoveryBackupPath, first, 'the notice points at what the member really had')
    assert.match(String(out.result.message), /保存先も2か所あります/)
    assert.ok((out.result.recoveredFiles ?? []).includes('x.md'))
    await settleAndCheck(world)
  })

  scenario('someone else finishes the stopped rebase after a failed try: the member still hears of the copy, and the next incident touches nothing of it', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'zlock/z.md': 'z0\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    a.write('x.md', '一度目の内容\n')
    a.write('zlock/z.md', 'z\n')
    const writable = readOnly(a.path('zlock'))
    a.mayLeaveOperation = true
    const first = (await a.sync()).result.recoveryBackupPath as string
    writable()
    a.mayLeaveOperation = false
    a.git(['rebase', '--abort'])

    const told = ok(await a.sync(), 'a')
    assert.equal(told.result.recoveryBackupPath, first)
    assert.equal(fs.existsSync(a.path('.git/acb-recovery-pending.json')), false)

    await stoppedRebaseAgain(a, b)
    a.write('x.md', '二度目の内容\n')
    const again = ok(await a.sync(), 'a')
    assert.notEqual(again.result.recoveryBackupPath, first)
    assert.equal(fs.readFileSync(path.join(first, 'x.md'), 'utf-8'), '一度目の内容\n')
    await settleAndCheck(world)
  })

  scenario('a try that leaves the state behind still gets its note at the next press', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    a.git(['add', 'x.md'])
    a.write('x.md', 'さらに直した\n')
    // The reset works, removing the state does not.
    const writable = readOnly(a.path('.git/rebase-merge'))
    a.mayLeaveOperation = true
    const failed = await a.sync()
    assert.equal(failed.result.error, RECOVERY_FAILED_MESSAGE)
    writable()
    a.mayLeaveOperation = false

    const out = ok(await a.sync(), 'a')

    assert.deepEqual(out.result.recoveredFiles, ['x.md'])
    assert.match(String(out.result.message), /前回の同期が途中で止まっていたため/)
    await settleAndCheck(world)
  })

  scenario('a nested repository where the local version has a file stops everything: nothing is wiped', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', sub: 'file\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    fs.rmSync(a.path('sub'))
    fs.mkdirSync(a.path('sub'))
    world.git(a.path('sub'), ['init', '-q'])
    a.write('sub/own.md', '取り込んだフォルダの中身\n')

    a.mayLeaveOperation = true
    const failed = await a.sync()

    assert.equal(failed.result.error, nestedRepoInTheWayMessage('sub'))
    assert.ok(stopped(a))
    assert.ok(fs.existsSync(a.path('sub/.git')))
    assert.equal(a.readText('sub/own.md'), '取り込んだフォルダの中身\n')

    // The way out the sentence gives.
    a.mayLeaveOperation = false
    fs.renameSync(a.path('sub'), path.join(a.dir, '..', 'moved-away'))
    ok(await a.sync(), 'a')
    assert.equal(stopped(a), false)
  })

  scenario('commits made during the stop are kept: their files, a ref, and the member is told', async t => {
    for (const onMain of [false, true]) {
      const { world, a, b } = create(t)
      await stoppedRebase(a, b)
      if (onMain) a.git(['checkout', '-q', '-f', 'main'])
      else a.write('x.md', 'AIが解決した内容\n')
      a.write('new.md', '止まっている間にコミットした内容\n')
      a.git(['add', '-A'])
      a.git(['commit', '-qm', 'work made during the stop'])
      const madeDuringStop = a.head()

      const out = ok(await a.sync(), 'a')

      assert.equal(backupFile(a, a.path('.backups'), 'new.md'), '止まっている間にコミットした内容\n')
      assert.ok((out.result.recoveredFiles ?? []).includes('new.md'))
      assert.match(a.git(['for-each-ref', '--format=%(objectname)', 'refs/acb-recovery/']), new RegExp(madeDuringStop))
      await settleAndCheck(world)
    }
  })

  scenario('a rebase that only replayed the member\'s commits copies nothing extra', async t => {
    const { world, a, b } = create(t)
    b.write('t.md', 'teammate\n')
    ok(await b.sync(), 'b')
    a.write('first.md', 'first\n')
    a.git(['add', '-A'])
    a.git(['commit', '-qm', 'first'])
    a.write('x.md', 'a\n')
    a.git(['commit', '-qam', 'second'])
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.git(['fetch', '-q', 'origin'])
    assert.throws(() => a.git(['rebase', 'origin/main']))

    const out = ok(await a.sync(), 'a')

    assert.deepEqual(out.result.recoveredFiles, ['x.md'], 'the replayed first.md and the teammate\'s t.md are nobody\'s lost work')
    await settleAndCheck(world)
  })

  scenario('content only the index holds is kept: staged, then changed back or removed on disk', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('y.md', 'ステージだけにある内容\n')
    a.git(['add', 'y.md'])
    a.write('y.md', 'y\n')
    a.write('n.md', 'ステージだけにある新しいファイル\n')
    a.git(['add', 'n.md'])
    fs.rmSync(a.path('n.md'))

    ok(await a.sync(), 'a')

    assert.equal(backupFile(a, a.path('.backups'), 'y.md.staged-version'), 'ステージだけにある内容\n')
    assert.equal(backupFile(a, a.path('.backups'), 'n.md'), 'ステージだけにある新しいファイル\n')
    await settleAndCheck(world)
  })

  scenario('ignored files the clean-up would take are kept too', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], gitignore: '*.secret\n', seed: { 'x.md': '0\n', doc: 'file\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    fs.rmSync(a.path('doc'))
    a.write('doc/key.secret', 'フォルダの中の無視されるファイル\n')
    a.write('doc/plain.txt', '普通のファイル\n')

    ok(await a.sync(), 'a')

    assert.equal(backupFile(a, a.path('.backups'), 'doc/key.secret'), 'フォルダの中の無視されるファイル\n')
    assert.equal(backupFile(a, a.path('.backups'), 'doc/plain.txt'), '普通のファイル\n')
    await settleAndCheck(world)
  })

  scenario('a file the local version tracks and the stop has ignored and untracked is kept: nothing but the local version knows it', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'notes/a.txt': 'old\n' } })
    const [a, b] = world.members
    // The teammate stopped sharing the folder, so during the stop git neither tracks nor lists it.
    b.remove('notes/a.txt')
    b.append('.gitignore', 'notes/\n')
    await stoppedRebase(a, b)
    a.write('notes/a.txt', '止まっている間に作り直した内容\n')
    assert.equal(a.git(['status', '--porcelain', '--', 'notes']).trim(), '')

    ok(await a.sync(), 'a')

    assert.equal(backupFile(a, a.path('.backups'), 'notes/a.txt'), '止まっている間に作り直した内容\n')
  })

  scenario('a file and a folder with one name in the same stop are both kept: no permanent stop', async t => {
    // Ordinary work, nothing done during the stop: doc became a folder in the first commit, the
    // app was killed in the conflict of the second, so HEAD has the folder and the local version a file.
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'y.md': '0\n', doc: 'd\n' } })
    const [a, b] = world.members
    b.write('x.md', 'server\n').write('y.md', 'server\n')
    ok(await b.sync(), 'b')
    fs.rmSync(a.path('doc'))
    a.write('doc/new.md', '作業の内容\n').write('x.md', 'local\n')
    a.git(['add', '-A'])
    a.git(['commit', '-qm', 'first'])
    a.write('y.md', 'local\n')
    a.git(['add', '-A'])
    a.git(['commit', '-qm', 'second'])
    a.git(['fetch', '-q', 'origin'])
    assert.throws(() => a.git(['rebase', 'origin/main']))
    a.git(['checkout', '--ours', 'x.md'])
    a.git(['add', '-f', 'x.md'])
    assert.throws(() => a.git(['-c', 'core.editor=true', 'rebase', '--continue']))

    const out = ok(await a.sync(), 'a')

    assert.equal(stopped(a), false)
    assert.equal(backupFile(a, a.path('.backups'), 'doc/new.md'), '作業の内容\n')
    assert.ok(!(out.result.recoveredFiles ?? []).includes('doc'), 'a folder at that version is no file to copy')
    await settleAndCheck(world)
  })

  scenario('commits that swapped a file and a folder during the stop, and a staged file under a name now a file, keep every version', async t => {
    for (const swap of [
      (m: Member) => {
        m.write('p/q.md', 'フォルダの中の版\n')
        m.git(['add', '-A'])
        m.git(['commit', '-qm', 'folder'])
        fs.rmSync(m.path('p'), { recursive: true })
        m.write('p', 'ファイルの版\n')
        m.git(['add', '-A'])
        m.git(['commit', '-qm', 'file'])
        m.write('p', 'あとで直した版\n')
      },
      (m: Member) => {
        m.write('p/q.md', 'フォルダの中の版\n')
        m.git(['add', 'p/q.md'])
        fs.rmSync(m.path('p'), { recursive: true })
        m.write('p', 'あとで直した版\n')
      },
    ]) {
      const { world, a, b } = create(t)
      await stoppedRebase(a, b)
      a.write('x.md', 'AIが解決した内容\n')
      a.git(['add', '-A'])
      a.git(['commit', '-qm', 'resolved'])
      swap(a)

      ok(await a.sync(), 'a')

      const texts = recoveryBackup(a).files.map(f => fs.readFileSync(path.join(a.path('.backups'), recoveryBackup(a).folder, f), 'utf-8'))
      assert.ok(texts.includes('フォルダの中の版\n'), JSON.stringify(recoveryBackup(a).files))
      // A new file the clean-up does not touch stays where it is (the staged case); otherwise it is in the copy.
      const onDisk = a.exists('p') && fs.statSync(a.path('p')).isFile() && a.readText('p') === 'あとで直した版\n'
      assert.ok(onDisk || texts.includes('あとで直した版\n'), JSON.stringify(recoveryBackup(a).files))
      await settleAndCheck(world)
    }
  })

  scenario('a recovery ref goes with its backup folder', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    ok(await a.sync(), 'a')
    assert.notEqual(a.git(['for-each-ref', 'refs/acb-recovery/']).trim(), '')

    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
    const folder = a.path(`.backups/${recoveryBackup(a).folder}`)
    fs.utimesSync(folder, old, old)
    ok(await a.sync(), 'a')

    assert.equal(fs.existsSync(folder), false)
    assert.equal(a.git(['for-each-ref', 'refs/acb-recovery/']).trim(), '')
    // The copy it held aged out by design (backups are kept 30 days).
    a.releaseLocalWritesUnder('x.md')
    await settleAndCheck(world)
  })

  scenario('a stop that cannot be read never counts as nothing at risk', async t => {
    for (const breakIt of [
      (m: Member) => fs.writeFileSync(m.path('.git/index'), 'garbage'),
      (m: Member) => {
        const tree = m.git(['rev-parse', 'main^{tree}']).trim()
        fs.rmSync(m.path(`.git/objects/${tree.slice(0, 2)}/${tree.slice(2)}`), { force: true })
      },
    ]) {
      const { a, b } = create(t)
      await stoppedRebase(a, b)
      a.write('x.md', '止まっている間に直した内容\n')
      breakIt(a)
      a.mayLeaveOperation = true
      const failed = await a.sync()
      assert.equal(failed.result.error, RECOVERY_UNREADABLE_MESSAGE)
      assert.ok(stopped(a))
      assert.equal(a.readText('x.md'), '止まっている間に直した内容\n')
    }
  })

  scenario('a rebase something is still running is left alone', async t => {
    const { a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    a.mayLeaveOperation = true

    a.otherGitRunning = true
    const ai = await a.sync()
    assert.equal(ai.result.errorType, 'locked')
    assert.equal(ai.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.ok(stopped(a))
    a.otherGitRunning = false

    const other = spawn('git', ['cat-file', '--batch'], { cwd: a.dir, stdio: ['pipe', 'ignore', 'ignore'] })
    const end = () => ended(other)
    t.after(end)
    await new Promise(resolve => other.once('spawn', resolve))
    a.askComputer = REAL_COMPUTER
    const live = await a.sync()
    assert.equal(live.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.ok(stopped(a))
    assert.deepEqual(a.backups(), [])
    assert.equal(a.readText('x.md'), '止まっている間に直した内容\n')
    await end()
  })

  scenario('a read-only private folder cleaned up just before going offline still tells the member', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' } })
    const [a, b] = world.members
    world.createPrivateFolder('秘密', { viewers: ['a', 'b'], editors: ['b'], files: { 's.md': '0\n' } })
    ok(await a.sync(), 'a')
    ok(await b.sync(), 'b')
    b.write('秘密/s.md', 'b\n')
    ok(await b.sync(), 'b')
    const clone = a.path('秘密')
    fs.writeFileSync(path.join(clone, 's.md'), 'a\n')
    world.git(clone, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qam', 'local work'])
    world.git(clone, ['fetch', '-q', 'origin'])
    assert.throws(() => world.git(clone, ['rebase', 'origin/main']))
    fs.writeFileSync(path.join(clone, 's.md'), '止まっている間に直した内容\n')
    a.offline()

    const out = await a.sync()

    const report = out.result.privateFolders?.find(f => f.path === '秘密')
    assert.equal(report?.setAside, true)
    assert.ok(report?.backupPath)
    assert.match(String(out.result.error), /前回の同期が途中で止まっていたため/)
  })

  scenario('a backup that cannot be written names the file, says nothing about the disk, and leaves no half copy', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    a.write('y.md', 'こちらは読めないファイル\n')
    const readable = unreadable(a.path('y.md'))

    a.mayLeaveOperation = true
    const failed = await a.sync()

    assert.equal(failed.result.success, false)
    assert.match(String(failed.result.error), /『y\.md』をバックアップに保存できなかった/)
    assert.doesNotMatch(String(failed.result.error), /ディスク/)
    assert.ok(stopped(a), 'the stopped rebase is left alone')
    assert.equal(a.readText('x.md'), '止まっている間に直した内容\n')
    assert.deepEqual(a.backups(), [], 'no half copy')

    a.mayLeaveOperation = false
    readable()
    ok(await a.sync(), 'a')
    assert.equal(backupFile(a, a.path('.backups'), 'x.md'), '止まっている間に直した内容\n')
    await settleAndCheck(world)
  })

  scenario('the disk is named only when it is the disk', () => {
    const full = recoveryBackupFailedMessage('x.md', Object.assign(new Error('x'), { code: 'ENOSPC' }))
    assert.match(full, /ディスクの空きが足りず/)
    const busy = recoveryBackupFailedMessage('x.md', Object.assign(new Error('x'), { code: 'EBUSY' }))
    assert.match(busy, /『x\.md』/)
    assert.doesNotMatch(busy, /ディスク/)
    return Promise.resolve()
  })

  scenario('a folder replaced by a file of the same name neither stops the sync nor loses the file', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'd/f.md': 'f\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    fs.rmSync(a.path('d'), { recursive: true })
    a.write('d', 'フォルダだった名前のファイル\n')

    ok(await a.sync(), 'a')

    assert.equal(backupFile(a, a.path('.backups'), 'd'), 'フォルダだった名前のファイル\n')
    await settleAndCheck(world)
  })

  scenario('only what the clean-up can touch is copied: a new file it would overwrite, not any other', async t => {
    const { world, a, b } = create(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a\n')
    a.git(['commit', '-qam', 'first local commit'])
    a.write('later.md', 'committed later\n')
    a.git(['add', 'later.md'])
    a.git(['commit', '-qm', 'second local commit'])
    a.git(['fetch', '-q', 'origin'])
    assert.throws(() => a.git(['rebase', 'origin/main']))
    assert.equal(a.exists('later.md'), false, 'the rebase has not reached it')
    a.write('later.md', 'the abort overwrites this\n')
    a.write('other.md', 'nothing touches this\n')

    const out = ok(await a.sync(), 'a')

    assert.deepEqual([...(out.result.recoveredFiles ?? [])].sort(), ['later.md', 'x.md'])
    assert.equal(backupFile(a, a.path('.backups'), 'later.md'), 'the abort overwrites this\n')
    assert.equal(a.readText('other.md'), 'nothing touches this\n')
    await settleAndCheck(world)
  })

  scenario('backups past their 30 days go first, private ones too: a full disk gets its space back', async t => {
    const { a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000)
    const company = a.path('.backups/old')
    const secret = path.join(privateBackupsDir(a.dir), 'old')
    for (const dir of [company, secret]) {
      fs.mkdirSync(dir, { recursive: true })
      fs.utimesSync(dir, old, old)
    }
    // The copy fails, as on a full disk.
    const readable = unreadable(a.path('x.md'))

    a.mayLeaveOperation = true
    await a.sync()
    readable()

    assert.equal(fs.existsSync(company), false)
    assert.equal(fs.existsSync(secret), false)
  })

  scenario('a member\'s own _metadata.json survives next to the backup\'s', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', '_metadata.json': '{}\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    a.write('_metadata.json', '{"mine":true}\n')

    ok(await a.sync(), 'a')

    assert.equal(recoveryBackup(a).metadata.reason, 'before_recovery')
    assert.equal(backupFile(a, a.path('.backups'), '_metadata (member).json'), '{"mine":true}\n')
    await settleAndCheck(world)
  })

  scenario('what sync keeps on this computer anyway is not copied into the recovery backup', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], gitignore: '.backups/\n!.backups/\n', seed: { 'x.md': '0\n' } })
    const [a, b] = world.members
    await stoppedRebase(a, b)
    a.write('.backups/earlier/old.md', 'an earlier backup\n')
    a.write('x.md', '止まっている間に直した内容\n')
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.recoveredFiles, ['x.md'])
  })

  scenario('a stopped rebase in a private folder keeps its copy with the private backups', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' } })
    const [a, b] = world.members
    world.createPrivateFolder('秘密', { viewers: ['a', 'b'], editors: ['a', 'b'], files: { 's.md': '0\n' } })
    ok(await a.sync(), 'a')
    ok(await b.sync(), 'b')
    b.write('秘密/s.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('秘密/s.md', 'a\n')
    const clone = a.path('秘密')
    world.git(clone, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qam', 'local work'])
    world.git(clone, ['fetch', '-q', 'origin'])
    assert.throws(() => world.git(clone, ['rebase', 'origin/main']))
    a.write('秘密/s.md', '止まっている間に直した内容\n')

    const out = ok(await a.sync(), 'a')

    assert.equal(backupFile(a, privateBackupsDir(a.dir), '秘密/s.md'), '止まっている間に直した内容\n')
    assert.ok(recoveryBackup(a).folder.startsWith('private:'), 'never in the working tree')
    const report = out.result.privateFolders?.find(f => f.path === '秘密')
    assert.equal(report?.setAside, true)
    assert.equal(report?.backupPath, path.join(privateBackupsDir(a.dir), recoveryBackup(a).folder.replace(/^private:/, '')))
    assert.match(String(out.result.message), /やり直す前の内容をバックアップに保存しました（タイトルバーの［バックアップ履歴］で見られます）/)
    await settleAndCheck(world)
  })

  scenario('a read-only private folder keeps what a stopped rebase left too', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' } })
    const [a, b] = world.members
    world.createPrivateFolder('秘密', { viewers: ['a', 'b'], editors: ['b'], files: { 's.md': '0\n' } })
    ok(await a.sync(), 'a')
    ok(await b.sync(), 'b')
    b.write('秘密/s.md', 'b\n')
    ok(await b.sync(), 'b')
    const clone = a.path('秘密')
    fs.writeFileSync(path.join(clone, 's.md'), 'a\n')
    world.git(clone, ['-c', 'user.name=a', '-c', 'user.email=a@example.com', 'commit', '-qam', 'local work'])
    world.git(clone, ['fetch', '-q', 'origin'])
    assert.throws(() => world.git(clone, ['rebase', 'origin/main']))
    fs.writeFileSync(path.join(clone, 's.md'), '止まっている間に直した内容\n')

    const out = ok(await a.sync(), 'a')

    assert.equal(backupFile(a, privateBackupsDir(a.dir), '秘密/s.md'), '止まっている間に直した内容\n')
    assert.equal(out.result.privateFolders?.find(f => f.path === '秘密')?.setAside, true)
  })
})

describe('a conflict backup that fails', { concurrency: CONCURRENCY }, () => {
  scenario('stops the sync in plain Japanese: the rebase is undone and the member\'s commit stays', async t => {
    const { world, a, b } = create(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a\n')
    const unlock = lockBackups(a)

    const failed = await a.sync()

    assert.equal(failed.result.success, false)
    assert.match(String(failed.result.error), /ほかの人も同じところを変えていたファイルの、あなたの版を保存できなかったため、同期を中止しました/)
    assert.doesNotMatch(String(failed.result.error), /[A-Za-z]{4}/, 'no git message for the member')
    assert.doesNotMatch(String(failed.result.error), /ディスク/, 'a folder that refuses writing is not a full disk')
    assert.equal(a.readText('x.md'), 'a\n')
    assert.equal(world.serverFile('x.md')?.toString(), 'b\n')

    unlock()
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.conflictFiles, ['x.md'])
    await settleAndCheck(world)
  })

  scenario('a copy that cannot be written is never taken for a file with nothing to save', async t => {
    const { world, a, b } = create(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a\n')
    // Writing the copy fails (a folder is in its place); before, that read as
    // "not there" and the server's version replaced the member's without one.
    a.clock = new Date('2026-11-04T01:02:03.456Z')
    fs.mkdirSync(a.path('.backups/2026-11-04T01-02-03-456/x.md'), { recursive: true })

    const failed = await a.sync()

    assert.equal(failed.result.success, false)
    assert.match(String(failed.result.error), /あなたの版を保存できなかった/)
    assert.equal(a.readText('x.md'), 'a\n')

    a.clock = null
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })
})

/** A world where git can be made to refuse single calls (`refuse` says which), or to tell a file's content only in part (`cutShort`). */
function createRefusing(t: TestContext) {
  const git: { refuse: (method: string, args: string[]) => boolean; cutShort: boolean } = { refuse: () => false, cutShort: false }
  const world = World.create(t, {
    members: [{ name: 'a' }, { name: 'b' }],
    seed: { 'x.md': '0\n', 'y.md': 'y\n' },
    impl: deps => createGitSync({
      ...deps,
      createGit: dir => new Proxy(deps.createGit(dir), {
        get: (target, name) => {
          const value: unknown = Reflect.get(target, name)
          if (typeof value !== 'function') return value
          return (...args: unknown[]) => git.refuse(String(name), args.flat().filter(arg => typeof arg === 'string'))
            ? Promise.reject(new Error('fatal: refused'))
            : name === 'binaryCatFile' && git.cutShort
              ? (value.apply(target, args) as Promise<Buffer>).then(whole => whole.subarray(0, whole.length - 2))
              : value.apply(target, args)
        },
      }),
    }),
  })
  return { world, a: world.member('a'), b: world.member('b'), git }
}

describe('a version of the member\'s that cannot be read for its copy', { concurrency: CONCURRENCY }, () => {
  const copies = (a: Member) => a.backups().flatMap(x => x.files.map(f => fs.readFileSync(path.join(a.dir, '.backups', x.folder, f), 'utf-8')))
  const stopped = (out: SyncOutcome) => {
    assert.equal(out.result.success, false)
    assert.match(String(out.result.error), /あなたの版を保存できなかったため、同期を中止しました。変更はこのPCに残っています。もう一度同期しても直らないときは、管理者に連絡してください/)
    assert.doesNotMatch(String(out.result.error), /[A-Za-z]{4}/, 'no git message for the member')
  }

  scenario('stops the sync with the work in place, however often, and goes through once it can be read', async t => {
    const { world, a, b, git } = createRefusing(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a\n')

    git.refuse = method => method === 'binaryCatFile'
    for (let i = 0; i < 2; i++) {
      stopped(await a.sync())
      assert.equal(a.readText('x.md'), 'a\n')
      assert.equal(world.serverFile('x.md')?.toString(), 'b\n')
      assert.deepEqual(a.backups(), [], 'no empty backup for a try that saved nothing')
    }

    git.refuse = () => false
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.conflictFiles, ['x.md'])
    assert.deepEqual(copies(a), ['a\n'])
    await settleAndCheck(world)
  })

  scenario('content that git told only in part is never kept as the copy: it stops the same way', async t => {
    const { world, a, b, git } = createRefusing(t)
    b.write('x.md', 'b\r\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a whole\r\nversion\r\n')

    git.cutShort = true
    stopped(await a.sync())
    assert.equal(a.readText('x.md'), 'a whole\r\nversion\r\n')
    assert.deepEqual(a.backups(), [])

    git.cutShort = false
    ok(await a.sync(), 'a')
    assert.deepEqual(copies(a), ['a whole\r\nversion\r\n'])
    await settleAndCheck(world)
  })

  scenario('one earlier version of several stops it the same way', async t => {
    const { world, a, b, git } = createRefusing(t)
    for (const file of ['x.md', 'y.md']) b.write(file, 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'first\n')
    a.write('y.md', 'first y\n')
    a.git(['commit', '-qam', 'first version'])
    const first = a.git(['rev-parse', 'HEAD:x.md']).trim()
    a.write('x.md', 'second\n')
    a.write('y.md', 'second y\n')

    git.refuse = (method, args) => method === 'binaryCatFile' && args.includes(first)
    stopped(await a.sync())
    assert.equal(a.readText('x.md'), 'second\n')

    git.refuse = () => false
    ok(await a.sync(), 'a')
    for (const version of ['first\n', 'first y\n', 'second\n', 'second y\n']) assert.ok(copies(a).includes(version), version)
    await settleAndCheck(world)
  })

  scenario('when what was begun cannot be undone either, the next sync undoes it and goes through', async t => {
    const { world, a, b, git } = createRefusing(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a\n')

    git.refuse = (method, args) => method === 'binaryCatFile' || (method === 'rebase' && args.includes('--abort'))
    a.mayLeaveOperation = true
    stopped(await a.sync())
    assert.equal(fs.existsSync(a.path('.git/rebase-merge')), true, 'stopped half-way')

    git.refuse = () => false
    a.mayLeaveOperation = false
    ok(await a.sync(), 'a')
    assert.ok(copies(a).includes('a\n'))
    await settleAndCheck(world)
  })

  scenario('a git that says nothing of which versions there are stops it too', async t => {
    const { world, a, b } = createRefusing(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'a\n')
    a.emptyNextRaw(args => args[0] === 'ls-files' && args.includes('-u'))

    stopped(await a.sync())
    assert.equal(a.readText('x.md'), 'a\n')

    ok(await a.sync(), 'a')
    assert.deepEqual(copies(a), ['a\n'])
    await settleAndCheck(world)
  })

  scenario('a file the member deleted has nothing to save, and does not stop it', async t => {
    const { world, a, b } = createRefusing(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    fs.rmSync(a.path('x.md'))

    ok(await a.sync(), 'a')
    assert.equal(a.readText('x.md'), 'b\n')
    await settleAndCheck(world)
  })
})

describe('an earlier version that cannot be saved', { concurrency: CONCURRENCY }, () => {
  scenario('stops the sync the same way', async t => {
    const { world, a, b } = create(t)
    b.write('x.md', 'b\n')
    ok(await b.sync(), 'b')
    a.write('x.md', 'first\n')
    a.git(['commit', '-qam', 'first version'])
    a.write('x.md', 'second\n')
    a.clock = new Date('2026-11-04T01:02:03.456Z')
    fs.mkdirSync(a.path('.backups/2026-11-04T01-02-03-456_1/x.md'), { recursive: true })

    const failed = await a.sync()

    assert.equal(failed.result.success, false)
    assert.match(String(failed.result.error), /あなたの版を保存できなかった/)
    assert.equal(a.readText('x.md'), 'second\n')

    a.clock = null
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })
})

describe('a leftover index.lock', { concurrency: CONCURRENCY }, () => {
  scenario('older than a few minutes with no app git running: removed, and the sync goes through', async t => {
    const { world, a } = create(t)
    a.write('y.md', 'a\n')
    const lock = leaveIndexLock(a, OLD)
    ok(await a.sync(), 'a')
    assert.equal(fs.existsSync(lock), false)
    assert.equal(world.serverFile('y.md')?.toString(), 'a\n')
    await settleAndCheck(world)
  })

  scenario('removed first when a rebase is stopped as well, so the clean-up can run', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    leaveIndexLock(a, OLD)
    ok(await a.sync(), 'a')
    assert.equal(backupFile(a, a.path('.backups'), 'x.md'), '止まっている間に直した内容\n')
    await settleAndCheck(world)
  })

  scenario('younger, or with the app\'s other git running: left alone, with a plain sentence, and nothing changes', async t => {
    const { world, a } = create(t)
    a.write('y.md', 'a\n')
    a.mayLeaveOperation = true

    const lock = leaveIndexLock(a, 1000)
    const young = await a.sync()
    assert.equal(young.result.errorType, 'locked')
    assert.equal(young.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.ok(fs.existsSync(lock))

    leaveIndexLock(a, OLD)
    a.otherGitRunning = true
    const busy = await a.sync()
    assert.equal(busy.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.ok(fs.existsSync(lock))

    assert.equal(a.readText('y.md'), 'a\n')
    assert.equal(world.serverFile('y.md')?.toString(), 'y\n')

    a.otherGitRunning = false
    a.mayLeaveOperation = false
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })

  scenario('its age is read off the folder\'s own clock: a computer clock far ahead does not make a live lock old', async t => {
    const { a } = create(t)
    a.write('y.md', 'a\n')
    const lock = leaveIndexLock(a, 1000)
    a.clock = new Date(Date.now() + 24 * 60 * 60 * 1000)
    a.mayLeaveOperation = true
    const out = await a.sync()
    assert.equal(out.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.ok(fs.existsSync(lock))
  })

  scenario('a live git working in the folder keeps its lock, however old', async t => {
    const { world, a } = create(t)
    a.write('y.md', 'a\n')
    const lock = leaveIndexLock(a, OLD)
    // Stays alive while its stdin is open, like any long git the app did not start.
    const other = spawn('git', ['cat-file', '--batch'], { cwd: a.dir, stdio: ['pipe', 'ignore', 'ignore'] })
    const end = () => ended(other)
    t.after(end)
    await new Promise(resolve => other.once('spawn', resolve))
    const asked = a.askComputer
    a.askComputer = REAL_COMPUTER

    a.mayLeaveOperation = true
    const out = await a.sync()
    assert.equal(out.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.ok(fs.existsSync(lock))

    await end()
    a.askComputer = asked
    a.mayLeaveOperation = false
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })

  scenario('a stopped rebase and an old lock stay when the computer could not tell what runs: cut off, failed, no place told', async t => {
    const { a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    a.mayLeaveOperation = true
    const lock = path.join(a.dir, '.git', 'index.lock')
    for (const [what, answers] of Object.entries(UNSURE)) {
      a.askComputer = async command => answers[command]
      for (const locked of [false, true]) {
        if (locked) leaveIndexLock(a, OLD)
        const out = await a.sync()
        assert.equal(out.result.error, REPOSITORY_BUSY_MESSAGE, what)
        assert.ok(stopped(a), what)
        assert.equal(fs.existsSync(lock), locked, what)
      }
      fs.rmSync(lock)
    }
    assert.deepEqual(a.backups(), [])
    assert.equal(a.readText('x.md'), '止まっている間に直した内容\n')
  })

  scenario('no git runs here only when each one was told to work elsewhere; a computer without the commands is not stopped for good', async () => {
    const root = fs.realpathSync(makeTempDir('acb-live-git-'))
    const lsof = (stdout: string, code: Answer['code'] = 0) => gitRunningIn(root, async command => (command === 'ps' ? PS : { code, stdout }))
    assert.equal(await lsof(`p42\nfcwd\nn${root}/部署\n`), 'yes')
    assert.equal(await lsof(`p42\nfcwd\nn${root}2\n`), 'no')
    // Seen here before it was cut off.
    assert.equal(await lsof(`p42\nfcwd\nn${root}\n`, null), 'yes')
    for (const [what, answers] of Object.entries(UNSURE)) assert.equal(await gitRunningIn(root, async command => answers[command]), 'unknown', what)
    assert.equal(await lsof('', 'ENOENT'), 'no')
    assert.equal(await gitRunningIn(root, async () => ({ code: 'ENOENT', stdout: '' })), 'no')
    // One that ended meanwhile, or whose end nobody has collected yet, is none.
    for (const after of ['', '   42 Z    git\n']) {
      let asked = 0
      assert.equal(await gitRunningIn(root, async command => (command === 'lsof' ? { code: 1, stdout: '' } : asked++ === 0 ? PS : { code: 0, stdout: after })), 'no')
    }
    // … but another that began in the meantime is asked about, too.
    const next = { code: 0, stdout: '   43 S    git\n' }
    let listed = 0
    assert.equal(await gitRunningIn(root, async (command, args) => {
      if (command === 'ps') return listed++ === 0 ? PS : next
      return args.includes('43') ? { code: 0, stdout: `p43\nfcwd\nn${root}\n` } : { code: 1, stdout: '' }
    }), 'yes')
    fs.rmSync(root, { recursive: true })
  })

  scenario('Windows tells no place: no git runs only when a whole list names none, and one that goes on is unknown', async () => {
    const list = (...names: string[]) => ({ code: 0, stdout: names.map(name => `"${name}","42","Console","1","9,000 K"\r\n`).join('') })
    const on = (...answers: Answer[]) => {
      let asked = 0
      return gitRunningIn('C:\\会社', async command => {
        assert.equal(command, 'tasklist')
        return answers[Math.min(asked++, answers.length - 1)]
      }, 'win32')
    }
    const none = list('explorer.exe', 'GitHubDesktop.exe', 'tasklist.exe')
    assert.equal(await on(none), 'no')
    assert.equal(await on(list('git.exe', 'tasklist.exe'), none), 'no', 'it ended')
    assert.equal(await on(list('Git.exe', 'tasklist.exe')), 'unknown')
    assert.equal(await on(list('git-remote-https.exe', 'tasklist.exe')), 'unknown')
    // The window of Git for Windows left open is no git; one typed in it is.
    assert.equal(await on(list('git-bash.exe', 'Git-Cmd.exe', 'tasklist.exe')), 'no')
    assert.equal(await on(list('git-bash.exe', 'git.exe', 'tasklist.exe')), 'unknown')
    for (const [what, answer] of Object.entries({
      'no such command': { code: 'ENOENT', stdout: '' }, 'cut off': { ...none, code: null }, failed: { code: 1, stdout: '' },
      'an empty list': { code: 0, stdout: '' }, 'a part of a list': list('explorer.exe'),
    })) assert.equal(await on(answer), 'unknown', what)
  })

  scenario('a leftover lock on the remote branch is cleared as well', async t => {
    const { world, a } = create(t)
    a.write('y.md', 'a\n')
    fs.mkdirSync(a.path('.git/refs/remotes/origin'), { recursive: true })
    const lock = leaveLock(a, 'refs/remotes/origin/main.lock', OLD)
    ok(await a.sync(), 'a')
    assert.equal(fs.existsSync(lock), false)
    await settleAndCheck(world)
  })

  scenario('a git is seen in a folder registered in other capitals than on disk', async t => {
    const dir = makeTempDir('acb-live-git-')
    const root = path.join(fs.realpathSync.native(dir), 'Company')
    fs.mkdirSync(root)
    const other = path.join(dir, 'company')
    if (!fs.existsSync(other)) return t.skip('this disk tells capitals apart')
    assert.equal(await gitRunningIn(other, async command => (command === 'ps' ? PS : { code: 0, stdout: `p42\nfcwd\nn${root}\n` })), 'yes')
  })

  scenario('a git inside a nested repository works on that repository: it does not hold this one back', async () => {
    const root = fs.realpathSync(makeTempDir('acb-live-git-'))
    fs.mkdirSync(path.join(root, 'clone', '.git'), { recursive: true })
    fs.mkdirSync(path.join(root, 'clone', 'in'))
    const at = (cwd: string) => gitRunningIn(root, async command => (command === 'ps' ? PS : { code: 0, stdout: `p42\nfcwd\nn${cwd}\n` }))
    assert.equal(await at(`${root}/clone/in`), 'no')
    assert.equal(await at(`${root}/plain`), 'yes')
    fs.rmSync(root, { recursive: true })
  })

  scenario('a download-choice change does not read as busy to the private folders it applies', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' } })
    const [a, b] = world.members
    world.createPrivateFolder('秘密', { viewers: ['a', 'b'], editors: ['a', 'b'], files: { 's.md': '0\n' } })
    ok(await a.sync(), 'a')
    ok(await b.sync(), 'b')
    assert.equal((await a.excludeFolder('秘密')).success, true)
    leaveIndexLock(a, OLD, a.path('秘密'))

    // The app's own change is running: it is what called this.
    a.otherGitRunning = true
    const reports = await a.applyPrivateFolderChoices()
    a.otherGitRunning = false

    assert.deepEqual(reports.map(r => [r.path, r.success, r.removed]), [['秘密', true, true]])
  })

  scenario('the sentence fits the failure, and a file named .lock is no lock', () => {
    assert.equal(lockFailureMessage("fatal: Unable to create '/c/.git/index.lock': File exists."), REPOSITORY_BUSY_MESSAGE)
    assert.equal(lockFailureMessage("error: cannot lock ref 'refs/remotes/origin/main': is at abc but expected def"), REPOSITORY_RECORD_MESSAGE)
    assert.equal(lockFailureMessage('error: could not lock config file .git/config: Permission denied'), REPOSITORY_RECORD_MESSAGE)
    assert.equal(lockFailureMessage('error: Your local changes to yarn.lock would be overwritten'), null)
    assert.equal(lockFailureMessage('hook blocked this'), null)
    return Promise.resolve()
  })

  scenario('one that may be in use comes before a stopped rebase: nothing is copied or aborted yet', async t => {
    const { world, a, b } = create(t)
    await stoppedRebase(a, b)
    a.write('x.md', '止まっている間に直した内容\n')
    const lock = leaveIndexLock(a, 1000)

    a.mayLeaveOperation = true
    const out = await a.sync()

    assert.equal(out.result.error, REPOSITORY_BUSY_MESSAGE)
    assert.deepEqual(a.backups(), [])
    assert.ok(stopped(a))

    a.mayLeaveOperation = false
    fs.rmSync(lock)
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })

  scenario('in a read-only private folder it ends in the same plain sentence', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n' } })
    const [a, b] = world.members
    world.createPrivateFolder('秘密', { viewers: ['a', 'b'], editors: ['b'], files: { 's.md': '0\n' } })
    ok(await a.sync(), 'a')
    ok(await b.sync(), 'b')
    const lock = leaveIndexLock(a, 1000, a.path('秘密'))

    const out = await a.sync()

    assert.equal(out.result.success, false)
    assert.equal(out.result.privateFolders?.find(f => f.path === '秘密')?.errorType, 'locked')
    assert.match(String(out.result.error), new RegExp(REPOSITORY_BUSY_MESSAGE))

    fs.rmSync(lock)
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })

  scenario('does not hold 自動で受け取る back once it is old; a young one still does', async t => {
    const { world, a, b } = create(t)
    b.write('y.md', 'b\n')
    ok(await b.sync(), 'b')

    a.mayLeaveOperation = true
    const lock = leaveIndexLock(a, 1000)
    const held = await a.autoSync('receive')
    assert.deepEqual(held, { status: 'received', result: { success: true, received: 0, heldBack: 1, waits: [{ reason: 'repository-busy', folder: '' }] } })
    assert.ok(fs.existsSync(lock))
    a.mayLeaveOperation = false

    leaveIndexLock(a, OLD)
    const answer = await a.autoSync('receive')
    assert.equal(answer.status === 'received' && answer.result.received, 1)
    assert.equal(a.readText('y.md'), 'b\n')
    await settleAndCheck(world)
  })

  scenario('a lock that appears during the sync ends in the same plain sentence', async t => {
    const { world, a } = create(t)
    a.write('y.md', 'a\n')
    a.mayLeaveOperation = true
    // Something else started git after the check before the run.
    const lock = a.path('.git/index.lock')
    a.beforeCommit = () => fs.writeFileSync(lock, '')
    const out = await a.sync()
    assert.equal(out.result.errorType, 'locked')
    assert.equal(out.result.error, REPOSITORY_BUSY_MESSAGE)

    a.beforeCommit = null
    a.mayLeaveOperation = false
    fs.rmSync(lock)
    ok(await a.sync(), 'a')
    await settleAndCheck(world)
  })
})

describe('closing the app', { concurrency: CONCURRENCY }, () => {
  scenario('waits for the whole sync, not just the moment it was asked', async t => {
    const { a } = create(t)
    a.write('y.md', 'a\n')
    let finished = false
    const running = a.sync().then(out => { finished = true; return out })
    await a.whenIdle()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(finished, true)
    ok(await running, 'a')
  })

  scenario('no automatic run starts while closing waits, and they go on when the member stays', async t => {
    const { world, a, b } = create(t)
    b.write('y.md', 'b\n')
    ok(await b.sync(), 'b')
    await a.whenIdle()

    assert.deepEqual(await a.autoSync('receive'), { status: 'skipped', reason: 'sync-running' })

    a.resumeAutomaticRuns()
    assert.equal((await a.autoSync('receive')).status, 'received')
    assert.equal(a.readText('y.md'), 'b\n')
    await settleAndCheck(world)
  })
})
