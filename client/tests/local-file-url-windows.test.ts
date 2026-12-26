// A company image on Windows: an address with the drive first is no URL, so the preview and a document's images showed nothing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { localFileTarget } from '../electron/local-file-protocol'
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

// What a page may ask for is decided after the address is read, on this system's own paths (a link out: ipc-fs.test.ts).
test('no spelling of an address reads outside the company folder', () => {
  const root = path.resolve('/acb-company/会社')
  const at = localFileUrl(root)
  assert.deepEqual(localFileTarget(`${at}/図.png`, [root]), { ok: true, path: path.join(root, '図.png') })
  for (const url of [
    `${at}/../secret.png`, `${at}/%2E%2E/secret.png`, `${at}/..%5C..%5Csecret.png/../../../secret.png`, `${at}-other/secret.png`,
    localFileUrl(path.resolve('/acb-company/secret.png')), 'local-file:///C:/Windows/win.ini', 'local-file:///c:/Windows/win.ini', 'local-file://C:/Windows/win.ini',
    'local-file:///C:%5CWindows%5Cwin.ini', 'local-file:////server/share/secret.png', 'local-file://%5C%5Cserver%5Cshare%5Csecret.png',
    `local-file:////?/${root}/図.png`, 'local-file:///%2FC:/Windows/win.ini', 'local-file://C:secret.png',
  ]) assert.deepEqual(localFileTarget(url, [root]), { ok: false, status: 403 }, url)
})
