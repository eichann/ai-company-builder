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
import { assembleHeldParts, attachCardItem, builtBodySendable, heldPartsOf, HELD_PARTS_LIMITS, BROWSER_ATTACH_LIMITS, type AttachedFile, type HeldPart } from '../shared/browser-attach'
import { readHeldWrite } from '../shared/browser-frame-writes'
import { createRunAttachments } from '../electron/features/browser/attach-files'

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
  assert.deepEqual(attachCardItem('契約書', approvedFile), { label: '契約書', value: '契約書_山田商事.pdf（9 バイト・「営業/契約書」から・2026年12月20日に更新）', byAi: false })
  assert.match(attachCardItem('見積', { ...approvedFile, folder: '', bytes: new Uint8Array(1536) }).value, /（2 KB・会社のフォルダから・/)
})

function company(): { root: string; temp: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acb-attach-'))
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

test('main reads a company file once and the page gets a stand-in of zeros with its name and size', async () => {
  const { root, temp } = company()
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp })
  const r = await run.prepare('営業/契約書/a.pdf')
  assert.ok(r.ok)
  assert.deepEqual(r.prepared.file.bytes, pdf)
  assert.equal(r.prepared.file.sha256, createHash('sha256').update(pdf).digest('hex'))
  assert.equal(r.prepared.file.folder, '営業/契約書')
  assert.equal(path.basename(r.prepared.standIn), 'a.pdf')
  assert.deepEqual(fs.readFileSync(r.prepared.standIn), Buffer.alloc(pdf.length))
  fs.writeFileSync(path.join(root, '営業', '契約書', 'a.pdf'), 'changed later')
  run.keep(r.prepared, 'contract')
  assert.deepEqual(run.approved().get('contract')?.bytes, pdf, 'the copy read once is what goes')
  await run.dispose()
  assert.equal(fs.existsSync(r.prepared.standIn), false)
})

test('main refuses a file outside the company folder, through a link, in .git, missing, too large, or past the run\'s limit', async () => {
  const { root, temp } = company()
  const run = createRunAttachments({ companyRoot: root, tempRoot: temp })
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
