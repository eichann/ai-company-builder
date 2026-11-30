// 「ひとこと（あなたが貼る）」 for とまり's AI (client/shared/nudge-texts.ts; とまり design 場面1, D8 stage 1, piece T8):
// `nudge_text_draft`, handed in with とまり's turn only (`turn.ts`). A 催促 to a colleague is drafted as a card the member
// copies; nothing is sent from ACB and nothing is written (telling the colleague inside ACB is U2's 「知らせる案」, `nudge-proposal-tool.ts`). The やること it
// names is read with the turn's token first, so the card never points at something the member cannot read.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import { appCardPart, type AppCardSink } from '../../../shared/app-card'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import { MEMBER_ID_RE } from '../../../shared/ask-proposals'
import { NUDGE_TEXT_CARD, NUDGE_TEXT_MAX } from '../../../shared/nudge-texts'
import type { RecordToolDescriptor, RecordToolProvider } from '../../records/tools'

export const NUDGE_TEXT_TOOL_NAME = 'nudge_text_draft'

const SPEC: RecordToolDescriptor = {
  name: NUDGE_TEXT_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(NUDGE_TEXT_TOOL_NAME),
  schema: z.object({
    text: z.string().min(1).max(NUDGE_TEXT_MAX).describe('相手へのひとことの下書き（メンバーが自分で貼る文） / the draft the member will paste'),
    person: z.string().regex(MEMBER_ID_RE).optional().describe('相手のメンバー id / the colleague\'s member id'),
    recordId: z.string().regex(RECORD_ID_RE).optional().describe('催促するやることの id / the やること it is about'),
  }).strict(),
  description: '社内の人への催促のひとことを、メンバーがコピーして貼るカードにして出す。ACB からは送らない（ACB の中で知らせるのは nudge_propose の「知らせる案」）。社内のチャットなどに自分で貼る文がほしいと言われたときに使う。' +
    'カードを出したら「コピーして Slack などに貼ってください」とだけ伝え、「知らせました」とは言わない。社外の人には使わない（メールの下書きの道）。\n' +
    'Draft a nudge to a colleague as a card the member copies and pastes themselves; ACB sends nothing. Never say it was sent. Not for people outside the company.',
}

export const NUDGE_TEXT_INSTRUCTIONS = '\n催促のひとことを 社内のチャットなどに自分で貼りたいと言われたら、該当のやることを確かめてから nudge_text_draft でひとことのカードを出す（ACB からは送らない。メンバーがコピーして貼る）。'

export function nudgeTextProvider(companyId: string, ctx: { conversationId: string | null; onAppCard?: AppCardSink; newId?: () => string; now?: () => Date }): RecordToolProvider {
  const newId = ctx.newId ?? randomUUID
  const now = ctx.now ?? (() => new Date())
  return (access, signal) => Promise.resolve({
    specs: [SPEC],
    instructions: NUDGE_TEXT_INSTRUCTIONS,
    async execute(name, raw) {
      if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
      const parsed = SPEC.schema.safeParse(raw ?? {})
      if (!parsed.success) return JSON.stringify({ error: '入力が正しくありません。', code: 'BAD_INPUT' })
      const input = parsed.data as { text: string; person?: string; recordId?: string }
      if (!ctx.onAppCard) return JSON.stringify({ error: 'この画面ではカードを出せません。', code: 'NO_CARD' })
      if (input.recordId !== undefined) {
        let found = false
        try {
          const record = (await access.call('GET', `/item/${encodeURIComponent(input.recordId)}`, undefined, signal) as { record?: { id?: unknown } } | undefined)?.record
          found = record?.id === input.recordId
        } catch { found = false }
        if (!found) return JSON.stringify({ error: 'そのやることは見つかりません。', code: 'NOT_FOUND' })
      }
      ctx.onAppCard(appCardPart(NUDGE_TEXT_CARD, {
        id: newId(), companyId, conversationId: ctx.conversationId, person: input.person ?? null, recordId: input.recordId ?? null,
        text: input.text, at: now().toISOString(),
      }))
      return JSON.stringify({ shown: 'ひとことのカードを出しました。ACB からは送っていません。メンバーがコピーして貼ります。' })
    },
  })
}
