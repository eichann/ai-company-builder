/**
 * 「仕事の説明」: how a person does a piece of work, as ONE picture (Mermaid text) and explanations attached to the
 * picture's numbers. The picture carries the order and the branches; everything that fits no picture (waits, exceptions,
 * what is really done) is free text at a number, so no kind of work needs a field of its own.
 *
 * - `workStoryProblems`: the one check at the entry. It refuses a broken SHAPE only. A picture that cannot be read, or an
 *   explanation whose number is not in it, is never refused: what a person said is kept, and `numberCheck` tells what to fix.
 * - `compareWithBase`: what changed since the version this one is BASED ON. Numbers mean the same box only along that line:
 *   two people who each added an `s10` to the same version did not add the same box, so never hand it two siblings.
 *
 * The reading of the picture is light on purpose (boxes, arrows and their words of a flowchart). What it cannot read is
 * still told as a change of the picture (`picture`), never as "nothing changed".
 *
 * Adding a part later: `format` becomes 2. This strict check is for WRITING only. A reader looks at `format` first, fills the
 * parts an older one does not have with empty ones, and says 「アプリを新しくしてください」 for a newer one it does not know:
 * a version already handed over never changes, so it must stay readable as it is.
 *
 * Pure (server/tests/unit/core-purity.test.ts).
 */
import { isObj, keysExactly } from './strict-shape'

export const WORK_STORY_FORMAT = 1
export const WORK_STORY_TITLE_MAX = 200
/** Room for a picture of `BOXES_MAX` boxes with Japanese words in each (measured 12/27: 1,000 boxes are 54,000 characters). */
export const WORK_STORY_FLOW_MAX = 60_000
/** All of it together, as JSON: one limit, so that no single long explanation is refused. */
export const WORK_STORY_MAX = 600_000

/** More boxes or arrows than this is not a picture anyone reads: it is taken as one that cannot be read. */
const BOXES_MAX = 1_000
const ARROWS_MAX = 2_000

/** `at`: a box `s3`, an arrow `s3>s5`, the whole work `all`, or something that may happen any time `any`. */
export interface WorkStoryNote { at: string; text: string }
/** The boxes a new box was split from or merged from. */
export interface WorkStoryOrigin { at: string; was: string[] }
export interface WorkStory {
  format: typeof WORK_STORY_FORMAT
  title: string
  /** What is hard about it, in the person's words. */
  trouble: string
  flow: string
  /** What the person said or showed, where it was seen included. */
  notes: WorkStoryNote[]
  /** What is not settled: unknown, a guess of the AI nobody confirmed, or two accounts that do not agree. Never written into `notes`. */
  open: WorkStoryNote[]
  from: WorkStoryOrigin[]
}

/** Business days whoever receives a story has to answer, unless the person handing it over says otherwise. */
export const WORK_STORY_REPLY_DAYS = 3

/** What a version handed over is: how the work is `now`, or how it could be. The one list: a kind outside it is not written, and not read as either. */
export const STORY_VERSION_KINDS = ['now', 'proposal'] as const
export type StoryVersionKind = (typeof STORY_VERSION_KINDS)[number]
export const storyVersionKind = (v: unknown): StoryVersionKind | null => STORY_VERSION_KINDS.find(k => k === v) ?? null

const KEYS = ['format', 'title', 'trouble', 'flow', 'notes', 'open', 'from'] as const
const filled = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** Problem codes (never the text), empty when the shape is right. */
export function workStoryProblems(value: unknown): string[] {
  if (!isObj(value)) return ['story.NOT_OBJECT']
  const problems: string[] = []
  if (!keysExactly(value, KEYS, 'story', problems)) return problems
  if (value.format !== WORK_STORY_FORMAT) problems.push('story.format.UNKNOWN')
  if (!filled(value.title) || value.title.length > WORK_STORY_TITLE_MAX) problems.push('story.title.INVALID')
  if (typeof value.trouble !== 'string') problems.push('story.trouble.INVALID')
  if (typeof value.flow !== 'string') problems.push('story.flow.INVALID')
  else if (value.flow.length > WORK_STORY_FLOW_MAX) problems.push('story.flow.TOO_LONG')
  const list = (key: 'notes' | 'open' | 'from', keys: readonly string[], right: (o: Record<string, unknown>) => boolean) => {
    const v = value[key]
    if (!Array.isArray(v)) { problems.push(`story.${key}.INVALID`); return }
    v.forEach((o, i) => {
      const where = `story.${key}.${i}`
      if (!isObj(o)) problems.push(`${where}.INVALID`)
      else if (keysExactly(o, keys, where, problems) && !right(o)) problems.push(`${where}.INVALID`)
    })
  }
  const note = (o: Record<string, unknown>) => filled(o.at) && filled(o.text)
  list('notes', ['at', 'text'], note)
  list('open', ['at', 'text'], note)
  list('from', ['at', 'was'], o => filled(o.at) && Array.isArray(o.was) && o.was.length > 0 && o.was.every(filled))
  if (problems.length === 0 && JSON.stringify(value).length > WORK_STORY_MAX) problems.push('story.TOO_LONG')
  return problems
}

export interface FlowReading {
  /** Every box by its id, numbered or not, with its words ('' when it has none). */
  boxes: Map<string, string>
  /** Boxes written with two different words: two boxes under one number (`boxes` has the later one). */
  twoWords: Set<string>
  /** Every arrow as `s3>s5`, with its words (one entry per arrow drawn). */
  arrows: Map<string, string[]>
  /** Every group (`subgraph`) by its id, with its words and the group it stands in. */
  groups: Map<string, { words: string; in: string | null }>
  /** The group each grouped box stands in: the first one it is written in. */
  groupOf: Map<string, string>
  /** How it is drawn, as written: a box's shape by its id, an arrow's line by `s3>s5`, and every line that is none of these at ''. */
  look: Map<string, string>
}

const LINK = /(<?(?:-\.+-?|\.{1,9}-|-{2,}|={2,}|~{3,})[>ox]?)/
/** A link that only opens its words: `a -- words --> b`. */
const OPENS_WORDS = /^<?(?:--|-\.|==)$/
const plain = (s: string) => s.normalize('NFC').replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim()

const EDGE = new Set('|()[]{}/\\ \t\n')
function inside(s: string): string {
  const [from, to] = within(s)
  return s.slice(from, to)
}
function within(s: string): [number, number] {
  let from = 0
  let to = s.length
  while (from < to && EDGE.has(s[from])) from++
  while (to > from && EDGE.has(s[to - 1])) to--
  return [from, to]
}

/**
 * The boxes and arrows of a flowchart; empty for any other text and for one with too many of them.
 * Every step is linear in the text (a broken picture must not stop the server): no pattern below may scan the same run twice.
 */
export function readFlow(flow: string): FlowReading {
  const boxes = new Map<string, string>()
  const twoWords = new Set<string>()
  const arrows = new Map<string, string[]>()
  const groups: FlowReading['groups'] = new Map()
  const groupOf = new Map<string, string>()
  const looks = new Map<string, string[]>()
  const looksAt = (at: string, how: string) => { const all = looks.get(at); if (all) all.push(how); else looks.set(at, [how]) }
  const nothing = (): FlowReading => ({ boxes: new Map(), twoWords: new Set(), arrows: new Map(), groups: new Map(), groupOf: new Map(), look: new Map() })
  const head = /^[ \t]*(?:flowchart|graph)\b(?:[ \t]+(?:TB|TD|BT|LR|RL)\b)?/m.exec(flow)
  if (!head) return nothing()
  // Words are put aside first (quoted, on an arrow, in a box), so that nothing written in them reads as an arrow.
  const kept: string[] = []
  const aside = (m: string) => `\uE000${kept.push(m) - 1}\uE001`
  const back = (s: string): string => s.replace(/\uE000(\d+)\uE001/g, (_, n: string) => back(kept[Number(n)] ?? ''))
  const words = (s: string) => plain(inside(back(s)).replace(/^"|"$/g, ''))
  const text = flow.slice(head.index + head[0].length)
    .replace(/[\uE000\uE001]/g, '')
    .replace(/^[ \t]*%%.*$/gm, '')
    .replace(/"[^"]*"/g, aside)
    .replace(/\|[^|\n]*\|/g, aside)
    .replace(/[[({][^\])}\n]*(?:[\])}]+|$)/gm, aside)

  // `alone`: a line that is only a box. A bare word there is not one (`end`, `subgraph …`, `style …`).
  const boxOf = (s: string, alone: boolean): string | null => {
    const m = /^([\p{L}\p{N}_]+)@?(?:(\uE000\d+\uE001)|:::|$)/u.exec(s.trim())
    if (!m) return null
    // In a group, a name alone on a line lists a box of the picture as one of its own.
    if (open.length > 0 && !groupOf.has(m[1])) groupOf.set(m[1], open[open.length - 1])
    const raw = m[2] ? kept[Number(m[2].slice(1, -1))] : ''
    const [from, to] = within(raw)
    const how = (raw.slice(0, from) + raw.slice(to) + s.trim().slice(m[0].length - (m[0].endsWith(':::') ? 3 : 0))).replace(/\s+/g, '')
    if (how) looksAt(m[1], how)
    if (alone && !m[2]) return null
    const said = m[2] ? words(m[2]) : ''
    const had = boxes.get(m[1])
    if (said && had && said !== had) twoWords.add(m[1])
    if (m[2] || had === undefined) boxes.set(m[1], said)
    return m[1]
  }
  let drawn = 0
  /** The groups the line stands in, outermost first. */
  const open: string[] = []
  looksAt('', plain(head[0]))
  for (const raw of text.split(/[\n;]/)) {
    const line = raw.trim()
    if (line === '') continue
    const group = /^subgraph\b\s*([^\s\uE000]*)\s*(?:(\uE000\d+\uE001)|$)?/.exec(line)
    if (group) {
      const id = group[1] || `group ${groups.size + 1}`
      if (!groups.has(id)) groups.set(id, { words: group[2] ? words(group[2]) : words(line.slice('subgraph'.length)), in: open[open.length - 1] ?? null })
      open.push(id)
      continue
    }
    if (line === 'end') { open.pop(); continue }
    const parts = line.split(LINK)
    let before = parts[0].split('&').map(s => boxOf(s, parts.length === 1))
    if (parts.length === 1 && before[0] === null && !groupOf.has(line)) looksAt('', plain(back(line)))
    for (let i = 1; i < parts.length; i += 2) {
      let said = ''
      const link = parts[i]
      if (OPENS_WORDS.test(parts[i]) && i + 2 < parts.length) { said = words(parts[i + 1]); i += 2 }
      let next = parts[i + 1].trim()
      const onArrow = /^\uE000(\d+)\uE001/.exec(next)
      if (onArrow && kept[Number(onArrow[1])].startsWith('|')) { said = words(onArrow[0]); next = next.slice(onArrow[0].length) }
      const after = next.split('&').map(s => boxOf(s, false))
      for (const a of before) for (const b of after) {
        if (++drawn > ARROWS_MAX) return nothing()
        if (a === null || b === null) continue
        arrows.set(`${a}>${b}`, [...(arrows.get(`${a}>${b}`) ?? []), said])
        looksAt(`${a}>${b}`, link + parts[i])
      }
      before = after
    }
    if (boxes.size > BOXES_MAX) return nothing()
  }
  for (const id of groupOf.keys()) if (!boxes.has(id)) groupOf.delete(id)
  return { boxes, twoWords, arrows, groups, groupOf, look: new Map([...looks].map(([at, all]) => [at, all.sort().join('\n')])) }
}

/** The groups around, from `group` itself outwards; `outer`: the group one stands in. */
export function groupsOutwards(group: string | null | undefined, outer: (group: string) => string | null | undefined): string[] {
  const all: string[] = []
  for (let g = group ?? null; g !== null; g = outer(g) ?? null) all.push(g)
  return all
}

/**
 * Whether a person may hand a story to themselves (be its 担当). Only who spoke: either keeping their own writing as how
 * the work is now (`to` null, from their draft: nobody is added and nothing is asked of anyone), or as the one of a group or
 * a department who looks. `from` 'version': how the work is now, passed on as it is — they have it already.
 */
export function mayReceiveOwn({ speaker, from, to }: { speaker: boolean; from: 'draft' | 'version'; to: 'user' | 'group' | 'department' | null }): boolean {
  return speaker && to !== 'user' && (to !== null || from === 'draft')
}

/** A number as it is compared, however it was written. */
export const place = (at: string) => at.normalize('NFC').replace(/\s+/g, '')

export interface NumberCheck {
  /** Explanations and open questions whose number is not in the picture. They are still in the story: have the AI fix the number. */
  loose: WorkStoryNote[]
  /** Numbered boxes with no explanation yet: what to ask about next. */
  bare: string[]
}

export function numberCheck(story: WorkStory): NumberCheck {
  const { boxes, arrows } = readFlow(story.flow)
  const known = (at: string) => at === 'all' || at === 'any' || boxes.has(at) || arrows.has(at)
  const explained = new Set(story.notes.map(n => place(n.at)))
  return {
    loose: [...story.notes, ...story.open].filter(n => !known(place(n.at))),
    bare: [...boxes.keys()].filter(b => /^s\d+$/.test(b) && !explained.has(b)),
  }
}

export type WorkStoryChange =
  | { kind: 'title' | 'trouble'; was: string; now: string }
  | { kind: 'box-gone'; at: string; was: string; became: string[] }
  | { kind: 'box-added'; at: string; now: string; from: string[] }
  | { kind: 'box-words'; at: string; was: string; now: string }
  | { kind: 'arrow-gone' | 'arrow-added' | 'arrow-words' | 'notes' | 'open'; at: string; was: string[]; now: string[] }
  /** Boxes that stood in one group (names, outermost first; none: in no group) and stand in another now, or whose group has another name. */
  | { kind: 'group'; was: string[]; now: string[]; boxes: string[] }
  /** The picture's text is not the same. Always told; `rest`: with something in it that no other change here names, seen only in the two pictures. */
  | { kind: 'picture'; rest?: true }

/** What changed from the version `now` is based on. Empty only when both say the same (`from` is where numbers come from, not something said). */
export function compareWithBase(base: WorkStory, now: WorkStory): WorkStoryChange[] {
  const changes: WorkStoryChange[] = []
  for (const kind of ['title', 'trouble'] as const) if (base[kind] !== now[kind]) changes.push({ kind, was: base[kind], now: now[kind] })

  const a = readFlow(base.flow)
  const b = readFlow(now.flow)
  const origins = now.from.map(o => ({ at: place(o.at), was: o.was.map(place) })).filter(o => b.boxes.has(o.at))
  // A picture that cannot be read has no boxes to say 「なくなった」 or 「増えた」 of; an empty one really has none.
  const read = [[base, a], [now, b]] as const
  const both = read.every(([story, flow]) => flow.boxes.size > 0 || story.flow.trim() === '')
  const named = both ? namedChanges(a, b, origins) : []
  if (base.flow.trim() !== now.flow.trim()) changes.push({ kind: 'picture', ...(!both || drawnOtherwise(a, b) || (!named.some(c => c.kind === 'group') && groupedOtherwise(a, b)) ? { rest: true as const } : {}) })
  changes.push(...named)

  for (const kind of ['notes', 'open'] as const) {
    eachPlace(byPlace(base[kind]), byPlace(now[kind]), (at, was, is) => changes.push({ kind, at, was, now: is }))
  }
  return changes
}

function namedChanges(a: FlowReading, b: FlowReading, origins: readonly WorkStoryOrigin[]): WorkStoryChange[] {
  const changes: WorkStoryChange[] = []
  for (const [at, was] of a.boxes) {
    const words = b.boxes.get(at)
    if (words === undefined) changes.push({ kind: 'box-gone', at, was, became: origins.filter(o => o.was.includes(at)).map(o => o.at) })
    else if (words !== was) changes.push({ kind: 'box-words', at, was, now: words })
  }
  for (const [at, words] of b.boxes) {
    // Only what the base really has: a number from elsewhere is not an origin.
    if (!a.boxes.has(at)) changes.push({ kind: 'box-added', at, now: words, from: origins.filter(o => o.at === at).flatMap(o => o.was).filter(w => a.boxes.has(w)) })
  }
  eachPlace(a.arrows, b.arrows, (at, was, is) =>
    changes.push({ kind: was.length === 0 ? 'arrow-added' : is.length === 0 ? 'arrow-gone' : 'arrow-words', at, was, now: is }))
  // By the groups' names: one without a name has only its turn in the text for an id.
  const around = (read: FlowReading, at: string) => groupsOutwards(read.groupOf.get(at), g => read.groups.get(g)?.in).map(g => read.groups.get(g)!.words).reverse()
  const moved = new Map<string, Extract<WorkStoryChange, { kind: 'group' }>>()
  for (const at of a.boxes.keys()) {
    if (!b.boxes.has(at) || a.groups.has(at) || b.groups.has(at)) continue
    const [was, is] = [around(a, at), around(b, at)]
    const key = JSON.stringify([was, is])
    if (JSON.stringify(was) === JSON.stringify(is)) continue
    const one = moved.get(key) ?? { kind: 'group', was, now: is, boxes: [] }
    one.boxes.push(at)
    moved.set(key, one)
  }
  return [...changes, ...moved.values()]
}

/** A box or an arrow of both drawn another way, or another line that is neither. */
function drawnOtherwise(a: FlowReading, b: FlowReading): boolean {
  if (a.look.get('') !== b.look.get('')) return true
  for (const at of a.boxes.keys()) if (b.boxes.has(at) && a.look.get(at) !== b.look.get(at)) return true
  for (const [at, said] of a.arrows) if (b.arrows.get(at)?.length === said.length && a.look.get(at) !== b.look.get(at)) return true
  return false
}

/** The same names around every box, yet not the same boxes together: two groups of one name. */
function groupedOtherwise(a: FlowReading, b: FlowReading): boolean {
  const together = (read: FlowReading, other: FlowReading) => {
    const all = new Map<string, string[]>()
    for (const [at, group] of read.groupOf) if (other.boxes.has(at)) { const g = all.get(group); if (g) g.push(at); else all.set(group, [at]) }
    return JSON.stringify([...all.values()].map(g => g.sort().join('\n')).sort())
  }
  return together(a, b) !== together(b, a)
}

function byPlace(notes: readonly WorkStoryNote[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const n of notes) { const here = map.get(place(n.at)); if (here) here.push(n.text); else map.set(place(n.at), [n.text]) }
  return map
}

/** Every place whose texts are not the same in both, whatever order they were written in. */
function eachPlace(a: Map<string, string[]>, b: Map<string, string[]>, tell: (at: string, was: string[], now: string[]) => void): void {
  const same = (x: string[], y: string[]) => JSON.stringify([...x].sort()) === JSON.stringify([...y].sort())
  for (const at of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(at) ?? []
    const now = b.get(at) ?? []
    if (!same(was, now)) tell(at, was, now)
  }
}
