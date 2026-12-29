// 「予定の案」's reads and presses (client/shared/calendar-entry.ts), apart from api.ts so they load only with the card
// (the card is lazy: scripts/check-bundle-size.mjs). Every call is the member's own, with their session in main.
import type { ElectronPort } from '../../../shared/ipc/electron-api'
import type { CalendarEntry, CalendarEntryAnswer, CalendarEntryCardRef, CalendarEntryCheck, CalendarEntryWrite } from '../../../../shared/calendar-entry'

export type CalendarEntryPort = ElectronPort<'checkCalendarEntry' | 'putCalendarEntry' | 'removeCalendarEntry' | 'connectGoogle'>

const entryOf = ({ title, date, start, end, location, memo }: CalendarEntryCardRef): CalendarEntry => ({ title, date, start, end, location, memo })
const LOST = { success: false, offline: true, status: null } as const

export async function checkCalendarEntry(card: CalendarEntryCardRef, port: CalendarEntryPort = window.electronAPI): Promise<CalendarEntryAnswer<CalendarEntryCheck>> {
  try { return await port.checkCalendarEntry(card.companyId, card.id, entryOf(card)) } catch { return LOST }
}

export async function putCalendarEntry(card: CalendarEntryCardRef, port: CalendarEntryPort = window.electronAPI): Promise<CalendarEntryAnswer<CalendarEntryWrite>> {
  try { return await port.putCalendarEntry(card.companyId, card.id, entryOf(card)) } catch { return LOST }
}

export async function removeCalendarEntry(card: CalendarEntryCardRef, port: CalendarEntryPort = window.electronAPI): Promise<CalendarEntryAnswer<CalendarEntryWrite>> {
  try { return await port.removeCalendarEntry(card.companyId, card.id) } catch { return LOST }
}

/** The existing consent (予定と議事録を読む, with 予定を入れる): true once its screen opened. */
export async function allowCalendarEntry(companyId: string, port: CalendarEntryPort = window.electronAPI): Promise<boolean> {
  try { return (await port.connectGoogle(companyId, ['minutes'])).success } catch { return false }
}
