// Putting the AI's changes into a 「仕事の説明」 (shared/core/work-story.ts). The AI hands over only the places it changes,
// never the whole text, so nothing a person said can fall out on the way through it. All of the changes stand or none does,
// and what a change took away is answered back, so that a wrong one is seen and can be put back. Pure.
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

/** Numbers that hold two boxes in a picture. */
export const twoBoxes = (flow: string): string[] => [...readFlow(flow).twoWords]

export function applyStoryChanges(before: WorkStory, changes: StoryChanges, now: { rev: number; base: WorkStory | null }): Applied {
  const replaced: Replaced[] = []
  if (changes.redraw && changes.redraw.rev !== now.rev) {
    return { ok: false, code: 'DRAWN_FROM_ANOTHER', error: 'ほかの相談で書き変わっていたので、まだ何も変えていません\nもう一度読んでから、図を描き直してください。' }
  }
  let flow = changes.redraw?.flow ?? before.flow
  for (const { find, replace } of changes.picture ?? []) {
    const parts = find === '' ? [] : flow.split(find)
    if (parts.length !== 2) {
      return { ok: false, code: 'NOT_ONE_PLACE', find: find.slice(0, 200), found: Math.max(0, parts.length - 1), error: '図の中の直す所を1つに決められず、まだ何も変えていません\nwork_story_read で今の図の文を読み、そこだけにある長さで find を書いてください。' }
    }
    flow = parts.join(replace)
  }
  const drawn = flow !== before.flow
  const twice = drawn ? twoBoxes(flow) : []
  if (twice.length > 0) {
    return { ok: false, code: 'TWO_BOXES', numbers: twice, next_number: nextNumber([before, now.base]), error: '同じ番号の箱が2つできてしまうので、まだ何も変えていません\nwork_story_read で今の図を読み、新しい箱には next_number からの番号を付けてください。言い方を変えるだけなら、図の中の同じ番号を全部そろえてください。' }
  }
  const same = new Set(changes.same_box?.map(place))
  const reused = usedNumbers(before, flow, now.base).filter(at => !same.has(at))
  if (reused.length > 0) {
    return { ok: false, code: 'NUMBER_USED', numbers: reused, next_number: nextNumber([before, now.base]), error: '前の版で別の箱に使った番号なので、まだ何も変えていません\n新しい箱には next_number からの番号を付けてください。' }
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
    if (said === undefined || said === before[kind]) return before[kind]
    if (before[kind] !== '') replaced.push({ kind, was: [before[kind]] })
    return said
  }
  const list = (kind: 'notes' | 'open'): WorkStoryNote[] => (changes[kind] ?? []).reduce<WorkStoryNote[]>((all, change) => {
    const at = place(change.at)
    const here = all.filter(n => place(n.at) === at)
    if ('add' in change) return here.some(n => n.text === change.add) ? all : [...all, { at, text: change.add }]
    const gone = here.map(n => n.text).filter(t => !change.set.includes(t))
    if (gone.length > 0) replaced.push({ kind, at, was: gone })
    return [...all.filter(n => place(n.at) !== at), ...change.set.map(text => ({ at, text }))]
  }, before[kind])
  const origins = changes.from?.map(o => ({ at: place(o.at), was: o.was.map(place) })) ?? []
  const story: WorkStory = {
    ...before, title: field('title'), trouble: field('trouble'), flow, notes: list('notes'), open: list('open'),
    from: [...before.from.filter(o => !origins.some(n => n.at === place(o.at))), ...origins.filter(o => o.was.length > 0)],
  }
  // What was said about a number stays with the box it was said about: another box there would take it for its own.
  const stays = [...before.notes, ...before.open].filter(n => [...story.notes, ...story.open].some(m => place(m.at) === place(n.at) && m.text === n.text))
  const explained = new Set(stays.flatMap(n => place(n.at).split('>')))
  const known = now.base ? readFlow(now.base.flow).boxes : null
  const others = [...has].filter(([at, words]) => explained.has(at) && !same.has(at) && had.get(at) !== '' && had.get(at) !== words && (had.has(at) || known?.get(at) !== words))
  if (others.length > 0) {
    return {
      ok: false, code: 'EXPLAINED_BOX', boxes: others.slice(0, 20).map(([at, words]) => ({ at, was: had.get(at), now: words })), next_number: nextNumber([before, now.base]),
      error: '残っている説明が別の箱に付いてしまうので、まだ何も変えていません\n別の箱なら next_number からの番号を付けてください。同じ箱の言い方を変えるだけの時と、消した箱を戻す時は、その番号を same_box に入れてください。',
    }
  }
  const problems = workStoryProblems(story)
  return problems.length === 0 ? { ok: true, story, replaced }
    : { ok: false, code: 'BAD_STORY', problems: problems.slice(0, 20), error: '仕事の説明の形にならず、まだ何も変えていません' }
}

/** New boxes under a number the version it is based on gives to another box: the comparison would take them for that box. */
function usedNumbers(before: WorkStory, flow: string, base: WorkStory | null): string[] {
  if (!base) return []
  const had = readFlow(before.flow).boxes
  const was = readFlow(base.flow).boxes
  return [...readFlow(flow).boxes].filter(([at, words]) => !had.has(at) && was.has(at) && was.get(at) !== words).map(([at]) => at)
}

/** The first number no box of these has or had. */
export function nextNumber(stories: ReadonlyArray<WorkStory | null>): string {
  let most = 0
  const see = (at: string) => { const n = /^s(\d{1,9})$/.exec(at); if (n) most = Math.max(most, Number(n[1])) }
  for (const s of stories) {
    if (!s) continue
    for (const at of readFlow(s.flow).boxes.keys()) see(at)
    for (const n of [...s.notes, ...s.open]) see(place(n.at))
    for (const o of s.from) { see(place(o.at)); o.was.forEach(w => see(place(w))) }
  }
  return `s${most + 1}`
}
