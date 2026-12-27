/**
 * Where each box and arrow of a flow stands. Each group is placed by itself and then stands in the one around it as a single
 * box, so a group keeps its shape whatever is outside it, and a large flow is many small ones. dagre places one level; an
 * arrow that crosses a group's edge goes through a gate at the group's top or bottom. It runs in a worker
 * (flowPlacesWorker.ts), so a large flow never holds the screen. Pure.
 */
import dagre from '@dagrejs/dagre'
import { arrowAt, GROUP_HEAD, type FlowSizes } from './flow'

export interface Rect { x: number; y: number; width: number; height: number }
export interface Point { x: number; y: number }
export interface FlowPlaces {
  width: number
  height: number
  boxes: Map<string, Rect>
  groups: Map<string, Rect>
  /** By `arrowAt`; `at`: where its words stand. */
  arrows: Map<string, { points: Point[]; at: Point }>
}

type Sized = { width: number; height: number }
/** The part of an arrow one level draws: out of a group, across, or into one. */
interface Way { part: 'out' | 'across' | 'in'; points: Point[]; at: Point }
/** One level placed, its top left at 0,0. */
interface Level extends Sized { nodes: Map<string, Rect>; ways: Map<string, Way> }
/** An arrow at one level; `null`: its other end is outside. */
interface LevelArrow { key: string; from: string | null; to: string | null; width: number }

const OUTSIDE_EDGE = 24
const GROUP_EDGE = 16

export function placesOf({ boxes, arrows, groups }: FlowSizes): FlowPlaces {
  const outer = new Map(groups.map(g => [g.id, g.in]))
  /** What a box is at each level it stands in: itself in its own group, that group in the one around it… */
  const standsAs = new Map(boxes.map(box => {
    const at = new Map<string | null, string>()
    let one = box.id
    for (let level = box.group; ; level = outer.get(level) ?? null) {
      at.set(level, one)
      if (level === null) break
      one = level
    }
    return [box.id, at]
  }))
  const levels = new Map<string | null, Level>()
  const place = (level: string | null): Level => {
    const sizes = new Map<string, Sized>()
    for (const g of groups) if (g.in === level) sizes.set(g.id, place(g.id))
    for (const b of boxes) if (b.group === level) sizes.set(b.id, b)
    const placed = placeLevel(sizes, arrows.flatMap(a => {
      const from = standsAs.get(a.from)?.get(level) ?? null
      const to = standsAs.get(a.to)?.get(level) ?? null
      // Neither end here, or both in one inner group: not this level's.
      return (from === null && to === null) || (from === to && from !== a.from) ? [] : [{ key: arrowAt(a.from, a.to), from, to, width: a.width }]
    }), level === null ? OUTSIDE_EDGE : GROUP_EDGE, level === null ? 0 : GROUP_HEAD)
    levels.set(level, placed)
    return placed
  }
  const { width, height } = place(null)

  const found: FlowPlaces = { width, height, boxes: new Map(), groups: new Map(), arrows: new Map() }
  const ways = new Map<string, Way[]>()
  const lay = (level: string | null, by: Point) => {
    const { nodes, ways: own } = levels.get(level)!
    const moved = (p: Point): Point => ({ x: p.x + by.x, y: p.y + by.y })
    for (const [key, way] of own) {
      const known = ways.get(key) ?? []
      const here = { ...way, points: way.points.map(moved), at: moved(way.at) }
      // Laid from the outermost level in: an inner way out comes before the ones around it, an inner way in after them.
      ways.set(key, way.part === 'out' ? [here, ...known] : [...known, here])
    }
    for (const [id, r] of nodes) {
      const at = { ...r, ...moved(r) }
      if (!levels.has(id)) { found.boxes.set(id, at); continue }
      found.groups.set(id, at)
      lay(id, at)
    }
  }
  lay(null, { x: 0, y: 0 })
  for (const [key, all] of ways) found.arrows.set(key, { points: all.flatMap(w => w.points), at: all.find(w => w.part === 'across')!.at })
  return found
}

/**
 * How much of a level dagre is given: the rows its arrows cross, together. Its time and memory grow with these (measured:
 * 500 boxes with 1,000 arrows at random took 1.7 GB), and a worker without memory takes the window with it.
 */
export const MOST_CROSSED = 6_000
const GATE_IN = '\tin'
const GATE_OUT = '\tout'

function placeLevel(sizes: ReadonlyMap<string, Sized>, arrows: readonly LevelArrow[], edge: number, head: number): Level {
  const graph = new dagre.graphlib.Graph({ multigraph: true })
  graph.setGraph({ rankdir: 'TB', nodesep: 36, ranksep: 36, marginx: edge, marginy: edge })
  for (const [id, { width, height }] of sizes) graph.setNode(id, { width, height })
  const between = arrows.filter((a): a is LevelArrow & { from: string; to: string } => a.from !== null && a.to !== null)
  // One gate above and one below for what comes from outside or leaves, past the level's first and last boxes.
  const coming = new Set(arrows.flatMap(a => (a.from === null ? [a.to!] : [])))
  const leaving = new Set(arrows.flatMap(a => (a.to === null ? [a.from!] : [])))
  const { ordered, fromGate, toGate } = placedArrows([...sizes.keys()], between, coming, leaving)
  for (const { key, from, to, width } of between) if (ordered.has(key)) graph.setEdge(from, to, width > 0 ? { width, height: 24, labelpos: 'c' } : { width: 0, height: 0 }, key)
  if (coming.size > 0) {
    graph.setNode(GATE_IN, { width: 1, height: 1 })
    for (const id of fromGate) graph.setEdge(GATE_IN, id, { width: 0, height: 0, ...(coming.has(id) ? {} : { weight: 0 }) }, 'gate')
  }
  if (leaving.size > 0) {
    graph.setNode(GATE_OUT, { width: 1, height: 1 })
    for (const id of toGate) graph.setEdge(id, GATE_OUT, { width: 0, height: 0, ...(leaving.has(id) ? {} : { weight: 0 }) }, 'gate')
  }
  dagre.layout(graph)
  const { width = 0, height = 0 } = graph.graph() as Partial<Sized>
  const down = (p: Point): Point => ({ x: p.x, y: p.y + head })
  const nodes = new Map([...sizes].map(([id, size]) => {
    const at = graph.node(id) as Point
    return [id, { x: at.x - size.width / 2, y: at.y - size.height / 2 + head, width: size.width, height: size.height }]
  }))
  const nodesAt = (id: string): Rect => nodes.get(id) ?? { ...down(graph.node(id) as Point), width: 0, height: 0 }
  const wayOf = (from: string, to: string, name: string, part: Way['part']): Way => {
    const line = graph.edge(from, to, name) as { points: Point[]; x?: number; y?: number } | undefined
    if (!line) return { ...straight(nodesAt(from), nodesAt(to)), part }
    const middle = line.points[Math.floor(line.points.length / 2)]
    return { part, points: line.points.map(down), at: down({ x: line.x ?? middle.x, y: line.y ?? middle.y }) }
  }
  const ends = new Map(arrows.map(({ key, from, to }) => [key, [from ?? GATE_IN, to ?? GATE_OUT] as const]))
  const ways = new Map(arrows.map(({ key, from, to }) => [key,
    from === null ? wayOf(GATE_IN, to!, 'gate', 'in') : to === null ? wayOf(from, GATE_OUT, 'gate', 'out') : wayOf(from, to, key, 'across')]))
  return folded({ width, height: height + head, nodes, ways }, ends, nodesAt, edge, head)
}

/** A level higher than this is folded into columns, read down one after the other. */
const LONG = 2_400
/** Between two columns, where the arrows from one to another go. */
const LANE = 64

/**
 * A long level in columns, about as wide as it is high. A column ends only between two boxes with nothing beside the gap, and
 * its height is one of a few sizes: a box more seldom moves another to the next column.
 */
function folded(level: Level, ends: ReadonlyMap<string, readonly [string, string]>, rectOf: (id: string) => Rect, edge: number, head: number): Level {
  if (level.height <= LONG) return level
  let most = LONG / 2
  while (Math.ceil(level.height / most) * (level.width + LANE) > most * 1.3) most *= 1.5
  const columnOf = new Map<string, number>()
  const tops: number[] = []
  let below = -Infinity
  for (const [id, r] of [...level.nodes].sort((a, b) => a[1].y - b[1].y)) {
    if (tops.length === 0 || (r.y >= below && Math.max(below, r.y + r.height) - tops[tops.length - 1] > most)) tops.push(r.y)
    columnOf.set(id, tops.length - 1)
    below = Math.max(below, r.y + r.height)
  }
  if (tops.length < 2) return level
  columnOf.set(GATE_IN, 0)
  columnOf.set(GATE_OUT, tops.length - 1)
  const together = (key: string) => { const [from, to] = ends.get(key)!; return columnOf.get(from) === columnOf.get(to) }
  // Each column as wide as what stands and goes in it.
  const sides = tops.map(() => ({ left: Infinity, right: -Infinity, low: 0 }))
  const take = (column: number, x: number, y: number) => { const s = sides[column]; s.left = Math.min(s.left, x); s.right = Math.max(s.right, x); s.low = Math.max(s.low, y) }
  for (const [id, r] of level.nodes) { take(columnOf.get(id)!, r.x, r.y); take(columnOf.get(id)!, r.x + r.width, r.y + r.height) }
  for (const [key, way] of level.ways) if (together(key)) for (const p of way.points) take(columnOf.get(ends.get(key)![0])!, p.x, p.y)
  const top = head + edge + LANE / 2
  const starts: number[] = []
  let x = edge + LANE / 2
  for (const s of sides) { starts.push(x); x += s.right - s.left + LANE }
  const by = (column: number): Point => ({ x: starts[column] - sides[column].left, y: top - tops[column] })
  const moved = <T extends Point>(p: T, column: number): T => ({ ...p, x: p.x + by(column).x, y: p.y + by(column).y })
  const place = (id: string) => moved(rectOf(id), columnOf.get(id)!)
  let turn = 0
  return {
    width: x - LANE / 2 + edge,
    height: top + Math.max(...sides.map((s, i) => s.low - tops[i])) + LANE / 2 + edge,
    nodes: new Map([...level.nodes].map(([id, r]) => [id, moved(r, columnOf.get(id)!)])),
    ways: new Map([...level.ways].map(([key, way]) => {
      const [from, to] = ends.get(key)!
      const [a, b] = [columnOf.get(from)!, columnOf.get(to)!]
      if (a === b) return [key, { ...way, points: way.points.map(p => moved(p, a)), at: moved(way.at, a) }]
      // Down out of its box, up the lane beside the column, over the ones between, and in from above.
      const [start, end] = [place(from), place(to)]
      const aside = (turn++ % 5 - 2) * 7
      const out = { x: start.x + start.width / 2, y: start.y + start.height }
      const into = { x: end.x + end.width / 2, y: end.y }
      const lane = (column: number) => starts[column] - LANE / 2 + aside
      const first = lane(b > a ? a + 1 : a)
      const over = head + edge + LANE / 4 + aside
      const last = lane(b)
      const turnOut = { x: first, y: out.y + 16 }
      const across = first === last ? [] : [{ x: first, y: over }, { x: last, y: over }]
      return [key, { part: way.part, points: cornered([out, { x: out.x, y: out.y + 16 }, turnOut, ...across, { x: last, y: into.y - 16 }, { x: into.x, y: into.y - 16 }, into]), at: { x: (out.x + first) / 2, y: out.y + 16 } }]
    })),
  }
}

/**
 * What the level is ordered by: its arrows and the lines from and to its gates — all of them, or the ones that cross the
 * fewest rows up to `MOST_CROSSED`. A box nothing leads to hangs on the gate too, so that the gates stay outermost.
 */
function placedArrows(boxes: readonly string[], arrows: ReadonlyArray<{ key: string; from: string; to: string }>, coming: ReadonlySet<string>, leaving: ReadonlySet<string>): { ordered: Set<string>; fromGate: string[]; toGate: string[] } {
  const next = new Map<string, string[]>()
  for (const { from, to } of arrows) if (from !== to) next.set(from, [...(next.get(from) ?? []), to])
  // Start to end without the ways back, then each box one row below the lowest that leads to it.
  const state = new Map<string, 'on the way' | 'done'>()
  const order: string[] = []
  for (const start of boxes) {
    const way: Array<{ at: string; tried: number }> = state.has(start) ? [] : [{ at: start, tried: 0 }]
    if (way.length > 0) state.set(start, 'on the way')
    while (way.length > 0) {
      const here = way[way.length - 1]
      const to = next.get(here.at)?.[here.tried++]
      if (to === undefined) { state.set(here.at, 'done'); order.push(here.at); way.pop() } else if (!state.has(to)) { state.set(to, 'on the way'); way.push({ at: to, tried: 0 }) }
    }
  }
  const turn = new Map(order.reverse().map((at, i) => [at, i]))
  const row = new Map<string, number>()
  for (const at of order) for (const to of next.get(at) ?? []) if (turn.get(to)! > turn.get(at)!) row.set(to, Math.max(row.get(to) ?? 0, (row.get(at) ?? 0) + 1))
  const rowOf = (at: string) => row.get(at) ?? 0
  const last = Math.max(0, ...row.values())
  const [ordered, fromGate, toGate] = [new Set<string>(), [] as string[], [] as string[]]
  const reached = new Set(arrows.flatMap(a => (a.from === a.to ? [] : [a.to])))
  const crossed = [
    ...arrows.map(({ key, from, to }) => ({ rows: Math.abs(rowOf(to) - rowOf(from)), take: () => { ordered.add(key) } })),
    ...(coming.size > 0 ? boxes.filter(at => coming.has(at) || !reached.has(at)).map(at => ({ rows: rowOf(at), take: () => { fromGate.push(at) } })) : []),
    ...(leaving.size > 0 ? boxes.filter(at => leaving.has(at) || !next.has(at)).map(at => ({ rows: last - rowOf(at), take: () => { toGate.push(at) } })) : []),
  ].sort((a, b) => a.rows - b.rows)
  let sum = 0
  for (const { rows, take } of crossed) if ((sum += rows) <= MOST_CROSSED) take()
  return { ordered, fromGate, toGate }
}

/** Straight between its corners once the line is smoothed (flowPaint). */
function cornered(points: readonly Point[]): Point[] {
  const near = (from: Point, to: Point): Point => {
    const part = Math.min(0.5, 10 / Math.max(1, Math.hypot(to.x - from.x, to.y - from.y)))
    return { x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part }
  }
  return points.flatMap((p, i) => (i === 0 || i === points.length - 1 ? [p] : [near(p, points[i - 1]), p, near(p, points[i + 1])]))
}

/** From the edge of one box to the edge of the other. */
function straight(a: Rect, b: Rect): Way {
  const middle = (r: Rect): Point => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
  const [from, to] = [middle(a), middle(b)]
  const edge = (r: Rect, at: Point, towards: Point): Point => {
    const [dx, dy] = [towards.x - at.x, towards.y - at.y]
    const part = Math.min(1, r.width / 2 / Math.max(Math.abs(dx), 0.001), r.height / 2 / Math.max(Math.abs(dy), 0.001))
    return { x: at.x + dx * part, y: at.y + dy * part }
  }
  return { part: 'across', points: [edge(a, from, to), edge(b, to, from)], at: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 } }
}
