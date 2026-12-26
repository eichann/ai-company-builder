// A company image on Windows: an address with the drive first is no URL, so the preview and a document's images showed nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { localFilePathFromUrl, localFileUrl } from '../shared/local-file-url'

test('a Windows path is an address the browser can read, and names the same file', () => {
  for (const p of [
    'C:\\Users\\sato\\会社\\画像 1.png',
    'c:/Users/sato/会社/50%off #1.png',
    // A document's folder joined with the address written in it.
    'D:\\会社\\営業部/images/図.png',
    '\\\\server\\share\\会社\\図.png',
  ]) {
    const read = localFilePathFromUrl(new URL(localFileUrl(p, 3)).href)
    assert.equal(path.win32.resolve(read ?? ''), path.win32.resolve(p), p)
  }
})

test('a path that starts with / keeps its address, letter for letter', () => {
  for (const p of ['/Users/sato/会社/図 1.png', '/Users/sato/a\\b.png', '/Users/sato/C:/x.png']) {
    assert.equal(localFileUrl(p), `local-file://${p}`)
    assert.equal(localFilePathFromUrl(localFileUrl(p)), p)
  }
})
