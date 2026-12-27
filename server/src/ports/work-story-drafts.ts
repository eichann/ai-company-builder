/** What each person is still writing of a 「仕事の説明」 (services/work-stories.ts). Behind the company handle. */
export interface WorkStoryDraftRow {
  storyId: string
  userId: string
  /** Moved by every save. */
  rev: number
  /** The version it is written from; null: none. */
  base: number | null
  /** The story as JSON. */
  body: string
  updatedAt: string
}

export interface WorkStoryDraftRepository {
  /** One writer's own; there is no way to ask for a story's drafts without saying whose. */
  of(storyId: string, userId: string): WorkStoryDraftRow | null
  /** Save over the draft as it was at `seen` (0: there was none). False: it moved meanwhile, nothing written. */
  save(row: Omit<WorkStoryDraftRow, 'rev'>, seen: number): boolean
  /** The operator's erasure (record-contents.ts): every writer's. */
  erase(storyId: string): void
}
