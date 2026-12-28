/**
 * What 「仕事の説明」 shows beside its picture, in the picture's order: each box with what was said at it, at the arrows that
 * leave it, and what is not settled there; what belongs to no box after them. With a base, what changed at each. Pure.
 */
import { compareWithBase, place, readFlow, type FlowReading, type WorkStory, type WorkStoryChange } from '../../../../shared/core/work-story'
import { endsIn, groupsAt, groupWords } from './flow'

export type StepChange = 'added' | 'changed' | 'gone'
export const CHANGE_WORD: Record<StepChange, string> = { added: '増えた', changed: '変わった', gone: 'なくなった' }

/** One explanation; `was` / `gone`: how it differs from the base. */
export interface StepText { text: string; change?: 'added' | 'gone' }
/** `toWords`: the words of the box it goes to. */
export interface StepArrow { to: string; toWords: string; words: string; wasWords?: string; notes: StepText[]; open: StepText[]; change?: 'added' | 'gone' | 'changed' }
export interface StoryStep {
  at: string
  /** The number shown (`s3` → `3`); a box without one shows none. */
  number: string | null
  words: string
  /** The words before, when they changed. */
  wasWords?: string
  notes: StepText[]
  open: StepText[]
  /** Its ways on: where it parts, where it has a condition, where the next step is not the next one here, where something was said or changed. */
  arrows: StepArrow[]
  change?: 'added' | 'gone' | 'changed'
  /** The groups of the picture it stands in, outermost first. */
  groups: Array<{ id: string; words: string }>
  /** The groups' names before (none: it stood in no group), when they are others now. */
  wasIn?: string[]
  /** Nothing was told of it yet. */
  bare: boolean
  /** An added box's boxes before (it was split or merged from them); a gone one's boxes now. */
  related: string[]
}
export interface StoryView {
  steps: StoryStep[]
  /** 「仕事の全体」 (`all`) and 「いつでも起きること」 (`any`). */
  whole: Array<{ at: 'all' | 'any'; notes: StepText[]; open: StepText[]; changed: boolean }>
  /** Said, but at a number the picture does not have. */
  loose: StepText[]
  counts: { boxes: number; explained: number; open: number; changed: number }
  /** What they were, when they changed. */
  titleWas?: string
  /** Groups with another name around the same boxes: one change each, told at the group. By id; `wasId`: its id before. */
  renamed: Map<string, { was: string; wasId: string }>
  troubleWas?: string
  /** Something of the picture changed that is told at no step: seen only in the two pictures. */
  pictureChanged: boolean
  picture: 'none' | 'unread' | 'drawn'
}

/** 「8つの手順」, 「12個の手順」. */
export const counted = (n: number): string => (n < 10 ? `${n}つの手順` : `${n}個の手順`)
/** A box's number, for the member: `s12` → `12`. */
export const numberOf = (at: string): string | null => /^s(\d+)$/.exec(at)?.[1] ?? null

/** The boxes as the picture is read, start to end, one branch after the other (a number may be out of turn: it never changes). */
function readingOrder(boxes: readonly string[], arrows: readonly string[]): string[] {
  const next = new Map<string, string[]>()
  const reached = new Set<string>()
  for (const arrow of arrows) {
    const [from, to] = arrow.split('>')
    next.set(from, [...(next.get(from) ?? []), to])
    if (from !== to) reached.add(to)
  }
  const seen = new Set<string>()
  const order: string[] = []
  const walk = (at: string) => {
    if (seen.has(at)) return
    seen.add(at)
    for (const to of [...(next.get(at) ?? [])].reverse()) walk(to)
    order.unshift(at)
  }
  // Boxes nothing leads to come first; what only goes round in circles after them.
  for (const at of boxes.filter(b => !reached.has(b)).reverse()) walk(at)
  const led = order.splice(0)
  for (const at of boxes) if (!seen.has(at)) { walk(at); led.push(...order.splice(0)) }
  return led
}

/** A box, among the parts. */
const NONE: never[] = []
/** Each group whole, where its first box comes. */
function groupsTogether(order: readonly string[], groupsOf: (at: string) => string[]): string[] {
  type Part = { key: string; within: Part[] }
  const top: Part[] = []
  for (const at of order) {
    let here = top
    for (const key of groupsOf(at)) {
      let group = here.find(p => p.key === key && p.within !== NONE)
      if (!group) here.push(group = { key, within: [] })
      here = group.within
    }
    here.push({ key: at, within: NONE })
  }
  const flat = (parts: readonly Part[]): string[] => parts.flatMap(p => (p.within === NONE ? [p.key] : flat(p.within)))
  return flat(top)
}

function by<T, K>(all: Iterable<T>, keyOf: (one: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>()
  for (const one of all) { const key = keyOf(one); const same = map.get(key); if (same) same.push(one); else map.set(key, [one]) }
  return map
}
const leaves = (at: string) => at.split('>')[0]

type Listed = 'arrow-added' | 'arrow-gone' | 'arrow-words' | 'notes' | 'open'
type ListedChange = Extract<WorkStoryChange, { kind: Listed }>
type BoxChange = Extract<WorkStoryChange, { kind: 'box-added' | 'box-gone' | 'box-words' }>

/** The groups that only have another name now: every box that stood in one stands in it still. */
function renamedGroups(changes: readonly WorkStoryChange[], now: FlowReading, before: FlowReading): Map<string, { was: string; wasId: string; boxes: Set<string> }> {
  const found = new Map<string, { was: string; wasId: string; boxes: Set<string> }>()
  for (const c of changes) if (c.kind === 'group' && c.was.length === c.now.length && c.was.filter((g, i) => g !== c.now[i]).length === 1) {
    const deep = c.was.findIndex((g, i) => g !== c.now[i])
    for (const at of c.boxes) {
      const [id, wasId] = [groupsAt(now, now.groupOf.get(at))[deep], groupsAt(before, before.groupOf.get(at))[deep]]
      if (id === undefined || wasId === undefined) continue
      const one = found.get(id) ?? { was: c.was[deep], wasId, boxes: new Set<string>() }
      if (one.wasId === wasId) one.boxes.add(at)
      found.set(id, one)
    }
  }
  const inside = (read: FlowReading, other: FlowReading, group: string) => [...read.groupOf.keys()].filter(at => other.boxes.has(at) && groupsAt(read, read.groupOf.get(at)).includes(group))
  for (const [id, { wasId, boxes }] of found) {
    if (![...inside(now, before, id), ...inside(before, now, wasId)].every(at => boxes.has(at))) found.delete(id)
  }
  return found
}

export function storyView(story: WorkStory, base?: WorkStory): StoryView {
  const now = readFlow(story.flow)
  const before = base ? readFlow(base.flow) : now
  const [ends, endsBefore] = [endsIn(now), endsIn(before)]
  /** Where a place is told: an arrow at a group, at the boxes it is drawn between. */
  const seat = (at: string): string => {
    const [from, to] = place(at).split('>')
    if (to === undefined) return from
    const [a, b] = [ends.from(from) ?? endsBefore.from(from), ends.to(to) ?? endsBefore.to(to)]
    return a === undefined || b === undefined ? place(at) : `${a}>${b}`
  }
  const arrowsOf = (read: FlowReading) => new Map([...by(read.arrows, ([arrow]) => seat(arrow))].map(([arrow, all]) => [arrow, all.flatMap(([, said]) => said)]))
  const boxes = new Map([...now.boxes].filter(([id]) => !now.groups.has(id)))
  const [arrows, arrowsBefore] = [arrowsOf(now), arrowsOf(before)]
  const [waysOf, waysBefore] = [by(arrows.keys(), leaves), by(arrowsBefore.keys(), leaves)]
  const groupsOf = (read: FlowReading, at: string) => groupsAt(read, read.groupOf.get(at)).map(id => ({ id, words: groupWords(read, id) }))
  const wordsOf = (at: string) => (now.boxes.get(at) ?? before.boxes.get(at)) || at

  const changes = base ? compareWithBase(base, story) : []
  const renamed = renamedGroups(changes, now, before)
  const inRenamed = new Set([...renamed.values()].flatMap(g => [...g.boxes]))
  const boxChange = new Map<string, BoxChange>()
  const wasIn = new Map<string, string[]>()
  for (const c of changes) {
    if (c.kind === 'group') for (const at of c.boxes) if (!inRenamed.has(at)) wasIn.set(at, c.was)
    if ((c.kind === 'box-added' || c.kind === 'box-words' || c.kind === 'box-gone') && !(c.kind === 'box-gone' && before.groups.has(c.at))) boxChange.set(c.at, c)
  }
  const came = (at: string) => boxChange.get(at)?.kind === 'box-added'
  const went = (at: string) => boxChange.get(at)?.kind === 'box-gone'
  const listed = by(changes.filter((c): c is ListedChange => 'was' in c && Array.isArray(c.was) && 'at' in c), c => `${c.kind} ${seat(c.at)}`)
  const change = (kind: Listed, at: string) => {
    const all = listed.get(`${kind} ${at}`)
    return all && { kind, was: all.flatMap(c => c.was), now: all.flatMap(c => c.now) }
  }
  const said = { notes: by(story.notes, n => seat(n.at)), open: by(story.open, n => seat(n.at)) }
  const texts = (kind: 'notes' | 'open', at: string): StepText[] => {
    const here = (said[kind].get(at) ?? []).map(n => n.text)
    const changed = change(kind, at)
    if (!changed) return here.map(text => ({ text }))
    const [was, is] = [new Set(changed.was), new Set(changed.now)]
    return [
      ...changed.was.filter(text => !is.has(text)).map(text => ({ text, change: 'gone' as const })),
      ...here.map(text => (was.has(text) ? { text } : { text, change: 'added' as const })),
    ]
  }
  const lost = (kind: 'notes' | 'open', at: string) => texts(kind, at).filter(t => t.change === 'gone')
  const told = (...lists: StepText[][]) => lists.some(list => list.some(t => t.change))
  /** Every place told of below; what is said at any other is `loose`. Of a place in `lostTold` only what is gone was told. */
  const shown = new Set(['all', 'any'])
  const lostTold = new Set<string>()

  const conditions = (of: ReadonlyMap<string, string[]>, ways: ReadonlyMap<string, string[]>, at: string) => new Set((ways.get(at) ?? []).flatMap(arrow => of.get(arrow)!))
  const joined = (words: readonly string[] | undefined) => (words ?? []).filter(Boolean).join('・')
  const order = groupsTogether(readingOrder([...boxes.keys()], [...arrows.keys()]), at => groupsAt(now, now.groupOf.get(at)))
  const stepOf = (at: string, i: number): StoryStep => {
    shown.add(at)
    const own = boxChange.get(at)
    const [notes, open] = [texts('notes', at), texts('open', at)]
    const ways = waysOf.get(at) ?? []
    const [saysNow, saidBefore] = [conditions(arrows, waysOf, at), conditions(arrowsBefore, waysBefore, at)]
    /** An arrow of a box that came or went is that box's change, not one more — but for a condition said here for the first or the last time. */
    const changeOf = (arrow: string, to: string) => {
      if (came(at)) return undefined
      const found = (['arrow-added', 'arrow-gone', 'arrow-words'] as const).map(kind => change(kind, arrow)).find(Boolean)
      if (came(to)) return found?.now.some(w => w && !saidBefore.has(w)) ? found : undefined
      return went(to) && !found?.was.some(w => w && !saysNow.has(w)) ? undefined : found
    }
    const leaving = [...ways, ...(waysBefore.get(at) ?? []).filter(arrow => !arrows.has(arrow))].map((arrow): StepArrow => {
      const to = arrow.slice(at.length + 1)
      shown.add(arrow)
      const changed = changeOf(arrow, to)
      const gone = !arrows.has(arrow)
      return {
        to, toWords: wordsOf(to), words: joined(arrows.get(arrow) ?? arrowsBefore.get(arrow)), notes: texts('notes', arrow), open: texts('open', arrow),
        ...(gone ? { change: 'gone' } : changed?.kind === 'arrow-words' ? { change: 'changed', wasWords: joined(changed.was) } : changed ? { change: 'added' } : {}),
      }
    }).filter(a => a.notes.length + a.open.length > 0 || (a.change === 'gone' ? !!changeOf(`${at}>${a.to}`, a.to) : ways.length > 1 || a.to !== order[i + 1] || a.words || a.change))
    const changed = own?.kind === 'box-words' || wasIn.has(at) || leaving.some(a => a.change || told(a.notes, a.open)) || told(notes, open)
    return {
      at, number: numberOf(at), words: boxes.get(at) ?? '', notes, open, arrows: leaving, groups: groupsOf(now, at),
      bare: notes.length === 0 && !leaving.some(a => a.change || a.notes.length + a.open.length > 0),
      related: own?.kind === 'box-added' ? own.from : [],
      ...(own?.kind === 'box-words' ? { wasWords: own.was } : {}), ...(wasIn.has(at) ? { wasIn: wasIn.get(at) } : {}),
      ...(came(at) ? { change: 'added' as const } : changed ? { change: 'changed' as const } : {}),
    }
  }
  const steps = order.map(stepOf)
  for (const c of boxChange.values()) if (c.kind === 'box-gone') {
    lostTold.add(c.at)
    const leaving = (waysBefore.get(c.at) ?? []).map((arrow): StepArrow => {
      lostTold.add(arrow)
      const to = arrow.slice(c.at.length + 1)
      return { to, toWords: before.boxes.get(to) || to, words: joined(arrowsBefore.get(arrow)), notes: lost('notes', arrow), open: lost('open', arrow), change: 'gone' }
    }).filter(a => a.words || a.notes.length + a.open.length > 0)
    // Before the boxes it became, else after all.
    const next = steps.findIndex(s => c.became.includes(s.at))
    steps.splice(next < 0 ? steps.length : next, 0, { at: c.at, number: numberOf(c.at), words: c.was, notes: lost('notes', c.at), open: lost('open', c.at), arrows: leaving, groups: groupsOf(before, c.at), bare: false, related: c.became, change: 'gone' })
  }

  const whole = (['all', 'any'] as const)
    .map(at => ({ at, notes: texts('notes', at), open: texts('open', at) }))
    .filter(w => w.notes.length + w.open.length > 0)
    .map(w => ({ ...w, changed: told(w.notes, w.open) }))
  const everywhere = new Set([...said.notes.keys(), ...said.open.keys(), ...changes.flatMap(c => (c.kind === 'notes' || c.kind === 'open' ? [seat(c.at)] : []))])
  const loose = [...everywhere].filter(at => !shown.has(at))
    .flatMap(at => [...texts('notes', at), ...texts('open', at)].filter(t => !(lostTold.has(at) && t.change === 'gone')))
  const numbered = steps.filter(s => s.number !== null && s.change !== 'gone')
  // Boxes that moved together are one change.
  const onlyMoved = (s: StoryStep) => !!s.wasIn && !s.wasWords && !told(s.notes, s.open) && !s.arrows.some(a => a.change || told(a.notes, a.open))
  const alone = new Set(steps.filter(onlyMoved).map(s => s.at))
  const moves = changes.filter(c => c.kind === 'group' && c.boxes.some(at => alone.has(at))).length
  return {
    steps, whole, loose, renamed: new Map([...renamed].map(([id, { was, wasId }]) => [id, { was, wasId }])),
    counts: {
      boxes: numbered.length,
      explained: numbered.filter(s => s.notes.some(n => n.change !== 'gone')).length,
      open: story.open.length,
      changed: steps.filter(s => s.change && !alone.has(s.at)).length + moves + renamed.size + whole.filter(w => w.changed).length + (told(loose) ? 1 : 0) + (base && base.title !== story.title ? 1 : 0) + (base && base.trouble !== story.trouble ? 1 : 0),
    },
    ...(base && base.title !== story.title ? { titleWas: base.title } : {}),
    ...(base && base.trouble !== story.trouble ? { troubleWas: base.trouble } : {}),
    pictureChanged: changes.some(c => c.kind === 'picture' && c.rest),
    picture: boxes.size > 0 ? 'drawn' : story.flow.trim() === '' ? 'none' : 'unread',
  }
}
