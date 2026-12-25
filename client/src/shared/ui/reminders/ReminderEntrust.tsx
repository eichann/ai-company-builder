import { useRef, useState } from 'react'
import { REMINDER_WORDS as W, type ReminderNeed, type ReminderOffer, type ReminderPorts } from '../../../../shared/reminder-views'
import { useSettledPress } from '../../hooks/useSettledPress'
import { Button } from '../primitives'
import { ReminderContent } from './ReminderContent'
import { reminderHold, useReminderCall } from './useReminderCall'

/** What is entrusted with a press of its own: after the request went without it, or once it stopped. Key it by the offer's hash. */
export function ReminderEntrust({ offer, lead, label, ports }: { offer: ReminderOffer; lead: string; label: string; ports: Pick<ReminderPorts, 'entrust' | 'revise'> }) {
  const box = useRef<HTMLDivElement>(null)
  const { busy, failure, setFailure, call, press } = useReminderCall()
  const button = useSettledPress({
    onPress: () => { const hold = reminderHold(box.current, offer); if (hold) setFailure(hold); else press(() => ports.entrust(offer.hash)) },
    onEarly: () => setFailure(W.tooEarly),
  })
  return (
    <div ref={box} data-reminder-entrust className="space-y-2">
      <p className="text-body text-text">{lead}</p>
      <ReminderContent offer={offer} busy={busy} onRevise={change => call(() => ports.revise(offer.hash, change))} />
      <Button {...button} variant="primary" size="sm" disabled={busy}>{label}</Button>
      {failure && <p role="status" className="text-small text-warning-text">{failure}</p>}
    </div>
  )
}

/** Instead of the offer while the member has not allowed what it needs: said once, one press; nothing waits for it. */
export function ReminderPermit({ via, needs, busy: held = false, permit }: { via: string; needs: ReminderNeed; busy?: boolean; permit: ReminderPorts['permit'] }) {
  const { busy, call } = useReminderCall()
  const [said, setSaid] = useState<string | null>(null)
  return (
    <div data-reminder-permit className="text-small text-text-muted">
      <p>{W.permit(via, needs)}</p>
      <Button size="sm" className="mt-1" disabled={held || busy} onClick={() => { void call(() => permit(needs)).then(failure => setSaid(failure ?? W.permitOpened(via))) }}>{W.permitButton(via)}</Button>
      {said && <p role="status" className="mt-1">{said}</p>}
    </div>
  )
}
