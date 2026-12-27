// Whether a file is inside what its name says, looked at before another app is handed it: a name is only a name, and a
// document with macros called .docx would be opened as one. Only the list of what is in the file (it is a zip) and, for
// Word, Excel and PowerPoint, its own statement of the kinds of its parts are read.
import type fs from 'fs'
import { promisify } from 'util'
import { inflateRaw } from 'zlib'
import type { OwnAppKind } from '../../../shared/own-app-files'
import { openItself } from '../../verified-files'

const END = 0x06054b50
const ENTRY = 0x02014b50
/** The end record with the longest comment it may have. */
const END_MAX = 22 + 0xffff
/** A list longer than this is of no document a person writes. */
const LIST_MAX = 16 * 1024 * 1024
const STATEMENT_MAX = 4 * 1024 * 1024

interface Entry { name: string; method: number; packed: number; at: number }

async function bytes(handle: fs.promises.FileHandle, at: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, at)
  if (bytesRead !== length) throw new Error('cut off')
  return buffer
}

async function entriesOf(handle: fs.promises.FileHandle): Promise<Entry[] | null> {
  const { size } = await handle.stat()
  const length = Math.min(size, END_MAX)
  const tail = await bytes(handle, size - length, length)
  let end = length - 22
  while (end >= 0 && tail.readUInt32LE(end) !== END) end--
  if (end < 0) return null
  const listed = tail.readUInt32LE(end + 12)
  const from = tail.readUInt32LE(end + 16)
  if (listed > LIST_MAX || from + listed > size) return null
  const list = await bytes(handle, from, listed)
  const entries: Entry[] = []
  for (let i = 0; i + 46 <= listed;) {
    if (list.readUInt32LE(i) !== ENTRY) return null
    const name = list.readUInt16LE(i + 28)
    entries.push({ name: list.toString('utf-8', i + 46, i + 46 + name), method: list.readUInt16LE(i + 10), packed: list.readUInt32LE(i + 20), at: list.readUInt32LE(i + 42) })
    i += 46 + name + list.readUInt16LE(i + 30) + list.readUInt16LE(i + 32)
  }
  return entries
}

async function textOf(handle: fs.promises.FileHandle, { method, packed, at }: Entry): Promise<string> {
  if (packed > STATEMENT_MAX) throw new Error('too large')
  const head = await bytes(handle, at, 30)
  const data = await bytes(handle, at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), packed)
  return (method === 0 ? data : await promisify(inflateRaw)(data, { maxOutputLength: STATEMENT_MAX })).toString('utf-8')
}

/** The kind of its main part, as a document without macros states it. */
const PLAIN = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
} as const

/** The regular file `file` (no link) is a document of `kind`, and carries no macros. */
export async function isDocumentOf(file: string, kind: OwnAppKind): Promise<boolean> {
  const handle = await openItself(file)
  try {
    if (!(await handle.stat()).isFile()) return false
    const entries = await entriesOf(handle)
    if (!entries) return false
    if (kind === 'pages' || kind === 'numbers' || kind === 'key') return entries.some(({ name }) => name.startsWith('Index/') || name === 'Index.zip')
    const statements = entries.filter(({ name }) => name.toLowerCase() === '[content_types].xml')
    if (statements.length !== 1) return false
    const kinds = await textOf(handle, statements[0])
    // Macros of either age (a VBA project, an Excel 4.0 macro sheet) are parts of a kind that says so, whatever their names.
    return kinds.includes(`"${PLAIN[kind]}"`) && !/macro|vba/i.test(kinds)
  } finally {
    await handle.close()
  }
}
