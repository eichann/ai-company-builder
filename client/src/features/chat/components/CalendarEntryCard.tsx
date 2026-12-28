import { memo, useRef, useState } from 'react'
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog'
import { Button } from '../../../shared/ui/primitives'
import { InfoCard, type InfoCardState } from '../../../shared/ui/InfoCard'
import { useWhenVisible } from '../../../shared/hooks/useWhenVisible'
import { CALENDAR_ENTRY_WORDS as W, calendarEntryWhen, type CalendarEntryAnswer, type CalendarEntryCardRef, type CalendarEntryCheck, type CalendarEntryWrite } from '../../../../shared/calendar-entry'
import { allowCalendarEntry, checkCalendarEntry, putCalendarEntry, removeCalendarEntry, type CalendarEntryPort } from '../api/calendarEntry'

type Shown =
  | { at: 'checking' }
  | { at: 'ask'; overlap: boolean | null }
  | { at: 'added'; changed?: true }
  | { at: 'removed' }
  | { at: 'gone' }
  | { at: 'consent'; opened: boolean }
  | { at: 'cannot'; text: string }

/** Why the server did not answer, in the card's words. */
const noAnswer = (r: Extract<CalendarEntryAnswer<unknown>, { success: false }>): Shown =>
  ({ at: 'cannot', text: r.status === 404 ? W.oldServer : W.unavailable })

function shownOf(r: CalendarEntryAnswer<CalendarEntryCheck>): Shown {
  if (!r.success) return noAnswer(r)
  const { state, overlap } = r.data
  if (state === 'ready') return { at: 'ask', overlap }
  if (state === 'added') return { at: 'added' }
  if (state === 'changed') return { at: 'added', changed: true }
  if (state === 'gone') return { at: 'gone' }
  if (state === 'not-allowed') return { at: 'consent', opened: false }
  return { at: 'cannot', text: state === 'stopped' ? W.stopped : W.unavailable }
}

/**
 * 「予定の案」 (client/shared/calendar-entry.ts): the AI's proposed event, every value that would be written in sight.
 * Nothing is on the calendar until ［予定に入れる］; a card already pressed says so when drawn again (the server looks for
 * its event), and offers ［予定を取り消す］, which takes away that event only.
 */
export const CalendarEntryCard = memo(function CalendarEntryCard({ card, port }: { card: CalendarEntryCardRef; port?: CalendarEntryPort }) {
  const [shown, setShown] = useState<Shown>({ at: 'checking' })
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const asked = useRef(false)

  const check = () => {
    setShown({ at: 'checking' })
    setProblem(null)
    void (port ? checkCalendarEntry(card, port) : checkCalendarEntry(card)).then(r => setShown(shownOf(r)))
  }
  const visibleRef = useWhenVisible<HTMLElement>(() => {
    if (asked.current) return
    asked.current = true
    check()
  })

  const send = async (call: () => Promise<CalendarEntryAnswer<CalendarEntryWrite>>, lost: string, failed: string) => {
    if (busy) return
    setBusy(true)
    setProblem(null)
    try {
      const r = await call()
      if (!r.success) setProblem(r.offline ? lost : r.status === 404 ? W.oldServer : failed)
      else if (r.data.outcome === 'has-guests') setProblem(W.hasGuests)
      else if (r.data.outcome !== 'failed') setShown({ at: r.data.outcome })
      else if (r.data.reason === 'not-allowed') setShown({ at: 'consent', opened: false })
      else setProblem(r.data.reason === 'stopped' ? W.stopped : r.data.reason === 'unknown' ? lost : failed)
    } finally {
      setBusy(false)
    }
  }
  const put = () => send(() => (port ? putCalendarEntry(card, port) : putCalendarEntry(card)), W.putUnknown, W.putFailed)
  const remove = () => (setRemoving(false), send(() => (port ? removeCalendarEntry(card, port) : removeCalendarEntry(card)), W.removeFailed, W.removeFailed))
  const consent = async () => {
    setBusy(true)
    setProblem(null)
    const opened = await (port ? allowCalendarEntry(card.companyId, port) : allowCalendarEntry(card.companyId))
    if (opened) setShown({ at: 'consent', opened: true })
    else setProblem(W.unavailable)
    setBusy(false)
  }

  const state: InfoCardState = shown.at === 'added' ? 'done' : shown.at === 'checking' ? 'running'
    : shown.at === 'ask' ? 'ask' : shown.at === 'removed' || shown.at === 'gone' ? 'plain' : 'attention'
  const title = shown.at === 'added' ? W.added : shown.at === 'removed' ? W.removed : W.ask
  const line = shown.at === 'checking' ? W.checking : shown.at === 'gone' ? W.gone
    : shown.at === 'consent' ? (shown.opened ? W.consentOpened : W.consentNote) : shown.at === 'cannot' ? shown.text : undefined
  const alerts = [
    ...(shown.at === 'added' && shown.changed ? [W.changed] : []),
    ...(shown.at === 'ask' && shown.overlap !== false ? [shown.overlap ? W.overlap : W.overlapUnknown] : []),
    ...(problem ? [problem] : []),
  ]
  const button = (label: string, onClick: () => void, variant: 'primary' | 'ghost' = 'primary') =>
    <Button size="sm" variant={variant} disabled={busy} onClick={onClick}>{label}</Button>
  return (
    <>
      <InfoCard
        cardRef={visibleRef} label={W.label} state={state} title={title} line={line} alerts={alerts}
        data={{ 'data-calendar-entry': shown.at }}
        values={[
          { label: '件名', value: card.title },
          { label: W.when, value: calendarEntryWhen(card) },
          ...(card.location ? [{ label: W.where, value: card.location }] : []),
          ...(card.memo ? [{ label: W.memo, value: card.memo, long: true }] : []),
        ]}
        primary={shown.at === 'ask' ? button(busy ? W.putting : W.put, () => void put())
          : shown.at === 'consent' ? (shown.opened ? button(W.retry, check) : button(W.consent, () => void consent()))
          : shown.at === 'cannot' ? button(W.retry, check) : undefined}
        others={shown.at === 'added' ? button(busy ? W.removing : W.remove, () => setRemoving(true), 'ghost') : undefined}
        note={shown.at === 'ask' ? W.only : undefined}
      />
      <ConfirmDialog isOpen={removing} title={W.removeAsk} message={W.removeDetail} confirmText={W.remove} cancelText={W.keep} danger onConfirm={() => void remove()} onCancel={() => setRemoving(false)} />
    </>
  )
}, (prev, next) => prev.card.id === next.card.id)
