/** The wire of 「仕事の説明」 (server/src/services/work-stories.ts), as the app reads it. */
import type { StoryVersionKind, WorkStory } from '../core/work-story'

/** A version without its text. `unknown`: a kind this server does not know. `erased`: its text is gone. */
export interface StoryVersionLine {
  version: number
  kind: StoryVersionKind | 'unknown'
  base: number | null
  madeBy: string
  madeAt: string
  hash: string
  erased?: true
}

/** GET /api/companies/:companyId/work-stories/:storyId */
export interface StoryRead {
  id: string
  title: string
  /** Who told the work: proposals go to them, and they alone answer one. */
  speaker: string
  /** They are still in the company: else a proposal goes to nobody. */
  speakerHere: boolean
  /** False while the company's switch is off: nothing can be written. */
  writable: boolean
  versions: StoryVersionLine[]
  /** The caller's own. `hash`: of what is saved, for the press that hands over exactly what was on screen. */
  draft: { rev: number; hash: string; base: number | null; story: WorkStory; updatedAt: string } | null
  /** The record's, moved by every change of it: a press says which one was on screen. */
  recordVersion: number
  /** The やること its hand-overs made, each with the version it is about and whose it is now; only those the caller reads. */
  tasks: Array<{ id: string; version: number; assignee: string }>
}

/** GET …/versions/:version. `story` null: erased. */
export type StoryVersion = StoryVersionLine & { story: WorkStory | null }
