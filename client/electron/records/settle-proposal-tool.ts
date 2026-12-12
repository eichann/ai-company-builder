// 「まとめて片づける案」 for the AI (client/shared/settle-proposals.ts, とまり design N12, D19, piece T9): offered instead of the
// actions at the member's request in a turn whose tools leave them out (`RecordTurnTools.actionsAtRequest: false`), and only
// in a turn the member started. It **writes nothing**: each record is read with the turn's token (only what the member may
// read), its action checked against the type, and the card drawn with the version read; the member's press decides.
// General: it names no special conversation — `records/tools.ts` offers it from the turn's tools.
import { z } from 'zod'
import type { CompanyFeatures } from '../../../shared/core/features'
import { recordTypeViewOnly, type TypeRetirements } from '../../../shared/core/type-retirement'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { aiOnRequestField, type TypeDefinition } from '../../../shared/core/record-types'
import { ASKED_AFTER_RENEWAL } from '../../shared/record-tools-missing'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { SETTLE_PROPOSAL_MAX, settleActionOf, type SettleProposalCardRef, type SettleProposalItem } from '../../shared/settle-proposals'
import type { RecordTurnAccess } from './api'

export const SETTLE_PROPOSAL_TOOL_NAME = 'records_propose_settle'

export const SETTLE_PROPOSAL_INSTRUCTIONS = '\nこの会話では、AI は記録を完了・終わりにする・もう返した・アーカイブ・引き受ける・済んだにしない。' +
  'メンバーが「まとめて終わりにして」などと頼んだら records_propose_settle で案のカードを出し、メンバーが押すのを待つ（「片づけました」とは言わない）。'

export const SETTLE_PROPOSAL_SCHEMA = z.object({
  items: z.array(z.object({
    id: z.string().regex(RECORD_ID_RE).describe('記録の id / the record id'),
    action: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).describe('その記録の型の操作名（task の complete / cancel / accept、reply_request の close / replied_elsewhere、interaction の settle など） / the type\'s action'),
  }).strict()).min(1).max(SETTLE_PROPOSAL_MAX),
}).strict()

export const SETTLE_PROPOSAL_DESCRIPTOR = {
  name: SETTLE_PROPOSAL_TOOL_NAME, readOnly: true, schema: SETTLE_PROPOSAL_SCHEMA,
  display: recordToolDisplay(SETTLE_PROPOSAL_TOOL_NAME),
  description: `メンバーが頼んだ「片づける」（完了にする・終わりにする・もう返した・アーカイブ・引き受ける・済んだ）を、1枚のカードにして画面に出す（${SETTLE_PROPOSAL_MAX}件まで）。` +
    'AI は片づけない：メンバーがカードで外したいものを外し、1回押すと、メンバー本人の操作として片づく。メンバーがこの会話ではっきり頼んだときだけ使う。' +
    '先に records_my_turn や records_get で記録と操作を確かめる。カードを出したら「カードから片づけられます」とだけ伝える。\n' +
    'Propose ending or accepting several records the member asked for, as one card: you never do it; the member unticks and presses once, as their own action. Only when they asked in this conversation; never say it was done.',
}

export interface SettleProposalContext {
  access: RecordTurnAccess
  signal?: AbortSignal
  types: readonly TypeDefinition[]
  features: CompanyFeatures
  /** The types a migration keeps 「見るだけ」 (the types' answer; none from an older server), like a feature that is off. */
  retired: TypeRetirements
  companyId: string
  conversationId: string | null
  /** The member the turn is for: only records where they hold the action's `ai_on_request` field go on the card. */
  memberId: string | null
  onCard: (card: SettleProposalCardRef) => void
  newId: () => string
  now: () => Date
}

/** Why a record is not on the card, for the AI (never a title). */
type Left = { id: string; reason: string }

/** Reads each record with the turn's token and draws the card; nothing is written here. */
export async function proposeSettle(input: z.infer<typeof SETTLE_PROPOSAL_SCHEMA>, ctx: SettleProposalContext): Promise<string> {
  const wanted = input.items.filter((it, i) => input.items.findIndex(x => x.id === it.id) === i)
  const reads = await Promise.all(wanted.map(it => ctx.access.call('GET', `/item/${encodeURIComponent(it.id)}`, undefined, ctx.signal)
    .then(answer => (answer as { record?: { id?: unknown; type?: unknown; state?: unknown; version?: unknown; fields?: unknown } } | undefined)?.record ?? null, () => null)))
  // A read may itself have renewed the turn's token (past its life): the member's-turn mark is gone, no card.
  if (ctx.access.memberTurn !== true) return JSON.stringify(ASKED_AFTER_RENEWAL)
  const items: SettleProposalItem[] = []
  const left: Left[] = []
  wanted.forEach((it, i) => {
    const r = reads[i]
    if (!r || r.id !== it.id || typeof r.type !== 'string') { left.push({ id: it.id, reason: '見つからないか、読めません' }); return }
    const def = ctx.types.find(t => t.name === r.type)
    if (!def || recordTypeViewOnly(def.name, ctx.features, ctx.retired)) { left.push({ id: it.id, reason: 'この種類の記録は、ここでは片づけられません' }); return }
    const settle = settleActionOf(def, it.action)
    if (!settle) { left.push({ id: it.id, reason: `「${it.action}」はカードで片づける操作ではありません` }); return }
    // Only the member's own records, as for the AI's at-request path (records.md "Outside text in a member's turn"):
    // the field `ai_on_request` names must hold the member — never someone else's やること an admin could end on screen.
    const fields = r.fields && typeof r.fields === 'object' ? r.fields as Record<string, unknown> : {}
    if (!ctx.memberId || !aiOnRequestField(def.actions[it.action], fields, ctx.memberId)) { left.push({ id: it.id, reason: 'あなたの記録ではないので、ここでは片づけられません' }); return }
    const from = def.actions[it.action]?.from
    if (from && (typeof r.state !== 'string' || !from.includes(r.state))) { left.push({ id: it.id, reason: 'いまの状態からはその操作ができません' }); return }
    if (!Number.isInteger(r.version)) { left.push({ id: it.id, reason: '版を読めませんでした' }); return }
    items.push({ recordId: it.id, action: it.action, label: settle.label, version: r.version as number })
  })
  if (items.length === 0) return JSON.stringify({ error: 'カードに載せられる記録がありませんでした。何も変えていません。', code: 'NOTHING_TO_SETTLE', notOnCard: left })
  try {
    ctx.onCard({ id: ctx.newId(), companyId: ctx.companyId, conversationId: ctx.conversationId, items, at: ctx.now().toISOString() })
  } catch { /* the card is the only way to settle them; without it nothing happens */ }
  return JSON.stringify({
    proposed: items.map(i => ({ id: i.recordId, action: i.action })),
    ...(left.length > 0 ? { notOnCard: left } : {}),
    shown: '「まとめて片づける案」のカードを画面に出しました。片づけるかどうかはメンバーがカードで決めます（まだ何も変えていません）。「片づけました」とは言わない。 / The card is shown; nothing changes until the member presses it.',
  })
}
