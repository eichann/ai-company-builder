/**
 * The things a one-off plan will write to, as the person sees them on its card: each by the name the site shows for it, its
 * number, and what is done to it. The operator only points (an address, a name, and which of its writes); a target counts only when
 * - the app itself was shown that address, or a link to it, in this preview, the name stands there word for word, and it is
 *   not another item's as well (the title of its page, or a link to it: a related item named on this one's page);
 * - the address is that write's own up to its one open part (`/tickets/4` for `/tickets/{n}/reply`): the same number under
 *   any other address is another thing, and the same item of another write is another act (answer 4, delete 7).
 * Anything else is no target: a write to it is asked about when it comes. Pure; what was read stays in main's memory.
 */
import { browserFramePathFits } from '../../shared/core/browser-frame-match'
import { browserSkillWriteDoes, type BrowserSkillWrite } from '../../shared/core/browser-skill'
import { BROWSER_PROMISE_LIMITS, browserOpenSegments, browserPathSegments, browserPromiseLabelKey, browserPromiseValueKey } from '../../shared/core/browser-run-promise'
import type { BrowserPageSnapshot } from './browser-browse'
import { pressValueShowable } from './shown-value'

/** As many as one addition to a run's promise takes, so a card never shows one that is asked about again. */
const TARGETS_MAX = BROWSER_PROMISE_LIMITS.addTargets
const NAME_MAX = 80

/** Where the operator says it will write: the item's own page, the name read there, and which of the plan's writes (from 1). */
export interface PlanTarget { path: string; name: string; write?: number }
/** A target the card shows: what one of the frames (from 1) does to it. `open`: the number is the frame's open part, to be let go. */
export interface ShownTarget { id: string; name: string; frame: number; does: string; address: string; open: boolean }

/** The operator's list, lenient: a pointer that is none costs its question later, never the plan. */
export const planTargetsOf = (v: unknown): PlanTarget[] => (Array.isArray(v) ? v : []).filter((t): t is PlanTarget =>
  !!t && typeof t === 'object' && typeof (t as PlanTarget).path === 'string' && typeof (t as PlanTarget).name === 'string')
  .map(({ path, name, write }) => ({ path, name, ...(Number.isSafeInteger(write) ? { write } : {}) }))

const words = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim()
/** `name` stands in `text` as a whole: no letter or digit goes on at either end (見本商事 is not in 旧見本商事). */
const stands = (text: string, name: string): boolean => {
  const part = /[\p{L}\p{N}]/u
  for (let i = text.indexOf(name); i >= 0; i = text.indexOf(name, i + 1)) {
    const before = [...text.slice(0, i)].at(-1), after = [...text.slice(i + name.length)][0]
    if (!(before && part.test(before)) && !(after && part.test(after))) return true
  }
  return false
}
const bare = (address: string) => address.split(/[?#]/, 1)[0]

/** What the operator was shown in a preview, by address: a page's own words, and what names it elsewhere (its title, a link to it). */
export function createSeenPlaces() {
  const pages = new Map<string, Set<string>>(), names = new Map<string, Set<string>>()
  const put = (to: Map<string, Set<string>>, address: string, text: string) => { const at = bare(address); to.set(at, (to.get(at) ?? new Set()).add(words(text))) }
  const at = (from: Map<string, Set<string>>, address: string, name: string) => [...(from.get(address) ?? [])].some(text => stands(text, words(name)))
  return {
    saw(page: Pick<BrowserPageSnapshot, 'address' | 'title' | 'text' | 'elements'>): void {
      put(pages, page.address, page.text)
      put(names, page.address, page.title)
      for (const e of page.elements) if (e.path) put(names, e.path, e.name)
    },
    /** The name stands at that address, and at none that `another` says is a different item's. */
    names: (address: string, name: string, another: (address: string) => boolean): boolean =>
      words(name) !== '' && (at(pages, bare(address), name) || at(names, bare(address), name)) && ![...names.keys()].some(a => another(a) && at(names, a, name)),
  }
}
export type SeenPlaces = ReturnType<typeof createSeenPlaces>

/** The number of the item an address shows, as a write frame would carry it; null: not one of the frame's items. */
function itemOf(frame: string, address: string): string | null {
  const open = browserOpenSegments(frame), path = bare(address), segments = browserPathSegments(path), own = browserPathSegments(frame)
  // Which of two open parts a number may stand in is not told apart by the promise.
  if (open.length > 1) return null
  // An address the plan spells out: its item is the last part the two share, where that part has a number in it.
  const parted = segments.findIndex((s, i) => s !== own[i])
  const place = open[0] ?? (parted === -1 ? segments.length : parted) - 1
  if (open.length === 0 && !/\d/.test(segments[place] ?? '')) return null
  const upTo = (p: string) => `/${browserPathSegments(p).slice(0, place + 1).join('/')}`
  // A word after it is another view of the same item (`/edit`); a number would be of something inside it.
  if (!browserFramePathFits(upTo(frame), upTo(path)) || !segments.slice(place + 1).every(s => /^[a-z_-]*$/i.test(s))) return null
  const id = segments[place]
  return /^[\w.~-]{1,64}$/.test(id) ? id : null
}

/** The targets the plan's card shows, each with the one write that is done to it. */
export function shownTargets(targets: readonly PlanTarget[], seen: SeenPlaces, frames: ReadonlyArray<Pick<BrowserSkillWrite, 'method' | 'path' | 'fields'>>): ShownTarget[] {
  const out: ShownTarget[] = []
  for (const t of targets) {
    const name = t.name.replace(/\s+/g, ' ').trim()
    if (name.length > NAME_MAX || !pressValueShowable(name)) continue
    // Which write it is of: as the operator says, or the only one it can be. Two it may be of: asked when it comes.
    const of = frames.flatMap((f, i) => (itemOf(f.path, t.path) !== null ? [i] : [])).filter((i, _, all) => (t.write === undefined ? all.length === 1 : i === t.write - 1))
    for (const i of of) {
      const f = frames[i], id = itemOf(f.path, t.path)!
      if (words(name) === id || !seen.names(t.path, name, (a) => { const other = itemOf(f.path, a); return other !== null && other !== id })) continue
      if (out.length < TARGETS_MAX && !out.some(o => o.frame === i + 1 && o.id === id)) {
        out.push({ id, name, frame: i + 1, does: browserSkillWriteDoes(f), address: f.path.replace(/\{[nx]\}/, id), open: browserOpenSegments(f.path).length > 0 })
      }
    }
  }
  return out
}

/**
 * The open parts of a one-off write's address (0-based) that nothing names as what is written to. The run's promise holds values
 * without what they are of (its digests), so an amount or a count could pass for the number of an item; here a value counts
 * - only where the card showed no target of this write (`shown`): the shown ones are the whole of what it writes to;
 * - only while more of the values that may name one (`values`) say it than fields this write carries it in (`used`): the 4
 *   entered as a count is that count.
 * What this run made and what was let go for the frame (`allowed`, digests) counts as ever.
 */
export function unnamedTargets(input: {
  pattern: string
  path: string
  digests: ReadonlyArray<string | null>
  made: ReadonlySet<string>
  allowed: ReadonlySet<string> | undefined
  shown: boolean
  values: ReadonlyArray<{ label: string; value: string }>
  used: (value: string) => number
}): number[] {
  const segments = browserPathSegments(input.path)
  return browserOpenSegments(input.pattern).filter((i) => {
    const id = segments[i] ?? ''
    if (input.made.has(id) || input.allowed?.has(input.digests[i] ?? '')) return false
    if (input.shown) return true
    const named = new Set(input.values.filter(v => browserPromiseValueKey(v.value) === browserPromiseValueKey(id)).map(v => browserPromiseLabelKey(v.label)))
    return named.size <= (named.size > 0 ? input.used(id) : 0)
  })
}

/** The card's words. Two writes that read the same are told apart by their addresses (a POST may delete). */
export const TARGET_WORDS = Object.freeze({
  heading: '書く相手',
  values: (all: readonly ShownTarget[]): string[] => all.map(t => `${t.name}（${/^\d+$/.test(t.id) ? '番号 ' : ''}${t.id}）：${t.does}${all.some(o => o.frame !== t.frame && o.does === t.does) ? ` ${t.address}` : ''}`),
})
