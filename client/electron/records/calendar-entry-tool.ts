// 「予定の案」 for the AI (client/shared/calendar-entry.ts): `calendar_event_propose`, offered only where the member is
// present and a card can be shown — never to an unattended step or run. It **writes nothing and calls nothing**: it puts
// the card into the reply, and only the member's ［予定に入れる］ writes, with their own session.
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { CALENDAR_ENTRY_LIMITS, parseCalendarEntry } from '../../../shared/core/calendar-entry'
import { appCardPart, type AppCardSink } from '../../shared/app-card'
import { recordToolDisplay } from '../../shared/acb-tool-displays'
import { CALENDAR_ENTRY_CARD } from '../../shared/calendar-entry'
import type { RecordToolDescriptor, RecordToolProvider } from './tools'

export const CALENDAR_ENTRY_TOOL_NAME = 'calendar_event_propose'

const SPEC: RecordToolDescriptor = {
  name: CALENDAR_ENTRY_TOOL_NAME, readOnly: true,
  display: recordToolDisplay(CALENDAR_ENTRY_TOOL_NAME),
  schema: z.object({
    title: z.string().min(1).max(CALENDAR_ENTRY_LIMITS.title).describe('件名（1行） / title, one line'),
    date: z.string().describe('日付 YYYY-MM-DD（会社の時刻） / date, company time'),
    start: z.string().describe('開始 HH:MM / start'),
    end: z.string().describe('終了 HH:MM（同じ日。言われなければ開始の1時間後） / end, same day (default: one hour after start)'),
    location: z.string().max(CALENDAR_ENTRY_LIMITS.location).optional().describe('場所（1行。言われなければ省く） / place'),
    memo: z.string().max(CALENDAR_ENTRY_LIMITS.memo).optional().describe('予定のメモ（言われなければ省く） / notes'),
  }).strict(),
  description: 'メンバーが自分の予定表に予定を入れたいと言ったとき（「カレンダーに登録して」など）、その予定を「予定の案」のカードにして画面に出す。' +
    '外部の登録用リンクを作る代わりにこれを使う。AI は予定を入れない：メンバーがカードの［予定に入れる］を押すと、本人の予定表にだけ入る（ほかの人は招待しない。招待はできない）。' +
    '許可や重なりはカードが確かめて見せる。日付や時刻が分からないときは先に聞く。終日の予定や日をまたぐ予定は作れない。「入れました」「登録しました」とは言わない。\n' +
    'When the member asks to put an event on their calendar, show it as the app\'s card — use this instead of building a template link. ' +
    'You never add it: the member\'s press does, to their own calendar only, with no guests. Never say it was added.',
}

export const CALENDAR_ENTRY_INSTRUCTIONS = '\nメンバーが予定を入れたいと言ったら、calendar_event_propose で「予定の案」のカードを出し、本人が［予定に入れる］を押すのを待つ。登録用のリンクは作らない。'

export interface CalendarEntryToolContext {
  /** Puts the card into this turn's reply. */
  onAppCard: AppCardSink
  newId?: () => string
}

export function calendarEntryProvider(companyId: string, ctx: CalendarEntryToolContext): RecordToolProvider {
  const newId = ctx.newId ?? randomUUID
  return (access, _signal, turn) => {
    // A token bound to a run is an unattended run's: nobody is there to press. A company that cannot write calendars
    // (or an older server): no tool, and the AI answers as it did without one.
    if (access.boundToRun === true || turn?.calendarEntries !== true) return Promise.resolve(null)
    return Promise.resolve({
      specs: [SPEC],
      instructions: CALENDAR_ENTRY_INSTRUCTIONS,
      async execute(name, raw) {
        if (name !== SPEC.name) return JSON.stringify({ error: 'この道具はありません。' })
        const parsed = SPEC.schema.safeParse(raw ?? {})
        const entry = parsed.success ? parseCalendarEntry(parsed.data) : null
        if (!entry) return JSON.stringify({ error: '入力が正しくありません。日付は YYYY-MM-DD、時刻は HH:MM で、終了は開始より後の同じ日にしてください。', code: 'BAD_INPUT' })
        ctx.onAppCard(appCardPart(CALENDAR_ENTRY_CARD, { id: newId(), companyId, ...entry }))
        return JSON.stringify({
          proposed: true,
          shown: '「予定の案」のカードを画面に出しました。まだ予定表には入っていません。メンバーが［予定に入れる］を押すと入ります。「入れました」とは言わない。 / The card is shown; nothing is on the calendar until the member presses it.',
        })
      },
    })
  }
}
