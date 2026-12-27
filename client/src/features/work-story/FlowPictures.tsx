/**
 * The flow of a 「仕事の説明」 as a picture to move about in: grab it or use two fingers, pinch or ⌘ and the wheel to come closer,
 * press a box for its explanation, open and close a group. With `base`, the flow before stands beside it: both show the same
 * place at the same size, because the two are placed as one (flow.ts `sizesOf`).
 *
 * A canvas has no words to read out, search or copy: every word of it stands in the explanations beside it.
 */
import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { CornersOut, Minus, Plus } from '@phosphor-icons/react'
import { useEventListener } from '../../shared/hooks/useEventListener'
import { Button } from '../../shared/ui/primitives'
import { flowOf, groupsAround, sizesOf, withClosed, type Flow } from './flow'
import type { StepChange } from './storySteps'
import { boxAt, carried, held, paintFlow, start, whole, zoomed, type Colours, type FlowLook, type Size, type View } from './flowPaint'
import type { FlowPlaces } from './flowPlaces'
import { placingOf, watchPlacing } from './flowPlacing'

export interface FlowPicturesProps {
  flow: string
  base?: string
  /** What stands over each of the two. */
  names: { before: string; now: string }
  title: string
  /** What changed at a box, in each picture. */
  marked: { now: ReadonlyMap<string, StepChange>; before: ReadonlyMap<string, StepChange> }
  bare: ReadonlySet<string>
  /** The groups drawn as one box. */
  closed: ReadonlySet<string>
  onClosed: (closed: ReadonlySet<string>) => void
  /** The box or group pointed at from outside, with the ones it was or became; `show`: bring it into sight. */
  picked: { ids: ReadonlySet<string>; show: string | null }
  onPick: (box: string) => void
  onGroup: (group: string) => void
  isDark: boolean
}

export function FlowPictures({ flow, base, names, title, marked, bare, closed, onClosed, picked, onPick, onGroup, isDark }: FlowPicturesProps) {
  const now = useMemo(() => flowOf(flow), [flow])
  const before = useMemo(() => (base === undefined ? undefined : flowOf(base)), [base])
  const groups = useMemo(() => new Set([...now.groups, ...(before?.groups ?? [])].map(g => g.id)), [now, before])
  const drawn = useMemo(() => withClosed(now, closed), [now, closed])
  const drawnBefore = useMemo(() => before && withClosed(before, closed), [before, closed])
  const places = usePlaces(drawn, drawnBefore)

  const [size, setSize] = useState<Size>({ width: 0, height: 0 })
  const [at, setAt] = useState<{ view: View; places: FlowPlaces; anchor?: string; shown: object | null } | null>(null)
  if (now.boxes.length === 0) {
    return <p className="p-4 text-text-muted">{flow.trim() === '' ? '図は、話が進むと出ます' : '図を読めませんでした。聞いたことは、残っています'}</p>
  }
  if (places === 'failed') return <p className="p-4 text-text-muted">図を描けませんでした。聞いたことは、残っています</p>

  const viewOf = (p: FlowPlaces): View => {
    const view = at === null ? start(p, size) : held(at.places === p ? at.view : carried(at.view, at.places, p, size, at.anchor), p, size)
    const one = picked.show === null || at?.shown === picked ? undefined : [drawn, drawnBefore].flatMap(f => [...(f?.boxes ?? []), ...(f?.groups ?? [])]).find(b => b.id === picked.show)?.at
    const box = one === undefined ? undefined : p.boxes.get(one) ?? p.groups.get(one)
    return box ? held(inSight(view, box, size), p, size) : view
  }
  const view = places && size.width > 0 ? viewOf(places) : null
  const move = (next: (view: View) => View, anchor?: string): boolean => {
    if (!places || !view) return false
    const to = held(next(view), places, size)
    if (anchor === undefined && to.scale === view.scale && to.x === view.x && to.y === view.y) return false
    setAt({ view: to, places, anchor, shown: picked })
    return true
  }
  const press = (what: ReturnType<typeof boxAt>) => {
    if (what === null) return
    if ('box' in what) { onPick(what.box); return }
    move(v => v, [now, before].flatMap(f => f?.groups ?? []).find(g => g.id === what.group)?.at)
    onGroup(what.group)
  }
  const toEvery = (next: ReadonlySet<string>) => { onClosed(next); setAt(null) }
  const middle = { x: size.width / 2, y: size.height / 2 }
  const withGroup = (boxes: ReadonlySet<string>, of: Flow): ReadonlySet<string> => new Set([...boxes, ...[...boxes].flatMap(b => groupsAround(of, b))])
  // A group with a change in it is changed.
  const changedIn = (marks: ReadonlyMap<string, StepChange>, of: Flow): ReadonlyMap<string, StepChange> => new Map([...[...marks.keys()].flatMap(b => groupsAround(of, b)).map(g => [g, 'changed'] as const), ...marks])
  const pane = (of: Flow, whose: Flow, marks: ReadonlyMap<string, StepChange>, label: string, measured: boolean) => (
    <FlowCanvas flow={of} places={places} view={view} size={size} onSize={measured ? setSize : undefined} label={label} isDark={isDark}
      look={{ marked: changedIn(marks, whose), bare: whose === now ? bare : new Set(), picked: withGroup(picked.ids, whose) }} onMove={move} onPress={press} />
  )
  return (
    <div className="relative flex h-full min-h-0 flex-col" data-story-flow>
      <div className="flex min-h-0 flex-1 gap-3">
        {before && drawnBefore && <figure className="m-0 flex min-w-0 flex-1 flex-col"><figcaption className="mb-1 text-small text-text-muted">{names.before}</figcaption>{pane(drawnBefore, before, marked.before, `${title}の流れの図（${names.before}）`, false)}</figure>}
        <figure className="m-0 flex min-w-0 flex-1 flex-col">{before && <figcaption className="mb-1 text-small text-text-muted">{names.now}</figcaption>}{pane(drawn, now, marked.now, before ? `${title}の流れの図（${names.now}）` : `${title}の流れの図`, true)}</figure>
      </div>
      <div className="mt-2 flex justify-end gap-1">
        {groups.size > 0 && <Button size="sm" onClick={() => toEvery(closed.size > 0 ? new Set() : groups)}>{closed.size > 0 ? '全部開く' : '全部たたむ'}</Button>}
        <Button size="sm" aria-label="小さくする" title="小さくする" onClick={() => move(v => zoomed(v, 1 / 1.4, middle))}><Minus size={14} /></Button>
        <Button size="sm" aria-label="大きくする" title="大きくする" onClick={() => move(v => zoomed(v, 1.4, middle))}><Plus size={14} /></Button>
        <Button size="sm" onClick={() => places && move(() => whole(places, size))}><CornersOut size={14} aria-hidden />全体を見る</Button>
      </div>
    </div>
  )
}

/** The places of what is drawn; while new ones are worked out, `null` only the first time. */
function usePlaces(flow: Flow, before: Flow | undefined): FlowPlaces | null | 'failed' {
  const key = useMemo(() => JSON.stringify(sizesOf(flow, ...(before ? [before] : []))), [flow, before])
  const placing = useSyncExternalStore(useCallback(onChange => watchPlacing(key, onChange), [key]), () => placingOf(key))
  const last = useRef<FlowPlaces | null>(null)
  if (typeof placing === 'object') last.current = placing
  return placing === 'placing' ? last.current : placing
}

/** `view` moved only as far as it takes to see the box. */
function inSight(view: View, box: { x: number; y: number; width: number; height: number }, size: Size): View {
  const margin = 24
  const scale = Math.max(view.scale, 0.6)
  const v = scale === view.scale ? view : zoomed(view, scale / view.scale, { x: size.width / 2, y: size.height / 2 })
  const along = (at: number, from: number, length: number, room: number) =>
    // What is larger than the picture shows from its start.
    at + (length * scale > room - 2 * margin || at + from * scale < margin ? margin - (at + from * scale) : -Math.max(0, at + (from + length) * scale - (room - margin)))
  return { scale, x: along(v.x, box.x, box.width, size.width), y: along(v.y, box.y, box.height, size.height) }
}

function FlowCanvas({ flow, places, view, size, look, label, isDark, onSize, onMove, onPress }: {
  flow: Flow; places: FlowPlaces | null; view: View | null; size: Size; look: FlowLook; label: string; isDark: boolean
  onSize?: (size: Size) => void; onMove: (next: (view: View) => View) => boolean; onPress: (what: ReturnType<typeof boxAt>) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const grabbed = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const watching = useRef<ResizeObserver | null>(null)
  const room = useCallback((element: HTMLDivElement | null) => {
    watching.current?.disconnect()
    if (!element || !onSize) return
    watching.current = new ResizeObserver(([entry]) => onSize({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) }))
    watching.current.observe(element)
  }, [onSize])

  useLayoutEffect(() => {
    const element = canvas.current
    const ctx = element?.getContext('2d')
    if (!element || !ctx || !places || !view) return
    const ratio = window.devicePixelRatio
    // Setting the size empties the canvas, so only when it is another.
    if (element.width !== Math.round(size.width * ratio)) element.width = Math.round(size.width * ratio)
    if (element.height !== Math.round(size.height * ratio)) element.height = Math.round(size.height * ratio)
    paintFlow(ctx, flow, places, look, view, size, ratio, coloursOf(isDark))
  })

  useEventListener<WheelEvent>(useCallback(() => canvas.current, []), 'wheel', event => {
    const unit = event.deltaMode === 1 ? 16 : 1
    const box = canvas.current!.getBoundingClientRect()
    // A pinch comes as a wheel with Ctrl.
    const moved = event.ctrlKey || event.metaKey
      ? onMove(v => zoomed(v, Math.exp(-Math.max(-25, Math.min(25, event.deltaY * unit)) * 0.012), { x: event.clientX - box.left, y: event.clientY - box.top }))
      : onMove(v => ({ ...v, x: v.x - event.deltaX * unit, y: v.y - event.deltaY * unit }))
    // At the flow's end the page scrolls on.
    if (moved || event.ctrlKey || event.metaKey) event.preventDefault()
  }, { passive: false })

  const what = (event: React.PointerEvent) => (places && view ? boxAt(flow, places, view, { x: event.nativeEvent.offsetX, y: event.nativeEvent.offsetY }) : null)
  const keys: Record<string, (v: View) => View> = {
    ArrowUp: v => ({ ...v, y: v.y + 60 }), ArrowDown: v => ({ ...v, y: v.y - 60 }), ArrowLeft: v => ({ ...v, x: v.x + 60 }), ArrowRight: v => ({ ...v, x: v.x - 60 }),
    '+': v => zoomed(v, 1.25, { x: size.width / 2, y: size.height / 2 }), '-': v => zoomed(v, 0.8, { x: size.width / 2, y: size.height / 2 }),
  }
  return (
    <div ref={room} className="relative min-h-0 flex-1 overflow-hidden rounded-control border border-[color:var(--color-border)] bg-bg">
      {(!places || !view) && <p className="p-4 text-text-muted">図を描いています…</p>}
      <canvas ref={canvas} role="img" aria-label={label} tabIndex={0} style={{ width: size.width, height: size.height }}
        className="absolute inset-0 cursor-grab touch-none focus-visible:outline-none focus-visible:ring-focus focus-visible:ring-inset focus-visible:ring-focus-ring"
        onPointerDown={event => { if (event.button !== 0) return; grabbed.current = { x: event.clientX, y: event.clientY, moved: false }; event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={event => {
          const from = grabbed.current
          if (!from) { event.currentTarget.style.cursor = what(event) ? 'pointer' : 'grab'; return }
          const [dx, dy] = [event.clientX - from.x, event.clientY - from.y]
          if (!from.moved && Math.hypot(dx, dy) < 4) return
          grabbed.current = { x: event.clientX, y: event.clientY, moved: true }
          event.currentTarget.style.cursor = 'grabbing'
          onMove(v => ({ ...v, x: v.x + dx, y: v.y + dy }))
        }}
        onPointerUp={event => { const from = grabbed.current; grabbed.current = null; if (from && !from.moved) onPress(what(event)) }}
        onPointerCancel={() => { grabbed.current = null }}
        onKeyDown={event => { const next = keys[event.key]; if (next && !event.metaKey && !event.ctrlKey) { event.preventDefault(); onMove(next) } }} />
    </div>
  )
}

const COLOURS = { light: new Map<string, string>(), dark: new Map<string, string>() }
/** The app's colours as they are now; asked once for each theme. */
function coloursOf(isDark: boolean): Colours {
  const known = COLOURS[isDark ? 'dark' : 'light']
  return name => {
    const kept = known.get(name)
    if (kept) return kept
    const value = getComputedStyle(document.documentElement).getPropertyValue(`--color-${name}`).trim()
    known.set(name, value)
    return value
  }
}
