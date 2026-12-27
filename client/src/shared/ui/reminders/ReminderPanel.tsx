import { REMINDER_WORDS as W, onlyPerson, reminderOutcome, reminderTime, reminderTimes, type ReminderOnRecord, type ReminderPorts } from '../../../../shared/reminder-views'
import { InfoCard } from '../InfoCard'
import { Button } from '../primitives'
import { ReminderLetters, ReminderOrder } from './ReminderContent'
import { ReminderEntrust } from './ReminderEntrust'
import { useReminderCall } from './useReminderCall'

/**
 * 「任せた催促」, for the member who entrusted it alone: whose turn it is, when the next one goes and to whom, what went, and
 * ［催促を止める］. `named`: also what it is about, where the screen around it does not say so. Ended, it says why and shows what is left; ［続ける］ entrusts exactly that with one press.
 */
export function ReminderPanel({ reminder, ports, named = false }: { reminder: ReminderOnRecord; named?: boolean; ports: Pick<ReminderPorts, 'stop' | 'entrust' | 'revise'> }) {
  const { busy, failure, press } = useReminderCall()
  const { ended, again, steps, turn, letters } = reminder
  const past = reminder.rounds.filter(r => r.over || r.sends.length > 0)
  // One that failed, or nobody knows of, is not left for the member to open; the latest time, when nobody got one, is said
  // quietly: an older one, with 催促 sent since, would read as the state now.
  const quiet = past.at(-1)?.sends.length === 0 ? past.at(-1) : undefined
  const missed = past.filter(r => r.sends.some(s => s.state === 'unknown' || s.state === 'not_sent'))
  const coming = reminder.rounds.filter(r => !r.over && r.sends.length === 0)
  const title = ended ? W.endedTitle : turn ? W.turn(turn, steps) : W.turnUnseen
  return (
    <InfoCard label={W.heading} data={{ 'data-reminder': ended ? 'ended' : 'on' }} state={ended ? 'plain' : 'awaiting'} title={title} where={W.heading}
      line={ended ?? (reminder.next ? W.next(reminder.next, steps) : W.noNext)} alerts={[...reminder.notes, ...missed.map(r => `${reminderTime(r)}\u3000${reminderOutcome(r)}`)]}
      others={ended ? undefined : <Button disabled={busy} onClick={() => press(() => ports.stop(reminder.id))}>{W.stop}</Button>}
      note={failure ? <span role="alert" className="text-danger-text">{failure}</span> : undefined}>
      {named && <p data-reminder-about className="mt-2 break-words text-body text-text">{reminder.about}</p>}
      {!ended && reminder.answered.length > 0 && <p className="mt-2 text-body text-text-muted">{W.answered(reminder.answered)}</p>}
      {quiet && <p data-reminder-quiet className="mt-2 text-body text-text-muted">{`${reminderTime(quiet)}\u3000${reminderOutcome(quiet)}`}</p>}
      {ended && again && <div className="mt-3"><ReminderEntrust key={again.hash} offer={again} lead={W.againLead} label={W.again} ports={ports} /></div>}
      {ended && !again && coming.length > 0 && <p className="mt-2 text-body text-text">{W.askAgain}</p>}
      <details className="mt-3 text-small text-text-muted">
        <summary className="cursor-pointer text-link hover:underline">{W.openRecord}</summary>
        <div className="mt-2 space-y-3">
          {!ended && <p>{reminder.looked ? W.looked(reminder.looked) : W.notLooked}</p>}
          {!onlyPerson(steps) && !(ended && again) && <ReminderOrder steps={steps} now={ended ? null : turn?.step} />}
          {past.length > 0 && (
            <div>
              <p className="font-strong text-text">{W.past}</p>
              <ul className="mt-0.5 space-y-0.5 text-text">{past.map(r => <li key={r.from}>{`${reminderTime(r)}\u3000${reminderOutcome(r)}`}</li>)}</ul>
            </div>
          )}
          {!ended && letters && <div>
            {coming.length > 0 && <p>{W.times}：{reminderTimes(coming)}</p>}
            <ReminderLetters letters={letters} steps={steps} />
          </div>}
        </div>
      </details>
    </InfoCard>
  )
}
