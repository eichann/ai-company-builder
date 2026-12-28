/**
 * Every kind of the app's cards (app-card.ts), listed once. A new kind is declared in its own module and added here; the
 * chat server, the turn's tools, the stored history (`ChatSession` messages) and the chat panel then carry it without a
 * change (`tests/architecture-boundaries.test.ts` "app cards"). The renderer's drawing of each kind is the one other
 * list (`src/features/chat/appCardViews.tsx`; a test fails when a kind here has none).
 *
 * The order is the order a stored reply's cards come back in when it has no `cardOrder` (saved before it existed).
 * Pure: main, the renderer and tests use it.
 */
import { appCardPart, appCardPartId, type AppCard, type AppCardKind, type AppCardPart } from './app-card'
import { PLUGIN_OPERATION_CARD } from './plugin-operations'
import { APPROVAL_CARD } from './approvals'
import { SHARE_PROPOSAL_CARD } from './share-proposals'
import { SETTLE_PROPOSAL_CARD } from './settle-proposals'
import { RELAY_CARD } from './relay-card'
import { JOB_PROPOSAL_CARD } from './job-proposals'
import { AI_ASKED_CARD } from './ai-asked'
import { BROWSER_PLAN_CARD } from './browser-plans'
import { BROWSER_INSPECTION_CARD } from './browser-inspection'
import { MINUTES_BUNDLE_CHOICE_CARD } from './minutes-app'
import { MAIL_DRAFT_CARD } from './outbound-mail'
import { DRIVE_OVERWRITE_CARD } from './drive-overwrite'
import { ASK_PROPOSAL_CARD } from './ask-proposals'
import { NUDGE_TEXT_CARD } from './nudge-texts'
import { NUDGE_PROPOSAL_CARD } from './nudge-proposals'
import { HAND_PROPOSAL_CARD } from './hand-proposals'
import { WORK_PROPOSAL_CARD } from './work-proposals'
import { PARAGRAPH_PROPOSAL_CARD } from './paragraph-proposals'
import { COMPANY_SKILL_CARD } from './browser-show/company-skill-card'
import { SHOW_EXAMPLE_CARD } from './browser-show/example-card'
import { CARRIED_RECORDED_CARD } from './carried-recorded-card'
import { BROWSER_PC_CARD } from './browser-pc-card'
import { BROWSER_ACCESS_CARD } from './browser-access'
import { REMINDER_CARD } from './reminder-card'
import { CALENDAR_ENTRY_CARD } from './calendar-entry'
import { WORK_STORY_OFFER_CARD } from './work-story-offer'

export const APP_CARD_KINDS = [
  PLUGIN_OPERATION_CARD,
  APPROVAL_CARD,
  SHARE_PROPOSAL_CARD,
  SETTLE_PROPOSAL_CARD,
  RELAY_CARD,
  JOB_PROPOSAL_CARD,
  AI_ASKED_CARD,
  BROWSER_PLAN_CARD,
  BROWSER_INSPECTION_CARD,
  MINUTES_BUNDLE_CHOICE_CARD,
  MAIL_DRAFT_CARD,
  DRIVE_OVERWRITE_CARD,
  ASK_PROPOSAL_CARD,
  NUDGE_TEXT_CARD,
  NUDGE_PROPOSAL_CARD,
  HAND_PROPOSAL_CARD,
  WORK_PROPOSAL_CARD,
  PARAGRAPH_PROPOSAL_CARD,
  COMPANY_SKILL_CARD,
  SHOW_EXAMPLE_CARD,
  CARRIED_RECORDED_CARD,
  BROWSER_PC_CARD,
  BROWSER_ACCESS_CARD,
  REMINDER_CARD,
  CALENDAR_ENTRY_CARD,
  WORK_STORY_OFFER_CARD,
] as const

type Kind = typeof APP_CARD_KINDS[number]
type CardOf<K> = K extends AppCardKind<infer C, string> ? C : never

/** The message fields the history keeps the cards in, one per kind (`ChatSession` messages). */
export type StoredAppCards = { [K in Kind as K['field']]?: CardOf<K>[] }

const byPartType: ReadonlyMap<string, AppCardKind> = new Map(APP_CARD_KINDS.map(k => [k.partType, k as AppCardKind]))

/** The kind of a reply's part (undefined: not one of the app's cards). */
export function appCardKindOf(partType: string): AppCardKind | undefined {
  return byPartType.get(partType)
}

/**
 * A reply's cards as the history keeps them: each valid card in its kind's field (a card sent again under the same id
 * keeps the first copy, or the latest for a `latestWins` kind) and the parts' ids in the order they came (`order`).
 */
export function storedAppCardsOf(parts: ReadonlyArray<{ type: string; data?: unknown }>): { fields: StoredAppCards; order: string[] } {
  const lists = new Map<AppCardKind, AppCard[]>()
  const order: string[] = []
  for (const part of parts) {
    const kind = byPartType.get(part.type)
    const card = kind?.read(part.data)
    if (!kind || !card) continue
    const list = lists.get(kind) ?? []
    lists.set(kind, list)
    const at = list.findIndex(c => c.id === card.id)
    if (at === -1) { list.push(card); order.push(appCardPartId(kind, card.id)) }
    else if (kind.latestWins) list[at] = card
  }
  const fields: Record<string, AppCard[]> = {}
  for (const kind of APP_CARD_KINDS) {
    const list = lists.get(kind as AppCardKind)
    if (list?.length) fields[kind.field] = list
  }
  return { fields: fields as StoredAppCards, order }
}

/** A stored reply's cards as parts again, kind by kind in the list's order (each read again; an invalid one is left out). */
export function appCardPartsOf(message: StoredAppCards): AppCardPart[] {
  const parts: AppCardPart[] = []
  for (const kind of APP_CARD_KINDS as readonly AppCardKind[]) {
    const stored = (message as Record<string, unknown>)[kind.field]
    if (!Array.isArray(stored)) continue
    for (const raw of stored) {
      const card = kind.read(raw)
      if (card) parts.push(appCardPart(kind, card))
    }
  }
  return parts
}

/** The cards of a stored reply that wait for the person's answer (`awaitsAnswer`), each read again. */
export function storedCardsAwaitingAnswer(message: StoredAppCards): AppCard[] {
  const out: AppCard[] = []
  for (const kind of APP_CARD_KINDS as readonly AppCardKind[]) {
    if (!kind.awaitsAnswer) continue
    const stored = (message as Record<string, unknown>)[kind.field]
    if (!Array.isArray(stored)) continue
    for (const raw of stored) {
      const card = kind.read(raw)
      if (card) out.push(card)
    }
  }
  return out
}

/**
 * A stored reply's cards that may be drawn outside it (`mirrorable`, とまり's 「頼んだこと」, stage 2c), each read again and
 * only of `companyId`, as parts (the same drawing as the chat's); and how many cards waiting for an answer of the other
 * kinds it has (those are pressed in the consultation: ［開く］).
 */
export function storedMirroredCards(message: StoredAppCards, companyId: string): { parts: AppCardPart[]; others: number } {
  const parts: AppCardPart[] = []
  let others = 0
  for (const kind of APP_CARD_KINDS as readonly AppCardKind[]) {
    const stored = (message as Record<string, unknown>)[kind.field]
    if (!Array.isArray(stored)) continue
    for (const raw of stored) {
      const card = kind.read(raw)
      if (!card || card.companyId !== companyId) continue
      if (kind.mirrorable) parts.push(appCardPart(kind, card))
      else if (kind.awaitsAnswer) others++
    }
  }
  return { parts, others }
}

/** The fixed name of the kind of a card waiting for an answer in a stored reply (`askedName`), found by the card's id; null: none. */
export function awaitingCardName(message: StoredAppCards, cardId: string): string | null {
  for (const kind of APP_CARD_KINDS as readonly AppCardKind[]) {
    if (!kind.awaitsAnswer) continue
    const stored = (message as Record<string, unknown>)[kind.field]
    if (Array.isArray(stored) && stored.some(raw => kind.read(raw)?.id === cardId)) return kind.askedName ?? null
  }
  return null
}
