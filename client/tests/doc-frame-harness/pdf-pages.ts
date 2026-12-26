// The Electron side of tests/pdf-pages-electron.test.ts: the real drawing of a PDF's pages (`createPdfPagesShell`, doc-view.ts).
// Writes what came out to `<DOC_TEST_DIR>/result.json` (whole, then renamed). Started with `NODE_OPTIONS=--import tsx`.
import { app, BrowserWindow, nativeImage } from 'electron'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createPdfPagesShell } from '../../electron/doc-view'
import type { PdfPagePicture } from '../../electron/features/doc-frames/pdf-pages'

const dir = process.env.DOC_TEST_DIR!
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.setPath('userData', path.join(dir, 'userData'))
app.on('window-all-closed', () => { /* the next PDF opens its own */ })

const write = (value: unknown) => {
  const file = path.join(dir, 'result.json')
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(value))
  fs.renameSync(`${file}.tmp`, file)
}
setTimeout(() => { write({ error: 'the harness timed out' }); app.exit(1) }, 150_000)

/** A PDF of these objects (the first is its catalog). */
function pdfOf(objects: string[]): Uint8Array {
  let text = '%PDF-1.7\n'
  const at = objects.map((o, i) => { const from = text.length; text += `${i + 1} 0 obj\n${o}\nendobj\n`; return from })
  const xref = text.length
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`
  return new TextEncoder().encode(`${text}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`)
}
/** One page with a field the PDF's own program would rewrite as it opens (`open`: what it does as it opens). */
const withField = (open: string) => pdfOf([
  `<</Type/Catalog/Pages 2 0 R${open}/AcroForm<</Fields[4 0 R]/DR<</Font<</F 5 0 R>>>>/DA(/F 20 Tf 0 g)>>>>`,
  '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Annots[4 0 R]>>',
  '<</Type/Annot/Subtype/Widget/FT/Tx/T(t)/V(1,200,000)/DA(/F 20 Tf 0 g)/Rect[50 500 400 540]/P 3 0 R/F 4>>', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
])

/** Pages slow to draw: big see-through shapes of many corners, one on another, over white (`pages` pages alike but for their colour). */
function heavy(pages: number): Uint8Array {
  let seed = 7
  const at = (max: number) => { seed = (seed * 16807) % 2147483647; return seed % max }
  const shapes = Array.from({ length: 300 }, () => `${at(100) / 100} ${at(100) / 100} ${at(100) / 100} rg ${at(595)} ${at(842)} m ${Array.from({ length: 300 }, () => `${at(595)} ${at(842)} l`).join(' ')} f*`).join('\n')
  const kids = Array.from({ length: pages }, (_, i) => 5 + i * 2)
  return pdfOf([
    '<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${kids.map(k => `${k} 0 R`).join(' ')}]/Count ${pages}>>`, '<</Type/ExtGState/ca 0.3/BM/Luminosity>>', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    ...kids.flatMap((k, i) => {
      const text = `1 1 1 rg 0 0 595 842 re f /G gs ${shapes} BT /F 40 Tf 50 700 Td (Page ${i + 1}) Tj ET`
      return [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents ${k + 1} 0 R/Resources<</ExtGState<</G 3 0 R>>/Font<</F 4 0 R>>>>>>`, `<</Length ${text.length}>>stream\n${text}\nendstream`]
    }),
  ])
}

async function printed(html: string) {
  const win = new BrowserWindow({ show: false })
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  const bytes = new Uint8Array(await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true }))
  win.destroy()
  return bytes
}
const slides = (colours: string[]) => printed(`<style>@page { size: 1280px 720px; margin: 0 } body { margin: 0 } section { height: 720px; break-inside: avoid }</style>${colours.map(c => `<section style="background: ${c}; padding: 200px; box-sizing: border-box">${c === '#ffffff' ? '' : '<a href="https://example.com/" style="font-size: 60px; color: black">x</a>'}</section>`).join('')}`)

/** How many colours each page's picture holds along its middle row: one, for a page not drawn. */
const colours = (pages: PdfPagePicture[] | null) => pages?.map(p => {
  const image = nativeImage.createFromDataURL(p.src)
  const { width, height } = image.getSize()
  const row = image.crop({ x: 40, y: Math.floor(height / 2), width: width - 80, height: 1 }).toBitmap()
  return new Set(Array.from({ length: row.length / 4 }, (_, i) => row.readUInt32LE(i * 4))).size
}) ?? null

/** Each picture's size and the colour in its middle (r,g,b to the nearest 128: a screen shifts them a little). */
const read = (pages: PdfPagePicture[] | null) => pages?.map(p => {
  const image = nativeImage.createFromDataURL(p.src)
  const { width, height } = image.getSize()
  const [b, g, r] = image.crop({ x: Math.floor(width / 2), y: Math.floor(height / 2), width: 1, height: 1 }).toBitmap()
  return { unsure: p.unsure === true, jpeg: p.src.startsWith('data:image/jpeg;base64,'), sameSize: width === p.width && height === p.height, width, ratio: Math.round((width / height) * 100) / 100, middle: [r, g, b].map(v => Math.round(v / 128) * 128).join(',') }
}) ?? null

app.whenReady().then(async () => {
  const pagesOf = createPdfPagesShell({ log: { warn: () => {} } })
  const outside = process.env.DOC_TEST_OUTSIDE!
  /** Each drawing of the PDFs compared with one another: null, or whether it may not be done and what it came to. */
  const drawings: string[] = []
  // A page the drawing itself says may not be done (`unsure`: still one colour, a slow machine's first PDF) is no page to
  // compare: drawn again, three times at most.
  const drawn = async (name: string, bytes: Uint8Array) => {
    for (let i = 1; ; i++) {
      const at = Date.now()
      const pages = await pagesOf(bytes)
      drawings.push(`${name} ${i}, ${Date.now() - at} ms: ${pages?.map(p => `${p.unsure ? 'unsure' : 'drawn'} ${p.width}x${p.height} ${p.src.length} ${createHash('sha256').update(p.src).digest('hex').slice(0, 8)}`).join('; ') ?? 'none'}`)
      if (!pages?.some(p => p.unsure) || i === 3) return pages
    }
  }
  const plain = await drawn('plain', withField(''))
  const program = await drawn('program', withField(`/OpenAction<</S/JavaScript/JS(this.getField\\('t'\\).value='9'; app.alert\\('x'\\); this.submitForm\\('${outside}js'\\);)>>`))
  const three = await slides(['#ff0000', '#ffffff', '#0000ff'])
  const [first, second] = await Promise.all([pagesOf(three), pagesOf(await slides(['#00ff00']))])
  const from = Date.now()
  const broken = await pagesOf(new TextEncoder().encode('%PDF-1.7\nnot a pdf at all'))
  const brokenMs = Date.now() - from
  // It would put the print window on the screen: never opened, so no page (a window left on the screen holds this harness).
  const prints = await pagesOf(withField('/OpenAction<</S/Named/N/Print>>'))
  const goes = await drawn('goes', withField(`/OpenAction<</S/URI/URI(${outside}uri)>>`))
  const slowFrom = Date.now()
  const slow = colours(await pagesOf(heavy(2)))
  write({
    slow, slowMs: Date.now() - slowFrom,
    prints,
    alike: read(await pagesOf(await slides(Array.from({ length: 6 }, () => '#ff0000')))),
    three: read(first), beside: read(second), broken, brokenQuick: brokenMs < 10_000,
    tooLong: await pagesOf(await slides(Array.from({ length: 21 }, () => '#ffffff'))),
    field: read(plain), programChangesNothing: plain !== null && program !== null && plain[0].src === program[0].src,
    goesNowhere: goes !== null && plain !== null && goes[0].src === plain[0].src,
    drawings, compared: [plain, program, goes].map(pages => pages?.map(p => p.unsure !== true) ?? null),
    windowsLeft: BrowserWindow.getAllWindows().length,
  })
  app.exit(0)
}).catch(error => { write({ error: error instanceof Error ? error.stack : String(error) }); app.exit(1) })
