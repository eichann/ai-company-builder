/**
 * An HTML document as a PDF (`electron/features/doc-frames/pdf.ts`), without a window: what may be printed
 * and what may be handed over. Guards:
 * - only a document the viewer would open is printed, and its grant ends with the printing (also when it fails);
 * - a PDF lacking something its page wanted (an internet part, a file not found) is never handed over: the
 *   reason is, with hosts only (an address may carry what the page holds).
 * - a page is scrolled on only once the place it is at was drawn, however long that takes: what appears as it comes
 *   into view would be missing from the PDF, with nobody told.
 * The printing itself, in a real Electron: tests/doc-frame-electron.test.ts (「printed to PDF」).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { AllowedRoots } from '../electron/allowed-roots'
import { createDocFrames } from '../electron/features/doc-frames/protocol'
import { createDocPdf, createPagePdf, SETTLE_CODE, type DocPrintOutcome } from '../electron/features/doc-frames/pdf'
import { makeTempDir } from '../../shared/testing/temp-dirs'

const quiet = { warn: () => {} }
const PRINTER = 71
const bytes = new Uint8Array(Buffer.from('%PDF-1.4 x'))
const whole: DocPrintOutcome = { ok: true, bytes, blocked: [], missed: 0, broken: 0, hiddenSlides: 0, text: '' }

function world(outcome: () => DocPrintOutcome) {
  const base = fs.realpathSync(makeTempDir('acb-doc-pdf-'))
  const root = path.join(base, 'company')
  const folder = path.join(root, '営業部', '.personal', '提案書')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, '提案書.html'), '<p>提案</p>')
  fs.writeFileSync(path.join(folder, 'notes.md'), '# x')
  fs.writeFileSync(path.join(base, 'outside.html'), 'x')
  const roots = new AllowedRoots()
  roots.add(root)
  const frames = createDocFrames({ paths: roots, notDownloaded: () => [], log: quiet })
  const printed: Array<{ url: string; served: string }> = []
  const pdf = createDocPdf({
    frames, log: quiet,
    shell: {
      async print(grantFor) {
        const url = grantFor(PRINTER)
        printed.push({ url, served: await (await frames.serve({ url, method: 'GET' })).text() })
        return outcome()
      },
    },
  })
  return { base, folder, frames, printed, pdf, done: () => fs.rmSync(base, { recursive: true, force: true }) }
}

test('a whole document comes back as a PDF named after it, and its grant ended with the printing', async () => {
  const w = world(() => whole)
  try {
    assert.deepEqual(await w.pdf(path.join(w.folder, '提案書.html')), {
      ok: true, name: '提案書.pdf', bytes, parts: { '提案書.html': createHash('sha256').update('<p>提案</p>').digest('hex') }, unfilled: 0,
    })
    assert.equal(w.printed[0].served, '<p>提案</p>')
    assert.equal((await w.frames.serve({ url: w.printed[0].url, method: 'GET' })).status, 404)
  } finally { w.done() }
})

test('the grant ends also when the printing throws', async () => {
  const w = world(() => { throw new Error('gone') })
  try {
    assert.equal((await w.pdf(path.join(w.folder, '提案書.html'))).ok, false)
    assert.equal((await w.frames.serve({ url: w.printed[0].url, method: 'GET' })).status, 404)
  } finally { w.done() }
})

test('what the viewer would not open is not printed', async () => {
  const w = world(() => whole)
  try {
    for (const file of [path.join(w.base, 'outside.html'), path.join(w.folder, 'notes.md'), path.join(w.folder, 'missing.html')]) {
      assert.equal((await w.pdf(file)).ok, false, file)
    }
    assert.deepEqual(w.printed, [])
  } finally { w.done() }
})

test('a PDF lacking a part its page wanted is not handed over; the reason names hosts only', async () => {
  let outcome: DocPrintOutcome = { ...whole, blocked: ['https://img.example/secret-path/a.png?q=secret-in-query', 'https://img.example/b.png'] }
  const w = world(() => outcome)
  const refusal = async () => {
    const answer = await w.pdf(path.join(w.folder, '提案書.html'))
    assert.ok(!answer.ok)
    return answer.message
  }
  try {
    const blocked = await refusal()
    assert.match(blocked, /（img\.example）/)
    assert.doesNotMatch(blocked, /secret/)
    // Refused, but not an internet address (a file of this computer): still not whole.
    outcome = { ...whole, blocked: ['file:///x/logo.png'] }
    assert.match(await refusal(), /読み込めない部品を/)
    outcome = { ...whole, missed: 1 }
    assert.match(await refusal(), /見つからない/)
    outcome = { ...whole, broken: 1 }
    assert.match(await refusal(), /壊れていて/)
    outcome = { ...whole, hiddenSlides: 4 }
    assert.match(await refusal(), /印刷に出ないスライドが 4 枚/)
    outcome = { ok: false, why: 'unsettled' }
    assert.match(await refusal(), /動き続けている/)
  } finally { w.done() }
})

/** The page the settling code runs in, as far as it asks: 5 screens high, each drawn `drawMs` after it is asked for. */
function pageDrawn(drawMs: number) {
  const drawn: number[] = []
  const page = { scrollHeight: 500, clientHeight: 100, top: 0, scrollTo({ top }: { top: number }) { page.top = top } }
  const document = {
    images: [], scrollingElement: page, title: 'x', fonts: { ready: Promise.resolve() }, getAnimations: () => [],
    querySelectorAll: (what: string) => (what === '*' ? [page] : []),
  }
  class MutationObserver { observe() {} disconnect() {} }
  const requestAnimationFrame = (then: () => void) => setTimeout(() => { then(); drawn.push(page.top) }, drawMs)
  return { drawn, settled: vm.runInNewContext(SETTLE_CODE, { document, MutationObserver, requestAnimationFrame, setTimeout, clearTimeout, getComputedStyle: () => ({ overflowY: 'visible' }) }) as Promise<unknown> }
}

test('every place a page is scrolled to is drawn before the next one, also when drawing takes long', async () => {
  const { drawn, settled } = pageDrawn(250)
  await settled
  assert.deepEqual(drawn, [0, 100, 200, 300, 400])
})

test('a page that could not be drawn in time gives no PDF and says to try again: a document, and one filled from a record for a mail', async () => {
  const w = world(() => ({ ok: false, why: 'timeout' }))
  const pagePdf = createPagePdf({ frames: w.frames, log: quiet, tempDir: () => w.base, shell: { print: async () => ({ ok: false, why: 'timeout' }) } })
  try {
    for (const made of [await w.pdf(path.join(w.folder, '提案書.html')), await pagePdf('<p>見積</p>')]) {
      assert.ok(!made.ok && !('bytes' in made))
      assert.match(made.message, /PDF にできませんでした。.*もう一度お試しください。$/)
    }
  } finally { w.done() }
})
