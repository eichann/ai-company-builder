import { useId, useRef, useState, type ReactNode } from 'react'
import { MAIL_WORDS, sendTarget } from '../../../../shared/outbound-mail'
import type { OutboundMailView } from '../../../../../shared/types/outbound-mail'
import { whomShown } from '../../../../../shared/core/outbound-words'
import { inPlainSight, useSettledPress } from '../../../shared/hooks/useSettledPress'
import { Button } from '../../../shared/ui/primitives'

/**
 * A mail's send button, which counts only with whom it goes to in sight: the card's own list of them (`whom`), or, where that
 * is not wholly on screen or there is none, a line beside the button — a chat scrolls to its bottom by itself, so in a
 * low window the card's own top may never have been seen. The line stands above the button, so wherever the button has just
 * come into view from below, the line already has; its place is kept while it is not shown, so the button never moves as it
 * comes and goes. One press sends, and nothing takes it back, so only a press meant
 * for this very text counts: they and the button have been in plain sight together a moment, and are so at
 * the press (`useSettledPress`). Key it by the draft's id and hash — a text that replaced another, the next mail
 * of a list and a card a plugin just opened are each a new button, however soon it lies under the pointer. The rest of a
 * double click and a key held down never count. A press too early is answered (`onEarly`), not swallowed; the look stays the
 * same (no countdown), and assistive tools hear that it is not ready.
 */
export function MailSendButton({ draft, disabled, quiet = false, lead, whom, onSend, onEarly, children }: {
  /** The draft the press sends: where it goes is said above the button. */
  draft: OutboundMailView
  disabled: boolean
  /** Not the row's main button. */
  quiet?: boolean
  /** The row's main button, when this is not it: before this one, under the line. */
  lead?: ReactNode
  /** Where the card itself lists whom it goes to, and whether all of that is on screen. */
  whom?: { el: () => HTMLElement | null; inView: boolean }
  onSend: () => void; onEarly: () => void; children: ReactNode
}) {
  const lineId = useId()
  const line = useRef<HTMLParagraphElement>(null)
  // Something may lie over the card's list though it is on screen: a press refused for that brings the line.
  const [covered, setCovered] = useState(false)
  // Nobody to show for a message that must name them: never pressable, on any card.
  const unread = whomShown(draft) === null
  const lined = !whom || unread || !whom.inView || covered
  const listed = () => inPlainSight(whom?.el() ?? null)
  const press = useSettledPress({ also: () => listed() || inPlainSight(line.current), onPress: onSend, onEarly: () => { if (whom && !listed()) setCovered(true); onEarly() } })
  const to = sendTarget(draft)
  return (
    <>
      {/* Not shown, it still tells assistive tools whom the button sends to. */}
      <p ref={line} id={lineId} data-mail-to className={`w-full break-words text-body text-text ${lined ? '' : 'invisible'}`}>
        <span className="text-text-muted">{MAIL_WORDS.sendTo}：</span>
        {unread ? MAIL_WORDS.sendToUnread : to === null ? MAIL_WORDS.sendToThread : <>
          {to.shown.map((r, i) => <span key={r.ref}>{i > 0 && '、'}{r.name ? `${r.name} <${r.email}>` : r.email}{r.firstTime && <span className="font-medium text-warning-text">（{MAIL_WORDS.sendToFirst}）</span>}</span>)}
          {to.more > 0 && <span>{MAIL_WORDS.sendToMore(to.more)}{to.moreFirst > 0 && <span className="font-medium text-warning-text">（{MAIL_WORDS.sendToMoreFirst(to.moreFirst)}）</span>}</span>}
        </>}
        {to !== null && to.files > 0 && <span className="ml-2 inline-block text-text-muted">{MAIL_WORDS.sendToFiles(to.files)}</span>}
      </p>
      {lead}
      <Button {...press} variant={quiet ? 'secondary' : 'primary'} data-mail-send aria-describedby={lineId} disabled={disabled || unread}>{children}</Button>
    </>
  )
}
