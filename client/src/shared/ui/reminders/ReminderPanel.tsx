import { BellRinging } from '@phosphor-icons/react'
import { REMINDER_WORDS as W, onlyPerson, reminderOutcome, reminderTime, reminderTimes, type ReminderOnRecord, type ReminderPorts } from '../../../../shared/reminder-views'
import { Button, Callout } from '../primitives'
import { ReminderLetters, ReminderOrder } from './ReminderContent'
import { ReminderEntrust } from './ReminderEntrust'
import { useReminderCall } from './useReminderCall'

/**
 * 「任せた催促」, for the member who entrusted it alone: whose turn it is, when the next one goes and to whom, what went, and
 * ［催促を止める］. Ended, it says why and shows what is left; ［続ける］ entrusts exactly that with one press.
 */
export function ReminderPanel({ reminder, ports }: { reminder: ReminderOnRecord; ports: Pick<ReminderPorts, 'stop' | 'entrust' | 'revise'> }) {
  const { busy, failure, press } = useReminderCall()
  const { ended, again, steps, turn, letters } = reminder
  const past = reminder.rounds.filter(r => r.over || r.sends.length > 0)
  const coming = reminder.rounds.filter(r => !r.over && r.sends.length === 0)
  return (
    <section aria-label={W.heading} data-reminder={ended ? 'ended' : 'on'} className="space-y-2 rounded-card border border-border bg-surface-raised p-3">
      <div className="flex flex-wrap items-center gap-2">
        <BellRinging size={15} aria-hidden className="text-text-muted" />
        <h2 className="text-title text-text">{W.heading}</h2>
        {!ended && <Button size="sm" className="ml-auto" disabled={busy} onClick={() => press(() => ports.stop(reminder.id))}>{W.stop}</Button>}
      </div>
      {ended ? <Callout tone="paused">{ended}</Callout> : (
        <div className="text-body text-text">
          <p className="font-strong">{turn ? W.turn(turn, steps) : W.turnUnseen}</p>
          <p>{coming[0] ? W.next(coming[0], steps) : W.noNext}</p>
          <p className="text-small text-text-muted">{reminder.looked ? W.looked(reminder.looked) : W.notLooked}</p>
        </div>
      )}
      {reminder.notes.length > 0 && <Callout tone="warning">{reminder.notes.map((n, i) => <p key={i}>{n}</p>)}</Callout>}
      {!onlyPerson(steps) && !(ended && again) && <ReminderOrder steps={steps} now={ended ? null : turn?.step} />}
      {!ended && reminder.answered.length > 0 && <p className="text-small text-text-muted">{W.answered(reminder.answered)}</p>}
      {!ended && letters && (
        <details>
          <summary className="cursor-pointer text-small text-link hover:underline">{W.open}</summary>
          {coming.length > 0 && <p className="mt-1 text-small text-text-muted">{W.times}：{reminderTimes(coming)}</p>}
          <ReminderLetters letters={letters} steps={steps} />
        </details>
      )}
      {past.length > 0 && (
        <div>
          <p className="text-small font-strong text-text-muted">{W.past}</p>
          <ul className="mt-0.5 space-y-0.5 text-small text-text">{past.map(r => <li key={r.from}>{`${reminderTime(r)}\u3000${reminderOutcome(r)}`}</li>)}</ul>
        </div>
      )}
      {ended && again && <ReminderEntrust key={again.hash} offer={again} lead={W.againLead} label={W.again} ports={ports} />}
      {ended && !again && coming.length > 0 && <p className="text-small text-text-muted">{W.askAgain}</p>}
      {failure && <p role="alert" className="text-small text-danger-text">{failure}</p>}
    </section>
  )
}
