// Every IPC handler that takes a local path checks it against the allowed
// roots (electron/allowed-roots.ts, `AllowedRoots.validate`: inside a company
// folder by name AND by real location). Splitting main.ts into modules must
// keep that true for every handler, including ones added later:
//
//  - each handler parameter whose name says path / root / folder / dir (from
//    the IPC inventory, i.e. the source as written) must be listed below:
//    GUARDED (an absolute local path the handler validates) or EXEMPT (not a
//    local path to check, with the reason);
//  - each GUARDED parameter is called with a path outside every root, the
//    others with valid values inside one, and `AllowedRoots.validate` must
//    have been asked about that exact path — and the handler must not report
//    success.
//
// The per-handler failure values are pinned in ipc-fs.test.ts / ipc-git.test.ts.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMain, writeFiles, type MainHarness } from './ipc-harness/main-harness.ts'
import { contractFromSource, staticMainChannels } from './ipc-harness/inventory.ts'
import { AllowedRoots } from '../electron/allowed-roots.ts'
import { BrowserWindow } from './ipc-harness/fake-electron.ts'

/** A valid path inside the registered root (replaced per call). */
const IN = Symbol('inside')
const IN_FILE = Symbol('inside file')

/**
 * channel → its arguments (IN = a folder inside the root) and the indexes that are checked local paths.
 * `fromChatWindow`: only a consultation's own window may call it (it is called from one opened in IN).
 * `fromMainFrame`: only the main window's main frame may call it (called so once the app started).
 */
const GUARDED: Record<string, { args: unknown[]; paths: number[]; fromChatWindow?: true; fromMainFrame?: true }> = {
  'fs:readDirectory': { args: [IN], paths: [0] },
  'fs:readDirectoryTree': { args: [IN, 2], paths: [0] },
  'fs:readFile': { args: [IN_FILE], paths: [0] },
  'fs:readFileBinary': { args: [IN_FILE], paths: [0] },
  'fs:openVideo': { args: [IN_FILE], paths: [0] },
  'fs:openDocument': { args: [IN_FILE], paths: [0] },
  'preview:open': { args: [IN_FILE], paths: [0] },
  'docView:open': { args: [IN_FILE], paths: [0], fromMainFrame: true },
  'fs:writeFile': { args: [IN_FILE, 'x'], paths: [0] },
  'fs:createFile': { args: [IN_FILE, 'x'], paths: [0] },
  'fs:createDirectory': { args: [IN], paths: [0] },
  'fs:exists': { args: [IN], paths: [0] },
  'fs:delete': { args: [IN_FILE], paths: [0] },
  'fs:rename': { args: [IN_FILE, IN_FILE], paths: [0, 1] },
  'fs:move': { args: [IN_FILE, IN_FILE], paths: [0, 1] },
  'fs:copy': { args: [IN_FILE, IN_FILE], paths: [0, 1] },
  'fs:copyFromExternal': { args: [IN_FILE, IN_FILE], paths: [1] },
  'fs:stat': { args: [IN], paths: [0] },
  'fs:watch': { args: [IN], paths: [0] },
  'fs:unwatch': { args: [IN], paths: [0] },
  'fs:startDrag': { args: [IN_FILE], paths: [0] },
  'editor:backupBeforeOverwrite': { args: [IN, IN_FILE], paths: [0, 1] },
  'editor:backupEdits': { args: [IN, IN_FILE, 'x'], paths: [0, 1] },
  'editor:saveImage': { args: [IN_FILE, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).buffer], paths: [0] },
  'env:status': { args: [IN], paths: [0] },
  'env:update': { args: [IN, { A: '1' }], paths: [0] },
  'brokerKeys:moveFromEnv': { args: ['co', IN, 'OPENAI_API_KEY'], paths: [1] },
  'privateFolders:reservedPathRefusal': { args: [IN_FILE], paths: [0] },
  'git:sync': { args: [IN, 'co', 'msg'], paths: [0] },
  'aiTurns:claim': { args: ['co', 'deal-0a1b2c3d4e5f', 1, 'conv-guard-0001', IN], paths: [4] },
  'pluginSteps:start': { args: ['co', 'deal-0a1b2c3d4e5f', 'sample-sales', 'prepare', IN], paths: [4] },
  'pluginSteps:continue': { args: ['co', 'deal-0a1b2c3d4e5f', IN], paths: [2] },
  'git:autoSync': { args: [IN, 'co', 'receive', { unsavedEdits: false, needsMember: false, offline: false }], paths: [0] },
  'git:preview': { args: [IN], paths: [0] },
  'git:generateSummary': { args: [IN], paths: [0] },
  'git:revertFile': { args: [IN, 'a.txt', 'modified'], paths: [0] },
  'git:fileDiff': { args: [IN, 'a.txt', 'modified'], paths: [0] },
  'git:commitFileDiff': { args: [IN, 'abcdef0', 'a.txt'], paths: [0] },
  'git:listFiles': { args: [IN, ''], paths: [0] },
  'git:unsharedLargeFiles': { args: [IN], paths: [0] },
  'git:grep': { args: [IN, 'q', ''], paths: [0] },
  'git:log': { args: [IN, '', 5], paths: [0] },
  'git:setupCompanyRemote': { args: [IN, 'co', []], paths: [0] },
  'git:inspectCompanyFolder': { args: [IN, 'co'], paths: [0] },
  'companySetup:openWorkingFolder': { args: [IN, 'co'], paths: [0] },
  'git:sparseGetExclusions': { args: [IN], paths: [0] },
  'git:sparseSetExclusions': { args: [IN, []], paths: [0] },
  'git:sparseUncommittedChanges': { args: [IN, []], paths: [0] },
  'git:folderSizes': { args: [IN, '', '', []], paths: [0] },
  'backup:list': { args: [IN], paths: [0] },
  'backup:restore': { args: [IN, 'b', 'a.txt'], paths: [0] },
  'backup:openFolder': { args: [IN], paths: [0] },
  'skills:list': { args: [IN, '', 'd'], paths: [0] },
  'skills:publish': { args: [IN, 'x/.claude/skills/s/'], paths: [0] },
  // The folder Claude Code's sign-in is checked / started in; outside → no folder (unknown, nothing started).
  'config:getClaudeCodeStatus': { args: [IN], paths: [0] },
  'claudeSignIn:start': { args: [IN], paths: [0] },
  'skills:makePrivate': { args: [IN, 'x/.claude/skills/s/'], paths: [0] },
  'skills:toggleNurturing': { args: [IN_FILE, true], paths: [0] },
  'chatWindow:openFile': { args: [IN_FILE], paths: [0], fromChatWindow: true },
  'afterMeeting:read': { args: ['c1', IN, `occ.${'a'.repeat(32)}`], paths: [1] },
  'afterMeeting:note': { args: ['c1', IN, `occ.${'a'.repeat(32)}`, { kind: 'draft-dismissed' }], paths: [1] },
  // A rich reply kept as a page: the company folder is checked; the page's place is main's (a today folder of the app's shape).
  'replyPage:save': { args: [IN, '営業部/.personal/inbox/日付別/2026/20261128', { companyId: 'co', sessionId: 'conv-guard-0001' }, '<p>x</p>'], paths: [0] },
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // lane A ▲
  // lane B ▼
  // lane B ▲
  // lane C ▼
  'skillShelf:publish': { args: [IN, IN, null, false], paths: [0, 1] },
  'skillShelf:editLocally': { args: [IN, IN], paths: [0, 1] },
  'skillShelf:restoreCompany': { args: [IN, IN], paths: [0, 1] },
  'skillShelf:requestPublish': { args: [IN, IN, false], paths: [0, 1] },
  'skillAsk:state': { args: [IN, IN], paths: [0, 1] },
  'skillAsk:ask': { args: [IN, IN], paths: [0, 1] },
  'skillAsk:place': { args: [IN, 'approval-abc123', `sha256:${'a'.repeat(64)}`, 'ok'], paths: [0] },
  'skillShelf:openBackup': { args: [IN, IN], paths: [0, 1] },
  // lane C ▲
}

/** Parameters named like a path that are not a local path to check (channel → parameter → why). */
const EXEMPT: Record<string, Record<string, string>> = {
  'tomari:made': { root: 'the company folder on screen, taken only when it is exactly one of the registered roots (allowedRoots.rootOf) and its private-scopes record names the company; the files read or opened are company paths from とまり\'s own record, each checked there (no link, real path inside)' },
  'tomari:openMade': { root: 'the company folder on screen, taken only when it is exactly one of the registered roots (allowedRoots.rootOf) and its private-scopes record names the company; the files read or opened are company paths from とまり\'s own record, each checked there (no link, real path inside)' },
  'viewers:canOpen': { companyPath: 'a company path sent to the server (fileLinkPath-checked); nothing on this PC is read or written' },
  'fs:registerAllowedRoot': { dirPath: 'adds no new root: only a folder already inside one (validated in the handler, features/fs/company-roots.ts)' },
  'fs:openCompanyFolder': { folder: 'opens a root only for the signed-in account\'s company and that company\'s own folder (features/fs/company-roots.ts; ipc-fs.test.ts 「roots: …」); nothing is read or written' },
  'fs:copyFromExternal': { sourcePath: 'a Finder drop comes from outside by design: only from a File the member dropped (OUTSIDE_READS below), only read (copied), checked against the drop rule' },
  'backup:restore': { filePath: 'relative to the backup and the repository; both joined paths are checked' },
  'git:revertFile': { filePath: 'a repository pathspec; a new file is checked after joining' },
  'git:fileDiff': { filePath: 'a repository pathspec; a new file is checked after joining' },
  'git:commitFileDiff': { filePath: 'a repository pathspec' },
  'git:listFiles': { folderPath: 'a folder inside the repository (git-search.ts normalizeSearchFolder)' },
  'git:grep': { folderPath: 'a folder inside the repository (git-search.ts normalizeSearchFolder)' },
  'git:log': { folderPath: 'a repository pathspec (a folder or one file); a private folder clone it lies in is validated before use' },
  'google:untrustDriveFolder': { folderId: 'a Google Drive folder id (shape-checked), sent to the server; nothing on disk is touched' },
  'recordViews:forFile': { companyPath: 'a company path sent to the server (fileLinkPath-checked), never read from disk' },
  'git:setupCompanyRemote': { selectedPaths: 'department folder names to download' },
  'git:folderSizes': { folder: 'a repository folder sent to the server' },
  'tasks:linkFile': { companyPath: 'a company-relative path sent to the server (records.md "Linking files later"); nothing local is read or written' },
  'tasks:share': { folder: 'a company-relative department folder sent to the server (records.md "Owner-only records"); nothing local is read or written' },
  'tasks:makeBundlePrivate': { folder: 'a company-relative private folder the app just made, sent to the server (records.md "Making a 案件・プロジェクト private"); nothing local is read or written' },
  'tasks:unlinkFile': { companyPath: 'a company-relative path sent to the server; nothing local is read or written' },
  'git:sparseUncommittedChanges': { folders: 'repository folders (git pathspecs)' },
  'privateFolders:createContext': { parentPath: 'a company-relative folder sent to the server' },
  'skills:list': { departmentFolder: 'relative to the checked root: absolute / .. refused, the joined path validated and kept under that root (ipc-app.test.ts)' },
  'skills:publish': { skillRelativePath: 'a .gitignore line (one line, checked), not a file access' },
  'skills:makePrivate': { skillRelativePath: 'a .gitignore line (one line, checked), not a file access' },
  'plugins:makeDocument': {
    rootPath: 'handed only to the page saver replyPage:save uses, which validates it before anything is made (createPageSaver; asked after the server answered, so not probed here)',
    todayFolder: 'as replyPage:save\'s',
  },
  'replyPage:save': { todayFolder: 'a company-relative today folder, only of the app\'s exact shape (isTodayFolderPath), joined to the checked root by main and the result validated again (ipc-reply-pages.test.ts)' },
  // Lanes (ipc-and-main-process.md "Lane markers"): add only right under your lane's ▼.
  // lane A ▼
  // lane A ▲
  // lane B ▼
  // lane B ▲
  // lane C ▼
  // lane C ▲
}

/**
 * The channels whose path argument main reads OUTSIDE every company folder, and the one preload function that calls
 * each. Such a path must come from Electron for a File the OS handed the page (a Finder drop), never from a string
 * the page names: a script in the page (an XSS) otherwise reads any file of the member's account (audit 2026-12-05
 * #2). preload-adapters.test.ts pins that a named path sends nothing.
 */
const OUTSIDE_READS: Record<string, { param: string; preload: string }> = {
  'fs:copyFromExternal': { param: 'sourcePath', preload: 'copyFromExternal' },
}

const PATH_LIKE = /path|root|folder|dir/i

/** Parameter names of a handler as written (`a: string, b?: X = 1` → a, b). */
function paramNames(params: string): string[] {
  if (params.startsWith('<')) return [] // a function reference, not an inline handler
  const names: string[] = []
  let depth = 0
  let current = ''
  for (const ch of params) {
    if ('{[(<'.includes(ch)) depth++
    if ('}])>'.includes(ch)) depth--
    if (ch === ',' && depth === 0) { names.push(current); current = '' } else current += ch
  }
  if (current.trim()) names.push(current)
  return names.map(p => p.trim().split(/[?:=\s]/)[0])
}

let h: MainHarness
let root: string
before(async () => {
  h = await loadMain()
  root = h.companyDir('guard')
  writeFiles(root, { 'a.txt': 'a' })
  await h.allowRoot(root)
})
after(() => h.shutdown())

test('every path-like handler parameter is either checked against the allowed roots or exempt with a reason', () => {
  const main = staticMainChannels()
  const found: string[] = []
  for (const [channel, { params }] of [...Object.entries(main.handle), ...Object.entries(main.on)]) {
    paramNames(params).forEach((name, index) => {
      if (!PATH_LIKE.test(name)) return
      found.push(`${channel} ${name}`)
      const guarded = GUARDED[channel]?.paths.includes(index)
      const exempt = EXEMPT[channel]?.[name]
      assert.ok(guarded || exempt, `${channel}: parameter ${index} '${name}' looks like a path. Validate it (allowed roots) and add it to GUARDED in this test, or add it to EXEMPT with the reason.`)
      assert.ok(!(guarded && exempt), `${channel} '${name}' is both GUARDED and EXEMPT`)
    })
  }
  // No stale entries: every listed channel still exists.
  for (const channel of [...Object.keys(GUARDED), ...Object.keys(EXEMPT)]) {
    assert.ok(main.handle[channel] || main.on[channel], `${channel} is listed here but no longer registered`)
  }
  assert.ok(found.length > 50)
})

test('each guarded parameter reaches AllowedRoots.validate, and an outside path is refused', async () => {
  const seen: string[] = []
  const original = AllowedRoots.prototype.validate
  AllowedRoots.prototype.validate = function (this: AllowedRoots, inputPath, options) {
    seen.push(inputPath)
    return original.call(this, inputPath, options)
  }
  try {
    const outside = path.join(h.base, 'outside-guard')
    type Sender = 'any' | 'chat' | 'mainFrame'
    const probeAll = async (sender: Sender, call: (channel: string, args: unknown[]) => Promise<unknown>) => {
      for (const [channel, { args, paths, ...options }] of Object.entries(GUARDED)) {
        if ((options.fromChatWindow ? 'chat' : options.fromMainFrame ? 'mainFrame' : 'any') !== sender) continue
        for (const index of paths) {
          const probe = path.join(outside, channel.replace(/[^a-zA-Z]/g, '_'), String(index))
          const callArgs = args.map((a, i) => i === index ? probe : a === IN ? root : a === IN_FILE ? path.join(root, 'a.txt') : a)
          seen.length = 0
          let result: unknown
          try {
            result = await call(channel, callArgs)
          } catch (error) {
            result = error
          }
          assert.ok(seen.includes(probe), `${channel}: argument ${index} never reached AllowedRoots.validate`)
          const answer = (typeof result === 'object' && result !== null ? result : {}) as { success?: unknown; ok?: unknown }
          const succeeded = result === true || answer.success === true || answer.ok === true
          assert.ok(!succeeded, `${channel}: an outside path in argument ${index} succeeded: ${JSON.stringify(result)}`)
        }
      }
    }
    await probeAll('any', async (channel, args) => h.fake.handlers.has(channel) ? await h.invoke(channel, ...args) : h.send(channel, ...args))
    // Last: the main window opens a consultation window in the root, which then calls.
    await h.startApp()
    assert.deepEqual(await h.invoke('chatWindow:open', 'guard-session', { companyId: 'guard', companyName: 'Guard', rootPath: root }), { ok: true, focused: false })
    const chatWindow = BrowserWindow.all.at(-1)!.webContents
    await probeAll('chat', (channel, args) => h.invokeAs(chatWindow, channel, ...args))
    // The main window's own page (its main frame), as Electron's invoke event names it.
    const mainWindow = BrowserWindow.all[0].webContents
    const mainFrame = { frameTreeNodeId: 1 }
    await probeAll('mainFrame', async (channel, args) => {
      const handler = h.fake.handlers.get(channel)!
      return handler({ sender: Object.assign(Object.create(mainWindow), { mainFrame }), senderFrame: mainFrame }, ...args)
    })
  } finally {
    AllowedRoots.prototype.validate = original
  }
})

test('a path main reads outside the company folders comes only from a dropped File, through its one preload function', () => {
  const inventory = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ipc-harness/ipc-inventory.txt'), 'utf-8').split('\n')
  for (const [channel, { param, preload }] of Object.entries(OUTSIDE_READS)) {
    assert.ok(EXEMPT[channel]?.[param], `${channel} '${param}' reads outside the roots: it stays EXEMPT, with this reason`)
    const callers = inventory.filter(line => line.startsWith('preload ') && line.split(' -> ')[1]?.split(' ; ').some(call => call.startsWith(`invoke ${channel}(`)))
    assert.deepEqual(callers.map(line => line.split(' ')[1]), [preload], `${channel}: only ${preload} may call it`)
    const type = contractFromSource().types[`ElectronAPI.${preload}`]
    assert.match(type ?? '', /^\w+: \([^:,()]+: File,/, `${preload} takes the dropped File, never a path the page names`)
  }
})
