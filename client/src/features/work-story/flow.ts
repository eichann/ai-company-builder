/**
 * The flow of a 「仕事の説明」 as the app draws it: read from its text (shared/core), with groups the member closed drawn as one
 * box, and two versions put over each other so that what stayed stands at the same place in both. Pure.
 */
import { readFlow, type FlowReading } from '../../../../shared/core/work-story'

export interface FlowBox {
  id: string
  /** Its groups and itself: the same in two versions only when it stands in the same group, and then it has one place. */
  at: string
  words: string
  /** Its way parts here. */
  fork: boolean
  /** The group it stands in. */
  group: string | null
  /** A closed group: how many boxes are in it. */
  holds?: number
}
/** One for all the ways from one box to another. */
export interface FlowArrow { from: string; to: string; words: string }
export interface FlowGroup { id: string; at: string; words: string; in: string | null }
export interface Flow { boxes: FlowBox[]; arrows: FlowArrow[]; groups: FlowGroup[] }

/** Groups further in than this are left out: their boxes stand in the last one kept. */
const DEEPEST = 6
/** Ids hold no line break and no tab. */
const inside = (around: readonly string[], id: string) => [...around, id].join('\n')
export const arrowAt = (from: string, to: string): string => `${from}\t${to}`

/** The groups a box (or a group) stands in, outermost first. */
export function groupsAt(read: FlowReading, group: string | null | undefined): string[] {
  const all: string[] = []
  for (let g = group ?? null; g !== null; g = read.groups.get(g)?.in ?? null) all.unshift(g)
  return all.slice(0, DEEPEST)
}

/** An arrow at a group itself is drawn at its first box, or from its last; a group without a box has none. */
export function endsIn(read: FlowReading): { from: (id: string) => string | undefined; to: (id: string) => string | undefined } {
  const first = new Map<string, string>()
  const last = new Map<string, string>()
  for (const id of read.boxes.keys()) if (!read.groups.has(id)) for (const g of groupsAt(read, read.groupOf.get(id))) {
    if (!first.has(g)) first.set(g, id)
    last.set(g, id)
  }
  return { from: id => (read.groups.has(id) ? last.get(id) : id), to: id => (read.groups.has(id) ? first.get(id) : id) }
}

function oneForEachPair(arrows: readonly FlowArrow[]): FlowArrow[] {
  const said = new Map<string, { from: string; to: string; words: Set<string> }>()
  for (const { from, to, words } of arrows) {
    const one = said.get(arrowAt(from, to)) ?? { from, to, words: new Set<string>() }
    if (words) one.words.add(words)
    said.set(arrowAt(from, to), one)
  }
  return [...said.values()].map(a => ({ ...a, words: [...a.words].join('・') }))
}

export function flowOf(text: string): Flow {
  const read = readFlow(text)
  const around = (group: string | null | undefined) => groupsAt(read, group)
  const groups = [...read.groups].flatMap(([id, g]): FlowGroup[] => {
    const outer = around(g.in)
    return outer.length === DEEPEST ? [] : [{ id, at: inside(outer, id), words: g.words || id, in: g.in }]
  })
  const isGroup = new Set(read.groups.keys())
  const ids = [...read.boxes.keys()].filter(id => !isGroup.has(id))
  const { from: fromOf, to: toOf } = endsIn(read)
  const arrows = oneForEachPair([...read.arrows].flatMap(([arrow, said]): FlowArrow[] => {
    const [a, b] = arrow.split('>')
    const [from, to] = [fromOf(a), toOf(b)]
    return from === undefined || to === undefined ? [] : said.map(words => ({ from, to, words }))
  }))
  const ways = new Map<string, number>()
  for (const { from } of arrows) ways.set(from, (ways.get(from) ?? 0) + 1)
  return {
    boxes: ids.map(id => {
      const outer = around(read.groupOf.get(id))
      return { id, at: inside(outer, id), words: read.boxes.get(id) || id, fork: (ways.get(id) ?? 0) > 1, group: outer.at(-1) ?? null }
    }),
    arrows, groups: groups.filter(g => toOf(g.id) !== undefined),
  }
}

/** The outermost closed group `group` stands in, itself included. */
function closedAt(group: string | null, outer: ReadonlyMap<string, string | null>, closed: ReadonlySet<string>): string | null {
  let found: string | null = null
  for (let g = group; g !== null; g = outer.get(g) ?? null) if (closed.has(g)) found = g
  return found
}

/** Each closed group as one box; an arrow from or to a box in it is the group's. */
export function withClosed(flow: Flow, closed: ReadonlySet<string>): Flow {
  if (closed.size === 0) return flow
  const outer = new Map(flow.groups.map(g => [g.id, g.in]))
  const shownAs = new Map(flow.boxes.map(b => [b.id, closedAt(b.group, outer, closed) ?? b.id]))
  const holds = new Map<string, number>()
  const boxes: FlowBox[] = []
  for (const box of flow.boxes) {
    const at = shownAs.get(box.id)!
    if (at === box.id) { boxes.push(box); continue }
    const group = flow.groups.find(g => g.id === at)!
    if (!holds.has(at)) boxes.push({ id: at, at: group.at, words: group.words, fork: false, group: outer.get(at) ?? null })
    holds.set(at, (holds.get(at) ?? 0) + 1)
  }
  const arrows = oneForEachPair(flow.arrows.flatMap(({ from, to, words }) => {
    const start = shownAs.get(from) ?? from
    const end = shownAs.get(to) ?? to
    // Out of a closed group, a condition of one box in it says nothing.
    return start === end && from !== to ? [] : [{ from: start, to: end, words: start === from ? words : '' }]
  }))
  return {
    boxes: boxes.map(b => (holds.has(b.id) ? { ...b, holds: holds.get(b.id) } : b)), arrows,
    groups: flow.groups.filter(g => closedAt(g.id, outer, closed) === null),
  }
}

/** The groups a box stands in. */
export function groupsAround(flow: Flow, box: string): string[] {
  const outer = new Map(flow.groups.map(g => [g.id, g.in]))
  const around: string[] = []
  for (let g = flow.boxes.find(b => b.id === box)?.group ?? null; g !== null; g = outer.get(g) ?? null) around.push(g)
  return around
}

/** Text on one or more lines of a box: a full-width letter counts one, others about a half. */
const LINE = 13
const LINES = 3
const letter = (c: string): number => (c.charCodeAt(0) < 0x2e80 ? 0.56 : 1)
export function linesOf(words: string): string[] {
  const lines: string[] = []
  let line = ''
  let width = 0
  for (const c of words) {
    if (width + letter(c) > LINE && !/[、。）」)]/.test(c)) {
      if (lines.length === LINES - 1) return [...lines, `${line.slice(0, -1)}…`]
      lines.push(line)
      line = ''
      width = 0
    }
    line += c
    width += letter(c)
  }
  return [...lines, line]
}
const widthOf = (text: string): number => [...text].reduce((sum, c) => sum + letter(c), 0)

export const FONT = 16
export const LINE_HEIGHT = 22
export const GROUP_HEAD = 30

/** What the placing needs to know: sizes only, by `at`. */
export interface FlowSizes {
  boxes: Array<{ id: string; width: number; height: number; group: string | null }>
  arrows: Array<{ from: string; to: string; width: number }>
  groups: Array<{ id: string; in: string | null }>
}

/** One or two flows as one to place: a box in the same group of both has one place, wide enough for the words of either. */
export function sizesOf(...flows: Flow[]): FlowSizes {
  const boxes = new Map<string, FlowSizes['boxes'][number]>()
  const arrows = new Map<string, FlowSizes['arrows'][number]>()
  const groups = new Map<string, FlowSizes['groups'][number]>()
  for (const flow of flows) {
    const groupAt = new Map(flow.groups.map(g => [g.id, g.at]))
    const boxAt = new Map(flow.boxes.map(b => [b.id, b.at]))
    const placeOf = (group: string | null) => (group === null ? null : groupAt.get(group) ?? null)
    for (const g of flow.groups) groups.set(g.at, { id: g.at, in: placeOf(g.in) })
    for (const box of flow.boxes) {
      const lines = linesOf(box.words)
      const same = boxes.get(box.at)
      boxes.set(box.at, {
        id: box.at, group: placeOf(box.group),
        width: Math.max(same?.width ?? 96, Math.ceil(Math.max(...lines.map(widthOf)) * FONT) + 44 + (box.fork ? 24 : 0)),
        height: Math.max(same?.height ?? 0, lines.length * LINE_HEIGHT + 22 + (box.holds ? LINE_HEIGHT : 0)),
      })
    }
    for (const { from, to, words } of flow.arrows) {
      const [a, b] = [boxAt.get(from)!, boxAt.get(to)!]
      arrows.set(arrowAt(a, b), { from: a, to: b, width: Math.max(arrows.get(arrowAt(a, b))?.width ?? 0, Math.ceil(widthOf(words) * FONT)) })
    }
  }
  return { boxes: [...boxes.values()], arrows: [...arrows.values()], groups: [...groups.values()] }
}
