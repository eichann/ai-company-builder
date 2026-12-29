/**
 * The picture on the card of a write about to be sent: the part of the site's own page where the AI filled fields, so the
 * person sees which value stands in which field — by the page itself, never by a name code or the AI gives a field.
 *
 * Here is what does not need a window: where the fields stand (`BROWSER_FILLED_PLACES_SCRIPT`, in the isolated world; no
 * value is read), what part of the page is taken (`filledPicturePlan`), and what is painted on the pixels before they are
 * kept (`paintFilledPicture`): a cover over every field that holds a secret, by the card's own two rules, and over what
 * cannot be looked into; a line around the fields the AI filled.
 *
 * It is what the page shows, not what is sent: the card's rows are that, and stand beside it. A secret the page itself
 * writes out as plain words, or draws, is on it as it is on the person's own screen. It goes to the person's card alone, in
 * memory (work-cards.ts): never the operator, the consultation AI, a log, the disk or the server.
 */
import { isSecretFieldName } from '../../shared/core/browser-recording'
import { FIELD_HEADING_OF } from './browser-browse-script'
import { readBrowserStopScreen, type BrowserStopScreen } from './browser-operator-trail'

/** x, y, width, height in the page's own pixels, from the viewport's corner. */
export type PageBox = readonly [number, number, number, number]
export interface FilledPlaces {
  view: readonly [number, number]
  scroll: readonly [number, number]
  /** The fields the AI put something in. `box` null: it holds something else by now, or is not to be seen. `around`: it with its words. */
  fields: ReadonlyArray<{ name: string; box: PageBox | null; around: PageBox | null }>
  /** What is covered, wherever it stands. */
  covers: readonly PageBox[]
}
export interface FilledPicturePlan {
  view: FilledPlaces['view']
  part: PageBox
  /** Some of it is off the screen: the page is drawn past its viewport for it. */
  beyond: boolean
  lines: readonly PageBox[]
  covers: readonly PageBox[]
  /** Fields the AI filled that are not on it. */
  missing: number
}
/** Null: the AI filled nothing this write sends. `failed`: it did, and no picture could be made. */
export type FilledPicture = { screen: BrowserStopScreen; missing: number } | 'failed' | null

export const FILLED_PICTURE_LIMITS = Object.freeze({
  /** In all: the card never waits longer for it. */
  ms: 3_000, width: 1280, height: 2_400,
  /** How far from a field its words are taken in (left, above, right, below), and the edge around all. */
  reach: [280, 80, 160, 40] as const, edge: 12, elements: 50_000, quality: 80,
})
const L = FILLED_PICTURE_LIMITS

export const FILLED_PICTURE_WORDS = Object.freeze({
  alt: '入力した画面',
  larger: '大きく見る',
  line: (missing: number) => `青い枠が、AI が入れた所です。押すと大きく見られます。${missing > 0 ? `ほか ${missing} か所は写っていません。` : ''}`,
  failed: '入力した画面は写せませんでした。',
})

/** Every field and frame of the page as it stands, into `hidden`; `left` below 0: too large to look all of it over. Needs `box`, `headingOf`, `words`, `clean`. */
export const SECRET_PLACES_WALK = `const hidden = []
  let left = ${L.elements}
  const walk = root => {
    for (const el of root.querySelectorAll('*')) {
      if (--left < 0) return
      if (el.shadowRoot) walk(el.shadowRoot)
      const tag = el.localName
      if (['iframe', 'frame', 'object', 'embed'].includes(tag)) { hidden.push({ whole: true, names: [], box: box(el) }); continue }
      if (!['input', 'textarea', 'select'].includes(tag)) continue
      const type = (el.type || '').toLowerCase(), auto = (el.getAttribute('autocomplete') || '').toLowerCase()
      if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue
      hidden.push({ whole: type === 'password' || /password|one-time-code|\\bcc-/.test(auto), box: box(el), names: [el.getAttribute('name'), el.id, headingOf(el), el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title'), ...Array.from(el.labels || []).map(words)].map(clean).filter(Boolean) })
    }
  }
  walk(document)`

/** Of what `SECRET_PLACES_WALK` found, what is covered; null when any of it is out of shape. */
export function secretCovers(found: unknown): PageBox[] | null {
  if (!Array.isArray(found) || !found.every(h => isMap(h) && typeof h.whole === 'boolean' && numbers(h.box, 4) && Array.isArray(h.names) && h.names.every(n => typeof n === 'string'))) return null
  const hidden = found as Array<{ whole: boolean; names: string[]; box: number[] }>
  return hidden.filter(h => (h.whole || h.names.some(isSecretFieldName)) && h.box[2]! > 0 && h.box[3]! > 0).map(h => h.box as unknown as PageBox)
}

/** `{ view, scroll, fields, hidden }` as JSON; null: the page is too large to look all of it over. */
export const BROWSER_FILLED_PLACES_SCRIPT = `(() => {${FIELD_HEADING_OF}
  const box = el => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height] }
  const up = el => el.parentElement || (el.getRootNode() && el.getRootNode().host) || null
  // What the boxes around it leave to be seen.
  const seen = el => {
    const style = getComputedStyle(el)
    if (style.visibility === 'hidden' || style.display === 'none') return null
    const [x, y, w, h] = box(el)
    let l = x, t = y, r = x + w, b = y + h
    for (let p = up(el); p && p !== document.body && p !== document.documentElement; p = up(p)) {
      const s = getComputedStyle(p)
      if (s.overflowX === 'visible' && s.overflowY === 'visible') continue
      const [px, py, pw, ph] = box(p)
      l = Math.max(l, px); t = Math.max(t, py); r = Math.min(r, px + pw); b = Math.min(b, py + ph)
    }
    // Most of it: a sliver of a field at a scrolled box's edge shows nobody what it holds.
    return r - l >= Math.max(8, w * 0.9) && b - t >= Math.max(8, h * 0.6) ? [l, t, r - l, b - t] : null
  }
  const fields = (window.__acbEntered ? window.__acbEntered.standing() : []).map(({ el, holds }) => {
    // A tick box the page draws itself stands where its label does.
    const at = (holds && (seen(el) || (el.labels && el.labels[0] && seen(el.labels[0])))) || null
    let p = at ? up(el) : null
    for (let i = 0; p && i < 6 && !words(p); i++) p = up(p)
    return { name: el.getAttribute('name') || el.id || '', box: at, around: p ? box(p) : null }
  })
  if (fields.length === 0) return JSON.stringify({ view: [innerWidth, innerHeight], scroll: [scrollX, scrollY], fields, hidden: [] })
  ${SECRET_PLACES_WALK}
  return left < 0 ? null : JSON.stringify({ view: [innerWidth, innerHeight], scroll: [scrollX, scrollY], fields, hidden })
})()`

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const numbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x))
const boxOrNull = (v: unknown): v is number[] | null => v === null || numbers(v, 4)

/** Null when any of it is out of shape: nothing is covered by guess. */
export function readFilledPlaces(text: unknown): FilledPlaces | null {
  let v: unknown
  try { v = typeof text === 'string' ? JSON.parse(text) : null } catch { return null }
  if (!isMap(v) || !numbers(v.view, 2) || v.view[0] <= 0 || v.view[1] <= 0 || !numbers(v.scroll, 2) || !Array.isArray(v.fields) || !Array.isArray(v.hidden)) return null
  if (!v.fields.every(f => isMap(f) && typeof f.name === 'string' && boxOrNull(f.box) && boxOrNull(f.around))) return null
  const covers = secretCovers(v.hidden)
  return covers && {
    view: [v.view[0], v.view[1]], scroll: [v.scroll[0], v.scroll[1]], fields: v.fields as FilledPlaces['fields'],
    covers,
  }
}

/**
 * The fields inside the page's closed parts (closed shadow roots), which no script of the page's own document can look
 * into: every one is covered, whatever it is. From DevTools' `DOM.getDocument` with `pierce`; null when that is no tree.
 */
export function closedFieldNodes(root: unknown): number[] | null {
  const found: number[] = []
  let whole = true
  const walk = (v: unknown, closed: boolean): void => {
    if (!isMap(v)) { whole = false; return }
    const tag = String(v.localName ?? '')
    if (closed && ['input', 'textarea', 'select', 'iframe', 'frame', 'object', 'embed'].includes(tag)) {
      if (typeof v.backendNodeId === 'number') found.push(v.backendNodeId)
      else whole = false
      return
    }
    for (const child of Array.isArray(v.children) ? v.children : []) walk(child, closed)
    // The browser's own parts of a field are not the page's.
    for (const r of Array.isArray(v.shadowRoots) ? v.shadowRoots : []) if (!isMap(r) || r.shadowRootType !== 'user-agent') walk(r, closed || !isMap(r) || r.shadowRootType !== 'open')
  }
  walk(root, false)
  return whole ? found : null
}
/** The box around `DOM.getBoxModel`'s border; null when it gave none. */
export function borderBox(answer: unknown): PageBox | null {
  const border = isMap(answer) && isMap(answer.model) ? answer.model.border : null
  if (!numbers(border, 8)) return null
  const xs = border.filter((_, i) => i % 2 === 0), ys = border.filter((_, i) => i % 2 === 1)
  return joined([[Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]])
}

const overlap = (a: PageBox, b: PageBox): PageBox | null => {
  const x = Math.max(a[0], b[0]), y = Math.max(a[1], b[1]), r = Math.min(a[0] + a[2], b[0] + b[2]), t = Math.min(a[1] + a[3], b[1] + b[3])
  return r > x && t > y ? [x, y, r - x, t - y] : null
}
const joined = (all: readonly PageBox[]): PageBox => {
  const x = Math.min(...all.map(b => b[0])), y = Math.min(...all.map(b => b[1]))
  return [x, y, Math.max(...all.map(b => b[0] + b[2])) - x, Math.max(...all.map(b => b[1] + b[3])) - y]
}
const grown = (b: PageBox, [l, t, r, d]: readonly [number, number, number, number]): PageBox => [b[0] - l, b[1] - t, b[2] + l + r, b[3] + t + d]

/** Where a field's words are looked for: in the element that holds it and them, or all about it where its page places each by itself. */
const wordsOf = (box: PageBox, around: PageBox | null): PageBox => {
  const near = grown(box, L.reach)
  const holds = around && around[0] <= box[0] && around[1] <= box[1] && around[0] + around[2] >= box[0] + box[2] && around[1] + around[3] >= box[1] + box[3]
  return (holds && overlap(around, near)) || near
}
/**
 * What part of the page is taken. `sent`: the names the held write carries — a field of another form on the page, whose
 * name it does not have, is left out; one with no name stays. Past the viewport only with nothing to cover in it: a page
 * drawn larger may lay itself out again, and a cover would then stand beside what it covers.
 */
export function filledPicturePlan(places: FilledPlaces, sent: ReadonlySet<string>): FilledPicturePlan | 'failed' | null {
  const known = places.fields.some(f => f.name !== '' && sent.has(f.name))
  const fields = places.fields.filter(f => !known || f.name === '' || sent.has(f.name))
  if (fields.length === 0) return null
  const there = fields.flatMap(f => (f.box ? [{ box: f.box, around: f.around }] : []))
  if (there.length === 0) return 'failed'
  const all = grown(joined(there.flatMap(({ box, around }) => [box, wordsOf(box, around)])), [L.edge, L.edge, L.edge, L.edge])
  const view: PageBox = [0, 0, places.view[0], places.view[1]]
  const inView = overlap(all, view)
  // The page's own start; never wider than the viewport, never taller than one picture holds.
  const page: PageBox = [-places.scroll[0], -places.scroll[1], places.scroll[0] + places.view[0], Number.MAX_SAFE_INTEGER]
  const whole = overlap(all, page)
  const beyond = !!whole && !!inView && (whole[2] - inView[2] > 1 || whole[3] - inView[3] > 1) || !inView
  const free = whole && !places.covers.some(c => overlap(c, whole))
  const part = beyond && free ? [whole[0], whole[1], whole[2], Math.min(whole[3], L.height)] as PageBox : inView
  if (!part) return 'failed'
  const lines = there.map(f => f.box).filter(b => { const o = overlap(b, part); return !!o && o[2] >= b[2] * 0.9 && o[3] >= b[3] * 0.6 })
  if (lines.length === 0) return 'failed'
  return { view: places.view, part, beyond: part !== inView, lines, covers: places.covers.filter(c => overlap(c, part)), missing: fields.length - lines.length }
}

/** BGRA, as Chromium hands a bitmap out: the covers' grey and the app's pale blue (`--blue-400`). */
const COVER = [0x7a, 0x71, 0x71, 0xff] as const
const LINE = [0xea, 0xb0, 0x6c, 0xff] as const

/** Paints the covers, then the lines, on the picture's own pixels (`width` × `height`, of `part`), before anything is made smaller. */
export function paintFilledPicture(bitmap: Uint8Array, width: number, height: number, plan: Pick<FilledPicturePlan, 'part' | 'lines' | 'covers'>): void {
  const scale = width / plan.part[2]
  const fill = (x0: number, y0: number, x1: number, y1: number, c: readonly number[]) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) bitmap.set(c, (y * width + x) * 4)
  }
  // Outwards to whole pixels, `by` more on every side.
  const edges = (b: PageBox, by: number) => [
    Math.floor((b[0] - plan.part[0]) * scale) - by, Math.floor((b[1] - plan.part[1]) * scale) - by,
    Math.ceil((b[0] + b[2] - plan.part[0]) * scale) + by, Math.ceil((b[1] + b[3] - plan.part[1]) * scale) + by,
  ] as const
  const thick = Math.max(2, Math.round(2 * scale))
  for (const c of plan.covers) fill(...edges(c, thick), COVER)
  for (const b of plan.lines) {
    const [x0, y0, x1, y1] = edges(b, thick)
    fill(x0, y0, x1, y0 + thick, LINE); fill(x0, y1 - thick, x1, y1, LINE)
    fill(x0, y0, x0 + thick, y1, LINE); fill(x1 - thick, y0, x1, y1, LINE)
  }
}

/** The picture as the card's window is handed it: exact keys, or null (the card stands without it). */
export function readFilledPicture(v: unknown): Exclude<FilledPicture, null> | null {
  if (v === 'failed') return v
  if (!isMap(v) || Object.keys(v).length !== 2 || !Number.isSafeInteger(v.missing) || (v.missing as number) < 0) return null
  const screen = readBrowserStopScreen(v.screen)
  return screen && { screen, missing: v.missing as number }
}
