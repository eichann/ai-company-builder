/**
 * Each member's own list of other people's calendars to read (「見る予定」, shared/core/calendar-others.ts), behind the
 * company handle. Addresses only: nothing read from a calendar is kept.
 */
export interface CalendarPick {
  calendar: string
  addedAt: string
}

export interface CalendarPickRepository {
  /** The member's list, oldest first. */
  list(userId: string): CalendarPick[]
  /** Adds one (already there: unchanged). */
  add(userId: string, calendar: string, at: string): void
  /** Takes one off; false when it was not there. */
  remove(userId: string, calendar: string): boolean
  /** A member who left: their list goes. */
  forgetMember(userId: string): void
}
