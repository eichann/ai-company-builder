/**
 * The things a one-off plan will write to, as the person sees them on its card: each by the name the site shows for it, its
 * number, and what is done to it. The operator only points (an address, a name, and which of its writes); a target counts only when
 * - the app itself was shown that address, or a link to it, in this preview, the name stands there word for word, and it is
 *   not another item's as well (the title of its page, or a link to it: a related item named on this one's page);
 * - the address is that write's own up to its one open part (`/tickets/4` for `/tickets/{n}/reply`): the same number under
 *   any other address is another thing, and the same item of another write is another act (answer 4, delete 7);
 * - no `?` stands in the write's address, nor in the page's: which of the words after one says the item is the site's own.
 * A number the person gave whose name is not found so stands on the card without one. A write whose address is spelled out has a
 * row of its own, name or none: the whole address, and where no name is sure, the title of the page whose form sends there and
 * the name as the operator read it. Anything else is no target: a write to it is asked about when it comes. Pure; what was read
 * stays in main's memory.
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
 * A row of the card: what one of the frames (from 1) does, and to what. `id` empty: the row is the address alone, with the titles
 * of the pages whose form sends there and the operator's `reading`. `name` empty: not found. `title`: its page's, where the name
 * was only read in that page's text. `open`: the number is the frame's open part, to be let go. `over`: more than the promise
 * takes at once; counted on the card, and asked about when it comes.
 */
export interface ShownTarget { id: string; name: string; title?: string; reading?: string; frame: number; does: string; address: string; open: boolean; over?: true }
/** Those ［任せる］ lets go: each number the card says, for its one write. */
export const letGo = (t: ShownTarget): boolean => t.open && t.id !== '' && !t.over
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
const whereTo = (to: { path: string; query?: string | null }): string => `${to.path}${to.query ? `?${to.query}` : ''}`
/** The last number an address spells out (`/api/v2` is a version). */
const spelledId = (path: string): string | undefined => browserPathSegments(path).filter(s => /\d/.test(s) && !/^v\d+$/i.test(s)).at(-1)
/** Only the number again under its heading (「番号：4」「No.4」): no name. */
const onlyNumber = (name: string, id: string): boolean => words(name).replace(id, '').replace(/番号|番|号|第|no|id|\P{L}/giu, '') === ''
const deletes = (f: Pick<Frame, 'method' | 'fields'>): boolean => (f.fields._method ?? f.method) === 'DELETE'

/** What the operator was shown in a preview, by address: a page's own words, what names it elsewhere (its title, a link to it), and where its forms send. */
export function createSeenPlaces() {
  /** By their whole address: `/edit?id=12` and `/edit?id=13` are two, and what either says is not of `/edit`. */
  const pages = new Map<string, { text: Set<string>; titles: Set<string>; sends: Set<string> }>(), names = new Map<string, Set<string>>()
  const put = (address: string, text: string) => { const at = whole(address); names.set(at, (names.get(at) ?? new Set()).add(words(text))) }
  const has = (texts: Iterable<string> | undefined, name: string) => [...(texts ?? [])].some(text => stands(text, words(name)))
  return {
    saw({ address, title, text, elements }: Pick<BrowserPageSnapshot, 'address' | 'title' | 'text' | 'elements'>): void {
      const at = pages.get(whole(address)) ?? { text: new Set(), titles: new Set(), sends: new Set() }
      pages.set(whole(address), at)
      at.text.add(words(text))
      at.titles.add(words(title))
      for (const { sends } of elements) if (sends) at.sends.add(whereTo(sends))
      put(address, title)
      for (const e of elements) if (e.path) put(e.path, e.name)
    },
    /**
     * The name stands at that address, and at none that `another` says is a different item's; null: it does not. `title`: that
     * page's, where the name stands in its text alone.
     */
    named(address: string, name: string, another: (address: string) => boolean): { title?: string } | null {
      const at = bare(address), called = has(names.get(at), name)
      if (words(name) === '' || (!called && !has(pages.get(at)?.text, name))) return null
      if ([...names].some(([a, texts]) => another(a) && has(texts, name))) return null
      const title = called ? '' : [...(pages.get(at)?.titles ?? [])].join('、')
      return title === '' ? {} : { title }
    },
    /** The titles of the pages shown whose form sends to that address. */
    titlesOf: (to: string): string[] => [...new Set([...pages.values()].filter(p => p.sends.has(to)).flatMap(p => [...p.titles]))].filter(t => t !== ''),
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
 * The rows of the plan's card, by the order of its writes: each write is on one of them, with its whole address. `given`: the
 * person's own values — a number of theirs the name is not found for stands there without one, for the write the operator names it for.
 */
export function shownTargets(targets: readonly PlanTarget[], seen: SeenPlaces, frames: readonly Frame[], given: ReadonlyArray<{ value: string }> = []): ShownTarget[] {
  const readable = (text: string) => text !== '' && text.length <= NAME_MAX && pressValueShowable(text)
  const nameOf = (t: PlanTarget) => t.name.replace(/\s+/g, ' ').trim()
  const rows = frames.flatMap((f, i): ShownTarget[] => {
    const open = browserOpenSegments(f.path).length > 0, base = { frame: i + 1, does: doesOf(f), open }
    // Whose write it is: as the operator says, or the only one it can be. Two it may be of: asked when it comes.
    const mine = targets.filter(t => (t.write !== undefined ? t.write === i + 1 : frames.length === 1 || (itemOf(f.path, t.path) !== null && frames.filter(o => itemOf(o.path, t.path) !== null).length === 1)))
    const items = new Map<string, ShownTarget>()
    for (const t of mine) {
      const name = nameOf(t), id = itemOf(f.path, t.path)
      if (id === null || items.has(id)) continue
      const found = readable(name) && !onlyNumber(name, id) ? seen.named(t.path, name, (a) => { const other = itemOf(f.path, a); return other !== null && other !== id }) : null
      const address = whereTo({ path: f.path.replace(/\{[nx]\}/, id), query: f.query })
      const reading = f.query && readable(name) ? { reading: name } : {}
      if (found && !f.query) items.set(id, { ...base, id, name, ...(found.title !== undefined && pressValueShowable(found.title) ? { title: found.title } : {}), address })
      else if (open && (found || given.some(v => browserPromiseValueKey(v.value) === browserPromiseValueKey(id)))) items.set(id, { ...base, id, name: '', ...reading, address })
    }
    if (items.size > 0) return [...items.values()]
    // Its address says all the app knows: the rest is the page's title and the operator's word, told as such.
    const address = whereTo(f), title = seen.titlesOf(address).filter(pressValueShowable).join('、'), reading = open ? undefined : mine.map(nameOf).find(readable)
    return [{ ...base, id: '', name: '', ...(title !== '' ? { title } : {}), ...(reading !== undefined ? { reading } : {}), address }]
  })
  // More than are let go at once: those without a sure name keep their row first.
  const items = rows.filter(t => t.open && t.id !== ''), kept = new Set([...items.filter(t => t.name === ''), ...items.filter(t => t.name !== '')].slice(0, TARGETS_MAX))
  return rows.map(t => (items.includes(t) && !kept.has(t) ? { ...t, over: true as const } : t))
}

/**
 * Whether a number the person gave says by itself what this write is to: it is the only write to a numbered item, and no delete. Else the
 * card must have shown which number goes with which act (answer 4, delete 7).
 */
export const numberSaysItself = (frame: Frame, frames: readonly Frame[]): boolean =>
  !deletes(frame) && frames.filter(f => browserOpenSegments(f.path).length > 0 || !!f.query || spelledId(f.path) !== undefined).length < 2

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

const cutTitle = (title: string) => (title.length > 60 ? `${title.slice(0, 60)}…` : title)
/** The card's words. Every row says its whole address: what is done there may be told by it alone (a POST may delete). */
export const TARGET_WORDS = Object.freeze({
  heading: '書く先',
  values: (all: readonly ShownTarget[]): string[] => {
    const over = all.filter(t => t.over).length
    return [...all.filter(t => !t.over).map((t) => {
      const number = `${/^\d+$/.test(t.id) ? '番号 ' : ''}${t.id}`
      if (t.id !== '' && t.name !== '') return `${t.name}（${number}${t.title !== undefined ? `。ページの題：${cutTitle(t.title)}` : ''}）：${t.does} ${t.address}`
      const told = [...(t.title !== undefined ? [`開いたページの題：${cutTitle(t.title)}`] : []), ...(t.reading !== undefined ? [`AI の読み：${t.reading}`] : [])]
      if (t.id !== '') return `${number}（${['名前は確かめられていません', ...told].join('。')}）：${t.does} ${t.address}`
      return `${t.does}：${t.address.replace(/\{[nx]\}/g, '（番号）')}${told.length > 0 ? `（${told.join('。')}）` : ''}`
    }), ...(over > 0 ? [`ほか ${over} 件（送る前に、1件ずつ聞きます）`] : [])]
  },
})
