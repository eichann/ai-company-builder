// What a chase may read a site by: the member's own files, standing in their own folder.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir } from '../../shared/testing/temp-dirs'
import { readingFiles } from '../electron/features/reminders/reading-files'
import { WATCH_READING_LIMIT } from '../../shared/core/watch-reading'

test('only a watch.yaml that stands in the member\'s own .personal/skills is read, and none too large', () => {
  const root = makeTempDir('acb-chase-readings-')
  const skill = (name: string) => { const dir = path.join(root, '.personal', 'skills', name); fs.mkdirSync(dir, { recursive: true }); return path.join(dir, 'watch.yaml') }
  fs.writeFileSync(skill('own'), 'screen: x\n')
  fs.writeFileSync(skill('huge'), 'x'.repeat(WATCH_READING_LIMIT * 4 + 1))
  fs.writeFileSync(path.join(root, 'shared.yaml'), 'screen: y\n')
  fs.symlinkSync(path.join(root, 'shared.yaml'), skill('linked'))
  assert.deepEqual(readingFiles(root), [{ name: 'own', text: 'screen: x\n' }])
  assert.deepEqual(readingFiles(path.join(root, 'nowhere')), [])
})
