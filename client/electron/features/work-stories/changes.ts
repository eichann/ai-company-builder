// Putting the AI's changes into a 「仕事の説明」 (shared/core/work-story.ts). The AI hands over only the places it changes,
// never the whole text, so nothing a person said can fall out on the way through it. All of the changes stand or none does,
// and what a change took away is answered back, so that a wrong one is seen and can be put back. Pure.
import { readFlow, workStoryProblems, type WorkStory, type WorkStoryNote } from '../../../../shared/core/work-story'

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

/** `box`: a box gone from the picture, or (`now`) one that reads otherwise. */
export interface Replaced { kind: 'notes' | 'open' | 'title' | 'trouble' | 'box'; at?: string; was: string[]; now?: string }
export type Applied =
  | { ok: true; story: WorkStory; replaced: Replaced[] }
  | { ok: false; code: 'NOT_ONE_PLACE' | 'DRAWN_FROM_ANOTHER' | 'NUMBER_USED' | 'TWO_BOXES' | 'EXPLAINED_BOX' | 'BAD_STORY'; error: string; [detail: string]: unknown }

/** A number however it was written: `s2 > s4` is `s2>s4`. */
export const spot = (at: string) => at.normalize('NFC').replace(/\s+/g, '')

export function applyStoryChanges(before: WorkStory, changes: StoryChanges, now: { rev: number; base: WorkStory | null }): Applied {
  const replaced: Replaced[] = []
  if (changes.redraw && changes.redraw.rev !== now.rev) {
    return { ok: false, code: 'DRAWN_FROM_ANOTHER', error: '読んだ後に下書きが変わっています。もう一度読んでから、図を描き直してください。何も変えていません。' }
  }
  let flow = changes.redraw?.flow ?? before.flow
  for (const { find, replace } of changes.picture ?? []) {
    const parts = find === '' ? [] : flow.split(find)
    if (parts.length !== 2) {
      return { ok: false, code: 'NOT_ONE_PLACE', find: find.slice(0, 200), found: Math.max(0, parts.length - 1), error: '図の中で、直す所を1つに決められませんでした。work_story_read で今の図の文を読み、そこだけにある長さで find を書いてください。何も変えていません。' }
    }
    flow = parts.join(replace)
  }
  const drawn = flow !== before.flow
  const twice = drawn ? twoBoxes(flow) : []
  if (twice.length > 0) {
    return { ok: false, code: 'TWO_BOXES', numbers: twice, next_number: nextNumber([before, now.base]), error: 'この番号に、違う言葉の箱が2つできます。work_story_read で今の図を読み、新しい箱には next_number からの番号を付けてください。言い方を変えるだけなら、図の中の同じ番号を全部そろえてください。何も変えていません。' }
  }
  const same = new Set(changes.same_box?.map(spot))
  const reused = usedNumbers(before, flow, now.base).filter(at => !same.has(at))
  if (reused.length > 0) {
    return { ok: false, code: 'NUMBER_USED', numbers: reused, next_number: nextNumber([before, now.base]), error: 'この番号は、前の版で別の箱に使っています。新しい箱には next_number からの番号を付けてください。何も変えていません。' }
  }
  const had = readFlow(before.flow).boxes
  const has = drawn ? readFlow(flow).boxes : had
  for (const [at, was] of had) {
    const words = has.get(at)
    if (words !== was) replaced.push({ kind: 'box', at, was: [was], ...(words === undefined ? {} : { now: words }) })
  }
  const field = (kind: 'title' | 'trouble'): string => {
    const said = changes[kind]
    if (said === undefined || said === before[kind]) return before[kind]
    if (before[kind] !== '') replaced.push({ kind, was: [before[kind]] })
    return said
  }
  const list = (kind: 'notes' | 'open'): WorkStoryNote[] => (changes[kind] ?? []).reduce<WorkStoryNote[]>((all, change) => {
    const at = spot(change.at)
    const here = all.filter(n => spot(n.at) === at)
    if ('add' in change) return here.some(n => n.text === change.add) ? all : [...all, { at, text: change.add }]
    const gone = here.map(n => n.text).filter(t => !change.set.includes(t))
    if (gone.length > 0) replaced.push({ kind, at, was: gone })
    return [...all.filter(n => spot(n.at) !== at), ...change.set.map(text => ({ at, text }))]
  }, before[kind])
  const origins = changes.from?.map(o => ({ at: spot(o.at), was: o.was.map(spot) })) ?? []
  const story: WorkStory = {
    ...before, title: field('title'), trouble: field('trouble'), flow, notes: list('notes'), open: list('open'),
    from: [...before.from.filter(o => !origins.some(n => n.at === spot(o.at))), ...origins.filter(o => o.was.length > 0)],
  }
  // What was said about a number stays with the box it was said about: another box there would take it for its own.
  const stays = [...before.notes, ...before.open].filter(n => [...story.notes, ...story.open].some(m => spot(m.at) === spot(n.at) && m.text === n.text))
  const explained = new Set(stays.flatMap(n => spot(n.at).split('>')))
  const known = now.base ? readFlow(now.base.flow).boxes : null
  const others = [...has].filter(([at, words]) => explained.has(at) && !same.has(at) && had.get(at) !== '' && had.get(at) !== words && (had.has(at) || known?.get(at) !== words))
  if (others.length > 0) {
    return {
      ok: false, code: 'EXPLAINED_BOX', boxes: others.slice(0, 20).map(([at, words]) => ({ at, was: had.get(at), now: words })), next_number: nextNumber([before, now.base]),
      error: 'この番号には前の箱の説明が残っていて、別の箱に付いてしまいます。別の箱なら next_number からの番号を付けてください。同じ箱の言い方を変えるだけの時と、消した箱を戻す時は、その番号を same_box に入れてください。何も変えていません。',
    }
  }
  const problems = workStoryProblems(story)
  return problems.length === 0 ? { ok: true, story, replaced }
    : { ok: false, code: 'BAD_STORY', problems: problems.slice(0, 20), error: '仕事の説明の形になりませんでした。何も変えていません。' }
}

/** Numbers that hold two boxes in a picture. */
export const twoBoxes = (flow: string): string[] => [...readFlow(flow).twoWords]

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
    for (const n of [...s.notes, ...s.open]) see(spot(n.at))
    for (const o of s.from) { see(spot(o.at)); o.was.forEach(w => see(spot(w))) }
  }
  return `s${most + 1}`
}
