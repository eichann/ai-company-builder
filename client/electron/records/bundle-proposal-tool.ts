// 「『〇〇』の会議ですか？」 for the AI (owner decision 2026-12-03, minutes.md "The card in a consultation"): linking a meeting
// to a 案件・プロジェクト shows part of it to that まとまり's readers, so the AI never links — the server refuses its token
// (`AI_LINKS_BY_CARD`). `minutes_propose_bundle` **writes nothing**: it reads the meeting and the まとまり with the turn's
// token (only what the member may read) and draws the app's card; the member's ［つなぐ］ links with their session at the
// version the server answers at that press (`minutes:linkBundle` with `onlyWhileUnlinked`).
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { BUNDLE_PROPOSAL_TOOL_NAME, MINUTES_BUNDLE_CHOICE_CARD, bundleProposalCard } from '../../shared/minutes-app'
import type { RecordTurnAccess } from './api'
import { implementsInterface } from '../../../shared/core/record-types'

export const BUNDLE_PROPOSAL_SCHEMA = z.object({
  id: z.string().regex(/^(?:meeting|minutes)-[0-9a-z]{6,32}$/).describe('会議の記録の id / the meeting record'),
  bundleId: z.string().regex(RECORD_ID_RE).describe('つなぐ案の案件・プロジェクト（まとまり）の id / the bundle (a deal, a project…) to propose'),
}).strict()

export const BUNDLE_PROPOSAL_DESCRIPTOR = {
  name: BUNDLE_PROPOSAL_TOOL_NAME, readOnly: true, schema: BUNDLE_PROPOSAL_SCHEMA,
  display: recordToolDisplay(BUNDLE_PROPOSAL_TOOL_NAME),
  description: '会議を案件・プロジェクト（まとまり）につなぐ案を、カード「『〇〇』の会議ですか？」にして画面に出す。AI はつながない（つなげない）：つなぐと会議の内容の一部がその案件を見られる人に見えるので、メンバーがカードの［つなぐ］を押したときだけつながる。' +
    '先に records_query（implements: "bundle"）などで案件を確かめる。カードを出したら「カードから、つなぐかどうかを選べます」とだけ伝え、「つなぎました」とは言わない。待たずにほかの作業を続けてよい。\n' +
    'Propose linking the meeting to a bundle (a deal, a project…) as the app\'s card: you never link it (linking shows part of the meeting to the bundle\'s readers); the member\'s press does. Never say it was linked; go on without waiting.',
}

export const BUNDLE_PROPOSAL_INSTRUCTIONS = '\n会議を案件・プロジェクトにつなぐことは、AI はできない（つなぐと会議の内容の一部がその案件を見られる人に見えるため、メンバーが画面で押したときだけ）。' +
  `つなぐのがよさそうなときは ${BUNDLE_PROPOSAL_TOOL_NAME} で案のカードを出し、メンバーが押すのを待たずにほかの作業を続ける。`

/**
 * Whether this turn may draw the proposal: a consultation the member sees — an `act` token not bound to a run (an
 * 「AI の番」, a plugin step's or a job's run has nobody to press) that can show a card. Not tied to `memberTurn`: the
 * card writes nothing, and the consultations that read minutes start with the app's own message (「自分で読み取る」,
 * 4b-4's ［反映する］). One rule for offering the tool and for what `minutes_read` tells the AI.
 */
export function offersBundleProposal(access: Pick<RecordTurnAccess, 'scope' | 'boundToRun'>, ctx: { onAppCard?: AppCardSink; companyId?: string }): boolean {
  return access.scope === 'act' && access.boundToRun !== true && !!ctx.onAppCard && !!ctx.companyId
}

export interface BundleProposalContext {
  access: RecordTurnAccess
  signal?: AbortSignal
  types: readonly TypeDefinition[]
  companyId: string
  onAppCard: AppCardSink
  newId: () => string
}

type Detail = { record?: { id?: unknown; type?: unknown; title?: unknown }; links?: Array<{ name?: unknown; direction?: unknown; record?: { id?: unknown } }> }

const err = (error: string, code: string) => JSON.stringify({ error, code })
const titleOf = (v: unknown, fallback: string) => typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : fallback

/** Reads the meeting and the まとまり with the turn's token and draws the card; nothing is written here. */
export async function proposeBundleLink(input: z.infer<typeof BUNDLE_PROPOSAL_SCHEMA>, ctx: BundleProposalContext): Promise<string> {
  const read = (id: string) => ctx.access.call('GET', `/item/${encodeURIComponent(id)}`, undefined, ctx.signal)
    .then(answer => answer as Detail | undefined, () => undefined)
  const [meeting, bundle] = await Promise.all([read(input.id), read(input.bundleId)])
  const m = meeting?.record
  if (!m || m.id !== input.id || (m.type !== 'meeting' && m.type !== 'minutes')) return err('その会議は見つかりません。', 'NOT_FOUND')
  // A まとまり the member reads is linked already: nothing to propose (one they cannot read is not shown to them; the
  // press then finds the meeting not choosable and sends nothing).
  if ((meeting.links ?? []).some(l => l.name === 'bundle' && l.direction === 'out' && l.record)) {
    return err('この会議には、もう案件などがつながっています。つなぎ替えは、メンバーが会議のカードで行います。', 'MINUTES_HAS_BUNDLE')
  }
  const b = bundle?.record
  const def = typeof b?.type === 'string' ? ctx.types.find(t => t.name === b.type) : undefined
  // Missing, unreadable or not a まとまり: one answer (nothing about an unread record is told).
  if (!b || b.id !== input.bundleId || !def || !implementsInterface(def, 'bundle')) {
    return err('その案件・プロジェクトは見つかりません（あなたが見られる案件・プロジェクトだけを案にできます）。', 'BAD_LINK')
  }
  // Every name on the card comes from what the member's token read, never from the AI's input.
  const card = bundleProposalCard({
    id: ctx.newId(), companyId: ctx.companyId, minutesId: input.id, meetingTitle: titleOf(m.title, '会議'),
    bundle: { id: input.bundleId, title: titleOf(b.title, '（件名なし）'), ...(def.label ? { typeLabel: def.label.slice(0, 40) } : {}) },
  })
  if (!card) return err('カードを作れませんでした。', 'BAD_CARD')
  try { ctx.onAppCard(appCardPart(MINUTES_BUNDLE_CHOICE_CARD, card)) } catch { /* the card is the only way; without it nothing happens */ }
  return JSON.stringify({
    proposed: true, id: input.id, bundleId: input.bundleId,
    shown: '「『〇〇』の会議ですか？」のカードを画面に出しました。まだつないでいません。つなぐかどうかはメンバーがカードで決めます。「つなぎました」とは言わない。 / The card is shown; nothing is linked until the member presses it.',
  })
}
