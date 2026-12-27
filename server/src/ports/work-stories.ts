import type { StoryVersionKind } from '../../shared/core/work-story'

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

/** A version without its text. */
export interface WorkStoryVersionLine {
  storyId: string
  version: number
  /** 'unknown': a kind this server does not know (a newer one wrote it). */
  kind: StoryVersionKind | 'unknown'
  base: number | null
  madeBy: string
  madeAt: string
  hash: string
  /** Its text is gone. */
  erased: boolean
}

export interface WorkStoryVersionRow extends WorkStoryVersionLine {
  /** The story's canonical text; null: erased. */
  story: string | null
}

export interface WorkStoryRepository {
  /** One writer's own; there is no way to ask for a story's drafts without saying whose. */
  draftOf(storyId: string, userId: string): WorkStoryDraftRow | null
  /** Save over the draft as it was at `seen` (0: there was none). Its new `rev`; null: it moved meanwhile, nothing written. */
  saveDraft(row: Omit<WorkStoryDraftRow, 'rev'>, seen: number): number | null
  /** False when that number is taken: two at once, one wins. */
  addVersion(row: Omit<WorkStoryVersionLine, 'kind' | 'erased'> & { kind: StoryVersionKind; story: string }): boolean
  version(storyId: string, version: number): WorkStoryVersionRow | null
  /** Oldest first, without their texts: a big story handed over many times is not read whole to list it. */
  versions(storyId: string): WorkStoryVersionLine[]
  /** The operator's erasure (record-contents.ts): every writer's draft, and every version's text. How many texts went, drafts included. */
  erase(storyId: string): number
  /** Forget one writer's own draft as it was at `seen`. False: it moved meanwhile, or there is none. A later one never has a `rev` this one had. */
  dropDraft(storyId: string, userId: string, seen: number): boolean
}
