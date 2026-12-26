import { useId, type RefObject } from 'react'
import { ReminderContent } from '../../../shared/ui/reminders/ReminderContent'
import { ReminderPermit } from '../../../shared/ui/reminders/ReminderEntrust'
import { useReminderCall } from '../../../shared/ui/reminders/useReminderCall'
import { REMINDER_WORDS as W, type ReminderCard, type ReminderPorts } from '../../../../shared/reminder-views'

/** The box above ［申請する］ and what it entrusts, or the one press that is still missing for it. */
export function ReminderAsk({ card, on, onTurn, box, busy, ports }: {
  card: Extract<ReminderCard, { is: 'offer' | 'permit' | 'none' }>
  on: boolean; onTurn: (on: boolean) => void; box: RefObject<HTMLDivElement>; busy: boolean; ports: ReminderPorts
}) {
  const id = useId()
  const { busy: revising, call } = useReminderCall()
  if (card.is === 'none') return <p data-reminder-none className="mt-4 border-t border-[color:var(--color-border)] pt-3 text-small text-text-muted">{W.none}</p>
  if (card.is === 'permit') return <div className="mt-4 border-t border-[color:var(--color-border)] pt-3"><ReminderPermit via={card.via} needs={card.needs} busy={busy} permit={ports.permit} /></div>
  const { offer } = card
  return (
    <div ref={box} data-reminder-ask className="mt-4 flex items-start gap-2 border-t border-[color:var(--color-border)] pt-3 text-body text-text">
      <input id={id} type="checkbox" className="mt-1 shrink-0" checked={on} disabled={busy} onChange={e => onTurn(e.target.checked)} />
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="font-strong">{W.entrust(offer)}</label>
        {offer.notSeen && <p data-reminder-not-seen className="mt-1 text-small text-text-muted">{offer.notSeen}</p>}
        {on && <ReminderContent offer={offer} busy={busy || revising} onRevise={change => call(() => ports.revise(offer.hash, change))} />}
      </div>
    </div>
  )
}
