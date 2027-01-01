import { useState, type ReactNode } from 'react'
import { Button } from '../../../shared/ui/primitives'
import { Facts, InfoCard, KeyValues, MoreSection, type InfoValue } from '../../../shared/ui/InfoCard'
import { useSettledPress } from '../../../shared/hooks/useSettledPress'
import { readableDay } from '../../../../../shared/core/company-day'
import type { WorkValue } from '../../../../shared/browser-carried'
import { BROWSER_WRITE_CARD_WORDS as W, type BrowserWriteView, type PressShot } from '../../../../shared/browser-line-writes'
import { BROWSER_WORK_CARD_WORDS as WW } from '../../../../shared/browser-frame-writes'
import type { ReminderChoice, ReminderPorts } from '../../../../shared/reminder-views'
import { carriedFrom, pressLayout } from '../model'
import { writtenByMember } from '../../../../shared/written-values'
import { useReminderChoice } from '../hooks/useReminderChoice'
import { CarriedSource, CarriedValues } from './CarriedValues'
import { ReminderAsk } from './ReminderAsk'
import { FilledPicture } from './FilledPicture'
import { inPieces, useAllSeen } from './SeenPieces'

/**
 * A press that lets the AI go on: it counts only once the button has been in plain sight a moment (the chat moves by itself),
 * and once what it lets go has been on screen (`goToUnseen`, where the card has such values).
 */
export function SettledButton({ onPress, goToUnseen, disabled, children }: { onPress: () => void; goToUnseen?: () => boolean; disabled: boolean; children: ReactNode }) {
  const [early, setEarly] = useState<string | null>(null)
  const press = useSettledPress({ onPress: () => (goToUnseen?.() ? setEarly(W.pressUnseen) : onPress()), onEarly: () => setEarly(W.tooEarly) })
  return <>
    <Button {...press} variant="primary" disabled={disabled}>{children}</Button>
    {early && <span role="status" className="self-center text-small text-text-muted">{early}</span>}
  </>
}

function SendButton({ disabled, onPress, onEarly, children }: { disabled: boolean; onPress: () => void; onEarly: () => void; children: ReactNode }) {
  return <Button {...useSettledPress({ onPress, onEarly })} variant="primary" disabled={disabled}>{children}</Button>
}

const NotShown = ({ children }: { children: ReactNode }) => <p className="border-b border-border bg-warning-bg px-3 py-4 text-body text-warning-text">{children}</p>

/** A file only the app holds: the site's field holds a stand-in with nothing in it, so this is where it is seen. */
function SentFile({ shot }: { shot: PressShot }) {
  const { view } = shot
  const pages = 'pages' in view ? view.pages : null
  return (
    <div data-sent-file="" className="mt-3">
      <p className="text-small text-text-muted">{shot.name}（添付するファイルの中身{pages && pages.length > 1 ? `。全${pages.length}ページ、下へ送ると続きが見られます` : ''}）</p>
      <div tabIndex={0} role="group" aria-label={shot.name} className="max-h-80 overflow-y-auto rounded-control border border-border">
        {pages ? pages.map((page, i) => (page
          ? <img key={i} src={`data:${page.mediaType};base64,${page.base64}`} alt={`${shot.name} ${i + 1}ページ目`} className="h-auto max-w-full border-b border-border" />
          : <NotShown key={i}>{`${i + 1}ページ目は表示できませんでした`}</NotShown>))
          : 'text' in view ? <pre className="whitespace-pre-wrap break-all text-small text-text">{view.text}</pre>
            : <NotShown>表示できませんでした</NotShown>}
      </div>
    </div>
  )
}

/** A longer value stands under its name, over the card's whole width. */
const LONG = 60

/**
 * A write the person sends from ACB (confirm: person): the amount and a value carried from another site large, where it goes,
 * then every other row as the page holds it, whole — no row folds; the address (not for a send the plan did not name), the
 * characters as they are typed and the AI's words about the work do. Nothing is sent until they press. The card is the confirmation (owner 12-23 §8-3: one press): the
 * press names the registration it shows (a card replaced meanwhile is never pressed), and main sends only the write whose
 * fingerprint is the one pressed.
 *
 * - The press counts only when every value has been on screen, a long one piece by piece, and the button a moment; else
 *   it says so and goes to the first piece not seen yet. The buttons stand under the last row and never over one.
 * - A row the member did not give (`byAi`, main's mark) is coloured and named on top unless they wrote that value in the
 *   consultation (`writtenByMember`, compared by machine).
 * Key it by the registration: another write starts unseen.
 */
export function PressAsk({ label, press, picture, site, mine, readAt, written, until, problem, busy, blockRef, reminders, about, more, onAnswer }: {
  label: string
  press: NonNullable<BrowserWriteView['press']>
  picture: BrowserWriteView['picture']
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
  /** The record the work is for. */
  about?: ReactNode
  /** Behind ［くわしく］, after the address. */
  more: ReactNode
  /** `choice`: whether the 催促 shown go with it; absent when the card offers none. */
  onAnswer: (pressed: boolean, choice?: ReminderChoice) => void
}) {
  const choice = useReminderChoice(reminders?.card)
  const [early, setEarly] = useState<string | null>(null)
  const { ref: rows, goToUnseen } = useAllSeen()
  const send = () => {
    if (goToUnseen()) { setEarly(W.pressUnseen); return }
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
  const row = (i: number): InfoValue => {
    const from = carriedFrom(items[i], mine)
    return {
      label: items[i].label, look: marked[i], long: shown[i].length > LONG || shown[i].includes('\n'),
      value: <>{unwritten[i] && <span className="sr-only">{written ? W.pressNotWrittenRow : WW.pressByAi}：</span>}{inPieces(shown[i])}</>,
      from: from ? <CarriedSource from={from} readAt={readAt} written={written} /> : undefined,
      data: { 'data-press-item': '', 'data-not-written': unwritten[i] ? 'true' : undefined },
    }
  }
  const carried = mine.filter(v => v.from && !items.some(item => carriedFrom(item, [v])))
  return (
    <InfoCard cardRef={blockRef} label={label} data={{ 'data-press-card': '', 'data-write-phase': 'running' }} state="ask" title={press.sent ? WW.resendHeadline(press.sent.unsure) : WW.pressHeadline(press.verb)}
      alerts={[...(press.sent ? [WW.resendLine(readAt(press.sent.at), press.sent.by, press.sent.unsure, press.sent.later, press.sent.count)] : []), ...(press.again ? [WW.pressSameAgain] : []), ...(press.unplanned ? [WW.pressUnplanned] : []), ...(press.shots ?? []).flatMap(s => s.warnings ?? []), ...(problem ? [problem] : []), ...(leftOut.length > 0 ? [W.pressLeftOut(leftOut)] : []), ...(items.some(item => item.wrongField) ? [W.pressWrongField] : []), ...(look.length > 0 ? [<span key="look" data-press-look>{written ? W.pressNotWritten(look) : W.pressNotGiven(look)}</span>] : [])]}
      // Another content to entrust is a new button: it too stands on screen a moment before a press counts.
      primary={<SendButton key={reminders?.card.is === 'offer' ? reminders.card.offer.hash : ''} disabled={busy} onPress={send} onEarly={() => setEarly(W.pressTooEarly)}>{press.verb}</SendButton>}
      others={<Button disabled={busy} onClick={() => onAnswer(false)}>{WW.pressCancel}</Button>}
      note={<>{early && <span role="status" className="block font-strong text-warning-text">{early}</span>}{WW.pressNote}{until}</>}
      more={<>
        {typed.length > 0 && <MoreSection title={W.pressSent}>{typed.join('\n')}</MoreSection>}
        {!press.unplanned && <MoreSection title={W.address}>{`${site}${press.address}`}</MoreSection>}
        {more}
      </>}>
      {about}
      <FilledPicture picture={picture} />
      {press.shots?.map((shot, i) => <SentFile key={i} shot={shot} />)}
      <div ref={rows}>
        {large.length > 0 && <KeyValues values={large.map(row) as [InfoValue]} />}
        <Facts values={[
          // A send the plan did not name: its whole address, never folded.
          press.unplanned ? { label: W.sendsTo, value: inPieces(`${site}${press.address}`), long: true } : { label: W.sendsTo, value: inPieces(site), from: press.does },
          ...rest.map(row),
          ...(empty.length > 0 ? [{ label: W.pressEmptyRow, value: inPieces(empty.map(i => items[i].label).join('・')), data: { 'data-press-empty': '' } }] : []),
        ]} />
        {/* A carried value that is on no row above under its own name: still told with where it was read. */}
        <CarriedValues values={carried} readAt={readAt} written={written} draw={inPieces} />
      </div>
      {reminders && reminders.card.is !== 'on' && <ReminderAsk card={reminders.card} on={choice.on} onTurn={choice.setTurned} box={choice.box} busy={busy} ports={reminders.ports} />}
    </InfoCard>
  )
}
