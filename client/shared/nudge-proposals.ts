/**
 * 「知らせる案」: a 催促 to a colleague inside ACB, as the AI's proposal and the member's press (とまり design 2026-11-30
 * 場面1 段2, N9, piece U2). とまり's tool (`nudge_propose`, features/tomari/nudge-proposal-tool.ts) draws this card (data part
 * `data-nudge-proposal`, stored with the reply as `nudgeProposals`) and writes nothing; ［知らせる］ is the member's own
 * `POST /nudges { recordId, to }` with their session (notifications.md "A colleague's nudge", U1), which the server decides.
 *
 * Invariants:
 * - Nothing reaches the colleague before ［知らせる］. The AI has no path to `POST /nudges` (its record token has no nudge
 *   route, and the tool only reads); the press goes through the app's `notifications:nudge` with the member's session.
 * - The card is the app's: its words are fixed here. It carries ids only (the colleague, the やること) and the title the
 *   member could read when it was drawn; no words of the AI reach the colleague (the server stores none either).
 * - The server decides who may be told and how often (once per record × colleague × company day); the card only says
 *   what the server answered (`nudgeOutcomeOf`, `nudge-proposal-press.ts`), in plain words that name no folder.
 * The card's words and the reading of the server's answer are in `nudge-proposal-press.ts`, loaded with the card only
 * (this file is in the renderer's start-up JavaScript through `app-card-kinds.ts`).
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import { RECORD_ID_RE } from '../../shared/core/records'
import { MEMBER_ID_RE } from './ask-proposals'

export const NUDGE_PROPOSAL_PART_TYPE = 'data-nudge-proposal'

export interface NudgeProposalCardRef {
  /** The card's own id (one per tool call). */
  id: string
  companyId: string
  conversationId: string | null
  /** The colleague told (a member id; the name is read with the member's session when shown). */
  person: string
  /** The やること it is about. */
  recordId: string
  /** Its title as the member could read it when the card was drawn (≤ 200; shown as plain text). */
  recordTitle: string
  at: string
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed: it is then neither drawn nor kept). */
export function readNudgeProposalCard(data: unknown): NudgeProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40) || !str(d.recordTitle, 200)) return undefined
  if (typeof d.person !== 'string' || !MEMBER_ID_RE.test(d.person) || typeof d.recordId !== 'string' || !RECORD_ID_RE.test(d.recordId)) return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    person: d.person, recordId: d.recordId, recordTitle: d.recordTitle, at: d.at,
  }
}

/** What the press came to (`notifications:nudge`): sent, one of the server's refusals, or not reached. */
export type NudgeOutcome =
  | { kind: 'sent' }
  | { kind: 'alreadyToday' }
  | { kind: 'notWaiting' }
  | { kind: 'cannotRead' }
  | { kind: 'gone' }
  | { kind: 'off' }
  | { kind: 'error'; text: string }

/** 「知らせる案」. The app's card kind (app-card.ts): it waits for the member's ［知らせる］ or ［やめる］. */
export const NUDGE_PROPOSAL_CARD = appCardKind({ partType: NUDGE_PROPOSAL_PART_TYPE, idPrefix: 'nudge-proposal', field: 'nudgeProposals', read: readNudgeProposalCard, awaitsAnswer: true, askedName: '知らせる案' })
