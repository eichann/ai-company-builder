/**
 * A look at one page (「決めた1ページを読むだけ」): the page of one thing (a request's, an order's) is opened by its address and
 * a few asked items are read off it. The AI only **points**; the app reads each value from its own copy of the page
 * (browser-point.ts, the one place that says what a value may be), so nothing the AI (or a page talking to it) writes can
 * become an answer, and what cannot be read for certain is 「分からない」 (`unsure`), never a guess.
 *
 * Any site and any caller (a press, a time of day): no site word, no business word and no schedule here. Pure.
 */
import { browserPageAsksSignIn, sameDomainPath, type BrowserPageSnapshot, type BrowserPageWords } from './browser-browse'
import { pointPage, said, spansOf, type PointItem, type PointPage } from './browser-point'

/** `awayMs`: a window left in front with nothing done in it for this long is not in use. */
export const BROWSER_LOOK_LIMITS = Object.freeze({ target: 100, items: 10, label: 40, choices: 30, words: 60, awayMs: 3 * 60_000 })
const L = BROWSER_LOOK_LIMITS

export interface LookQuestion<T> {
  /** The page's address on the site (`/…`). */
  path: string
  /** What identifies the thing on that page (its number): a page without it is not the page asked for. */
  target: string
  items: readonly PointItem[]
  /**
   * What the AI's answer comes to on the app's own copy of the page (`readPointed`, or a caller's stricter reading of the
   * same places); null when the answer is not in its form at all. `nothing`: no item could be read.
   */
  read: (answer: string, page: PointPage) => { value: T; nothing: boolean } | null
}

/** Why nothing was read. `need-login` is told apart so the person can be asked to sign in. */
export const BROWSER_LOOK_WHYS = [
  'need-login',
  /** The page came whole, and what was asked for is not on it. */
  'not-found',
  /** The site showed another page than the one asked for (a sign-in with no password field yet, a home page…). */
  'moved',
  /** This way cannot see it: the page does not draw by reading alone, did not load, or is too long to find it on. */
  'cannot-see',
  'busy', 'not-allowed', 'interrupted', 'failed',
] as const
export type BrowserLookWhy = typeof BROWSER_LOOK_WHYS[number]

export type BrowserLookOutcome<T> =
  | { kind: 'read'; value: T }
  | { kind: 'not-read'; why: BrowserLookWhy }

// ── The page ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Would loading another page lose something the person put in? Run when a page comes and again to ask. It remembers the fields
 * the person themselves changed (a real input event: typed, pasted, picked; never what the page's own script or HTML put
 * there) and answers true while one is still on the page and holds something, in sight or not. Also true when it cannot
 * know: it was not there before, or the person is in another site's frame. Nothing of the page leaves but that answer.
 */
export const BROWSER_UNSAVED_SCRIPT = `(() => {
  const w = globalThis
  const before = w.__acbLookChanged
  const changed = before || (w.__acbLookChanged = new Map())
  w.__acbLookInput ||= e => {
    const el = e.composedPath()[0]
    if (e.isTrusted && el && el.nodeType === 1 && !changed.has(el)) changed.set(el, el.type === 'checkbox' ? !el.checked : null)
  }
  w.__acbLookWatch ||= () => {
    const windows = [w]
    while (windows.length > 0) {
      const one = windows.pop()
      one.addEventListener('input', w.__acbLookInput, true)
      for (let i = 0; i < one.frames.length; i++) { try { if (one.frames[i].document) windows.push(one.frames[i]) } catch (e) { /* another site's frame */ } }
    }
  }
  w.__acbLookWatch()
  // A frame made since: the person goes into it before they type there.
  w.addEventListener('blur', w.__acbLookWatch)
  if (!before) return true
  const active = document.activeElement
  if (active && active.matches('iframe, frame') && !active.contentDocument) return true
  return Array.from(changed).some(([el, was]) => {
    if (!el.isConnected || !el.ownerDocument.defaultView) return false
    if (el.type === 'checkbox') return el.checked !== was
    if (el.type === 'radio') return el.checked
    return (typeof el.value === 'string' ? el.value : (el.innerText || '').trim()) !== ''
  })
})()`

/** Whether the thing's number is on the page as itself (R-1042, never within R-10421 or XR-1042); a link may name it. */
export function lookTargetOn(lines: readonly string[], target: string): boolean {
  const t = said(target)
  const joins = /[\p{N}A-Za-z_-]/u
  return lines.map(line => line.replace(/[‹›]/g, '')).some(line => spansOf(line, t).some(s => !joins.test(line[s.from - 1] ?? '') && !joins.test(line[s.to] ?? '')))
}

/** A question that can be asked: bounded, and no words that mean two choices. */
export function lookQuestionOk(q: Pick<LookQuestion<unknown>, 'target' | 'items'>): boolean {
  const text = (s: string, max: number) => said(s) !== '' && s.length <= max
  return text(q.target, L.target) && q.items.length >= 1 && q.items.length <= L.items && q.items.every(item => {
    if (!text(item.label, L.label)) return false
    if (item.kind !== 'choice') return true
    const words = item.choices.flatMap(c => c.words.map(w => ({ value: c.value, w: said(w) })))
    return item.choices.length >= 1 && item.choices.length <= L.choices && item.choices.every(c => c.words.length >= 1 && c.words.every(w => text(w, L.words)))
      && words.every(a => words.every(b => a.w !== b.w || a.value === b.value))
  })
}

/** The page that came: ready to be read, or why not. `writesRefused`: the page asked the site for something by a write. */
export function lookPageProblem(q: Pick<LookQuestion<unknown>, 'path' | 'target'>, page: BrowserPageSnapshot, words: BrowserPageWords, host: string, writesRefused: boolean): BrowserLookWhy | null {
  if (browserPageAsksSignIn(page)) return 'need-login'
  const asked = sameDomainPath(`https://${host}${q.path}`, host)
  if (asked === null || page.address.split('?')[0] !== asked.split('?')[0]) return 'moved'
  if (lookTargetOn(pointPage(words).lines.map(l => l.text), q.target)) return null
  // "Not there" only when all of the page could be read and it is nowhere: not in a frame, a field, a breadcrumb or a button.
  const elsewhere = lookTargetOn([...page.text.split('\n'), ...page.elements.map(e => e.value ?? '')].map(said), q.target)
  return writesRefused || words.truncated || words.frames || elsewhere ? 'cannot-see' : 'not-found'
}
