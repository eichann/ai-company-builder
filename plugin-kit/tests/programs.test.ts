// The kit's run of a plugin's program, with the sample that joins PDFs and images (program-example/).
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkFolder } from '../src/checker'
import { build } from 'esbuild'
import { PDFDocument } from 'pdf-lib'
import { runPackagedProgram, runProgramCommand } from '../src/programs'

const bundle = async () => (await build({
  entryPoints: [fileURLToPath(new URL('../program-example/join.entry.js', import.meta.url))],
  bundle: true, write: false, format: 'iife', platform: 'neutral', mainFields: ['module', 'main'], target: 'es2020', minify: true,
})).outputFiles[0].text

// A 1×1 grey JPEG.
const JPEG = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z', 'base64'))

async function pdf(widths: number[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (const w of widths) doc.addPage([w, 100]).drawText('x')
  return doc.save()
}

test('the sample joins a PDF and a JPEG in the order given, and refuses a cut-off JPEG and a broken PDF', async () => {
  const source = await bundle()
  const run = (files: Uint8Array[]) => runPackagedProgram(source, { values: {}, files: { files: files.map((data, i) => ({ name: `${i}.bin`, data })) } })
  const good = await run([await pdf([200, 300]), JPEG, await pdf([400])])
  assert.equal(good.ok, true, JSON.stringify(good))
  if (!good.ok) return
  assert.equal(good.files[0].name, 'まとめ.pdf')
  assert.deepEqual((await PDFDocument.load(good.files[0].bytes)).getPages().map(p => p.getWidth()), [200, 300, 1, 400])
  assert.equal((await run([JPEG.slice(0, JPEG.length - 4)])).ok, false)
  const broken = await pdf([200])
  assert.equal((await run([broken.slice(0, Math.floor(broken.length / 2))])).ok, false)
  assert.equal((await run([new TextEncoder().encode('not a file')])).ok, false)
})

test('the sample package, with its program built into it, passes the check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-program-kit-'))
  try {
    const dir = join(root, 'sample-binder@0.1.0')
    cpSync(fileURLToPath(new URL('../program-example/sample-binder@0.1.0', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, 'programs'), { recursive: true })
    writeFileSync(join(dir, 'programs', 'join.js'), await bundle())
    assert.deepEqual(checkFolder(dir).findings.filter(f => f.severity === 'error'), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the program command never writes over a file, and the check refuses a package the app would refuse whole', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acb-program-kit-'))
  try {
    const dir = join(root, 'sample-binder@0.1.0')
    cpSync(fileURLToPath(new URL('../program-example/sample-binder@0.1.0', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, 'programs'), { recursive: true })
    writeFileSync(join(dir, 'programs', 'join.js'), await bundle())
    writeFileSync(join(root, 'a.jpg'), JPEG)
    writeFileSync(join(root, 'まとめ.pdf'), 'mine')
    assert.equal(await runProgramCommand(dir, 'join', [join(root, 'a.jpg')], undefined, root), 1)
    assert.equal(readFileSync(join(root, 'まとめ.pdf'), 'utf8'), 'mine')

    mkdirSync(join(dir, 'steps'), { recursive: true })
    for (let i = 0; i < 50; i++) writeFileSync(join(dir, 'types', `filler_${i}.md`), 'x'.repeat(256 * 1024 - 1))
    assert.equal(checkFolder(dir).findings.some(f => f.message.includes('12 MB')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
