// A file is opened as the name is (electron/verified-files.ts `openItself`), with the same answer both ways it is done:
// by the system's flag, and by looking first (`nofollow` 0).
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nameTaken } from '../electron/file-guards'
import { openItself, openItselfSync, sameFile, verifiedFileHooks } from '../electron/verified-files'

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-open-itself-'))
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a')
  fs.writeFileSync(path.join(dir, 'other.txt'), 'other')
})
afterEach(() => { verifiedFileHooks.beforeOpen = undefined; fs.rmSync(dir, { recursive: true, force: true }) })

const ways: [string, (file: string, nofollow?: number) => Promise<string>][] = [
  ['async', async (file, nofollow) => { const h = await openItself(file, nofollow); try { return await h.readFile('utf8') } finally { await h.close() } }],
  ['sync', async (file, nofollow) => { const fd = openItselfSync(file, nofollow); try { return fs.readFileSync(fd, 'utf8') } finally { fs.closeSync(fd) } }],
]
const code = (expected: string) => (error: NodeJS.ErrnoException) => error.code === expected

for (const [name, read] of ways) {
  for (const nofollow of [undefined, 0]) {
    test(`${name}, ${nofollow === 0 ? 'by looking first' : 'as this system does it'}: the file is read, a link and a missing file are not`, async () => {
      assert.equal(await read(path.join(dir, 'a.txt'), nofollow), 'a')
      await assert.rejects(read(path.join(dir, 'none.txt'), nofollow), code('ENOENT'))
      fs.symlinkSync(path.join(dir, 'other.txt'), path.join(dir, 'link.txt'))
      let opened = false
      if (nofollow === 0) verifiedFileHooks.beforeOpen = () => { opened = true }
      await assert.rejects(read(path.join(dir, 'link.txt'), nofollow), code('ELOOP'))
      assert.equal(opened, false, 'what the link leads to is not even opened')
    })
  }

  test(`${name}, by looking first: another file put there between the look and the open is not read`, async () => {
    const file = path.join(dir, 'a.txt')
    verifiedFileHooks.beforeOpen = () => fs.renameSync(path.join(dir, 'other.txt'), file)
    await assert.rejects(read(file, 0), code('ELOOP'))
  })
}

test('a file is opened as itself in one place', () => {
  const root = fileURLToPath(new URL('../electron', import.meta.url))
  const past = (fs.readdirSync(root, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).filter(f => f.endsWith('.ts') && f !== 'verified-files.ts')
    // An exclusive create never opens what is there, a link either.
    .flatMap(f => fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(line => line.includes('O_NOFOLLOW') && !line.includes('O_EXCL')).map(line => `${f}: ${line.trim()}`))
  assert.deepEqual(past, [], 'use openItself (electron/verified-files.ts)')
})

// As Windows numbers files: next to each other, and one and the same once made ordinary numbers.
const [FIRST, NEXT] = [2n ** 60n, 2n ** 60n + 1n]

test('two files whose large numbers are next to each other are two files', () => {
  assert.equal(Number(FIRST), Number(NEXT))
  assert.deepEqual([sameFile({ dev: 1n, ino: FIRST }, { dev: 1n, ino: NEXT }), sameFile({ dev: 1n, ino: FIRST }, { dev: 2n, ino: FIRST }), sameFile({ dev: 1n, ino: FIRST }, { dev: 1n, ino: FIRST })], [false, false, true])
})

test('a name another file has is taken, however near the two files\' numbers; another spelling of the file itself is not', async t => {
  const numbers: Record<string, bigint> = { 'a.txt': FIRST, 'A.txt': FIRST, 'other.txt': NEXT }
  t.mock.method(fs.promises, 'lstat', (async (file: string, options?: { bigint?: boolean }) => {
    const ino = numbers[path.basename(file)]
    return options?.bigint ? { dev: 1n, ino } : { dev: 1, ino: Number(ino) }
  }) as never)
  const at = (name: string) => path.join(dir, name)
  assert.equal(await nameTaken(at('other.txt'), at('a.txt')), true)
  assert.equal(await nameTaken(at('A.txt'), at('a.txt')), false)
})

test('whether two looks saw one file is decided in one place', () => {
  const root = fileURLToPath(new URL('../electron', import.meta.url))
  const past = (fs.readdirSync(root, { recursive: true }) as string[]).map(f => f.split(path.sep).join('/')).filter(f => f.endsWith('.ts') && f !== 'verified-files.ts')
    .filter(f => /\bino\s*[!=]==?|[!=]==?\s*[\w.?!]+\.ino\b/.test(fs.readFileSync(path.join(root, f), 'utf8')))
  assert.deepEqual(past, [], 'use sameFile (electron/verified-files.ts)')
})
