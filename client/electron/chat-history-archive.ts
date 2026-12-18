// The archive of a company's consultations (「しまった棚」, chat-ui-and-history.md "Archive"): where a consultation
// the member put away lives on disk, the append-only index of their summaries and the monthly search text. Only
// the history store (chat-history-store.ts) calls this: it decides when a consultation moves, in one queue per
// company; this file only knows the shapes on disk and how to read, write and repair them.
//
//   <userData>/chat-history/<companyId>/archive/
//     sessions/<id>.json          {"v":1,"gen","archivedAt","session"} — written once, never edited
//     index.jsonl                 append-only: {"v":1,"op":"in","id","gen","archivedAt","summary"} / {"v":1,"op":"out","id","gen"}
//     text/<YYYY-MM>.jsonl        append-only: ["<id>","<gen>","<normalised search text>"] (the month it was put away)
//     displaced/<id>-<ms>.json    an archived copy that differed from the live one (never deleted except by a deletion)
//
// The index and the text are derived: both are rebuilt from the bodies (a missing line is added, a line of another
// generation is never used). The active file `<companyId>.json` is not touched here, so older apps read it as before.
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import type { ChatSession, ChatSessionSummary } from '../shared/chat-history'
import { normalizeSearchText, summarizeSession } from '../shared/chat-history-summary'

export const ARCHIVE_FORMAT = 1
const ID_RE = /^[a-zA-Z0-9_-]{1,200}$/
const MONTH_FILE_RE = /^\d{4}-\d{2}\.jsonl$/
const READ_STEP_BYTES = 4 * 1024 * 1024
/** A copy kept aside: `<id>-<ms>.json` (`displaceSync`). */
const DISPLACED_RE = /^[a-zA-Z0-9_-]{1,200}-\d{1,16}\.json$/

/** One archived consultation as stored: the session as it was, its generation and when it was put away. */
export interface ArchivedBody {
  v: 1
  gen: string
  archivedAt: string
  session: ChatSession
}

/** One consultation in the index (in memory): its summary as when it was put away. */
export interface ArchiveIndexEntry {
  id: string
  gen: string
  archivedAt: string
  summary: ChatSessionSummary
}

/** A new generation: every put-away gets one, so text lines of an earlier put-away of the same id never match. */
export function newGeneration(): string {
  return `${Date.now().toString(36)}-${randomBytes(6).toString('hex')}`
}

/**
 * The words a consultation is found by: title, draft and every message except the app's instructions to the AI
 * (app-instruction.ts), NFKC + lower case. The one rule for the live search and the archive's text lines, so a
 * consultation is found by the same words before and after it is put away.
 */
export function sessionSearchText(session: ChatSession): string {
  return normalizeSearchText([session.title, session.draftInput ?? '', ...session.messages.map(m => m.appInstruction ? '' : m.content)].join('\u0000'))
}

/** Makes a rename in `dir` survive a power cut (best effort: some file systems refuse to open a directory). */
export function fsyncDirectory(dir: string): void {
  let fd: number | null = null
  try { fd = fs.openSync(dir, 'r'); fs.fsyncSync(fd) } catch { /* not supported here */ } finally { if (fd !== null) try { fs.closeSync(fd) } catch { /* ignore */ } }
}

async function fsyncDirectoryAsync(dir: string): Promise<void> {
  let handle: fs.promises.FileHandle | null = null
  try { handle = await fs.promises.open(dir, 'r'); await handle.sync() } catch { /* not supported here */ } finally { await handle?.close().catch(() => {}) }
}

async function writeFlushed(file: string, data: string): Promise<void> {
  const handle = await fs.promises.open(file, 'wx', 0o600)
  try { await handle.writeFile(data); await handle.sync() } finally { await handle.close() }
}

async function replaceFile(file: string, data: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFlushed(temporary, data)
    await fs.promises.rename(temporary, file)
    await fsyncDirectoryAsync(path.dirname(file))
  } finally {
    await fs.promises.rm(temporary, { force: true })
  }
}

/**
 * Appends whole lines. Each append starts with a newline, so a line a killed process left half-written ends there
 * and is skipped when read, and never swallows the lines after it.
 */
async function appendLines(file: string, lines: readonly string[]): Promise<void> {
  if (!lines.length) return
  await fs.promises.mkdir(path.dirname(file), { recursive: true })
  const handle = await fs.promises.open(file, 'a', 0o600)
  try { await handle.writeFile(`\n${lines.join('\n')}\n`); await handle.sync() } finally { await handle.close() }
}

function isNotFound(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

/** The month a text line goes to: when it was put away (UTC), so one month's file only grows while it is that month. */
export function textMonthOf(archivedAt: string): string {
  return /^\d{4}-\d{2}/.test(archivedAt) ? archivedAt.slice(0, 7) : '0000-00'
}

/** A text line as stored (JSON: newlines and tabs kept, Japanese not escaped). */
export function textLine(id: string, gen: string, text: string): string {
  return JSON.stringify([id, gen, text])
}

export function parseTextLine(line: string): [string, string, string] | null {
  try {
    const value = JSON.parse(line) as unknown
    if (Array.isArray(value) && value.length === 3 && value.every(v => typeof v === 'string') && ID_RE.test(value[0])) return value as [string, string, string]
  } catch { /* a half-written line */ }
  return null
}

/** One company's archive on disk. Stateless: the store keeps what is in memory and runs these in its queue. */
export class ArchiveDisk {
  readonly dir: string
  readonly sessionsDir: string
  readonly textDir: string
  readonly displacedDir: string
  readonly indexFile: string

  constructor(historyDir: string, readonly companyId: string, private validate: (session: ChatSession) => void) {
    this.dir = path.join(historyDir, companyId, 'archive')
    this.sessionsDir = path.join(this.dir, 'sessions')
    this.textDir = path.join(this.dir, 'text')
    this.displacedDir = path.join(this.dir, 'displaced')
    this.indexFile = path.join(this.dir, 'index.jsonl')
  }

  bodyFile(id: string): string {
    if (!ID_RE.test(id)) throw new Error('相談の識別子が不正です。')
    return path.join(this.sessionsDir, `${id}.json`)
  }

  /** Step 1 of a put-away (off the main thread): the body as a flushed temporary file of this operation alone. */
  async writeTemporary(body: ArchivedBody, operation: string): Promise<string> {
    await fs.promises.mkdir(this.sessionsDir, { recursive: true })
    const temporary = path.join(this.sessionsDir, `${body.session.id}.${operation}.tmp`)
    try { await writeFlushed(temporary, JSON.stringify(body)) } catch (error) { await fs.promises.rm(temporary, { force: true }); throw error }
    return temporary
  }

  /**
   * Step 2 (synchronous, on the main thread): the temporary file becomes the body. A body already there with another
   * conversation in it is moved to `displaced/` first, never overwritten.
   */
  placeSync(temporary: string, session: ChatSession): void {
    const file = this.bodyFile(session.id)
    const existing = this.readSync(session.id)
    if (existing === 'unreadable' || (existing && !sameStoredSession(existing.session, session))) this.displaceSync(session.id)
    fs.renameSync(temporary, file)
    fsyncDirectory(this.sessionsDir)
  }

  /** Moves the body aside (kept, never deleted except by the consultation's deletion). */
  displaceSync(id: string): void {
    fs.mkdirSync(this.displacedDir, { recursive: true })
    try { fs.renameSync(this.bodyFile(id), path.join(this.displacedDir, `${id}-${Date.now()}.json`)) } catch (error) { if (!isNotFound(error)) throw error }
    fsyncDirectory(this.displacedDir)
    fsyncDirectory(this.sessionsDir)
  }

  /** The body, null when there is none, 'unreadable' when it is there but cannot be read (kept as it is). */
  readSync(id: string): ArchivedBody | null | 'unreadable' {
    const file = this.bodyFile(id)
    // Asked for every id a save does not find live (a new conversation's first save): a miss costs a stat only.
    if (!fs.existsSync(file)) return null
    let raw: string
    try { raw = fs.readFileSync(file, 'utf8') } catch (error) { if (isNotFound(error)) return null; return 'unreadable' }
    return this.parseBody(id, raw)
  }

  async read(id: string): Promise<ArchivedBody | null | 'unreadable'> {
    let raw: string
    try { raw = await fs.promises.readFile(this.bodyFile(id), 'utf8') } catch (error) { if (isNotFound(error)) return null; return 'unreadable' }
    return this.parseBody(id, raw)
  }

  private parseBody(id: string, raw: string): ArchivedBody | 'unreadable' {
    try {
      const body = JSON.parse(raw) as ArchivedBody
      if (body?.v !== ARCHIVE_FORMAT || typeof body.gen !== 'string' || typeof body.archivedAt !== 'string' || body.session?.id !== id) return 'unreadable'
      this.validate(body.session)
      return body
    } catch { return 'unreadable' }
  }

  async removeBody(id: string): Promise<void> {
    await fs.promises.rm(this.bodyFile(id), { force: true })
    await fsyncDirectoryAsync(this.sessionsDir)
  }

  /** Ids with a body, and the temporary files a killed operation left. */
  async listSessions(): Promise<{ ids: string[]; temporaries: string[] }> {
    let names: string[]
    try { names = await fs.promises.readdir(this.sessionsDir) } catch (error) { if (isNotFound(error)) return { ids: [], temporaries: [] }; throw error }
    const ids: string[] = []
    const temporaries: string[] = []
    for (const name of names) {
      if (name.endsWith('.tmp')) temporaries.push(path.join(this.sessionsDir, name))
      else if (name.endsWith('.json') && ID_RE.test(name.slice(0, -5))) ids.push(name.slice(0, -5))
    }
    return { ids, temporaries }
  }

  async appendIndex(lines: readonly object[]): Promise<void> {
    await appendLines(this.indexFile, lines.map(line => JSON.stringify(line)))
  }

  /** The index as stored, applied in order (in → present, out of that generation → gone); `damaged`: a line was unreadable. */
  async readIndex(): Promise<{ entries: Map<string, ArchiveIndexEntry>; lines: number; outs: number; damaged: boolean }> {
    let raw = ''
    try { raw = await fs.promises.readFile(this.indexFile, 'utf8') } catch (error) { if (!isNotFound(error)) throw error }
    const entries = new Map<string, ArchiveIndexEntry>()
    let lines = 0
    let outs = 0
    let damaged = false
    for (const line of raw.split('\n')) {
      if (!line) continue
      lines++
      let value: { v?: number; op?: string; id?: string; gen?: string; archivedAt?: string; summary?: ChatSessionSummary }
      try { value = JSON.parse(line) } catch { damaged = true; continue }
      if (value?.v !== ARCHIVE_FORMAT || typeof value.id !== 'string' || !ID_RE.test(value.id) || typeof value.gen !== 'string') { damaged = true; continue }
      if (value.op === 'in' && typeof value.archivedAt === 'string' && value.summary && typeof value.summary === 'object' && value.summary.id === value.id) {
        entries.set(value.id, { id: value.id, gen: value.gen, archivedAt: value.archivedAt, summary: value.summary })
      } else if (value.op === 'out') {
        outs++
        if (entries.get(value.id)?.gen === value.gen) entries.delete(value.id)
      } else damaged = true
    }
    return { entries, lines, outs, damaged }
  }

  /** The index written anew from `entries` (compaction, repair, and a deletion's sanitising). */
  async rewriteIndex(entries: Iterable<ArchiveIndexEntry>): Promise<void> {
    const lines = [...entries].map(e => JSON.stringify(indexInLine(e)))
    await replaceFile(this.indexFile, lines.length ? `${lines.join('\n')}\n` : '')
  }

  async appendText(entries: ReadonlyArray<{ id: string; gen: string; archivedAt: string; text: string }>): Promise<string[]> {
    const byMonth = new Map<string, string[]>()
    for (const e of entries) {
      const month = textMonthOf(e.archivedAt)
      byMonth.set(month, [...(byMonth.get(month) ?? []), textLine(e.id, e.gen, e.text)])
    }
    for (const [month, lines] of byMonth) await appendLines(this.textFile(month), lines)
    return [...byMonth.keys()].map(month => `${month}.jsonl`)
  }

  textFile(month: string): string {
    return path.join(this.textDir, `${month}.jsonl`)
  }

  /** The month files, newest first. */
  async textFiles(): Promise<string[]> {
    let names: string[]
    try { names = await fs.promises.readdir(this.textDir) } catch (error) { if (isNotFound(error)) return []; throw error }
    return names.filter(name => MONTH_FILE_RE.test(name)).sort().reverse()
  }

  async readText(name: string): Promise<string> {
    return (await this.readTextBytes(name)).toString('utf8')
  }

  /**
   * A month file as bytes (the search looks in them without decoding), read in 4 MB steps into one buffer: no step
   * holds the main thread (a whole-file read joins its pieces at the end, ~90 ms for 60 MB).
   */
  async readTextBytes(name: string): Promise<Buffer> {
    let handle: fs.promises.FileHandle
    try { handle = await fs.promises.open(path.join(this.textDir, name), 'r') } catch (error) { if (isNotFound(error)) return Buffer.alloc(0); throw error }
    try {
      const { size } = await handle.stat()
      const bytes = Buffer.allocUnsafe(size)
      let filled = 0
      while (filled < size) {
        const { bytesRead } = await handle.read(bytes, filled, Math.min(READ_STEP_BYTES, size - filled), filled)
        if (bytesRead === 0) break
        filled += bytesRead
      }
      return filled === size ? bytes : bytes.subarray(0, filled)
    } finally { await handle.close() }
  }

  /**
   * Every trace of these consultations in the archive: their bodies, displaced copies and every text line of any
   * generation (the index is the caller's: it rewrites it without them). Safe to run again after a crash.
   */
  async purge(ids: ReadonlySet<string>): Promise<void> {
    if (!ids.size) return
    for (const id of ids) await fs.promises.rm(this.bodyFile(id), { force: true })
    // A put-away's temporary body a crash left (`<id>.<operation>.tmp`) holds the words too.
    try {
      for (const name of await fs.promises.readdir(this.sessionsDir)) {
        const id = /^([a-zA-Z0-9_-]{1,200})\.[^.]+\.tmp$/.exec(name)?.[1]
        if (id && ids.has(id)) await fs.promises.rm(path.join(this.sessionsDir, name), { force: true })
      }
    } catch (error) { if (!isNotFound(error)) throw error }
    await fsyncDirectoryAsync(this.sessionsDir)
    let displaced: string[] = []
    try { displaced = await fs.promises.readdir(this.displacedDir) } catch (error) { if (!isNotFound(error)) throw error }
    for (const name of displaced) {
      const id = /^(.+)-\d+\.json$/.exec(name)?.[1]
      if (id && ids.has(id)) await fs.promises.rm(path.join(this.displacedDir, name), { force: true })
    }
    for (const name of await this.textFiles()) {
      const raw = await this.readText(name)
      const lines = raw.split('\n')
      const kept = lines.filter(line => {
        if (!line) return false
        const id = textLineId(line)
        return !(id !== null && ids.has(id))
      })
      // A line that cannot be read is dropped as well (it could be a deleted one's, cut short).
      const keptReadable = kept.filter(line => parseTextLine(line) !== null)
      if (keptReadable.length !== lines.filter(Boolean).length) await replaceFile(path.join(this.textDir, name), keptReadable.length ? `${keptReadable.join('\n')}\n` : '')
    }
  }

  /** Whether any index line (of any generation, `in` or `out`) names one of these ids. */
  async indexMentions(ids: ReadonlySet<string>): Promise<boolean> {
    let raw = ''
    try { raw = await fs.promises.readFile(this.indexFile, 'utf8') } catch (error) { if (!isNotFound(error)) throw error }
    // One pass over the index (the check after startup asks for every tombstone at once).
    for (const match of raw.matchAll(/"id":"([a-zA-Z0-9_-]{1,200})"/g)) if (ids.has(match[1])) return true
    return false
  }

  /** The copies kept aside (`displaced/<id>-<ms>`, without `.json`), oldest name first. */
  async displacedKeys(): Promise<string[]> {
    let names: string[]
    try { names = await fs.promises.readdir(this.displacedDir) } catch (error) { if (isNotFound(error)) return []; throw error }
    return names.filter(name => DISPLACED_RE.test(name)).map(name => name.slice(0, -5)).sort()
  }

  /** A copy kept aside, null when it is gone, 'unreadable' when it cannot be read (left as it is). */
  async readDisplaced(key: string): Promise<ArchivedBody | null | 'unreadable'> {
    const name = `${key}.json`
    if (!DISPLACED_RE.test(name)) throw new Error('前の版の指定が不正です。')
    let raw: string
    try { raw = await fs.promises.readFile(path.join(this.displacedDir, name), 'utf8') } catch (error) { if (isNotFound(error)) return null; return 'unreadable' }
    return this.parseBody(/^(.+)-\d+$/.exec(key)![1], raw)
  }

  async removeDisplaced(key: string): Promise<void> {
    const name = `${key}.json`
    if (!DISPLACED_RE.test(name)) throw new Error('前の版の指定が不正です。')
    await fs.promises.rm(path.join(this.displacedDir, name), { force: true })
    await fsyncDirectoryAsync(this.displacedDir)
  }

  async removeTemporaries(paths: readonly string[]): Promise<void> {
    for (const file of paths) await fs.promises.rm(file, { force: true })
  }
}

/** The id at the start of a text line without parsing it (`["<id>",…`); null when the line does not start so. */
export function textLineId(line: string): string | null {
  if (!line.startsWith('["')) return null
  const end = line.indexOf('"', 2)
  return end > 2 ? line.slice(2, end) : null
}

export function indexInLine(entry: ArchiveIndexEntry): object {
  return { v: ARCHIVE_FORMAT, op: 'in', id: entry.id, gen: entry.gen, archivedAt: entry.archivedAt, summary: entry.summary }
}

export function indexOutLine(id: string, gen: string): object {
  return { v: ARCHIVE_FORMAT, op: 'out', id, gen }
}

export function indexEntryOf(body: ArchivedBody): ArchiveIndexEntry {
  return { id: body.session.id, gen: body.gen, archivedAt: body.archivedAt, summary: summarizeSession(body.session) }
}

/**
 * What a consultation itself says keeps it in the live list, whoever asks to put it away: pinned, or words not sent yet
 * (a draft). The store checks it at the move; main's decision (`auto-archive.ts`) starts from it.
 */
export function keepsItselfLive(session: Pick<ChatSession, 'pinned' | 'draftInput'>): boolean {
  return !!session.pinned || !!session.draftInput?.trim()
}

const IGNORED_FOR_SAMENESS = new Set(['revision', 'updatedAt'])

/**
 * The same stored conversation, whatever the revision and time: every other field compared by value (key order and
 * undefined fields aside). Used to tell a save that changes nothing (an archived consultation only looked at) from one
 * that changes it, and an archived copy that may be dropped from one that must be kept.
 */
export function sameStoredSession(a: ChatSession, b: ChatSession): boolean {
  return sameValue(withoutIgnored(a), withoutIgnored(b))
}

function withoutIgnored(session: ChatSession): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(session)) if (!IGNORED_FOR_SAMENESS.has(key) && value !== undefined) out[key] = value
  return out
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const other = b as unknown[]
    return a.length === other.length && a.every((v, i) => sameValue(v, other[i]))
  }
  const keysA = Object.keys(a as object).filter(k => (a as Record<string, unknown>)[k] !== undefined)
  const keysB = Object.keys(b as object).filter(k => (b as Record<string, unknown>)[k] !== undefined)
  if (keysA.length !== keysB.length) return false
  return keysA.every(k => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/** `<id>\u0000<gen>` of a text line without parsing its text; null when the line does not start as one. */
export function textLineIdGen(line: string): string | null {
  const m = /^\["([a-zA-Z0-9_-]{1,200})","([^"\\]*)",/.exec(line)
  return m ? `${m[1]}\u0000${m[2]}` : null
}

/** Size of the piece of a month file searched in one go (cut at a line end): a long file never blocks in one call. */
const SCAN_PIECE_BYTES = 1024 * 1024
const NEWLINE = 0x0a
const BACKSLASH = 0x5c
/** Where a line's search text starts: after `["<id>","<gen>","` (ids and generations hold no quote). */
const TEXT_FIELD_RE = /^\["([a-zA-Z0-9_-]{1,200})","([^"\\]*)","/

/**
 * Finds the text lines of `content` (a month file, as bytes: nothing is decoded to search) whose search text contains
 * `needle` (already normalised): the needle is looked for as JSON writes it (UTF-8), so a line that does not hold it
 * is never parsed. A hit counts when it lies in the text field and starts on a whole character of the JSON text (not
 * inside an escape such as `\n` or `\u0000`, where the needle `n` or `00` could appear); a hit with a backslash just
 * before it is checked on the parsed line instead. `slice.due()` is asked between pieces; `slice.pause()` gives the
 * main thread back and answers false when the search was called off. Answers false when called off before the end.
 */
export async function scanText(content: Buffer, needle: string, onMatch: (id: string, gen: string) => void,
  slice: { due: () => boolean; pause: () => Promise<boolean> }): Promise<boolean> {
  const escaped = Buffer.from(JSON.stringify(needle).slice(1, -1), 'utf8')
  let start = 0
  while (start < content.length) {
    let end = Math.min(content.length, start + SCAN_PIECE_BYTES)
    if (end < content.length) {
      const newline = content.indexOf(NEWLINE, end)
      end = newline < 0 ? content.length : newline + 1
    }
    const piece = content.subarray(start, end)
    let at = piece.indexOf(escaped)
    while (at >= 0) {
      const lineStart = piece.lastIndexOf(NEWLINE, at) + 1
      const newline = piece.indexOf(NEWLINE, at)
      const lineEnd = newline < 0 ? piece.length : newline
      const head = TEXT_FIELD_RE.exec(piece.toString('latin1', lineStart, Math.min(lineEnd, lineStart + 420)))
      if (head) {
        const textStart = lineStart + head[0].length
        // The first hit inside the text field of this line.
        // The text field ends before the line's closing `"]`: a hit reaching into them is no hit (the needle `]`).
        const textEnd = lineEnd - 2
        const hit = at >= textStart ? at : piece.subarray(0, lineEnd).indexOf(escaped, textStart)
        if (hit < 0 || hit + escaped.length > textEnd) { /* not in the words */ }
        else if (!nearEscape(piece, hit, textStart)) onMatch(head[1], head[2])
        else {
          const line = parseTextLine(piece.toString('utf8', lineStart, lineEnd))
          if (line && line[2].includes(needle)) onMatch(line[0], line[1])
        }
      }
      at = newline < 0 ? -1 : piece.indexOf(escaped, lineEnd + 1)
    }
    start = end
    if (slice.due() && !(await slice.pause())) return false
  }
  return true
}

/** A backslash among the bytes just before `at` (within an escape's length): the hit may start inside an escape. */
function nearEscape(piece: Buffer, at: number, textStart: number): boolean {
  for (let i = Math.max(textStart, at - 5); i < at; i++) if (piece[i] === BACKSLASH) return true
  return false
}
