/** What is written of a 「仕事の説明」 (services/work-stories.ts): each person's draft, and the versions. Behind the company handle. */
export interface WorkStoryDraftRow {
  storyId: string
  userId: string
  /** Moved by every save. */
  rev: number
  /** The version it is written from; null: none. */
  base: number | null
  /** The story as JSON. */
  story: string
  updatedAt: string
}

export interface WorkStoryVersionRow {
  storyId: string
  version: number
  /** How the work is now, or how it could be. */
  kind: 'now' | 'proposal'
  base: number | null
  madeBy: string
  madeAt: string
  hash: string
  /** The story's canonical text; null: erased. */
  story: string | null
}

export interface WorkStoryRepository {
  /** One writer's own; there is no way to ask for a story's drafts without saying whose. */
  draftOf(storyId: string, userId: string): WorkStoryDraftRow | null
  /** Save over the draft as it was at `seen` (0: there was none). False: it moved meanwhile, nothing written. */
  saveDraft(row: Omit<WorkStoryDraftRow, 'rev'>, seen: number): boolean
  /** False when that number is taken: two at once, one wins. */
  addVersion(row: Omit<WorkStoryVersionRow, 'story'> & { story: string }): boolean
  version(storyId: string, version: number): WorkStoryVersionRow | null
  /** Oldest first. */
  versions(storyId: string): WorkStoryVersionRow[]
  /** The operator's erasure (record-contents.ts): every writer's draft, and every version's text. How many texts went. */
  erase(storyId: string): number
}
