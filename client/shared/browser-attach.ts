/**
 * Files the person sends with a write (design 「ブラウザの添付」 12-23, Codex's 8 points and the window's findings): the
 * app's half that has no Node, Electron or window in it.
 *
 * Chromium hands a held write's file part over without its bytes (`postDataEntries`: an element with no `bytes`, right
 * after the text that ends with the part's head) and lets the page name the field and the file as it likes. So a file is
 * never "matched" by its name or size: the app **builds the part itself** from the copy it read of the file the person
 * sees on the card, and only where the page left a file element right after the head of a field its target declares
 * (`files`). The page itself only ever held a file of zeros of the same name and size (`attach-files.ts`), so nothing of
 * the real content can leave before the person's press.
 *
 * - `assembleHeldParts` — the bytes to send (each file element filled from the approved copy, its head rewritten with the
 *   app's own name and type), the text the core reads the write's fields from (the file parts left out), and which file
 *   went into which field (the permit's `files`, the card's rows). Anything else refuses the write.
 * - `attachCardItem` — the card's row for one file: its heading, then the name, size, folder and when it last changed.
 */

import { ATTACH_LIMITS } from '../../shared/core/attach-limits'
import { keptOriginFacts, type KeptOrigin, type KeptView } from './browser-kept'

/** Limits: one file, files put into the page in one run, a body that carries files (the core's: the server refuses the same). */
export const BROWSER_ATTACH_LIMITS = ATTACH_LIMITS

/**
 * A file the person sends, as main read it once (its copy: never read again for this run): from the company folder, or a
 * file they picked in a connected service (`from`).
 */
export interface AttachedFile {
  /** The name the site gets (the file's own name; never a path). */
  name: string
  /** The content type the app gives it (from the name's extension; the page's guess is never used). */
  type: string
  bytes: Uint8Array
  /** sha256 of `bytes`, lower-case hex. */
  sha256: string
  /** The folder it is in, as a company path ('' = the company folder itself): the card shows it. */
  folder: string
  /** When it last changed (ISO), as read with the copy; '' when the service did not say. */
  modified: string
  /** ISO: when the system last saw the file change in any way (a program cannot set it back); a file of the company folder only. */
  changed?: string
  /**
   * A file picked in a connected service: the service's display name the card says it came from (as the server named it;
   * `folder` is then ''). Absent: a file of the company folder.
   */
  from?: string
  /** A file the app keeps: where it came from, and what the send's card shows of it (never absent for one; `unseen` says nothing of it can be). */
  kept?: { origin: KeptOrigin; view: KeptView }
  /** What the send's card shows of a company file in a run no company Skill stands behind (`unseen` warns of it; absent: its row alone). */
  view?: KeptView
  /**
   * A copy of a file the person's own put made in the service, from a receipt too old to say whether it came from a private
   * folder: the card says that is not known. Absent otherwise.
   */
  originUnknown?: true
  /**
   * The file is in a folder only some people can read (a private folder): how many (owners and admins included), or
   * `some` when the app could not ask the server how many. Absent: a folder the whole company reads.
   */
  readers?: number | 'some'
}

/**
 * Why a file cannot go in a run no company Skill stands behind (design 「ブラウザの添付」 12-30), or null. Nobody reviewed
 * where such a run sends, so only a file whose source the app knows goes: one in the company folder outside private
 * folders (the member's own `.personal/` too, which only they have: programs' outputs are made there, and they press),
 * or one the app keeps (received from a site, made by a plugin's program). Not a private folder's, and not one picked in a
 * connected service (who may read it there is not known).
 */
export const unreviewedRunRefusal = (file: Pick<AttachedFile, 'readers' | 'originUnknown' | 'from'>): 'limited' | 'unreviewed-service' | null =>
  file.from !== undefined || file.originUnknown ? 'unreviewed-service' : file.readers !== undefined ? 'limited' : null

/** A held write's body as Chromium hands it over: text the window could read, or a file element left without bytes. */
export type HeldPart = { kind: 'bytes'; bytes: Uint8Array } | { kind: 'file' }

/** A held multipart write carrying files: at most this many parts as Chromium hands them over, its text parts together at most this size. */
export const HELD_PARTS_LIMITS = Object.freeze({ parts: 256, textBytes: 1024 * 1024 })

/**
 * A held multipart write's elements (each its bytes, or null: a file element Chromium left without them) as parts, or null
 * when more than the window reads (too many parts, too much text): such a write is not readable, never sent.
 */
export function heldPartsOf(entries: ReadonlyArray<Uint8Array | null>): HeldPart[] | null {
  if (entries.length > HELD_PARTS_LIMITS.parts) return null
  const parts = entries.map((e): HeldPart => (e === null ? { kind: 'file' } : { kind: 'bytes', bytes: e }))
  return parts.reduce((n, p) => n + (p.kind === 'bytes' ? p.bytes.length : 0), 0) > HELD_PARTS_LIMITS.textBytes ? null : parts
}

/**
 * Whether the run's built body may go in place of a held parts write (the window's own check, a second layer behind
 * `assembleHeldParts`, which never builds a larger one): bytes, not empty, at most the limit.
 */
export const builtBodySendable = (built: unknown): built is Uint8Array =>
  built instanceof Uint8Array && built.length > 0 && built.length <= BROWSER_ATTACH_LIMITS.bodyBytes

export type AssembledBody =
  | {
    ok: true
    /** Exactly what is sent (and what the press's fingerprint is made of). */
    body: Uint8Array
    /** The body with every filled file part left out, as text: what the core reads the write's fields from. */
    fieldsText: string
    /**
     * Each filled field and the file that went into it, in the page's order. `putAt`: the file was put somewhere else
     * than the field it is sent as (the page's own name, or a place with no name), so the app cannot tell that this field
     * is where it was meant to go: the card says so (`attachMovedLine`).
     */
    files: ReadonlyArray<{ field: string; file: AttachedFile; putAt?: string }>
  }
  /**
   * `file`: a file element for a field its target does not declare, with no approved file, or given twice; `unreadable`:
   * a body whose shape is not the one Chromium makes (no head right before the element, a head the app does not know,
   * too large).
   */
  | { ok: false; problem: 'file' | 'unreadable' }

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/** A content type as a part's head may carry it: `type/subtype`, lower case, no parameters, nothing else. */
const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/

/** The content type the app sends a file with, from its name's extension (unknown: plain bytes). */
export function attachContentType(name: string): string {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1].toLowerCase()
  return (ext && CONTENT_TYPES[ext]) || 'application/octet-stream'
}

// Bytes as a one-byte-per-character string (each byte 0–255 one char) and back: lossless, so offsets match the bytes.
const latin1 = (b: Uint8Array): string => {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return s
}
const bytesOf = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}
const utf8 = new TextEncoder()
const fromUtf8 = (latin: string): string | null => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytesOf(latin)) } catch { return null }
}

/** Whether `needle` occurs anywhere in `hay`. */
function holds(hay: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = hay.indexOf(needle[0]); i !== -1 && i + needle.length <= hay.length; i = hay.indexOf(needle[0], i + 1)) {
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer
    return true
  }
  return false
}

/** The name in a multipart head, escaped as Chromium does (`"` and line breaks percent-encoded). */
const headName = (name: string) => name.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A')

/**
 * The file part's head the page made, read where Chromium puts it: the end of the text right before the file element,
 * from the last delimiter to the blank line. Only a `form-data` disposition with a name and a filename, and at most a
 * Content-Type besides: anything else is not a head the app rewrites.
 */
function fileHeadBefore(text: string, boundary: string): { start: number; field: string } | null {
  if (!text.endsWith('\r\n\r\n')) return null
  const delimiter = `--${boundary}\r\n`
  const at = text.lastIndexOf(delimiter)
  if (at === -1 || (at !== 0 && text.slice(at - 2, at) !== '\r\n')) return null
  const head = fromUtf8(text.slice(at + delimiter.length, text.length - 4))
  if (head === null) return null
  const lines = head.split('\r\n')
  const disposition = lines.filter(l => /^content-disposition:/i.test(l))
  if (disposition.length !== 1 || lines.some(l => !/^content-(disposition|type):/i.test(l))) return null
  const m = /^content-disposition:\s*form-data;\s*name="([^"]*)";\s*filename="[^"]*"$/i.exec(disposition[0])
  if (!m) return null
  return { start: at, field: m[1] }
}

/** Drops from multipart text every part that is an empty file field (`filename=""`, nothing in it): an optional 添付 left empty. */
function withoutEmptyFileFields(text: string, boundary: string): string {
  const parts = text.split(`--${boundary}`)
  if (parts.length < 2) return text
  const kept = [parts[0]]
  for (const part of parts.slice(1, -1)) {
    const end = part.indexOf('\r\n\r\n')
    const head = end === -1 ? '' : part.slice(0, end)
    const empty = end !== -1 && part.slice(end + 4) === '\r\n' && /;\s*filename=""\s*(\r\n|$)/i.test(head)
    if (!empty) kept.push(part)
  }
  kept.push(parts[parts.length - 1])
  return kept.join(`--${boundary}`)
}

/**
 * The write to send, built from the parts Chromium held: each file element filled from the approved file of its field.
 * `declared`: the target's `files` (absent: no file may go). `approved`: the file the person will see on the card, per
 * field (the field the window put it into). Every file element must come right after the head of a declared field that
 * has an approved file, each field at most once, and nothing but text may sit between them; otherwise the write is refused.
 * `anyField` (a run started for files, no company Skill: nobody declared a field): every field takes one. The page may
 * send it under another name than the field it went into, and a file put through a chooser or dropped may have no field name
 * at all; it is then filled only when the body has one file element and the run put one file into the page, so there is
 * nothing to choose between, and it is marked `putAt` for the card.
 * A file the page read into memory and sent as bytes is not filled here: its part stays in `fieldsText` and the core
 * refuses it as before (`file`).
 */
export function assembleHeldParts(input: {
  contentType: string
  parts: readonly HeldPart[]
  declared: Readonly<Record<string, string>> | undefined
  approved: ReadonlyMap<string, AttachedFile>
  anyField?: boolean
}): AssembledBody {
  const m = /^multipart\/form-data;.*\bboundary=(?:"([^"]+)"|([^;\s]+))/i.exec(input.contentType)
  const boundary = m ? (m[1] ?? m[2]) : null
  if (!boundary) return { ok: false, problem: 'unreadable' }
  const declared = input.declared ?? {}
  const own = (k: string) => Object.prototype.hasOwnProperty.call(declared, k)
  // One file, though it may have gone in more than once (tried again, or into two places).
  const put = new Set(input.approved.values())
  const only = input.anyField && put.size === 1 && input.parts.filter(p => p.kind === 'file').length === 1 ? [...put][0] : undefined
  const texts = input.parts.map(p => (p.kind === 'bytes' ? latin1(p.bytes) : null))
  const send: Uint8Array[] = []
  const fields: string[] = []
  const files: Array<{ field: string; file: AttachedFile; putAt?: string }> = []
  /** The place `only` was put into: a named one where there is one. */
  const onlyAt = only ? [...input.approved].filter(([, f]) => f === only).map(([k]) => k).sort((a, b) => Number(isUnnamedPlace(a)) - Number(isUnnamedPlace(b)))[0] : undefined
  /** Where the current text starts (a text right after a filled file part has its part's closing line break dropped). */
  let from = 0
  for (let i = 0; i < input.parts.length; i++) {
    const text = texts[i]
    if (text !== null) {
      const next = input.parts[i + 1]
      if (next?.kind === 'file') continue // sent with the file that follows it
      send.push(bytesOf(text))
      fields.push(text.slice(from))
      from = 0
      continue
    }
    // A file element: the head is the end of the text right before it; the text right after it closes the part.
    const before = i > 0 ? texts[i - 1] : null
    const after = texts[i + 1] ?? null
    if (before === null || after === null || !after.startsWith(`\r\n--${boundary}`)) return { ok: false, problem: 'unreadable' }
    const head = fileHeadBefore(before, boundary)
    if (!head) return { ok: false, problem: 'unreadable' }
    const named = input.approved.get(head.field)
    const file = named ?? only
    if (!(input.anyField || own(head.field)) || !file || files.some(f => f.field === head.field)) return { ok: false, problem: 'file' }
    // A file holding the page's delimiter would end its part early: what follows would reach the site as fields the core
    // never read (Codex review). The page chose the delimiter; such a write is not sent.
    if (holds(file.bytes, utf8.encode(`--${boundary}`))) return { ok: false, problem: 'unreadable' }
    const delimiter = `--${boundary}\r\n`
    // A content type the app gave as `type/subtype` only: anything else (a line break would add a header) is not sent.
    if (!CONTENT_TYPE_RE.test(file.type)) return { ok: false, problem: 'unreadable' }
    const rebuilt = `${delimiter}Content-Disposition: form-data; name="${head.field}"; filename="${headName(file.name)}"\r\nContent-Type: ${file.type}\r\n\r\n`
    send.push(bytesOf(before.slice(0, head.start)), utf8.encode(rebuilt), file.bytes)
    fields.push(before.slice(from, head.start))
    files.push({ field: head.field, file, ...(!named && onlyAt !== undefined ? { putAt: onlyAt } : {}) })
    from = 2
  }
  const size = send.reduce((n, b) => n + b.length, 0)
  if (size > BROWSER_ATTACH_LIMITS.bodyBytes) return { ok: false, problem: 'unreadable' }
  const body = new Uint8Array(size)
  let at = 0
  for (const b of send) { body.set(b, at); at += b.length }
  const fieldsText = fromUtf8(withoutEmptyFileFields(fields.join(''), boundary))
  if (fieldsText === null) return { ok: false, problem: 'unreadable' }
  return { ok: true, body, fieldsText, files }
}

/** The key a run keeps a file under when the place it went has no field name: what no field is named, one per place. */
export const unnamedPlaceKey = (target: unknown): string => `\u0000${JSON.stringify(target)}`
export const isUnnamedPlace = (key: string): boolean => key.startsWith('\u0000')

/**
 * A file put where a chooser or a drop takes it: held for the run first (`hold`; null: this run may not send from such a
 * place, so nothing goes in), then `put`, then `stands` (the page is still there). Whatever fails after that is undone —
 * out of the page where it can be (`clear`) and out of what the run holds — so a file said not to be attached never
 * goes with a later send.
 */
export async function putHeld(o: { hold(): (() => void) | null; put(): Promise<boolean>; stands(): Promise<boolean>; clear?(): Promise<unknown> }): Promise<'ok' | 'no-field' | 'failed'> {
  const undo = o.hold()
  if (!undo) return 'no-field'
  if (await o.put() && await o.stands()) return 'ok'
  await o.clear?.()
  undo()
  return 'failed'
}

/** A size as the card says it (「820 KB」「1.2 MB」; under 1 KB in bytes). */
export function attachSizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} バイト`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/**
 * How the operator AI knows one of the work's files (independent review of #1617): its number, extension and size only.
 * The operator reads the page's untrusted content and can type into any field, so the file's name, folder and path never
 * reach it; the person sees them on the card. 「ファイル1（.pdf・820 KB）」.
 */
export function attachOperatorLabel(n: number, file: Pick<AttachedFile, 'name' | 'bytes'>): string {
  const ext = /\.([A-Za-z0-9]{1,10})$/.exec(file.name)?.[1]
  return `ファイル${n}（${ext ? `.${ext.toLowerCase()}・` : ''}${attachSizeText(file.bytes.length)}）`
}

/** One of the work's files as the operator must not learn it: where it is, its name, the private folders on its way. */
export interface FileToHide {
  /** Its company path as the request gave it. */
  path: string
  name: string
  /** What the operator is told instead (`attachOperatorLabel`). */
  label: string
  /** The private folders holding it (company paths): their names are not told either. */
  privateFolders?: readonly string[]
  /**
   * Other words that name it, replaced by its label where they stand alone: a picked file's id in its service and its
   * title before the app gave it an extension (a document 「給与一覧」 is sent as 「給与一覧.pdf」).
   */
  alsoWords?: readonly string[]
  /**
   * Its titles (a picked file's names in the person's lists, its title before the added extension): replaced like a
   * name, but one that is an ordinary word (letters only: 「契約書」) only where it is quoted, so a request's own words stay.
   */
  alsoTitles?: readonly string[]
}

/** What a private folder holding one of the work's files is called to the operator. */
export const HIDDEN_FOLDER_WORD = '限られたフォルダ'

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A path however it is written: `/` or `\` between its parts, `./` or `/` before it. */
const pathRe = (segs: readonly string[]) => `(?:\\.?[/\\\\])?${segs.map(escapeRe).join('[/\\\\]')}`
/** Only where it stands alone (not inside a longer ASCII name: `olddata.pdf` is not `data.pdf`). */
const edgedRe = (p: string) => `(?<![A-Za-z0-9_.\\-])${p}(?![A-Za-z0-9_\\-])`

/**
 * `text` (what the consultation AI wrote for the operator) with each file's path and name replaced by its label and each
 * private folder on its way by 「限られたフォルダ」, so the operator is not told a name it could type into the page before
 * the press. Compared in NFC (a Mac lists names decomposed); a path however it is written; a bare name only where it
 * stands alone, only with an extension and more than one letter before it (「見積」 or `a.pdf` are left as written).
 * Longest first (a path holds its name).
 */
export function withFileLabels(text: string, files: readonly FileToHide[]): string {
  const swaps: Array<{ re: string; to: string; size: number }> = []
  for (const f of files) {
    const segs = f.path.normalize('NFC').split(/[/\\]/).filter(x => x !== '' && x !== '.')
    // A path of one part is only its name (the rule below).
    if (segs.length > 1) swaps.push({ re: edgedRe(pathRe(segs)), to: f.label, size: segs.join('/').length })
    const name = f.name.normalize('NFC')
    const ext = /^(.+)\.[A-Za-z0-9]{1,10}$/.exec(name)
    if (ext && [...ext[1]].length > 1) swaps.push({ re: edgedRe(escapeRe(name)), to: f.label, size: name.length })
    for (const word of f.alsoWords ?? []) {
      const w = word.normalize('NFC')
      if ([...w].length > 2) swaps.push({ re: edgedRe(escapeRe(w)), to: f.label, size: w.length })
    }
    for (const title of f.alsoTitles ?? []) {
      const t = title.normalize('NFC')
      if ([...t].length < 2) continue
      // An ordinary word only between quotes (the quotes stay); anything else (digits, spaces, a slash…) where it stands alone.
      if (/^[\p{L}\p{M}]+$/u.test(t)) swaps.push({ re: `(?<=[「『"“'])${escapeRe(t)}(?=[」』"”'])`, to: f.label, size: t.length })
      else swaps.push({ re: edgedRe(escapeRe(t)), to: f.label, size: t.length })
    }
    for (const folder of f.privateFolders ?? []) {
      const fsegs = folder.normalize('NFC').split('/').filter(x => x !== '')
      if (fsegs.length === 0) continue
      swaps.push({ re: edgedRe(pathRe(fsegs)), to: HIDDEN_FOLDER_WORD, size: fsegs.join('/').length })
    }
    // Each private folder's name and every folder below it on the file's path, alone (`hiddenFolderNames`).
    for (const name of hiddenFolderNames(f)) swaps.push({ re: edgedRe(escapeRe(name)), to: HIDDEN_FOLDER_WORD, size: name.length })
  }
  swaps.sort((a, b) => b.size - a.size)
  let out = text.normalize('NFC')
  for (const w of swaps) out = out.replace(new RegExp(w.re, 'gu'), w.to)
  return out
}

/** A file path in `files` of two parts or more, as `pathRe` finds it in a text however it is written (NFC). */
const pathsOf = (files: readonly Pick<FileToHide, 'path'>[]) => files
  .map(f => f.path.normalize('NFC').split(/[/\\]/).filter(x => x !== '' && x !== '.'))
  .filter(segs => segs.length > 1)

/**
 * The first of the person's values that holds the path of a file the work sends (folder and name, however written), or
 * -1. Such a value is refused before anything opens (independent review of #1629): the consultation AI calls again with
 * the name only (and tells the person when they asked for the folder itself). A name alone is the person's to send.
 */
export function valueWithFilePath(values: readonly string[], files: readonly Pick<FileToHide, 'path'>[]): number {
  // Compared as the label check compares (NFKC, no white space).
  const res = pathsOf(files).map(segs => new RegExp(edgedRe(pathRe(segs.map(labelKey))), 'u'))
  return res.length === 0 ? -1 : values.findIndex(v => res.some(re => re.test(labelKey(v))))
}

/**
 * The private folders' names a file of the work is behind: each private folder holding it and every folder below that one
 * on the file's path (a folder inside a private folder is as hidden as it is), as written (NFC).
 */
function hiddenFolderNames(f: Pick<FileToHide, 'privateFolders' | 'path'>): string[] {
  const folderSegs = f.path.normalize('NFC').split(/[/\\]/).filter(x => x !== '' && x !== '.').slice(0, -1)
  const names = new Set<string>()
  for (const folder of f.privateFolders ?? []) {
    const fsegs = folder.normalize('NFC').split('/').filter(x => x !== '')
    if (fsegs.length === 0) continue
    names.add(fsegs[fsegs.length - 1])
    // The file's own path under this private folder (compared as the label check compares).
    const under = fsegs.every((seg, i) => folderSegs[i] !== undefined && labelKey(folderSegs[i]) === labelKey(seg))
    if (under) for (const seg of folderSegs.slice(fsegs.length)) names.add(seg)
  }
  return [...names].filter(n => [...n].length > 1)
}

/**
 * The hidden folder names (`hiddenFolderNames`) that `value` holds where they stand alone, compared as the label check
 * compares (NFKC, no white space). Such a value can be right (a folder named after a customer, a field for that name), so
 * it goes only when the person's own words of this turn hold the name, or once they pressed for it (work.ts).
 */
export function privateNamesIn(value: string, files: readonly Pick<FileToHide, 'privateFolders' | 'path'>[]): string[] {
  const v = labelKey(value)
  const found = new Set<string>()
  for (const f of files) {
    for (const name of hiddenFolderNames(f)) {
      if (new RegExp(edgedRe(escapeRe(labelKey(name))), 'u').test(v)) found.add(name)
    }
  }
  return [...found]
}

/**
 * The person's own words of this turn hold the name but also say not to use something (「〇〇の名前は入れないで」): then a
 * value naming a hidden folder is asked about, never taken from those words.
 */
export const ownWordsWithhold = (texts: readonly string[]): boolean =>
  texts.some(t => /(?:入れ|書か|使わ|出さ|載せ|含め|記載し)(?:ないで|ずに|ず|なくて|ません)|伏せ|隠して|消して|除いて|除外|禁止|不要/u.test(t.normalize('NFKC')))

/** For finding a label however it is written: NFKC (full-width digits and brackets, half-width kana), no white space. */
const labelKey = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '')
/** 「ファイル<n>」 not followed by another digit or by a counter (「ファイル1件」 is a count, not a label). */
const LABEL_NUMBER_RE = /ファイル([0-9]+)(?![0-9件つ部通点個枚本])/gu
const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9'

/** `t` is inside `v` somewhere it does not cut a number (「ファイル1」 is not inside 「ファイル12」). */
function insideValue(t: string, v: string): boolean {
  for (let at = v.indexOf(t); at !== -1; at = v.indexOf(t, at + 1)) {
    if (isDigit(t[0]) && isDigit(v[at - 1])) continue
    if (isDigit(t[t.length - 1]) && isDigit(v[at + t.length])) continue
    return true
  }
  return false
}

/**
 * Whether `text` the operator would put into the site (typed, or an address it goes to) carries one of the work's file
 * labels — 「ファイル<n>」 for a number of this run's files, not followed by another digit or a counter — or 「限られたフォルダ」
 * when a private folder was hidden from it. Compared in NFKC without white space (「ファイル１」, 「ファイル 1」 and
 * half-width brackets are the same). The person's own values are theirs: typing that is part of one of them passes (never
 * cutting a number), and each whole value is taken out of the text before the rest is looked at (a value joined with fixed
 * text, or inside an address). A label split over two fields is not found.
 */
export function carriesFileLabel(text: string, o: { files: number; hidFolder: boolean; values: readonly string[] }): boolean {
  let t = labelKey(text)
  if (t === '') return false
  const values = o.values.map(labelKey).filter(v => v !== '')
  if (values.some(v => insideValue(t, v))) return false
  for (const v of [...values].sort((a, b) => b.length - a.length)) t = t.split(v).join('\u0000')
  for (const m of t.matchAll(LABEL_NUMBER_RE)) {
    const n = Number(m[1])
    if (n >= 1 && n <= o.files) return true
  }
  return o.hidFolder && t.includes(labelKey(HIDDEN_FOLDER_WORD))
}

/**
 * The operator's words for the person's card, each file's label shown with its name: the label the app made, or a bare
 * 「ファイル<n>」, becomes 「ファイル1（請求書.pdf）」; another bracket after it stays (「ファイル1（取引先B社にも共有されます）」
 * keeps its words). A number one of the person's values itself holds as 「ファイル<n>」 is left as written.
 */
export function withFileNames(text: string, files: ReadonlyArray<{ label: string; name: string }>, values: readonly string[] = []): string {
  if (files.length === 0) return text
  const valueKeys = values.map(labelKey)
  const theirs = (n: number) => valueKeys.some(v => [...v.matchAll(LABEL_NUMBER_RE)].some(m => Number(m[1]) === n))
  return text.replace(/ファイル\s*([0-9０-９]+)(?![0-9０-９件つ部通点個枚本])([（(][^）)\n]{0,60}[）)])?/gu, (whole, digits: string, bracket: string | undefined) => {
    const n = Number(digits.normalize('NFKC'))
    const f = files[n - 1]
    if (!f || theirs(n)) return whole
    const own = f.label.slice(f.label.indexOf('（'))
    const shown = `ファイル${n}（${f.name}）`
    return bracket === undefined || bracket.normalize('NFKC') === own.normalize('NFKC') ? shown : `${shown}${bracket}`
  })
}

/** The card's line for a copy of a file ACB put in the service before it kept where the file came from. */
export const ATTACH_ORIGIN_UNKNOWN_LINE = '前に ACB が置いたファイルです（もとのフォルダを誰が見られたかは分かりません）'

/**
 * The card's line for a file from a folder only some people can read (owner 12-23): said plainly, still one press. Never
 * the folder's name here (the row above names it to the person, who reads it; this line is about who else may).
 */
export function attachLimitedLine(readers: number | 'some'): string {
  return typeof readers === 'number' && Number.isSafeInteger(readers) && readers > 0 ? `${readers}人だけが見られるファイルです` : '限られた人だけが見られるファイルです'
}

/** On the card of a send that carries no file, in a work that carries files (an ignored drop, a page that rewrote it). */
export const ATTACH_NONE_LINE = 'この送信にファイルは入っていません'

/**
 * The card's line for a file sent as another field than the place it was put into. `field` is the page's own name for it,
 * said when the card can show it; `putAt` as `assembleHeldParts` marked it.
 */
export function attachMovedLine(field: string | null, putAt: string): string {
  const named = field === null ? '' : `（欄の名前：${field}）`
  return `${isUnnamedPlace(putAt) ? 'どの欄で送られるかは確かめられていません' : 'ファイルを入れた欄とは違う欄で送ります'}${named}。心当たりがなければ、送らないでください`
}

/** On the card of a send no company Skill stands behind: what the press does there. */
export const ATTACH_TAKEN_AT_ONCE_LINE = 'ご自分で選んだのと同じように、サイトはすぐ取り込むことがあります'
/** The card's heading of a file field the page gives no words for. */
export const ATTACH_FIELD_HEADING = '添付ファイル'

/**
 * The card's row for a file the person sends (`label` the target's heading for the field): its name, then size, the
 * folder it is in and when it last changed, so two files of one name are told apart; a file from a folder only some
 * people can read says so on the next line. Never the full path on the page: the card is the person's own screen.
 */
export function attachCardItem(heading: string, file: Pick<AttachedFile, 'name' | 'bytes' | 'folder' | 'modified' | 'readers' | 'from' | 'originUnknown' | 'kept'>, unreviewed?: boolean, moved?: string): { label: string; value: string; byAi: false } {
  const d = new Date(file.modified)
  const day = Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
  const where = file.from !== undefined ? file.from : file.folder === '' ? '会社のフォルダ' : `「${file.folder}」`
  const facts = [attachSizeText(file.bytes.length), ...(file.kept ? keptOriginFacts(file.kept.origin) : [`${where}から`]), ...(day ? [`${day}に更新`] : [])]
  const limited = file.readers !== undefined ? `\n${attachLimitedLine(file.readers)}` : file.originUnknown ? `\n${ATTACH_ORIGIN_UNKNOWN_LINE}` : ''
  // The facts on their own line: a name cannot be made to look like them (a name may hold 「（10 KB・…から）」 itself).
  return { label: heading, value: `${file.name}\n${facts.join('・')}${limited}${moved ? `\n${moved}` : ''}${unreviewed ? `\n${ATTACH_TAKEN_AT_ONCE_LINE}` : ''}`, byAi: false }
}
