/**
 * A file the person sends with a browser write (design 「ブラウザの添付」 12-23): one rule for every place a file may come
 * from — the company folder (read by the app) or a file the person picked in a connected service (read by the server with
 * the person's own permission) — so the server and the app refuse the same sizes.
 *
 * - `fileBytes`: one file as read (a service's document exported as a PDF counts as the export's size);
 * - `perRun`: files put into the page in one run, whatever they came from;
 * - `bodyBytes`: a write that carries files, as the app builds it.
 */
export const ATTACH_LIMITS = Object.freeze({
  fileBytes: 10 * 1024 * 1024,
  perRun: 8,
  bodyBytes: 25 * 1024 * 1024,
})

/** The longest name a file the person sends is given (in characters, its extension kept). */
export const ATTACH_NAME_MAX = 200
/** The name given when nothing of a file's own name can be used. */
export const ATTACH_NAME_FALLBACK = '添付'
// Path separators, control characters, bidirectional marks / overrides / isolates and zero-width characters: a name that
// would name another place, or read differently from what it is.
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_RE = /[/\\\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

/**
 * A file's name as the app may write it to its own folder and give it to a site: one plain name (NFC), never a path —
 * each separator, control, bidirectional or zero-width character becomes `_`, spaces at the ends are dropped, a long name
 * is cut keeping its extension; nothing left, or only dots (`.`, `..`), becomes `添付` (with the extension, if any).
 */
export function attachFileName(raw: unknown): string {
  let s = (typeof raw === 'string' ? raw : '').normalize('NFC').replace(UNSAFE_NAME_RE, '_').trim()
  if (s.length > ATTACH_NAME_MAX) {
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(s)?.[0] ?? ''
    s = s.slice(0, ATTACH_NAME_MAX - ext.length).trimEnd() + ext
  }
  if (/^\.*$/.test(s)) return ATTACH_NAME_FALLBACK
  if (/^\.+[A-Za-z0-9]{1,10}$/.test(s)) return `${ATTACH_NAME_FALLBACK}${s.replace(/^\.+/, '.')}`
  return s
}

/** Whether a name is already one `attachFileName` keeps as it is (what a reader of a sent name checks). */
export function isAttachFileName(v: unknown): v is string {
  return typeof v === 'string' && v !== '' && attachFileName(v) === v
}

const MIME_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/

/** A content type as `type/subtype` (lower case, no parameters), or plain bytes when it is anything else. */
export function attachMimeType(raw: unknown): string {
  return typeof raw === 'string' && MIME_RE.test(raw) ? raw : 'application/octet-stream'
}
