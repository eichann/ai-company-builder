// The spellings of one Windows path (shared/pc-path.ts), read once for everything that asks where a written path lies.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isShareOf, placeInCompany, windowsFullPath, writtenFrom } from '../shared/pc-path'
import { isUnreadFromTop, placeInCompany as placeOnThisPc } from '../electron/pc-place'
import { describePath } from '../shared/agent-events'
import { newFilesOfCall } from '../shared/consultation-task'
import { companyRelativePath } from '../shared/review-request'
import { companyPath } from '../shared/tool-display-text'
import { toCompanyPath } from '../electron/company-files/tools'
import { bashWriteTargets, decideToolWrite, keepBeforePersonalWrite, personalWriteTargets, unreadPathMessage, type WriteGuard } from '../electron/write-guard'
import { createPrivateReadState, decidePrivateWrite, foldersNamedIn, hasReadPrivate, noteToolInput } from '../electron/private-read-guard'
import { withoutComments } from '../../shared/testing/module-imports'

const ROOT = 'C:\\Users\\yamada-taro\\Documents\\AI Company Builder\\acme'
const at = (written: string, cwd?: string) => { const p = placeInCompany(ROOT, written, cwd); return p.kind === 'inside' ? p.rel : `(${p.kind})` }

const IN = 'Users/yamada-taro/Documents/AI Company Builder/acme/営業/a.md'
const SAME = [`C:/${IN}`, `C:\\${IN.replaceAll('/', '\\')}`, `c:/${IN}`, `/c/${IN}`, `/C/${IN}`, `\\\\?\\C:\\${IN.replaceAll('/', '\\')}`,
  `//?/C:/${IN}`, `\\\\.\\C:\\${IN}`, `\\${IN}`, `C:/${IN.toUpperCase()}`,
  `C:/Users/x/../../${IN}`, `/c/Users/x/../../${IN}`, `C:/${IN.normalize('NFD')}`, '営業/a.md', '.\\営業\\a.md']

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
    '/proc/cygdrive/c/a.md', '/cygdrive/a.md', '/cygdrive/d/a.md', `/${IN}`, `C:/../${IN}`, `///c/${IN}`, '/d', '/d\\a.md', '../../../../../../a.md', '//server', '営業/.../a.md', 'C:/Users/YAMADA~1/Documents/AI Company Builder/acme/a.md', 'C:/Users/yamada-taro/DOCUME~1/AICOMP~1/acme', '営業/REPORT~1.MD']) {
    assert.equal(at(written), '(unknown)', written)
  }
  assert.equal(windowsFullPath('~/a', ROOT), null)
})

/**
 * Where each spelling led, used in `Q:\r\会社`: [written, Claude Code 2.1.354's Read / Write / Edit / Glob / Grep, Git Bash's `cat`,
 * what we read]. '' = no such file; '?' = not read. Measured on Windows 11 with `Q:` and `R:` two folders, 2026-12-27.
 */
const AS_TOOLS_READ: Array<[written: string, fileTools: string, gitBash: string, read: string]> = [
  ['/r/会社/a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['/R/会社/a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['/r//会社/a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['/r/./会社/a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['/r/会社\\a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['R:/会社/a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['R:/会社\\a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['R://会社/a', 'R:/会社/a', 'R:/会社/a', 'R:/会社/a'],
  ['\\r\\会社\\a', 'Q:/r/会社/a', 'Q:/r/会社/a', 'Q:/r/会社/a'],
  ['\\R\\会社\\a', 'Q:/r/会社/a', 'Q:/r/会社/a', 'Q:/R/会社/a'],
  ['\\r/会社/a', 'Q:/r/会社/a', 'Q:/r/会社/a', 'Q:/r/会社/a'],
  ['\\r\\会社/a', 'Q:/r/会社/a', 'Q:/r/会社/a', 'Q:/r/会社/a'],
  ['\\会社\\a', 'Q:/会社/a', 'Q:/会社/a', 'Q:/会社/a'],
  ['./r/会社/a', 'Q:/r/会社/r/会社/a', 'Q:/r/会社/r/会社/a', 'Q:/r/会社/r/会社/a'],
  // The two do not agree, or one finds nothing.
  ['/r\\会社\\a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['/r\\会社/a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['///r/会社/a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['/./r/会社/a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['/q/../r/会社/a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['/tmp/../r/会社/a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['/../r/会社/a', 'Q:/r/会社/a', 'R:/会社/a', '?'],
  ['/r/../r/会社/a', 'R:/r/会社/a', 'R:/会社/a', '?'],
  ['/r/../会社/a', 'R:/会社/a', '', '?'],
  ['/cygdrive/r/会社/a', 'Q:/cygdrive/r/会社/a', '', '?'],
  ['\\cygdrive\\r\\会社\\a', 'Q:/cygdrive/r/会社/a', 'Q:/cygdrive/r/会社/a', '?'],
  // From the drive's own current folder, which nobody here knows.
  ['r:会社\\a', 'R:/会社/a', 'R:/会社/a', '?'],
  ['r:会社/a', 'R:/会社/a', '', '?'],
  ['q:a', 'Q:/r/会社/a', '', '?'],
  ['/r:/会社/a', '', '', '?'],
  [' /r/会社/a', 'R:/会社/a', '', '?'],
]

test('a Windows path is read as the file tools and Git Bash read it, and not read where they do not agree', () => {
  for (const [written, fileTools, gitBash, read] of AS_TOOLS_READ) {
    assert.equal(windowsFullPath(written, 'Q:\\r\\会社') ?? '?', read, written)
    if (read !== '?') assert.deepEqual([fileTools, gitBash].map(p => p.toLowerCase()), [read, read].map(p => p.toLowerCase()), written)
  }
  // `/r` alone, a folder searched: `Q:\r` to a file tool, `R:\` to Git Bash.
  for (const written of ['/r', '/r\\', '///r']) assert.equal(windowsFullPath(written, 'Q:\\r\\会社'), null, written)
  assert.equal(windowsFullPath('/r/', 'Q:\\r\\会社'), 'R:/')
  // Two slashes of any kind before a name are a share to a file tool.
  for (const written of ['//r/会社/a', '/\\r/会社/a', '\\/r/会社/a']) assert.equal(windowsFullPath(written, 'Q:\\r\\会社'), '//r/会社/a', written)
})

test('a path without its drive is on the drive it is used from', () => {
  const acme = (written: string, cwd?: string) => { const p = placeInCompany('D:\\w\\acme', written, cwd); return p.kind === 'inside' ? p.rel : `(${p.kind})` }
  assert.deepEqual(['\\w\\acme\\a.md', '\\w/acme/a.md', '\\acme\\a.md', '/w/acme/a.md', '/d/w/acme/a.md', '/w\\acme\\a.md', '/w'].map(w => acme(w, 'D:\\w\\acme')),
    ['a.md', 'a.md', '(outside)', '(outside)', 'a.md', '(unknown)', '(unknown)'])
  assert.deepEqual(['\\w\\acme\\a.md', '/w\\acme\\a.md'].map(w => acme(w, 'E:\\x')), ['(outside)', '(unknown)'])
  // From a folder that is not read, only a path that names its drive has a place.
  for (const cwd of ['~/x', '/w', 'D:']) assert.deepEqual(['\\w\\acme\\a.md', '\\x\\a.md', '/tmp/a.md', 'a.md', 'D:/w/acme/a.md', 'E:/a.md'].map(w => acme(w, cwd)), ['(unknown)', '(unknown)', '(unknown)', '(unknown)', 'a.md', '(outside)'], cwd)
  // `/…` below no drive: a file tool's own drive, Git Bash's own folder. The two agree only that it is elsewhere.
  assert.deepEqual(['/acme/a.md', '\\acme\\a.md', '/tmp/a.md'].map(w => placeInCompany('C:\\acme', w).kind), ['unknown', 'inside', 'outside'])
  assert.equal(placeInCompany('C:\\acme', 'a.md', '/acme').kind, 'unknown')
  assert.equal(writtenFrom('E:\\x', '\\w\\acme'), 'E:\\w\\acme')
  assert.equal(writtenFrom('E:\\x', '\\\\server\\share'), '\\\\server\\share')
  // …and stays on it after `cd /d/x`; a Mac's `/d/x` is a folder.
  for (const cd of ['/d/x', '/D/x', 'D:/x', 'D:\\x']) assert.equal(acme(writtenFrom(writtenFrom('C:\\acme', cd), '\\w\\acme\\a.md')), 'a.md', cd)
  assert.equal(writtenFrom(writtenFrom('C:\\acme', '/d/x'), 'E:/y'), 'E:/y')
  assert.equal(writtenFrom('/co', '/d/x'), '/d/x')
})

test('a network folder is another PC\'s only when its name says so plainly', () => {
  const names = ['Tokyo-Sales-Note-0123.example.local', '192.168.0.5', '']
  for (const own of ['\\\\tokyo-sales-note-0123\\Users\\a.md', '//TOKYO-SALES-NOTE-0123/Users/a.md', '\\\\?\\UNC\\Tokyo-Sales-Note-0123\\Users\\a.md', '//tokyo-sales-note-0123.example.local/s/a', '//TOKYO-SALES-NOT/s/a', '//192.168.0.5/s/a', '//tokyo-sales-note-0123@80/s/a', '//tokyo-sales-note-0123./s/a', '//ＴＯＫＹＯ-sales-note-0123 /s/a'])
    assert.equal(isShareOf(names, own), true, own)
  for (const other of ['//tokyo-sales-note/s/a', '//fileserver/s/a', '//192.168.0.6/s/a', '//192/s/a', '//?/C:/a', 'C:/tokyo-sales-note-0123/a', '/tokyo-sales-note-0123/a', '///s/a']) assert.equal(isShareOf(names, other), false, other)

  // Elsewhere: an ordinary name, or four plain numbers.
  for (const odd of ['localhost', '127.0.0.1', '0.0.0.0', '3232235525', '0xc0a80005', '192.168.5', '192.168.000.005', 'fe80--1.ipv6-literal.net', '[::1]', '192', 'localhost ', '127.0.0.1..', '127.0.0.１', '127.0.0.1.nip.io', 'ｌｏｃａｌｈｏｓｔ', 'a b', '١٢٧.0.0.1']) assert.equal(placeInCompany(ROOT, `//${odd}/work/a.md`).kind, 'unknown', odd)
  for (const plain of ['fileserver', '192.168.0.6', 'files.example.local', '3f-printer', '営業部サーバー', 'サーバー_2', 'fileserver.', 'fileserver@8080']) assert.equal(placeInCompany(ROOT, `//${plain}/work/a.md`).kind, 'outside', plain)

  const own = `\\\\${os.hostname()}\\work\\a.md`
  assert.deepEqual([own, '//fileserver.example/work/a.md'].map(w => placeOnThisPc(ROOT, w).kind), ['unknown', 'outside'])
  assert.equal(placeOnThisPc(ROOT, 'a.md', path.win32.dirname(own)).kind, 'unknown')
  assert.equal(isUnreadFromTop(ROOT, own), true)
  assert.equal(decideToolWrite(guard(), 'Write', { file_path: own }, ROOT).deny, true)
  assert.equal(decideToolWrite(guard(), 'Write', { file_path: '//fileserver.example/work/a.md' }, ROOT).deny, false)
  // A company folder that is itself on a share, and a Mac: as they were.
  const share = `\\\\${os.hostname()}\\work`
  assert.deepEqual(placeOnThisPc(share, own), { kind: 'inside', rel: 'a.md' })
  assert.deepEqual(placeOnThisPc(share.replace(/\\/g, '/'), own), { kind: 'inside', rel: 'a.md' })
  assert.deepEqual(placeOnThisPc('/co', `//${os.hostname()}/a.md`), placeInCompany('/co', `//${os.hostname()}/a.md`))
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
  // Of the Windows table, only what is not written from the top is in the folder.
  const below: Record<string, string> = { './r/会社/a': 'r/会社/a', 'r:会社\\a': 'r:会社/a', 'r:会社/a': 'r:会社/a', 'q:a': 'q:a', ' /r/会社/a': ' /r/会社/a' }
  for (const [written] of AS_TOOLS_READ) {
    assert.deepEqual(mac(written), written in below ? inside(below[written]) : { kind: 'outside' }, written)
    assert.equal(writtenFrom('/Users/m', written), written.startsWith('/') ? written : `/Users/m/${written}`, written)
  }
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
  for (const written of ['~/a.md', 'C:a.md', '営業/a.md:x', '営業/REPORT~1.MD', '/c\\a.md', '/cygdrive/c/a.md']) {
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
  assert.equal(personalWriteTargets({ root: 'D:\\w\\acme' }, 'Bash', { command: "rm '\\w\\acme\\営業\\.personal\\a.md'" }, 'D:\\w\\acme').length, 1)
})

test('a command that names a personal file keeps it first, or is sent back to be written another way', async () => {
  const kept: string[] = []
  const keeper = (root: string) => guard({ root, keepBeforeWrite: async file => { kept.push(file); return true } })
  const run = async (command: string, root = ROOT) => { kept.length = 0; const d = await keepBeforePersonalWrite(keeper(root), 'Bash', { command }, root); return d.deny ? d.message : kept.length }
  const bs = (p: string) => p.replaceAll('/', '\\')
  const FILE = IN.replace('営業/', '営業/.personal/')
  for (const word of [`"C:/${FILE}"`, `'C:/${FILE}'`, `"/c/${FILE}"`, `'\\${bs(FILE)}'`, `"\\${bs(FILE)}"`, '営業/.personal/a.md', '営業\\\\.personal\\\\a.md', '~/x/.personal/a.md']) {
    for (const command of [`rm ${word}`, `mv ${word} b.md`, `cp b.md ${word}`]) assert.equal(await run(command), word.startsWith('~') ? 0 : 1, command)
  }
  const unread = [`/c${bs(`/${FILE}`)}`, `///c/${FILE}`, `/cygdrive/c/${FILE}`, `/${FILE}`, `C:/../${FILE}`, `../../../../../../../${FILE}`]
  for (const written of unread) {
    for (const command of [`rm '${written}'`, `echo x; mv "${written}" b.md`, `cp b.md '${written}'`, `echo $(rm '${written}')`, `echo hi & rm '${written}'`, `cd x && echo hi > '${written}'`, `[[ -f a ]] ; echo hi > '${written}'`,
      `echo hi > >(tee '${written}')`, `bash <<'EOF'\nrm '${written}'\nEOF`, `cat <<'EOF' > b.md\nx\nEOF\nrm '${written}'`, `cat <<< x\nrm '${written}'`]) assert.equal(await run(command), unreadPathMessage(written), command)
  }
  // Without quotes the shell reads `\\\\` as one `\\`.
  assert.equal(await run('rm \\\\w\\\\acme\\\\営業\\\\.personal\\\\a.md', 'D:\\w\\acme'), 1)
  assert.equal(await run('rm /c\\\\w\\\\.personal\\\\a.md'), unreadPathMessage('/c\\w\\.personal\\a.md'))
  assert.equal(await run("rm $'\\\\w\\\\acme\\\\営業\\\\.personal\\\\a.md'", 'D:\\w\\acme'), 1)
  assert.equal(await run('cat "$DIR"/../.personal/a.md'), unreadPathMessage('/../.personal/a.md'))
  // A word that is code, an option or text is not sent back.
  for (const command of [`python -c "print(open('C:/${FILE}').read())"`, `powershell -Command "Get-Content 'C:\\${bs(FILE)}'"`, `python x.py --out=C:/${FILE}`, `python x.py "--out=C:/${FILE}"`,
    'git commit -m "営業/.personal/a.md: 直した"', 'grep "営業/.personal/a.md:12" log.txt', 'git show HEAD:営業/.personal/a.md', 'echo "保存; 営業/.personal/a.md: です"', 'echo "../営業/.personal/a.md: 見て."',
    "cat > 営業/b.md <<'EOF'\n保存先: 営業/.personal/a.md:\nEOF"]) assert.equal(typeof await run(command), 'number', command)
  // A Mac's words are all read.
  assert.equal(await run("rm '/Users/m/会社/.personal/a:b.md'", '/Users/m/会社'), 1)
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
  // What only this PC knows (its own name) is asked with it: the main process has one way in.
  assert.deepEqual([...code].filter(([f, text]) => f.startsWith('electron/') && /import[^;]*?\b(placeInCompany|isUnreadFromTop)\b[^;]*?shared\/pc-path'/.test(text.replace(/\n(?=import)/g, ';\n'))).map(([f]) => f), ['electron/pc-place.ts'], 'ask electron/pc-place.ts')
})
