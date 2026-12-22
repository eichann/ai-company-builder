/**
 * A write the person sends from ACB (`confirm: person`; browser design 12-22 §2; `model/browser-plan/PressLife.tla`): the
 * held write's **fingerprint**, the one mark the server compares between what the person saw on the card (registered with
 * the press) and what the app asks a permit for (made again from the write the window holds at that moment, never reused).
 * The server never sees the write's body: it keeps and compares only this digest. One function for both, here.
 *
 * The fingerprint is the sha256 (hex) of a versioned header — method, address, content type, each on its own line — and
 * then the body's bytes as sent. A line break inside a header part is refused (it would let two writes share a header).
 */
const HEADER = 'acb-held-write-v1\n'
/** How long a held write registered for the press can be pressed and permitted (owner decision D2; the app holds it as long). */
export const BROWSER_PRESS_HOLD_MS = 10 * 60_000

/** A fingerprint as the server keeps it: lower-case sha256 hex. */
export const BROWSER_PRESS_FINGERPRINT_RE = /^[0-9a-f]{64}$/

export interface BrowserHeldWriteBytes {
  method: string
  /** The address as the page sent it (path and query; the registered domain is the run's). */
  address: string
  /** The `Content-Type` header as sent, or '' when there is none. */
  contentType: string
  body: Uint8Array
}

/** The held write's fingerprint (`sha256Hex`: the caller's sha256 of bytes, as hex). */
export function browserHeldWriteFingerprint(w: BrowserHeldWriteBytes, sha256Hex: (data: Uint8Array) => string): string {
  const parts = [w.method.toUpperCase(), w.address, w.contentType]
  if (parts.some(p => /[\r\n]/.test(p))) throw new Error('a held write header part has a line break')
  const head = new TextEncoder().encode(`${HEADER}${parts.join('\n')}\n`)
  const all = new Uint8Array(head.length + w.body.length)
  all.set(head, 0)
  all.set(w.body, head.length)
  return sha256Hex(all)
}

/**
 * Why the server refused a press or a permit of a `confirm: person` frame (409 codes). The app reads each as words for the
 * person (`BROWSER_PRESS_MISMATCH`: the page's content changed since the card; check it again).
 */
export const BROWSER_PRESS_CODES = ['BROWSER_PRESS_REQUIRED', 'BROWSER_PRESS_EXPIRED', 'BROWSER_PRESS_MISMATCH', 'BROWSER_PRESS_REPLACED', 'BROWSER_PRESS_USED'] as const
export type BrowserPressCode = typeof BROWSER_PRESS_CODES[number]
