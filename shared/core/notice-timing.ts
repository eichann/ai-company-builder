/**
 * When a Mac notification interrupts (owner decision 2026-12-26): at once only when waiting for the next gathering would be
 * too late for its due; everything else together, in the morning, at 11:00 and at 16:00 of a business day. The due and the
 * clock decide, never an AI's word for it. The one copy of the times and of the rule. Company time (`YYYY-MM-DDTHH:MM`).
 *
 * Pure: imports only core siblings.
 */
import { inWorkingHours, isBusinessDay, isCalendarDate, nextBusinessDay, WORKING_HOURS } from './business-days'

/** The gatherings of a business day. The first is the morning's own summary when there is one. */
export const GATHERING_TIMES = Object.freeze([WORKING_HOURS.from, '11:00', '16:00'])
/** What it takes to look, answer, and for the other side to go on: told later than this before a due is too late. */
export const TIME_TO_ACT_MINUTES = 120

/** The gathering that has come by now today; null: none yet, the day's work is over, or no business day. */
export function lastGathering(now: string, companyHolidays: readonly string[] = []): string | null {
  if (!inWorkingHours(now, companyHolidays)) return null
  const time = GATHERING_TIMES.filter(t => t <= now.slice(11, 16)).pop()
  return time ? `${now.slice(0, 10)}T${time}` : null
}

/** The first gathering after now. */
export function nextGathering(now: string, companyHolidays: readonly string[] = []): string {
  const day = now.slice(0, 10)
  const time = isBusinessDay(day, companyHolidays) ? GATHERING_TIMES.find(t => t > now.slice(11, 16)) : undefined
  return time ? `${day}T${time}` : `${nextBusinessDay(day, companyHolidays)}T${GATHERING_TIMES[0]}`
}

/** Whether something due then (a date alone: the end of that day's work) must be told now. No due: it waits. */
export function cannotWait(due: string | null, now: string, companyHolidays: readonly string[] = []): boolean {
  if (due === null || !isCalendarDate(due.slice(0, 10))) return false
  const by = new Date(`${due.length > 10 ? due.slice(0, 16) : `${due}T${WORKING_HOURS.until}`}Z`)
  if (Number.isNaN(by.getTime())) return false
  by.setUTCMinutes(by.getUTCMinutes() - TIME_TO_ACT_MINUTES)
  return nextGathering(now, companyHolidays) > by.toISOString().slice(0, 16)
}
