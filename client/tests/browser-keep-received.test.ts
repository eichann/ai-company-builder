/** Where a file a site handed out is kept (features/browser/keep-received.ts): the member's own folder, app's names, a week. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { ATTACH_LIMITS } from '../../shared/core/attach-limits'
import { KEPT_DAYS, KEPT_FOLDER, keepFile, sweepKept } from '../electron/features/browser/keep-received'

const one = (bytes: Buffer) => ({ host: 'op.test', ending: 'pdf' as const, read: () => [bytes] })
const folder = (root: string) => path.join(root, ...KEPT_FOLDER.split('/'))
const DAY = 86_400_000

test('kept whole under the app\'s name in .personal, for this member alone to read', async () => {
  const root = makeTempDir('acb-keep-')
  const kept = await keepFile(root, one(Buffer.from('%PDF-1')))
  assert.ok(kept)
  assert.ok(kept.path.startsWith('.personal/'))
  assert.equal(kept.tooLargeToAttach, false)
  const at = path.join(root, ...kept.path.split('/'))
  assert.equal(fs.readFileSync(at, 'utf8'), '%PDF-1')
  if (process.platform !== 'win32') assert.equal(fs.statSync(at).mode & 0o777, 0o600)
  assert.equal((await keepFile(root, one(Buffer.alloc(ATTACH_LIMITS.fileBytes + 1))))?.tooLargeToAttach, true)
})

test('after a week it goes; nothing that is not the app\'s own is touched', async () => {
  const root = makeTempDir('acb-keep-')
  const kept = await keepFile(root, one(Buffer.from('a')))
  const own = path.join(folder(root), '自分のメモ.pdf')
  fs.writeFileSync(own, 'mine')
  await sweepKept(root, Date.now() + (KEPT_DAYS - 1) * DAY)
  assert.equal(fs.readdirSync(folder(root)).length, 2)
  await sweepKept(root, Date.now() + (KEPT_DAYS + 1) * DAY)
  assert.deepEqual(fs.readdirSync(folder(root)), ['自分のメモ.pdf'])
  assert.ok(kept)
})

test('a link on the way (it could lead where others read): nothing is written or removed', async () => {
  for (const at of ['.personal', KEPT_FOLDER]) {
    const root = makeTempDir('acb-keep-'), shared = makeTempDir('acb-keep-shared-')
    fs.mkdirSync(path.dirname(path.join(root, ...at.split('/'))), { recursive: true })
    fs.symlinkSync(shared, path.join(root, ...at.split('/')))
    assert.equal(await keepFile(root, one(Buffer.from('a'))), null, at)
    assert.deepEqual(fs.readdirSync(shared), [], at)
  }
})

test('one that breaks off half way leaves nothing; with no company folder nothing is kept', async () => {
  const root = makeTempDir('acb-keep-')
  const broken = { host: 'op.test', ending: 'pdf' as const, async *read() { yield Buffer.from('a'); throw new Error('gone') } }
  assert.equal(await keepFile(root, broken), null)
  assert.deepEqual(fs.readdirSync(folder(root)), [])
  assert.equal(await keepFile(null, one(Buffer.from('a'))), null)
})

test('a host cannot name a way out of the folder', async () => {
  const root = makeTempDir('acb-keep-')
  const kept = await keepFile(root, { ...one(Buffer.from('a')), host: '../../x' })
  assert.equal(path.posix.dirname(kept!.path), KEPT_FOLDER)
})
