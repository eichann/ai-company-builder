/**
 * 「任せる案」 (shared/core/works.ts, design 2026-12-19 §3.2): when a consultation turns from talk into a task, the AI cuts it
 * out as this card — what it is for, the folders it may read, when it is done, by when, who checks — and the member's
 * ［任せる］ makes the one 任せた仕事 through their own session (`works:create`, `POST /me/works` with `confirm: true`). The AI
 * makes nothing: its tool (`works_propose`) only draws the card. The card keeps the conversation's id, the link back.
 *
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import {
  WORK_DONE_WHEN_MAX, WORK_GOAL_MAX, WORK_INPUTS_MAX, WORK_INPUT_MAX, WORK_KINDS, WORK_PLACES, WORK_PLACE_DEFAULT, WORK_TITLE_MAX,
  type WorkKind, type WorkRunPlace,
} from '../../shared/core/works'
import { MEMBER_ID_RE } from './ask-proposals'

export const WORK_PROPOSAL_PART_TYPE = 'data-work-proposal'

export interface WorkProposalCardRef {
  id: string
  companyId: string
  /** The conversation it was cut out of (the link back); null when the turn had none. */
  conversationId: string | null
  title: string
  goal: string
  inputs: string[]
  doneWhen: string
  due: string | null
  /** The member who checks (null: the member themself). */
  checker: string | null
  /** The place kept on the card. What the card offers is the server's to say now (`works:start`), never this. */
  place: WorkRunPlace
  kind: WorkKind
  at: string
}

const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
const CONVERSATION_RE = /^[A-Za-z0-9_-]{1,200}$/
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max

/** A stored / streamed card, validated (undefined when malformed: neither drawn nor kept). */
export function readWorkProposalCard(data: unknown): WorkProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40)) return undefined
  if (!str(d.title, WORK_TITLE_MAX) || /[\r\n]/.test(d.title) || !str(d.goal, WORK_GOAL_MAX) || !str(d.doneWhen, WORK_DONE_WHEN_MAX)) return undefined
  if (!Array.isArray(d.inputs) || d.inputs.length > WORK_INPUTS_MAX || !d.inputs.every(p => str(p, WORK_INPUT_MAX))) return undefined
  if (d.due !== null && !(typeof d.due === 'string' && DATE_RE.test(d.due))) return undefined
  if (d.checker !== null && !(typeof d.checker === 'string' && MEMBER_ID_RE.test(d.checker))) return undefined
  if (!(WORK_PLACES as readonly unknown[]).includes(d.place) || !(WORK_KINDS as readonly unknown[]).includes(d.kind)) return undefined
  const conversationId = typeof d.conversationId === 'string' && CONVERSATION_RE.test(d.conversationId) ? d.conversationId : null
  return {
    id: d.id, companyId: d.companyId, conversationId, title: d.title, goal: d.goal, inputs: d.inputs as string[], doneWhen: d.doneWhen,
    due: d.due as string | null, checker: d.checker as string | null, place: d.place as WorkRunPlace, kind: d.kind as WorkKind, at: d.at,
  }
}

/** What ［任せる］ sends (`POST /me/works`): the card as shown, with the place it said, handed over at once. */
export function workInputOfCard(card: WorkProposalCardRef, place: WorkRunPlace = WORK_PLACE_DEFAULT) {
  return {
    title: card.title, goal: card.goal, inputs: card.inputs, doneWhen: card.doneWhen, due: card.due, checker: card.checker,
    place, kind: card.kind, source: 'chat' as const, conversationId: card.conversationId,
    // The card's own id: pressed twice (a retry, a lost answer), the server makes one work.
    ref: card.id, confirm: true,
  }
}

/** What ［任せる］ answers (`works:create`): the work as the server made it (its one-liner), or why not, in plain words. */
export type WorkCreateResult =
  | { success: true; work: WorkBrief }
  | { success: false; offline: boolean; code: string | null; error: string }

/** A work as the card shows it: the server's one-liner, and the member's own buttons on it now. */
export interface WorkBrief {
  id: string
  state: string
  line: string
  version: number
  can: { stop: boolean; toCloud: boolean }
}

/** What the card may offer now (`works:start`): the places that really start a work, or why none; and the work it already made. */
export type WorkStartResult =
  | { success: true; places: WorkRunPlace[]; text: string; work: WorkBrief | null }
  | { success: false; error: string }

/**
 * ［やめる］ after a press whose answer never came (`works:withdraw`): the work that press made, as it is now, or null — the
 * server says there is none, and none will come of that press any more. `success: false`: still not known.
 */
export type WorkWithdrawResult = { success: true; work: WorkBrief | null } | { success: false }

/** The member's own presses on the work the card made (`works:act`). */
export const WORK_ACTS = ['stop', 'toCloud'] as const
export type WorkAct = typeof WORK_ACTS[number]

export const WORKS_NOT_READ_TEXT = 'サーバーに確かめられませんでした。少し待ってから、もう一度お試しください。'

/** An answer that did not come: whether it was handed is not known; the same card pressed again makes no second work. */
export const WORKS_OFFLINE_TEXT = '任せられたか確かめられませんでした。少し待ってから、同じカードでもう一度押してください（2つにはなりません）。'

/** 「任せる案」. It waits for the member's ［任せる］ or ［やめる］. */
export const WORK_PROPOSAL_CARD = appCardKind({ partType: WORK_PROPOSAL_PART_TYPE, idPrefix: 'work-proposal', field: 'workProposals', read: readWorkProposalCard, awaitsAnswer: true, askedName: '任せる案' })
