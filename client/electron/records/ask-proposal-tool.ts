// 「頼む案」 for the AI (client/shared/ask-proposals.ts; とまり design N8, D7, piece T8): `records_propose_ask`, one tool on the
// turn's record token, handed in by whoever narrows a turn's others out (`TurnTools.othersInRecords: false`) — とまり and the
// consultations it handed work to, through their narrowed turn's reads (features/tomari/turn.ts). It **writes nothing**: the
// records it names are read with the turn's token (only what the member may read) and the card is drawn with the version
// read; the member's ［頼む］ creates through their own session. General: it names no special conversation.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { DATE_VALUE_RE } from '../../../shared/core/record-types'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { ASK_PROPOSAL_CARD, askTitleOf, MEMBER_ID_RE, type AskPlace, type AskProposalCardRef } from '../../shared/ask-proposals'
import { shareFolderOf } from '../../shared/share-proposals'
import type { RecordToolDescriptor, RecordToolProvider } from './tools'

export const ASK_PROPOSAL_TOOL_NAME = 'records_propose_ask'

const SPEC: RecordToolDescriptor = {
  name: ASK_PROPOSAL_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(ASK_PROPOSAL_TOOL_NAME),
  schema: z.object({
    title: z.string().min(1).max(200).describe('やることの件名（1行） / the やること\'s title, one line'),
    assignee: z.string().regex(MEMBER_ID_RE).describe('頼む相手のメンバー id（records_get の people などで確かめた id） / the member id of the person asked'),
    due: z.string().regex(DATE_VALUE_RE).optional().describe('期限（YYYY-MM-DD か YYYY-MM-DDTHH:MM）。言われなければ省く / due, only when said'),
    folder: z.string().min(1).max(200).optional().describe('見られる人：その部署のフォルダ（例「営業部」） / seen by this department'),
    wholeCompany: z.literal(true).optional().describe('見られる人：会社のみんな（メンバーが会社全体と言ったときだけ） / seen by the whole company, only when the member said so'),
    bundleId: z.string().regex(RECORD_ID_RE).optional().describe('見られる人：この案件・プロジェクトと同じ人たち（そのやることになる） / a やること of this 案件・プロジェクト'),
    basisId: z.string().regex(RECORD_ID_RE).optional().describe('この頼みの元になった記録の id（「この件」など）。押すときに変わっていれば作られない / the record this comes from'),
  }).strict(),
  description: 'ほかの人に新しいやることを頼む案を、カードにして画面に出す。AI は作らない：メンバーがカードの［頼む］を押すと、メンバー本人の操作として作られ、相手に届く。' +
    '見られる人は folder・wholeCompany・bundleId のどれか1つ（分からなければ先にメンバーに聞く）。カードを出したら「カードから頼めます」とだけ伝え、「頼みました」とは言わない。\n' +
    'Propose a new やること for another person as the app\'s card: you never create it; the member\'s press creates it as their own. Give exactly one of folder, wholeCompany, bundleId (ask the member when unsure). Never say it was asked.',
}

export const ASK_PROPOSAL_INSTRUCTIONS = '\nこの会話では、ほかの人を担当にしたやることは作らない。ほかの人に頼むときは records_propose_ask で「頼む案」のカードを出し、メンバーが押すのを待つ（「頼みました」とは言わない）。'

export interface AskProposalContext {
  conversationId: string | null
  /** Puts the card into this turn's reply; absent = the turn cannot show one (nothing is proposed). */
  onAppCard?: AppCardSink
  newId?: () => string
  now?: () => Date
}

type Input = { title: string; assignee: string; due?: string; folder?: string; wholeCompany?: true; bundleId?: string; basisId?: string }

const err = (error: string, code: string) => JSON.stringify({ error, code })

export function askProposalProvider(companyId: string, ctx: AskProposalContext): RecordToolProvider {
  const newId = ctx.newId ?? randomUUID
  const now = ctx.now ?? (() => new Date())
  return (access, signal) => {
    /** A record the member reads now (the turn's token): its version, or null (missing, unreadable, unreachable). */
    async function versionOf(id: string): Promise<number | null> {
      try {
        const record = (await access.call('GET', `/item/${encodeURIComponent(id)}`, undefined, signal) as { record?: { id?: unknown; version?: unknown } } | undefined)?.record
        return record && record.id === id && Number.isInteger(record.version) ? record.version as number : null
      } catch {
        return null
      }
    }
    return Promise.resolve({
      specs: [SPEC],
      instructions: ASK_PROPOSAL_INSTRUCTIONS,
      async execute(name, raw) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        const parsed = SPEC.schema.safeParse(raw ?? {})
        if (!parsed.success) return err('入力が正しくありません。', 'BAD_INPUT')
        const input = parsed.data as Input
        // Without a card the member would not see it: nothing is proposed.
        if (!ctx.onAppCard) return err('この画面では頼む案のカードを出せません。', 'NO_CARD')
        const title = askTitleOf(input.title)
        if (!title) return err('件名は1行・200文字までで書いてください。', 'BAD_TITLE')
        const places = [input.folder !== undefined, input.wholeCompany === true, input.bundleId !== undefined].filter(Boolean).length
        if (places !== 1) return err('見られる人を1つ決めてください（部署のフォルダ・会社全体・案件のどれか）。分からなければメンバーに聞いてください。', 'PLACE_NEEDED')
        let place: AskPlace
        if (input.folder !== undefined) {
          const folder = shareFolderOf(input.folder)
          if (!folder) return err('部署は、会社のフォルダの中の部署のフォルダ（例「営業部」）で書いてください。', 'BAD_FOLDER')
          place = { folder }
        } else if (input.bundleId !== undefined) {
          if (await versionOf(input.bundleId) === null) return err('その案件・プロジェクトは見つかりません。', 'NOT_FOUND')
          place = { bundleId: input.bundleId }
        } else {
          place = { wholeCompany: true }
        }
        let basis: AskProposalCardRef['basis'] = null
        if (input.basisId !== undefined) {
          const version = await versionOf(input.basisId)
          if (version === null) return err('元の記録は見つかりません。', 'NOT_FOUND')
          basis = { recordId: input.basisId, version }
        }
        const card: AskProposalCardRef = {
          id: newId(), companyId, conversationId: ctx.conversationId, title, assignee: input.assignee,
          due: input.due ?? null, place, basis, at: now().toISOString(),
        }
        ctx.onAppCard(appCardPart(ASK_PROPOSAL_CARD, card))
        return JSON.stringify({
          proposed: true,
          shown: '「頼む案」のカードを画面に出しました。まだ頼んでいません。メンバーが［頼む］を押すと作られます。「頼みました」とは言わない。 / The card is shown; nothing is created until the member presses it.',
        })
      },
    })
  }
}
