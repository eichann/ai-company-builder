// What macOS itself draws of a Word or Excel file, asked of the real Quick Look (no window): the app says what it says about
// a sheet because of these answers. One that changes with another macOS shows here, before a member reads a wrong table.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'
import { drawWithQuickLook } from '../electron/features/document-preview/quick-look.ts'
import { SHEET_SHOWN } from '../shared/document-preview.ts'

const skip = process.platform !== 'darwin' && 'only macOS draws them'

const OPC = 'http://schemas.openxmlformats.org/package/2006'
const DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const XML = '<?xml version="1.0" encoding="UTF-8"?>'
const rels = (list: string[]) => `${XML}<Relationships xmlns="${OPC}/relationships">${list.join('')}</Relationships>`
const types = (list: string[]) => `${XML}<Types xmlns="${OPC}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${list.join('')}</Types>`

/** A document of these parts, in a folder of its own. */
function made(name: string, parts: Record<string, string | Buffer>): { file: string; dir: string } {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-preview-mac-')))
  const from = path.join(dir, 'parts')
  for (const [part, content] of Object.entries(parts)) {
    fs.mkdirSync(path.dirname(path.join(from, part)), { recursive: true })
    fs.writeFileSync(path.join(from, part), content)
  }
  const file = path.join(dir, name)
  execFileSync('/usr/bin/zip', ['-q', '-X', '-r', file, '[Content_Types].xml', '.'], { cwd: from })
  return { file, dir }
}

const book = (sheets: Array<{ name: string; rows: string }>) => made('document.xlsx', {
  '[Content_Types].xml': types(['<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ...sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)]),
  '_rels/.rels': rels([`<Relationship Id="rId1" Type="${DOC}/officeDocument" Target="xl/workbook.xml"/>`]),
  'xl/workbook.xml': `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${DOC}"><sheets>${sheets.map((s, i) => `<sheet name="${s.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': rels(sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)),
  ...Object.fromEntries(sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${s.rows}</sheetData></worksheet>`])),
})

/** A picture of one colour. */
function png(red: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const size = Buffer.alloc(4); size.writeUInt32BE(data.length)
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, sum])
  }
  const head = Buffer.alloc(13); head.writeUInt32BE(8, 0); head.writeUInt32BE(8, 4); head[8] = 8; head[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: 8 }, () => Buffer.from([red, 100, 100])))])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 8 }, () => row)))), chunk('IEND', Buffer.alloc(0))])
}

const picture = (id: number, how: string) => `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="900000" cy="900000"/><wp:docPr id="${id}" name="p"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="p"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="${DOC}" ${how}/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="900000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
const letter = (body: string, more: string[], media: Record<string, Buffer> = {}) => made('document.docx', {
  '[Content_Types].xml': types(['<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>']),
  '_rels/.rels': rels([`<Relationship Id="rId1" Type="${DOC}/officeDocument" Target="word/document.xml"/>`]),
  'word/document.xml': `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  'word/_rels/document.xml.rels': rels(more),
  ...media,
})

const drawn = (d: { file: string; dir: string }) => drawWithQuickLook(d.file, path.extname(d.file).slice(1) as 'docx' | 'xlsx', d.dir, AbortSignal.timeout(60_000))
const words = (html: string) => html.replace(/<(style|title)[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, ' ')
const number = (r: number, column: string, v: number) => `<c r="${column}${r}"><v>${v}</v></c>`

test('a sheet is drawn to the row and the column the app says, and the file tells how far it really goes', { skip }, async () => {
  const { rows, columns } = SHEET_SHOWN
  assert.deepEqual([rows, columns], [4096, 256])
  const parts = await drawn(book([{ name: '一月', rows: `<row r="1">${number(1, 'A', 11)}${number(1, 'IV', 770256)}${number(1, 'IW', 770257)}</row><row r="4096">${number(4096, 'A', 774096)}</row><row r="4097">${number(4097, 'A', 774097)}</row>` }]))
  assert.equal(parts?.length, 1)
  const text = words(parts![0].html)
  for (const shown of ['770256', '774096']) assert.ok(text.includes(shown), shown)
  for (const cut of ['770257', '774097']) assert.ok(!text.includes(cut), cut)
  assert.deepEqual(parts![0].extent, { lastRow: 4097, lastColumn: 257, blankResults: false })
})

test('every sheet stands under its own name, with what is known of it', { skip }, async () => {
  const sheets = Array.from({ length: 9 }, (_, i) => ({ name: `${i + 1}月 &amp; 計`, rows: `<row r="1">${number(1, 'A', 880000 + i)}${i === 4 ? '<c r="B1"><f>SUM(A1:A1)</f></c>' : ''}</row>` }))
  const parts = await drawn(book(sheets))
  assert.deepEqual(parts?.map(p => p.name), sheets.map((_, i) => `${i + 1}月 & 計`))
  parts!.forEach((p, i) => { assert.ok(words(p.html).includes(String(880000 + i)), p.name); assert.equal(p.extent?.blankResults, i === 4) })
})

test('a letter\'s pictures stand where they are in the file, each time', { skip }, async () => {
  const order = [0, 1, 0, 2, 0, 3, 0, 4]
  const media = Object.fromEntries([0, 1, 2, 3, 4].map(i => [`word/media/i${i}.png`, png(i * 50)]))
  const sources = [0, 1, 2, 3, 4].map(i => `data:image/png;base64,${png(i * 50).toString('base64')}`)
  for (let run = 0; run < 5; run++) {
    const parts = await drawn(letter(order.map(i => picture(i, `r:embed="rIdP${i}"`)).join(''), [0, 1, 2, 3, 4].map(i => `<Relationship Id="rIdP${i}" Type="${DOC}/image" Target="media/i${i}.png"/>`), media))
    assert.deepEqual([...parts![0].html.matchAll(/<img[^>]*src="([^"]*)"/g)].map(m => sources.indexOf(m[1])), order)
  }
})

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`
const by = 'w:author="a" w:date="2026-12-01T00:00:00Z"'
const cell = (text: string, more = '') => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${more}</w:tcPr><w:p>${run(text)}</w:p></w:tc>`
const table = (rows: string) => `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`

test('a table of a letter keeps its rows and cells, and a cell joined downwards is told', { skip }, async () => {
  const parts = await drawn(letter(table(`<w:tr>${cell('縦', '<w:vMerge w:val="restart"/>')}${cell('上')}</w:tr><w:tr>${cell('', '<w:vMerge/>')}${cell('下')}</w:tr><w:tr>${cell('横', '<w:gridSpan w:val="2"/>')}</w:tr>`), []))
  const rows = parts![0].html.split('<tr').slice(1).map(row => [row.match(/<td/g)?.length, words(`<tr${row}`).replace(/\s+/g, '')])
  assert.deepEqual(rows, [[2, '縦上'], [2, '下'], [1, '横']])
  assert.match(parts![0].html, /colspan="2"/)
  assert.deepEqual(parts![0].letter, { tracked: false, comments: false, notes: false, joinedDown: true, wordsMissing: false, picturesMissing: false, signs: false })
})

test('words taken out of a letter are not drawn among the others; words moved in it are lost, and that is told', { skip }, async () => {
  const changed = `<w:p>${run('残る。')}<w:del w:id="1" ${by}><w:r><w:delText>消した。</w:delText></w:r></w:del><w:ins w:id="2" ${by}>${run('足した。')}</w:ins></w:p>`
  const [one] = (await drawn(letter(changed, [])))!
  assert.equal(words(one.html).replace(/\s+/g, ''), '残る。足した。')
  assert.deepEqual([one.letter?.tracked, one.letter?.wordsMissing], [true, false])
  const [moved] = (await drawn(letter(`${changed}<w:p><w:moveTo w:id="3" ${by}>${run('移した先。')}</w:moveTo></w:p>`, [])))!
  assert.deepEqual([words(moved.html).includes('移した先'), moved.letter?.wordsMissing], [false, true])
})

test('a picture a letter points at elsewhere is not fetched while it is drawn', { skip }, async () => {
  let asked = 0
  const server = http.createServer((_req, res) => { asked++; res.end() })
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  try {
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/p.png`
    const parts = await drawn(letter(`<w:p><w:r><w:t>本文</w:t></w:r></w:p>${picture(1, 'r:link="rIdX"')}`, [`<Relationship Id="rIdX" Type="${DOC}/image" Target="${at}" TargetMode="External"/>`]))
    assert.ok(words(parts![0].html).includes('本文'))
    assert.ok(!parts![0].html.includes(at))
    assert.equal(asked, 0)
  } finally { server.close() }
})

test('a broken file is told from a drawn one', { skip }, async () => {
  const d = made('document.docx', { '[Content_Types].xml': '' })
  fs.writeFileSync(d.file, 'not a document')
  assert.equal(await drawn(d), null)
})
