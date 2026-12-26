// Windows only: shared/pc-path.ts reads a spelling as the disk and Git Bash do. The rules themselves: tests/pc-path.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { placeInCompany } from '../shared/pc-path'
import { checkReadArea, decideToolWrite, type WriteGuard } from '../electron/write-guard'

const skip = process.platform !== 'win32' && 'Windows only'
const BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'

test('the file a spelling makes is the file it is read as', { skip }, t => {
  const root = path.join(realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'acb-pc-path-'))), 'AI Company Builder 会社')
  mkdirSync(path.join(root, '営業'), { recursive: true })
  t.after(() => rmSync(path.dirname(root), { recursive: true, force: true }))
  const slashed = root.replaceAll('\\', '/')
  const below = slashed.slice(3) // without C:/
  const drive = root[0].toLowerCase()
  const file = path.join(root, '営業', 'a.md')

  const lands = (written: string, write: () => void) => {
    write()
    assert.equal(existsSync(file) && readFileSync(file, 'utf8'), written, `${written}: not there`)
    rmSync(file)
    assert.deepEqual(placeInCompany(root, written, root), { kind: 'inside', rel: '営業/a.md' }, written)
  }
  const bash = (command: string) => {
    const ran = spawnSync(BASH, ['-c', command], { cwd: root, encoding: 'utf8', windowsHide: true })
    assert.equal(ran.status, 0, `${command}: ${ran.stderr}`)
  }
  for (const written of [`${slashed}/営業/a.md`, `/${drive}/${below}/営業/a.md`, `/${drive.toUpperCase()}/${below}/営業/a.md`, `${root}\\営業\\a.md`, '営業/a.md', './営業/../営業/a.md', `\\${below}/営業/a.md`, `//?/${slashed}/営業/a.md`]) {
    lands(written, () => bash(`printf %s '${written}' > '${written}'`))
  }
  for (const written of [`${slashed}/営業/a.md`, `${root}\\営業\\a.md`, `\\${below}/営業/a.md`, `\\\\?\\${root}\\営業\\a.md`]) {
    // As a file tool does: a program that works in the company folder (a leading `\\` is that folder's drive).
    lands(written, () => {
      const ran = spawnSync(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[1])', written], { cwd: root, encoding: 'utf8', windowsHide: true })
      assert.equal(ran.status, 0, `${written}: ${ran.stderr}`)
    })
  }
  bash('printf x > /tmp/acb-pc-path.md && rm /tmp/acb-pc-path.md')
  assert.deepEqual(placeInCompany(root, '/tmp/acb-pc-path.md', root), { kind: 'outside' })

  // Where it really lies is asked of the disk with the same reading.
  const guard: WriteGuard = { root, getAccess: () => undefined, writeArea: { within: '営業' } }
  const refused = (written: string) => decideToolWrite(guard, 'Write', { file_path: written }, root).deny
  for (const written of [`/${drive}/${below}/営業/a.md`, `${root}\\営業\\a.md`, '営業/a.md']) assert.equal(refused(written), false, written)
  for (const written of [`/${drive}/${below}/a.md`, `${root}\\a.md`, '/tmp/a.md', '営業/a.md:x']) assert.equal(refused(written), true, written)
  const search = (pattern: string) => checkReadArea({ root, getAccess: () => undefined, readArea: ['営業'] }, 'Glob', { path: '営業', pattern }, root).deny
  assert.equal(search('**/*.md'), false)
  for (const pattern of ['C:/x/**', 'C:\\x\\*', '/c/x/*', '\\x\\*', '~/x/*', 'C:x*', '../*']) assert.equal(search(pattern), true, pattern)
})
