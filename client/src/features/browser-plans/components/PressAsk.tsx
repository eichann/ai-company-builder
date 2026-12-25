import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { Facts, InfoCard, KeyValues, MoreSection, type InfoValue } from '../../../shared/ui/InfoCard'
import { useSettledPress } from '../../../shared/hooks/useSettledPress'
import { readableDay } from '../../../../../shared/core/company-day'
import { CARRIED_WORDS, type WorkValue } from '../../../../shared/browser-carried'
import { BROWSER_WRITE_CARD_WORDS as W, type BrowserWriteView } from '../../../../shared/browser-line-writes'
import { BROWSER_WORK_CARD_WORDS as WW } from '../../../../shared/browser-frame-writes'
import type { ReminderChoice, ReminderPorts } from '../../../../shared/reminder-views'
import { carriedFrom, pressLayout } from '../model'
import { writtenByMember } from '../../../../shared/written-values'
import { useReminderChoice } from '../hooks/useReminderChoice'
import { ReminderAsk } from './ReminderAsk'

/** A press that lets the AI go on: it counts only once the button has been in plain sight a moment (the chat moves by itself). */
export function SettledButton({ onPress, disabled, children }: { onPress: () => void; disabled: boolean; children: ReactNode }) {
  const [early, setEarly] = useState(false)
  const press = useSettledPress({ onPress, onEarly: () => setEarly(true) })
  return <>
    <Button {...press} variant="primary" disabled={disabled}>{children}</Button>
    {early && <span role="status" className="self-center text-small text-text-muted">{W.tooEarly}</span>}
  </>
}

function SendButton({ disabled, onPress, onEarly, children }: { disabled: boolean; onPress: () => void; onEarly: () => void; children: ReactNode }) {
  return <Button {...useSettledPress({ onPress, onEarly })} variant="primary" disabled={disabled}>{children}</Button>
}

/** A piece counts as seen when all of it was on screen at once (a hair less: the browser rounds). */
const WHOLE = 0.95

/** A value in pieces of a few lines at most, so that the middle of a long text cannot be jumped over. */
const pieces = (value: string): string[] => value.match(/[^\n]{1,60}\n?|\n/gu) ?? [value]

/** A longer value stands under its name, over the card's whole width. */
const LONG = 60

/**
 * A write the person sends from ACB (confirm: person): the amount and a value carried from another site large, where it goes,
 * then every other row as the page holds it, whole — no row folds; the address, the characters as they are typed and the AI's
 * words about the work do. Nothing is sent until they press. The card is the confirmation (owner 12-23 §8-3: one press): the
 * press names the registration it shows (a card replaced meanwhile is never pressed), and main sends only the write whose
 * fingerprint is the one pressed.
 *
 * - The press counts only when every value has been on screen, a long one piece by piece, and the button a moment; else
 *   it says so and goes to the first piece not seen yet. The buttons stand under the last row and never over one.
 * - A row the member did not give (`byAi`, main's mark) is coloured and named on top unless they wrote that value in the
 *   consultation (`writtenByMember`, compared by machine).
 * Key it by the registration: another write starts unseen.
 */
export function PressAsk({ label, press, site, mine, readAt, written, until, problem, busy, blockRef, reminders, more, onAnswer }: {
  label: string
  press: NonNullable<BrowserWriteView['press']>
  /** The site it is sent to. */
  site: string
  /** The member's own values, with where the app read those it carried from another site. */
  mine: readonly WorkValue[]
  readAt: (iso: string) => string
  /** What they wrote in the consultation; null where it is not at hand: then every row they did not give is marked. */
  written: readonly string[] | null
  until: string | null
  problem: string | null
  busy: boolean
  blockRef: (el: HTMLElement | null) => void
  /** 催促 that can go with the request, and the calls behind the row; absent: no row. */
  reminders?: { card: NonNullable<BrowserWriteView['reminders']>; ports: ReminderPorts }
  /** Behind ［くわしく］, after the address. */
  more: ReactNode
  /** `choice`: whether the 催促 shown go with it; absent when the card offers none. */
  onAnswer: (pressed: boolean, choice?: ReminderChoice) => void
}) {
  const choice = useReminderChoice(reminders?.card)
  const [early, setEarly] = useState<string | null>(null)
  // The pieces of the values not on screen yet, in the rows' order.
  const unseen = useRef(new Set<Element>())
  const rows = useCallback((list: HTMLElement | null) => {
    if (!list || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting && e.intersectionRatio >= WHOLE) { unseen.current.delete(e.target); observer.unobserve(e.target) }
    }, { threshold: WHOLE })
    unseen.current = new Set(list.querySelectorAll('[data-row-piece]'))
    for (const piece of unseen.current) observer.observe(piece)
  }, [])
  const send = () => {
    const first = unseen.current.values().next().value
    if (first) {
      first.scrollIntoView({ block: 'center' })
      setEarly(W.pressUnseen)
      return
    }
    const wait = choice.hold()
    if (wait) { setEarly(wait); return }
    onAnswer(true, choice.answer())
  }
  const { items } = press
  const { large, rows: rest, empty } = pressLayout(items, mine)
  // An empty field says nothing to compare: shown, never coloured.
  const unwritten = items.map((item, i) => item.byAi && !item.leftOut && !empty.includes(i) && !(written && writtenByMember(item.value, written)))
  const marked = items.map((item, i) => unwritten[i] || item.leftOut === true || item.wrongField === true)
  const look = items.filter((_, i) => unwritten[i]).map(item => item.label)
  const leftOut = items.filter(item => item.leftOut).map(item => item.label)
  // A date in its easier form; what is typed stands in ［くわしく］ where the card shows it otherwise.
  const shown = items.map(item => readableDay(item.value) ?? item.value)
  const typed = items.flatMap((item, i) => (item.sent !== undefined || shown[i] !== item.value ? [`${item.label}：${item.sent ?? item.value}`] : []))
  const inPieces = (text: string) => pieces(text).map((piece, n) => <span key={n} data-row-piece>{piece}</span>)
  const row = (i: number): InfoValue => {
    const from = carriedFrom(items[i], mine)
    return {
      label: items[i].label, look: marked[i], long: shown[i].length > LONG || shown[i].includes('\n'),
      value: <>{unwritten[i] && <span className="sr-only">{written ? W.pressNotWrittenRow : WW.pressByAi}：</span>}{inPieces(shown[i])}</>,
      from: from ? <span className="block">{CARRIED_WORDS.cardFrom(from, readAt(from.at))}</span> : undefined,
      data: { 'data-press-item': '', 'data-not-written': unwritten[i] ? 'true' : undefined },
    }
  }
  const carried = mine.filter(v => v.from && !items.some(item => carriedFrom(item, [v])))
  return (
    <InfoCard cardRef={blockRef} label={label} data={{ 'data-press-card': '', 'data-write-phase': 'running' }} state="ask" title={WW.pressHeadline(press.verb)}
      alerts={[...(problem ? [problem] : []), ...(leftOut.length > 0 ? [W.pressLeftOut(leftOut)] : []), ...(items.some(item => item.wrongField) ? [W.pressWrongField] : []), ...(look.length > 0 ? [<span key="look" data-press-look>{written ? W.pressNotWritten(look) : W.pressNotGiven(look)}</span>] : [])]}
      // Another content to entrust is a new button: it too stands on screen a moment before a press counts.
      primary={<SendButton key={reminders?.card.is === 'offer' ? reminders.card.offer.hash : ''} disabled={busy} onPress={send} onEarly={() => setEarly(W.pressTooEarly)}>{press.verb}</SendButton>}
      others={<Button disabled={busy} onClick={() => onAnswer(false)}>{WW.pressCancel}</Button>}
      note={<>{early && <span role="status" className="block font-strong text-warning-text">{early}</span>}{WW.pressNote}{until}</>}
      more={<>
        {typed.length > 0 && <MoreSection title={W.pressSent}>{typed.join('\n')}</MoreSection>}
        <MoreSection title={W.address}>{`${site}${press.address}`}</MoreSection>
        {more}
      </>}>
      <div ref={rows}>
        {large.length > 0 && <KeyValues values={large.map(row) as [InfoValue]} />}
        <Facts values={[
          { label: W.sendsTo, value: inPieces(site), from: press.does },
          ...rest.map(row),
          ...(empty.length > 0 ? [{ label: W.pressEmptyRow, value: inPieces(empty.map(i => items[i].label).join('・')), data: { 'data-press-empty': '' } }] : []),
        ]} />
        {/* A carried value that is on no row above under its own name: still told with where it was read. */}
        {carried.length > 0 && <div data-carried-values className="mt-3">
          <p className="text-small text-text-muted">{CARRIED_WORDS.cardHeading}</p>
          <Facts values={carried.map(v => ({ label: v.label, value: inPieces(v.value), from: <span className="block">{CARRIED_WORDS.cardFrom(v.from!, readAt(v.from!.at))}</span> }))} />
        </div>}
      </div>
      {reminders && reminders.card.is !== 'on' && <ReminderAsk card={reminders.card} on={choice.on} onTurn={choice.setTurned} box={choice.box} busy={busy} ports={reminders.ports} />}
    </InfoCard>
  )
}
