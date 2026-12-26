// A full path the main process hands to the screen is one the screen can cut at `/` (shared/pc-path.ts `screenPath`), on
// every PC. Plain Node; the real IPC part means most on Windows, and passes on a Mac as it always did.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { loadMain, writeFiles } from './ipc-harness/main-harness.ts'
import { screenPath } from '../shared/pc-path'
import { AllowedRoots } from '../electron/allowed-roots'
import { createChatPlaces } from '../electron/features/chat/place'
import { parseRememberedCompany } from '../src/features/company/restore-company'
import { safeReadEditorState } from '../src/features/editor/hooks/useEditorPersistence'
import { withoutComments } from '../../shared/testing/module-imports'

const h = await loadMain()
after(() => h.shutdown())

/** As the screen does (FileTreePanel, the tabs). */
const parentDir = (p: string) => p.substring(0, p.lastIndexOf('/'))
const nameOf = (p: string) => p.split('/').pop()

test('a Windows path is given to the screen with `/`; everything else as it is', () => {
  assert.deepEqual(['C:\\会社\\営業\\a.md', 'c:/会社\\a.md', '\\\\server\\share\\a.md', 'C:/会社/a.md'].map(screenPath), ['C:/会社/営業/a.md', 'c:/会社/a.md', '//server/share/a.md', 'C:/会社/a.md'])
  for (const kept of ['/Users/m/会社/a\\b.md', '/Users/m/C:\\a.md', '/', '', '営業\\a.md', 'record:01ABC', 'C:', 'view:tasks']) assert.equal(screenPath(kept), kept)
})

type Entry = { name: string; path: string; children?: Entry[] }

test('what the screen lists it can rename, make a file beside and name, through the real IPC', async () => {
  const native = h.companyDir('screen-paths')
  writeFiles(native, { '営業部/提案.md': '1' })
  h.fake.openDialogResults.push({ canceled: false, filePaths: [native] })
  const root = await h.invoke<string>('dialog:selectDirectory')
  assert.equal(root, native.split(path.sep).join('/'))
  const [folder] = await h.invoke<Entry[]>('fs:readDirectory', root)
  assert.equal(folder.path, `${root}/営業部`)
  const [file] = await h.invoke<Entry[]>('fs:readDirectory', folder.path)
  assert.equal(parentDir(file.path), folder.path)
  assert.equal(nameOf(file.path), '提案.md')
  const tree = await h.invoke<Entry[]>('fs:readDirectoryTree', root, 2)
  assert.deepEqual(tree.map(n => [n.path, n.children?.map(c => c.path)]), [[folder.path, [file.path]]])
  const renamed = `${parentDir(file.path)}/見積.md`
  assert.deepEqual(await h.invoke('fs:rename', file.path, renamed), { success: true, newPath: renamed })
  assert.deepEqual(await h.invoke('fs:createFile', `${parentDir(file.path)}/新しい.md`, ''), { success: true })
  assert.deepEqual(fs.readdirSync(path.join(native, '営業部')).sort(), ['新しい.md', '見積.md'].sort())
})

test('the consultation works in the PC\'s own spelling of the folder the screen named', async () => {
  const native = h.companyDir('screen-place')
  writeFiles(native, { '営業部/a.md': '1' })
  const paths = new AllowedRoots()
  paths.add(native)
  const asked: string[] = []
  const place = createChatPlaces({ paths, companyFolderRefusal: async (_, folder) => { asked.push(folder); return null }, generation: () => 0 })
  const root = screenPath(native)
  assert.deepEqual(await place({ companyId: 'co', companyRootPath: root, workingDirectory: `${root}/営業部` }), { companyId: 'co', companyRoot: native, workingDirectory: path.join(native, '営業部') })
  assert.deepEqual(asked, [native])
})

test('what the screen saved before is read in the spelling it gets now, one file one tab', () => {
  const company = (rootPath: unknown) => parseRememberedCompany<{ id: string; rootPath: string; createdAt: Date }>(JSON.stringify({ id: 'co', rootPath, createdAt: '2026-12-01' }))?.rootPath
  assert.deepEqual([company('C:\\co'), company('/Users/m/会社'), company(1)], ['C:/co', '/Users/m/会社', undefined])
  const saved = { openFiles: ['C:\\co\\a.md', 'C:/co/a.md', 'record:01ABC', '/Users/m/a\\b.md'], activeFilePath: 'C:\\co\\a.md', pinned: ['C:\\co\\a.md'] }
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => JSON.stringify(saved) } })
  try {
    const read = safeReadEditorState('co', 'files')
    assert.deepEqual([read?.openFiles, read?.activeFilePath, read?.pinned], [['C:/co/a.md', 'record:01ABC', '/Users/m/a\\b.md'], 'C:/co/a.md', ['C:/co/a.md']])
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had)
    else delete (globalThis as { localStorage?: unknown }).localStorage
  }
})

/** Text of the contract whose name says a path and whose type is plain text: why it is no `FullPath`. */
const NO_FULL_PATH: Record<string, string[]> = {
  'company-relative, with `/`': ['DepartmentInfo.folder', 'GitGrepResult.file', 'FolderSizesResponse.path', 'GitResult.path'],
  'the server\'s, no place on this PC': ['CompanyInfo.repoPath'],
  'the screen\'s own word, sent back': ['DownloadProgress.repoPath'],
  'handed back to main, or only asked whether it is there': ['EditorBackupResult.backupPath', 'GitResult.backupPath', 'GitResult.nestedRepoBackupPath', 'GitResult.protectedBackupPath', 'GitResult.writeDeniedBackupPath',
    'GitResult.outsideCheckoutBackupPath', 'GitResult.reservedPathBackupPath', 'GitResult.largeFileBackupPath', 'GitResult.recoveryBackupPath', 'GitResult.madePublicBackupPath', 'GitResult.movedAsideBackupPath',
    'BackupInfo.path', 'BackupRestoreResult.keptPath'],
  'a program, shown as it is': ['ClaudeCodeStatus.cliPath'],
  'no screen reads it': ['ToolInfo.path'],
  'waits for the folder setup\'s own change': ['companySetup:defaultParentFolder.folder'],
}

test('a new path in the contract says whether it is a full one', () => {
  const source = withoutComments(fs.readFileSync(new URL('../shared/ipc-contract.ts', import.meta.url), 'utf8'), 'ipc-contract.ts')
  const found = new Set<string>()
  let owner = ''
  for (const line of source.split('\n')) {
    owner = /^export (?:interface|type) (\w+)/.exec(line)?.[1] ?? owner
    // The preload's functions take what the screen says; a channel's `args` too.
    if (owner === 'ElectronAPI') continue
    const channel = /^\s+'([\w:-]+)': (.*)/.exec(line)
    const at = channel ? channel[2].indexOf('result:') : 0
    if (channel && at < 0 && channel[2].startsWith('{ args')) continue
    if (channel && /^\[/.test(channel[2]) && !/IpcEventChannels/.test(owner)) continue
    for (const m of (channel ? channel[2].slice(Math.max(at, 0)) : line).matchAll(/(\w*(?:[pP]ath|[fF]older|[dD]ir|[fF]ile))\??: string(?!\[)/g)) found.add(`${channel?.[1] ?? owner}.${m[1]}`)
  }
  assert.deepEqual([...found].sort(), Object.values(NO_FULL_PATH).flat().sort(), 'a full path is typed FullPath (screenPath makes it); anything else is listed with its reason')
})
