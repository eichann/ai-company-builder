// Word and Excel files drawn by macOS itself: `qlmanage -p -o` writes what Quick Look shows as markup and pictures, with no
// window. No program of ours reads the documents, and nothing of them leaves the computer.
//
// Its answers are not taken on trust (2026-12-27, macOS 26.5): it draws a sheet only so far and says nothing (`SHEET_SHOWN`,
// so the file itself is asked how far it goes), and on PowerPoint's slides it mixes up the pictures (so they are not
// drawn). document-preview-mac.test.ts asks the real one the same questions: another macOS may answer differently.
import fs from 'fs'
import path from 'path'
import { startHostProcess, stopHostProcess } from '../../host-process'
import type { PreviewedKind, PreviewPart } from '../../../shared/document-preview'
import { letterFacts } from './letter-facts'
import { sheetExtents, textOf, type ReadPart } from './sheet-extent'

/** Runs a program of macOS to its end; `take` gets what it prints. Rejects when it fails or is stopped. */
function run(command: string, args: string[], cwd: string, signal: AbortSignal, take: (piece: Buffer) => void = () => {}): Promise<void> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = startHostProcess({ command, args, cwd, env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }, ownGroup: true })
    const stop = () => { stopHostProcess(child, 'SIGKILL'); reject(signal.reason) }
    signal.addEventListener('abort', stop, { once: true })
    child.stdin.end()
    child.stderr.resume()
    child.stdout.on('data', (piece: Buffer) => { try { take(piece) } catch (error) { stopHostProcess(child, 'SIGKILL'); reject(error) } })
    child.once('error', reject)
    child.once('close', code => {
      signal.removeEventListener('abort', stop)
      if (code === 0) resolve(); else reject(new Error(`ended with ${code}`))
    })
  })
}

/**
 * Calls the same work again when the first call does not end: measured Quick Look runs sometimes never end (8 of 416),
 * while calling the same document again succeeds. The first call is never cut off; once both run, the first success wins
 * and the other is aborted. A failure before the second starts is final.
 */
export function hedged<T>(attempt: (n: number, signal: AbortSignal) => Promise<T>, afterMs: number, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise<T>((resolve, reject) => {
    const controllers: AbortController[] = []
    let started = 0
    let failed = 0
    let done = false
    let timer: ReturnType<typeof setTimeout> | undefined

    function finish(settle: () => void, winner = -1, reason?: unknown) {
      if (done) return
      done = true
      if (timer !== undefined) clearTimeout(timer)
      signal.removeEventListener('abort', stopped)
      controllers.forEach((controller, at) => {
        if (at === winner || controller.signal.aborted) return
        if (reason === undefined) controller.abort(); else controller.abort(reason)
      })
      settle()
    }
    function stopped() { finish(() => reject(signal.reason), -1, signal.reason) }

    const launch = () => {
      const at = started++
      const controller = new AbortController()
      controllers[at] = controller
      let result: Promise<T>
      try { result = Promise.resolve(attempt(at, controller.signal)) } catch (error) { result = Promise.reject(error) }
      result.then(
        value => finish(() => resolve(value), at),
        error => {
          if (done) return
          failed++
          if (started === 1 || failed === started) finish(() => reject(error))
        },
      )
    }

    signal.addEventListener('abort', stopped, { once: true })
    launch()
    if (!done) timer = setTimeout(() => { if (!done) launch() }, afterMs)
  })
}

const PICTURE: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' }
/** What it wrote beside the page, by the names it gives: never a path of the document's. */
const BESIDE = /^Attachment\d+\.[a-z]+$/

/** The page with its styles and pictures written into it. What cannot be (a chart is a PDF) keeps its name, and is not drawn. */
async function whole(dir: string, page: string): Promise<string> {
  const text = await fs.promises.readFile(path.join(dir, page), 'utf-8')
  const kept = new Map<string, string>()
  for (const [, name] of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
    if (!BESIDE.test(name) || kept.has(name)) continue
    const type = PICTURE[path.extname(name).slice(1)]
    if (type) kept.set(name, `data:${type};base64,${await fs.promises.readFile(path.join(dir, name), 'base64')}`)
    else if (name.endsWith('.css')) kept.set(name, (await fs.promises.readFile(path.join(dir, name), 'utf-8')).replace(/</g, ''))
  }
  return text
    .replace(/<link\b[^>]*\bhref="([^"]+)"[^>]*>/g, (_, name: string) => `<style>${kept.get(name) ?? ''}</style>`)
    .replace(/(<img\b[^>]*\bsrc=)"([^"]+)"/g, (all, head: string, name: string) => (kept.has(name) ? `${head}"${kept.get(name)}"` : all))
}

/** A letter's own part, without its pictures. */
const LETTER_MAX = 40 * 1024 * 1024

const letters = (text: string) => text.replace(/&(?:lt|gt|quot|apos|amp|#(\d+)|#x([0-9a-f]+));/gi, (all, dec?: string, hex?: string) =>
  dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16))
    : ({ '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' } as Record<string, string>)[all.toLowerCase()])

class NoDrawing extends Error {}

/** A part of the file itself (it is a zip), piece by piece. A name with a pattern's sign would mean other parts: refused. */
const partOf = (copy: string, cwd: string, signal: AbortSignal, runProgram: typeof run = run): ReadPart => (name, take) => {
  if (!/^[\w./-]+$/.test(name) || name.startsWith('-')) return Promise.reject(new Error('not a plain part name'))
  return runProgram('/usr/bin/unzip', ['-p', copy, name], cwd, signal, take)
}

export const drawWithQuickLook = async (copy: string, kind: PreviewedKind, workDir: string, signal: AbortSignal, runProgram: typeof run = run, hedgeMs = 5_000): Promise<PreviewPart[] | null> => {
  const output = await hedged(async (n, drawSignal) => {
    const one = path.join(workDir, `quick-look-${n}`)
    await fs.promises.mkdir(one, { mode: 0o700 })
    await runProgram('/usr/bin/qlmanage', ['-p', '-o', one, copy], workDir, drawSignal)
    const dir = path.join(one, `${path.basename(copy)}.qlpreview`)
    // It ends well also when it drew nothing: only a page that can be read is an answer.
    const page = await fs.promises.readFile(path.join(dir, 'Preview.html'), 'utf-8').catch(() => null)
    if (page === null) throw new NoDrawing()
    return { dir, page }
  }, hedgeMs, signal).catch(error => {
    if (error instanceof NoDrawing) return null
    throw error
  })
  if (output === null) return null
  const { dir, page } = output
  if (kind !== 'xlsx') {
    // The older .doc is not a zip: nothing is known of it.
    const xml = kind === 'docx' ? await textOf(partOf(copy, workDir, signal, runProgram), 'word/document.xml', LETTER_MAX).catch(() => { signal.throwIfAborted(); return null }) : null
    return [{ html: await whole(dir, 'Preview.html'), letter: xml === null ? null : letterFacts(xml, page, letters) }]
  }

  // One sheet is the page itself; more are pages of their own, under their names.
  const tabs = [...page.matchAll(/<div class="TabHeader">([^<]*)<\/div>\s*<a href="(Attachment\d+\.html)">/g)].map(([, name, file]) => ({ name: letters(name), file }))
  if (tabs.length === 0 && page.includes('TabHeader')) return null
  const extents = await sheetExtents(partOf(copy, workDir, signal, runProgram)).catch(() => { signal.throwIfAborted(); return null })
  const known = (at: number, name?: string) => {
    const sheet = extents?.length === (tabs.length || 1) ? extents[at] : undefined
    return sheet && (name === undefined || letters(sheet.name) === name) ? sheet.extent : null
  }
  if (tabs.length === 0) return [{ html: await whole(dir, 'Preview.html'), extent: known(0) }]
  const parts: PreviewPart[] = []
  for (const [at, tab] of tabs.entries()) parts.push({ name: tab.name, html: await whole(dir, tab.file), extent: known(at, tab.name) })
  return parts
}
