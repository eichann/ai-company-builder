// 「渡す案」 for the AI (client/shared/hand-proposals.ts; owner decision 2026-12-01, the U4 follow-up): `records_propose_hand`, one
// tool on the turn's record token, offered only in a turn the member started (their own words: `memberTurn`, an act token not
// bound to a run) where a card can be shown. It **writes nothing**: the record and its type are read with the turn's token
// (only what the member may read), the action must take exactly one person (`handArgOf`), and the card holds the version read.
// The member's ［渡す］ runs the action through their own session. General: it names no special conversation.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import type { TypeDefinition } from '../../../shared/core/record-types'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { MEMBER_ID_RE } from '../../shared/ask-proposals'
import { HAND_NOTE_MAX, HAND_PROPOSAL_CARD, handArgOf, type HandProposalCardRef } from '../../shared/hand-proposals'
import type { RecordToolDescriptor, RecordToolProvider } from './tools'

export const HAND_PROPOSAL_TOOL_NAME = 'records_propose_hand'

const SPEC: RecordToolDescriptor = {
  name: HAND_PROPOSAL_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(HAND_PROPOSAL_TOOL_NAME),
  schema: z.object({
    id: z.string().regex(RECORD_ID_RE).describe('渡す記録の id / the record'),
    action: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).describe('人を1人とる操作の名前（task の assign＝担当を替える、request_review＝見てもらう、set_reviewer＝確かめる人を決める、案件・プロジェクトの set_owner＝責任者を替える など） / an action taking exactly one person'),
    person: z.string().regex(MEMBER_ID_RE).describe('渡す相手のメンバー id / the member id'),
    note: z.string().min(1).max(HAND_NOTE_MAX).optional().describe('ひとこと（その操作に要るとき・メンバーが言ったとき） / the note, when the action needs one or the member said it'),
  }).strict(),
  description: '記録をほかの人に渡す案（担当を替える・見てもらう・確かめる人や責任者を決める）を、カードにして画面に出す。AI は渡さない：メンバーがカードの［渡す］を押すと、メンバー本人の操作として渡る。' +
    'メンバーがこの会話で頼んだときだけ使う（自分の判断では使わない）。カードを出したら「カードから渡せます」とだけ伝え、「渡しました」とは言わない。\n' +
    'Propose handing a record to another member (reassign, ask for a review, name the reviewer or owner) as the app\'s card: you never do it; the member\'s press does. Only when they asked in this conversation; never say it was done.',
}

export const HAND_PROPOSAL_INSTRUCTIONS = '\nほかの人に記録を渡す（担当を替える・見てもらう・確かめる人や責任者を決める）ことは、AI ではできない（AI_HANDS_BY_CARD で断られる）。メンバーに頼まれたときは records_propose_hand で「渡す案」のカードを出し、メンバーが押すのを待つ。'

export interface HandProposalContext {
  conversationId: string | null
  /** Puts the card into this turn's reply; absent = the turn cannot show one (the tool is not offered). */
  onAppCard?: AppCardSink
  newId?: () => string
  now?: () => Date
}

type Input = { id: string; action: string; person: string; note?: string }

const err = (error: string, code: string) => JSON.stringify({ error, code })

export function handProposalProvider(companyId: string, ctx: HandProposalContext): RecordToolProvider {
  const newId = ctx.newId ?? randomUUID
  const now = ctx.now ?? (() => new Date())
  return (access, signal) => {
    // Only a turn the member started with their own words, on an act token not bound to a run, that can show a card.
    if (!ctx.onAppCard || access.memberTurn !== true || access.scope !== 'act' || access.boundToRun === true) return Promise.resolve(null)
    const onAppCard = ctx.onAppCard
    return Promise.resolve({
      specs: [SPEC],
      instructions: HAND_PROPOSAL_INSTRUCTIONS,
      async execute(name, raw) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        const parsed = SPEC.schema.safeParse(raw ?? {})
        if (!parsed.success) return err('入力が正しくありません。', 'BAD_INPUT')
        const input = parsed.data as Input
        let record: { id?: unknown; type?: unknown; version?: unknown } | undefined
        let types: Array<{ definition?: TypeDefinition }> = []
        try {
          record = (await access.call('GET', `/item/${encodeURIComponent(input.id)}`, undefined, signal) as { record?: typeof record } | undefined)?.record
          types = ((await access.call('GET', '/types', undefined, signal)) as { types?: typeof types } | undefined)?.types ?? []
        } catch {
          return err('その記録は見つかりません。', 'NOT_FOUND')
        }
        if (!record || record.id !== input.id || typeof record.type !== 'string' || !Number.isInteger(record.version)) return err('その記録は見つかりません。', 'NOT_FOUND')
        const def = types.map(t => t.definition).find(d => d?.name === record!.type)
        const action = def?.actions[input.action]
        const arg = def && action ? handArgOf(def.name, input.action, action) : null
        if (!def || !action || !arg) return err('その操作は、人を1人渡す操作ではありません。', 'NOT_HANDABLE')
        if (action.note === 'required' && !input.note) return err('この操作には、ひとこと（note）が要ります。メンバーの言葉で書いてください。', 'NOTE_NEEDED')
        const card: HandProposalCardRef = {
          id: newId(), companyId, conversationId: ctx.conversationId, recordId: input.id, action: input.action,
          actionLabel: action.label.slice(0, 40), arg, person: input.person, note: input.note ?? null, noteRequired: action.note === 'required',
          version: record.version as number, at: now().toISOString(),
        }
        onAppCard(appCardPart(HAND_PROPOSAL_CARD, card))
        return JSON.stringify({
          proposed: true,
          shown: '「渡す案」のカードを画面に出しました。まだ渡していません。メンバーが［渡す］を押すと渡ります。「渡しました」とは言わない。 / The card is shown; nothing changes until the member presses it.',
        })
      },
    })
  }
}
