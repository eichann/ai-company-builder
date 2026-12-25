import { useRef, useState } from 'react'
import { reminderHold } from '../../../shared/ui/reminders/useReminderCall'
import { type ReminderCard, type ReminderChoice } from '../../../../shared/reminder-views'

/**
 * 「承認されるまで、番の人へ … で催促する」 on the card that sends the request: a box, not a press of its own. The card's one press
 * entrusts exactly what is drawn (`answer`, read at that press); `hold` says why it must wait (`reminderHold`).
 */
export function useReminderChoice(card: ReminderCard | undefined) {
  // The member's own turn of the box; null: as the card came.
  const [turned, setTurned] = useState<boolean | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const offer = card?.is === 'offer' ? card.offer : null
  const on = offer !== null && (turned ?? offer.on)
  return {
    on, setTurned, box,
    answer: (): ReminderChoice | undefined => (offer ? (on ? { hash: offer.hash } : null) : undefined),
    hold: (): string | null => (on && offer ? reminderHold(box.current, offer) : null),
  }
}
