/**
 * 「仕事の説明」の小さな提案ボタンと、断った仕事の控え (the tool: electron/features/work-stories/offer-tool.ts).
 * Pure: the card's shape, the note's shape and the fixed words live here so main, the renderer and tests share one copy.
 *
 * Invariants:
 * - The note is one small file on this PC, per account × company. Its `version` changes when its shape does; a shape
 *   this version cannot read is never written over. It is never sent to the ACB server; only its short names and days are handed to this turn's AI when it asks.
 * - A declined work is a short name and a day only — never the member's sentence. Days are this PC's local days.
 * - The card carries no work name and no sentence: it is only the offer to press. Pressing it sends the fixed words below.
 */

import { appCardKind } from './app-card'

export const WORK_STORY_OFFER_VERSION = 1
export const WORK_STORY_OFFER_NAME_MAX = 40
export const WORK_STORY_OFFER_DECLINED_MAX = 100

/** What the card's one button sends as the member's message. */
export const WORK_STORY_OFFER_START_MESSAGE = 'この仕事を「仕事の説明」にしたいので、聞きながら作り始めてください。'
/** What the composer's always-there button sends as the member's message. */
export const WORK_STORY_START_MESSAGE = '仕事の説明を作りたいので、聞きながら始めてください。'

export interface WorkStoryOfferDeclined {
  /** The work's short name (never the member's sentence). */
  name: string
  /** The local day the member said no (`YYYY-MM-DD`). */
  day: string
}

export interface WorkStoryOfferNote {
  version: typeof WORK_STORY_OFFER_VERSION
  /** Newest first. */
  declined: WorkStoryOfferDeclined[]
}

export const emptyWorkStoryOfferNote = (): WorkStoryOfferNote => ({ version: WORK_STORY_OFFER_VERSION, declined: [] })

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const hasControlCharacter = (text: string) => [...text].some(ch => {
  const code = ch.codePointAt(0)!
  return code < 0x20 || code === 0x7f
})

export const isWorkStoryOfferDay = (value: unknown): value is string => typeof value === 'string' && DAY_RE.test(value)

/** The local day of a time on this PC. */
export function workStoryOfferDay(ms: number): string {
  const d = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** A short work name for the note, white space folded, or null when it is not one. */
export function workStoryOfferName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/gu, ' ').trim()
  return name !== '' && name.length <= WORK_STORY_OFFER_NAME_MAX && !hasControlCharacter(name) ? name : null
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * The note in its file. Absent means none yet; present but not exactly this version's shape means unreadable (the
 * caller does not offer and does not write over it). Unknown fields inside this version are not kept.
 */
export function readWorkStoryOfferNote(raw: unknown): WorkStoryOfferNote | null {
  if (raw === undefined) return emptyWorkStoryOfferNote()
  if (!isObject(raw) || raw.version !== WORK_STORY_OFFER_VERSION) return null
  if (!Array.isArray(raw.declined) || raw.declined.length > WORK_STORY_OFFER_DECLINED_MAX) return null
  const declined: WorkStoryOfferDeclined[] = []
  for (const entry of raw.declined) {
    if (!isObject(entry)) return null
    const name = workStoryOfferName(entry.name)
    if (!name || !isWorkStoryOfferDay(entry.day)) return null
    declined.push({ name, day: entry.day })
  }
  return { version: WORK_STORY_OFFER_VERSION, declined }
}

export const WORK_STORY_OFFER_PART_TYPE = 'data-work-story-offer'
const CONVERSATION_RE = /^[A-Za-z0-9_-]{1,200}$/
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max

/** The small offer under a reply. It carries no work name: the press's fixed words start in this consultation. */
export interface WorkStoryOfferCardRef {
  id: string
  companyId: string
  /** The conversation it was made in (the link back); null when the turn had none. */
  conversationId: string | null
  at: string
}

/** A stored / streamed card, validated (undefined when malformed: neither drawn nor kept). */
export function readWorkStoryOfferCard(data: unknown): WorkStoryOfferCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!text(d.id, 200) || !text(d.companyId, 200) || !text(d.at, 40)) return undefined
  const conversationId = typeof d.conversationId === 'string' && CONVERSATION_RE.test(d.conversationId) ? d.conversationId : null
  return { id: d.id, companyId: d.companyId, conversationId, at: d.at }
}

/** 「この仕事を説明する」. It waits for no server answer: pressing it only sends the member's fixed words here. */
export const WORK_STORY_OFFER_CARD = appCardKind({ partType: WORK_STORY_OFFER_PART_TYPE, idPrefix: 'work-story-offer', field: 'workStoryOffers', read: readWorkStoryOfferCard, afterReply: true })
