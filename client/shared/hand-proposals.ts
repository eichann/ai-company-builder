/**
 * 「渡す案」: handing an existing record to another member as the AI's proposal, the member's press (owner decision
 * 2026-12-01, the U4 follow-up of とまり design D7; records.md "Where the AI puts a request"). 担当を替える, 見てもらう and
 * 確かめる人・責任者を決める with someone else reach that person at once, so the server refuses them from the AI
 * (`AI_HANDS_BY_CARD`). When the member asked in this turn, the AI's tool (`records_propose_hand`) reads the record, checks the
 * action takes exactly one person, and draws this card (data part `data-hand-proposal`, stored as `handProposals`); it writes
 * nothing. ［渡す］ is the member's own `tasks:act` with their session at exactly the card's version.
 *
 * The card holds ids, the action and its label from the type's definition (the app's words), the person's id, the note and
 * the version read — never a title (read with the member's session when shown). Pure.
 */
import { appCardKind } from './app-card'
import { RECORD_ID_RE } from '../../shared/core/records'
import { isActorArg } from '../../shared/core/core-types'
import type { ActionDef } from '../../shared/core/record-types'
import { MEMBER_ID_RE } from './ask-proposals'

export const HAND_PROPOSAL_PART_TYPE = 'data-hand-proposal'
export const HAND_NOTE_MAX = 2000

export interface HandProposalCardRef {
  id: string
  companyId: string
  conversationId: string | null
  recordId: string
  /** The action to run (`task`'s `assign`, `request_review`, `set_reviewer`, a project's `set_owner` …). */
  action: string
  /** The action's label in the type's definition (≤ 40): the app's words, never the AI's. */
  actionLabel: string
  /** The person argument it fills, and the member it names. */
  arg: string
  person: string
  /** The note sent with it (the AI's, editable on the card); null = none. */
  note: string | null
  /** The type's definition asks a note for this action (the press refuses an empty one). */
  noteRequired: boolean
  /** The record's version the AI read: the press runs exactly that. */
  version: number
  at: string
}

/**
 * An action the card may carry: exactly one argument, a person the engine does not fill itself (never the actor's own
 * field). Anything else — no person, several arguments, a date or a choice too — is not handed by a card. Returns the
 * argument's name, or null.
 */
export function handArgOf(type: string, actionName: string, action: Pick<ActionDef, 'args'>): string | null {
  const args = Object.entries(action.args).filter(([name]) => !isActorArg(type, actionName, name))
  return args.length === 1 && args[0][1] === 'person' ? args[0][0] : null
}

const ACTION_RE = /^[a-z][a-z0-9_]{0,39}$/
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed: neither drawn nor kept). */
export function readHandProposalCard(data: unknown): HandProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || typeof d.recordId !== 'string' || !RECORD_ID_RE.test(d.recordId)) return undefined
  if (typeof d.action !== 'string' || !ACTION_RE.test(d.action) || typeof d.arg !== 'string' || !ACTION_RE.test(d.arg) || !str(d.actionLabel, 40)) return undefined
  if (typeof d.person !== 'string' || !MEMBER_ID_RE.test(d.person) || !str(d.at, 40) || !Number.isInteger(d.version) || (d.version as number) < 0) return undefined
  if ((d.note !== null && !str(d.note, HAND_NOTE_MAX)) || typeof d.noteRequired !== 'boolean') return undefined
  return {
    id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null,
    recordId: d.recordId, action: d.action, actionLabel: d.actionLabel, arg: d.arg, person: d.person,
    note: d.note as string | null, noteRequired: d.noteRequired, version: d.version as number, at: d.at,
  }
}

/** 「渡す案」. The app's card kind (app-card.ts): it waits for the member's ［渡す］ or ［やめる］. */
export const HAND_PROPOSAL_CARD = appCardKind({ partType: HAND_PROPOSAL_PART_TYPE, idPrefix: 'hand-proposal', field: 'handProposals', read: readHandProposalCard, awaitsAnswer: true, askedName: '渡す案' })
