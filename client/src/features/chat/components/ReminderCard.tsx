import type { ReminderCardRef } from '../../../../shared/reminder-card'
import { RecordReminders } from '../../../shared/ui/reminders/RecordReminders'
import { recordReminders } from '../api'

/** 「任せた催促」 (client/shared/reminder-card.ts): the record's own panel, drawn from what stands now, with its ［催促を止める］. */
export function ReminderCard({ card }: { card: ReminderCardRef }) {
  return <div data-reminder-card className="my-2"><RecordReminders companyId={card.companyId} recordId={card.recordId} calls={recordReminders()} sayNone /></div>
}
