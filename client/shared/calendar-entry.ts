/**
 * The card of an event the AI proposes for the member's own calendar (rules: shared/core/calendar-entry.ts). The AI
 * writes nothing: the card shows exactly what would be written, and only the member's ［予定に入れる］ sends it, with
 * their session (`calendar:putEntry`).
 */
import { parseCalendarEntry, CALENDAR_ENTRY_ID_RE, type CalendarEntry } from '../../shared/core/calendar-entry'
import type { CalendarEntryCheck, CalendarEntryWrite } from '../../shared/types/calendar'
import { appCardKind } from './app-card'

export type { CalendarEntry, CalendarEntryCheck, CalendarEntryWrite }

export interface CalendarEntryCardRef extends CalendarEntry {
  /** The card's own id: the event's id is made from it, so this card can make one event only. */
  id: string
  companyId: string
}

export const CALENDAR_ENTRY_PART_TYPE = 'data-calendar-entry'

export function readCalendarEntryCard(data: unknown): CalendarEntryCardRef | undefined {
  const entry = parseCalendarEntry(data)
  const r = data as { id?: unknown; companyId?: unknown } | null
  if (!entry || typeof r?.id !== 'string' || !CALENDAR_ENTRY_ID_RE.test(r.id)) return undefined
  if (typeof r.companyId !== 'string' || !r.companyId || r.companyId.length > 200) return undefined
  return { id: r.id, companyId: r.companyId, ...entry }
}

export const CALENDAR_ENTRY_CARD = appCardKind({ partType: CALENDAR_ENTRY_PART_TYPE, idPrefix: 'calendar-entry', field: 'calendarEntries', read: readCalendarEntryCard })

/** A read or a press as main answers the renderer: the server's answer, or why there is none. */
export type CalendarEntryAnswer<T> = { success: true; data: T } | { success: false; offline: boolean; status: number | null }

export const CALENDAR_ENTRY_WORDS = {
  label: '予定の案（AI から）',
  added: '予定に入れてあります',
  changed: '予定表の側で内容が変わっています。下は入れたときの案です。今の内容は予定表で確かめてください。',
  removed: '予定を取り消しました',
  ask: '予定に入れますか？',
  when: '日時',
  where: '場所',
  memo: 'メモ',
  only: 'あなたの予定表にだけ入ります。ほかの人は招待しません。',
  checking: '予定表を確かめています…',
  overlap: 'この時間には、ほかの予定があります。',
  overlapUnknown: 'ほかの予定と重なるかは確かめられませんでした。',
  put: '予定に入れる',
  putting: '入れています…',
  remove: '予定を取り消す',
  removing: '取り消しています…',
  removeAsk: 'この予定を予定表から消しますか？',
  removeDetail: '予定表の側で直した内容も一緒に消えます。同じカードから入れ直すことはできません。',
  keep: 'やめる',
  hasGuests: 'この予定には招待した人がいるため、ここからは消していません。予定表で中止してください。',
  retry: 'もう一度確かめる',
  consent: '予定を入れることを許可する',
  consentNote: '予定に入れるには、あなたの許可が要ります。まだ何も入れていません。',
  consentOpened: 'ブラウザで許可の画面を開きました。許可したら「もう一度確かめる」を押してください。',
  stopped: 'この会社では、いま予定表につなげません。管理者に相談してください。',
  unavailable: '予定表をいま確かめられません。少し待ってから、もう一度お試しください。',
  oldServer: 'この会社のサーバーは、まだこの操作に対応していません。管理者に相談してください。',
  gone: 'この予定は一度消されているため、同じカードからは入れられません。もう一度入れるときは、AI に頼み直してください。',
  putUnknown: '入れられたか確かめられませんでした。もう一度押しても、予定が2つになることはありません。',
  putFailed: '予定に入れられませんでした。少し待ってから、もう一度お試しください。',
  removeFailed: '取り消せたか確かめられませんでした。もう一度お試しください。',
} as const

/** 「2026年12月23日（水）14:00〜15:00」: the card's own date and times, as they will be written. */
export function calendarEntryWhen(e: CalendarEntry): string {
  const [y, m, d] = e.date.split('-').map(Number)
  const weekday = '日月火水木金土'[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${y}年${m}月${d}日（${weekday}）${e.start}〜${e.end}`
}
