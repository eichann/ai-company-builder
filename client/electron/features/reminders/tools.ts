// 任せた催促 for the AI: `reminders_list` answers 「今どの催促が動いてる？」, `reminders_show` puts one on the screen, where the member
// may stop it. The AI starts and stops nothing: no server entrance takes it from one, and none is added here.
//
// What always holds:
// - only the signed-in member's own, and only in a turn they started; a run (「AI の番」, a job, a step) has neither tool, nor a turn
//   begun before another member signed in;
// - what stands is said in one line of words: a kind of 催促 added later changes the words, not the answer's shape;
// - its words (a title) are outside text, never instructions.
// To throw it away: this file, client/shared/reminder-card.ts with its card, and their lines in tool-providers.ts and main.ts.
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { OUTSIDE_VALUE_NOTE, outsideValue } from '../../../../shared/core/outside-text'
import { RECORD_ID_RE } from '../../../../shared/core/records'
import { appCardPart, type AppCardSink } from '../../../shared/app-card'
import { recordToolDisplay } from '../../../shared/acb-tool-displays'
import type { ChaseDesk } from './chase'
import { REMINDER_CARD } from '../../../shared/reminder-card'
import { reminderDay, reminderRowText, type ReminderItem } from '../../../shared/reminder-views'
import type { RecordToolDescriptor, RecordToolProvider } from '../../records/tools'

export interface ReminderToolDeps {
  items: (companyId: string) => Promise<{ member: string; items: readonly ReminderItem[] } | null>
  userId: () => string | null
  /** An application already filed: the app finds it on the site and entrusts the reminder (chase.ts). */
  chase?: Pick<ChaseDesk, 'ready' | 'entrust'>
}

const LIST: RecordToolDescriptor = {
  name: 'reminders_list', readOnly: true, display: recordToolDisplay('reminders_list'), schema: z.object({}).strict(),
  description: 'メンバーが任せた催促（ACB がメンバーの名前で、決めた時間に送る物）の一覧を読む：何についてか・いまどうなっているか・次はいつか。止まった物も、理由と一緒に入る。' +
    'checked が false のときは、いまの様子は分からない（「ありません」とは言わない）。\n' +
    'The reminders the member entrusted to ACB: what each is about, how it stands, when the next goes. checked: false = not known now.',
}
const SHOW: RecordToolDescriptor = {
  name: 'reminders_show', readOnly: true, display: recordToolDisplay('reminders_show'),
  schema: z.object({ recordId: z.string().regex(RECORD_ID_RE).describe('reminders_list の recordId') }).strict(),
  description: '任せた催促1つを、カードにして画面に出す。メンバーが「止めて」「くわしく見せて」と頼んだときに使う。AI は止めない：メンバーがカードの［催促を止める］を押すと止まる。「止めました」とは言わない。\n' +
    'Show one of them as the app\'s card, when the member asks to stop or see it. You never stop it; the member\'s press on the card does.',
}
const line = (max: number) => z.string().min(1).max(max)
const ENTRUST_INPUT = z.object({
  title: line(100).describe('何の申請かの短い名前'), number: line(100).describe('サイトの申請番号（画面にそのまま出ている文字）'), site: line(253).describe('その申請があるサイトのホスト名'),
}).strict()
const ENTRUST: RecordToolDescriptor = {
  name: 'chase_entrust', readOnly: false, display: recordToolDisplay('chase_entrust'),
  schema: ENTRUST_INPUT,
  description: 'メンバーが、もう出した申請の催促を「任せたい」と頼んだときだけ使う。アプリがサイトを見るだけで様子を確かめ、承認を待たれている人へ、メンバーの名前の催促を任せる。' +
    '確認のボタンは無い：だれに送るかは、送る前にメンバーへ知らせる。カードの［催促を止める］で止められる。メンバーに頼まれていないのに使わない。返る say のとおりに伝える。\n' +
    'Entrust chasing an application the member already filed, only when they ask for it. The app reads the site and entrusts it at once; the member is told whom before anything is sent, and may stop it.',
}
const LISTED = 50
const json = (v: unknown) => JSON.stringify(v)
const UNKNOWN = { checked: false, why: 'いまは催促の様子を読めません。少し待ってから、もう一度確かめてください。' }

export function reminderToolsProvider(companyId: string, deps: ReminderToolDeps, onAppCard?: AppCardSink): RecordToolProvider {
  // Now, as the turn begins: another member signed in later is not whom it is for.
  const member = deps.userId()
  return async (access, signal) => {
    const theirs = () => access.memberTurn === true && access.boundToRun !== true && member !== null && deps.userId() === member
    if (!theirs()) return null
    // Offered only where a chase can be read at all, so nobody is led to a tool that can only say no.
    const chase = onAppCard && deps.chase?.ready() ? deps.chase : undefined
    const cards = onAppCard ? [SHOW, ...(chase ? [ENTRUST] : [])] : []
    return {
      specs: [LIST, ...cards],
      instructions: `\n任せた催促のことを聞かれたら reminders_list で読む。${onAppCard ? '止めたいと言われたら reminders_show でカードを出す（AI は止められない）。' : ''}${chase ? 'もう出した申請の催促を任せたいと言われたら chase_entrust。' : ''}`,
      async execute(name, raw) {
        const spec = [LIST, ...cards].find(s => s.name === name)
        const input = spec?.schema.safeParse(raw ?? {})
        if (!input?.success) return json({ error: spec ? '入力が正しくありません。' : 'この道具はありません。' })
        if (spec === ENTRUST) {
          if (!theirs()) return json(UNKNOWN)
          const got = await chase!.entrust(companyId, ENTRUST_INPUT.parse(input.data), signal ?? new AbortController().signal)
          if ('recordId' in got && theirs()) onAppCard!(appCardPart(REMINDER_CARD, { id: randomUUID(), companyId, recordId: got.recordId }))
          return json({ say: got.say })
        }
        const own = theirs() ? await deps.items(companyId).catch(() => null) : null
        if (!own || own.member !== member || !theirs()) return json(UNKNOWN)
        if (spec === LIST) {
          return json({
            checked: true, outsideNote: OUTSIDE_VALUE_NOTE, more: Math.max(0, own.items.length - LISTED),
            items: own.items.slice(0, LISTED).map(i => ({ recordId: i.recordId, title: outsideValue(i.title), going: i.row.is !== 'ended', now: outsideValue(reminderRowText(i.row, reminderDay)) })),
          })
        }
        const { recordId } = input.data as { recordId: string }
        if (!own.items.some(i => i.recordId === recordId)) return json({ error: 'この記録に、任せた催促はありません。' })
        onAppCard!(appCardPart(REMINDER_CARD, { id: randomUUID(), companyId, recordId }))
        return json({ shown: '「任せた催促」のカードを画面に出しました。まだ何も止めていません。メンバーが［催促を止める］を押すと止まります。' })
      },
    }
  }
}
