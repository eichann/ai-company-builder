import { keptView, pressShots } from '../electron/features/browser/kept-view'
/**
 * Files the person sends with a write (design 「ブラウザの添付」 12-23): how the app builds the body from what Chromium held
 * (`assembleHeldParts`, client/shared/browser-attach.ts) and where main reads a file from (`createRunAttachments`,
 * client/electron/features/browser/attach-files.ts). The parts are shaped as the window's probe found them in Electron 45:
 * text with the part's head, an element without bytes for a file put into a field, then the text that closes the part.
 *
 * Guards (each test fails when its guard is removed or inverted):
 * - the bytes sent for a file are the approved copy's, under the app's own name and type, never the page's;
 * - a file element for a field the target does not declare, with no approved file, or given twice refuses the write;
 * - a file element without a head right before it, or with a head the app does not know, is unreadable;
 * - the core's text has no filled file part (so it reads the write's fields), but a file the page read into memory and
 *   sent as bytes stays in it (the core refuses that as before); an empty optional file field is left out of it;
 * - main reads only a regular file inside the company folder (no `..`, no link on the way, not `.git`), at most 10 MB and
 *   8 per run, and the stand-in the page gets holds zeros of the same name and size.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { assembleHeldParts, attachCardItem, attachMovedLine, builtBodySendable, heldPartsOf, putHeld, unnamedPlaceKey, HELD_PARTS_LIMITS, BROWSER_ATTACH_LIMITS, type AttachedFile, type HeldPart } from '../shared/browser-attach'
import { readHeldWrite } from '../shared/browser-frame-writes'
import { createRunAttachments, isStandIn, type PickedCopy } from '../electron/features/browser/attach-files'
import { keptWarnings, type KeptOrigin, type KeptView } from '../shared/browser-kept'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const B = 'WebKitFormBoundaryX1'
const CT = `multipart/form-data; boundary=${B}`
const enc = (s: string) => new TextEncoder().encode(s)
const text = (s: string): HeldPart => ({ kind: 'bytes', bytes: enc(s) })
const FILE: HeldPart = { kind: 'file' }
const head = (name: string, filename: string, type = 'application/pdf') =>
  `--${B}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`
const field = (name: string, value: string) => `--${B}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`

const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x0d, 0x0a, 0x80])
const approvedFile: AttachedFile = {
  name: '契約書_山田商事.pdf', type: 'application/pdf', bytes: pdf, sha256: createHash('sha256').update(pdf).digest('hex'),
  folder: '営業/契約書', modified: '2026-12-20T03:00:00.000Z',
}
const approved = new Map([['contract', approvedFile]])
const declared = { contract: '契約書' }

/** The parts a form with a title, a file field `contract` and a note makes. */
const formParts = (fileField = 'contract', pageName = 'renamed-by-page.bin'): HeldPart[] => [
  text(`${field('title', '山田商事 契約')}${head(fileField, pageName, 'application/macbinary')}`),
  FILE,
  text(`\r\n${field('note', 'よろしく')}--${B}--\r\n`),
]

const concat = (...xs: Uint8Array[]) => {
  const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0))
  let at = 0
  for (const x of xs) { out.set(x, at); at += x.length }
  return out
}

test('the file part is built from the approved copy under the app\'s own name and type; the core reads the other fields', () => {
  const r = assembleHeldParts({ contentType: CT, parts: formParts(), declared, approved })
  assert.ok(r.ok)
  const expected = concat(
    enc(`${field('title', '山田商事 契約')}--${B}\r\nContent-Disposition: form-data; name="contract"; filename="契約書_山田商事.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
    pdf,
    enc(`\r\n${field('note', 'よろしく')}--${B}--\r\n`),
  )
  assert.deepEqual(r.body, expected)
  assert.deepEqual(r.files.map(f => [f.field, f.file.sha256]), [['contract', approvedFile.sha256]])
  const read = readHeldWrite({ method: 'POST', url: 'https://example.test/apply', host: 'example.test', contentType: CT, body: { kind: 'text', text: r.fieldsText } })
  assert.ok(read.ok)
  assert.deepEqual([...read.shape.fields.keys()], ['title', 'note'])
})

test('a file for a field the target does not declare, with no approved file, or given twice is refused', () => {
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: formParts('other'), declared: { other: 'x', contract: '契約書' }, approved }), { ok: false, problem: 'file' })
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: formParts('contract'), declared: undefined, approved }), { ok: false, problem: 'file' })
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: formParts('extra'), declared, approved: new Map([['extra', approvedFile]]) }), { ok: false, problem: 'file' })
  const twice: HeldPart[] = [text(head('contract', 'a.pdf')), FILE, text(`\r\n${head('contract', 'b.pdf')}`), FILE, text(`\r\n--${B}--\r\n`)]
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: twice, declared, approved }), { ok: false, problem: 'file' })
})

test('a file element without the head right before it, or with a head the app does not know, is unreadable', () => {
  const unreadable = { ok: false, problem: 'unreadable' }
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: [FILE, text(`\r\n--${B}--\r\n`)], declared, approved }), unreadable)
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: [text(field('title', 'x')), FILE, text(`\r\n--${B}--\r\n`)], declared, approved }), unreadable)
  const extraHeader = `--${B}\r\nContent-Disposition: form-data; name="contract"; filename="a.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n`
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: [text(extraHeader), FILE, text(`\r\n--${B}--\r\n`)], declared, approved }), unreadable)
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: [text(head('contract', 'a.pdf')), FILE, text('trailing')], declared, approved }), unreadable)
  assert.deepEqual(assembleHeldParts({ contentType: 'application/json', parts: formParts(), declared, approved }), unreadable)
  const smuggling = { ...approvedFile, bytes: enc(`%PDF\r\n--${B}\r\nContent-Disposition: form-data; name="amount"\r\n\r\n1`) }
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: formParts(), declared, approved: new Map([['contract', smuggling]]) }), unreadable)
})

test('a file the page read into memory and sent as bytes stays for the core, which refuses it; an empty optional field is left out', () => {
  const inMemory = assembleHeldParts({ contentType: CT, parts: [text(`${head('contract', 'a.pdf')}%PDF\r\n--${B}--\r\n`)], declared, approved })
  assert.ok(inMemory.ok)
  assert.equal(readHeldWrite({ method: 'POST', url: 'https://example.test/a', host: 'example.test', contentType: CT, body: { kind: 'text', text: inMemory.fieldsText } }).ok, false)
  const withEmpty = assembleHeldParts({
    contentType: CT,
    parts: [text(`${field('title', 'x')}${head('optional', '', 'application/octet-stream')}\r\n${head('contract', 'a.pdf')}`), FILE, text(`\r\n--${B}--\r\n`)],
    declared, approved,
  })
  assert.ok(withEmpty.ok)
  const read = readHeldWrite({ method: 'POST', url: 'https://example.test/a', host: 'example.test', contentType: CT, body: { kind: 'text', text: withEmpty.fieldsText } })
  assert.ok(read.ok)
  assert.deepEqual([...read.shape.fields.keys()], ['title'])
  assert.ok(new TextDecoder().decode(withEmpty.body).includes('name="optional"; filename=""'), 'the empty field still goes to the site as the page made it')
})

test('the card row tells the file by name, size, folder and day', () => {
  assert.deepEqual(attachCardItem('契約書', approvedFile), { label: '契約書', value: '契約書_山田商事.pdf\n9 バイト・「営業/契約書」から・2026年12月20日に更新', byAi: false })
  assert.match(attachCardItem('見積', { ...approvedFile, folder: '', bytes: new Uint8Array(1536) }).value, /\n2 KB・会社のフォルダから・/)
})

function company(): { root: string; temp: string } {
  const base = makeTempDir('acb-attach-')
  const root = path.join(base, 'company')
  fs.mkdirSync(path.join(root, '営業', '契約書'), { recursive: true })
  fs.writeFileSync(path.join(root, '営業', '契約書', 'a.pdf'), Buffer.from(pdf))
  fs.mkdirSync(path.join(root, '.git'))
  fs.writeFileSync(path.join(root, '.git', 'config'), '[core]\n')
  fs.mkdirSync(path.join(base, 'outside'))
  fs.writeFileSync(path.join(base, 'outside', 'secret.pdf'), 'secret')
  fs.mkdirSync(path.join(base, 'temp'))
  return { root, temp: path.join(base, 'temp') }
}

test('main reads a company file once and the page gets a stand-in of zeros of its size, named only by its extension', async () => {
  const { root, temp } = company()
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [] })
  const r = await run.prepare('営業/契約書/a.pdf')
  assert.ok(r.ok)
  assert.deepEqual(r.prepared.file.bytes, pdf)
  assert.equal(r.prepared.file.sha256, createHash('sha256').update(pdf).digest('hex'))
  assert.equal(r.prepared.file.folder, '営業/契約書')
  assert.equal(path.basename(r.prepared.standIn), '添付.pdf', 'the page never learns the file\'s name before the press')
  assert.equal(r.prepared.file.readers, undefined, 'a folder the whole company reads says nothing more')
  assert.deepEqual(fs.readFileSync(r.prepared.standIn), Buffer.alloc(pdf.length))
  fs.writeFileSync(path.join(root, '営業', '契約書', 'a.pdf'), 'changed later')
  run.keep(r.prepared, 'contract')
  assert.deepEqual(run.approved().get('contract')?.bytes, pdf, 'the copy read once is what goes')
  await run.dispose()
  assert.equal(fs.existsSync(r.prepared.standIn), false)
})

test('main refuses a file outside the company folder, through a link, in .git, missing, too large, or past the run\'s limit', async () => {
  const { root, temp } = company()
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [] })
  fs.symlinkSync(path.join(root, '..', 'outside'), path.join(root, 'link'))
  fs.symlinkSync(path.join(root, '..', 'outside', 'secret.pdf'), path.join(root, 'secret.pdf'))
  fs.writeFileSync(path.join(root, 'big.pdf'), Buffer.alloc(BROWSER_ATTACH_LIMITS.fileBytes + 1))
  const why = async (p: string) => { const r = await run.prepare(p); return r.ok ? 'ok' : r.why }
  assert.equal(await why('../outside/secret.pdf'), 'place')
  assert.equal(await why('link/secret.pdf'), 'place')
  assert.equal(await why('secret.pdf'), 'place')
  assert.equal(await why('.git/config'), 'place')
  assert.equal(await why('.GIT/config'), 'place')
  assert.equal(await why('営業/none.pdf'), 'not-file')
  assert.equal(await why('営業'), 'not-file')
  assert.equal(await why('big.pdf'), 'too-large')
  // Asked all at once (the operator's steps may overlap): still 8, and every stand-in goes with the run.
  const all = await Promise.all(Array.from({ length: BROWSER_ATTACH_LIMITS.perRun + 1 }, () => why('営業/契約書/a.pdf')))
  assert.deepEqual(all.filter(w => w === 'ok').length, BROWSER_ATTACH_LIMITS.perRun)
  assert.equal(await why('営業/契約書/a.pdf'), 'too-many')
  await run.dispose()
  assert.deepEqual(fs.readdirSync(temp), [])
})

test('the window reads a held file write only within its limits: at most so many parts, so much text; nothing more is ever held as parts', () => {
  const text = (n: number) => new Uint8Array(n)
  assert.deepEqual(heldPartsOf([text(3), null, text(2)])?.map(p => p.kind), ['bytes', 'file', 'bytes'])
  assert.ok(heldPartsOf(Array.from({ length: HELD_PARTS_LIMITS.parts }, () => null)))
  assert.equal(heldPartsOf(Array.from({ length: HELD_PARTS_LIMITS.parts + 1 }, () => null)), null, 'too many parts')
  assert.ok(heldPartsOf([text(HELD_PARTS_LIMITS.textBytes), null]))
  assert.equal(heldPartsOf([text(HELD_PARTS_LIMITS.textBytes), null, text(1)]), null, 'too much text')
})

test('the window sends a built body in place of a held file write only when it is bytes within the limit (a second layer behind the assembly)', () => {
  assert.equal(builtBodySendable(new Uint8Array(1)), true)
  assert.equal(builtBodySendable(new Uint8Array(BROWSER_ATTACH_LIMITS.bodyBytes)), true)
  assert.equal(builtBodySendable(new Uint8Array(BROWSER_ATTACH_LIMITS.bodyBytes + 1)), false)
  assert.equal(builtBodySendable(new Uint8Array(0)), false)
  assert.equal(builtBodySendable(undefined), false)
  assert.equal(builtBodySendable('body'), false)
})

test('a file in a private folder carries how many may read it (the deepest folder); not asked: not sent', async () => {
  const { root, temp } = company()
  const run = createRunAttachments({
    companyRoot: root, tempRoot: temp,
    readers: async () => [{ path: '営業', viewerCount: 9 }, { path: '営業/契約書', viewerCount: 3 }, { path: '営業/契約', viewerCount: 1 }],
  })
  const r = await run.prepare('営業/契約書/a.pdf')
  assert.ok(r.ok)
  assert.equal(r.prepared.file.readers, 3)
  assert.match(attachCardItem('契約書', r.prepared.file).value, /\n3人だけが見られるファイルです$/)
  await run.dispose()
  const offline = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => null })
  const o = await offline.prepare('営業/契約書/a.pdf')
  assert.deepEqual(o, { ok: false, why: 'offline' })
  await offline.dispose()
})

test('a private folder whose count the server did not give still says it is limited; a copy the server no longer lists for this member is not sent (independent review)', async () => {
  const { root, temp } = company()
  const odd = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [{ path: '営業/契約書', viewerCount: '3' }] })
  const r = await odd.prepare('営業/契約書/a.pdf')
  assert.ok(r.ok)
  assert.equal(r.prepared.file.readers, 'some')
  await odd.dispose()
  // 営業/契約書 with a .git of something else (a member's own project): an ordinary folder of the company folder.
  fs.mkdirSync(path.join(root, '営業', '契約書', '.git'))
  fs.writeFileSync(path.join(root, '営業', '契約書', '.git', 'config'), '[remote "origin"]\n\turl = https://git.example.test/me/tools.git\n')
  const own = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [] })
  const o = await own.prepare('営業/契約書/a.pdf')
  assert.ok(o.ok, 'a member\'s own project is not told to sync')
  assert.equal(o.prepared.file.readers, undefined)
  await own.dispose()
  // Now it is a private folder's own copy (its remote is a private folder repository), but the server lists it no more.
  fs.writeFileSync(path.join(root, '営業', '契約書', '.git', 'config'), '[remote "origin"]\n\turl = https://acb.example.test/api/git-http/c1/scopes/s9.git\n')
  const gone = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [{ path: '営業', viewerCount: 9 }] })
  assert.deepEqual(await gone.prepare('営業/契約書/a.pdf'), { ok: false, why: 'not-listed' })
  await gone.dispose()
  const listed = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [{ path: '営業/契約書', viewerCount: 2 }] })
  const l = await listed.prepare('営業/契約書/a.pdf')
  assert.ok(l.ok)
  assert.equal(l.prepared.file.readers, 2)
  await listed.dispose()
})

test('the backup history is never a place a file is sent from (it may hold copies of private folders\' files)', async () => {
  const { root, temp } = company()
  fs.mkdirSync(path.join(root, '.backups', '2026-12-20'), { recursive: true })
  fs.writeFileSync(path.join(root, '.backups', '2026-12-20', 'a.pdf'), Buffer.from(pdf))
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [] })
  assert.deepEqual(await run.prepare('.backups/2026-12-20/a.pdf'), { ok: false, why: 'place' })
  assert.deepEqual(await run.prepare('.Backups/2026-12-20/a.pdf'), { ok: false, why: 'place' })
  await run.dispose()
})

test('a file that did not stay in its field is let go: the field carries what it carried before', async () => {
  const { root, temp } = company()
  fs.writeFileSync(path.join(root, '営業', 'b.pdf'), Buffer.from(pdf))
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [] })
  const a = await run.prepare('営業/契約書/a.pdf')
  const b = await run.prepare('営業/b.pdf')
  assert.ok(a.ok && b.ok)
  run.keep(a.prepared, 'contract')
  const undo = run.keep(b.prepared, 'contract')
  assert.equal(run.approved().get('contract')?.name, 'b.pdf')
  undo()
  assert.equal(run.approved().get('contract')?.name, 'a.pdf')
  const undoNew = run.keep(b.prepared, 'other')
  undoNew()
  assert.equal(run.approved().has('other'), false)
  await run.dispose()
})

test('the operator knows a file by number, type and size only; a request naming it is told the label instead', async () => {
  const { attachOperatorLabel, withFileLabels } = await import('../shared/browser-attach')
  assert.equal(attachOperatorLabel(2, { name: '春の提案書.PDF', bytes: new Uint8Array(2048) }), 'ファイル2（.pdf・2 KB）')
  assert.equal(attachOperatorLabel(1, { name: 'メモ', bytes: new Uint8Array(3) }), 'ファイル1（3 バイト）')
  const files = [{ path: '営業/春の提案書.pdf', name: '春の提案書.pdf', label: 'ファイル1（.pdf・2 KB）' }]
  assert.equal(withFileLabels('営業/春の提案書.pdf を付けて。春の提案書.pdf です', files), 'ファイル1（.pdf・2 KB） を付けて。ファイル1（.pdf・2 KB） です')
})

test('what the operator is told never holds the file\'s path however written, its name where it stands alone, or a private folder\'s name; other words stay (independent review)', async () => {
  const { withFileLabels, HIDDEN_FOLDER_WORD: H } = await import('../shared/browser-attach')
  const f = [{ path: '営業/秘密案件/春の提案書.pdf', name: '春の提案書.pdf', label: 'L1', privateFolders: ['営業/秘密案件'] }]
  assert.equal(withFileLabels('./営業/秘密案件/春の提案書.pdf を送る', f), 'L1 を送る')
  assert.equal(withFileLabels('/営業/秘密案件/春の提案書.pdf', f), 'L1')
  assert.equal(withFileLabels('営業\\秘密案件\\春の提案書.pdf', f), 'L1', 'a backslashed path')
  assert.equal(withFileLabels('秘密案件フォルダの 春の提案書.pdf', f), `${H}フォルダの L1`)
  assert.equal(withFileLabels('営業/秘密案件 の資料', f), `${H} の資料`, 'the private folder by its path')
  // A Mac lists names decomposed (ガ is カ + ゛): either side may come so.
  const d = [{ path: '営業/ガイド.pdf', name: 'ガイド.pdf', label: 'L5' }]
  assert.notEqual('ガイド.pdf'.normalize('NFD'), 'ガイド.pdf')
  assert.equal(withFileLabels('ガイド.pdf を送る'.normalize('NFD'), d), 'L5 を送る')
  assert.equal(withFileLabels('ガイド.pdf を送る', [{ ...d[0], name: 'ガイド.pdf'.normalize('NFD') }]), 'L5 を送る')
  // A bare name only where it stands alone, only with an extension and more than one letter: the rest stays as written.
  const g = [{ path: 'x/data.pdf', name: 'data.pdf', label: 'L2' }, { path: '見積', name: '見積', label: 'L3' }, { path: 'y/a.pdf', name: 'a.pdf', label: 'L4' }]
  assert.equal(withFileLabels('mydata.pdf と data.pdf と 見積 と a.pdf', g), 'mydata.pdf と L2 と 見積 と a.pdf')
  assert.equal(withFileLabels('y/a.pdf', g), 'L4', 'a short name is still found by its path')
  assert.equal(withFileLabels('営業の進め方', f), '営業の進め方', 'a folder that is not private stays')
})

test('the window takes only a stand-in: inside main\'s folder, named as one, zeros only, no link', async () => {
  const { root, temp } = company()
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [] })
  const r = await run.prepare('営業/契約書/a.pdf')
  assert.ok(r.ok)
  assert.equal(await isStandIn(r.prepared.standIn, temp), fs.realpathSync(r.prepared.standIn), 'its real place, what the window puts in')
  assert.equal(await isStandIn(path.join(root, '営業', '契約書', 'a.pdf'), temp), null, 'a real file of the company folder')
  assert.equal(await isStandIn(r.prepared.standIn, root), null, 'outside the folder the window was given')
  const dir = path.dirname(r.prepared.standIn)
  fs.writeFileSync(path.join(dir, '添付.txt'), 'not zeros')
  assert.equal(await isStandIn(path.join(dir, '添付.txt'), temp), null, 'content that is not zeros')
  fs.writeFileSync(path.join(dir, 'other.pdf'), Buffer.alloc(4))
  assert.equal(await isStandIn(path.join(dir, 'other.pdf'), temp), null, 'a name a stand-in never has')
  fs.symlinkSync(r.prepared.standIn, path.join(dir, '添付.zip'))
  assert.equal(await isStandIn(path.join(dir, '添付.zip'), temp), null, 'a link')
  await run.dispose()
})

test('the page\'s file fields are listed as `file` (a hidden one too, behind the page\'s own button), only with a name; never pressed', async () => {
  const { JSDOM } = await import('jsdom')
  const { BROWSER_SNAPSHOT_SCRIPT } = await import('../shared/browser-browse-script')
  const dom = new JSDOM(`<!doctype html><html><body>
    <label for="c">契約書を選ぶ</label><input id="c" type="file" name="contract" style="display:none">
    <input type="file" aria-label="名前のない欄">
    <input type="file" name="off" disabled>
    <button>送る</button></body></html>`, { runScripts: 'outside-only', url: 'https://shop.example.test/' })
  const w = dom.window as unknown as { Element: { prototype: { getClientRects(): unknown[]; getBoundingClientRect(): unknown } }; eval(s: string): unknown }
  w.Element.prototype.getBoundingClientRect = function (this: { style?: { display?: string } }) {
    return this.style?.display === 'none' ? { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } : { left: 1, top: 1, right: 11, bottom: 11, width: 10, height: 10 }
  }
  // jsdom has no layout and no innerText: the text content stands in for it.
  Object.defineProperty((dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype, 'innerText', { get(this: { textContent: string }) { return this.textContent } })
  const page = JSON.parse(String(w.eval(BROWSER_SNAPSHOT_SCRIPT))) as { elements: Array<{ role: string; name: string }> }
  const files = page.elements.filter(e => e.role === 'file')
  assert.deepEqual(files.map(e => e.name), ['契約書を選ぶ'])
  const aim = (w as unknown as { __acbAim: { press(ref: number): { ok: boolean; why?: string } } }).__acbAim
  const ref = page.elements.findIndex(e => e.role === 'file')
  assert.deepEqual(JSON.parse(JSON.stringify(aim.press(ref))), { ok: false, why: 'file' }, 'a press on a file field is refused in the page as well')
})

test('a file label is found in NFKC without spaces for this run\'s numbers only, and text inside one of the person\'s values passes (independent review of #1629)', async () => {
  const { carriesFileLabel } = await import('../shared/browser-attach')
  const o = { files: 2, hidFolder: false, values: ['見積はファイル1 の形式で'] }
  for (const t of ['ファイル1をお送りします', 'ファイル２', 'ﾌｧｲﾙ2', 'ファイル 2(.pdf・1 KB)']) assert.equal(carriesFileLabel(t, o), true, t)
  assert.equal(carriesFileLabel('ﾌｧｲﾙ1', { ...o, values: [] }), true)
  // Another number (not one of this run's files), or one followed by a digit.
  for (const t of ['ファイル3', 'ファイル10', 'ファイル', '']) assert.equal(carriesFileLabel(t, o), false, t)
  // Part of the person's value, written with other spaces.
  assert.equal(carriesFileLabel('ファイル1の形式', o), false)
  assert.equal(carriesFileLabel('限られたフォルダ', o), false)
  assert.equal(carriesFileLabel('限られた フォルダ', { ...o, hidFolder: true }), true)
  // A counter after the number: a count, not a label.
  for (const t of ['ファイル1件', 'ファイル2つ', 'ファイル1枚']) assert.equal(carriesFileLabel(t, { ...o, values: [] }), false, t)
  // A whole value taken out first: joined with fixed text, or inside an address.
  assert.equal(carriesFileLabel('件名：ファイル1 の形式で（自動）', { ...o, values: ['ファイル1 の形式で'] }), false)
  assert.equal(carriesFileLabel('/search?q=ファイル1の形式で&ファイル2', { ...o, values: ['ファイル1の形式で'] }), true)
  // Part of a value never cuts a number: 「ファイル12」 does not let 「ファイル1」 through.
  assert.equal(carriesFileLabel('ファイル1', { files: 2, hidFolder: false, values: ['ファイル12'] }), true)
  assert.equal(carriesFileLabel('ファイル12', { files: 2, hidFolder: false, values: ['ファイル12'] }), false)
})

test('a value with a sent file\'s folder and name is found however the path is written; a name alone is not', async () => {
  const { valueWithFilePath } = await import('../shared/browser-attach')
  const files = [{ path: '営業/提案/春.pdf' }, { path: '直下.pdf' }]
  assert.equal(valueWithFilePath(['a', '営業\\提案\\春.pdf を'], files), 1)
  assert.equal(valueWithFilePath(['/営業/提案/春.pdf'.normalize('NFD')], files), 0)
  assert.equal(valueWithFilePath(['春.pdf', '直下.pdf', '提案/春.pdf'], files), -1)
})

test('a private folder\'s name in a value is found where it stands alone, compared like a label; a folder inside it is as hidden (second review of #1629)', async () => {
  const { privateNamesIn } = await import('../shared/browser-attach')
  const files = [{ path: '営業/取引先A/2024年度/請求書.pdf', privateFolders: ['営業/取引先A', 'x/B'] }]
  assert.deepEqual(privateNamesIn('宛先：取引先A 様', files), ['取引先A'])
  // Full-width letters and spaces read the same.
  assert.deepEqual(privateNamesIn('取引先 Ａ', files), ['取引先A'])
  // A folder below the private folder on the file's path.
  assert.deepEqual(privateNamesIn('2024年度 分', files), ['2024年度'])
  // Above it, or one letter: never looked for; nothing private: none.
  assert.deepEqual(privateNamesIn('営業 部', files), [])
  assert.deepEqual(privateNamesIn('B 案', files), [])
  assert.deepEqual(privateNamesIn('取引先A', [{ path: '取引先A/a.pdf', privateFolders: [] }]), [])
})

test('the operator is not told a folder inside a private folder either', async () => {
  const { withFileLabels, HIDDEN_FOLDER_WORD: H } = await import('../shared/browser-attach')
  const files = [{ path: '営業/取引先A/2024年度/請求書.pdf', name: '請求書.pdf', label: 'ファイル1（.pdf・1 KB）', privateFolders: ['営業/取引先A'] }]
  assert.equal(withFileLabels('2024年度 の分', files), `${H} の分`)
})

test('the person\'s own words that also say to leave something out never count for a hidden name', async () => {
  const { ownWordsWithhold } = await import('../shared/browser-attach')
  assert.equal(ownWordsWithhold(['取引先A の名前は入れないで']), true)
  assert.equal(ownWordsWithhold(['社名は伏せて送って']), true)
  assert.equal(ownWordsWithhold(['取引先A に請求書を送って']), false)
})

test('the card shows each file\'s label with its name, keeps another bracket after it, and leaves a number the person\'s value holds (second review of #1629)', async () => {
  const { withFileNames } = await import('../shared/browser-attach')
  const files = [{ label: 'ファイル1（.pdf・2 KB）', name: '春.pdf' }, { label: 'ファイル2（.xlsx・1 KB）', name: '夏.xlsx' }]
  assert.equal(withFileNames('ファイル1（.pdf・2 KB）とファイル２を添付', files), 'ファイル1（春.pdf）とファイル2（夏.xlsx）を添付')
  assert.equal(withFileNames('ファイル1（取引先B社にも共有されます）', files), 'ファイル1（春.pdf）（取引先B社にも共有されます）')
  assert.equal(withFileNames('ファイル3 と ファイル1件', files), 'ファイル3 と ファイル1件')
  assert.equal(withFileNames('ファイル1 の欄に入れる', files, ['ファイル1']), 'ファイル1 の欄に入れる')
})

test('a file picked in a connected service is checked again here (a plain name, its sha256 counted again) and gets the same stand-in; its id and title are hidden from the operator', async () => {
  const { temp } = company()
  const bytes = new TextEncoder().encode('%PDF-1.4 見積')
  const sha = createHash('sha256').update(bytes).digest('hex')
  const copy = (over: Record<string, unknown> = {}) => ({ name: '春の見積.pdf', mimeType: 'application/pdf', bytes, sha256: sha, modifiedTime: '2026-12-20T00:00:00.000Z', from: 'つなぎ先', ...over })
  const answers: Array<Awaited<ReturnType<PickedCopy>>> = []
  const run = createRunAttachments({ companyRoot: null, tempRoot: temp, readers: async () => [], picked: async () => answers.shift()! })
  answers.push({ ok: true, copy: copy() })
  const r = await run.preparePicked('id-abc_123')
  assert.ok(r.ok)
  assert.equal(r.prepared.file.from, 'つなぎ先')
  assert.equal(r.prepared.file.folder, '')
  assert.equal(path.basename(r.prepared.standIn), '添付.pdf')
  assert.deepEqual(fs.readFileSync(r.prepared.standIn), Buffer.alloc(bytes.length))
  assert.deepEqual(r.prepared.alsoWords, ['id-abc_123'])
  assert.deepEqual(r.prepared.alsoTitles, ['春の見積'])
  // Its other names in the person's lists are hidden too; the origin of a put says so on the card.
  answers.push({ ok: true, copy: copy({ knownNames: ['2026/12 給与一覧'], origin: 'private' }) })
  const named = await run.preparePicked('id-2')
  assert.ok(named.ok)
  assert.deepEqual(named.prepared.alsoTitles, ['春の見積', '2026/12 給与一覧'])
  assert.equal(named.prepared.file.readers, 'some')
  answers.push({ ok: true, copy: copy({ origin: 'unknown' }) })
  const unknown = await run.preparePicked('id-3')
  assert.ok(unknown.ok && unknown.prepared.file.originUnknown === true && unknown.prepared.file.readers === undefined)
  // What the server sent does not hold together: refused here.
  answers.push({ ok: true, copy: copy({ sha256: 'b'.repeat(64) }) })
  assert.deepEqual(await run.preparePicked('x'), { ok: false, why: 'moved' })
  answers.push({ ok: true, copy: copy({ name: '../春.pdf' }) })
  assert.deepEqual(await run.preparePicked('x'), { ok: false, why: 'failed' })
  const big = new Uint8Array(BROWSER_ATTACH_LIMITS.fileBytes + 1)
  answers.push({ ok: true, copy: copy({ bytes: big, sha256: createHash('sha256').update(big).digest('hex') }) })
  assert.deepEqual(await run.preparePicked('x'), { ok: false, why: 'too-large' })
  // The source name the card shows: one plain line (invisible, text-turning, filler characters, long runs of spaces).
  for (const from of ['つなぎ\u202e先', 'つなぎ\u2066先', 'つなぎ\u3164先', 'つなぎ\u00ad先', 'つなぎ\u115f先', 'つなぎ\n先', 'つなぎ          先', '', 'あ'.repeat(101)]) {
    answers.push({ ok: true, copy: copy({ from }) })
    assert.deepEqual(await run.preparePicked('x'), { ok: false, why: 'failed' }, JSON.stringify(from))
  }
  // The type is the one the shown name's extension says, whatever the server said.
  answers.push({ ok: true, copy: copy({ mimeType: 'text/html' }) })
  const odd = await run.preparePicked('x')
  assert.ok(odd.ok && odd.prepared.file.type === 'application/pdf', 'the type follows the name shown')
  // A wiring that throws: a stop is told as a stop, anything else as the copy not coming.
  const throwing = createRunAttachments({ companyRoot: null, tempRoot: temp, readers: async () => [], picked: async () => { throw new Error('x') } })
  assert.deepEqual(await throwing.preparePicked('x'), { ok: false, why: 'copy-offline' })
  const stop = new AbortController()
  stop.abort()
  assert.deepEqual(await throwing.preparePicked('x', stop.signal), { ok: false, why: 'cancelled' })
  await throwing.dispose()
  // The service's reason is passed on; no wiring: not one they picked.
  answers.push({ ok: false, why: 'busy' })
  assert.deepEqual(await run.preparePicked('x'), { ok: false, why: 'busy' })
  const none = createRunAttachments({ companyRoot: null, tempRoot: temp, readers: async () => [] })
  assert.deepEqual(await none.preparePicked('x'), { ok: false, why: 'not-picked' })
  // No company folder: a company path is refused, never read.
  assert.deepEqual(await none.prepare('営業/a.pdf'), { ok: false, why: 'place' })
  await run.dispose()
})

test('the card says when a copy\'s origin is not known, on its own line under the facts', async () => {
  const { attachCardItem, ATTACH_ORIGIN_UNKNOWN_LINE } = await import('../shared/browser-attach')
  const f = { name: '見積.pdf', bytes: new Uint8Array(9), folder: '', modified: '', from: 'Google Drive' }
  assert.equal(attachCardItem('見積', { ...f, originUnknown: true }).value.split('\n').at(-1), ATTACH_ORIGIN_UNKNOWN_LINE)
  assert.equal(attachCardItem('見積', { ...f, readers: 'some', originUnknown: true }).value.split('\n').at(-1), '限られた人だけが見られるファイルです')
  assert.equal(attachCardItem('見積', f).value.split('\n').length, 2)
  // Where it came from is the service's name, not 「会社のフォルダ」 (L1).
  assert.equal(attachCardItem('見積', f).value, '見積.pdf\n9 バイト・Google Driveから')
  assert.match(attachCardItem('見積', { ...f, from: undefined }).value, /\n9 バイト・会社のフォルダから$/)
})

test('picked files count toward the run\'s file limit with company files (L1)', async () => {
  const { temp } = company()
  const bytes = new TextEncoder().encode('%PDF-1.4')
  const sha = createHash('sha256').update(bytes).digest('hex')
  const run = createRunAttachments({ companyRoot: null, tempRoot: temp, readers: async () => [], picked: async () => ({ ok: true, copy: { name: 'a.pdf', mimeType: 'application/pdf', bytes, sha256: sha, modifiedTime: null, from: 'つなぎ先' } }) })
  for (let i = 0; i < BROWSER_ATTACH_LIMITS.perRun; i++) assert.ok((await run.preparePicked(`id-${i}`)).ok)
  assert.deepEqual(await run.preparePicked('one-more'), { ok: false, why: 'too-many' })
  await run.dispose()
})

test('the operator is told neither a picked file\'s id nor its title before the app gave it an extension', async () => {
  const { withFileLabels } = await import('../shared/browser-attach')
  const files = [{ path: '', name: '給与一覧.pdf', label: 'ファイル1（.pdf・1 KB）', alsoWords: ['1AbCdEf_ghi'], alsoTitles: ['給与一覧', '2026/12 給与一覧'] }]
  // An ordinary-word title only where quoted; a title with digits or a slash wherever it stands alone.
  assert.equal(withFileLabels('Drive の 1AbCdEf_ghi（「給与一覧」）を送る', files), 'Drive の ファイル1（.pdf・1 KB）（「ファイル1（.pdf・1 KB）」）を送る')
  assert.equal(withFileLabels('2026/12 給与一覧 を送る', files), 'ファイル1（.pdf・1 KB） を送る')
  // A bare ordinary word in the request stays (「契約書」 must not rewrite what was asked).
  const contract = [{ path: '', name: '契約書.pdf', label: 'ファイル1（.pdf・1 KB）', alsoTitles: ['契約書'] }]
  assert.equal(withFileLabels('契約書の欄に添付する', contract), '契約書の欄に添付する')
})

const keptFile = (stored: string, bytes: number[] | string, more: Partial<KeptOrigin> = {}) => ({ stored, bytes: new Uint8Array(typeof bytes === 'string' ? Buffer.from(bytes) : bytes), modified: '', origin: { hosts: ['op.test'], elsewhere: [], ...more } })
const JPG = [0xff, 0xd8, 0xff, 1]
const STORED = '20261230-101010-op.test-0123abcd.jpg'

test('a file the app keeps is read only to be sent: a table or a list is never handed it', async () => {
  const run = createRunAttachments({ companyRoot: null, tempRoot: makeTempDir('acb-kept-only-'), readers: async () => [], kept: async () => keptFile(STORED, JPG), viewers: { imageDecodes: () => true } })
  assert.deepEqual(await run.prepare(`acb-kept:${STORED}`), { ok: false, why: 'place' })
  const sent = await run.prepareSend(`acb-kept:${STORED}`)
  assert.ok(sent.ok && sent.prepared.file.kept)
  await run.dispose()
})

test('a kept file goes by the program\'s name or a plain one: the site and the operator are never told its storage name', async () => {
  const { withFileLabels } = await import('../shared/browser-attach')
  const files: Record<string, ReturnType<typeof keptFile>> = { a: keptFile(STORED, JPG), b: keptFile(STORED, JPG), c: keptFile(STORED, JPG, { name: '領収書まとめ.jpg' }) }
  const run = createRunAttachments({ companyRoot: null, tempRoot: makeTempDir('acb-kept-name-'), readers: async () => [], kept: async ref => files[ref.slice(-1)], viewers: { imageDecodes: () => true } })
  const names: string[] = []
  for (const key of ['a', 'b', 'c']) {
    const ref = `acb-kept:${STORED}${key}`
    const got = await run.prepareSend(ref)
    assert.ok(got.ok)
    names.push(got.prepared.file.name)
    const told = withFileLabels(`${ref} と ${ref.slice('acb-kept:'.length)} を添付する`, [{ path: ref, name: got.prepared.file.name, label: 'ファイル1', alsoWords: got.prepared.alsoWords }])
    assert.doesNotMatch(told, /op\.test|20261230/, told)
  }
  assert.deepEqual(names, ['受け取ったファイル.jpg', '受け取ったファイル2.jpg', '領収書まとめ.jpg'])
  await run.dispose()
})

test('the card\'s row of a kept file says every site it came from and the plugin that made it', () => {
  const origin = { hosts: ['a.test', 'b.test'], elsewhere: ['b.test'], madeBy: { plugin: 'p', label: '経費', version: '1.0.0' } }
  const row = attachCardItem('領収書', { name: 'まとめ.pdf', bytes: new Uint8Array(9), folder: '', modified: '', kept: { origin, view: { text: '' } } })
  assert.equal(row.value, 'まとめ.pdf\n9 バイト・「a.test」と「b.test」から受け取った物・「経費」のプログラムが作成')
  const [warning, ...rest] = keptWarnings('まとめ.pdf', '9 バイト', { text: '' }, origin)
  assert.deepEqual(rest, [])
  assert.match(warning, /「b\.test」が出した物があります。心当たりがなければ、送らないでください/)
  assert.doesNotMatch(warning, /a\.test/)
  assert.deepEqual(keptWarnings('まとめ.pdf', '9 バイト', { text: '' }, { hosts: ['a.test'], elsewhere: [] }), [])
})

const page = (b: string) => ({ src: `data:image/jpeg;base64,${b}`, width: 1, height: 1 })
const jpeg = (b: string) => ({ mediaType: 'image/jpeg' as const, base64: b })
const yes = { imageDecodes: () => true }

test('a kept file is shown: every page of a PDF, a picture, a text file\'s whole text with what hides in it written out', async () => {
  assert.deepEqual(await keptView('application/pdf', new Uint8Array([1]), { pagesOfPdf: async () => [page('AAAA'), page('BBBB')] }), { pages: [jpeg('AAAA'), jpeg('BBBB')] })
  assert.deepEqual(await keptView('image/jpeg', new Uint8Array(JPG), yes), { pages: [jpeg('/9j/AQ==')] })
  assert.ok('pages' in await keptView('image/png', new Uint8Array([0x89, 0x50, 0x4e, 0x47]), yes))
  assert.deepEqual(await keptView('text/csv', new Uint8Array([0x93, 0xfa, 0x95, 0x74]), {}), { text: '日付' })
  assert.deepEqual(await keptView('text/csv', new Uint8Array(Buffer.from('a\u202eb\u200b\tc\r\n\u0007\u3164')), {}), { text: 'a⟨U+202E⟩b⟨U+200B⟩\tc\r\n⟨U+0007⟩⟨U+3164⟩' })
})

test('what could not be drawn is never shown as if it were: a page by itself, else the whole file', async () => {
  // A page the drawing is not sure of, and one that is no picture.
  assert.deepEqual(await keptView('application/pdf', new Uint8Array([1]), { pagesOfPdf: async () => [page('AAAA'), { ...page('BBBB'), unsure: true as const }, { src: 'data:text/html;base64,AAAA', width: 1, height: 1 }] }),
    { pages: [jpeg('AAAA'), null, null] })
  for (const [type, bytes, viewers] of [
    ['application/pdf', [1], { pagesOfPdf: async () => null }], ['application/pdf', [1], { pagesOfPdf: async () => { throw new Error('x') } }], ['application/pdf', [1], {}],
    ['application/pdf', [1], { pagesOfPdf: async () => [{ ...page('AAAA'), unsure: true as const }] }],
    ['image/jpeg', [1, 2, 3], yes], ['image/jpeg', JPG, { imageDecodes: () => false }], ['image/jpeg', JPG, {}],
    ['text/csv', [0x61, 0x00], {}], ['text/plain', Array<number>(200_001).fill(97), {}], ['application/zip', [1], yes],
  ] as const) assert.deepEqual(await keptView(type, new Uint8Array(bytes), viewers), { unseen: true }, type)
})

test('a kept file that cannot be shown is still sent, and the card is warned of it', async () => {
  const files: Record<string, ReturnType<typeof keptFile>> = { pdf: keptFile('20261230-101010-op.test-0123abcd.pdf', '%PDF-'), bad: keptFile(STORED, [1, 2]) }
  const run = createRunAttachments({ companyRoot: null, tempRoot: makeTempDir('acb-kept-unseen-'), readers: async () => [], kept: async ref => files[ref.split(':')[1]], viewers: { pagesOfPdf: async () => null, imageDecodes: () => false } })
  for (const key of ['pdf', 'bad']) {
    const got = await run.prepareSend(`acb-kept:${key}`)
    assert.ok(got.ok, key)
    const [shot] = pressShots([got.prepared.file])
    assert.deepEqual(shot.view, { unseen: true })
    assert.match(shot.warnings![0], /^このファイルは中身を確かめられていません（受け取ったファイル\.(pdf|jpg)・\d バイト・「op\.test」から受け取った物）$/)
  }
  await run.dispose()
})

test('a file past what one card carries counts as not shown', async () => {
  const big = [0xff, 0xd8, 0xff, ...Array<number>(9 * 1024 * 1024).fill(1)]
  const run = createRunAttachments({ companyRoot: null, tempRoot: makeTempDir('acb-kept-budget-'), readers: async () => [], kept: async () => keptFile(STORED, big), viewers: { imageDecodes: () => true } })
  const views: boolean[] = []
  for (const ref of ['a', 'b', 'c']) {
    const got = await run.prepareSend(`acb-kept:${ref}`)
    assert.ok(got.ok)
    views.push('unseen' in got.prepared.file.kept!.view)
  }
  assert.deepEqual(views, [false, true, true])
  await run.dispose()
})

test('the send\'s card is handed each kept file with what it shows, and everything unusual about it', () => {
  const file = (name: string, elsewhere: string[], view: KeptView) => ({ name, type: 'application/pdf', bytes: new Uint8Array(1), sha256: '', folder: '', modified: '', kept: { origin: { hosts: ['b.test'], elsewhere }, view } })
  const [plain, odd] = pressShots([file('a.pdf', [], { pages: [jpeg('AAAA')] }), file('b.pdf', ['b.test'], { pages: [jpeg('AAAA'), null, null] })])
  assert.deepEqual(plain, { name: 'a.pdf', view: { pages: [jpeg('AAAA')] } })
  assert.equal(odd.warnings!.length, 2)
  assert.equal(odd.warnings![0], 'b.pdfの2・3ページ目は中身を確かめられていません')
  assert.match(odd.warnings![1], /「b\.test」/)
})

// ── A run no company Skill stands behind (design 「ブラウザの添付」 12-30) ──────────────────────────────────────────────

const other: AttachedFile = { ...approvedFile, name: '見積書.pdf' }
const any = (parts: HeldPart[], files: ReadonlyMap<string, AttachedFile>) => assembleHeldParts({ contentType: CT, parts, declared: {}, approved: files, anyField: true })
const twoFiles = (a: string, b: string): HeldPart[] => [text(head(a, 'a.pdf')), FILE, text(`\r\n${head(b, 'b.pdf')}`), FILE, text(`\r\n--${B}--\r\n`)]

test('with no field declared, a file goes into the field it was put into, and into the only empty part when the page renamed that field', () => {
  const same = any(formParts(), approved)
  assert.ok(same.ok && same.files[0].field === 'contract')
  const renamed = any(formParts('attachment_main'), approved)
  assert.ok(renamed.ok)
  assert.deepEqual(renamed.files.map(f => [f.field, f.file.name]), [['attachment_main', approvedFile.name]])
  assert.ok(Buffer.from(renamed.body).includes(Buffer.from(pdf)))
  // Without it (a company's declared fields), another name is another field: refused.
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: formParts('attachment_main'), declared, approved }), { ok: false, problem: 'file' })
})

test('a renamed field is filled only when there is nothing to choose between: one empty part and one file', () => {
  // Two empty parts, one file put in: it would land twice, or in the wrong one.
  assert.deepEqual(any(twoFiles('x', 'y'), approved), { ok: false, problem: 'file' })
  // One empty part, two files put in: which one is not known.
  assert.deepEqual(any(formParts('x'), new Map([['contract', approvedFile], ['quote', other]])), { ok: false, problem: 'file' })
  // By their own names both go.
  const both = any(twoFiles('contract', 'quote'), new Map([['contract', approvedFile], ['quote', other]]))
  assert.ok(both.ok && both.files.length === 2)
})

test('bytes the page made itself are never taken for the file, with no field declared either', () => {
  const blob: HeldPart = text(`${head('extra', 'blob', 'application/octet-stream')}PAGE-OWN-BYTES\r\n`)
  const mixed = any([blob, ...formParts()], approved)
  assert.ok(mixed.ok)
  // The page's own part stays for the core, which refuses the whole write as a file.
  assert.match(mixed.fieldsText, /PAGE-OWN-BYTES/)
  assert.deepEqual(readHeldWrite({ method: 'POST', url: 'https://shop.example.test/u', host: 'shop.example.test', contentType: CT, body: { kind: 'text', text: mixed.fieldsText } }), { ok: false, problem: 'file' })
})

test('the run takes only files whose source it knows to be open: not a private folder\'s, not a picked one (no copy is even made)', async () => {
  const { root, temp } = company()
  let copied = 0
  const run = createRunAttachments({
    companyRoot: root, tempRoot: temp, unreviewed: true,
    readers: async () => [{ path: '営業/限定', viewerCount: 2 }],
    picked: async () => { copied++; return { ok: false, why: 'failed' } },
  })
  fs.mkdirSync(path.join(root, '営業', '限定'), { recursive: true })
  fs.writeFileSync(path.join(root, '営業', '限定', '給与.pdf'), pdf)
  assert.deepEqual(await run.prepareSend('営業/限定/給与.pdf'), { ok: false, why: 'limited' })
  assert.deepEqual(await run.preparePicked('file-1'), { ok: false, why: 'unreviewed-service' })
  assert.equal(copied, 0)
  fs.writeFileSync(path.join(root, '営業', '案内.txt'), 'ご案内')
  const open = await run.prepareSend('営業/案内.txt')
  assert.ok(open.ok)
  // What the card shows of it: the text itself.
  assert.deepEqual(open.prepared.file.view, { text: 'ご案内' })
  assert.deepEqual(pressShots([open.prepared.file]), [{ name: '案内.txt', view: { text: 'ご案内' } }])
  await run.dispose()
  // A reviewed run (a company Skill) takes the private one as before, with no picture.
  const skill = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [{ path: '営業/限定', viewerCount: 2 }] })
  const limited = await skill.prepareSend('営業/限定/給与.pdf')
  assert.ok(limited.ok && limited.prepared.file.readers === 2 && limited.prepared.file.view === undefined)
  await skill.dispose()
})

test('the card of such a send says the site may take the file at once', () => {
  assert.match(attachCardItem('添付ファイル', approvedFile, true).value, /サイトはすぐ取り込むことがあります/)
  assert.doesNotMatch(attachCardItem('契約書', approvedFile).value, /すぐ取り込む/)
})

test('a file put where there is no field name, though put twice, fills the one empty part', () => {
  const put = new Map([['\u00001', approvedFile], ['\u00002', approvedFile]])
  assert.ok(any(formParts('upload'), put).ok)
  // A company Skill's declared field stays the only one filled.
  assert.deepEqual(assembleHeldParts({ contentType: CT, parts: formParts('upload'), declared, approved: put }), { ok: false, problem: 'file' })
})

test('the app tells each run\'s files whether a company Skill stands behind it: the value is the run\'s, never a fixed one', () => {
  const main = fs.readFileSync(new URL('../electron/main.ts', import.meta.url), 'utf8')
  assert.match(main, /const browserAttachments = \(companyId: string, companyRoot: string \| null, run: \{ unreviewed: boolean \}\) =>/)
  assert.match(main, /unreviewed: run\.unreviewed,/)
  assert.match(main, /attachments: browserAttachments,/)
})

test('a company Skill\'s run takes no file into a place with no field name; a run with no Skill does', async () => {
  for (const unreviewed of [false, true]) {
    const files = createRunAttachments({ companyRoot: null, tempRoot: os.tmpdir(), readers: async () => [], unreviewed })
    const prepared = { file: approvedFile, standIn: 'x' }
    assert.equal(files.keep(prepared, unnamedPlaceKey({ x: 1, y: 2 })) === null, !unreviewed)
    assert.notEqual(files.keep(prepared, 'doc'), null)
    assert.equal(files.approved().size, unreviewed ? 2 : 1)
    await files.dispose()
  }
})

test('a file put by a chooser or a drop is taken back from the page and the run whenever it is not said to be attached', async () => {
  for (const [held, put, stands, expected, log] of [
    [false, true, true, 'no-field', []],
    [true, false, true, 'failed', ['put', 'clear', 'undo']],
    [true, true, false, 'failed', ['put', 'stands', 'clear', 'undo']],
    [true, true, true, 'ok', ['put', 'stands']],
  ] as const) {
    const did: string[] = []
    const done = await putHeld({
      hold: () => (held ? () => did.push('undo') : null),
      put: async () => { did.push('put'); return put },
      stands: async () => { did.push('stands'); return stands },
      clear: async () => { did.push('clear') },
    })
    assert.deepEqual([done, did], [expected, log])
  }
})

test('a file filled into another place than it was put into is marked, and the card\'s line says so', () => {
  const put = (r: ReturnType<typeof any>) => (r.ok ? r.files.map(f => f.putAt) : 'refused')
  assert.deepEqual(put(any(formParts(), approved)), [undefined], 'its own field: nothing to say')
  assert.deepEqual(put(any(formParts('avatar'), approved)), ['contract'])
  const nameless = unnamedPlaceKey({ x: 1, y: 2 })
  assert.deepEqual(put(any(formParts('avatar'), new Map([[nameless, approvedFile]]))), [nameless])
  assert.deepEqual(put(any(formParts('avatar'), new Map([[nameless, approvedFile], ['contract', approvedFile]]))), ['contract'], 'the named place where there is one')
  assert.equal(attachMovedLine('avatar', 'contract'), 'ファイルを入れた欄とは違う欄で送ります（欄の名前：avatar）。心当たりがなければ、送らないでください')
  assert.equal(attachMovedLine(null, nameless), 'どの欄で送られるかは確かめられていません。心当たりがなければ、送らないでください')
})

test('a company file that cannot be shown is warned of on the card of a run with no Skill, as a kept one is', async () => {
  const { root, temp } = company()
  fs.writeFileSync(path.join(root, '営業', '一覧.xlsx'), 'PK')
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp, readers: async () => [], unreviewed: true })
  const got = await run.prepareSend('営業/一覧.xlsx')
  assert.ok(got.ok)
  const [shot] = pressShots([got.prepared.file])
  assert.deepEqual(shot?.view, { unseen: true })
  assert.deepEqual(shot.warnings, ['このファイルは中身を確かめられていません（一覧.xlsx・2 バイト）'])
  await run.dispose()
})

test('a kept file with no record of where it came from is not used, and that is the reason told', async () => {
  const run = createRunAttachments({ companyRoot: null, tempRoot: makeTempDir('acb-kept-old-'), readers: async () => [], kept: async () => 'no-origin' })
  assert.deepEqual(await run.prepareSend('acb-kept:old.pdf'), { ok: false, why: 'no-origin' })
  await run.dispose()
})
