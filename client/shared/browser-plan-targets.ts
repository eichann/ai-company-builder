/**
 * The things a one-off plan will write to, as the person sees them on its card: each by its number and by the name the
 * site shows for it. The operator only points (an address and a name); a target counts only when
 * - the app itself was shown that address, or a link to it, in this preview, and the name stands there word for word (a name
 *   read elsewhere, in a list's row, gives way to the title of the item's own page, when no other page shown has that title);
 * - the address is one of the plan's own write addresses up to its one open part (`/tickets/4` for `/tickets/{n}/reply`):
 *   the same number under any other address is another thing.
 * Anything else is no target: a write to it is asked about when it comes. Pure; what was read stays in main's memory.
 */
import { browserFramePathFits } from '../../shared/core/browser-frame-match'
import { BROWSER_PROMISE_LIMITS, browserOpenSegments, browserPathSegments, browserPromiseLabelKey, browserPromiseValueKey } from '../../shared/core/browser-run-promise'
import type { BrowserPageSnapshot } from './browser-browse'
import { pressValueShowable } from './shown-value'

/** As many as one addition to a run's promise takes, so a card never shows one that is asked about again. */
const TARGETS_MAX = BROWSER_PROMISE_LIMITS.addTargets
const NAME_MAX = 80

/** Where the operator says it will write: the item's own page and the name read there. */
export interface PlanTarget { path: string; name: string }
/** A target the card shows, and the frames (1-based) it is a target of. */
export interface ShownTarget { id: string; name: string; frames: number[] }

/** The operator's list, lenient: a pointer that is none costs its question later, never the plan. */
export const planTargetsOf = (v: unknown): PlanTarget[] => (Array.isArray(v) ? v : []).filter((t): t is PlanTarget =>
  !!t && typeof t === 'object' && typeof (t as PlanTarget).path === 'string' && typeof (t as PlanTarget).name === 'string').map(({ path, name }) => ({ path, name }))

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

/** What the operator was shown in a preview, by address. */
export function createSeenPlaces() {
  const said = new Map<string, Set<string>>()
  const titles = new Map<string, string>()
  const put = (address: string, text: string) => { const at = bare(address); said.set(at, (said.get(at) ?? new Set()).add(words(text))) }
  return {
    saw(page: Pick<BrowserPageSnapshot, 'address' | 'title' | 'text' | 'elements'>): void {
      put(page.address, `${page.title}\n${page.text}`)
      titles.set(bare(page.address), words(page.title))
      for (const e of page.elements) if (e.path) put(e.path, e.name)
    },
    /** The name when it stands at that address word for word, else the page's own title; null: neither tells the item. */
    nameAt(address: string, name: string): string | null {
      const at = bare(address), title = titles.get(at)
      if (words(name) !== '' && [...(said.get(at) ?? [])].some(text => stands(text, words(name)))) return name
      return title && ![...titles].some(([other, t]) => other !== at && t === title) ? title : null
    },
  }
}
export type SeenPlaces = ReturnType<typeof createSeenPlaces>

/** The number of the item an address shows, as a write frame would carry it; null: not one of the frame's items. */
function itemOf(frame: string, address: string): string | null {
  const open = browserOpenSegments(frame)
  // Which of two open parts a number may stand in is not told apart by the promise.
  if (open.length !== 1) return null
  const upTo = (path: string) => `/${browserPathSegments(path).slice(0, open[0] + 1).join('/')}`
  const path = bare(address), rest = browserPathSegments(path).slice(open[0] + 1)
  // A word after it is another view of the same item (`/edit`); a number would be of something inside it.
  if (!browserFramePathFits(upTo(frame), upTo(path)) || !rest.every(s => /^[a-z_-]*$/i.test(s))) return null
  const id = browserPathSegments(path)[open[0]]
  return /^[\w.~-]{1,64}$/.test(id) ? id : null
}

/** The targets the plan's card shows; the same item of several frames is one. */
export function shownTargets(targets: readonly PlanTarget[], seen: SeenPlaces, frames: ReadonlyArray<{ path: string }>): ShownTarget[] {
  const out = new Map<string, ShownTarget>()
  for (const t of targets) {
    const name = seen.nameAt(t.path, t.name)?.replace(/\s+/g, ' ').trim() ?? ''
    if (name === '' || name.length > NAME_MAX || !pressValueShowable(name)) continue
    frames.forEach((f, i) => {
      const id = itemOf(f.path, t.path)
      if (id === null || words(name) === id) return
      const key = `${f.path.split(/\{[nx]\}/, 1)[0]}${id}`
      const had = out.get(key)
      if (had) { if (!had.frames.includes(i + 1)) had.frames.push(i + 1) } else if (out.size < TARGETS_MAX) out.set(key, { id, name, frames: [i + 1] })
    })
  }
  return [...out.values()]
}

/**
 * The open parts of a one-off write's address (0-based) that nothing names as what is written to. The run's promise holds values
 * without what they are of (its digests), so an amount or a count could pass for the number of an item; here a value counts
 * - only where the card showed no target at all (`shown`): the shown ones are the whole of what is written to;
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

/** The card's words. */
export const TARGET_WORDS = Object.freeze({ heading: '書く先', value: (t: Pick<ShownTarget, 'id' | 'name'>) => `${t.name}（番号 ${t.id}）` })
