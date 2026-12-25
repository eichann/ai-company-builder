import { useId, type RefObject } from 'react'
import { ReminderContent } from '../../../shared/ui/reminders/ReminderContent'
import { ReminderPermit } from '../../../shared/ui/reminders/ReminderEntrust'
import { useReminderCall } from '../../../shared/ui/reminders/useReminderCall'
import { REMINDER_WORDS as W, reminderTimes, type ReminderCard, type ReminderPorts } from '../../../../shared/reminder-views'

/** The box above ［申請する］ and what it entrusts, or the one press that is still missing for it. */
export function ReminderAsk({ card, on, onTurn, box, busy, ports }: {
  card: Extract<ReminderCard, { is: 'offer' | 'permit' }>
  on: boolean; onTurn: (on: boolean) => void; box: RefObject<HTMLDivElement>; busy: boolean; ports: ReminderPorts
}) {
  const id = useId()
  const { busy: revising, call } = useReminderCall()
  if (card.is === 'permit') return <div className="mt-2"><ReminderPermit via={card.via} needs={card.needs} busy={busy} permit={ports.permit} /></div>
  const { offer } = card
  return (
    <div ref={box} data-reminder-ask className="mt-2 flex items-start gap-2 text-body text-text">
      <input id={id} type="checkbox" className="mt-1 shrink-0" checked={on} disabled={busy} onChange={e => onTurn(e.target.checked)} />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="font-strong">{W.entrust(offer)}</label>
        {on && <>
          <p className="text-small text-text-muted">{reminderTimes(offer.times)}</p>
          <ReminderContent offer={offer} busy={busy || revising} onRevise={texts => call(() => ports.revise(offer.hash, texts))} />
        </>}
      </div>
    </div>
  )
}
