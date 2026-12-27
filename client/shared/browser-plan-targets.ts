/**
 * The things a one-off plan will write to, as the person sees them on its card: each by the name the site shows for it, its
 * number, and what is done to it. The operator only points (an address, a name, and which of its writes); a target counts only when
 * - the app itself was shown that address, or a link to it, in this preview, the name stands there word for word, and it is
 *   not another item's as well (the title of its page, or a link to it: a related item named on this one's page);
 * - the address is that write's own up to its one open part (`/tickets/4` for `/tickets/{n}/reply`): the same number under
 *   any other address is another thing, and the same item of another write is another act (answer 4, delete 7);
 * - where a number stands after the write's `?`, it is the page whose own form writes there and nowhere else (`?id=13`).
 * A number the person gave whose name is not found so stands on the card without one. Anything else is no target: a write to it
 * is asked about when it comes. Pure; what was read stays in main's memory.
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
/**
 * A target the card shows: what one of the frames (from 1) does to it. `name` empty: not found. `title`: its page's, where the name
 * was only read in that page's text. `open`: the number is the frame's open part, to be let go.
 */
export interface ShownTarget { id: string; name: string; title?: string; frame: number; does: string; address: string; open: boolean }
type Frame = Pick<BrowserSkillWrite, 'method' | 'path' | 'fields'> & { query?: string | null }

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
const whole = (address: string) => address.split('#', 1)[0]
const numbered = (query: string | null | undefined): boolean => (query ?? '').split('&').some(p => /\d/.test(p.slice(p.indexOf('=') + 1)))
/** The last number an address spells out (`/api/v2` is a version). */
const spelledId = (path: string): string | undefined => browserPathSegments(path).filter(s => /\d/.test(s) && !/^v\d+$/i.test(s)).at(-1)
/** Only the number again under its heading (「番号：4」「No.4」): no name. */
const onlyNumber = (name: string, id: string): boolean => words(name).replace(id, '').replace(/番号|番|号|第|no|id|\P{L}/giu, '') === ''
const deletes = (f: Pick<Frame, 'method' | 'fields'>): boolean => (f.fields._method ?? f.method) === 'DELETE'

/** What the operator was shown in a preview, by address: a page's own words, what names it elsewhere (its title, a link to it), and where its forms send. */
export function createSeenPlaces() {
  /** Pages by their whole address, what follows the `?` too: `/edit?id=12` and `/edit?id=13` are two. */
  const pages = new Map<string, { text: Set<string>; titles: Set<string>; sends: Set<string> }>(), names = new Map<string, Set<string>>()
  const put = (address: string, text: string) => { const at = whole(address); names.set(at, (names.get(at) ?? new Set()).add(words(text))) }
  const has = (texts: Iterable<string> | undefined, name: string) => [...(texts ?? [])].some(text => stands(text, words(name)))
  const page = (address: string) => pages.get(whole(address))
  return {
    saw({ address, title, text, elements }: Pick<BrowserPageSnapshot, 'address' | 'title' | 'text' | 'elements'>): void {
      const at = page(address) ?? { text: new Set(), titles: new Set(), sends: new Set() }
      pages.set(whole(address), at)
      at.text.add(words(text))
      at.titles.add(words(title))
      for (const { sends } of elements) if (sends) at.sends.add(`${sends.path}?${sends.query ?? ''}`)
      put(address, title)
      for (const e of elements) if (e.path) put(e.path, e.name)
    },
    /**
     * The name stands at that address — on each page seen there — and at none that `another` says is a different item's. What a
     * page with a number after its `?` says may be of that number: it names nothing here. Null: it does not. `title`: that page's, where the name stands in its text alone.
     */
    named(address: string, name: string, another: (address: string) => boolean): { title?: string } | null {
      if (words(name) === '') return null
      const its = ([a]: [string, unknown]) => bare(a) === bare(address) && !numbered(a.split('?')[1])
      const here = [...pages].filter(its), told = [...names].filter(its)
      const called = told.some(([, texts]) => has(texts, name))
      if (!called && !here.some(([, p]) => has(p.text, name))) return null
      if (here.length > 1 && !here.every(([a, p]) => has(p.text, name) || has(names.get(a), name))) return null
      if ([...names].some(([a, texts]) => another(a) && has(texts, name))) return null
      const title = called ? '' : [...new Set(here.flatMap(([, p]) => [...p.titles]))].join('、')
      return title === '' ? {} : { title }
    },
    /** The same of the one page whose form sends to `to` and to no other `?` of that address (a list with a button per row is none). */
    namedByForm(to: string, name: string): { title?: string } | null {
      const from = [...pages].filter(([, p]) => p.sends.has(to)), at = `${bare(to)}?`
      if (words(name) === '' || from.length !== 1 || [...from[0][1].sends].some(s => s.startsWith(at) && s !== to)) return null
      const [address, p] = from[0], called = has(names.get(address), name)
      if (!called && !has(p.text, name)) return null
      // Another page whose form writes to another of them has the name too: a title every page has.
      if ([...pages].some(([a, o]) => a !== address && [...o.sends].some(s => s.startsWith(at) && s !== to) && has([...o.titles, ...(names.get(a) ?? [])], name))) return null
      const title = called ? '' : [...p.titles].join('、')
      return title === '' ? {} : { title }
    },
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

/**
 * The targets the plan's card shows, each with the one write that is done to it. `given`: the person's own values — a number of theirs
 * the name is not found for stands there without one, for the write the operator names it for.
 */
export function shownTargets(targets: readonly PlanTarget[], seen: SeenPlaces, frames: readonly Frame[], given: ReadonlyArray<{ value: string }> = []): ShownTarget[] {
  const out: ShownTarget[] = []
  const add = (i: number, id: string, name: string, title?: string) => {
    if (out.length >= TARGETS_MAX || out.some(o => o.frame === i + 1 && o.id === id)) return
    const f = frames[i], open = browserOpenSegments(f.path).length > 0
    out.push({ id, name, ...(title !== undefined && pressValueShowable(title) ? { title } : {}), frame: i + 1, does: doesOf(f), address: `${f.path.replace(/\{[nx]\}/, id)}${f.query ? `?${f.query}` : ''}`, open })
  }
  for (const t of targets) {
    const name = t.name.replace(/\s+/g, ' ').trim(), showable = name.length <= NAME_MAX && pressValueShowable(name)
    const mine = (f: Frame) => (numbered(f.query) ? browserOpenSegments(f.path).length === 0 : itemOf(f.path, t.path) !== null)
    // Which write it is of: as the operator says, or the only one it can be. Two it may be of: asked when it comes.
    for (const i of frames.flatMap((f, i) => (mine(f) ? [i] : [])).filter((i, _, all) => (t.write === undefined ? all.length === 1 : i === t.write - 1))) {
      const f = frames[i]
      if (numbered(f.query)) {
        // Which of the numbers after the `?` is the item's is the site's own to say: the page its form is on. None: they stand on the card as they are.
        const found = showable ? seen.namedByForm(`${f.path}?${f.query}`, name) : null
        if (found) add(i, f.query!, name, found.title)
        continue
      }
      const id = itemOf(f.path, t.path)!
      const found = showable && !onlyNumber(name, id) ? seen.named(t.path, name, (a) => { const other = itemOf(f.path, a); return other !== null && other !== id }) : null
      if (found) add(i, id, name, found.title)
      else if (given.some(v => browserPromiseValueKey(v.value) === browserPromiseValueKey(id))) add(i, id, '')
    }
  }
  // A number the plan spells out is on the card whatever the operator said of it: nothing asks about it when it comes.
  frames.forEach((f, i) => {
    const id = browserOpenSegments(f.path).length === 0 && !numbered(f.query) ? spelledId(f.path) : undefined
    if (id !== undefined && !out.some(o => o.frame === i + 1)) add(i, id, '')
  })
  return out
}

/**
 * Whether a number the person gave says by itself what this write is to: it is the only write to a numbered item, and no delete. Else the
 * card must have shown which number goes with which act (answer 4, delete 7).
 */
export const numberSaysItself = (frame: Frame, frames: readonly Frame[]): boolean =>
  !deletes(frame) && frames.filter(f => browserOpenSegments(f.path).length > 0 || numbered(f.query) || spelledId(f.path) !== undefined).length < 2

/**
 * The open parts of a one-off write's address (0-based) that nothing names as what is written to. The run's promise holds values
 * without what they are of (its digests), so an amount or a count could pass for the number of an item; here a value counts
 * - only where the card showed no target of this write (`shown`): the shown ones are the whole of what it writes to, and
 *   where the number alone says which write it is for (`numberSaysItself`; else the caller passes `shown`);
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

/** What a one-off write does, for the row of one item: a POST is only 「送る」, with its address beside it (it may delete). */
export const doesOf = (f: Frame): string => (deletes(f) || f.fields._method || f.method !== 'POST' ? browserSkillWriteDoes(f) : '送る')

/** The card's words. A plain send, and two writes that read the same, are told by their addresses. */
export const TARGET_WORDS = Object.freeze({
  heading: '書く相手',
  values: (all: readonly ShownTarget[]): string[] => all.map((t) => {
    const number = `${/^\d+$/.test(t.id) ? '番号 ' : ''}${t.id}`
    const who = t.name === '' ? `${number}（名前は確かめられていません）` : `${t.name}（${number}${t.title !== undefined ? `。ページの題：${t.title.length > 60 ? `${t.title.slice(0, 60)}…` : t.title}` : ''}）`
    return `${who}：${t.does}${t.does === '送る' || all.some(o => o.frame !== t.frame && o.does === t.does) ? ` ${t.address}` : ''}`
  }),
})
