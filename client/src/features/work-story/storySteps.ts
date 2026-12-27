/**
 * What 「仕事の説明」 shows beside its picture, in the picture's order: each box with what was said at it, at the arrows that
 * leave it, and what is not settled there; what belongs to no box after them. With a base, what changed at each. Pure.
 */
import { compareWithBase, readFlow, type FlowReading, type WorkStory, type WorkStoryChange } from '../../../../shared/core/work-story'
import { endsIn, groupsAt } from './flow'

export type StepChange = 'added' | 'changed' | 'gone'
export const CHANGE_WORD: Record<StepChange, string> = { added: '増えた', changed: '変わった', gone: 'なくなった' }

/** One explanation; `was` / `gone`: how it differs from the base. */
export interface StepText { text: string; change?: 'added' | 'gone' }
export interface StepArrow { to: string; words: string; wasWords?: string; notes: StepText[]; open: StepText[]; change?: 'added' | 'gone' | 'changed' }
export interface StoryStep {
  at: string
  /** The number shown (`s3` → `3`); a box without one shows none. */
  number: string | null
  words: string
  /** The words before, when they changed. */
  wasWords?: string
  notes: StepText[]
  open: StepText[]
  /** Its ways on: where it parts, where the next step is not the next one here, where something was said or changed. */
  arrows: StepArrow[]
  change?: 'added' | 'gone' | 'changed'
  /** The groups of the picture it stands in, outermost first. */
  groups: Array<{ id: string; words: string }>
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
  troubleWas?: string
  /** The picture's order or branches changed (an arrow, or something only the two pictures show). */
  pictureChanged: boolean
}

const place = (at: string) => at.normalize('NFC').replace(/\s+/g, '')
/** 「8つの段」, 「12段」. */
export const counted = (n: number): string => (n < 10 ? `${n}つの段` : `${n}段`)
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
  const boxes = new Map([...now.boxes].filter(([id]) => !now.groups.has(id)))
  const arrows = new Map<string, string[]>()
  for (const [arrow, said] of now.arrows) arrows.set(seat(arrow), [...(arrows.get(seat(arrow)) ?? []), ...said])
  const groupsOf = (read: FlowReading, at: string) => groupsAt(read, read.groupOf.get(at)).map(id => ({ id, words: read.groups.get(id)?.words || id }))
  const changes = (base ? compareWithBase(base, story) : []).map(c => ('at' in c ? { ...c, at: seat(c.at) } : c))
    .filter(c => !(c.kind === 'box-gone' && before.groups.has(c.at)))
  type Lists = Extract<WorkStoryChange, { was: string[]; now: string[] }>
  const box = (kind: 'box-added' | 'box-gone' | 'box-words', at: string) => changes.find(c => c.kind === kind && 'at' in c && c.at === at)
  const listed = (kind: Lists['kind'], at: string): Lists | undefined => {
    const all = changes.filter((c): c is Lists => c.kind === kind && c.at === at)
    return all.length === 0 ? undefined : { kind, at, was: all.flatMap(c => c.was), now: all.flatMap(c => c.now) }
  }
  const texts = (kind: 'notes' | 'open', at: string): StepText[] => {
    const now = story[kind].filter(n => seat(n.at) === at).map(n => n.text)
    const change = listed(kind, at)
    if (!change) return now.map(text => ({ text }))
    return [
      ...change.was.filter(text => !change.now.includes(text)).map(text => ({ text, change: 'gone' as const })),
      ...now.map(text => (change.was.includes(text) ? { text } : { text, change: 'added' as const })),
    ]
  }
  const told = (...lists: StepText[][]) => lists.some(list => list.some(t => t.change))
  /** Every place told of below; what is said at any other is `loose`. */
  const shown = new Set(['all', 'any'])

  const order = groupsTogether(readingOrder([...boxes.keys()], [...arrows.keys()]), at => groupsAt(now, now.groupOf.get(at)))
  const stepOf = (at: string, i: number): StoryStep => {
    shown.add(at)
    const words = boxes.get(at) ?? ''
    const added = box('box-added', at)
    const reworded = box('box-words', at)
    const notes = texts('notes', at)
    const open = texts('open', at)
    const went = changes.flatMap(c => (c.kind === 'arrow-gone' ? [c.at] : []))
    const ways = [...arrows.keys()].filter(arrow => arrow.startsWith(`${at}>`))
    const leaving = [...ways, ...went].filter(arrow => arrow.startsWith(`${at}>`)).map((arrow): StepArrow => {
      const to = arrow.slice(at.length + 1)
      const words = (said: readonly string[] | undefined) => (said ?? []).filter(Boolean).join('・')
      // An arrow of a box that came or went is that box's change, not one more.
      const own = !added && !box('box-added', to)
      shown.add(arrow)
      const change = own ? (['arrow-added', 'arrow-gone', 'arrow-words'] as const).map(kind => listed(kind, arrow)).find(Boolean) : undefined
      return {
        to, words: words(arrows.get(arrow) ?? change?.was), notes: texts('notes', arrow), open: texts('open', arrow),
        ...(change?.kind === 'arrow-words' ? { change: 'changed', wasWords: words(change.was) } : change ? { change: change.kind === 'arrow-gone' ? 'gone' : 'added' } : {}),
      }
    }).filter(a => a.notes.length + a.open.length > 0 || (!box('box-gone', a.to) && (ways.length > 1 || a.to !== order[i + 1] || a.change)))
    const changed = !!reworded || leaving.some(a => a.change || told(a.notes, a.open)) || told(notes, open)
    return {
      at, number: numberOf(at), words, notes, open, arrows: leaving, groups: groupsOf(now, at),
      bare: notes.length === 0 && !leaving.some(a => a.change || a.notes.length + a.open.length > 0),
      related: added?.kind === 'box-added' ? added.from : [],
      ...(reworded?.kind === 'box-words' ? { wasWords: reworded.was } : {}),
      ...(added ? { change: 'added' as const } : changed ? { change: 'changed' as const } : {}),
    }
  }
  const steps = order.map(stepOf)
  for (const c of changes) if (c.kind === 'box-gone') {
    const lost = (kind: 'notes' | 'open') => changes.flatMap(l => (l.kind === kind && (l.at === c.at || l.at.startsWith(`${c.at}>`)) ? l.was.filter(t => !l.now.includes(t)) : []))
      .map(text => ({ text, change: 'gone' as const }))
    for (const l of changes) if ('at' in l && (l.at === c.at || l.at.startsWith(`${c.at}>`))) shown.add(l.at)
    // Before the boxes it became, else after all.
    const next = steps.findIndex(s => c.became.includes(s.at))
    steps.splice(next < 0 ? steps.length : next, 0, { at: c.at, number: numberOf(c.at), words: c.was, notes: lost('notes'), open: lost('open'), arrows: [], groups: groupsOf(before, c.at), bare: false, related: c.became, change: 'gone' })
  }

  const whole = (['all', 'any'] as const)
    .map(at => ({ at, notes: texts('notes', at), open: texts('open', at) }))
    .filter(w => w.notes.length + w.open.length > 0)
    .map(w => ({ ...w, changed: told(w.notes, w.open) }))
  const elsewhere = [...new Set([...story.notes, ...story.open].map(n => seat(n.at)).concat(changes.flatMap(c => (c.kind === 'notes' || c.kind === 'open' ? [c.at] : []))))].filter(at => !shown.has(at))
  const loose = elsewhere.flatMap(at => [...texts('notes', at), ...texts('open', at)])
  const numbered = steps.filter(s => s.number !== null && s.change !== 'gone')
  return {
    steps, whole, loose,
    counts: {
      boxes: numbered.length,
      explained: numbered.filter(s => s.notes.some(n => n.change !== 'gone')).length,
      open: story.open.length,
      changed: steps.filter(s => s.change).length + whole.filter(w => w.changed).length + (told(loose) ? 1 : 0) + (base && base.title !== story.title ? 1 : 0) + (base && base.trouble !== story.trouble ? 1 : 0),
    },
    ...(base && base.title !== story.title ? { titleWas: base.title } : {}),
    ...(base && base.trouble !== story.trouble ? { troubleWas: base.trouble } : {}),
    pictureChanged: changes.some(c => c.kind === 'picture'),
  }
}
