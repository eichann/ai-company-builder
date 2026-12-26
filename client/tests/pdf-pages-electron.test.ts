/**
 * The pages of a mail's PDF as pictures, for the card that sends it (`createPdfPagesShell`, electron/doc-view.ts;
 * features/doc-frames/pdf-pages.ts), in a real Electron. Protects: every page, whole and in order, or none; the PDF's own
 * programs do not run and it reaches nothing outside; no window is left. Runs where a window can be made (macOS in CI,
 * `client-tests.mjs` MACOS). What needs no window is checked at the top.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import vm from 'node:vm'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'
import { electronPath, skip } from './real-electron'
import { mayActByItself, oneColour, PAGE_COUNT_CODE, pagePlace, pdfPagesAllowed } from '../electron/features/doc-frames/pdf-pages'

test('the drawing session loads the one PDF and the viewer\'s own files, nothing else', () => {
  const address = 'acb-pdf://00ff/file.pdf'
  for (const url of [address, `${address}#toolbar=0`, 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html', 'chrome://resources/js/assert.js']) assert.equal(pdfPagesAllowed(url, address), true, url)
  for (const url of ['acb-pdf://00fe/file.pdf', `${address}x`, 'https://example.com/', 'file:///etc/hosts', 'chrome-extension://aaaa/index.html', 'chrome://settings/', 'local-file:///a']) assert.equal(pdfPagesAllowed(url, address), false, url)
  assert.equal(pdfPagesAllowed(address, null), false)
})

test('a viewer that would run the PDF\'s programs, or could not read it, shows no page', () => {
  const count = (loadState_: string | undefined, javascript: string) => vm.runInNewContext(PAGE_COUNT_CODE, { document: { querySelector: () => ({ loadState_, plugin_: { getAttribute: () => javascript }, viewport_: { documentDimensions_: { pageDimensions: [1, 2] } } }) } }) as unknown
  assert.deepEqual([count(undefined, 'block'), count('loading', 'block'), count('success', 'block'), count('success', 'allow'), count('failed', 'block')], [null, null, 2, 0, 0])
})

test('a page not wholly in the window is not taken; a page all one colour is told', () => {
  assert.deepEqual(pagePlace({ x: 3.4, y: 2, width: 893, height: 502.3, right: 900, bottom: 1200 }), { x: 4, y: 2, width: 892, height: 502 })
  assert.equal(pagePlace({ x: 3, y: 900, width: 893, height: 502, right: 900, bottom: 1200 }), null)
  assert.equal(pagePlace(undefined), null)
  assert.deepEqual([oneColour(new Uint8Array(16).fill(7)), oneColour(Uint8Array.from([1, 1, 1, 1, 1, 1, 2, 1]))], [true, false])
})

test('a PDF that names an action of the viewer\'s own is told, in the file or packed; one packed in a way not read too', () => {
  const packed = (body: Uint8Array) => Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj\n<</Type/ObjStm/N 1/First 4/Filter/FlateDecode/Length 9>>\nstream\n'), body, Buffer.from('\nendstream\nendobj\n')])
  const action = '<</S/Named/N/Print>>'
  assert.deepEqual([
    mayActByItself(Buffer.from(`%PDF-1.7 ${action}`)), mayActByItself(Buffer.from('%PDF-1.7 <</S/N#61med/N/Print>>')),
    mayActByItself(packed(deflateSync(`1 0 ${action}`))), mayActByItself(packed(Buffer.from('locked'))),
  ], [true, true, true, true])
  // Said in another spelling, or packed twice or shuffled: what is read here would not be what the viewer reads.
  const said = (from: string, to: string) => mayActByItself(Buffer.from(packed(deflateSync('1 0 <</Type/Font>>')).toString('latin1').replace(from, to), 'latin1'))
  assert.deepEqual([said('/ObjStm', '/Obj#53tm'), said('/FlateDecode', '[/FlateDecode/FlateDecode]'), said('/FlateDecode', ' 9 0 R'), said('/Length', '/DecodeParms<</Predictor 12>>/Length')], [true, true, true, true])
  assert.deepEqual([mayActByItself(Buffer.from('%PDF-1.7 <</S/URI/URI(https://example.com/)>>')), mayActByItself(packed(deflateSync('1 0 <</Type/Font>>')))], [false, false])
})

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
interface Page { unsure: boolean; jpeg: boolean; sameSize: boolean; width: number; ratio: number; middle: string }
let result: { error?: string; slow: number[] | null; slowMs: number; prints: unknown; alike: Page[]; three: Page[]; beside: Page[]; broken: unknown; brokenQuick: boolean; tooLong: unknown; field: Page[]; programChangesNothing: boolean; goesNowhere: boolean; drawings: string[]; compared: Array<boolean[] | null>; windowsLeft: number }
const reached: string[] = []

before(async () => {
  if (skip) return
  const outside = http.createServer((req, res) => { reached.push(req.url ?? ''); res.end() })
  await new Promise<void>(resolve => outside.listen(0, '127.0.0.1', resolve))
  const dir = fs.realpathSync(makeTempDir('acb-pdf-pages-'))
  const output = await new Promise<string>(resolve => {
    const child = spawn(electronPath(), [path.join(clientDir, 'tests/doc-frame-harness/pdf-pages.ts')], {
      cwd: clientDir, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', DOC_TEST_DIR: dir, DOC_TEST_OUTSIDE: `http://127.0.0.1:${(outside.address() as AddressInfo).port}/` },
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    const timer = setTimeout(() => child.kill('SIGKILL'), 170_000)
    child.on('close', () => { clearTimeout(timer); resolve(out.slice(-4000)) })
  })
  outside.close()
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  result = JSON.parse(text) as typeof result
  assert.equal(result.error, undefined)
})

test('every page whole and in order, an empty one too, each a JPEG; two PDFs asked for at once are not mixed', { skip }, () => {
  assert.deepEqual(result.three.map(p => p.middle), ['256,0,0', '256,256,256', '0,0,256'])
  for (const p of result.three) assert.ok(p.jpeg && p.sameSize && p.width >= 900 && p.width <= 1400 && Math.abs(p.ratio - 1.78) < 0.02, JSON.stringify(p))
  assert.deepEqual(result.three.map(p => p.unsure), [false, true, false], 'an empty page is said to look empty')
  assert.equal(result.alike[2].unsure, true, 'a page that leaves the window as the one before did is said to look the same')
  assert.deepEqual(result.beside.map(p => p.middle), ['0,256,0'])
  assert.ok(Math.abs(result.field[0].ratio - 0.71) < 0.02, 'an A4 page is whole')
})

test('a PDF slow to draw is shown drawn or not at all, never as the viewer\'s ground', { skip }, () => {
  assert.ok(result.slow === null || result.slow.every(n => n > 20), JSON.stringify(result.slow))
  assert.ok(result.slowMs < 27_000, String(result.slowMs))
})

test('a broken PDF and one of more than 20 pages give none, never a part; no window stays', { skip }, () => {
  assert.deepEqual([result.broken, result.brokenQuick, result.tooLong, result.windowsLeft], [null, true, null, 0])
})

test('the PDF\'s own program changes nothing shown, nothing it opens is reached, and one that prints as it opens is not opened', { skip }, t => {
  t.diagnostic(JSON.stringify(result.drawings))
  assert.equal(result.prints, null)
  // Two pages not drawn would look alike too: only drawn ones are compared.
  assert.deepEqual(result.compared, [[true], [true], [true]], JSON.stringify(result.drawings))
  assert.deepEqual([result.programChangesNothing, result.goesNowhere, reached], [true, true, []], JSON.stringify(result.drawings))
})
