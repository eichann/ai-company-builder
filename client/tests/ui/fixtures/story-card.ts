// The card of a 「仕事の説明」 at each point of its way, on the fictional work of ./work-stories.
import { chooseStory, type StoryCardNow } from '../../../shared/work-story-card'
import type { StoryVersionLine, StoryRead } from '../../../../shared/types/work-stories'
import type { WorkStory } from '../../../../shared/core/work-story'
import { COMPARED, DONE, TALKING } from './work-stories'

export const MEMBERS = [{ id: 'u-tanaka', name: '田中' }, { id: 'u-sato', name: '佐藤' }, { id: 'u-suzuki', name: '鈴木' }]
const TEXTS: Record<string, WorkStory> = { talking: TALKING, done: DONE, proposed: COMPARED }

export const line = (version: number, kind: 'now' | 'proposal', madeBy: string, hash: keyof typeof TEXTS | string, base: number | null = null): StoryVersionLine =>
  ({ version, kind, madeBy, hash, base, madeAt: `2026-12-2${version}T03:00:00.000Z` })
export const draftOf = (hash: keyof typeof TEXTS, base: number | null = null): StoryRead['draft'] => ({ rev: 3, hash, base, story: TEXTS[hash], updatedAt: '2026-12-26T03:00:00.000Z' })
export const viewOf = (over: Partial<StoryRead>): StoryRead =>
  ({ id: 'work_story-hiring01', title: DONE.title, speaker: 'u-tanaka', speakerHere: true, writable: true, versions: [], draft: null, recordVersion: 4, tasks: [], ...over })

export const VIEWS = {
  /** Told to its end, handed to nobody yet. */
  first: viewOf({ draft: draftOf('done') }),
  /** Handed over; its writer's draft still says the same. */
  handed: viewOf({ versions: [line(1, 'now', 'u-tanaka', 'done')], draft: draftOf('done', 1), tasks: [{ id: 'task-1', version: 1, assignee: 'u-sato' }] }),
  /** A proposal came back. */
  proposed: viewOf({ versions: [line(1, 'now', 'u-tanaka', 'done'), line(2, 'proposal', 'u-sato', 'proposed', 1)], draft: draftOf('done', 1), tasks: [{ id: 'task-1', version: 1, assignee: 'u-sato' }] }),
  /** …while its writer had begun to write on. */
  both: viewOf({ versions: [line(1, 'now', 'u-tanaka', 'done'), line(2, 'proposal', 'u-sato', 'proposed', 1)], draft: draftOf('talking', 1), tasks: [{ id: 'task-1', version: 1, assignee: 'u-sato' }] }),
  /** Its writer's draft is from before the work was said another way. */
  behind: viewOf({ versions: [line(1, 'now', 'u-tanaka', 'done'), line(2, 'now', 'u-tanaka', 'proposed', 1)], draft: draftOf('talking', 1) }),
  /** The maker's own words on what was handed over. */
  proposing: viewOf({ versions: [line(1, 'now', 'u-tanaka', 'done')], draft: draftOf('proposed', 1), tasks: [{ id: 'task-1', version: 1, assignee: 'u-sato' }] }),
}

export function cardOf(view: StoryRead, me: string, asked?: number): StoryCardNow {
  const choice = chooseStory(view, me, asked)
  const text = (version: number | null) => TEXTS[view.versions.find(v => v.version === version)?.hash ?? ''] ?? null
  return { view, me, choice, story: choice?.version === null ? view.draft!.story : text(choice?.version ?? null), against: text(choice?.against ?? null) }
}
