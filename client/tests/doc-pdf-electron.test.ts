/**
 * An HTML document printed to PDF by a real Electron (`electron/doc-view.ts` `print`): what only a browser
 * engine can show. A4 unless the page's own `@page` says otherwise, page breaks kept, what a script adds
 * after the load included, a part that was refused or not found told, a page that never rests or spins
 * stopped, never another page than the one asked for, no window left behind. Runs where a window can be
 * made: macOS (.github/scripts/client-tests.mjs), or Linux with a display.
 */
import test, { before } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeTempDir, stopWithTempDirs } from '../../shared/testing/temp-dirs'

const clientDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const canRun = process.platform === 'darwin' || (process.platform === 'linux' && !!process.env.DISPLAY)
const skip = canRun ? false : 'needs a window (macOS, or Linux with a display)'

interface Printed { ok: boolean; why?: string; pdf?: string; blocked?: string[]; missed?: number }
let result: Record<string, Printed> & { together: Printed[]; windowsLeft: number }

/** The size of each page in points, rounded (Chromium writes its page objects as plain text). */
const sizesOf = (printed: Printed) => {
  assert.ok(printed.pdf?.startsWith('%PDF-'), JSON.stringify({ ...printed, pdf: undefined }))
  return [...printed.pdf.matchAll(/\/MediaBox\s*\[([^\]]+)\]/g)].map(m => m[1].trim().split(/\s+/).slice(2).map(n => Math.round(Number(n))).join('x'))
}

before(async () => {
  if (!canRun) return
  const dir = fs.realpathSync(makeTempDir('acb-doc-pdf-electron-'))
  const electron = createRequire(import.meta.url)('electron') as string
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(electron, [path.join(clientDir, 'tests/doc-pdf-harness/main.ts')], {
      cwd: clientDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '', NODE_OPTIONS: '--import tsx', DOC_TEST_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    stopWithTempDirs(child)
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { out += chunk })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 120_000)
    child.on('close', () => {
      clearTimeout(timer)
      if (timedOut) reject(new Error(`the Electron harness did not finish:\n${out.slice(-4000)}`))
      else resolve(out.slice(-4000))
    })
  })
  const file = path.join(dir, 'result.json')
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
  fs.rmSync(dir, { recursive: true, force: true })
  assert.ok(text !== null, `no result from the Electron harness:\n${output}`)
  const read = JSON.parse(text) as typeof result & { error?: string }
  assert.equal(read.error, undefined)
  result = read
})

test('A4 by default, the page\'s own @page when it has one, its page breaks kept', { skip }, () => {
  assert.deepEqual(sizesOf(result['a4.html']), ['595x842', '595x842'])
  assert.deepEqual(sizesOf(result['slide.html']), ['960x540', '960x540'])
  assert.deepEqual([result['a4.html'].blocked, result['a4.html'].missed], [[], 0])
})

test('what the page\'s script adds after the load is in it', { skip }, () => {
  assert.equal(sizesOf(result['late.html']).length, 3)
})

test('an internet picture and a picture not found are told, one further down waiting to be scrolled to included', { skip }, () => {
  assert.equal(result['web-image.html'].blocked?.length, 1)
  assert.equal(result['missing-image.html'].missed, 1)
  assert.equal(result['missing-lazy.html'].missed, 1)
})

test('a page that never rests, or spins, gives no PDF', { skip }, () => {
  assert.deepEqual(result['moving.html'], { ok: false, why: 'unsettled' })
  assert.deepEqual(result['spinning.html'], { ok: false, why: 'timeout' })
})

test('a page going to another page of its folder is not printed as that page', { skip }, () => {
  const printed = result['goes-away.html']
  if (printed.ok) assert.equal(sizesOf(printed).length, 1)
})

test('two at once each get their own answer, and no window is left', { skip }, () => {
  assert.equal(result.together[0].missed, 1)
  assert.equal(result.together[1].missed, 0)
  assert.equal(result.windowsLeft, 0)
})
