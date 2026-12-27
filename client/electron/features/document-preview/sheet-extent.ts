// How far each sheet of an .xlsx goes, read from the file itself: what draws it stops partway without a word, and shows a
// formula saved without its result as an empty cell. Read as text piece by piece, no sheet held whole; null for a sheet
// whose cells are not written the way read here (then nobody says it is all there). Pure.
import type { SheetExtent } from '../../../shared/document-preview'

/** Hands over one part of the file, from its beginning. */
export type ReadPart = (name: string, take: (piece: Buffer) => void) => Promise<void>

/** A list of the sheets is never larger than this. */
const LIST_MAX = 4 * 1024 * 1024
/** One cell's text. */
const CELL_MAX = 4 * 1024 * 1024

/** A part as one text. */
export async function textOf(read: ReadPart, name: string, max = LIST_MAX): Promise<string> {
  const pieces: Buffer[] = []
  let size = 0
  await read(name, piece => {
    size += piece.length
    if (size > max) throw new Error('too large')
    pieces.push(piece)
  })
  return Buffer.concat(pieces).toString('utf-8')
}

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]

/** The sheets that are shown, in their order; `name` as the file writes it. */
export async function sheetExtents(read: ReadPart): Promise<Array<{ name: string; extent: SheetExtent | null }>> {
  const targets = new Map((await textOf(read, 'xl/_rels/workbook.xml.rels')).match(/<Relationship\s[^>]*>/g)?.map(tag => [attribute(tag, 'Id'), attribute(tag, 'Target')]))
  const sheets = (await textOf(read, 'xl/workbook.xml')).match(/<sheet\s[^>]*>/g) ?? []
  const found: Array<{ name: string; extent: SheetExtent | null }> = []
  for (const tag of sheets) {
    if (/\sstate="(hidden|veryHidden)"/.test(tag)) continue
    const target = targets.get(attribute(tag, 'r:id'))
    const part = target && (target.startsWith('/') ? target.slice(1) : `xl/${target}`)
    found.push({ name: attribute(tag, 'name') ?? '', extent: part ? await extentOf(read, part) : null })
  }
  return found
}

const columnOf = (word: string) => [...word].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0)

async function extentOf(read: ReadPart, part: string): Promise<SheetExtent | null> {
  const extent: SheetExtent = { lastRow: 0, lastColumn: 0, blankResults: false }
  let rest = ''
  let known = true
  let ended = false
  await read(part, piece => {
    // What is looked at is ASCII; a letter of another kind cut in two changes nothing.
    const text = rest + piece.toString('latin1')
    let from = 0
    for (let end = text.indexOf('</c>'); end >= 0; end = text.indexOf('</c>', from)) {
      const start = text.lastIndexOf('<c ', end)
      const cell = start >= from ? text.slice(start, end) : ''
      from = end + 4
      const at = /^<c\s[^>]*?\br="([A-Z]{1,3})(\d{1,7})"/.exec(cell)
      if (!at) { known = false; continue }
      const value = /<(?:v|is)[\s>/]/.test(cell)
      const formula = /<f[\s>/]/.test(cell)
      if (!value && !formula) continue
      extent.lastRow = Math.max(extent.lastRow, Number(at[2]))
      extent.lastColumn = Math.max(extent.lastColumn, columnOf(at[1]))
      // An empty result is a result only of a formula that gives text; a number's empty `<v>` is one never worked out.
      const result = value && (/^<c\s[^>]*\bt="str"/.test(cell) || !/<v(?:\s[^>]*)?(?:\/>|>\s*<\/v>)/.test(cell))
      if (formula && !result) extent.blankResults = true
    }
    rest = text.slice(from)
    // Styled cells with nothing in them may run on for long: only what could begin a cell is kept.
    if (rest.length > CELL_MAX) rest = rest.slice(rest.lastIndexOf('<c '))
    if (rest.length > CELL_MAX) throw new Error('too large')
    if (text.includes('</sheetData>') || text.includes('<sheetData/>')) ended = true
  })
  return known && ended ? extent : null
}
