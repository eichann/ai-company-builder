// A Word or Excel file shown to be read (electron/features/document-preview/ipc.ts): what draws it gets a copy, the
// member's file is never touched, and only what was made for it is removed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerDocumentPreviewIpc, type DrawDocument } from '../electron/features/document-preview/ipc.ts'
import { letterFacts } from '../electron/features/document-preview/letter-facts.ts'
import { sheetExtents } from '../electron/features/document-preview/sheet-extent.ts'
import { previewedKind, type DocumentPreviewResult } from '../shared/document-preview.ts'

function world(draw: DrawDocument | undefined, over: { generation?: () => number; timeoutMs?: number } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'acb-preview-test-')))
  const company = path.join(root, 'company')
  const workRoot = path.join(root, 'work')
  fs.mkdirSync(company)
  let open: ((event: unknown, file: string) => Promise<DocumentPreviewResult>) | undefined
  registerDocumentPreviewIpc({ handle: (_channel: string, handler: never) => { open = handler } } as never, {
    paths: { validate: (p: string) => { if (!p.startsWith(company)) throw new Error('outside'); return p } } as never,
    draw, workRoot, generation: over.generation ?? (() => 1), timeoutMs: over.timeoutMs, log: { warn: () => {} },
  })
  const put = (name: string, bytes = 'the file') => { const p = path.join(company, name); fs.writeFileSync(p, bytes); return p }
  return { company, workRoot, put, open: (file: string) => open!({}, file), left: () => (fs.existsSync(workRoot) ? fs.readdirSync(workRoot) : []) }
}
const PARTS = [{ html: '<p>x</p>' }]

test('what draws a file gets a copy: whatever it does to it, the member\'s file stays, and the copy is gone after', async () => {
  let given = ''
  const w = world(async (copy, kind, workDir) => {
    given = copy
    assert.equal(kind, 'docx')
    assert.equal(fs.readFileSync(copy, 'utf-8'), 'the file')
    assert.equal(path.dirname(copy), workDir)
    fs.writeFileSync(copy, 'spoilt')
    return PARTS
  })
  const file = w.put('案内.docx')
  const before = fs.statSync(file).mtimeMs
  assert.deepEqual(await w.open(file), { ok: true, kind: 'docx', parts: PARTS })
  assert.notEqual(given, file)
  assert.equal(fs.readFileSync(file, 'utf-8'), 'the file')
  assert.equal(fs.statSync(file).mtimeMs, before)
  assert.deepEqual(w.left(), [])
})

test('only the kinds compared with their files are drawn: no PowerPoint, no file with macros, nothing outside, no link', async () => {
  let drawn = 0
  const w = world(async () => { drawn++; return PARTS })
  for (const name of ['a.pptx', 'a.docm', 'a.xlsm', 'a.zip', 'docx', '.docx', 'a.docx.exe']) assert.equal((await w.open(w.put(name))).ok, false, name)
  const link = path.join(w.company, 'link.docx')
  fs.symlinkSync(w.put('real.docx'), link)
  assert.equal((await w.open(link)).ok, false)
  assert.equal((await w.open('/elsewhere/a.docx')).ok, false)
  assert.equal(drawn, 0)
  assert.equal(previewedKind('A.XLSX'), 'xlsx')
})

test('a file saved while it was copied is not shown half old and half new', async () => {
  const w = world(async () => PARTS)
  const file = w.put('表.xlsx')
  const copyFile = fs.promises.copyFile
  fs.promises.copyFile = (async (...args: Parameters<typeof copyFile>) => { await copyFile(...args); fs.writeFileSync(file, 'saved meanwhile') }) as typeof copyFile
  try { assert.equal((await w.open(file)).ok, false) } finally { fs.promises.copyFile = copyFile }
  assert.equal((await w.open(file)).ok, true)
})

test('what one sign-in asked for is not answered after another began', async () => {
  let generation = 1
  const w = world(async () => { generation = 2; return PARTS }, { generation: () => generation })
  assert.equal((await w.open(w.put('a.docx'))).ok, false)
})

test('a drawing that fails or never ends leaves nothing behind and does not hold up the next', async () => {
  let turn = 0
  const w = world(async (_copy, _kind, _dir, signal) => {
    turn++
    if (turn === 1) throw new Error('broken')
    if (turn === 2) return new Promise((_, reject) => { signal.addEventListener('abort', () => reject(signal.reason)) })
    return PARTS
  }, { timeoutMs: 50 })
  const file = w.put('a.docx')
  // A timer of AbortSignal.timeout does not keep Node waiting: this one does.
  const waiting = setInterval(() => {}, 10)
  try {
    assert.equal((await w.open(file)).ok, false)
    assert.equal((await w.open(file)).ok, false)
    assert.equal((await w.open(file)).ok, true)
  } finally { clearInterval(waiting) }
  assert.deepEqual(w.left(), [])
})

test('copies an app that was closed midway left are removed; where nothing draws, nothing is made', async () => {
  const w = world(async () => PARTS)
  fs.mkdirSync(path.join(w.workRoot, 'one-old'), { recursive: true })
  assert.equal((await w.open(w.put('a.docx'))).ok, true)
  assert.deepEqual(w.left(), [])
  const none = world(undefined)
  assert.equal((await none.open(none.put('a.docx'))).ok, false)
  assert.equal(fs.existsSync(none.workRoot), false)
})

// ── How far a sheet goes ──
const BOOK = '<workbook><sheets><sheet name="一月" sheetId="1" r:id="rId1"/><sheet name="隠" sheetId="2" state="hidden" r:id="rId2"/><sheet name="A&amp;B" sheetId="3" r:id="rId3"/></sheets></workbook>'
const RELS = '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Target="/xl/worksheets/sheet3.xml" Id="rId3"/></Relationships>'
const extentsOf = (sheet1: string, piece = 7) => sheetExtents(async (name, take) => {
  const text = ({ 'xl/workbook.xml': BOOK, 'xl/_rels/workbook.xml.rels': RELS, 'xl/worksheets/sheet1.xml': sheet1, 'xl/worksheets/sheet3.xml': '<sheetData/>' } as Record<string, string>)[name]
  const bytes = Buffer.from(text)
  for (let at = 0; at < bytes.length; at += piece) take(bytes.subarray(at, at + piece))
})

test('how far a sheet goes is read from its cells with something in them, however the file is cut into pieces', async () => {
  const sheet = '<cols><col min="1" max="900"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>金額</t></is></c><c r="ZZ1" s="3"/></row>'
    + '<row r="9000"><c r="A9000" s="1"/><c r="IW9000"><v>1</v></c></row><row r="9999"><c r="A9999" s="2"></c></row></sheetData>'
  for (const piece of [1, 5, 10_000]) {
    assert.deepEqual(await extentsOf(sheet, piece), [
      { name: '一月', extent: { lastRow: 9000, lastColumn: 257, blankResults: false } },
      { name: 'A&amp;B', extent: { lastRow: 0, lastColumn: 0, blankResults: false } },
    ])
  }
})

test('a formula saved without its result is told; one whose result is an empty text is not', async () => {
  const of = async (cell: string) => (await extentsOf(`<sheetData><row r="1">${cell}</row></sheetData>`))[0].extent?.blankResults
  assert.equal(await of('<c r="A1"><f>SUM(B1:B2)</f></c>'), true)
  for (const empty of ['<v></v>', '<v/>', '<v />']) assert.equal(await of(`<c r="A1"><f>SUM(B1:B2)</f>${empty}</c>`), true, empty)
  assert.equal(await of('<c r="A1"><f>SUM(B1:B2)</f><v>3</v></c>'), false)
  assert.equal(await of('<c r="A1" t="str"><f>""</f><v></v></c>'), false)
})

test('cells written another way, or a sheet cut off, are not known: nobody says the table is whole', async () => {
  for (const sheet of ['<sheetData><row><c><v>1</v></c></row></sheetData>', '<sheetData><row r="1"><c r="A1"><v>1</v></c>', '<x:sheetData><x:c r="A1"><x:v>1</x:v></x:c></x:sheetData>'])
    assert.equal((await extentsOf(sheet))[0].extent, null, sheet)
})

// ── What a letter's drawing leaves out ──
const letterOf = (body: string, drawn: string) => letterFacts(`<w:document><w:body>${body}</w:body></w:document>`, `<style>.a{}</style><p>${drawn}</p>`, text => text.replace(/&amp;/g, '&'))
const said = (text: string, look = '') => `<w:r><w:rPr>${look}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`
const NOTHING = { tracked: false, comments: false, notes: false, joinedDown: false, wordsMissing: false, picturesMissing: false, signs: false }

test('words of a letter that are nowhere in its drawing are told, whatever holds them', () => {
  assert.deepEqual(letterOf(said('甲 &amp; ') + said('乙'), '<span>甲&amp;</span> <b>乙</b>'), NOTHING)
  assert.equal(letterOf(said('甲') + `<w:sdt><w:tr>${said('くり返しの行')}</w:tr></w:sdt>`, '甲')?.wordsMissing, true)
  assert.equal(letterOf(`<m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath>`, '')?.wordsMissing, true)
  // A box stands elsewhere in the drawing than in the file.
  assert.equal(letterOf(said('箱') + said('本文'), `本文${'あ'.repeat(9000)}箱`)?.wordsMissing, false)
})

test('words Word itself does not show are not missed: taken out, moved away, hidden, or said twice', () => {
  const out = `<w:del w:id="1"><w:r><w:t>消した</w:t></w:r></w:del><w:moveFrom w:id="2">${said('移した')}</w:moveFrom>`
  assert.deepEqual(letterOf(said('残る') + out, '残る'), { ...NOTHING, tracked: true })
  assert.equal(letterOf(said('見える') + said('隠し', '<w:vanish/>') + said('後'), '見える後')?.wordsMissing, false)
  assert.equal(letterOf(said('見せる', '<w:vanish w:val="0"/>'), '')?.wordsMissing, true)
  assert.equal(letterOf(`<mc:Fallback>${said('同じ箱')}</mc:Fallback>` + said('後'), '後')?.wordsMissing, false)
})

test('a picture, a chart or a diagram the drawing has no place for is told, and so are signs of a sign font', () => {
  const body = said('図') + '<w:drawing><pic:pic></pic:pic></w:drawing><w:drawing><c:chart r:id="r1"/></w:drawing><mc:Fallback><v:imagedata/></mc:Fallback>'
  assert.equal(letterOf(body, '図<img src="a"><img src="b">')?.picturesMissing, false)
  assert.equal(letterOf(body, '図<img src="a">')?.picturesMissing, true)
  assert.equal(letterOf(said('同意') + '<w:sym w:font="Wingdings" w:char="F0FE"/>', '同意þ')?.signs, true)
})

test('changes, comments, footnotes and joined cells are told; a letter written another way, or cut off, is not known', () => {
  assert.equal(letterOf('<w:tr><w:trPr><w:ins w:id="1"/></w:trPr></w:tr>' + said('行'), '行')?.tracked, true)
  assert.deepEqual(letterOf(said('文') + '<w:r><w:commentReference w:id="0"/></w:r><w:r><w:endnoteReference w:id="2"/></w:r><w:vMerge/>', '文'), { ...NOTHING, comments: true, notes: true, joinedDown: true })
  assert.equal(letterOf('<x:p><x:t>文</x:t></x:p>', '文'), null)
  assert.equal(letterFacts(`<w:document>${said('文')}`, '文', text => text), null)
})
