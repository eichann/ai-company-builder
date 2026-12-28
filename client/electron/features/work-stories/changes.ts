// Putting the AI's changes into a 「仕事の説明」 (shared/core/work-story.ts). The AI hands over only the places it changes,
// never the whole text, so nothing a person said can fall out on the way through it. All of the changes stand or none does,
// and what a change took away is answered back, so that a wrong one is seen and can be put back. Pure.
import { neutralizeOutsideText as asRead } from '../../../../shared/core/outside-text'
import { place, readFlow, workStoryProblems, type WorkStory, type WorkStoryNote } from '../../../../shared/core/work-story'

/** At one number: `add` one text, or `set` its whole list (empty: none left there). */
export type NoteChange = { at: string; add: string } | { at: string; set: string[] }
export interface StoryChanges {
  title?: string
  trouble?: string
  /** `find` must stand in the picture exactly once. In the order given. */
  picture?: Array<{ find: string; replace: string }>
  /** The picture anew; `rev`: the draft it was drawn from, so another consultation's drawing is never replaced unseen. */
  redraw?: { flow: string; rev: number }
  notes?: NoteChange[]
  open?: NoteChange[]
  /** Numbers whose words change while the box stays the same one, or a box put back: its explanations are still about it. */
  same_box?: string[]
  /** New boxes that were split or merged from others; each entry replaces that box's own (`was` empty: none). */
  from?: Array<{ at: string; was: string[] }>
}

/** `box`, `arrow`: one gone from the picture, or (`now`) one that reads otherwise; an arrow's words are its condition ('': none). */
export interface Replaced { kind: 'notes' | 'open' | 'title' | 'trouble' | 'box' | 'arrow'; at?: string; was: string[]; now?: string[] }
export type Applied =
  | { ok: true; story: WorkStory; replaced: Replaced[] }
  /** `error`: the first line is what the person reads in the consultation; what the AI does next stands below it. */
  | { ok: false; code: 'NOT_ONE_PLACE' | 'DRAWN_FROM_ANOTHER' | 'NUMBER_USED' | 'TWO_BOXES' | 'EXPLAINED_BOX' | 'BAD_STORY'; error: string; [detail: string]: unknown }

/** Where `find` begins, as `split` would part there. */
function places(text: string, find: string): number[] {
  const all: number[] = []
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length)) all.push(i)
  return all
}

/**
 * Texts given back as the AI read them are the very ones that were there (`left`: the ones not given back). Each one once:
 * two may read the same, and one written just as it was is that one.
 */
function asItWas(had: readonly string[], given: readonly string[]): { texts: string[]; left: string[] } {
  const left = [...had]
  const take = (same: (t: string) => boolean): string | undefined => { const i = left.findIndex(same); return i < 0 ? undefined : left.splice(i, 1)[0] }
  const texts: Array<string | undefined> = given.map(text => take(t => t === text))
  return { texts: given.map((text, i) => texts[i] ?? take(t => asRead(t) === asRead(text)) ?? had.find(t => asRead(t) === asRead(text)) ?? text), left }
}

/** What of a picture is given back as one: a line; a box with its number; the words of a box or an arrow alone. */
const PICTURE_PIECES = [/[^\n]+/g, /(?<![\p{L}\p{N}_])[\p{L}\p{N}_]+@?[[({/\\>]+(?:"[^"]*"|[^"\])}\n]*)/gu, /"[^"]*"|\|[^|\n]*\|/g] as const
const pictureAsItWas = (was: string, given: string): string => asRead(was) === was ? given : PICTURE_PIECES.reduce((now, piece) => {
  const { texts } = asItWas(was.match(piece) ?? [], now.match(piece) ?? [])
  return now.replace(piece, () => texts.shift()!)
}, given)

/** Numbers that hold two boxes in a picture. */
export const twoBoxes = (flow: string): string[] => [...readFlow(flow).twoWords]

/** `handed`: the versions the draft is told against, whose numbers stand for their boxes: the one it goes on from, and how the work is now. */
export function applyStoryChanges(before: WorkStory, changes: StoryChanges, now: { rev: number; handed: readonly WorkStory[] }): Applied {
  const replaced: Replaced[] = []
  if (changes.redraw && changes.redraw.rev !== now.rev) {
    return { ok: false, code: 'DRAWN_FROM_ANOTHER', error: 'ほかの相談で書き変わっていたので、まだ何も変えていません\nもう一度読んでから、図を描き直してください。' }
  }
  let flow = changes.redraw?.flow ?? before.flow
  for (const { find, replace } of changes.picture ?? []) {
    // Found as the AI read it (its brackets are turned, one for one), changed where it stands.
    const at = find === '' ? [] : places(asRead(flow), asRead(find))
    const parts = at.length === 1 ? [flow.slice(0, at[0]), flow.slice(at[0] + find.length)] : []
    if (parts.length !== 2) {
      return { ok: false, code: 'NOT_ONE_PLACE', find: find.slice(0, 200), found: at.length, error: '図の中の直す所を1つに決められず、まだ何も変えていません\nwork_story_read で今の図の文を読み、そこだけにある長さで find を書いてください。' }
    }
    flow = parts.join(replace)
  }
  flow = pictureAsItWas(before.flow, flow)
  const drawn = flow !== before.flow
  const twice = drawn ? twoBoxes(flow) : []
  if (twice.length > 0) {
    return { ok: false, code: 'TWO_BOXES', numbers: twice, next_number: nextNumber([before, ...now.handed]), error: '同じ番号の箱が2つできてしまうので、まだ何も変えていません\nwork_story_read で今の図を読み、新しい箱には next_number からの番号を付けてください。言い方を変えるだけなら、図の中の同じ番号を全部そろえてください。' }
  }
  const same = new Set(changes.same_box?.map(place))
  const reused = usedNumbers(before, flow, now.handed).filter(at => !same.has(at))
  if (reused.length > 0) {
    return { ok: false, code: 'NUMBER_USED', numbers: reused, next_number: nextNumber([before, ...now.handed]), error: '前の版で別の箱に使った番号なので、まだ何も変えていません\n新しい箱には next_number からの番号を付けてください。' }
  }
  const was = readFlow(before.flow)
  const is = drawn ? readFlow(flow) : was
  const had = was.boxes
  const has = is.boxes
  for (const [at, words] of had) {
    const now = has.get(at)
    if (now !== words) replaced.push({ kind: 'box', at, was: [words], ...(now === undefined ? {} : { now: [now] }) })
  }
  for (const [at, words] of was.arrows) {
    const now = is.arrows.get(at)
    if (!now || [...now].sort().join('\n') !== [...words].sort().join('\n')) replaced.push({ kind: 'arrow', at, was: words, ...(now ? { now } : {}) })
  }
  const field = (kind: 'title' | 'trouble'): string => {
    const said = changes[kind]
    if (said === undefined || asItWas([before[kind]], [said]).left.length === 0) return before[kind]
    if (before[kind] !== '') replaced.push({ kind, was: [before[kind]] })
    return said
  }
  const list = (kind: 'notes' | 'open'): WorkStoryNote[] => (changes[kind] ?? []).reduce<WorkStoryNote[]>((all, change) => {
    const at = place(change.at)
    const here = all.filter(n => place(n.at) === at)
    if ('add' in change) return here.some(n => asRead(n.text) === asRead(change.add)) ? all : [...all, { at, text: change.add }]
    const { texts: set, left: gone } = asItWas(here.map(n => n.text), change.set)
    if (gone.length > 0) replaced.push({ kind, at, was: gone })
    return [...all.filter(n => place(n.at) !== at), ...set.map(text => ({ at, text }))]
  }, before[kind])
  const origins = changes.from?.map(o => ({ at: place(o.at), was: o.was.map(place) })) ?? []
  const story: WorkStory = {
    ...before, title: field('title'), trouble: field('trouble'), flow, notes: list('notes'), open: list('open'),
    from: [...before.from.filter(o => !origins.some(n => n.at === place(o.at))), ...origins.filter(o => o.was.length > 0)],
  }
  // What was said about a number stays with the box it was said about: another box there would take it for its own.
  const stays = [...before.notes, ...before.open].filter(n => [...story.notes, ...story.open].some(m => place(m.at) === place(n.at) && m.text === n.text))
  const explained = new Set(stays.flatMap(n => place(n.at).split('>')))
  const known = now.handed.map(s => readFlow(s.flow).boxes)
  const others = [...has].filter(([at, words]) => explained.has(at) && !same.has(at) && had.get(at) !== '' && had.get(at) !== words && (had.has(at) || !known.some(boxes => boxes.get(at) === words)))
  if (others.length > 0) {
    return {
      ok: false, code: 'EXPLAINED_BOX', boxes: others.slice(0, 20).map(([at, words]) => ({ at, was: had.get(at), now: words })), next_number: nextNumber([before, ...now.handed]),
      error: '残っている説明が別の箱に付いてしまうので、まだ何も変えていません\n別の箱なら next_number からの番号を付けてください。同じ箱の言い方を変えるだけの時と、消した箱を戻す時は、その番号を same_box に入れてください。',
    }
  }
  const problems = workStoryProblems(story)
  return problems.length === 0 ? { ok: true, story, replaced }
    : { ok: false, code: 'BAD_STORY', problems: problems.slice(0, 20), error: '仕事の説明の形にならず、まだ何も変えていません' }
}

/** New boxes under a number that only another box has in a version handed over: the comparison would take them for that box. */
function usedNumbers(before: WorkStory, flow: string, handed: readonly WorkStory[]): string[] {
  const had = readFlow(before.flow).boxes
  const were = handed.map(s => readFlow(s.flow).boxes)
  return [...readFlow(flow).boxes]
    .filter(([at, words]) => !had.has(at) && were.some(boxes => boxes.has(at)) && !were.some(boxes => boxes.get(at) === words)).map(([at]) => at)
}

/** The first number no box of these has or had. */
export function nextNumber(stories: readonly WorkStory[]): string {
  let most = 0
  const see = (at: string) => { const n = /^s(\d{1,9})$/.exec(at); if (n) most = Math.max(most, Number(n[1])) }
  for (const s of stories) {
    for (const at of readFlow(s.flow).boxes.keys()) see(at)
    for (const n of [...s.notes, ...s.open]) see(place(n.at))
    for (const o of s.from) { see(place(o.at)); o.was.forEach(w => see(place(w))) }
  }
  return `s${most + 1}`
}
