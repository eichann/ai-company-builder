// What git says must have arrived whole before sync acts on it (electron/sync/git-factory.ts). Two ways a computer under
// load answers — git's list comes after its end, or git is ended half-way — in the places where taking "nothing" for an
// answer would send or replace something: a file too large to share, a stopped sync, a private folder made public, and
// one the member may only read. Late: everything goes as usual. Cut: nothing is sent or replaced, and the next sync does it.

import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { World, privateMarker, type Member, type SyncOutcome } from '../sync-harness/world'
import { settleAndCheck } from '../sync-harness/invariants'
import { LARGE_FILES_UNKNOWN_MESSAGE, madePublicWaitingMessage, PRIVATE_FOLDER_UNKNOWN_MESSAGE } from '../../shared/sync-notice-text'

const CONCURRENCY = Number(process.env.SYNC_HARNESS_CONCURRENCY) || 4
const scenario = (name: string, fn: (t: TestContext) => Promise<void>) => test(name, { timeout: 10 * 60_000 }, fn)
const ok = (o: SyncOutcome): SyncOutcome => { assert.equal(o.result.success, true, JSON.stringify(o.result)); return o }

/** Every kept copy named `file`, in the company's backups and the private ones. */
function kept(m: Member, file: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      if (e.isDirectory()) walk(path.join(dir, e.name))
      else if (e.name === file) found.push(fs.readFileSync(path.join(dir, e.name), 'utf-8'))
    }
  }
  walk(m.path('.backups'))
  walk(m.path('.git/acb-private-backups'))
  return found
}

/** The question which server the private folder at `folder` belongs to. */
const serverOf = (m: Member, folder: string) => (args: string[], dir: string) => args.includes('remote.origin.url') && path.resolve(dir) === path.resolve(m.path(folder))

const EDIT = '送っていない編集\n'

/** A world where a sync is about to replace the member's unsent edit of `file`. */
const REPLACING: Record<string, (t: TestContext) => Promise<{ world: World; m: Member; file: string }>> = {
  'a sync that stopped half-way': async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], seed: { 'x.md': '0\n', 'y.md': 'y\n' } })
    const [m, b] = world.members
    b.write('x.md', 'b\n')
    ok(await b.sync())
    m.write('x.md', 'a\n')
    m.git(['commit', '-qam', 'local work'])
    m.git(['fetch', '-q', 'origin'])
    assert.throws(() => m.git(['rebase', 'origin/main']))
    m.write('x.md', EDIT)
    return { world, m, file: 'x.md' }
  },
  'a private folder made public': async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }] })
    const folder = world.createPrivateFolder('人事', { viewers: ['a', 'b'], editors: ['a', 'b'], files: { 'x.md': 'v1\n' } })
    const [m] = world.members
    ok(await m.sync())
    m.write('人事/x.md', `${privateMarker(folder)}\n${EDIT}`)
    world.makePublic('人事')
    return { world, m, file: '人事/x.md' }
  },
  'a private folder the member may only read': async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }] })
    const folder = world.createPrivateFolder('役員', { viewers: ['a', 'b'], editors: ['b'], files: { 'x.md': 'v1\n' } })
    const [m] = world.members
    ok(await m.sync())
    m.write('役員/x.md', `${privateMarker(folder)}\n${EDIT}`)
    return { world, m, file: '役員/x.md' }
  },
}

describe('git:sync acts only on whole answers of git', { concurrency: CONCURRENCY }, () => {
  scenario('a file too large to share is found when the lists come late; when they are cut off, nothing is sent and the next sync does it', async t => {
    const world = World.create(t, { members: [{ name: 'a' }], largeFileThreshold: 4096, seed: { 'x.md': 'x\n' } })
    const [a] = world.members
    a.write('late.bin', Buffer.alloc(5000, 1)).listsThrough(1500) // longer than the other scenarios hold this process
    assert.deepEqual(ok(await a.sync()).result.ignoredLargeFiles, ['late.bin'])

    a.write('cut.bin', Buffer.alloc(5000, 2)).write('new.md', 'n\n').listsThrough('cut')
    const before = world.serverHead()
    assert.equal((await a.sync()).result.success, false)
    assert.equal(world.serverHead(), before)

    const lists = (args: string[]) => args.includes('ls-files') && args.includes('--others')
    a.listsThrough(null).failNextRaw(lists, 'unreadable')
    assert.equal((await a.sync()).result.error, LARGE_FILES_UNKNOWN_MESSAGE)
    assert.equal(world.serverHead(), before)

    assert.deepEqual(ok(await a.sync()).result.ignoredLargeFiles, ['cut.bin'])
    assert.equal(world.serverFile('cut.bin'), null)
    assert.equal(world.serverFile('new.md')?.toString(), 'n\n')
    await settleAndCheck(world)
  })

  scenario('a new file whose size cannot be read stays here this time, the rest is sent, and the next sync looks again', async t => {
    const world = World.create(t, { members: [{ name: 'a' }], seed: { 'x.md': 'x\n' } })
    const [a] = world.members
    a.write('busy.md', 'b\n').write('new.md', 'n\n')
    const real = fs.promises.stat
    const stat = t.mock.method(fs.promises, 'stat', ((file: fs.PathLike, ...rest: []) =>
      file === a.path('busy.md') ? Promise.reject(Object.assign(new Error('too many open files'), { code: 'EMFILE' })) : real(file, ...rest)) as typeof real)
    a.failNextRaw(args => args.includes('ls-tree') && args.some(arg => arg.includes('busy.md')), 'unreadable')
    assert.equal((await a.sync()).result.error, LARGE_FILES_UNKNOWN_MESSAGE, 'new or shared already: unknown, so nothing is sent')
    a.failNextRaw(args => args.includes('--diff-filter=AMT'), 'unreadable')
    assert.equal((await a.sync()).result.success, false, 'what was staged is unknown, so nothing is sent')
    assert.equal(world.serverFile('new.md'), null)
    assert.match(ok(await a.sync()).result.message ?? '', /1件の新しいファイルは大きさを読み取れなかったため、まだ共有していません/)
    assert.equal(world.serverFile('busy.md'), null)
    assert.equal(world.serverFile('new.md')?.toString(), 'n\n')
    stat.mock.restore()
    ok(await a.sync())
    assert.equal(world.serverFile('busy.md')?.toString(), 'b\n')
    await settleAndCheck(world)
  })

  scenario('a private folder made public stays as it is while git cannot say what changed in it', async t => {
    const { world, m, file } = await REPLACING['a private folder made public'](t)
    m.failNextRaw(args => args.includes('status'), 'unreadable')
    assert.equal((await m.sync()).result.error, madePublicWaitingMessage('人事'))
    assert.ok(m.readText(file).endsWith(EDIT), 'still as the member left it')
    ok(await m.sync())
    assert.ok(kept(m, path.basename(file)).some(text => text.endsWith(EDIT)), 'a copy is kept')
    await settleAndCheck(world)
  })

  scenario('a private folder made public: edits recorded here and not sent count too, and none is replaced while git cannot name them', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }] })
    const folder = world.createPrivateFolder('人事', { viewers: ['a', 'b'], editors: ['a', 'b'], files: { 'x.md': 'v1\n' } })
    const [m] = world.members
    ok(await m.sync())
    const text = `${privateMarker(folder)}\n${EDIT}`
    m.write('人事/x.md', text).git(['-C', '人事', 'commit', '-qam', 'recorded, not sent'])
    world.makePublic('人事')
    m.failNextRaw(args => args.includes('origin/main') && args.includes('HEAD') && args.includes('diff'), 'unreadable')
    assert.equal((await m.sync()).result.error, madePublicWaitingMessage('人事'))
    assert.equal(m.readText('人事/x.md'), text, 'still as the member left it')
    ok(await m.sync())
    assert.ok(kept(m, 'x.md').includes(text), 'a copy is kept')
    await settleAndCheck(world)
  })

  scenario('a private folder made public, not handed over: whether the server has it in its tree is never guessed', async t => {
    const { world, m, file } = await REPLACING['a private folder made public'](t)
    m.failNextRaw(args => args.includes('status'), 'unreadable')
    m.failNextRaw(args => args.includes('ls-tree') && args.includes('-z') && args.some(arg => arg.includes('人事')), 'unreadable')
    assert.equal((await m.sync()).result.success, false)
    assert.ok(m.readText(file).endsWith(EDIT), 'still as the member left it')
    ok(await m.sync())
    assert.ok(kept(m, path.basename(file)).some(text => text.endsWith(EDIT)), 'a copy is kept')
    await settleAndCheck(world)
  })

  scenario('a read-only private folder whose copy here stopped before its first commit is completed by the next sync', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }] })
    world.createPrivateFolder('役員', { viewers: ['a', 'b'], editors: ['b'], files: { 'x.md': 'v1\n' } })
    const [m] = world.members
    ok(await m.sync())
    m.git(['-C', '役員', 'update-ref', '-d', 'HEAD'])
    for (const f of ['.git/index', 'x.md', '.gitignore']) fs.rmSync(m.path(`役員/${f}`))
    ok(await m.sync())
    assert.equal(m.readText('役員/x.md'), 'v1\n')
    await settleAndCheck(world)
  })

  scenario('another app\'s lock file that was staged is not sent while git cannot say whether it is new', async t => {
    const world = World.create(t, { members: [{ name: 'a' }], seed: { 'x.md': 'x\n' } })
    const [a] = world.members
    a.write('~$表.xlsx', 'lock').write('new.md', 'n\n').git(['add', '-f', '~$表.xlsx'])
    a.failNextRaw(args => args.includes('--diff-filter=A'), 'unreadable')
    assert.equal((await a.sync()).result.success, false)
    assert.equal(world.serverFile('new.md'), null)
    ok(await a.sync())
    assert.equal(world.serverFile('new.md')?.toString(), 'n\n')
    assert.equal(world.serverFile('~$表.xlsx'), null)
    await settleAndCheck(world)
  })

  scenario('a private folder made public is handed over only once git says whose repository is there', async t => {
    const { world, m, file } = await REPLACING['a private folder made public'](t)
    m.failNextRaw(serverOf(m, '人事'), 'unreadable')
    assert.equal((await m.sync()).result.error, madePublicWaitingMessage('人事'))
    assert.ok(m.readText(file).endsWith(EDIT), 'still as the member left it')
    ok(await m.sync())
    assert.ok(!m.exists('人事/.git'), 'it syncs with the company folder now')
    assert.ok(kept(m, path.basename(file)).some(text => text.endsWith(EDIT)), 'a copy is kept')
    m.write('人事/after.md', 'shared again\n')
    ok(await m.sync())
    assert.equal(world.serverFile('人事/after.md')?.toString(), 'shared again\n')
    await settleAndCheck(world)
  })

  scenario('a private folder git cannot say the server of is neither moved away nor downloaded again; the next sync goes on', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }] })
    const folder = world.createPrivateFolder('人事', { viewers: ['a', 'b'], editors: ['a', 'b'], files: { 'x.md': 'v1\n' } })
    const [m] = world.members
    ok(await m.sync())
    const text = `${privateMarker(folder)}\n${EDIT}`
    m.write('人事/x.md', text).failNextRaw(serverOf(m, '人事'), 'unreadable')
    const said = (await m.sync()).result.error ?? ''
    assert.ok(said.startsWith(`非公開フォルダ『人事』を同期できませんでした。\n${PRIVATE_FOLDER_UNKNOWN_MESSAGE}`), said)
    assert.equal(m.readText('人事/x.md'), text)
    assert.ok(m.exists('人事/.git'))
    ok(await m.sync())
    assert.equal(m.readText('人事/x.md'), text)
    assert.deepEqual(kept(m, 'x.md'), [], 'nothing was moved aside')
    await settleAndCheck(world)
  })

  scenario('a private folder no longer readable stays listed until git says whose repository is there, then it goes', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }] })
    world.createPrivateFolder('役員', { viewers: ['a', 'b'], editors: ['b'], files: { 'x.md': 'v1\n' } })
    const [m] = world.members
    ok(await m.sync())
    world.revokePrivate('役員', 'a')
    m.failNextRaw(serverOf(m, '役員'), 'unreadable')
    await m.sync()
    assert.deepEqual(ok(await m.sync()).result.lostPrivateFolders, ['役員'])
    assert.ok(!m.exists('役員'))
    await settleAndCheck(world)
  })

  for (const [name, create] of Object.entries(REPLACING)) {
    scenario(`${name}: the unsent edit is kept when git's answers come late`, async t => {
      const { world, m, file } = await create(t)
      ok(await m.listsThrough(400).sync())
      assert.ok(kept(m, path.basename(file)).some(text => text.endsWith(EDIT)), 'a copy is kept')
      m.listsThrough(null)
      await settleAndCheck(world)
    })

    scenario(`${name}: a git status that says nothing at all is not "nothing changed"`, async t => {
      const { world, m, file } = await create(t)
      m.mayLeaveOperation = true
      await m.emptyNextRaw(args => args.includes('status')).sync()
      assert.ok(m.readText(file).endsWith(EDIT), 'still as the member left it')
      m.mayLeaveOperation = false
      ok(await m.sync())
      assert.ok(kept(m, path.basename(file)).some(text => text.endsWith(EDIT)), 'a copy is kept')
      await settleAndCheck(world)
    })

    scenario(`${name}: nothing is replaced when git's answers are cut off; the next sync keeps the edit`, async t => {
      const { world, m, file } = await create(t)
      m.mayLeaveOperation = true
      await m.listsThrough('cut').sync()
      assert.ok(m.readText(file).endsWith(EDIT), 'still as the member left it')
      m.mayLeaveOperation = false
      ok(await m.listsThrough(null).sync())
      assert.ok(kept(m, path.basename(file)).some(text => text.endsWith(EDIT)), 'a copy is kept')
      await settleAndCheck(world)
    })
  }
})
