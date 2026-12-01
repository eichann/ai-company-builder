/**
 * 「まとめて片づける」 (とまり design 2026-11-30 §2-4 場面6, §5-2, N12, D19, piece T9): in a turn whose tools leave out the
 * actions the AI may run only at the member's request (`TurnTools.actionsAtRequest: false` — today とまり's), the AI
 * never completes or ends a record. It proposes several on one card (tool `records_propose_settle`, data part
 * `data-settle-proposal`, stored with the message as `settleProposals`); the member unticks what should stay and presses
 * once. Each ticked record is then the member's own action through the app's `tasks:act` with their session, at the
 * version the card was made from; ［取り消す］ is the member's own `tasks:undo` of exactly the entries that press made.
 *
 * Invariants:
 * - The card holds records **by id only** (with the action and the version read): no title, so a stored conversation
 *   carries none. Titles and states are read again with the member's session when the card is shown.
 * - Nothing changes without the press; an unticked record is never touched; a record whose version moved since the card
 *   was made is skipped and said so (never acted on unseen).
 * - Only the actions `settleActionOf` allows: one that ends or accepts a record that the member could ask their AI for
 *   (`ai_on_request`), never a correction of words, an approval, nor an action that takes arguments the press cannot give.
 * Pure: main, the renderer and tests use it.
 */
import { appCardKind } from './app-card'
import { AI_ASKED_PER_TURN, type TypeDefinition } from '../../shared/core/record-types'
import { isActorArg } from '../../shared/core/core-types'
import { RECORD_ID_RE } from '../../shared/core/records'
import { aiAskedDoneWords } from './ai-asked'

export const SETTLE_PROPOSAL_PART_TYPE = 'data-settle-proposal'
/** At most this many records on one card (the same cap as the AI's own asked closes per turn). */
export const SETTLE_PROPOSAL_MAX = AI_ASKED_PER_TURN
/** The note an action that requires one gets from the press (the card is the member's reason). */
export const SETTLE_PROPOSAL_NOTE = 'まとめて片づけました'

export interface SettleProposalItem {
  recordId: string
  /** The type's action the press runs (`complete`, `close`, `settle` …). */
  action: string
  /** What the press does, in the app's words (「完了にする」「アーカイブする」); never the record's title. */
  label: string
  /** The record's version the AI read: the press acts only on exactly this version. */
  version: number
}

export interface SettleProposalCardRef {
  /** The card's own id (one per tool call). */
  id: string
  companyId: string
  conversationId: string | null
  items: SettleProposalItem[]
  at: string
}

/**
 * Whether the card may carry `action` of this type, and how it is called on the card (null: never). An action that
 * moves the state (so never a correction of words) and that the member's AI could be asked for (`ai_on_request`), with
 * no approval and no argument but the person acting (the engine fills it) — 完了・終わりにする・もう返した・アーカイブ・引き受ける・済んだ.
 */
export function settleActionOf(def: Pick<TypeDefinition, 'name' | 'actions'>, action: string): { label: string } | null {
  if (!Object.prototype.hasOwnProperty.call(def.actions, action)) return null
  const a = def.actions[action]
  if (!a || (a.aiOnRequest?.length ?? 0) === 0 || a.to === null || a.approval !== 'none') return null
  if (Object.keys(a.args).some(arg => !isActorArg(def.name, action, arg))) return null
  if ((a.links?.length ?? 0) > 0) return null
  // What the app calls it: a task's 中止 is 「アーカイブ」 on every screen (tasks-ui.md "The 「…」").
  return { label: def.name === 'task' && action === 'cancel' ? 'アーカイブする' : a.label }
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const ACTION_RE = /^[a-z][a-z0-9_]{0,39}$/

/** A stored / streamed card, validated (undefined when malformed; a malformed or repeated item is left out). */
export function readSettleProposalCard(data: unknown): SettleProposalCardRef | undefined {
  if (!data || typeof data !== 'object') return undefined
  const d = data as Record<string, unknown>
  if (!str(d.id, 200) || !str(d.companyId, 200) || !str(d.at, 40) || !Array.isArray(d.items)) return undefined
  const items: SettleProposalItem[] = []
  for (const raw of d.items.slice(0, SETTLE_PROPOSAL_MAX)) {
    const i = raw as Record<string, unknown> | null
    if (!i || typeof i.recordId !== 'string' || !RECORD_ID_RE.test(i.recordId) || typeof i.action !== 'string' || !ACTION_RE.test(i.action)) continue
    if (!str(i.label, 60) || !Number.isInteger(i.version) || (i.version as number) < 0) continue
    if (items.some(x => x.recordId === i.recordId)) continue
    items.push({ recordId: i.recordId, action: i.action, label: i.label, version: i.version as number })
  }
  if (items.length === 0) return undefined
  return { id: d.id, companyId: d.companyId, conversationId: typeof d.conversationId === 'string' && d.conversationId.length <= 200 ? d.conversationId : null, items, at: d.at }
}

/** The card's words (the app's, never the AI's text). */
export const SETTLE_PROPOSAL_WORDS = {
  heading: (n: number) => `まとめて片づける案（${n}件）`,
  lead: 'チェックの付いたものを、あなたの操作として片づけます。外したものは触りません。',
  untitled: '（件名なし）',
  unseen: 'この記録は見られなくなっています',
  reading: '読み込み中…',
  unread: '読めませんでした',
  readAgain: '読み直す',
  press: (n: number) => `${n}件を片づける`,
  pressing: '片づけています…',
  decline: 'やめる',
  declined: '片づけないことにしました（何も変えていません）。',
  noneTicked: 'チェックの付いたものがありません。',
  done: (label: string) => aiAskedDoneWords(label),
  changed: 'この案のあとで変わっていたので、触りませんでした。開いて確かめてください。',
  gone: '見つかりませんでした（消えたか、見られなくなっています）。何もしていません。',
  untouched: '外したので、触っていません。',
  undo: '取り消す',
  undoing: '取り消しています…',
  undone: '取り消しました',
  summary: (done: number, skipped: number) => `${done}件を片づけました。${skipped > 0 ? `${skipped}件は片づけていません。` : ''}`,
} as const

/** One record as the member may see it now: its title and state, `unseen` (gone / not readable), or `unknown` (no answer). */
export type SettleItemNow = { kind: 'seen'; title: string; stateLabel: string | null } | { kind: 'unseen' } | { kind: 'unknown' }

/**
 * The records one press may act on: ticked **and shown** to the member with their title now — never one still loading,
 * one whose read failed, or one they can no longer see (Codex review: nothing is settled unseen).
 */
export function settleTargets(card: SettleProposalCardRef, ticked: ReadonlySet<string>, now: Readonly<Record<string, SettleItemNow>> | null): Set<string> {
  return new Set(card.items.filter(i => ticked.has(i.recordId) && now?.[i.recordId]?.kind === 'seen').map(i => i.recordId))
}

/** One record's outcome after the press (`undoVersion`: the entry the press made, which ［取り消す］ undoes). */
export type SettleOutcome =
  | { kind: 'done'; undoVersion: number | null }
  | { kind: 'untouched' }
  | { kind: 'changed' }
  | { kind: 'gone' }
  | { kind: 'error'; text: string }

/** 「まとめて片づける案」: waits for the member's press or 「やめる」. The app's card kind (app-card.ts). */
export const SETTLE_PROPOSAL_CARD = appCardKind({ partType: SETTLE_PROPOSAL_PART_TYPE, idPrefix: 'settle-proposal', field: 'settleProposals', read: readSettleProposalCard, awaitsAnswer: true, askedName: 'まとめて片づける案' })
