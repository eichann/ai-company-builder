// 「任せる案」 for the AI (client/shared/work-proposals.ts; design 2026-12-19 §3.2): `works_propose`, one tool on the turn's record
// token, offered only in a turn the member started (their own words: `memberTurn`, an act token not bound to a run) where a card
// can be shown. It **writes nothing**: the card carries what the AI cut out of the conversation, and the member's ［任せる］ makes
// the one 任せた仕事 through their own session (the server checks the folders against what they read, and the checker).
import { randomUUID } from 'crypto'
import { z } from 'zod'
import {
  WORK_DONE_WHEN_MAX, WORK_GOAL_MAX, WORK_INPUTS_MAX, WORK_INPUT_MAX, WORK_CLOUD_REASON_WORDS, WORK_KINDS, WORK_PLACE_DEFAULT, WORK_TITLE_MAX,
} from '../../../shared/core/works'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { MEMBER_ID_RE } from '../../shared/ask-proposals'
import { WORK_PROPOSAL_CARD, workInputOfCard, type WorkProposalCardRef } from '../../shared/work-proposals'
import { parseWorkInput } from '../../../shared/core/works'
import type { RecordToolDescriptor, RecordToolProvider } from './tools'

export const WORK_PROPOSAL_TOOL_NAME = 'works_propose'

const SPEC: RecordToolDescriptor = {
  name: WORK_PROPOSAL_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(WORK_PROPOSAL_TOOL_NAME),
  schema: z.object({
    title: z.string().min(1).max(WORK_TITLE_MAX).regex(/^[^\r\n]+$/).describe('仕事の名前（1行。例「競合30社の比較表」） / the work\'s name, one line'),
    goal: z.string().min(1).max(WORK_GOAL_MAX).describe('何のための仕事か・何をするか（メンバーの言葉で） / what it is for and what to do'),
    inputs: z.array(z.string().min(1).max(WORK_INPUT_MAX)).max(WORK_INPUTS_MAX).describe('読んでよい会社のフォルダ（メンバーが読めるもの。無ければ []） / company folders it may read'),
    doneWhen: z.string().min(1).max(WORK_DONE_WHEN_MAX).describe('終わりの条件（何ができたら完了か） / when it is done'),
    due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().describe('期限 YYYY-MM-DD（言われなければ null） / due date or null'),
    checker: z.string().regex(MEMBER_ID_RE).nullable().describe('確かめる人のメンバー id（メンバー自身なら null） / the checker, null = the member'),
    kind: z.enum(WORK_KINDS).describe('company＝会社のフォルダや記録だけを使う、this_pc＝このPCにしかないファイルや本人のブラウザが要る（まだ任せられない。カードは出ない） / what it needs (this_pc cannot be handed over yet)'),
  }).strict(),
  description: '相談が「話」から「やってほしい仕事」（例「30社を調べて比較表にして」）に変わったとき、その仕事を「任せる案」のカードにして画面に出す。' +
    'AI は仕事を作らない：メンバーがカードの［任せる］を押すと、1つの「任せた仕事」になる（目的・読むもの・終わりの条件・期限・確かめる人と、この会話へのリンクを持つ）。' +
    '相談だけのときは使わない（むやみに仕事を増やさない）。カードを出したら、出したことだけを伝える（いま任せられるかはカードが言う）。「任せました」「始めました」とは言わない。\n' +
    'When the talk turns into a task, propose it as the app\'s card. You never create it: the member\'s press does. Not for mere talk. Never say it was handed or started.',
}

export const WORK_PROPOSAL_INSTRUCTIONS = '\n相談が「やってほしい仕事」に変わったら（例「30社を調べて比較表に」）、works_propose で「任せる案」のカードを出し、メンバーが［任せる］を押すのを待つ。' +
  '任せた仕事はクラウドで動く。PCにしかないファイルや本人のブラウザが要る仕事は、まだ任せられない：カードを出さず、そう伝えて、この相談の中で進める。相談だけのときもカードを出さない。'

export interface WorkProposalContext {
  conversationId: string | null
  /** Puts the card into this turn's reply; absent = the turn cannot show one (the tool is not offered). */
  onAppCard?: AppCardSink
  newId?: () => string
  now?: () => Date
}

type Input = {
  title: string; goal: string; inputs: string[]; doneWhen: string; due: string | null; checker: string | null
  kind: WorkProposalCardRef['kind']
}

export function workProposalProvider(companyId: string, ctx: WorkProposalContext): RecordToolProvider {
  const newId = ctx.newId ?? randomUUID
  const now = ctx.now ?? (() => new Date())
  return access => {
    // Only a turn the member started with their own words, on an act token not bound to a run, that can show a card.
    if (!ctx.onAppCard || access.memberTurn !== true || access.scope !== 'act' || access.boundToRun === true) return Promise.resolve(null)
    const onAppCard = ctx.onAppCard
    return Promise.resolve({
      specs: [SPEC],
      instructions: WORK_PROPOSAL_INSTRUCTIONS,
      async execute(name, raw) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        // A token renewed after the member's turn (no longer their own words): no card any more.
        if (access.memberTurn !== true) return JSON.stringify({ error: 'メンバーが頼んだときだけ使えます。', code: 'NOT_ASKED' })
        const parsed = SPEC.schema.safeParse(raw ?? {})
        if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
        const input = parsed.data as Input
        // Nothing starts such a work yet: no card to press, and the AI goes on with it here (this conversation is on that PC).
        if (input.kind === 'this_pc') return JSON.stringify({ error: `${WORK_CLOUD_REASON_WORDS.NEEDS_THIS_PC}カードは出していません。メンバーにそう伝えて、この相談の中で進めてください。`, code: 'NEEDS_THIS_PC' })
        const card: WorkProposalCardRef = {
          id: newId(), companyId, conversationId: ctx.conversationId, title: input.title.trim(), goal: input.goal.trim(),
          inputs: [...new Set(input.inputs.map(p => p.trim()).filter(p => p.length > 0))], doneWhen: input.doneWhen.trim(), due: input.due,
          checker: input.checker, place: WORK_PLACE_DEFAULT, kind: input.kind, at: now().toISOString(),
        }
        // Exactly what the press will send must parse (blank words, an impossible date, an empty folder): else no card.
        if (!parseWorkInput(workInputOfCard(card)).ok) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
        onAppCard(appCardPart(WORK_PROPOSAL_CARD, card))
        return JSON.stringify({
          proposed: true,
          shown: '「任せる案」のカードを画面に出しました。まだ任せていません。メンバーが［任せる］を押すと、1つの任せた仕事になります。「任せました」「始めました」とは言わない。 / The card is shown; nothing exists until the member presses it.',
        })
      },
    })
  }
}
