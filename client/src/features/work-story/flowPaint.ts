/**
 * Paints a flow on a canvas: only what is in sight, and words only where they can be read. From far a box shows its number,
 * and a group its words. Words are painted as letters and nothing else: what stands in a story can load or run nothing.
 */
import { arrowAt, FONT, GROUP_HEAD, LINE_HEIGHT, linesOf, type Flow } from './flow'
import type { FlowPlaces, Rect } from './flowPlaces'
import { CHANGE_WORD, counted, numberOf, type StepChange } from './storySteps'

export interface View { scale: number; x: number; y: number }
export interface Size { width: number; height: number }
export interface FlowLook {
  /** Boxes to mark, as what: they came, changed or went. */
  marked: ReadonlyMap<string, StepChange>
  /** Boxes nothing was said at yet. */
  bare: ReadonlySet<string>
  picked: ReadonlySet<string>
}
type Colour = 'surface' | 'surface-sunken' | 'bg' | 'border-control' | 'border-strong' | 'text' | 'text-muted' | 'primary' | 'on-primary' | 'selected-bg' | 'link'
export type Colours = (name: Colour) => string

export const MIN_SCALE = 0.02
export const MAX_SCALE = 2
/** Letters smaller than this on the screen are not painted. */
const READABLE = 8
/** From far, words keep this size on the screen as long as they fit. */
const FAR_LETTERS = 11
const FAMILY = '-apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", "Noto Sans JP", sans-serif'

export function paintFlow(ctx: CanvasRenderingContext2D, flow: Flow, places: FlowPlaces, look: FlowLook, view: View, size: Size, ratio: number, colour: Colours): void {
  const { scale } = view
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, size.width, size.height)
  ctx.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * view.x, ratio * view.y)
  const left = -view.x / scale
  const top = -view.y / scale
  const seen = (r: Rect) => r.x < left + size.width / scale && r.x + r.width > left && r.y < top + size.height / scale && r.y + r.height > top
  const px = 1 / scale
  const near = FONT * scale >= READABLE
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'

  for (const g of flow.groups) {
    const r = places.groups.get(g.at)
    if (!r || !seen(r)) continue
    ctx.fillStyle = colour('surface-sunken')
    ctx.strokeStyle = colour('border-control')
    ctx.lineWidth = px
    ctx.beginPath()
    ctx.roundRect(r.x, r.y, r.width, r.height, 6)
    ctx.fill()
    ctx.stroke()
  }

  paintArrows(ctx, flow, places, seen, px, near, colour)

  for (const box of flow.boxes) {
    const r = places.boxes.get(box.at)
    if (!r || !seen(r)) continue
    const picked = look.picked.has(box.id)
    outline(ctx, r, box.fork)
    ctx.fillStyle = colour(picked ? 'selected-bg' : 'surface')
    ctx.fill()
    const change = look.marked.get(box.id)
    const strong = picked || change !== undefined
    ctx.strokeStyle = colour(strong ? 'primary' : 'border-strong')
    ctx.lineWidth = (strong ? 2 : 1) * px
    // Told apart without colour or words, too: what went is dashed.
    if (change === 'gone') ctx.setLineDash([6 * px, 4 * px])
    ctx.stroke()
    ctx.setLineDash([])
    if (box.holds) { outline(ctx, { x: r.x + 4, y: r.y + 4, width: r.width - 8, height: r.height - 8 }, false); ctx.lineWidth = px; ctx.stroke() }
    paintWords(ctx, box.words, box.holds, r, scale, near, colour)
    const number = numberOf(box.id)
    if (number !== null) paintNumber(ctx, number, r, scale, look.bare.has(box.id), colour)
    if (change) paintChange(ctx, change, r, scale, colour)
  }

  // A group's words last: from far they are what is read, over the boxes.
  for (const g of flow.groups) {
    const r = places.groups.get(g.at)
    if (!r || !seen(r) || r.height * scale < 14) continue
    const letters = Math.max(FONT - 2, FAR_LETTERS * px)
    const far = letters > FONT - 2
    ctx.font = `600 ${letters}px ${FAMILY}`
    ctx.textAlign = 'left'
    const room = r.width - letters
    const mark = r.width * scale < 100 ? '' : '▾ '
    const lines = mark === '' && r.height * scale > 60 ? inTwo(ctx, g.words, room) : [fitted(ctx, `${mark}${g.words}`, room)]
    if (far) {
      ctx.fillStyle = colour('surface-sunken')
      ctx.fillRect(r.x + px, r.y + px, Math.min(r.width - 2 * px, Math.max(...lines.map(l => ctx.measureText(l).width)) + letters), letters * 1.3 * lines.length)
    }
    ctx.fillStyle = colour(far ? 'text' : 'text-muted')
    lines.forEach((line, n) => ctx.fillText(line, r.x + letters * 0.5, r.y + (far ? letters * (0.7 + 1.25 * n) : GROUP_HEAD / 2)))
  }
}

function inTwo(ctx: CanvasRenderingContext2D, words: string, room: number): string[] {
  let end = words.length
  while (end > 1 && ctx.measureText(words.slice(0, end)).width > room) end--
  // A closing mark never starts a line.
  if (/[）」』、。)]/.test(words[end] ?? '') && end > 1) end--
  return end === words.length ? [words] : [words.slice(0, end), fitted(ctx, words.slice(end), room)]
}

function outline(ctx: CanvasRenderingContext2D, r: Rect, fork: boolean): void {
  ctx.beginPath()
  if (!fork) { ctx.roundRect(r.x, r.y, r.width, r.height, 4); return }
  const cut = 14
  ctx.moveTo(r.x + cut, r.y)
  ctx.lineTo(r.x + r.width - cut, r.y)
  ctx.lineTo(r.x + r.width, r.y + r.height / 2)
  ctx.lineTo(r.x + r.width - cut, r.y + r.height)
  ctx.lineTo(r.x + cut, r.y + r.height)
  ctx.lineTo(r.x, r.y + r.height / 2)
  ctx.closePath()
}

function paintWords(ctx: CanvasRenderingContext2D, words: string, holds: number | undefined, r: Rect, scale: number, near: boolean, colour: Colours): void {
  ctx.fillStyle = colour('text')
  const middle = r.x + r.width / 2
  if (near) {
    ctx.font = `${FONT}px ${FAMILY}`
    ctx.textAlign = 'center'
    const lines = linesOf(words)
    const rows = lines.length + (holds ? 1 : 0)
    lines.forEach((line, i) => ctx.fillText(line, middle, r.y + r.height / 2 + (i - (rows - 1) / 2) * LINE_HEIGHT))
    if (holds) { ctx.fillStyle = colour('text-muted'); ctx.font = `${FONT - 3}px ${FAMILY}`; ctx.fillText(`▸ ${counted(holds)}`, middle, r.y + r.height / 2 + ((rows - 1) / 2) * LINE_HEIGHT) }
    return
  }
  const letters = FAR_LETTERS / scale
  if (r.height < letters * 1.15 || r.width * scale < 48) return
  ctx.font = `${letters}px ${FAMILY}`
  ctx.textAlign = 'left'
  ctx.fillText(fitted(ctx, words, r.width - 14 / scale), r.x + 12 / scale, r.y + r.height / 2)
}

/** `words`, cut to `width` with 「…」. */
function fitted(ctx: CanvasRenderingContext2D, words: string, width: number): string {
  if (ctx.measureText(words).width <= width) return words
  let end = Math.max(0, Math.floor(words.length * width / ctx.measureText(words).width))
  while (end > 0 && ctx.measureText(`${words.slice(0, end)}…`).width > width) end--
  return end > 0 ? `${words.slice(0, end)}…` : ''
}

function paintNumber(ctx: CanvasRenderingContext2D, number: string, r: Rect, scale: number, bare: boolean, colour: Colours): void {
  const radius = Math.max(10, Math.min(8 / scale, r.height * 0.6))
  if (radius * scale < 4) return
  ctx.beginPath()
  ctx.arc(r.x, r.y + r.height / 2, radius, 0, Math.PI * 2)
  ctx.fillStyle = colour(bare ? 'surface' : 'primary')
  ctx.fill()
  if (bare) { ctx.strokeStyle = colour('border-strong'); ctx.lineWidth = 1 / scale; ctx.stroke() }
  ctx.fillStyle = colour(bare ? 'text-muted' : 'on-primary')
  ctx.font = `600 ${radius * (number.length > 2 ? 0.85 : 1.1)}px ${FAMILY}`
  ctx.textAlign = 'center'
  ctx.fillText(number, r.x, r.y + r.height / 2)
}

/** The word of the list's badge, on the box's upper right corner. */
function paintChange(ctx: CanvasRenderingContext2D, change: StepChange, r: Rect, scale: number, colour: Colours): void {
  const letters = Math.max(12, Math.min(10 / scale, r.height * 0.5))
  ctx.font = `600 ${letters}px ${FAMILY}`
  const width = ctx.measureText(CHANGE_WORD[change]).width + letters
  if (letters * scale < 8 || width > r.width * 0.7) return
  const high = letters * 1.5
  const x = r.x + r.width - width + letters * 0.5
  ctx.beginPath()
  const y = r.y - high / 2 + 3
  ctx.roundRect(x, y - high / 2, width, high, 4)
  ctx.fillStyle = colour(change === 'added' ? 'primary' : 'surface')
  ctx.fill()
  if (change !== 'added') { ctx.strokeStyle = colour('primary'); ctx.lineWidth = 1 / scale; ctx.stroke() }
  ctx.fillStyle = colour(change === 'added' ? 'on-primary' : 'link')
  ctx.textAlign = 'center'
  ctx.fillText(CHANGE_WORD[change], x + width / 2, y)
}

function paintArrows(ctx: CanvasRenderingContext2D, flow: Flow, places: FlowPlaces, seen: (r: Rect) => boolean, px: number, near: boolean, colour: Colours): void {
  const boxAt = new Map(flow.boxes.map(b => [b.id, b.at]))
  const drawn = flow.arrows.flatMap(({ from, to, words }) => {
    const line = places.arrows.get(arrowAt(boxAt.get(from)!, boxAt.get(to)!))
    if (!line) return []
    const xs = line.points.map(p => p.x)
    const ys = line.points.map(p => p.y)
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    return seen({ x: x - 40, y, width: Math.max(...xs) - x + 80, height: Math.max(...ys) - y + 1 }) ? [{ ...line, words }] : []
  })
  ctx.strokeStyle = colour('text-muted')
  ctx.fillStyle = colour('text-muted')
  ctx.lineWidth = Math.max(1.2, px)
  ctx.beginPath()
  for (const { points } of drawn) {
    ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length - 1; i++) {
      const next = i === points.length - 2 ? points[i + 1] : { x: (points[i].x + points[i + 1].x) / 2, y: (points[i].y + points[i + 1].y) / 2 }
      ctx.quadraticCurveTo(points[i].x, points[i].y, next.x, next.y)
    }
    if (points.length === 2) ctx.lineTo(points[1].x, points[1].y)
  }
  ctx.stroke()
  ctx.beginPath()
  for (const { points } of drawn) {
    const [before, end] = points.slice(-2)
    const turn = Math.atan2(end.y - before.y, end.x - before.x)
    const corner = (side: number) => [end.x - 10 * Math.cos(turn + side), end.y - 10 * Math.sin(turn + side)] as const
    ctx.moveTo(end.x, end.y)
    ctx.lineTo(...corner(0.45))
    ctx.lineTo(...corner(-0.45))
    ctx.closePath()
  }
  ctx.fill()
  if (!near) return
  ctx.font = `${FONT - 2}px ${FAMILY}`
  ctx.textAlign = 'center'
  for (const { words, at } of drawn) {
    if (!words) continue
    const width = ctx.measureText(words).width + 8
    ctx.fillStyle = colour('bg')
    ctx.fillRect(at.x - width / 2, at.y - 11, width, 22)
    ctx.fillStyle = colour('text')
    ctx.fillText(words, at.x, at.y)
  }
}

/** What stands at a point of the screen: a box, or a group's words. */
export function boxAt(flow: Flow, places: FlowPlaces, view: View, at: { x: number; y: number }): { box: string } | { group: string } | null {
  const x = (at.x - view.x) / view.scale
  const y = (at.y - view.y) / view.scale
  const reach = 10
  const inside = (r: Rect | undefined, height = r?.height ?? 0) => r !== undefined && x >= r.x - reach && x <= r.x + r.width && y >= r.y && y <= r.y + height
  const box = flow.boxes.find(b => inside(places.boxes.get(b.at)))
  if (box) return box.holds ? { group: box.id } : { box: box.id }
  const head = Math.max(GROUP_HEAD, (FAR_LETTERS * 1.5) / view.scale)
  // The innermost one: an inner group's words may stand over an outer one's.
  const group = [...flow.groups].reverse().find(g => inside(places.groups.get(g.at), Math.min(head, places.groups.get(g.at)?.height ?? 0)))
  return group ? { group: group.id } : null
}

/** The view nearest `view` that still shows the flow: in the middle across, from the top down, when it fits. */
export function held(view: View, places: Size, size: Size): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale))
  const slack = 0.3
  const along = (at: number, length: number, room: number, fits: (free: number) => number) => {
    const free = room - length * scale
    return free >= 0 ? fits(free) : Math.min(room * slack, Math.max(free - room * slack, at))
  }
  return { scale, x: along(view.x, places.width, size.width, free => free / 2), y: along(view.y, places.height, size.height, () => 0) }
}

/** `view` over other places of the same flow (a box came, a group was opened): `anchor`, or what stood in the middle, stays where it was. */
export function carried(view: View, from: FlowPlaces, to: FlowPlaces, size: Size, anchor?: string): View {
  const at = (places: FlowPlaces, id: string) => places.boxes.get(id) ?? places.groups.get(id)
  const middle = { x: (size.width / 2 - view.x) / view.scale, y: (size.height / 2 - view.y) / view.scale }
  let best = anchor !== undefined && at(from, anchor) && at(to, anchor) ? anchor : null
  if (best === null) {
    let near = Infinity
    for (const [id, r] of from.boxes) {
      const far = Math.hypot(r.x + r.width / 2 - middle.x, r.y + r.height / 2 - middle.y)
      if (far < near && at(to, id)) { near = far; best = id }
    }
  }
  if (best === null) return view
  const a = at(from, best)!
  const b = at(to, best)!
  return { scale: view.scale, x: view.x + (a.x + a.width / 2 - b.x - b.width / 2) * view.scale, y: view.y + (a.y - b.y) * view.scale }
}

export const whole = (places: Size, size: Size): View =>
  held({ scale: Math.min(1, size.width / places.width, size.height / places.height), x: 0, y: 0 }, places, size)

/** Where a flow is first shown: all of it, or its start when it is larger, as large as its width allows and its words can still be read. */
export const start = (places: Size, size: Size): View => {
  const all = whole(places, size)
  if (all.scale >= 0.6) return all
  const scale = Math.min(1, Math.max(size.width / places.width, 0.6))
  return held({ scale, x: (size.width - places.width * scale) / 2, y: 0 }, places, size)
}
export const zoomed = (view: View, by: number, at: { x: number; y: number }): View => {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * by))
  const k = scale / view.scale
  return { scale, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k }
}
