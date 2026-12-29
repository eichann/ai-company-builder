// The sample program: PDFs and JPEG images joined, in order, into one PDF. Built with esbuild into one file that only
// sets `main` (the app's QuickJS has no import, timer, file or network).
//
// Two kinds of broken input pdf-lib would take for good are refused here: a garbled PDF (throwOnInvalidObject) and a
// JPEG cut off part way (no end marker).
import { PDFDocument } from 'pdf-lib'

// No timer in QuickJS: the library must never pause for one.
const LOAD = { parseSpeed: Infinity, updateMetadata: false, throwOnInvalidObject: true }

const isJpeg = b => b[0] === 0xff && b[1] === 0xd8
function jpegEnds(b) {
  // Some writers pad with zeros after the end marker.
  let end = b.length
  while (end > 2 && b[end - 1] === 0) end--
  return b[end - 2] === 0xff && b[end - 1] === 0xd9
}

globalThis.main = async function main(input) {
  if (!input.files || input.files.length === 0) throw new Error('まとめるファイルがありません')
  const out = await PDFDocument.create()
  let pages = 0
  for (const [i, file] of input.files.entries()) {
    const bytes = new Uint8Array(file.data)
    const at = `${i + 1} 番目の「${file.name}」`
    if (isJpeg(bytes)) {
      if (!jpegEnds(bytes)) throw new Error(`${at}は途中で切れています`)
      const image = await out.embedJpg(bytes)
      out.addPage([image.width, image.height]).drawImage(image, { x: 0, y: 0, width: image.width, height: image.height })
      pages += 1
    } else {
      let source
      try { source = await PDFDocument.load(bytes, LOAD) } catch { throw new Error(`${at}は PDF か JPEG として読めません`) }
      for (const page of await out.copyPages(source, source.getPageIndices())) { out.addPage(page); pages += 1 }
    }
  }
  if (out.getPageCount() !== pages || pages === 0) throw new Error('ページがそろいませんでした')
  return { files: [{ name: 'まとめ.pdf', data: await out.save({ objectsPerTick: Infinity }) }], note: `${input.files.length} 個、${pages} ページ` }
}
