/**
 * とまり's one-line offer of 「仕事の説明」 and its note on this PC (the tool:
 * electron/features/tomari/work-story-line-tool.ts). Pure: the note's shape and the fixed words live here so the
 * store, the tool and tests share one copy.
 *
 * Invariants:
 * - The note is additive inside とまり's state file (`workStoryLine`, an unknown top-level key to an older app, which
 *   keeps it). Its own `version` changes when its shape does; a shape this version cannot read is never written over.
 * - A declined work is a short name and a day only — never the member's sentence. The note never leaves this PC.
 * - Days are this PC's local days (`YYYY-MM-DD`): the once-a-day guard follows the day the member sees.
 */

export const TOMARI_WORK_STORY_LINE_KEY = 'workStoryLine'
export const TOMARI_WORK_STORY_LINE_VERSION = 1
export const TOMARI_WORK_STORY_LINE_NAME_MAX = 40
export const TOMARI_WORK_STORY_LINE_DECLINED_MAX = 100

/** The one sentence the tool hands back; the AI never writes its own version of it. */
export const TOMARI_WORK_STORY_LINE = 'この仕事は「仕事の説明」にすると、仕組みを作る人に渡せます。やってみますか。'

export interface TomariWorkStoryLineDeclined {
  /** The work's short name (never the member's sentence). */
  name: string
  /** The local day the member said no (`YYYY-MM-DD`). */
  day: string
}

export interface TomariWorkStoryLineNote {
  version: typeof TOMARI_WORK_STORY_LINE_VERSION
  /** The local day the line was last handed to the AI; null: never. */
  shownDay: string | null
  /** Newest first. */
  declined: TomariWorkStoryLineDeclined[]
}

export const emptyTomariWorkStoryLineNote = (): TomariWorkStoryLineNote => ({ version: TOMARI_WORK_STORY_LINE_VERSION, shownDay: null, declined: [] })

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const hasControlCharacter = (text: string) => [...text].some(ch => {
  const code = ch.codePointAt(0)!
  return code < 0x20 || code === 0x7f
})

export const isTomariWorkStoryLineDay = (value: unknown): value is string => typeof value === 'string' && DAY_RE.test(value)

/** The local day of a time on this PC. */
export function tomariWorkStoryLineDay(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** A short work name for the note, white space folded, or null when it is not one. */
export function tomariWorkStoryLineName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/gu, ' ').trim()
  return name !== '' && name.length <= TOMARI_WORK_STORY_LINE_NAME_MAX && !hasControlCharacter(name) ? name : null
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * The note in a state file's unknown keys. Absent means none yet; present but not exactly this version's shape means
 * unreadable (the caller does not offer and does not write over it). Unknown fields inside this version are not kept.
 */
export function readTomariWorkStoryLineNote(raw: unknown): TomariWorkStoryLineNote | null {
  if (raw === undefined) return emptyTomariWorkStoryLineNote()
  if (!isObject(raw) || raw.version !== TOMARI_WORK_STORY_LINE_VERSION) return null
  const shownDay = raw.shownDay
  if (shownDay !== null && !isTomariWorkStoryLineDay(shownDay)) return null
  if (!Array.isArray(raw.declined) || raw.declined.length > TOMARI_WORK_STORY_LINE_DECLINED_MAX) return null
  const declined: TomariWorkStoryLineDeclined[] = []
  for (const entry of raw.declined) {
    if (!isObject(entry)) return null
    const name = tomariWorkStoryLineName(entry.name)
    if (!name || !isTomariWorkStoryLineDay(entry.day)) return null
    declined.push({ name, day: entry.day })
  }
  return { version: TOMARI_WORK_STORY_LINE_VERSION, shownDay, declined }
}
