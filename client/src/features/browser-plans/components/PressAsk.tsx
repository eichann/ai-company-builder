import { useCallback, useRef, useState, type ReactNode } from 'react'
import { Button, Callout } from '../../../shared/ui/primitives'
import { useSettledPress } from '../../../shared/hooks/useSettledPress'
import { BROWSER_WRITE_CARD_WORDS as W, type BrowserWriteView } from '../../../../shared/browser-line-writes'
import { BROWSER_WORK_CARD_WORDS as WW } from '../../../../shared/browser-frame-writes'
import type { ReminderChoice, ReminderPorts } from '../../../../shared/reminder-views'
import { writtenByMember } from '../../../../shared/written-values'
import { useReminderChoice } from '../hooks/useReminderChoice'
import { ReminderAsk } from './ReminderAsk'

/** A press that lets the AI go on: it counts only once the button has been in plain sight a moment (the chat moves by itself). */
export function SettledButton({ onPress, disabled, size, children }: { onPress: () => void; disabled: boolean; size?: 'sm' | 'md'; children: ReactNode }) {
  const [early, setEarly] = useState(false)
  const press = useSettledPress({ onPress, onEarly: () => setEarly(true) })
  return <>
    <Button {...press} variant="primary" size={size} disabled={disabled}>{children}</Button>
    {early && <span role="status" className="self-center text-small text-text-muted">{W.tooEarly}</span>}
  </>
}

/** What only a closer look needs, one press away: closed until it is asked for. */
export function Folded({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="mt-2 text-small text-text-muted">
      <summary className="cursor-pointer hover:text-text">{label}</summary>
      <div className="mt-1 whitespace-pre-wrap break-words">{children}</div>
    </details>
  )
}

/** Where a waiting write goes: the site and what is done there in sight, its whole address folded. */
export function SendsTo({ site, does, address }: { site: string; does: string; address: string }) {
  return <>
    <p className="mt-1 break-words text-body text-text">{W.sendsTo(site, does)}</p>
    <Folded label={W.address}>{`${site}${address}`}</Folded>
  </>
}

function SendButton({ disabled, onPress, onEarly, children }: { disabled: boolean; onPress: () => void; onEarly: () => void; children: ReactNode }) {
  return <Button {...useSettledPress({ onPress, onEarly })} variant="danger" size="sm" disabled={disabled}>{children}</Button>
}

/** A piece counts as seen when all of it was on screen at once (a hair less: the browser rounds). */
const WHOLE = 0.95

/** A value in pieces of a few lines at most, so that the middle of a long text cannot be jumped over. */
const pieces = (value: string): string[] => value.match(/[^\n]{1,60}\n?|\n/gu) ?? [value]

/**
 * A write the person sends from ACB (confirm: person): the site and what is done there, then what will be sent, row by row
 * as the page holds it, whole — no row folds; the address and the AI's words about the work do — and the button under the last row. Nothing is sent until they press. The card is the confirmation (owner
 * 12-23 §8-3: one press): the press names the registration it shows (a card replaced meanwhile is never pressed), and main
 * sends only the write whose fingerprint is the one pressed.
 *
 * - The press counts only when every value has been on screen, a long one piece by piece, and the button a moment; else
 *   it says so and goes to the first piece not seen yet.
 * - A row the member did not give (`byAi`, main's mark) is coloured unless they wrote that value in the consultation
 *   (`writtenByMember`, compared by machine).
 * Key it by the registration: another write starts unseen.
 */
export function PressAsk({ press, site, what, written, until, busy, blockRef, reminders, onAnswer }: {
  press: NonNullable<BrowserWriteView['press']>
  /** The site it is sent to. */
  site: string
  /** What the work does, in one sentence. */
  what: string | undefined
  /** What they wrote in the consultation; null where it is not at hand: then every row they did not give is marked. */
  written: readonly string[] | null
  until: string | null
  busy: boolean
  blockRef: (el: HTMLElement | null) => void
  /** 催促 that can go with the request, and the calls behind the row; absent: no row. */
  reminders?: { card: NonNullable<BrowserWriteView['reminders']>; ports: ReminderPorts }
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
  // An empty field says nothing to compare: shown, never coloured.
  const marked = press.items.map(item => item.byAi && item.value !== WW.pressEmpty && !(written && writtenByMember(item.value, written)))
  const count = marked.filter(Boolean).length
  return (
    <div ref={blockRef} data-press-card className="mt-2">
      <Callout tone="warning">
        <p className="text-body font-strong text-text">{WW.pressHeadline(press.verb)}</p>
        <SendsTo site={site} does={press.does} address={press.address} />
        {count > 0 && <p data-press-look className="mt-2 text-small font-strong text-warning-text">{written ? W.pressNotWritten(count) : W.pressNotGiven(count)}</p>}
        <dl ref={rows} className="mt-2 text-body">
          {press.items.map((item, i) => (
            <div key={i} data-press-item data-not-written={marked[i] ? 'true' : undefined} className="mt-1 flex flex-wrap gap-x-3">
              <dt className="text-text-muted">{item.label}</dt>
              <dd className={`min-w-0 whitespace-pre-wrap break-words ${marked[i] ? 'rounded-control border border-warning-border bg-warning-bg px-1 text-warning-text' : 'text-text'}`}>
                {marked[i] && <span className="text-small">{written ? W.pressNotWrittenRow : WW.pressByAi}：</span>}
                {pieces(item.value).map((piece, n) => <span key={n} data-row-piece>{piece}</span>)}
              </dd>
            </div>
          ))}
        </dl>
        {what && <Folded label={W.aiWords}>{what}</Folded>}
      </Callout>
      {reminders && reminders.card.is !== 'on' && <ReminderAsk card={reminders.card} on={choice.on} onTurn={choice.setTurned} box={choice.box} busy={busy} ports={reminders.ports} />}
      <div className="mt-2 flex flex-wrap gap-2">
        {/* Another content to entrust is a new button: it too stands on screen a moment before a press counts. */}
        <SendButton key={reminders?.card.is === 'offer' ? reminders.card.offer.hash : ''} disabled={busy} onPress={send} onEarly={() => setEarly(W.pressTooEarly)}>{press.verb}</SendButton>
        <Button size="sm" disabled={busy} onClick={() => onAnswer(false)}>{WW.pressCancel}</Button>
      </div>
      {early && <p role="status" className="mt-1 text-small font-strong text-warning-text">{early}</p>}
      <p className="mt-1 text-small text-text-muted">{WW.pressNote}{until}</p>
    </div>
  )
}
