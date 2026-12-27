/**
 * 「任せた催促」 in a consultation: the AI puts it there when the member asks to see or stop them (`reminders_show`); only the
 * member's press on it stops anything, by the same door as on the record. It holds the record by id alone: how they stand is
 * read with the member's own session each time it is drawn, so a stored conversation keeps no name and no state. Pure.
 */
import { appCardKind } from './app-card'
import { RECORD_ID_RE } from '../../shared/core/records'

export interface ReminderCardRef { id: string; companyId: string; recordId: string }

const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && v.length <= 200

export function readReminderCardRef(data: unknown): ReminderCardRef | undefined {
  const d = (data ?? {}) as Record<string, unknown>
  if (!isId(d.id) || !isId(d.companyId) || typeof d.recordId !== 'string' || !RECORD_ID_RE.test(d.recordId)) return undefined
  return { id: d.id, companyId: d.companyId, recordId: d.recordId }
}

/** Nothing to answer: it may as well be only looked at. */
export const REMINDER_CARD = appCardKind({ partType: 'data-reminder', idPrefix: 'reminder', field: 'reminderCards', read: readReminderCardRef })
