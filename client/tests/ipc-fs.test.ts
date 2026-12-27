// IPC characterization: the file-system handlers of electron/main.ts
// (fs:*, editor:backupBeforeOverwrite, env:*, dialog:selectDirectory,
// privateFolders:reservedPathRefusal) and the local-file:// protocol, called
// through the real registrations with a fake Electron (tests/ipc-harness).
//
// The logic one level down is tested elsewhere (not-downloaded.ts and
// sparse-paths in sparse-paths.test.ts, the path checker in
// private-folders-sync.test.ts, the backup plan in editor-disk-state.test.ts,
// localFileTarget in local-file-url.test.ts, the watcher in
// company-watcher.test.ts). These tests pin what lives in main.ts itself —
// the allowed-roots check, which refusal each handler applies, and each
// handler's result shape — so splitting main.ts cannot change them silently.
import { test, after, before, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import path from 'node:path'
import { git, loadMain, writeFiles, SERVER_URL, type MainHarness } from './ipc-harness/main-harness.ts'
import { writePrivateScopesCache } from '../electron/sync/private-folders'
import { notDownloadedUserMessage } from '../shared/sparse-paths'
import { localFileUrl } from '../shared/local-file-url'
import { localVideoUrl } from '../shared/video-files'
import { screenPath } from '../shared/pc-path'
import type { ChatSession } from '../shared/chat-history'

let h: MainHarness
let root: string
let outside: string

before(async () => {
  h = await loadMain()
  outside = h.companyDir('outside')
  writeFiles(outside, { 'secret.txt': 'outside' })
  root = h.companyDir('acme')
  // A sibling whose name starts with the root's: must not count as inside.
  writeFiles(`${root}-other`, { 'x.txt': 'sibling' })
  h.fake.openDialogResults.push({ canceled: false, filePaths: [root] })
  // The folder picker is one of the two ways a root becomes allowed.
  assert.equal(await h.invoke('dialog:selectDirectory'), screenPath(root))
  assert.equal(await h.invoke('dialog:selectDirectory'), null) // cancelled
})
after(() => h.shutdown())

const DENIED = 'Access denied: path is outside allowed directories'
const LINK_ESCAPE = 'このファイル（またはフォルダ）は会社フォルダの外を指すリンク（シンボリックリンク）のため、アプリでは開いたり変更したりできません。'

test('every path-taking fs handler refuses paths outside the allowed roots, with its own failure value', async () => {
  writeFiles(root, { 'in.txt': 'inside' })
  const secret = path.join(outside, 'secret.txt')
  const targets = [secret, path.join(root, '..', 'outside', 'secret.txt'), path.join(`${root}-other`, 'x.txt')]
  const inside = path.join(root, 'in.txt')
  const err = { success: false, error: DENIED }
  // [channel, args for an outside target t, expected result]
  const table: Array<[string, (t: string) => unknown[], unknown]> = [
    ['fs:readDirectory', t => [path.dirname(t)], []],
    ['fs:readDirectoryTree', t => [path.dirname(t)], []],
    ['fs:readFile', t => [t], null],
    ['fs:readFileBinary', t => [t], null],
    ['fs:writeFile', t => [t, 'pwned'], false],
    ['fs:createDirectory', t => [path.join(path.dirname(t), 'new-dir')], false],
    ['fs:exists', t => [t], false],
    ['fs:stat', t => [t], { success: false }],
    ['fs:delete', t => [t], err],
    ['fs:rename', t => [t, path.join(root, 'stolen.txt')], err],
    ['fs:rename', t => [inside, t], err],
    ['fs:move', t => [t, path.join(root, 'stolen.txt')], err],
    ['fs:move', t => [inside, t], err],
    ['fs:copy', t => [t, path.join(root, 'stolen.txt')], err],
    ['fs:copy', t => [inside, t], err],
    // The source of a Finder drop is outside by design; only the destination is checked.
    ['fs:copyFromExternal', t => [inside, t], err],
    ['fs:watch', t => [path.dirname(t)], err],
    ['fs:unwatch', t => [path.dirname(t)], err],
    ['env:status', t => [path.dirname(t)], err],
    ['env:update', t => [path.dirname(t), { A: '1' }], err],
    ['editor:backupBeforeOverwrite', t => [path.dirname(t), t], err],
    ['editor:backupBeforeOverwrite', t => [root, t], err],
    ['privateFolders:reservedPathRefusal', t => [t], null],
    ['fs:openVideo', t => [t.replace(/\.txt$/, '.mp4')], err],
    ['fs:openDocument', t => [t.replace(/\.txt$/, '.docx')], err],
  ]
  for (const t of targets) {
    fs.writeFileSync(t.replace(/\.txt$/, '.mp4'), 'video')
    fs.writeFileSync(t.replace(/\.txt$/, '.docx'), office(WORD))
    for (const [channel, args, expected] of table) {
      assert.deepEqual(await h.invoke(channel, ...args(t)), expected, `${channel} ${path.relative(h.base, t)}`)
    }
    assert.throws(() => h.send('fs:startDrag', t), new RegExp(DENIED))
  }
  // Nothing outside was touched, nothing was pulled in.
  assert.equal(fs.readFileSync(secret, 'utf-8'), 'outside')
  assert.equal(fs.readFileSync(path.join(`${root}-other`, 'x.txt'), 'utf-8'), 'sibling')
  assert.deepEqual(fs.readdirSync(outside).filter(n => !/\.(mp4|docx)$/.test(n)), ['secret.txt'])
  assert.deepEqual(h.fake.openedPaths, [], 'no video or document outside was handed to another app')
  for (const t of targets) for (const kind of ['.mp4', '.docx']) fs.rmSync(t.replace(/\.txt$/, kind), { force: true })
  assert.equal(fs.existsSync(path.join(root, 'stolen.txt')), false)
  assert.equal(fs.readFileSync(inside, 'utf-8'), 'inside')
})

// Security review 2026-12-13 #13: any path a screen named became a root, so the file IPC (and a consultation through
// it) could reach any folder — another account's company folder included — and every root outlived a sign-out.
test('roots: a screen naming a path adds no new root; a remembered company folder opens only for the signed-in account\'s own company', async () => {
  const later = h.companyDir('later')
  writeFiles(later, { 'a.txt': 'a' })
  for (const bad of [undefined, '', 42, later]) assert.deepEqual(await h.invoke('fs:registerAllowedRoot', bad), { success: false })
  assert.equal(await h.invoke('fs:readFile', path.join(later, 'a.txt')), null)
  // Inside a folder picked in the dialog (a company folder made there just now): fine.
  await h.allowRoot(later)
  fs.mkdirSync(path.join(later, 'made'))
  assert.deepEqual(await h.invoke('fs:registerAllowedRoot', path.join(later, 'made')), { success: true })

  const mine = h.companyDir('remembered-mine')
  git(h.base, mine, ['init', '-q'])
  git(h.base, mine, ['remote', 'add', 'origin', `${SERVER_URL}/api/git-http/co-f.git`])
  writeFiles(mine, { 'a.txt': 'mine' })
  const otherCompany = h.companyDir('remembered-other')
  git(h.base, otherCompany, ['init', '-q'])
  git(h.base, otherCompany, ['remote', 'add', 'origin', `${SERVER_URL}/api/git-http/co-x.git`])
  const plain = h.companyDir('remembered-plain')
  // Not signed in: nothing opens.
  assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-f', mine)).success, false)

  const user = { id: 'u-f', email: 'f@example.com', name: 'F' }
  h.server.on('POST', '/api/auth/sign-in/email', { json: { user }, headers: { 'Set-Cookie': 'better-auth.session_token=f.sig; Path=/; HttpOnly' } })
  h.server.on('GET', '/api/me', { json: { success: true, data: user } })
  h.server.on('GET', '/api/companies', { json: { success: true, data: [{ id: 'co-f' }] } })
  h.server.on('GET', '/api/companies/co-f', { json: { success: true, data: { id: 'co-f', folderKind: 'git' } } })
  h.server.on('POST', '/api/auth/sign-out', { json: { success: true } })
  await h.invoke('auth:signIn', user.email, 'pw', SERVER_URL)
  await h.invoke('auth:getSession')
  assert.equal(await h.invoke('fs:readFile', path.join(later, 'a.txt')), null, 'the folders picked before this account signed in are gone')
  for (const [companyId, folder] of [['co-x', otherCompany], ['co-f', otherCompany], ['co-f', plain], ['co-f', 'relative/path'], ['../x', mine]]) {
    assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', companyId, folder)).success, false, `${companyId} ${folder}`)
  }
  assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-f', mine), { success: true })
  assert.equal(await h.invoke('fs:readFile', path.join(mine, 'a.txt')), 'mine')
  await h.invoke('auth:signOut')
  assert.equal(await h.invoke('fs:readFile', path.join(mine, 'a.txt')), null, 'a sign-out leaves no folder reachable')
  await h.allowRoot(root)
})

// Codex review 2026-12-13 #2 #5: a company without the shared folder took any folder as its own, and an open still on
// its way when the account signed out brought the folder back for whoever came next.
test('roots: a working folder opens again only for the account that chose it, and never after a sign-out on the way', async () => {
  h.server.on('GET', '/api/companies/co-n', { json: { success: true, data: { id: 'co-n', folderKind: 'none' } } })
  h.server.on('GET', '/api/companies/co-n/departments', { json: { success: true, data: [] } })
  const parent = h.companyDir('working-parent')
  const folder = path.join(parent, '作業')
  await h.signInAs('u-chooser', ['co-n'])
  fs.mkdirSync(folder, { recursive: true })
  writeFiles(folder, { 'a.txt': 'work' })
  assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-n', folder)).success, false, 'never chosen: not this account\'s')
  await h.allowRoot(parent)
  assert.deepEqual(await h.invoke('companySetup:openWorkingFolder', folder, 'co-n'), { success: true })
  await h.signInAs('u-someone-else', ['co-n'])
  assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-n', folder)).success, false, 'another account never chose it')
  await h.signInAs('u-chooser', ['co-n'])
  assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-n', folder), { success: true })
  assert.equal(await h.invoke('fs:readFile', path.join(folder, 'a.txt')), 'work')

  // An open waiting on the server when the account signs out.
  await h.signInAs('u-chooser', ['co-n'])
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  h.server.on('GET', '/api/companies/co-n', async () => { await held; return { json: { success: true, data: { id: 'co-n', folderKind: 'none' } } } })
  const before = h.server.to('/api/companies/co-n').length
  const opening = h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-n', folder)
  // The account and the folder were checked; the company's kind is still being asked.
  while (h.server.to('/api/companies/co-n').length === before) await new Promise(resolve => setImmediate(resolve))
  await h.invoke('auth:signOut')
  release()
  assert.equal((await opening).success, false)
  assert.equal(await h.invoke('fs:readFile', path.join(folder, 'a.txt')), null, 'nothing reachable after the sign-out')
  h.server.on('GET', '/api/companies/co-n', { json: { success: true, data: { id: 'co-n', folderKind: 'none' } } })
  await h.allowRoot(root)
})

test('roots: a working folder chosen under one sign-in is never opened, nor remembered, under the next', async () => {
  h.server.on('GET', '/api/companies/co-p/departments', { json: { success: true, data: [] } })
  const parent = h.companyDir('pinned-parent')
  const folder = path.join(parent, '作業')
  writeFiles(folder, { 'a.txt': 'work' })
  await h.signInAs('u-pin-a', ['co-p'])
  await h.allowRoot(parent)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  h.server.on('GET', '/api/companies/co-p', async () => { await held; return { json: { success: true, data: { id: 'co-p', folderKind: 'none' } } } })
  const before = h.server.to('/api/companies/co-p').length
  const opening = h.invoke<{ success: boolean }>('companySetup:openWorkingFolder', folder, 'co-p')
  while (h.server.to('/api/companies/co-p').length === before) await new Promise(resolve => setImmediate(resolve))
  await h.signInAs('u-pin-b', ['co-p'])
  release()
  assert.equal((await opening).success, false)
  assert.equal(await h.invoke('fs:readFile', path.join(folder, 'a.txt')), null, 'not reachable for the next account')
  h.server.on('GET', '/api/companies/co-p', { json: { success: true, data: { id: 'co-p', folderKind: 'none' } } })
  assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-p', folder)).success, false, 'nor remembered as its own')
  await h.invoke('auth:signOut')
  await h.allowRoot(root)
})

// Codex review 2026-12-13 round 2 #4 #6: before the update no account's folders were remembered and the history of a
// company without the shared folder had no owner. The first account signed in after the update keeps both; any other
// account gets the new rules.
test('the update: the account that used this computer before keeps its working folder and history; another gets neither', async () => {
  const history = (companyId: string, title: string) => {
    const session: ChatSession = {
      id: `old-${companyId}`, companyId, title, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      messages: [{ id: 'm1', role: 'user', content: '前から', timestamp: '2026-01-01T00:00:00Z' }],
    }
    writeFiles(path.join(h.userData, 'chat-history'), { [`${companyId}.json`]: JSON.stringify({ sessions: [session], deletedSessionIds: [] }) })
  }
  for (const c of ['co-u1', 'co-u2']) {
    h.server.on('GET', `/api/companies/${c}`, { json: { success: true, data: { id: c, folderKind: 'none' } } })
    h.server.on('GET', `/api/companies/${c}/departments`, { json: { success: true, data: [] } })
  }
  const before = h.companyDir('before-update')
  writeFiles(before, { 'a.txt': 'before' })
  history('co-u1', '更新前の相談')
  history('co-u2', 'ほかの人の更新前の相談')
  fs.rmSync(path.join(h.userData, 'account-folders', 'upgrade.json'))
  try {
    await h.signInAs('u-sole', ['co-u1', 'co-u2'])
    assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-u1', before), { success: true }, 'opens again with no extra step')
    assert.equal(await h.invoke('fs:readFile', path.join(before, 'a.txt')), 'before')
    assert.deepEqual((await h.invoke<Array<{ title: string }>>('chatHistory:getSummaries', 'co-u1')).map(x => x.title), ['更新前の相談'])

    await h.signInAs('u-next', ['co-u1', 'co-u2'])
    assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-u1', before)).success, false, 'not the next account\'s')
    const another = h.companyDir('next-account')
    assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-u2', another)).success, false, 'nothing inherited')
    await h.allowRoot(another)
    assert.deepEqual(await h.invoke('companySetup:openWorkingFolder', another, 'co-u2'), { success: true })
    assert.deepEqual(await h.invoke('chatHistory:getSummaries', 'co-u2'), [], 'the history from before the update is not the next account\'s')

    await h.signInAs('u-sole', ['co-u1', 'co-u2'])
    assert.deepEqual(await h.invoke('fs:openCompanyFolder', 'co-u1', before), { success: true }, 'still its own after another account')
    assert.equal((await h.invoke<{ success: boolean }>('fs:openCompanyFolder', 'co-u2', another)).success, false, 'never a folder another account chose')
  } finally {
    fs.writeFileSync(path.join(h.userData, 'account-folders', 'upgrade.json'), JSON.stringify({ owner: null }))
    await h.invoke('auth:signOut')
    await h.allowRoot(root)
  }
})

test('symbolic links: judged by their real location — a link leading out of the company folder is refused, one inside works', async () => {
  // A teammate can commit a link; the member must not read or overwrite
  // ~/.zshrc (or another company's folder) through it.
  const company = h.companyDir('links-co')
  const sibling = h.companyDir('links-sibling') // another registered company
  await h.allowRoot(company)
  await h.allowRoot(sibling)
  writeFiles(company, { 'docs/a.md': 'inside' })
  writeFiles(sibling, { 'b.md': 'sibling' })
  const at = (...p: string[]) => path.join(company, ...p)
  fs.symlinkSync(outside, at('link-out'))
  fs.symlinkSync(path.join(outside, 'secret.txt'), at('secret-link.md'))
  fs.symlinkSync(sibling, at('link-sibling'))
  fs.symlinkSync(path.join('..', '..', 'outside', 'secret.txt'), at('docs', 'relative-out.md')) // relative target
  fs.symlinkSync(path.join(outside, 'not-yet.txt'), at('dangling-out.md')) // writing would create it outside
  fs.symlinkSync('a.md', at('docs', 'link-in.md'))
  fs.symlinkSync(at('docs'), at('docs-link'))
  const nfdLink = at('リンク'.normalize('NFD'))
  fs.symlinkSync(outside, nfdLink)

  const escaping = [
    at('link-out', 'secret.txt'), at('secret-link.md'), at('link-sibling', 'b.md'), at('docs', 'relative-out.md'),
    at('dangling-out.md'), at('link-out', 'new', 'deeper.md'), path.join(nfdLink, 'secret.txt'),
    // Normalization-insensitive volume: the NFC spelling reaches the NFD-named link too.
    ...(process.platform === 'darwin' ? [at('リンク'.normalize('NFC'), 'secret.txt')] : []),
  ]
  const err = { success: false, error: LINK_ESCAPE }
  for (const t of escaping) {
    const where = path.relative(company, t)
    assert.equal(await h.invoke('fs:readFile', t), null, where)
    assert.equal(await h.invoke('fs:readFileBinary', t), null, where)
    assert.equal(await h.invoke('fs:writeFile', t, 'pwned'), false, where)
    assert.equal(await h.invoke('fs:exists', t), false, where)
    assert.deepEqual(await h.invoke('fs:stat', t), { success: false }, where)
    assert.equal(await h.invoke('fs:createDirectory', path.join(t, 'dir')), false, where)
    assert.deepEqual(await h.invoke('fs:copy', t, at('stolen.md')), err, where)
    assert.deepEqual(await h.invoke('fs:copy', at('docs', 'a.md'), t), err, where)
    assert.deepEqual(await h.invoke('fs:move', at('docs', 'a.md'), t), err, where)
    assert.deepEqual(await h.invoke('fs:copyFromExternal', path.join(h.companyDir('finder-links'), 'x.md'), t), err, where)
    assert.deepEqual(await h.invoke('editor:backupBeforeOverwrite', company, t), err, where)
    assert.throws(() => h.send('fs:startDrag', t), { message: LINK_ESCAPE }, where)
  }
  assert.deepEqual(await h.invoke('fs:readDirectory', at('link-out')), [])
  assert.deepEqual(await h.invoke('fs:delete', at('link-out', 'secret.txt')), err) // through the link: refused
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf-8'), 'outside')
  assert.equal(fs.readFileSync(path.join(sibling, 'b.md'), 'utf-8'), 'sibling')
  assert.deepEqual(fs.readdirSync(outside).sort(), ['secret.txt'])
  assert.equal(fs.existsSync(at('stolen.md')), false)

  // Links that stay inside behave like the files they point to.
  assert.equal(await h.invoke('fs:readFile', at('docs', 'link-in.md')), 'inside')
  assert.equal(await h.invoke('fs:writeFile', at('docs-link', 'b.md'), 'via link'), true)
  assert.equal(fs.readFileSync(at('docs', 'b.md'), 'utf-8'), 'via link')
  if (process.platform === 'darwin') {
    // Case- and normalization-insensitive volume: another spelling of an existing folder is the same folder.
    assert.equal(await h.invoke('fs:readFile', at('DOCS', 'a.md')), 'inside')
  }

  // The tree lists links without descending into them (a Dirent is not followed).
  type Node = { name: string; isDirectory: boolean; children?: unknown[] }
  const tree = await h.invoke<Node[]>('fs:readDirectoryTree', company, 3)
  assert.deepEqual(tree.find(n => n.name === 'link-out'), { name: 'link-out', isDirectory: false, path: screenPath(at('link-out')) })

  // The link itself lives inside: it can be renamed and deleted, and deleting never touches the target.
  assert.deepEqual(await h.invoke('fs:rename', at('link-out'), at('link-out-2')), { success: true, newPath: screenPath(at('link-out-2')) })
  assert.deepEqual(await h.invoke('fs:delete', at('link-out-2')), { success: true })
  assert.deepEqual(await h.invoke('fs:delete', at('secret-link.md')), { success: true })
  assert.deepEqual(await h.invoke('fs:delete', at('link-sibling')), { success: true })
  assert.equal(fs.existsSync(at('link-out-2')), false)
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf-8'), 'outside')
  assert.equal(fs.readFileSync(path.join(sibling, 'b.md'), 'utf-8'), 'sibling')

  // The registered root may itself be reached through a link (e.g. /tmp → /private/tmp).
  const viaLink = path.join(h.base, 'company-alias')
  fs.symlinkSync(company, viaLink)
  await h.allowRoot(viaLink)
  assert.equal(await h.invoke('fs:readFile', path.join(viaLink, 'docs', 'a.md')), 'inside')
  assert.equal(await h.invoke('fs:readFile', path.join(viaLink, 'docs', 'relative-out.md')), null)
})

const shapes = (name: string) => {
  const dir = path.join(root, name)
  writeFiles(dir, {
    'a.md': '# a',
    'bin.dat': Buffer.from([0, 1, 2, 255]),
    'sub/deeper/deepest/x.md': 'x',
    'node_modules/pkg/index.js': '',
    '.backups/old/f.md': '',
  })
  return dir
}

test('the file tree shows node_modules and .backups but never walks into them, and stops at the depth asked for', async () => {
  const dir = shapes('tree')
  type Node = { name: string; isDirectory: boolean; path: string; children?: Node[] }
  const strip = (nodes: Node[]): unknown[] => nodes.sort((a, b) => a.name.localeCompare(b.name))
    .map(n => (n.children ? { name: n.name, children: strip(n.children) } : n.name))
  assert.deepEqual(strip(await h.invoke<Node[]>('fs:readDirectoryTree', dir, 2)), [
    '.backups', 'a.md', 'bin.dat', 'node_modules',
    { name: 'sub', children: [{ name: 'deeper', children: ['deepest'] }] },
  ])
  assert.deepEqual(strip(await h.invoke<Node[]>('fs:readDirectoryTree', dir, 0)), ['.backups', 'a.md', 'bin.dat', 'node_modules', 'sub'])
})

test('a binary file reaches the renderer byte for byte; a missing file or folder reads as nothing, not an error', async () => {
  const dir = shapes('read')
  const binary = await h.invoke<ArrayBuffer>('fs:readFileBinary', path.join(dir, 'bin.dat'))
  assert.deepEqual([...new Uint8Array(binary)], [0, 1, 2, 255])
  assert.equal(await h.invoke('fs:readFile', path.join(dir, 'missing.md')), null)
  assert.deepEqual(await h.invoke('fs:readDirectory', path.join(dir, 'missing')), [])
})

// What a person's folder really holds beside text (2026-12-27): read as text and saved, each of these was replaced by broken letters.
const NOT_TEXT_FILES: [name: string, bytes: Buffer][] = [
  ['売上.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0xe3, 0x9d, 0xff, 0x6c])],
  ['顧客リスト（Shift_JIS）.csv', Buffer.from([0x89, 0xef, 0x8e, 0xd0, 0x96, 0xbc, 0x2c, 0x92, 0x53, 0x93, 0x96, 0x0d, 0x0a])],
  ['UTF-16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('会社名', 'utf16le')])],
  ['half-written.md', Buffer.from('会社名').subarray(0, 8)],
  ['ascii-with-nul.bin', Buffer.from('a\0b\r\n')],
]

test('a file whose bytes are not text is told apart by its content, and a save never lands on it', async () => {
  const dir = shapes('not-text')
  for (const [name, bytes] of NOT_TEXT_FILES) {
    const file = path.join(dir, name)
    fs.writeFileSync(file, bytes)
    assert.deepEqual(await h.invoke('fs:readFile', file), { notText: true }, name)
    assert.equal(await h.invoke('fs:writeFile', file, 'x'), false, name)
    assert.deepEqual(fs.readFileSync(file), bytes, `${name} keeps its bytes`)
  }
  // The name decides nothing: text called .xlsx is text, and what was text at the read may not be at the save.
  const turned = path.join(dir, 'notes.xlsx')
  fs.writeFileSync(turned, 'ただの文字')
  assert.equal(await h.invoke('fs:readFile', turned), 'ただの文字')
  fs.writeFileSync(turned, NOT_TEXT_FILES[0][1])
  assert.equal(await h.invoke('fs:writeFile', turned, 'ただの文字と続き'), false)
  assert.deepEqual(fs.readFileSync(turned), NOT_TEXT_FILES[0][1])
  // There but not readable (here: a folder) is not 「無い」, which a save would make again.
  assert.deepEqual(await h.invoke('fs:readFile', dir), { notText: true })
})

test('text goes back to the very bytes it was read from: UTF-8, with a BOM, with Windows line ends, empty', async () => {
  const dir = shapes('text-bytes')
  for (const text of ['会社名,担当\nA社,山田\n', '\uFEFF会社名,担当\r\nA社,山田\r\n', '𠮷野家 😀', '']) {
    const file = path.join(dir, 'a.csv')
    const bytes = Buffer.from(text, 'utf-8')
    fs.writeFileSync(file, bytes)
    const read = await h.invoke('fs:readFile', file)
    assert.equal(read, text)
    assert.equal(await h.invoke('fs:writeFile', file, read), true)
    assert.deepEqual(fs.readFileSync(file), bytes)
  }
})

test('a save into a folder that no longer exists fails instead of creating the folder again', async () => {
  const dir = shapes('write')
  assert.equal(await h.invoke('fs:writeFile', path.join(dir, 'w.md'), 'written'), true)
  assert.equal(fs.readFileSync(path.join(dir, 'w.md'), 'utf-8'), 'written')
  assert.equal(await h.invoke('fs:writeFile', path.join(dir, 'no-such-dir', 'w.md'), 'x'), false)
  assert.equal(fs.existsSync(path.join(dir, 'no-such-dir')), false)
})

test('rename, move and copy bring the whole content along; a file dropped in from outside is copied (the original stays)', async () => {
  const dir = shapes('move')
  fs.writeFileSync(path.join(dir, 'w.md'), 'written')
  await h.invoke('fs:rename', path.join(dir, 'w.md'), path.join(dir, 'r.md'))
  await h.invoke('fs:move', path.join(dir, 'r.md'), path.join(dir, 'sub', 'r.md'))
  assert.equal(fs.readFileSync(path.join(dir, 'sub', 'r.md'), 'utf-8'), 'written')
  assert.equal(fs.existsSync(path.join(dir, 'w.md')) || fs.existsSync(path.join(dir, 'r.md')), false)
  await h.invoke('fs:copy', path.join(dir, 'sub'), path.join(dir, 'sub-copy'))
  assert.equal(fs.readFileSync(path.join(dir, 'sub-copy', 'deeper', 'deepest', 'x.md'), 'utf-8'), 'x')
  assert.equal(fs.readFileSync(path.join(dir, 'sub', 'deeper', 'deepest', 'x.md'), 'utf-8'), 'x')
  const dropped = path.join(h.companyDir('finder'), 'drop.md')
  fs.writeFileSync(dropped, 'dropped')
  await h.invoke('fs:copyFromExternal', dropped, path.join(dir, 'drop.md'))
  assert.equal(fs.readFileSync(path.join(dir, 'drop.md'), 'utf-8'), 'dropped')
  assert.equal(fs.readFileSync(dropped, 'utf-8'), 'dropped', 'a Finder drop leaves the original where it was')
})

test('a Finder drop copies: the original file or folder stays, also across volumes (where a rename cannot work)', async () => {
  // A drop used to rename the original into the company folder, or across volumes copy and then
  // delete it: a video dropped from a camera's card or the Desktop was gone from there.
  const dir = shapes('finder-copy')
  const finder = h.companyDir('finder-copy-src')
  writeFiles(finder, { 'clip.mov': 'video', 'folder/a.md': 'a', 'folder/sub/b.md': 'b' })
  const rename = fs.promises.rename
  // Another volume: every rename across it fails as the OS would say.
  fs.promises.rename = (async () => { throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' }) }) as typeof fs.promises.rename
  try {
    assert.deepEqual(await h.invoke('fs:copyFromExternal', path.join(finder, 'clip.mov'), path.join(dir, 'clip.mov')), { success: true })
    assert.deepEqual(await h.invoke('fs:copyFromExternal', path.join(finder, 'folder'), path.join(dir, 'folder')), { success: true })
  } finally {
    fs.promises.rename = rename
  }
  assert.equal(fs.readFileSync(path.join(dir, 'clip.mov'), 'utf-8'), 'video')
  assert.equal(fs.readFileSync(path.join(dir, 'folder', 'sub', 'b.md'), 'utf-8'), 'b')
  assert.equal(fs.readFileSync(path.join(finder, 'clip.mov'), 'utf-8'), 'video')
  assert.equal(fs.readFileSync(path.join(finder, 'folder', 'a.md'), 'utf-8'), 'a')
  assert.equal(fs.readFileSync(path.join(finder, 'folder', 'sub', 'b.md'), 'utf-8'), 'b')
  // Same volume, no stub: still a copy.
  assert.deepEqual(await h.invoke('fs:copyFromExternal', path.join(finder, 'clip.mov'), path.join(dir, 'clip (1).mov')), { success: true })
  assert.equal(fs.readFileSync(path.join(finder, 'clip.mov'), 'utf-8'), 'video')
})

test('main decides what a Finder drop may bring: type, 20 MB, a video up to sync\'s 100 MB, no folder named like a video; a half copy is removed', async () => {
  const dir = shapes('finder-rule')
  const finder = h.companyDir('finder-rule-src')
  const MB = 1024 * 1024
  writeFiles(finder, { 'setup.exe': 'x', 'clip.mp4/inner.txt': 'a folder named like a video', 'ok.md': 'fine' })
  // Sparse files: the size is what is checked, nothing is written.
  const sized = (name: string, size: number) => { const f = path.join(finder, name); fs.writeFileSync(f, ''); fs.truncateSync(f, size); return f }
  const refusals: Array<[string, string, string]> = [
    [path.join(finder, 'setup.exe'), 'setup.exe', '非対応の形式'],
    [sized('big.pdf', 20 * MB + 1), 'big.pdf', '20MBを超えています'],
    [sized('long.mov', 100 * MB + 1), 'long.mov', '100MBを超える動画はほかの人と共有できないため、入れられません'],
    // The name it gets in the company folder counts: a video renamed to .mp4 is held to the video rule.
    [sized('raw.bin', 100 * MB + 1), 'raw.mp4', '100MBを超える動画はほかの人と共有できないため、入れられません'],
    [path.join(finder, 'clip.mp4'), 'clip.mp4', '非対応の形式'],
  ]
  for (const [source, name, error] of refusals) {
    assert.deepEqual(await h.invoke('fs:copyFromExternal', source, path.join(dir, name)), { success: false, error }, name)
    assert.equal(fs.existsSync(path.join(dir, name)), false, name)
  }
  assert.deepEqual(await h.invoke('fs:copyFromExternal', sized('talk.MOV', 30 * MB), path.join(dir, 'talk.MOV')), { success: true }, 'a video over 20 MB')
  assert.equal(fs.statSync(path.join(dir, 'talk.MOV')).size, 30 * MB)

  // The copy fails half-way (a full disk, the card pulled out): what it wrote goes, the original stays.
  const copyFile = fs.promises.copyFile
  fs.promises.copyFile = (async (_from: string, to: string) => {
    fs.writeFileSync(to, 'half')
    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
  }) as typeof fs.promises.copyFile
  try {
    const failed = await h.invoke<{ success: boolean }>('fs:copyFromExternal', path.join(finder, 'ok.md'), path.join(dir, 'ok.md'))
    assert.equal(failed.success, false)
  } finally {
    fs.promises.copyFile = copyFile
  }
  assert.equal(fs.existsSync(path.join(dir, 'ok.md')), false)
  assert.equal(fs.readFileSync(path.join(finder, 'ok.md'), 'utf-8'), 'fine')
})

test('a new file, rename, move, copy or Finder drop never replaces what is already there; saving still does', async () => {
  // 新規ファイル with an existing name emptied that file, and a rename onto a
  // taken name silently replaced it — the next sync spread the loss.
  const dir = shapes('taken')
  writeFiles(dir, { 'keep.md': 'keep me', 'other.md': 'other', 'folder/inner.md': 'inner', 'sub-copy/x.md': 'mine' })
  const at = (...p: string[]) => path.join(dir, ...p)
  const taken = { success: false, error: '同じ名前のファイルまたはフォルダがすでにあります。別の名前にしてください。', code: 'name_taken' }
  assert.deepEqual(await h.invoke('fs:createFile', at('keep.md'), ''), taken)
  assert.deepEqual(await h.invoke('fs:rename', at('other.md'), at('keep.md')), taken)
  assert.deepEqual(await h.invoke('fs:rename', at('other.md'), at('folder')), taken)
  assert.deepEqual(await h.invoke('fs:move', at('other.md'), at('keep.md')), taken)
  assert.deepEqual(await h.invoke('fs:copy', at('other.md'), at('keep.md')), taken)
  assert.deepEqual(await h.invoke('fs:copy', at('sub'), at('sub-copy')), taken)
  const dropped = path.join(h.companyDir('finder-taken'), 'keep.md')
  fs.writeFileSync(dropped, 'from finder')
  assert.deepEqual(await h.invoke('fs:copyFromExternal', dropped, at('keep.md')), taken)
  assert.equal(fs.readFileSync(at('keep.md'), 'utf-8'), 'keep me')
  assert.equal(fs.readFileSync(at('other.md'), 'utf-8'), 'other')
  assert.equal(fs.readFileSync(at('folder', 'inner.md'), 'utf-8'), 'inner')
  assert.deepEqual(fs.readdirSync(at('sub-copy')), ['x.md'])
  assert.equal(fs.readFileSync(dropped, 'utf-8'), 'from finder')

  // A free name works; a case-only rename is the same file, not a taken name.
  assert.deepEqual(await h.invoke('fs:createFile', at('new.md'), 'hello'), { success: true })
  assert.equal(fs.readFileSync(at('new.md'), 'utf-8'), 'hello')
  assert.deepEqual(await h.invoke('fs:rename', at('new.md'), at('New.md')), { success: true, newPath: screenPath(at('New.md')) })
  assert.deepEqual(fs.readdirSync(dir).filter(n => n.toLowerCase() === 'new.md'), ['New.md'])
  // Saving replaces on purpose: the editor, and the review's temporary file renamed over its sidecar.
  assert.equal(await h.invoke('fs:writeFile', at('keep.md'), 'saved'), true)
  fs.writeFileSync(at('.keep.md.acb-tmp-0a1b'), 'atomic')
  assert.deepEqual(await h.invoke('fs:rename', at('.keep.md.acb-tmp-0a1b'), at('keep.md')), { success: true, newPath: screenPath(at('keep.md')) })
  assert.equal(fs.readFileSync(at('keep.md'), 'utf-8'), 'atomic')
  // Only over its own target: a temporary file of another name is refused like any rename.
  fs.writeFileSync(at('.other.md.acb-tmp-0a1b'), 'x')
  assert.deepEqual(await h.invoke('fs:rename', at('.other.md.acb-tmp-0a1b'), at('keep.md')), taken)
})

// A member's own .personal/ folder holds the 今日のフォルダ in a shape they choose (tasks-ui.md "今日のフォルダ"): what the
// app makes there is never made through a link below .personal/ — one to a shared folder would be synced while the
// member believes it is theirs alone (file-guards.ts personalLinkRefusal).
test('a new file or folder inside .personal/ is refused when a link below .personal/ leads elsewhere; a plain one is made', async () => {
  writeFiles(root, { '営業/共有/x.md': 'shared' })
  fs.mkdirSync(path.join(root, '営業', '.personal'), { recursive: true })
  fs.symlinkSync(path.join(root, '営業', '共有'), path.join(root, '営業', '.personal', 'メモ'))
  assert.equal(await h.invoke('fs:createDirectory', path.join(root, '営業', '.personal', 'メモ', '2026-12-07')), false)
  const file = await h.invoke<{ success: boolean; error?: string }>('fs:createFile', path.join(root, '営業', '.personal', 'メモ', 'a.md'), '')
  assert.equal(file.success, false)
  assert.match(file.error ?? '', /リンクの先/)
  assert.deepEqual(fs.readdirSync(path.join(root, '営業', '共有')), ['x.md'])
  assert.equal(await h.invoke('fs:createDirectory', path.join(root, '営業', '.personal', '日々', '2026-12-07')), true)
  assert.deepEqual(await h.invoke('fs:createFile', path.join(root, '営業', '.personal', '日々', '2026-12-07', 'a.md'), ''), { success: true })
})

test('deleting a folder removes everything in it; deleting what is not there reports a failure', async () => {
  const dir = shapes('delete')
  assert.deepEqual(await h.invoke('fs:delete', path.join(dir, 'sub')), { success: true })
  assert.equal(fs.existsSync(path.join(dir, 'sub')), false)
  const missing = await h.invoke<{ success: boolean; error: string }>('fs:delete', path.join(dir, 'sub'))
  assert.equal(missing.success, false)
})

test('writes into a not-downloaded folder or at a reserved folder name are refused; reads and existing paths are not', async () => {
  const company = h.companyDir('sparse-co')
  await h.allowRoot(company)
  // A checkout with 営業部 left out (what sync writes; read by sync/not-downloaded.ts) ...
  writeFiles(company, {
    '.git/acb-sparse-config.json': JSON.stringify({ excluded: ['営業部'] }),
    '.git/config': '[core]\n\tsparseCheckout = true\n',
    '.git/info/sparse-checkout': '/*\n!/営業部/\n',
    // ... and a private-folder cache, so new paths are checked with the server.
    '.git/acb-private-scopes.json': JSON.stringify({ companyId: 'co-1', version: '1', fetchedAt: '', scopes: [] }),
    'docs/existing.md': 'e',
    '人事/existing.md': 'already here',
    'src.md': 'source',
  })
  h.server.on('POST', '/api/companies/co-1/paths/check', req => {
    const { paths } = JSON.parse(req.body ?? '{}') as { paths: string[] }
    return { json: { success: true, data: { results: paths.map(p => ({ path: p, usable: !p.startsWith('評価') })) } } }
  })
  const notDownloaded = notDownloadedUserMessage('営業部')
  const reserved = '『評価』というフォルダ名は使えません。別の名前にしてください。'
  const src = path.join(company, 'src.md')
  for (const [target, message] of [[path.join(company, '営業部', 'a.md'), notDownloaded], [path.join(company, '評価', 'a.md'), reserved]] as const) {
    assert.equal(await h.invoke('fs:writeFile', target, 'x'), false)
    assert.equal(await h.invoke('fs:createDirectory', path.dirname(target)), false)
    for (const channel of ['fs:rename', 'fs:move', 'fs:copy', 'fs:copyFromExternal']) {
      assert.deepEqual(await h.invoke(channel, src, target), { success: false, error: message }, channel)
    }
    assert.equal(await h.invoke('privateFolders:reservedPathRefusal', target), message === reserved ? reserved : null)
    assert.equal(fs.existsSync(path.dirname(target)), false)
  }
  assert.equal(fs.readFileSync(src, 'utf-8'), 'source')

  // Writing an existing file never asks the server (an editor save does not wait on it).
  const asked = h.server.requests.length
  assert.equal(await h.invoke('fs:writeFile', path.join(company, '人事', 'existing.md'), 'edited'), true)
  assert.equal(await h.invoke('fs:writeFile', path.join(company, 'docs', 'existing.md'), 'edited'), true)
  assert.equal(h.server.requests.length, asked)
  // Unknown (server unreachable) never blocks.
  h.server.offline = true
  assert.equal(await h.invoke('fs:createDirectory', path.join(company, '評価-offline')), true)
  h.server.offline = false
})

test('editor:backupBeforeOverwrite: the disk version, byte for byte, in .backups or (private folder / nested repo) in .git', async () => {
  const company = h.companyDir('backup-co')
  await h.allowRoot(company)
  writeFiles(company, {
    '.git/acb-private-scopes.json': JSON.stringify({
      companyId: 'co-2', version: '1', fetchedAt: '',
      scopes: [{ scopeId: 's1', path: '人事/評価', cloneUrl: 'x', clonePath: 'x', canWrite: true }],
    }),
    '営業/a.bin': Buffer.from([0, 200, 1]),
    '人事/評価/b.md': 'private',
    'tools/nested/.git/HEAD': 'ref: refs/heads/main\n',
    'tools/nested/c.md': 'nested',
  })
  type Backup = { success: boolean; backupPath?: string; skipped?: string }
  const pub = await h.invoke<Backup>('editor:backupBeforeOverwrite', company, path.join(company, '営業', 'a.bin'))
  assert.equal(pub.success, true)
  assert.match(path.relative(company, pub.backupPath!), /^\.backups[/\\]\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}_editor_overwrite$/)
  assert.deepEqual([...fs.readFileSync(path.join(pub.backupPath!, '営業', 'a.bin'))], [0, 200, 1])
  const metadata = JSON.parse(fs.readFileSync(path.join(pub.backupPath!, '_metadata.json'), 'utf-8'))
  assert.deepEqual({ ...metadata, timestamp: typeof metadata.timestamp }, { timestamp: 'string', reason: 'editor_overwrite', files: ['営業/a.bin'], privateFolder: false })

  for (const rel of ['人事/評価/b.md', 'tools/nested/c.md']) {
    const priv = await h.invoke<Backup>('editor:backupBeforeOverwrite', company, path.join(company, ...rel.split('/')))
    assert.match(path.relative(company, priv.backupPath!).split(path.sep).join('/'), /^\.git\/acb-private-backups\/.*_editor_overwrite$/, rel)
    assert.ok(fs.existsSync(path.join(priv.backupPath!, ...rel.split('/'))), rel)
  }
  assert.deepEqual(await h.invoke('editor:backupBeforeOverwrite', company, path.join(company, 'gone.md')), { success: true, skipped: 'missing' })
  writeFiles(company, { '.backups/x/y.md': 'y' })
  assert.deepEqual(await h.invoke('editor:backupBeforeOverwrite', company, path.join(company, '.backups', 'x', 'y.md')), { success: true, skipped: 'internal' })
})

test('editor:backupEdits: the tab\'s edits (never on disk) kept as a version of the file, in .backups or (private folder) in .git; the file itself untouched', async () => {
  const company = h.companyDir('edits-co')
  await h.allowRoot(company)
  writeFiles(company, {
    '.git/acb-private-scopes.json': JSON.stringify({
      companyId: 'co-3', version: '1', fetchedAt: '',
      scopes: [{ scopeId: 's1', path: '人事/評価', cloneUrl: 'x', clonePath: 'x', canWrite: true }],
    }),
    '営業/提案書.md': '届いた版',
    '人事/評価/b.md': '届いた版',
  })
  type Backup = { success: boolean; backupPath?: string; skipped?: string }
  const pub = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, '営業', '提案書.md'), '# 私の編集\n')
  assert.equal(pub.success, true)
  assert.match(path.relative(company, pub.backupPath!), /^\.backups[/\\]\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}_editor_edits$/)
  assert.equal(fs.readFileSync(path.join(pub.backupPath!, '営業', '提案書.md'), 'utf-8'), '# 私の編集\n')
  const metadata = JSON.parse(fs.readFileSync(path.join(pub.backupPath!, '_metadata.json'), 'utf-8'))
  assert.deepEqual({ ...metadata, timestamp: typeof metadata.timestamp }, { timestamp: 'string', reason: 'editor_edits', files: ['営業/提案書.md'], privateFolder: false })
  assert.equal(fs.readFileSync(path.join(company, '営業', '提案書.md'), 'utf-8'), '届いた版')

  const priv = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, '人事', '評価', 'b.md'), '私の編集')
  assert.match(path.relative(company, priv.backupPath!).split(path.sep).join('/'), /^\.git\/acb-private-backups\/.*_editor_edits$/)
  assert.equal(fs.readFileSync(path.join(priv.backupPath!, '人事', '評価', 'b.md'), 'utf-8'), '私の編集')
  // A file already deleted on disk: its edits are still kept.
  const gone = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, '営業', 'gone.md'), '消える前の編集')
  assert.equal(fs.readFileSync(path.join(gone.backupPath!, '営業', 'gone.md'), 'utf-8'), '消える前の編集')
  // ［保存せずに進む］ names its own reason (the backup list's label); an unknown reason keeps nothing.
  const left = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, '営業', '提案書.md'), '進む前の編集', 'editor_left_unsaved')
  assert.match(path.relative(company, left.backupPath!), /_editor_left_unsaved$/)
  assert.equal(fs.readFileSync(path.join(left.backupPath!, '営業', '提案書.md'), 'utf-8'), '進む前の編集')
  assert.deepEqual(await h.invoke('editor:backupEdits', company, path.join(company, '営業', '提案書.md'), 'x', 'before_restore'), { success: false, error: 'Unknown reason' })
})

test('a root _metadata.json of the member\'s is kept beside the backup\'s own metadata, never under it: listed, restored and kept again as the member\'s file', async () => {
  const company = h.companyDir('metadata-co')
  await h.allowRoot(company)
  writeFiles(company, { '_metadata.json': '{"arrived":true}' })
  type Backup = { success: boolean; backupPath?: string }
  type Listed = { backups: Array<{ id: string; files: string[]; path: string }> }
  // ［届いた版を採用］ / ［保存せずに進む］: the edits were never on disk, so this copy is their only one.
  for (const reason of ['editor_edits', 'editor_left_unsaved']) {
    const kept = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, '_metadata.json'), `{"mine":"${reason}"}`, reason)
    assert.equal(kept.success, true, reason)
    assert.equal(fs.readFileSync(path.join(kept.backupPath!, '_metadata (member).json'), 'utf-8'), `{"mine":"${reason}"}`, reason)
    const metadata = JSON.parse(fs.readFileSync(path.join(kept.backupPath!, '_metadata.json'), 'utf-8'))
    assert.deepEqual([metadata.reason, metadata.files, metadata.copies], [reason, ['_metadata.json'], { '_metadata.json': '_metadata (member).json' }], reason)
    const id = path.basename(kept.backupPath!)
    const listed = await h.invoke<Listed>('backup:list', company)
    assert.deepEqual(listed.backups.find(b => b.id === id)?.files, ['_metadata.json'], reason)
    const restored = await h.invoke<{ success: boolean; keptPath?: string }>('backup:restore', company, id, '_metadata.json')
    assert.equal(restored.success, true, reason)
    assert.equal(fs.readFileSync(path.join(company, '_metadata.json'), 'utf-8'), `{"mine":"${reason}"}`, reason)
    // 復元 first kept what it replaced (keepCurrentVersion): that copy is the member's file too.
    assert.equal(fs.readFileSync(path.join(restored.keptPath!, '_metadata (member).json'), 'utf-8'), reason === 'editor_edits' ? '{"arrived":true}' : '{"mine":"editor_edits"}', reason)
    const replaced = (await h.invoke<Listed>('backup:list', company)).backups.find(b => b.path === restored.keptPath)
    assert.deepEqual(replaced?.files, ['_metadata.json'], reason)
  }
  // A file deeper down named so is no root metadata: kept at its own path.
  writeFiles(company, { 'sub/_metadata.json': 'deeper' })
  const deep = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, 'sub', '_metadata.json'), 'deeper edits')
  assert.equal(fs.readFileSync(path.join(deep.backupPath!, 'sub', '_metadata.json'), 'utf-8'), 'deeper edits')
  assert.equal(JSON.parse(fs.readFileSync(path.join(deep.backupPath!, '_metadata.json'), 'utf-8')).copies, undefined)
  // Names an object already has (a plain lookup once found an inherited one) are kept at their own path.
  for (const name of ['constructor', 'toString', '__proto__']) {
    const kept = await h.invoke<Backup>('editor:backupEdits', company, path.join(company, name), `edits of ${name}`)
    assert.equal(kept.success, true, name)
    assert.equal(fs.readFileSync(path.join(kept.backupPath!, name), 'utf-8'), `edits of ${name}`, name)
  }
})

// Fake values only: what the test proves is that none of them reach the renderer.
const FAKE_ENV = {
  OPENAI_API_KEY: 'sk-FAKE-openai-value-9f3c',
  CUSTOM_TOKEN: 'FAKE token with spaces 7d2e',
  SHORT_PIN: 'pin1',
}

test('env:status never hands a .env value to the renderer: set and last four characters only', async () => {
  const company = h.companyDir('env-secret-co')
  await h.allowRoot(company)
  fs.writeFileSync(path.join(company, '.env'), `# keys\nOPENAI_API_KEY=${FAKE_ENV.OPENAI_API_KEY}\nCUSTOM_TOKEN="${FAKE_ENV.CUSTOM_TOKEN}"\nSHORT_PIN=${FAKE_ENV.SHORT_PIN}\nEMPTY=\n`)
  const status = await h.invoke('env:status', company)
  assert.deepEqual(status, {
    success: true,
    vars: { OPENAI_API_KEY: { set: true, last4: '9f3c' }, CUSTOM_TOKEN: { set: true, last4: '7d2e' }, SHORT_PIN: { set: true }, EMPTY: { set: false } },
  })
  const wire = JSON.stringify(status)
  for (const value of Object.values(FAKE_ENV)) {
    // No value, nor any 5-character piece of one, is in the answer.
    for (let i = 0; i + 5 <= value.length; i++) assert.ok(!wire.includes(value.slice(i, i + 5)), 'a .env value reached the renderer')
  }
  assert.ok(!wire.includes(FAKE_ENV.SHORT_PIN))
  // The value-returning channels are gone, so no renderer can ask for them.
  for (const channel of ['env:read', 'env:write']) assert.equal(h.fake.handlers.has(channel), false, channel)
})

test('env:update: sets, replaces and removes names in place; refuses bad input; .gitignore keeps .env local', async () => {
  const company = h.companyDir('env-co')
  await h.allowRoot(company)
  const envFile = path.join(company, '.env')
  assert.deepEqual(await h.invoke('env:status', company), { success: true, vars: {} })

  fs.writeFileSync(path.join(company, '.gitignore'), 'node_modules/\n.env')
  assert.deepEqual(await h.invoke('env:update', company, { KEY: 'plain', SPACED: 'a b', HASH: 'a#b', EQ: 'a=b' }), { success: true })
  assert.equal(fs.readFileSync(envFile, 'utf-8'), 'KEY=plain\nSPACED="a b"\nHASH="a#b"\nEQ="a=b"\n')
  const healed = 'node_modules/\n.env\n# Secrets — never sync (local only)\n.env.*\n!.env.example\n!.env.sample\n'
  assert.equal(fs.readFileSync(path.join(company, '.gitignore'), 'utf-8'), healed)

  fs.writeFileSync(envFile, '# mine\nKEY=plain\nKEEP=1\nGONE=x\n')
  assert.deepEqual(await h.invoke('env:update', company, { KEY: 'again', GONE: null, NEW: 'n' }), { success: true })
  assert.equal(fs.readFileSync(envFile, 'utf-8'), '# mine\nKEY=again\nKEEP=1\nNEW=n\n')
  assert.equal(fs.readFileSync(path.join(company, '.gitignore'), 'utf-8'), healed) // idempotent

  const before = fs.readFileSync(envFile, 'utf-8')
  for (const bad of [{ 'A=B': 'x' }, { A: 'x\nINJECTED=1' }, { A: 5 }, ['A']] as unknown as Record<string, string>[]) {
    const result = await h.invoke('env:update', company, bad)
    assert.equal(result.success, false)
    assert.match(result.error ?? '', /使えません|読み取れません/)
  }
  assert.equal(fs.readFileSync(envFile, 'utf-8'), before)
})

test('local-file:// serves files inside the allowed roots only, never cached', async () => {
  await h.startApp()
  assert.deepEqual(h.fake.privilegedSchemes.find(s => (s as { scheme: string }).scheme === 'local-file'), { scheme: 'local-file', privileges: { stream: true, supportFetchAPI: true } })
  const serve = h.fake.protocolHandlers.get('local-file')!
  writeFiles(root, { '画像/図 1.png': 'png-bytes' })
  const ok = await serve(new Request(localFileUrl(path.join(root, '画像', '図 1.png'), 3)))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('Cache-Control'), 'no-store')
  assert.equal(await ok.text(), 'png-bytes')
  // The root set is the one the fs handlers use: a root registered later is served too.
  const later = h.companyDir('served-later')
  writeFiles(later, { 'a.txt': 'later' })
  assert.equal((await serve(new Request(localFileUrl(`${later}/a.txt`)))).status, 403)
  await h.allowRoot(later)
  assert.equal((await serve(new Request(localFileUrl(`${later}/a.txt`)))).status, 200)
  for (const url of [localFileUrl(`${outside}/secret.txt`), localFileUrl(`${root}/../outside/secret.txt`), localFileUrl(`${root}-other/x.txt`)]) {
    const res = await serve(new Request(url))
    assert.equal(res.status, 403, url)
    assert.equal(await res.text(), 'Forbidden: path is outside allowed directories')
  }
  assert.equal((await serve(new Request('local-file://'))).status, 400)
  // Inside by name, outside through a link: refused like any outside path.
  fs.symlinkSync(outside, path.join(root, 'served-out'))
  const viaLink = await serve(new Request(localFileUrl(`${root}/served-out/secret.txt`)))
  assert.equal(viaLink.status, 403)
  assert.equal(await viaLink.text(), 'Forbidden: path is outside allowed directories')
  fs.rmSync(path.join(root, 'served-out'))
})

test('acb-media:// streams only videos inside the allowed roots, by byte range, never cached; a link out or another type is refused', async () => {
  await h.startApp()
  assert.deepEqual(h.fake.privilegedSchemes.find(s => (s as { scheme: string }).scheme === 'acb-media'), { scheme: 'acb-media', privileges: { standard: true, secure: true, stream: true } })
  const serve = h.fake.protocolHandlers.get('acb-media')!
  const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256))
  writeFiles(root, { '動画/説明 #1.mov': bytes, '動画/メモ.txt': 'not a video', '動画/偽.mp4/x.txt': 'a folder' })
  const url = (p: string, v = 3) => localVideoUrl(p, v)
  const video = path.join(root, '動画', '説明 #1.mov')

  const whole = await serve(new Request(url(video)))
  assert.equal(whole.status, 200)
  assert.equal(whole.headers.get('Accept-Ranges'), 'bytes')
  assert.equal(whole.headers.get('Cache-Control'), 'no-store')
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes)
  const part = await serve(new Request(url(video), { headers: { Range: 'bytes=900-' } }))
  assert.equal(part.status, 206)
  assert.equal(part.headers.get('Content-Range'), 'bytes 900-999/1000')
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(900))
  const past = await serve(new Request(url(video), { headers: { Range: 'bytes=1000-' } }))
  assert.equal(past.status, 416)
  assert.equal(past.headers.get('Content-Range'), 'bytes */1000')

  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, '動画', 'link-out.mp4'))
  writeFiles(outside, { 'clip.mp4': 'outside video' })
  for (const p of [
    path.join(root, '動画', 'メモ.txt'), // not a video
    path.join(outside, 'clip.mp4'), path.join(root, '..', 'outside', 'clip.mp4'), path.join(`${root}-other`, 'clip.mp4'),
    path.join(root, '動画', 'link-out.mp4'), // inside by name, outside by its real location
  ]) {
    const res = await serve(new Request(url(p)))
    assert.equal(res.status, 403, p)
    assert.equal((await res.text()).includes('secret'), false)
  }
  assert.equal((await serve(new Request(`acb-media://video/${encodeURIComponent(root)}/x.mp4`))).status, 400, 'a path split by the URL parser is not read')
  assert.equal((await serve(new Request(url(path.join(root, '動画', '偽.mp4'))))).status, 404, 'a folder named like a video')
  // A link whose target is inside the company passes the real-location check, but the file is
  // opened without following a link: one swapped in after the checks leads nowhere.
  fs.symlinkSync(video, path.join(root, '動画', 'link-in.mov'))
  assert.equal((await serve(new Request(url(path.join(root, '動画', 'link-in.mov'))))).status, 404, 'a link, even one inside')
  fs.rmSync(path.join(root, '動画', 'link-in.mov'))
  fs.rmSync(path.join(root, '動画', 'link-out.mp4'))
})

test('fs:openVideo hands only a video file inside the company folder to another app: not another type, a folder, or a link', async () => {
  writeFiles(root, { 'open/clip.MP4': 'v', 'open/run.command': '#!/bin/sh', 'open/app.mov/Contents/x': 'bundle' })
  fs.symlinkSync(path.join(root, 'open', 'run.command'), path.join(root, 'open', 'linked.mov'))
  h.fake.openedPaths.length = 0
  assert.deepEqual(await h.invoke('fs:openVideo', path.join(root, 'open', 'clip.MP4')), { success: true })
  for (const name of ['run.command', 'app.mov', 'linked.mov']) {
    assert.equal((await h.invoke('fs:openVideo', path.join(root, 'open', name))).success, false, name)
  }
  assert.deepEqual(h.fake.openedPaths, [path.join(root, 'open', 'clip.MP4')])
})

/** A zip of these files. */
function zipOf(files: Record<string, string>): Buffer {
  let at = 0
  const parts: Buffer[] = []
  const list = Object.entries(files).map(([name, content]) => {
    const [label, data] = [Buffer.from(name), deflateRawSync(content)]
    const head = Buffer.alloc(30); head.writeUInt32LE(0x04034b50); head.writeUInt16LE(8, 8); head.writeUInt16LE(label.length, 26)
    const entry = Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(at, 42)
    parts.push(head, label, data)
    at += 30 + label.length + data.length
    return Buffer.concat([entry, label])
  })
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt32LE(list.reduce((n, b) => n + b.length, 0), 12); end.writeUInt32LE(at, 16)
  return Buffer.concat([...parts, ...list, end])
}
const OFFICE = 'application/vnd.openxmlformats-officedocument.'
/** An Office document that states these kinds of parts. */
const office = (...kinds: string[]) => zipOf({ '[Content_Types].xml': `<Types>${kinds.map(kind => `<Override PartName="/x" ContentType="${kind}"/>`).join('')}</Types>` })
const WORD = `${OFFICE}wordprocessingml.document.main+xml`
const SHEETS = `${OFFICE}spreadsheetml.sheet.main+xml`

test('fs:openDocument hands another app only a document that is inside what its name says: no macros, no other kind, no link, no folder', async () => {
  const at = (name: string) => path.join(root, 'open', name)
  const put = (name: string, content: Buffer | string) => { fs.mkdirSync(at('.'), { recursive: true }); fs.writeFileSync(at(name), content) }
  const word = office(WORD)
  put('文.DOCX', word)
  put('表.xlsx', office(SHEETS))
  put('稿.pages', zipOf({ 'Index/Document.iwa': '' }))
  put('macro.docx', office('application/vnd.ms-word.document.macroEnabled.main+xml', 'application/vnd.ms-office.vbaProject'))
  put('vba.docx', office(WORD, 'application/vnd.ms-office.vbaProject'))
  // An Excel 4.0 macro sheet: macros with no VBA project.
  put('sheet.xlsx', office(SHEETS, 'application/vnd.ms-excel.macrosheet+xml'))
  // Two statements: which one the other app believes is not known.
  put('two.docx', zipOf({ '[Content_Types].xml': `<Override ContentType="${WORD}"/>`, '[content_types].XML': '<Default ContentType="application/vnd.ms-office.vbaProject"/>' }))
  put('macro.docm', word)
  put('old.doc', word)
  put('word.xlsx', word)
  put('script.docx', '#!/bin/sh\n')
  put('empty.docx', '')
  put('cut.docx', word.subarray(10))
  put('other.pages', word)
  fs.mkdirSync(at('folder.pages/Index'), { recursive: true })
  fs.symlinkSync(at('文.DOCX'), at('linked.docx'))
  h.fake.openedPaths.length = 0
  for (const name of ['文.DOCX', '表.xlsx', '稿.pages']) assert.deepEqual(await h.invoke('fs:openDocument', at(name)), { success: true }, name)
  for (const name of ['macro.docx', 'vba.docx', 'sheet.xlsx', 'two.docx', 'macro.docm', 'old.doc', 'word.xlsx', 'script.docx', 'empty.docx', 'cut.docx', 'other.pages', 'folder.pages', 'linked.docx', 'none.docx']) {
    assert.equal((await h.invoke('fs:openDocument', at(name))).success, false, name)
  }
  assert.deepEqual(h.fake.openedPaths, ['文.DOCX', '表.xlsx', '稿.pages'].map(at))
})

test('fs:watch sends the watcher batches to the window as fs:changes; fs:unwatch stops them', async () => {
  await h.startApp()
  const company = h.companyDir('watched')
  await h.allowRoot(company)
  assert.deepEqual(await h.invoke('fs:watch', company), { success: true })
  assert.deepEqual(await h.invoke('fs:watch', path.join(company, 'inner')), { success: true }) // covered by the parent
  const window = h.renderer()
  window.clearSent()
  const file = path.join(company, 'new.md')
  const deadline = Date.now() + 15_000
  // Live file events; retried, since a loaded machine can be slow to report.
  while (!window.sentOn('fs:changes').flat(2).some(c => (c as { path: string }).path === screenPath(file))) {
    if (Date.now() > deadline) assert.fail(`no fs:changes for ${file}: ${JSON.stringify(window.sent)}`)
    fs.writeFileSync(file, String(Date.now()))
    await new Promise(resolve => setTimeout(resolve, 300))
  }
  assert.deepEqual(await h.invoke('fs:unwatch', company), { success: true })
  await new Promise(resolve => setTimeout(resolve, 300))
  window.clearSent()
  fs.writeFileSync(path.join(company, 'after.md'), 'x')
  await new Promise(resolve => setTimeout(resolve, 500))
  assert.deepEqual(window.sentOn('fs:changes'), [])
})

test('fs and skills handlers: a skill file the member may not change is refused in a sentence and stays as it is; a private one is theirs', async () => {
  const company = h.companyDir('skills')
  fs.mkdirSync(company, { recursive: true })
  await h.allowRoot(company)
  const skill = path.join(company, '.claude/skills/report')
  fs.mkdirSync(skill, { recursive: true })
  git(h.base, company, ['init', '-q', '-b', 'main'])
  writePrivateScopesCache(company, { companyId: 'skills-co', version: 'v', fetchedAt: new Date().toISOString(), scopes: [] })
  h.server.on('GET', '/api/companies/skills-co/me/capabilities', { json: { success: true, data: { role: 'member', managedDepartmentFolders: [], skillEditing: { everywhere: false, folders: [] } } } })
  const script = path.join(skill, 'make.py')
  const md = path.join(skill, 'SKILL.md')
  fs.writeFileSync(script, 'v1\n')
  fs.writeFileSync(md, '---\nname: report\n---\nbody\n')

  assert.equal(await h.invoke('fs:writeFile', script, 'mine\n'), false)
  const refused = (r: unknown) => assert.match(String((r as { error?: string }).error), /Skill を直せる人/)
  refused(await h.invoke('fs:delete', script))
  refused(await h.invoke('fs:createFile', path.join(skill, 'new.sh'), 'x'))
  refused(await h.invoke('fs:rename', script, path.join(skill, 'other.py')))
  refused(await h.invoke('fs:move', script, path.join(company, 'moved.py')))
  refused(await h.invoke('fs:copy', md, path.join(skill, 'copy.md')))
  refused(await h.invoke('skills:toggleNurturing', md, true))
  assert.match(String(await h.invoke('privateFolders:reservedPathRefusal', script)), /Skill を直せる人/, 'the tree and the editor ask this')
  assert.equal(fs.readFileSync(script, 'utf-8'), 'v1\n')
  assert.equal(fs.existsSync(path.join(skill, 'new.sh')), false)

  // Kept on this computer: never shared. Publishing is the moment it would be.
  assert.deepEqual(await h.invoke('skills:makePrivate', company, '.claude/skills/draft/'), { success: true })
  const draft = path.join(company, '.claude/skills/draft/SKILL.md')
  assert.equal(await h.invoke('fs:createDirectory', path.dirname(draft)), true)
  assert.deepEqual(await h.invoke('fs:createFile', draft, 'x'), { success: true })
  refused(await h.invoke('skills:publish', company, '.claude/skills/draft/'))

  // 「他からコピー」 for such a member: the copy is marked first, then it may be written.
  assert.deepEqual(await h.invoke('skills:makePrivate', company, '.claude/skills/mine/'), { success: true })
  assert.deepEqual(await h.invoke('fs:copy', skill, path.join(company, '.claude/skills/mine')), { success: true })
  assert.equal(await h.invoke('fs:writeFile', path.join(company, '.claude/skills/mine/make.py'), 'mine\n'), true)
  assert.match(fs.readFileSync(path.join(company, '.git/info/exclude'), 'utf-8'), /\.claude\/skills\/draft\//, 'still private')
})

// Images in a document (files-and-editor.md "Images in a document"): the renderer hands the bytes and the document;
// main decides the place (images/ beside it), the name (the clock) and the kind (the bytes), and never replaces a file.
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).buffer
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16]).buffer
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').buffer

test('editor:saveImage keeps a pasted image in images/ beside the document, named by the date and time, never replacing a file', async () => {
  const company = h.companyDir('images-co')
  await h.allowRoot(company)
  writeFiles(company, { '営業部/提案.md': '# 提案\n', '営業部/images/20261129-143005-2.png': 'already here', '営業部/メモ.txt': 'not markdown' })
  const doc = path.join(company, '営業部', '提案.md')
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 10, 29, 14, 30, 5) })
  try {
    assert.deepEqual(await h.invoke('editor:saveImage', doc, PNG), { success: true, address: 'images/20261129-143005.png' })
    // The same second again: the next free name (-2 is taken by a file already there, which stays as it was).
    assert.deepEqual(await h.invoke('editor:saveImage', doc, PNG), { success: true, address: 'images/20261129-143005-3.png' })
    assert.deepEqual(await h.invoke('editor:saveImage', doc, JPEG), { success: true, address: 'images/20261129-143005.jpg' }, 'the kind comes from the bytes')
  } finally {
    mock.timers.reset()
  }
  assert.deepEqual([...fs.readFileSync(path.join(company, '営業部/images/20261129-143005.png'))], [...new Uint8Array(PNG)])
  assert.equal(fs.readFileSync(path.join(company, '営業部/images/20261129-143005-2.png'), 'utf-8'), 'already here')
  assert.equal(fs.readFileSync(doc, 'utf-8'), '# 提案\n', 'the document itself is the editor\'s to write')

  const type = { success: false, error: '入れられるのは PNG・JPEG・GIF・WebP の画像だけです' }
  assert.deepEqual(await h.invoke('editor:saveImage', doc, SVG), type, 'no SVG, whatever it is called')
  assert.deepEqual(await h.invoke('editor:saveImage', doc, new TextEncoder().encode('<html>').buffer), type)
  assert.deepEqual(await h.invoke('editor:saveImage', doc, 'not bytes'), type)
  const big = new Uint8Array(20 * 1024 * 1024 + 1)
  big.set(new Uint8Array(PNG))
  assert.deepEqual(await h.invoke('editor:saveImage', doc, big.buffer), { success: false, error: '画像が20MBを超えています' }, 'as a Finder drop: 20 MB')
  assert.equal((await h.invoke<{ success: boolean }>('editor:saveImage', path.join(company, '営業部', 'メモ.txt'), PNG)).success, false, 'only beside a Markdown document')
  assert.equal(fs.existsSync(path.join(company, 'images')), false)
  assert.deepEqual(fs.readdirSync(path.join(company, '営業部/images')).sort(), ['20261129-143005-2.png', '20261129-143005-3.png', '20261129-143005.jpg', '20261129-143005.png'])
})

test('editor:saveImage writes nowhere a file operation may not: an images link (out or in), a file named images, a not-downloaded or reserved folder, a skill file', async () => {
  const company = h.companyDir('images-guards')
  const other = h.companyDir('images-guards-out')
  await h.allowRoot(company)
  writeFiles(other, { 'x.txt': 'x' })
  writeFiles(company, {
    'a/doc.md': 'a', 'b/doc.md': 'b', 'c/doc.md': 'c', 'c/images': 'a file', '資料/doc.md': 'd', '評価メモ/doc.md': 'e', 'inside/keep.txt': 'k',
    '.git/acb-sparse-config.json': JSON.stringify({ excluded: ['資料/images'] }),
    '.git/config': '[core]\n\tsparseCheckout = true\n',
    '.git/info/sparse-checkout': '/*\n!/資料/images/\n',
    '.git/acb-private-scopes.json': JSON.stringify({ companyId: 'img-co', version: '1', fetchedAt: '', scopes: [] }),
  })
  fs.symlinkSync(other, path.join(company, 'a', 'images'))
  fs.symlinkSync(path.join(company, 'inside'), path.join(company, 'b', 'images'))
  h.server.on('POST', '/api/companies/img-co/paths/check', req => {
    const { paths } = JSON.parse(req.body ?? '{}') as { paths: string[] }
    return { json: { success: true, data: { results: paths.map(p => ({ path: p, usable: !p.startsWith('評価メモ/images') })) } } }
  })
  const refusal = async (doc: string) => {
    const r = await h.invoke<{ success: boolean; error?: string }>('editor:saveImage', path.join(company, doc), PNG)
    assert.equal(r.success, false, doc)
    return r.error
  }
  assert.equal(await refusal('a/doc.md'), LINK_ESCAPE)
  assert.match(String(await refusal('b/doc.md')), /画像を置けるフォルダではない/, 'a link inside is not the folder either')
  assert.match(String(await refusal('c/doc.md')), /画像を置けるフォルダではない/)
  assert.equal(await refusal('資料/doc.md'), notDownloadedUserMessage('資料/images'))
  assert.match(String(await refusal('評価メモ/doc.md')), /フォルダ名は使えません/)
  assert.deepEqual(fs.readdirSync(other), ['x.txt'])
  assert.deepEqual(fs.readdirSync(path.join(company, 'inside')), ['keep.txt'])
  assert.equal(fs.readFileSync(path.join(company, 'c', 'images'), 'utf-8'), 'a file')
  assert.equal(fs.existsSync(path.join(company, '資料', 'images')), false)
  assert.equal(fs.existsSync(path.join(company, '評価メモ', 'images')), false)

  // A document at the top of the company folder: `images/` there would be a new department for everyone.
  writeFiles(company, { 'README.md': 'top', 'sub/folder.md/x.txt': 'a folder named like a document', 'inside/real.md': 'real' })
  assert.match(String(await refusal('README.md')), /いちばん上にある文書/)
  assert.equal(fs.existsSync(path.join(company, 'images')), false)
  // The document itself must be a file: not a folder named `.md`, not a link (even one pointing inside).
  fs.symlinkSync(path.join(company, 'inside', 'real.md'), path.join(company, 'sub', 'a-link.md'))
  for (const doc of ['sub/folder.md', 'sub/a-link.md']) assert.ok(await refusal(doc), doc)
  assert.equal(fs.existsSync(path.join(company, 'sub', 'images')), false)
  assert.equal(fs.existsSync(path.join(company, 'sub', 'folder.md', 'images')), false)
  assert.equal(fs.existsSync(path.join(company, 'inside', 'images')), false)
  // A disk error is said in a plain sentence, not Node's text.
  writeFiles(company, { 'd/doc.md': 'd' })
  const writeFile = fs.promises.writeFile
  fs.promises.writeFile = (async () => { throw Object.assign(new Error("EACCES: permission denied, open '/x'"), { code: 'EACCES' }) }) as typeof fs.promises.writeFile
  try {
    assert.equal(await refusal('d/doc.md'), '画像を保存できませんでした。もう一度試してください')
  } finally {
    fs.promises.writeFile = writeFile
  }

  // A skill's document: the images would be skill files, which this member may not change.
  const skills = h.companyDir('images-skills')
  await h.allowRoot(skills)
  writeFiles(skills, { '.claude/skills/report/SKILL.md': '---\nname: report\n---\n' })
  git(h.base, skills, ['init', '-q', '-b', 'main'])
  writePrivateScopesCache(skills, { companyId: 'img-skills', version: 'v', fetchedAt: new Date().toISOString(), scopes: [] })
  h.server.on('GET', '/api/companies/img-skills/me/capabilities', { json: { success: true, data: { role: 'member', managedDepartmentFolders: [], skillEditing: { everywhere: false, folders: [] } } } })
  const r = await h.invoke<{ success: boolean; error?: string }>('editor:saveImage', path.join(skills, '.claude/skills/report/SKILL.md'), PNG)
  assert.match(String(r.error), /Skill を直せる人/)
  assert.equal(fs.existsSync(path.join(skills, '.claude/skills/report/images')), false)
})
