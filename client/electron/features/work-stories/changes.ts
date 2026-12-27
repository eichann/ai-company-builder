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
  /** New boxes that were split or merged from others; each entry replaces that box's own (`was` empty: none). */
  from?: Array<{ at: string; was: string[] }>
}

export interface Replaced { kind: 'notes' | 'open' | 'title' | 'trouble'; at?: string; was: string[] }
export type Applied =
  | { ok: true; story: WorkStory; replaced: Replaced[] }
  | { ok: false; code: 'NOT_ONE_PLACE' | 'DRAWN_FROM_ANOTHER' | 'NUMBER_USED' | 'BAD_STORY'; error: string; [detail: string]: unknown }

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
  const reused = usedNumbers(before, flow, now.base)
  if (reused.length > 0) {
    return { ok: false, code: 'NUMBER_USED', numbers: reused, next_number: nextNumber([before, now.base]), error: 'この番号は、前の版で別の箱に使っています。新しい箱には next_number からの番号を付けてください。何も変えていません。' }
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
  const problems = workStoryProblems(story)
  return problems.length === 0 ? { ok: true, story, replaced }
    : { ok: false, code: 'BAD_STORY', problems: problems.slice(0, 20), error: '仕事の説明の形になりませんでした。何も変えていません。' }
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
    for (const n of [...s.notes, ...s.open]) see(spot(n.at))
    for (const o of s.from) { see(spot(o.at)); o.was.forEach(w => see(spot(w))) }
  }
  return `s${most + 1}`
}
