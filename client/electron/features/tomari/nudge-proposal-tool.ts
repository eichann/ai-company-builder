// 「知らせる案」 for とまり's AI (client/shared/nudge-proposals.ts; とまり design 場面1 段2, N9, piece U2): `nudge_propose`,
// handed in with とまり's turn only (`turn.ts`). It **writes nothing** and has no path to `POST /nudges`: the やること is read
// with the turn's token (only what the member may read) and the card is drawn; the member's ［知らせる］ sends with their
// own session. The tool checks that the やること waits for that person now (its next actor, else its assignee) only so the
// AI hears early that a card would be refused — the server decides again at the press.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import { appCardPart, type AppCardSink } from '../../../shared/app-card'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import { MEMBER_ID_RE } from '../../../shared/ask-proposals'
import { NUDGE_PROPOSAL_CARD } from '../../../shared/nudge-proposals'
import type { RecordToolDescriptor, RecordToolProvider } from '../../records/tools'

export const NUDGE_PROPOSAL_TOOL_NAME = 'nudge_propose'

const SPEC: RecordToolDescriptor = {
  name: NUDGE_PROPOSAL_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(NUDGE_PROPOSAL_TOOL_NAME),
  schema: z.object({
    recordId: z.string().regex(RECORD_ID_RE).describe('催促するやることの id / the やること it is about'),
    person: z.string().regex(MEMBER_ID_RE).describe('知らせる相手のメンバー id（そのやることがいま待っている人） / the colleague the やること waits for now'),
  }).strict(),
  description: '社内の人に、ACB の中で催促の知らせを送る案をカードにして出す。AI は送らない：メンバーがカードの［知らせる］を押すと、相手の ACB に知らせが届く（文は届かない。同じやることで同じ人には1日1回まで）。' +
    'そのやることがいまその人を待っているとき（次に動く人、いなければ担当）だけ使う。カードを出したら「カードから知らせられます」とだけ伝え、「知らせました」とは言わない。社外の人には使わない（メールの下書きの道）。\n' +
    'Propose a nudge inside ACB as the app\'s card: you never send it; the member\'s press does. Only for a やること that waits for that colleague now. Never say it was sent. Not for people outside the company.',
}

export const NUDGE_PROPOSAL_INSTRUCTIONS = '\n社内の人に催促してと頼まれたら、該当のやることを確かめ、それがいまその人を待っていれば nudge_propose で「知らせる案」のカードを出す（押すまで届かない。「知らせました」とは言わない）。社内のチャットなどに自分で貼る文がほしいと言われたら nudge_text_draft。'

export interface NudgeProposalContext {
  conversationId: string | null
  /** Puts the card into this turn's reply; absent = the turn cannot show one (nothing is proposed). */
  onAppCard?: AppCardSink
  newId?: () => string
  now?: () => Date
}

const err = (error: string, code: string) => JSON.stringify({ error, code })
const text = (v: unknown): string | null => typeof v === 'string' && v.length > 0 ? v : null

export function nudgeProposalProvider(companyId: string, ctx: NudgeProposalContext): RecordToolProvider {
  const newId = ctx.newId ?? randomUUID
  const now = ctx.now ?? (() => new Date())
  return (access, signal) => Promise.resolve({
    specs: [SPEC],
    instructions: NUDGE_PROPOSAL_INSTRUCTIONS,
    async execute(name, raw) {
      if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
      const parsed = SPEC.schema.safeParse(raw ?? {})
      if (!parsed.success) return err('入力が正しくありません。', 'BAD_INPUT')
      const input = parsed.data as { recordId: string; person: string }
      if (!ctx.onAppCard) return err('この画面ではカードを出せません。', 'NO_CARD')
      let record: { id?: unknown; title?: unknown; state?: unknown; fields?: Record<string, unknown> } | undefined
      try {
        record = (await access.call('GET', `/item/${encodeURIComponent(input.recordId)}`, undefined, signal) as { record?: typeof record } | undefined)?.record
      } catch { record = undefined }
      const title = text(record?.title)
      if (!record || record.id !== input.recordId || !title) return err('そのやることは見つかりません。', 'NOT_FOUND')
      const fields = record.fields && typeof record.fields === 'object' ? record.fields : {}
      if (text(record.state) === null || (text(fields.next_actor) ?? text(fields.assignee)) !== input.person) {
        return err('このやることは、いまこの人を待っていません。担当や次に動く人を確かめてから、メンバーに聞いてください。', 'NOT_WAITING')
      }
      ctx.onAppCard(appCardPart(NUDGE_PROPOSAL_CARD, {
        id: newId(), companyId, conversationId: ctx.conversationId, person: input.person, recordId: input.recordId,
        recordTitle: title.slice(0, 200), at: now().toISOString(),
      }))
      return JSON.stringify({
        proposed: true,
        shown: '「知らせる案」のカードを画面に出しました。まだ知らせていません。メンバーが［知らせる］を押すと届きます。「知らせました」とは言わない。 / The card is shown; nothing is sent until the member presses it.',
      })
    },
  })
}
