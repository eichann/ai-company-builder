// The spellings of one Windows path (shared/pc-path.ts), read once for everything that asks where a written path lies.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { placeInCompany, windowsFullPath, writtenFrom } from '../shared/pc-path'
import { describePath } from '../shared/agent-events'
import { newFilesOfCall } from '../shared/consultation-task'
import { companyRelativePath } from '../shared/review-request'
import { companyPath } from '../shared/tool-display-text'
import { toCompanyPath } from '../electron/company-files/tools'
import { bashWriteTargets, decideToolWrite, personalWriteTargets, unreadPathMessage, type WriteGuard } from '../electron/write-guard'
import { createPrivateReadState, decidePrivateWrite, foldersNamedIn, hasReadPrivate, noteToolInput } from '../electron/private-read-guard'
import { withoutComments } from '../../shared/testing/module-imports'

const ROOT = 'C:\\Users\\yamada-taro\\Documents\\AI Company Builder\\acme'
const at = (written: string, cwd?: string) => { const p = placeInCompany(ROOT, written, cwd); return p.kind === 'inside' ? p.rel : `(${p.kind})` }

const IN = 'Users/yamada-taro/Documents/AI Company Builder/acme/営業/a.md'
const SAME = [`C:/${IN}`, `C:\\${IN.replaceAll('/', '\\')}`, `c:/${IN}`, `/c/${IN}`, `/C/${IN}`, `/cygdrive/c/${IN}`, `\\\\?\\C:\\${IN.replaceAll('/', '\\')}`,
  `//?/C:/${IN}`, `\\\\.\\C:\\${IN}`, `/${IN}`, `\\${IN}`, `C:/${IN.toUpperCase()}`,
  `C:/../${IN}`, `C:/Users/x/../../${IN}`, `C:/${IN.normalize('NFD')}`, `///c/${IN}`, '営業/a.md', '.\\営業\\a.md']

test('every spelling of one file is that file', () => {
  for (const written of SAME) assert.equal(at(written).toLowerCase(), '営業/a.md', written)
  assert.equal(at('a.md', `${ROOT}\\営業`), '営業/a.md')
  assert.equal(at('../a.md', `/c/Users/yamada-taro/Documents/AI Company Builder/acme/営業`), 'a.md')
  assert.equal(at(ROOT), '')
})

test('outside is said only of what is surely elsewhere', () => {
  for (const written of ['D:/a.md', '/d/a.md', 'C:/Windows/a.md', `${ROOT}2\\a.md`, 'C:\\', '/tmp/a.md', '/usr/bin/x', '//server/share/a.md', '\\\\?\\UNC\\server\\share\\a.md',
    '..\\a.md', 'C:/Users/YAMADA~1/AppData/Local/Temp/a.md']) assert.equal(at(written), '(outside)', written)
})

test('a spelling not read is unknown, never outside', () => {
  for (const written of [`C:/${IN}.`, `C:/${IN} . `, `C:/${IN.replace('営業/', '営業. /')}`, '~', '~/a.md', '~\\a.md', 'C:a.md', 'C:', '営業/a.md:x', '営業/a.md::$DATA', '\\\\?\\Volume{0a}\\a.md', '//localhost/share/a.md', '//127.0.0.1/c$/a.md', '//pc/C$/a.md',
    '/proc/cygdrive/c/a.md', '/cygdrive/a.md', '//server', '営業/.../a.md', 'C:/Users/YAMADA~1/Documents/AI Company Builder/acme/a.md', 'C:/Users/yamada-taro/DOCUME~1/AICOMP~1/acme', '営業/REPORT~1.MD']) {
    assert.equal(at(written), '(unknown)', written)
  }
  assert.equal(windowsFullPath('~/a', ROOT), null)
})

test('a folder on a share, and a folder known by its short name', () => {
  const share = '\\\\Server\\Share\\acme'
  assert.deepEqual(placeInCompany(share, '//server/share/acme/a.md'), { kind: 'inside', rel: 'a.md' })
  assert.deepEqual(placeInCompany(share, 'C:/acme/a.md'), { kind: 'outside' })
  assert.deepEqual(placeInCompany('C:\\Users\\YAMADA~1\\acme', 'C:/Users/YAMADA~1/acme/a.md'), { kind: 'inside', rel: 'a.md' })
  assert.deepEqual(placeInCompany('C:\\Users\\YAMADA~1\\acme', 'C:/Users/yamada-taro/acme/a.md'), { kind: 'unknown' })
})

test('on a Mac a path is read as it always was', () => {
  const mac = (written: string, cwd?: string) => placeInCompany('/Users/m/会社', written, cwd)
  const inside = (rel: string) => ({ kind: 'inside', rel })
  for (const [written, rel] of [['a.md.', 'a.md.'], ['a:b.md', 'a:b.md'], ['~/a.md', '~/a.md'], ['REPORT~1.MD', 'REPORT~1.MD'], ['/USERS/m/会社/a.md', 'a.md'], ['/Users/m/会社/x/../a.md', 'a.md']]) assert.deepEqual(mac(written), inside(rel), written)
  for (const written of ['/c/Users/m/会社/a.md', '/Users/m/a.md', '../a.md', '/../a.md', 'C:/a.md', '/proc/x']) assert.deepEqual(mac(written), { kind: 'outside' }, written)
  assert.equal(writtenFrom('/Users/m', 'C:/a'), '/Users/m/C:/a')
  assert.deepEqual(bashWriteTargets('echo x > "C:\\a\\b.md"'), [])
})

test('what a tool call wrote is read the same way by everything that asks', () => {
  const ctx = { companyRoot: ROOT, cwd: ROOT, home: 'C:\\Users\\yamada-taro' }
  for (const written of SAME.filter(w => w !== w.toUpperCase() && !w.includes('ACME'))) {
    assert.deepEqual(describePath(written, ctx), { kind: 'file', path: '営業/a.md' }, written)
    assert.equal(companyRelativePath(written, ROOT), '営業/a.md', written)
    assert.equal(toCompanyPath(written, ROOT), '営業/a.md', written)
    assert.equal(companyPath(written, ROOT), '営業/a.md', written)
  }
  assert.deepEqual(describePath('/c/Users/yamada-taro/.ssh/config', ctx), { kind: 'outside', sensitive: 'ssh' })
  assert.equal(companyRelativePath('~/a.md', ROOT), null)
  assert.equal(toCompanyPath('D:/a.md', ROOT), null)
  assert.equal(companyPath('D:/秘/a.md', ROOT), 'a.md')
  const made = (dir: string) => newFilesOfCall({ tool: 'Bash', input: { command: `cd ${dir} && cat > a.md` }, cwd: ROOT }, ctx, () => false, c => bashWriteTargets(c, true))
  for (const dir of ['営業', `"/${IN.slice(0, -5)}"`, `"/c/${IN.slice(0, -5)}"`, `"C:/${IN.slice(0, -5)}"`]) assert.deepEqual(made(dir), ['営業/a.md'], dir)
})

test('a command names a file as the shell reads it', () => {
  const targets = (command: string) => bashWriteTargets(command, true)
  assert.deepEqual(targets('echo x > "C:\\a\\b.md"'), ['C:\\a\\b.md'])
  assert.deepEqual(targets('echo x > "C:\\\\a\\\\b.md"'), ['C:\\a\\b.md'])
  assert.deepEqual(targets("echo x | tee 'C:\\a\\b.md'"), ['C:\\a\\b.md'])
  assert.deepEqual(targets('echo x > /c/a\\ b/c.md'), ['/c/a b/c.md'])
  assert.deepEqual(targets('echo x > C:\\a\\b.md'), ['C:ab.md'])
  assert.deepEqual(targets('echo x > "$HOME\\b.md"'), [])
  assert.deepEqual(targets('echo x > REPORT~1/b.md'), ['REPORT~1/b.md'])
  assert.deepEqual(targets('echo x > ~/b.md'), [], 'the shell reads it')
  assert.deepEqual(bashWriteTargets('echo x > REPORT~1/b.md'), [], 'a Mac as before')
})

const guard = (more: Partial<WriteGuard> = {}): WriteGuard => ({ root: ROOT, getAccess: () => undefined, getInstructionAuthority: () => ({ role: 'member', managedFolders: [] }), ...more })
const asked = (w: string) => `echo x > '${w}'`

test('a rule for one file holds for its every spelling, and an unread one is sent back to be written another way', () => {
  for (const written of SAME) {
    const file = written.replace(/営業.*$/, '').replace(/$/, 'CLAUDE.md')
    if (!/acme/i.test(file)) continue
    for (const [tool, input] of [['Write', { file_path: file }], ['Bash', { command: asked(file) }]] as const) {
      const d = decideToolWrite(guard(), tool, input, ROOT)
      assert.equal(d.deny && d.code, 'instruction-file', `${tool} ${file}`)
    }
  }
  for (const written of ['~/a.md', 'C:a.md', '営業/a.md:x', '営業/REPORT~1.MD']) {
    for (const [tool, input] of [['Write', { file_path: written }], ['Bash', { command: asked(written) }]] as const) {
      const d = decideToolWrite(guard(), tool, input, ROOT)
      assert.ok(d.deny && d.message === unreadPathMessage(written), `${tool} ${written}`)
      assert.equal(decideToolWrite(undefined, tool, input, ROOT).deny, true)
    }
  }
  assert.equal(decideToolWrite(guard(), 'Write', { file_path: '/tmp/a.md' }, ROOT).deny, false)
  assert.equal(decideToolWrite(undefined, 'Bash', { command: `echo x > "${ROOT}\\.git\\config"` }, ROOT).deny, true)
  for (const command of ['echo x > GIT~1/config', 'echo x > /c/Users/YAMADA~1/Documents/acme/.git/config']) {
    assert.equal(decideToolWrite(guard(), 'Bash', { command }, ROOT).deny, true, command)
    assert.equal(decideToolWrite(undefined, 'Bash', { command }, ROOT).deny, true, command)
  }
  for (const command of ['git clone https://example.com/x.git C:x', 'git init 営業:x']) {
    const d = decideToolWrite(guard(), 'Bash', { command }, ROOT)
    assert.equal(d.deny && d.code, 'outside-folder', command)
  }
  for (const dir of ['/c/', 'C:/']) {
    const d = decideToolWrite(guard(), 'Bash', { command: `cd "${dir}${IN.slice(0, -5)}" && git clone https://example.com/x.git` }, ROOT)
    assert.equal(d.deny && d.code, 'git-clone', dir)
  }
  assert.equal(decideToolWrite(guard(), 'Bash', { command: 'git clone https://example.com/x.git ~/x' }, ROOT).deny, false, 'the shell\'s own ~ is not a literal word')
  const personal = personalWriteTargets(guard(), 'Bash', { command: `rm "${ROOT}\\営業\\.personal\\a.md"` }, ROOT)
  assert.equal(personal.length, 1)
})

test('a read is judged by the file it names, however it is spelled', () => {
  const context = { root: ROOT, getPrivateFolders: () => ['営業'] }
  for (const written of [...SAME, '営業/REPORT~1.MD', '~/a.md']) {
    const state = createPrivateReadState()
    noteToolInput(context, state, 'Read', { file_path: written }, ROOT)
    assert.equal(hasReadPrivate(state), true, written)
    assert.equal(decidePrivateWrite(context, state, 'Write', { file_path: `/c/${IN.replace('営業/', '')}` }, ROOT).ask, true)
    assert.equal(decidePrivateWrite(context, state, 'Write', { file_path: '~/a.md' }, ROOT).ask, true)
    assert.equal(decidePrivateWrite(context, state, 'Write', { file_path: '/tmp/a.md' }, ROOT).ask, false)
  }
  const other = createPrivateReadState()
  noteToolInput(context, other, 'Read', { file_path: '総務/a.md' }, ROOT)
  assert.equal(hasReadPrivate(other), false)
  assert.deepEqual(foldersNamedIn({ root: ROOT, getPrivateFolders: () => ['経理/給与'] }, '{"stdout":"C:\\\\acme\\\\経理\\\\給与\\\\a.csv"}'), ['経理/給与'])
})

// ---------------------------------------------------------------------------
// One reader
// ---------------------------------------------------------------------------

const CLIENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
/** A drive letter looked for, for another question than "where does this lie?". */
const LOOKS_FOR_A_DRIVE: Record<string, string> = {
  'shared/pc-path.ts': 'the reader',
  'electron/app-log.ts': 'a line of an error\'s stack',
  'electron/git-search.ts': 'a repository path must have none',
  'electron/sync/private-folders.ts': 'a repository path must have none',
  'electron/sync/remote.ts': 'an address, or a folder',
}

test('a path\'s spelling is read in pc-path.ts alone; what an AI wrote is asked of the answer that can be unknown', () => {
  const files = ['electron', 'shared', 'src'].flatMap(dir => (readdirSync(path.join(CLIENT, dir), { recursive: true }) as string[])
    .map(f => path.posix.join(dir, f.split(path.sep).join('/')))).filter(f => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
  const code = new Map(files.map(f => [f, withoutComments(readFileSync(path.join(CLIENT, f), 'utf8'), f)]))
  const drives = [...code].filter(([, text]) => /\[(?:A-Za-z|a-zA-Z|A-Z|a-z)\]\)?:/.test(text)).map(([f]) => f).sort()
  assert.deepEqual(drives, Object.keys(LOOKS_FOR_A_DRIVE).sort(), 'ask placeInCompany / isWrittenFromTop (shared/pc-path.ts)')
  assert.deepEqual([...code].filter(([f, text]) => f.startsWith('electron/') && /\brepoRelativePath\b/.test(text)).map(([f]) => f), [], 'ask placeInCompany: null cannot say "not read"')
})
