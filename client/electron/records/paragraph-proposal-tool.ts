// 「段落の書き換え案」 for the AI (client/shared/paragraph-proposals.ts; 法人営業 段10): two tools on the turn's record token, offered
// only in a turn the member started (their own words: `memberTurn`, an act token not bound to a run) where a card can be shown.
//   records_made_documents     the files a plugin's step made for a record (the member's own), or one's paragraphs with ids
//   records_propose_paragraph  new words for paragraphs of one document, as one card; it **writes nothing**
// The member's press on the card changes the file (features/plugins/paragraph-rewrites.ts). General: it names no plugin.
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../shared/core/records'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { PARAGRAPH_CHANGES_MAX, PARAGRAPH_PROPOSAL_CARD, PARAGRAPH_TEXT_MAX } from '../../shared/paragraph-proposals'
import type { ParagraphRewrites, ProposeResult } from '../features/plugins/paragraph-rewrites'
import type { RecordToolDescriptor, RecordToolProvider } from './tools'

export const MADE_DOCUMENTS_TOOL_NAME = 'records_made_documents'
export const PARAGRAPH_PROPOSAL_TOOL_NAME = 'records_propose_paragraph'

const path = z.string().min(1).max(1000)

const READ: RecordToolDescriptor = {
  name: MADE_DOCUMENTS_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(MADE_DOCUMENTS_TOOL_NAME),
  schema: z.object({
    recordId: z.string().regex(RECORD_ID_RE).describe('案件などの記録の id / the record'),
    path: path.optional().describe('読む文書（files に出たもの）。なければ文書の一覧 / one of the files listed; absent = the list'),
  }).strict(),
  description: '業務の手順がこの記録のために作った文書（メンバー本人の個人用フォルダの提案書など）の一覧、または1つの文書の版と段落（id つき）を読む。段落を直す案を出す前に使う。\n' +
    'The files a plugin\'s step made for the record (the member\'s own), or one file\'s version and paragraphs with their ids. Read before proposing a paragraph.',
}

const PROPOSE: RecordToolDescriptor = {
  name: PARAGRAPH_PROPOSAL_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(PARAGRAPH_PROPOSAL_TOOL_NAME),
  schema: z.object({
    recordId: z.string().regex(RECORD_ID_RE).describe('記録の id / the record'),
    path: path.describe('records_made_documents で読んだ文書 / the file read'),
    version: z.string().min(1).max(100).describe('読んだときの版 / the version read'),
    changes: z.array(z.object({
      paragraphId: z.string().min(1).max(100).describe('直す段落の id / the paragraph'),
      text: z.string().min(1).max(PARAGRAPH_TEXT_MAX).describe('書き換えた段落（1段落・空行なし） / the new words, one paragraph'),
    }).strict()).min(1).max(PARAGRAPH_CHANGES_MAX).describe('この文書で直す段落の全部 / every paragraph of this document to change'),
  }).strict(),
  description: '手順が作った文書の段落を書き換える案を、カードにして画面に出す。AI はファイルを書き換えない：メンバーがカードのボタンを1回押すと、案の段落だけがまとめて書き換わる（前の内容はバックアップ履歴に残る）。' +
    'メンバーがこの会話で直してと頼んだときだけ使う。1つの文書につき1枚：同じ値を使っている段落を先に全部探し、直す段落を全部 changes に入れて1回で出す（押すと文書が新しい版になり、同じ文書のほかのカードは使えなくなる）。' +
    'カードを出したら「カードから書き換えられます」とだけ伝え、「書き換えました」とは言わない。\n' +
    'Propose new words for paragraphs of one file the step made, as the app\'s card: you never write the file; the member\'s one press does. Only when they asked; one card per document, holding every paragraph to change (a press makes a new version, so another card of the same document stops working); never say it was changed.',
}

const PROPOSE_ERRORS: Record<Exclude<ProposeResult, { ok: true }>['code'], string> = {
  TOO_MANY: '1枚のカードで直すには多すぎます。直す所を減らしてください。',
  TWICE: '同じ段落が2回入っています。1つの段落は1回だけ入れてください。',
  NOT_MADE: 'その文書は、この記録のために手順が作った文書ではありません。records_made_documents で一覧を読んでください。',
  NOT_READ: 'その文書は、いまは読めません。',
  CHANGED: '文書が読んだあとで変わっています。records_made_documents で読み直してから出してください。',
  NO_PARAGRAPH: 'その段落は見つかりません。records_made_documents で読み直してください。',
  NOT_ONE_PARAGRAPH: '書き換えた段落は、空行のない1つの段落にしてください（複数の段落なら changes に1つずつ入れる）。',
  SAME: '今の段落と同じです。',
  TOO_LONG: 'その段落は長すぎて、ここからは書き換えられません。',
  CANNOT: 'この文書は、ここからは書き換えられません。',
}

export interface ParagraphProposalContext {
  conversationId: string | null
  onAppCard?: AppCardSink
}

export function paragraphProposalProvider(companyId: string, rewrites: Pick<ParagraphRewrites, 'read' | 'propose'>, ctx: ParagraphProposalContext): RecordToolProvider {
  return access => {
    // Only a turn the member started with their own words, on an act token not bound to a run, that can show a card.
    if (!ctx.onAppCard || access.memberTurn !== true || access.scope !== 'act' || access.boundToRun === true) return Promise.resolve(null)
    const onAppCard = ctx.onAppCard
    return Promise.resolve({
      specs: [READ, PROPOSE],
      instructions: '\n手順が作った文書（提案書など）の段落を直すときは、ファイルを直接書き換えず、records_made_documents で段落を読み、records_propose_paragraph で「段落の書き換え案」のカードを出す。1つの文書につき1枚で、直す段落を全部入れる。書き換えるのはメンバーの押しだけ。',
      async execute(name, raw) {
        if (name === READ.name) {
          const parsed = READ.schema.safeParse(raw ?? {})
          if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
          const input = parsed.data as { recordId: string; path?: string }
          const read = await rewrites.read(companyId, input.recordId, input.path)
          return JSON.stringify(read ?? { error: 'その文書は、いまは読めません。', code: 'NOT_READ' })
        }
        if (name !== PROPOSE.name) return JSON.stringify({ error: 'この道具はありません。' })
        const parsed = PROPOSE.schema.safeParse(raw ?? {})
        if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
        const input = parsed.data as { recordId: string; path: string; version: string; changes: Array<{ paragraphId: string; text: string }> }
        const result = await rewrites.propose(companyId, { conversationId: ctx.conversationId, ...input })
        if (!result.ok) return JSON.stringify({ error: PROPOSE_ERRORS[result.code], code: result.code, ...('paragraphId' in result ? { paragraphId: result.paragraphId } : {}) })
        onAppCard(appCardPart(PARAGRAPH_PROPOSAL_CARD, result.card))
        return JSON.stringify({
          proposed: true,
          shown: '「段落の書き換え案」のカードを画面に出しました。まだ書き換えていません。メンバーが押すと書き換わります。「書き換えました」とは言わない。 / The card is shown; nothing changes until the member presses it.',
        })
      },
    })
  }
}
