// A plugin screen's `documents.read` (係 C3): main reads a file the plugin's step made for a record, on this PC, only when
// the server lists it for that record as that plugin, inside the company's folder under `.personal/`, reached without a
// link, a text file of at most 1 MB. Every refusal is one answer (the screen learns no name and no "is there").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { promises as fsp } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPluginDocuments, paragraphsOf, DOCUMENT_MAX_BYTES } from '../electron/features/plugins/documents'
import { createPluginBridgeApi } from '../electron/features/plugins/bridge-ipc'
import { parseBridgeCall, BRIDGE_LOCAL_OPS } from '../shared/plugin-bridge-ops'
import type { PluginBridgeAnswer } from '../shared/plugin-bridge-ops'

const REC = 'deal-abc123'
const PLUGIN = { id: 'corporate-sales', version: '0.1.0' }
const DOC = '営業部/.personal/お礼の下書き.md'

function world(listedPaths: string[] = [DOC], tidy: (root: string, rel: string) => Promise<void> = async () => {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-docs-')))
  const write = (rel: string, text: string) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
  const asked: Array<{ op: string; args: Record<string, unknown> }> = []
  let listed = listedPaths
  const docs = createPluginDocuments({
    door: async (_c, plugin, op, args) => {
      asked.push({ op, args })
      assert.deepEqual(plugin, PLUGIN)
      return { ok: true, data: { files: listed.map(p => ({ path: p })) } }
    },
    rootOf: async companyId => (companyId === 'c1' ? root : null),
    tidy,
  })
  const read = (p: string, companyId = 'c1') => docs.read(companyId, PLUGIN, { recordId: REC, path: p })
  return { root, write, read, asked, list: (ps: string[]) => { listed = ps }, done: () => fs.rmSync(root, { recursive: true, force: true }) }
}
const REFUSED: PluginBridgeAnswer = { ok: false, error: { code: 'NOT_AVAILABLE', message: 'この文書は、いまは読めません。' } }

test('a file the server lists for the record is read on this PC: its version and paragraphs, nothing of where it is', async t => {
  const w = world(); t.after(w.done)
  w.write(DOC, '佐藤様\n\nお打ち合わせのお礼です。\n次回は 1/15 です。\n\n\n\nよろしくお願いいたします。\n')
  const r = await w.read(DOC)
  assert.equal(r.ok, true)
  const data = (r as { data: { path: string; version: string; paragraphs: Array<{ id: string; text: string }> } }).data
  assert.equal(data.path, DOC)
  assert.deepEqual(data.paragraphs.map(p => p.text), ['佐藤様', 'お打ち合わせのお礼です。\n次回は 1/15 です。', 'よろしくお願いいたします。'])
  assert.ok(!JSON.stringify(r).includes(w.root), 'no place on the PC')
  assert.deepEqual(w.asked, [{ op: 'records.made_files', args: { recordId: REC } }])
  // A paragraph changed: only its id changes, and the version.
  w.write(DOC, '佐藤様\n\nお打ち合わせのお礼です。\n次回は 1/16 です。\n\n\n\nよろしくお願いいたします。\n')
  const again = (await w.read(DOC) as typeof r & { data: typeof data }).data
  assert.notEqual(again.version, data.version)
  assert.deepEqual(again.paragraphs.map((p, i) => p.id === data.paragraphs[i].id), [true, false, true])
})

test('one refusal for every file it does not read: not listed now, outside .personal, not text, too large, no company folder', async t => {
  const w = world([DOC, '営業部/お礼.md', '営業部/.personal/表.xlsx', '営業部/.personal/大きい.md']); t.after(w.done)
  w.write(DOC, 'お礼')
  w.write('営業部/お礼.md', '共有の文書')
  w.write('営業部/.personal/表.xlsx', 'xx')
  w.write('営業部/.personal/大きい.md', 'あ'.repeat(DOCUMENT_MAX_BYTES))
  w.write('営業部/.personal/ほかの.md', '一覧に無い')
  assert.deepEqual(await w.read('営業部/.personal/ほかの.md'), REFUSED)
  assert.deepEqual(await w.read('営業部/お礼.md'), REFUSED)
  assert.deepEqual(await w.read('営業部/.personal/表.xlsx'), REFUSED)
  assert.deepEqual(await w.read('営業部/.personal/大きい.md'), REFUSED)
  assert.deepEqual(await w.read(DOC, 'c2'), REFUSED)
  // Listed, but not on this PC (not synced yet, or removed): the same answer.
  assert.deepEqual(await w.read('営業部/.personal/まだ無い.md'), REFUSED)
  // The server no longer lists it (another run, the folder lost): refused though it is on the disk.
  w.list([])
  assert.deepEqual(await w.read(DOC), REFUSED)
})

test('a link on the way is never followed: a file or a folder that points elsewhere is refused', async t => {
  const w = world(['営業部/.personal/リンク.md', '営業部/.personal/外/秘密.md']); t.after(w.done)
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-docs-out-')))
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
  fs.writeFileSync(path.join(outside, '秘密.md'), 'ほかの文書')
  w.write('営業部/.personal/.keep', '')
  fs.symlinkSync(path.join(outside, '秘密.md'), path.join(w.root, '営業部/.personal/リンク.md'))
  fs.symlinkSync(outside, path.join(w.root, '営業部/.personal/外'))
  assert.deepEqual(await w.read('営業部/.personal/リンク.md'), REFUSED)
  assert.deepEqual(await w.read('営業部/.personal/外/秘密.md'), REFUSED)
})

test('a folder on the way swapped for a link between the check and the open: nothing of the other file is read', async t => {
  const rel = '営業部/.personal/作業/お礼.md'
  const w = world([rel]); t.after(w.done)
  w.write(rel, '本人の文書')
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-docs-swap-')))
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
  fs.writeFileSync(path.join(outside, 'お礼.md'), 'ほかの文書')
  const realOpen = fsp.open.bind(fsp)
  t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    // Right before the open: the folder is moved away and a link to another folder put in its place.
    const dir = path.join(w.root, '営業部/.personal/作業')
    if (!fs.lstatSync(dir).isSymbolicLink()) { fs.renameSync(dir, `${dir}-moved`); fs.symlinkSync(outside, dir) }
    return realOpen(...args)
  })
  const r = await w.read(rel)
  assert.deepEqual(r, REFUSED)
  assert.ok(!JSON.stringify(r).includes('ほかの文書'))
})

test('a file put back after the open (the folder swapped and swapped back) or another name of some other file: not read', async t => {
  const rel = '営業部/.personal/作業/お礼.md'
  const w = world([rel, '営業部/.personal/別名.md']); t.after(w.done)
  w.write(rel, '本人の文書')
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-docs-back-')))
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }))
  fs.writeFileSync(path.join(outside, 'お礼.md'), 'ほかの文書')
  const dir = path.join(w.root, '営業部/.personal/作業')
  const realOpen = fsp.open.bind(fsp)
  const mocked = t.mock.method(fsp, 'open', async (...args: Parameters<typeof fsp.open>) => {
    fs.renameSync(dir, `${dir}-moved`); fs.symlinkSync(outside, dir)
    try { return await realOpen(...args) } finally { fs.unlinkSync(dir); fs.renameSync(`${dir}-moved`, dir) }
  })
  assert.deepEqual(await w.read(rel), REFUSED)
  mocked.mock.restore()
  // A hard link to a file elsewhere: the same file by its numbers, another file by what it is.
  fs.linkSync(path.join(outside, 'お礼.md'), path.join(w.root, '営業部/.personal/別名.md'))
  assert.deepEqual(await w.read('営業部/.personal/別名.md'), REFUSED)
})

test('paragraphs: split at blank lines (spaces between count as blank), CRLF read as LF, empty ones dropped; ids from content', () => {
  const ps = paragraphsOf('一\r\n\r\n二\n  \n三\n\n\n')
  assert.deepEqual(ps.map(p => p.text), ['一', '二', '三'])
  assert.equal(paragraphsOf('二')[0].id, ps[1].id)
  const twice = paragraphsOf('同じ\n\n同じ')
  assert.equal(new Set(twice.map(p => p.id)).size, 2)
})

test('documents.read is the app\'s: told in the hello, read exactly, and never sent to the server as an operation', async () => {
  assert.ok((BRIDGE_LOCAL_OPS as readonly string[]).includes('documents.read'))
  assert.deepEqual(parseBridgeCall('documents.read', { recordId: REC, path: DOC }), { ok: true, value: { to: 'documents', op: 'documents.read', args: { recordId: REC, path: DOC } } })
  for (const args of [{ recordId: REC }, { recordId: REC, path: '/etc/passwd' }, { recordId: REC, path: '営業部/../x.md' }, { recordId: REC, path: DOC, extra: 1 }, { path: DOC }]) {
    assert.equal(parseBridgeCall('documents.read', args).ok, false, JSON.stringify(args))
  }
  // A later app's documents.* op is the app's, not the server's.
  assert.deepEqual(parseBridgeCall('documents.write', {}), { ok: false, error: 'unknown op' })

  const sent: string[] = []
  const reads: unknown[] = []
  const api = (keeps: boolean) => createPluginBridgeApi({
    baseUrl: () => 'http://localhost', cookies: () => ['s=1'], keeps: () => keeps, isMainWindow: () => true, log: { warn: () => {} },
    fetch: (async (url: string) => { sent.push(url); return new Response('{}', { status: 200 }) }) as unknown as typeof fetch,
    documents: async (_c, _p, args) => { reads.push(args); return { ok: true, data: { read: true } } },
  })
  assert.deepEqual(await api(true).call('c1', PLUGIN, 'documents.read', { recordId: REC, path: DOC }), { ok: true, data: { read: true } })
  assert.equal(((await api(false).call('c1', PLUGIN, 'documents.read', { recordId: REC, path: DOC })) as { error: { code: string } }).error.code, 'NOT_AVAILABLE')
  assert.deepEqual(reads, [{ recordId: REC, path: DOC }])
  assert.deepEqual(sent, [])
})
