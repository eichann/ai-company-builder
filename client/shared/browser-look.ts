/**
 * A look at one page (「決めた1ページを読むだけ」): the page of one thing (a request's, an order's) is opened by its address and
 * read. Which page that is, and why nothing could be read of it, are decided here; what is read off it is the caller's
 * (browser-seen-state.ts). Any site and any caller (a press, a time of day): no site word, no business word and no schedule
 * here. Pure.
 */
import { browserPageAsksSignIn, sameDomainPath, type BrowserPageSnapshot, type BrowserPageWords } from './browser-browse'
import type { BrowserOperatorRefusal } from './browser-operator'
import { pointPage, said, spansOf } from './browser-point'

/** Why nothing was read. `need-login` is told apart so the person can be asked to sign in. */
export const BROWSER_LOOK_WHYS = [
  'need-login',
  /** The page came whole, and what was asked for is not on it. */
  'not-found',
  /** The site showed another page than the one asked for (a sign-in with no password field yet, a home page…). */
  'moved',
  /** This way cannot see it: the page does not draw by reading alone, did not load, holds a frame, or is too long to find it on. */
  'cannot-see',
  /** The site's own window is open in ACB: the member may be at work in it. */
  'window-open',
  'busy', 'not-allowed', 'interrupted', 'failed',
] as const
/** The rest: the AI of this PC could not be started, and why (the member can put it right). */
export type BrowserLookWhy = typeof BROWSER_LOOK_WHYS[number] | BrowserOperatorRefusal

/** A look's window on its one page (`BrowserWindowHandle.look`): it reads, and nothing in it can write to the site. */
export interface LookPage {
  snapshot(): Promise<BrowserPageSnapshot | null>
  words(): Promise<BrowserPageWords | null>
  /**
   * The page as drawn (data addresses) with each of `lines` framed, as many pictures as it takes to show them all, only while
   * they still read as in `words`; null when any cannot be shown. For the member's screen.
   */
  pictures(lines: readonly number[], words: BrowserPageWords): Promise<string[] | null>
  /** The writes to the site the gate refused: a page that asks by a write does not draw by reading alone. */
  writesRefused(): number
  /** The page is, or was going to, a sign-in page: the login ran out. */
  signIn(): boolean
  /** No frame the gate does not see. */
  pageClean(): boolean
  closed(): boolean
  close(): Promise<void>
}

/** Whether the thing's number is on the page as itself (R-1042, never within R-10421 or XR-1042); a link may name it. */
export function lookTargetOn(lines: readonly string[], target: string): boolean {
  const t = said(target)
  const joins = /[\p{N}A-Za-z_-]/u
  return lines.map(line => line.replace(/[‹›]/g, '')).some(line => spansOf(line, t).some(s => !joins.test(line[s.from - 1] ?? '') && !joins.test(line[s.to] ?? '')))
}

/** The page asked for: its own path, and every `?` part that was asked still there (the site may add its own). */
export function sameLookPage(asked: string, shown: string): boolean {
  const [a, s] = [asked, shown].map(p => new URL(p, 'https://site.invalid'))
  return a.pathname === s.pathname && [...a.searchParams].every(([k, v]) => s.searchParams.getAll(k).includes(v))
}

/** The page that came: ready to be read, or why not. `writesRefused`: the page asked the site for something by a write. */
export function lookPageProblem(q: { path: string; target: string }, page: BrowserPageSnapshot, words: BrowserPageWords, host: string, writesRefused: boolean): BrowserLookWhy | null {
  if (browserPageAsksSignIn(page)) return 'need-login'
  if (sameDomainPath(`https://${host}${q.path}`, host) === null || !sameLookPage(q.path, page.address)) return 'moved'
  // What a frame shows is not in the words: it may say something else of the same thing.
  if (words.frames) return 'cannot-see'
  if (lookTargetOn(pointPage(words).lines.map(l => l.text), q.target)) return null
  // "Not there" only when all of the page could be read and it is nowhere: not in a field, a breadcrumb or a button.
  const elsewhere = lookTargetOn([...page.text.split('\n'), ...page.elements.map(e => e.value ?? '')].map(said), q.target)
  return writesRefused || words.truncated || elsewhere ? 'cannot-see' : 'not-found'
}
