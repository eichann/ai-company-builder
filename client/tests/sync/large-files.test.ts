// Step 4 of git:sync: files over the size limit are kept out of what sync
// shares by an anchored, literal line in this computer's .git/info/exclude
// (never the shared .gitignore: a teammate's file at the same path would stop
// syncing; lines older apps wrote there move to the member they belong to —
// client/electron/sync/local-ignores.ts). The scan only
// looks at what git lists (index entries + untracked files no rule ignores)
// and asks git whether a path is already ignored. See
// client/electron/sync/large-files.ts and step 4 in
// .claude/rules/sync.md. The threshold is lowered per world (largeFileThreshold) so no
// scenario writes 100 MB.

import { describe, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { World, privateMarker, ESSENTIAL_GITIGNORE, type Member, type SyncOutcome } from '../sync-harness/world'
import { settleAndCheck } from '../sync-harness/invariants'
import { largeFilePattern } from '../../electron/sync/large-files'

const CONCURRENCY = Number(process.env.SYNC_HARNESS_CONCURRENCY) || 4
const SCENARIO_TIMEOUT_MS = Number(process.env.SYNC_HARNESS_SCENARIO_TIMEOUT_MS) || 10 * 60_000
const scenario = (name: string, fn: (t: TestContext) => Promise<void>) => test(name, { timeout: SCENARIO_TIMEOUT_MS }, fn)

const LIMIT = 4096
const LARGE = Buffer.alloc(LIMIT + 1, 7)
const SMALL = 'small\n'

function ok(outcome: SyncOutcome, who = ''): SyncOutcome {
  assert.equal(outcome.result.success, true, `${who} sync failed: ${JSON.stringify(outcome.result)}`)
  return outcome
}

const serverIgnore = (world: World) => world.serverFile('.gitignore')?.toString('utf-8') ?? ''
/** The member's own large-file lines (.git/info/exclude, managed block). */
const localLines = (m: Member, dir = '') => {
  let text = ''
  try { text = fs.readFileSync(m.path(`${dir ? `${dir}/` : ''}.git/info/exclude`), 'utf-8') } catch { return [] }
  const all = text.split('\n')
  const begin = all.indexOf('# >>> ACB large files (managed by the app, local only) >>>')
  return begin < 0 ? [] : all.slice(begin + 1, all.indexOf('# <<< ACB large files <<<', begin))
}

describe('largeFilePattern', () => {
  test('anchored, literal, unchanged for a plain path with a folder', () => {
    assert.equal(largeFilePattern('media/huge.mov'), 'media/huge.mov', 'the form the old scan wrote (a slash anchors it)')
    assert.equal(largeFilePattern('huge.mov'), '/huge.mov')
    assert.equal(largeFilePattern('[draft] v?.mov'), '/\\[draft] v\\?.mov')
    assert.equal(largeFilePattern('a/*b\\c.mov'), 'a/\\*b\\\\c.mov')
    assert.equal(largeFilePattern('#tag.mov'), '/\\#tag.mov')
    assert.equal(largeFilePattern('!bang/x.mov'), '\\!bang/x.mov')
    assert.equal(largeFilePattern('trail.mov  '), '/trail.mov\\ \\ ')
    assert.equal(largeFilePattern('営業部/動画.mp4'), '営業部/動画.mp4')
  })
})

describe('git:sync large files', { concurrency: CONCURRENCY }, () => {
  scenario('a new large file is ignored (anchored) and never pushed; small files next to it are shared', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], largeFileThreshold: LIMIT, seed: { 'x.md': 'x\n' } })
    const [a, b] = world.members
    a.write('big.bin', LARGE).write('media/huge.mov', LARGE).write('media/small.txt', SMALL).write('sub/big.bin', SMALL)
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.ignoredLargeFiles, ['big.bin', 'media/huge.mov'])
    assert.match(out.result.message ?? '', /（2個の大容量ファイルを同期対象外にしました）/)
    assert.equal(serverIgnore(world), ESSENTIAL_GITIGNORE, 'nothing is written into the shared .gitignore')
    assert.deepEqual(localLines(a), ['/big.bin', 'media/huge.mov'], 'a root file is anchored')
    assert.equal(world.serverFile('big.bin'), null)
    assert.equal(world.serverFile('media/huge.mov'), null)
    assert.equal(world.serverFile('media/small.txt')?.toString(), SMALL)
    assert.equal(world.serverFile('sub/big.bin')?.toString(), SMALL, 'the anchored line does not ignore the same name deeper down')
    assert.ok(a.exists('big.bin') && a.exists('media/huge.mov'), 'kept on disk')
    // Already ignored now: nothing is added again.
    a.write('media/small.txt', 'small v2\n')
    const again = ok(await a.sync(), 'a')
    assert.deepEqual(again.result.ignoredLargeFiles, [])
    assert.deepEqual(localLines(a), ['/big.bin', 'media/huge.mov'])
    ok(await b.sync(), 'b')
    assert.deepEqual(localLines(b), [])
    assert.equal(b.exists('media/huge.mov'), false)
    await settleAndCheck(world)
  })

  scenario('a line that merely contains the path (or a department name) does not count as ignoring it', async t => {
    const gitignore = '.backups/\n.workspace/\nnode_modules/\n.env\n.env.*\n!.env.example\n!.env.sample\n**/.personal/*\n!**/.personal/.gitignore\n' +
      '# data.mp4 lives on the NAS\n/a.mp4\n営業部/old/video.mp4\n'
    const world = World.create(t, { members: [{ name: 'a' }], largeFileThreshold: LIMIT, gitignore, seed: { '営業部/提案.md': '提案\n' } })
    const [a] = world.members
    a.write('data.mp4', LARGE).write('営業部/new.mp4', LARGE).write('営業部/memo.md', SMALL)
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.ignoredLargeFiles, ['data.mp4', '営業部/new.mp4'])
    assert.equal(world.serverFile('data.mp4'), null)
    assert.equal(world.serverFile('営業部/new.mp4'), null, 'the old substring test skipped every file under 営業部')
    assert.equal(world.serverFile('営業部/memo.md')?.toString(), SMALL)
    assert.deepEqual(localLines(a), ['/data.mp4', '営業部/new.mp4'])
    assert.equal(serverIgnore(world), gitignore)
    await settleAndCheck(world)
  })

  scenario('glob and comment characters in a name are written literally', async t => {
    const world = World.create(t, { members: [{ name: 'a' }], largeFileThreshold: LIMIT, seed: { 'x.md': 'x\n' } })
    const [a] = world.members
    // A Windows disk holds no `?` or `*`, and drops a name's last space.
    const names = process.platform === 'win32' ? ['[draft] v.mov', '#tag.mov', '!bang.mov'] : ['[draft] v?.mov', '#tag.mov', '!bang.mov', 'sub/a*b.mov', 'trail.mov ']
    for (const n of names) a.write(n, LARGE)
    // What the unescaped patterns would have matched instead:
    a.write('d vx.mov', SMALL).write('sub/aXYZb.mov', SMALL)
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.ignoredLargeFiles, [...names].sort())
    for (const n of names) {
      // --no-index: a pathspec with glob characters would otherwise match the tracked sibling
      assert.equal(a.git(['check-ignore', '--no-index', '--', n]).replace(/\n$/, ''), n, `${n} ignored`)
      assert.equal(world.serverFile(n), null, `${n} not pushed`)
    }
    assert.equal(world.serverFile('d vx.mov')?.toString(), SMALL)
    assert.equal(world.serverFile('sub/aXYZb.mov')?.toString(), SMALL)
    await settleAndCheck(world)
  })

  scenario('a tracked large file gets its line once and stays shared (as before)', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], largeFileThreshold: LIMIT, seed: { '営業部/動画.mp4': LARGE, 'x.md': 'x\n' } })
    const [a, b] = world.members
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.ignoredLargeFiles, ['営業部/動画.mp4'])
    assert.deepEqual(localLines(a), ['営業部/動画.mp4'])
    assert.ok(world.serverFile('営業部/動画.mp4')?.equals(LARGE), 'still tracked on the server')
    a.write('x.md', 'x2\n')
    assert.deepEqual(ok(await a.sync(), 'a').result.ignoredLargeFiles, [], 'not added twice')
    // Each member keeps their own line; the shared .gitignore never changes.
    assert.deepEqual(ok(await b.sync(), 'b').result.ignoredLargeFiles, ['営業部/動画.mp4'])
    assert.deepEqual(ok(await b.sync(), 'b').result.ignoredLargeFiles, [])
    assert.equal(serverIgnore(world), ESSENTIAL_GITIGNORE)
    assert.ok(b.read('営業部/動画.mp4').equals(LARGE))
    await settleAndCheck(world)
  })

  scenario('a large file in a shared folder that has a stray .git ("keep sharing") is still ignored', async t => {
    const world = World.create(t, { members: [{ name: 'a' }], largeFileThreshold: LIMIT, seed: { 'shared/a.md': 'a\n' } })
    const [a] = world.members
    a.initNestedRepo('shared', { 'inner.md': 'inner\n' }).willAnswer('sharedNestedRepo', 'keep-sharing')
    a.write('shared/big.bin', LARGE)
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.ignoredLargeFiles, ['shared/big.bin'])
    assert.equal(a.exists('shared/.git'), false, 'answered: remove the .git and share')
    assert.equal(world.serverFile('shared/big.bin'), null)
    assert.equal(world.serverFile('shared/inner.md')?.toString(), 'inner\n')
    await settleAndCheck(world)
  })

  scenario('a large file inside a nested repo kept on this computer is never named in the shared .gitignore', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], largeFileThreshold: LIMIT })
    const [a, b] = world.members
    const before = world.serverFile('.gitignore')?.toString()
    a.initNestedRepo('ext-tool', { 'inner.md': 'inner\n' })
    a.write('ext-tool/model.bin', LARGE).write('top.bin', LARGE)
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.dialogs.map(d => [d.kind, d.answer]), [['externalNestedRepo', 'exclude']])
    assert.deepEqual(out.result.ignoredLargeFiles, ['top.bin'], 'the kept-local repository is already ignored when the scan runs')
    assert.equal(serverIgnore(world), before)
    assert.deepEqual(localLines(a), ['/top.bin'])
    ok(await b.sync(), 'b')
    await settleAndCheck(world)
  })

  scenario('.workspace, .backups, node_modules and a private folder are never scanned into the company .gitignore', async t => {
    const world = World.create(t, {
      members: [{ name: 'reader' }, { name: 'other' }],
      largeFileThreshold: LIMIT,
      departments: ['人事'],
      seed: { '人事/規程.md': '規程\n' },
    })
    const HR = '人事/評価'
    world.createPrivateFolder(HR, { viewers: ['reader'], files: { '評価表.md': `${privateMarker('scope-private-1')}\n` } })
    const reader = world.member('reader')
    ok(await reader.sync(), 'reader')
    for (const rel of ['.workspace/big.bin', '.backups/big.bin', '人事/.workspace/big.bin', 'node_modules/big.bin']) {
      fs.mkdirSync(reader.path(rel.replace(/\/[^/]+$/, '')), { recursive: true })
      fs.writeFileSync(reader.path(rel), LARGE)
    }
    reader.write(`${HR}/big.bin`, LARGE)
    const out = ok(await reader.sync(), 'reader')
    assert.deepEqual(out.result.ignoredLargeFiles, [])
    const ignore = serverIgnore(world)
    assert.doesNotMatch(ignore, /big\.bin|評価|Auto-ignored: Large/)
    assert.doesNotMatch(world.scopeFile(HR, '.gitignore')?.toString() ?? '', /big\.bin/)
    assert.deepEqual(localLines(reader, HR), ['/big.bin'], 'ignored in the private folder\'s own clone instead')
    assert.deepEqual(localLines(reader), [])
    assert.equal(world.scopeFile(HR, 'big.bin'), null)
    await settleAndCheck(world)
  })

  scenario('partial-clone member: the scan downloads nothing', async t => {
    const world = World.create(t, {
      members: [{ name: 'a' }],
      largeFileThreshold: LIMIT,
      departments: ['営業部', '開発部'],
      seed: { '営業部/提案書.md': 'sales\n', '開発部/設計.md': 'dev\n', '開発部/demo.mp4': LARGE },
    })
    const p = await world.addPartialMember('p', { departments: ['営業部'] })
    const missingBefore = p.missingObjects()
    assert.ok(missingBefore.size > 0, 'the partial member lacks 開発部\'s blobs')
    p.write('営業部/huge.bin', LARGE).write('営業部/memo.md', SMALL).write('開発部/new-huge.bin', LARGE)
    const out = ok(await p.sync(), 'p')
    assert.deepEqual(out.result.ignoredLargeFiles, ['営業部/huge.bin', '開発部/new-huge.bin'])
    const missingAfter = p.missingObjects()
    assert.deepEqual([...missingBefore].filter(o => !missingAfter.has(o)), [], 'no blob was fetched')
    assert.equal(world.serverFile('営業部/huge.bin'), null)
    assert.equal(world.serverFile('開発部/new-huge.bin'), null)
    assert.equal(world.serverFile('営業部/memo.md')?.toString(), SMALL)
    assert.ok(p.exists('開発部/new-huge.bin'), 'ignored, so left where it is (as before)')
    await settleAndCheck(world)
  })

  // Lines older apps wrote into the shared .gitignore (`# Auto-ignored: Large
  // files` sections) move to the member whose file it is, before anything is
  // staged; a line for a file this computer does not have stays.
  scenario('a large-file line an older app wrote moves to its member\'s computer; a teammate\'s line stays until theirs moves', async t => {
    const legacy = `${ESSENTIAL_GITIGNORE}\n# Auto-ignored: Large files (>100MB)\n/a.bin\n営業部/b.mov\n/gone.bin\n`
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], largeFileThreshold: LIMIT, gitignore: legacy, seed: { '営業部/提案.md': '提案\n' } })
    const [a, b, c] = world.members
    a.write('a.bin', LARGE)
    b.write('営業部/b.mov', LARGE)
    const out = ok(await a.sync(), 'a')
    assert.deepEqual(out.result.ignoredLargeFiles, [], 'already ignored: not counted again')
    assert.deepEqual(localLines(a), ['/a.bin'])
    assert.equal(serverIgnore(world), `${ESSENTIAL_GITIGNORE}\n# Auto-ignored: Large files (>100MB)\n営業部/b.mov\n/gone.bin\n`, 'only a\'s own line left the shared file')
    assert.equal(world.serverFile('a.bin'), null, 'never shared on the way')
    ok(await b.sync(), 'b')
    assert.deepEqual(localLines(b), ['営業部/b.mov'])
    assert.equal(world.serverFile('営業部/b.mov'), null)
    // Two removals of neighbouring lines meet in the union merge, which keeps
    // both sides (the accepted trade-off, gitignore-merge.ts): a line can come
    // back; its member moves it again at the next sync, and it stays ignored throughout.
    ok(await a.sync(), 'a')
    ok(await b.sync(), 'b')
    assert.equal(serverIgnore(world), `${ESSENTIAL_GITIGNORE}\n# Auto-ignored: Large files (>100MB)\n/gone.bin\n`, 'a line for a file nobody here has stays')
    assert.deepEqual(localLines(a), ['/a.bin'])
    assert.deepEqual(localLines(b), ['営業部/b.mov'])
    ok(await c.sync(), 'c')
    assert.deepEqual(localLines(c), [])
    assert.ok(a.exists('a.bin') && b.exists('営業部/b.mov'), 'kept on disk')
    await settleAndCheck(world)
  })

  scenario('a teammate who has a large file at the same path copies the line before the pull that removes it', async t => {
    const legacy = `${ESSENTIAL_GITIGNORE}\n# Auto-ignored: Large files (>100MB)\n/same.bin\n`
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], largeFileThreshold: LIMIT, gitignore: legacy })
    const [a, b] = world.members
    a.write('same.bin', LARGE)
    b.write('same.bin', Buffer.alloc(LIMIT + 9, 3)).write('note.md', 'b\n')
    ok(await a.sync(), 'a')
    assert.doesNotMatch(serverIgnore(world), /same\.bin/)
    // b's copy of the shared file still has the line when b's sync starts.
    ok(await b.sync(), 'b')
    assert.deepEqual(localLines(b), ['/same.bin'])
    assert.equal(world.serverFile('same.bin'), null, 'neither member\'s large file was shared')
    assert.equal(world.serverFile('note.md')?.toString(), 'b\n')
    await settleAndCheck(world)
  })

  scenario('a teammate shares a file at the path of a large file kept on this computer: the pull does not lose this computer\'s version', async t => {
    const world = World.create(t, { members: [{ name: 'a' }, { name: 'b' }], largeFileThreshold: LIMIT, seed: { 'x.md': 'x\n' } })
    const [a, b] = world.members
    a.write('media/clip.mov', LARGE)
    assert.deepEqual(ok(await a.sync(), 'a').result.ignoredLargeFiles, ['media/clip.mov'])
    b.write('media/clip.mov', SMALL)
    ok(await b.sync(), 'b')
    assert.equal(world.serverFile('media/clip.mov')?.toString(), SMALL, 'the line no longer stops a teammate\'s file')
    const out = ok(await a.sync(), 'a')
    assert.match(out.result.message ?? '', /このPCだけに置いていた大きなファイルと同じ名前のファイルを、ほかのメンバーが共有したため、このPCにあった版をバックアップに保存しました（1件）（タイトルバーの［バックアップ履歴］で見られます）/)
    const [backup] = a.backups().filter(x => x.metadata.reason === 'large_file_overwrite')
    assert.ok(backup, 'backed up before the pull')
    assert.deepEqual(backup.metadata.files, ['media/clip.mov'])
    assert.ok(fs.readFileSync(path.join(a.dir, '.backups', backup.folder, 'media/clip.mov')).equals(LARGE))
    assert.equal(a.read('media/clip.mov').toString(), SMALL)
    await settleAndCheck(world)
  })
})
